import { HUB_PROTOCOL_VERSION, HUB_REALTIME_DEPTH_PROTOCOL, HUB_SAVESPHERE_DOC_PATH, REALTIME_CLOSE_CODES, heartbeatIntervalMs } from '@dude-devtools/contracts/hub';
import type { SaveSphereDocServerControl } from '@dude-devtools/contracts/hub';
import type { HubWebConnectionState } from '../hub-web/hub-web-connection.service';
import type { SaveSphereDocLink, SaveSphereDocLinkControl, SaveSphereDocLinkEvents, SaveSphereDocTerminalReason, SaveSphereDocTransport } from './savesphere-doc-transport';

/** The part of `WebSocket` this client uses, so tests can drive it without a network. */
export interface DocSocketLike {
  binaryType: string;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number }) => void) | null;
  onerror: (() => void) | null;
  send(data: string | Uint8Array): void;
  close(code?: number): void;
}

export interface HubWebDocDeps {
  /** The shared Hub connection state: a closed session or a moved Hub locks writes everywhere, as for the other Hub sockets. */
  readonly connection?: { set(state: HubWebConnectionState): void };
  readonly openSocket?: (url: string) => DocSocketLike;
  readonly socketUrl?: () => string;
  readonly isVisible?: () => boolean;
}

export const DOC_BACKOFF_MIN_MS = 1000;
export const DOC_BACKOFF_MAX_MS = 30_000;
const DEFAULT_HEARTBEAT_MS = 25_000;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

function toBytes(data: unknown): Uint8Array | null {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return null;
}

/**
 * Hub web's document link: one same-origin WebSocket to `/api/v1/savesphere/doc`, authenticated by the owner cookie the browser sends with the upgrade (the
 * same credential and no CSRF header, exactly like the collaboration socket: a WebSocket upgrade carries no custom headers and the Hub checks the cookie
 * session before upgrading). Says hello with the page's protocol and a minimum of 3, heartbeats at the announced interval, and reconnects with exponential
 * backoff (1 s to 30 s) while the tab is visible. Close codes: 4001 and 4003 the session is gone, 4004 the Hub moved, 4008 the page and Hub are
 * incompatible; anything else is a dropped link and is retried.
 */
export function createHubWebDocTransport(deps: HubWebDocDeps = {}): SaveSphereDocTransport {
  return { start: (events) => new HubWebDocLink(deps, events) };
}

class HubWebDocLink implements SaveSphereDocLink {
  private socket: DocSocketLike | null = null;
  private welcomed = false;
  private stopped = false;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private waitingForVisible = false;
  private backoff = DOC_BACKOFF_MIN_MS;
  private readonly onVisible = (): void => {
    if (this.waitingForVisible && this.visible()) {
      this.waitingForVisible = false;
      this.connect();
    }
  };

  constructor(private readonly deps: HubWebDocDeps, private readonly events: SaveSphereDocLinkEvents) {
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.onVisible);
    this.connect();
  }

  sendControl(message: SaveSphereDocLinkControl): void {
    if (!this.welcomed || this.socket === null) return;
    this.sendRaw(JSON.stringify(message));
  }

  sendFrame(frame: Uint8Array): void {
    if (!this.welcomed || this.socket === null) return;
    this.sendRaw(frame);
  }

  reconnectNow(): void {
    if (this.stopped || this.socket !== null) return;
    this.clearReconnect();
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.onVisible);
    this.clearReconnect();
    this.closeSocket();
  }

  private sendRaw(data: string | Uint8Array): void {
    try {
      this.socket?.send(data);
    } catch {
      // the close handler takes over
    }
  }

  private visible(): boolean {
    return this.deps.isVisible ? this.deps.isVisible() : typeof document === 'undefined' || document.visibilityState !== 'hidden';
  }

  private url(): string {
    if (this.deps.socketUrl) return this.deps.socketUrl();
    return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${HUB_SAVESPHERE_DOC_PATH}`;
  }

  private connect(): void {
    if (this.stopped) return;
    let socket: DocSocketLike;
    try {
      socket = this.deps.openSocket ? this.deps.openSocket(this.url()) : (new WebSocket(this.url()) as unknown as DocSocketLike);
    } catch {
      this.socketDown();
      return;
    }
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    socket.onopen = () => socket.send(JSON.stringify({ type: 'hello', protocolVersion: HUB_PROTOCOL_VERSION, minHubProtocol: HUB_REALTIME_DEPTH_PROTOCOL }));
    socket.onmessage = (event) => this.onMessage(socket, event.data);
    socket.onerror = () => undefined;
    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.onClose(event.code);
    };
  }

  private closeSocket(): void {
    const socket = this.socket;
    this.socket = null;
    this.welcomed = false;
    if (this.heartbeat !== null) clearInterval(this.heartbeat);
    this.heartbeat = null;
    if (socket) {
      socket.onclose = null;
      try {
        socket.close(1000);
      } catch {
        // already closed
      }
    }
  }

  private onMessage(socket: DocSocketLike, data: unknown): void {
    if (this.socket !== socket) return;
    if (typeof data !== 'string') {
      const bytes = toBytes(data);
      if (bytes !== null && this.welcomed) this.events.frame(bytes);
      return;
    }
    let message: unknown;
    try {
      message = JSON.parse(data);
    } catch {
      return;
    }
    if (!isRecord(message) || typeof message['type'] !== 'string') return;
    if (message['type'] === 'welcome') {
      this.onWelcome(socket, message);
      return;
    }
    if (!this.welcomed) return;
    this.events.control(message as Exclude<SaveSphereDocServerControl, { type: 'welcome' }>);
  }

  private onWelcome(socket: DocSocketLike, message: Record<string, unknown>): void {
    this.welcomed = true;
    this.backoff = DOC_BACKOFF_MIN_MS;
    const every = heartbeatIntervalMs(message['heartbeatIntervalMs'], DEFAULT_HEARTBEAT_MS);
    if (this.heartbeat !== null) clearInterval(this.heartbeat);
    this.heartbeat = setInterval(() => {
      try {
        socket.send(JSON.stringify({ type: 'heartbeat' }));
      } catch {
        // the close handler takes over
      }
    }, every);
    this.events.welcome();
  }

  private onClose(code: number): void {
    this.welcomed = false;
    if (this.heartbeat !== null) clearInterval(this.heartbeat);
    this.heartbeat = null;
    if (code === REALTIME_CLOSE_CODES.unauthorized || code === REALTIME_CLOSE_CODES.revoked) {
      this.deps.connection?.set('session-expired');
      this.terminal('session-expired');
      return;
    }
    if (code === REALTIME_CLOSE_CODES.transferred) {
      this.deps.connection?.set('transferred');
      this.terminal('transferred');
      return;
    }
    if (code === REALTIME_CLOSE_CODES.unsupportedProtocol) {
      this.deps.connection?.set('incompatible');
      this.terminal('incompatible');
      return;
    }
    this.socketDown();
  }

  private terminal(reason: SaveSphereDocTerminalReason): void {
    if (this.stopped) return;
    this.stop();
    this.events.down({ kind: 'terminal', reason });
  }

  private socketDown(): void {
    if (this.stopped) return;
    this.events.down({ kind: 'retry' });
    if (this.reconnectTimer !== null || this.waitingForVisible) return;
    const delay = this.backoff;
    this.backoff = Math.min(this.backoff * 2, DOC_BACKOFF_MAX_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.visible()) {
        this.waitingForVisible = true;
        return;
      }
      this.connect();
    }, delay);
  }

  private clearReconnect(): void {
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.waitingForVisible = false;
  }
}

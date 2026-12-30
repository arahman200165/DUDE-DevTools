import { DOCUMENT } from '@angular/common';
import { InjectionToken, inject } from '@angular/core';
import { HUB_PROTOCOL_VERSION, HUB_REALTIME_DEPTH_PROTOCOL } from '@dude-devtools/contracts/hub/protocol';
import {
  HUB_GUEST_DOC_CLOSE_REFUSED, HUB_GUEST_DOC_ENDINGS, HUB_GUEST_DOC_PATH, HUB_GUEST_DOC_REFUSALS, type HubGuestDocEnding, type HubGuestDocRefusal,
} from '@dude-devtools/contracts/hub/guest-paths';
import type { SaveSphereDocLink, SaveSphereDocLinkControl, SaveSphereDocLinkEvents, SaveSphereDocTransport } from '../../core/savesphere/savesphere-doc-transport';

/** The part of `WebSocket` the guest link uses, so specs can drive it without a network. */
export interface GuestSocket {
  binaryType: string;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason?: string }) => void) | null;
  onerror: (() => void) | null;
  send(data: string | Uint8Array): void;
  close(code?: number): void;
}

export const GUEST_DOC_SOCKET = new InjectionToken<() => GuestSocket>('dude.guest.doc-socket', {
  providedIn: 'root',
  factory: () => {
    const document = inject(DOCUMENT);
    return () => {
      const { protocol, host } = document.defaultView!.location;
      return new WebSocket(`${protocol === 'https:' ? 'wss' : 'ws'}://${host}${HUB_GUEST_DOC_PATH}`) as unknown as GuestSocket;
    };
  },
});

/** Why the guest's document link stopped for good. */
export type GuestDocEnd =
  | { readonly kind: 'refused'; readonly reason: HubGuestDocRefusal | null }
  | { readonly kind: 'ended'; readonly ending: HubGuestDocEnding }
  /** The Hub opened the channel without the right to write: nothing is ever sent on it. */
  | { readonly kind: 'read-only' }
  | { readonly kind: 'unavailable' };

export interface GuestDocLinkEvents {
  ended(end: GuestDocEnd): void;
  /** The connection dropped and is retried: the page asks who it is still signed in as (a refused upgrade looks like any other drop). */
  dropped(): void;
}

const BACKOFF_MIN_MS = 1000;
const BACKOFF_MAX_MS = 30_000;
/** Close codes of `REALTIME_CLOSE_CODES`, named here because its module carries TypeBox. */
const UNAUTHORIZED = 4001;
const REVOKED = 4003;
const TRANSFERRED = 4004;
const UNSUPPORTED_PROTOCOL = 4008;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const toBytes = (data: unknown): Uint8Array | null => {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : null;
};

/**
 * The guest document socket (32-SS6, Milestone 1071, PD-274) as the link the owner's `SaveSphereDocSession` speaks through: same frames, the guest cookie as the only credential, and the guest's own
 * server messages. A channel the Hub will not take writes on, a refused write and ended access stop the link for good; anything else reconnects with backoff while the tab is visible.
 */
export function createGuestDocTransport(openSocket: () => GuestSocket, events: GuestDocLinkEvents): SaveSphereDocTransport {
  return { start: (session) => new GuestDocLink(openSocket, events, session) };
}

class GuestDocLink implements SaveSphereDocLink {
  private socket: GuestSocket | null = null;
  private welcomed = false;
  private stopped = false;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private waiting = false;
  private backoff = BACKOFF_MIN_MS;
  private refusal: HubGuestDocRefusal | null = null;
  private readonly onVisible = (): void => {
    if (this.waiting && document.visibilityState !== 'hidden') {
      this.waiting = false;
      this.connect();
    }
  };

  constructor(private readonly openSocket: () => GuestSocket, private readonly events: GuestDocLinkEvents, private readonly session: SaveSphereDocLinkEvents) {
    document.addEventListener('visibilitychange', this.onVisible);
    this.connect();
  }

  sendControl(message: SaveSphereDocLinkControl): void {
    if (this.welcomed) this.send(JSON.stringify(message));
  }

  sendFrame(frame: Uint8Array): void {
    if (this.welcomed) this.send(frame);
  }

  reconnectNow(): void {
    if (this.stopped || this.socket !== null) return;
    this.clearTimer();
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    document.removeEventListener('visibilitychange', this.onVisible);
    this.clearTimer();
    this.clearHeartbeat();
    const socket = this.socket;
    this.socket = null;
    this.welcomed = false;
    if (socket === null) return;
    socket.onclose = null;
    try {
      socket.close(1000);
    } catch {
      // already closed
    }
  }

  private send(data: string | Uint8Array): void {
    try {
      this.socket?.send(data);
    } catch {
      // the close handler takes over
    }
  }

  private connect(): void {
    if (this.stopped) return;
    let socket: GuestSocket;
    try {
      socket = this.openSocket();
    } catch {
      this.retry();
      return;
    }
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    socket.onopen = () => socket.send(JSON.stringify({ type: 'hello', protocolVersion: HUB_PROTOCOL_VERSION, minHubProtocol: HUB_REALTIME_DEPTH_PROTOCOL }));
    socket.onmessage = (event) => {
      if (this.socket === socket) this.onMessage(event.data);
    };
    socket.onerror = () => undefined;
    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.welcomed = false;
      this.clearHeartbeat();
      this.onClose(event.code, event.reason ?? '');
    };
  }

  private onMessage(data: unknown): void {
    if (typeof data !== 'string') {
      const bytes = toBytes(data);
      if (bytes !== null && this.welcomed) this.session.frame(bytes);
      return;
    }
    let message: unknown;
    try {
      message = JSON.parse(data);
    } catch {
      return;
    }
    if (!isRecord(message)) return;
    if (message['type'] === 'welcome') {
      this.welcomed = true;
      this.backoff = BACKOFF_MIN_MS;
      const every = typeof message['heartbeatIntervalMs'] === 'number' ? message['heartbeatIntervalMs'] : 25_000;
      this.clearHeartbeat();
      this.heartbeat = setInterval(() => this.send(JSON.stringify({ type: 'heartbeat' })), every);
      this.session.welcome();
      return;
    }
    if (!this.welcomed) return;
    switch (message['type']) {
      case 'opened':
        // A write on a channel that is not writable closes the socket, so the session is never told it opened.
        if (message['writable'] !== true) return this.end({ kind: 'read-only' });
        break;
      case 'refused':
        this.refusal = HUB_GUEST_DOC_REFUSALS.find((reason) => reason === (message as Record<string, unknown>)['reason']) ?? null;
        return;
      case 'ack':
      case 'doc-error':
      case 'error':
        break;
      default:
        return;
    }
    this.session.control(message as Parameters<SaveSphereDocLinkEvents['control']>[0]);
  }

  private onClose(code: number, reason: string): void {
    if (this.stopped) return;
    if (code === HUB_GUEST_DOC_CLOSE_REFUSED) return this.end({ kind: 'refused', reason: this.refusal ?? HUB_GUEST_DOC_REFUSALS.find((known) => known === reason) ?? null });
    if (code === REVOKED) return this.end({ kind: 'ended', ending: HUB_GUEST_DOC_ENDINGS.find((known) => known === reason) ?? 'access-ended' });
    if (code === UNAUTHORIZED) return this.end({ kind: 'ended', ending: 'session-ended' });
    if (code === TRANSFERRED || code === UNSUPPORTED_PROTOCOL) return this.end({ kind: 'unavailable' });
    this.retry();
  }

  private end(end: GuestDocEnd): void {
    this.stop();
    this.session.down({ kind: 'terminal', reason: 'unavailable' });
    this.events.ended(end);
  }

  private retry(): void {
    if (this.stopped) return;
    this.session.down({ kind: 'retry' });
    this.events.dropped();
    if (this.timer !== null || this.waiting) return;
    const delay = this.backoff;
    this.backoff = Math.min(this.backoff * 2, BACKOFF_MAX_MS);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (document.visibilityState === 'hidden') this.waiting = true;
      else this.connect();
    }, delay);
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.waiting = false;
  }

  private clearHeartbeat(): void {
    if (this.heartbeat !== null) clearInterval(this.heartbeat);
    this.heartbeat = null;
  }
}

import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, InjectionToken, effect, inject, input, output, signal, untracked } from '@angular/core';
import { HUB_PROTOCOL_VERSION, HUB_REALTIME_DEPTH_PROTOCOL } from '@dude-devtools/contracts/hub/protocol';
import { HUB_GUEST_PRESENCE_PATH } from '@dude-devtools/contracts/hub/guest-paths';
import type { SaveSpherePresencePerson } from '@dude-devtools/contracts/hub/savesphere-presence.schema';
import { ItemPresenceIndicator } from '../shared/components/item-presence/item-presence';
import type { GuestSocket } from './edit/guest-doc-link';

export const GUEST_PRESENCE_SOCKET = new InjectionToken<() => GuestSocket>('dude.guest.presence-socket', {
  providedIn: 'root',
  factory: () => {
    const document = inject(DOCUMENT);
    return () => {
      const { protocol, host } = document.defaultView!.location;
      return new WebSocket(`${protocol === 'https:' ? 'wss' : 'ws'}://${host}${HUB_GUEST_PRESENCE_PATH}`) as unknown as GuestSocket;
    };
  },
});

const BACKOFF_MIN_MS = 1000;
const BACKOFF_MAX_MS = 30_000;
/** Close codes after which the page is not asked about again: the session, the Hub or the protocol. */
const FINAL_CODES: readonly number[] = [4001, 4004, 4008];
/** Reasons of a 4003 close that end it; `access-changed` does not (the item may still be read). */
const FINAL_REASONS: readonly string[] = ['session-ended', 'sharing-off', 'access-ended'];

/**
 * Tells the Hub this item is open and hears who else has it (PD-275), over a presence socket of the guest document path: no document, nothing stored. A dropped link empties the list and is retried.
 * The same socket says when the item's comments changed (PD-276), and again after a reconnect, when a change may have been missed. Returns the stop.
 */
export function watchGuestPresence(
  openSocket: () => GuestSocket, itemId: string, people: (list: readonly SaveSpherePresencePerson[]) => void, comments: () => void = () => undefined,
): () => void {
  let socket: GuestSocket | null = null;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let backoff = BACKOFF_MIN_MS;
  let stopped = false;
  let watched = false;

  const retry = (): void => {
    if (stopped) return;
    timer = setTimeout(connect, backoff);
    backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
  };
  const connect = (): void => {
    let next: GuestSocket;
    try {
      next = openSocket();
    } catch {
      return retry();
    }
    socket = next;
    next.onopen = () => next.send(JSON.stringify({ type: 'hello', protocolVersion: HUB_PROTOCOL_VERSION, minHubProtocol: HUB_REALTIME_DEPTH_PROTOCOL }));
    next.onerror = () => undefined;
    next.onmessage = (event) => {
      let message: { type?: unknown; item?: unknown; people?: unknown; heartbeatIntervalMs?: unknown };
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (message.type === 'welcome') {
        backoff = BACKOFF_MIN_MS;
        next.send(JSON.stringify({ type: 'watch', item: itemId }));
        if (watched) comments();
        watched = true;
        const every = typeof message.heartbeatIntervalMs === 'number' ? message.heartbeatIntervalMs : 25_000;
        heartbeat = setInterval(() => next.send(JSON.stringify({ type: 'heartbeat' })), every);
      } else if (message.type === 'presence' && message.item === itemId && Array.isArray(message.people)) {
        people(message.people as SaveSpherePresencePerson[]);
      } else if (message.type === 'comments' && message.item === itemId) {
        comments();
      }
    };
    next.onclose = (event) => {
      clearInterval(heartbeat);
      socket = null;
      people([]);
      if (FINAL_CODES.includes(event.code) || (event.code === 4003 && FINAL_REASONS.includes(event.reason ?? ''))) return;
      retry();
    };
  };
  connect();

  return () => {
    stopped = true;
    clearTimeout(timer);
    clearInterval(heartbeat);
    if (socket === null) return;
    socket.onclose = null;
    socket.onmessage = null;
    socket.close(1000);
    socket = null;
  };
}

/** "Who is here" on a shared item's pages (Milestone 1072). Signed-in guests only: a public link has no socket. */
@Component({
  selector: 'guest-presence',
  imports: [ItemPresenceIndicator],
  template: `<app-item-presence [people]="people()" />`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GuestPresence {
  private readonly openSocket = inject(GUEST_PRESENCE_SOCKET);
  readonly itemId = input.required<string>();
  readonly commentsChanged = output<void>();
  protected readonly people = signal<readonly SaveSpherePresencePerson[]>([]);

  constructor() {
    effect((onCleanup) => {
      const itemId = this.itemId();
      const stop = untracked(() => {
        this.people.set([]);
        return watchGuestPresence(this.openSocket, itemId, (list) => this.people.set(list), () => this.commentsChanged.emit());
      });
      onCleanup(stop);
    });
  }
}

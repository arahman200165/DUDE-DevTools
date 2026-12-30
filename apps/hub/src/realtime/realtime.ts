import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import Value from 'typebox/value';
import type { WebSocket } from 'ws';
import type { Db } from '@dude-devtools/sqlite-store';
import {
  HUB_MIN_CLIENT_PROTOCOL, HUB_PROTOCOL_VERSION, HUB_REALTIME_PATH, REALTIME_CLOSE_CODES, REALTIME_HEARTBEAT_INTERVAL_MS, REALTIME_HELLO_TIMEOUT_MS,
  REALTIME_IDLE_TIMEOUT_MS, REALTIME_MAX_MESSAGE_BYTES, RealtimeClientMessage, checkProtocolCompatibility,
} from '@dude-devtools/contracts/hub';
import type { OwnerViewTopic, PresenceActivity, PresenceEntry, RealtimeEvent, RealtimeEventDataOf, RealtimeServerMessage } from '@dude-devtools/contracts/hub';
import { realtimeEventAllowed } from '@dude-devtools/contracts/hub';
import type { HubEventMap } from '../auth/hub-events.js';
import { getAuthorityEpoch, getAuthorityState } from '../hub/authority.js';
import { hasNotificationsAccess, touchLastSeen } from '../devices/registry.js';
import type { HostGuard } from '../security/host-guard.js';
import { envelope } from '../server/errors.js';
import { acknowledgeTlsPin } from '../tls/rotation.js';
import { proxyPinSpkis } from '../tls/proxy-pins.js';
import { TOOL_METADATA } from '@dude-devtools/tool-registry';
import { authenticateUpgrade, type WsPrincipal } from './ws-auth.js';
import { PresenceTracker } from './presence.js';
import { OWNER_PRESENCE_ID } from './item-presence.js';
import type { ItemComments } from './item-comments.js';
import type { ItemPresence } from './item-presence.js';
import { ownerViewTopicsForAudit } from './owner-views.js';
import { onAudit } from '../security/audit.js';

export interface RealtimeTimings {
  helloTimeoutMs: number;
  idleTimeoutMs: number;
  heartbeatIntervalMs: number;
  /** How often the credential is re-checked (it may have expired or been revoked). */
  revalidateIntervalMs: number;
  /** Messages allowed per window per connection. */
  rateLimit: { max: number; windowMs: number };
  /** Bursts of changes to one owner view are coalesced into one `owner-view-changed` within this delay. */
  ownerViewDelayMs: number;
}

export const DEFAULT_REALTIME_TIMINGS: RealtimeTimings = {
  helloTimeoutMs: REALTIME_HELLO_TIMEOUT_MS,
  idleTimeoutMs: REALTIME_IDLE_TIMEOUT_MS,
  heartbeatIntervalMs: REALTIME_HEARTBEAT_INTERVAL_MS,
  revalidateIntervalMs: 60_000,
  rateLimit: { max: 30, windowMs: 10_000 },
  ownerViewDelayMs: 250,
};

export interface RealtimeOptions {
  db: Db;
  now: () => number;
  hostGuard: HostGuard;
  /** The current active pin (changes after a rotation). */
  activeSpki: () => string;
  timings?: Partial<RealtimeTimings>;
  /** Registry tool ids accepted as presence activity (defaults to the generated registry). */
  isKnownTool?: (toolId: string) => boolean;
  /** Who has each item open (PD-275): owner browser sockets hear the others. */
  itemPresence: ItemPresence;
  /** Which items' comments changed (PD-276); the owner's browser sockets are told. */
  itemComments?: ItemComments;
}

export interface RealtimeHub {
  /** True while a desktop, phone or browser row has a helloed socket (PD-108). */
  isDeviceOnline(deviceId: string): boolean;
  /** Every online row with its opted-in activity. */
  presence(): PresenceEntry[];
  /** Open sockets (all kinds). */
  connectionCount(): number;
  /** Open sockets by principal: owner (cookie or bearer) and device. */
  connectionCounts(): { owner: number; device: number };
  /** Tells owner views (and protocol-3 device sockets, PD-113) that `topic` changed; coalesced per topic. */
  notifyOwnerView(topic: OwnerViewTopic): void;
  /** Closes every open socket with `code` (a transferred Hub closes all of them with 4004, PD-071). Invalidates nothing else. */
  closeAll(code: number, reason?: string): void;
}

declare module 'fastify' {
  interface FastifyInstance { realtime: RealtimeHub }
}

interface Connection {
  socket: WebSocket;
  principal: WsPrincipal;
  helloed: boolean;
  /** The protocol the client declared in its hello; 31J events need 3 or later (PD-100). */
  protocol: number;
  /** The registry row this socket keeps online: the device, or the browser row bound to an owner cookie session. */
  presenceId: string | null;
  timers: Array<NodeJS.Timeout>;
  idle: NodeJS.Timeout | undefined;
  recent: number[];
}

/** Kept for callers that predate the shared WebSocket authentication module. */
export { sessionLive } from './ws-auth.js';

/** Registers the authenticated WebSocket and its presence/broadcast machinery (PD-034). No synchronization rides on it. Needs `registerWsHost` first. */
export function registerRealtime(app: FastifyInstance, options: RealtimeOptions): RealtimeHub {
  const timings: RealtimeTimings = { ...DEFAULT_REALTIME_TIMINGS, ...options.timings };
  const connections = new Set<Connection>();
  const presence = new PresenceTracker();
  const knownTools = new Set(TOOL_METADATA.map((t) => t.id));
  const isKnownTool = options.isKnownTool ?? ((id: string) => knownTools.has(id));
  const principals = new WeakMap<FastifyRequest, WsPrincipal>();

  const hub: RealtimeHub = {
    isDeviceOnline: (deviceId) => presence.isOnline(deviceId),
    presence: () => presence.entries(),
    connectionCount: () => connections.size,
    connectionCounts: () => {
      let device = 0;
      for (const c of connections) if (c.principal.kind === 'device') device += 1;
      return { owner: connections.size - device, device };
    },
    closeAll: (code, reason = '') => {
      for (const conn of [...connections]) close(conn, code, reason);
    },
    notifyOwnerView: (topic) => notifyOwnerView(topic),
  };
  app.decorate('realtime', hub);

  const send = (conn: Connection, message: RealtimeServerMessage): void => {
    if (conn.socket.readyState === conn.socket.OPEN) conn.socket.send(JSON.stringify(message));
  };
  /** Events introduced in 31J are withheld from sockets that negotiated an older protocol (shipped Android builds reject them). */
  const sendEvent = <E extends RealtimeEvent>(conn: Connection, event: E, data: RealtimeEventDataOf<E>): void => {
    if (realtimeEventAllowed(event, conn.protocol)) send(conn, { type: 'event', event, data: data as Record<string, unknown> });
  };
  const close = (conn: Connection, code: number, reason = ''): void => {
    if (conn.socket.readyState === conn.socket.OPEN || conn.socket.readyState === conn.socket.CONNECTING) conn.socket.close(code, reason);
  };
  const where = (predicate: (conn: Connection) => boolean): Connection[] => [...connections].filter((c) => c.helloed && predicate(c));
  const isOwner = (c: Connection): boolean => c.principal.kind !== 'device';
  /** Owner sockets, and device sockets whose desktop row holds the notification-reader grant RIGHT NOW (PD-110); a revoked grant stops delivery at once. */
  const mayReadNotifications = (c: Connection): boolean =>
    isOwner(c) || (c.principal.deviceId !== null && hasNotificationsAccess(options.db, c.principal.deviceId));

  const onRegistryChanged = (data: HubEventMap['device-registry-changed'][0]): void => {
    for (const conn of where(isOwner)) sendEvent(conn, 'device-registry-changed', { deviceId: data.deviceId, change: data.change });
  };
  const onSessionRevoked = (data: HubEventMap['session-revoked'][0]): void => {
    for (const conn of [...connections].filter((c) => c.principal.sessionHash === data.sessionHash)) {
      sendEvent(conn, 'session-revoked', { sessionId: data.sessionId });
      close(conn, REALTIME_CLOSE_CODES.revoked, 'session revoked');
    }
  };
  const onDeviceGone = (data: HubEventMap['device-revoked'][0]): void => {
    for (const conn of [...connections].filter((c) => c.principal.deviceId === data.deviceId || c.principal.boundDeviceId === data.deviceId)) {
      sendEvent(conn, 'device-revoked', { deviceId: data.deviceId });
      close(conn, REALTIME_CLOSE_CODES.revoked, 'device revoked');
    }
  };
  const onNextPin = (data: HubEventMap['tls-next-pin'][0]): void => {
    for (const conn of where(() => true)) sendEvent(conn, 'tls-next-pin', { spkiSha256: data.spkiSha256, ...(data.kind ? { kind: data.kind } : {}) });
  };
  const onOwnerRecovered = (data: HubEventMap['owner-recovered'][0]): void => {
    for (const conn of where(() => true)) sendEvent(conn, 'owner-recovered', { deviceId: data.deviceId, at: data.at });
  };
  const onRecordsChanged = (data: HubEventMap['records-changed'][0]): void => {
    const envOf = (deviceId: string): string | undefined =>
      (options.db.prepare('SELECT environment_id FROM devices WHERE device_id = ?').get(deviceId) as { environment_id: string } | undefined)?.environment_id;
    for (const conn of where((c) => c.principal.kind === 'device' && c.principal.deviceId !== null && c.principal.deviceId !== data.originDeviceId)) {
      if (envOf(conn.principal.deviceId as string) === data.environmentId) sendEvent(conn, 'changes-available', { revision: data.revision });
    }
    // Owner cookie sockets (Hub web, PD-054), except the browser whose row originated the change. The Hub has one environment.
    for (const conn of where((c) => c.principal.kind === 'owner-cookie')) {
      const bound = browserOfSession(conn.principal.sessionHash);
      if (bound !== null && bound === data.originDeviceId) continue;
      sendEvent(conn, 'changes-available', { revision: data.revision });
    }
  };
  const browserOfSession = (sessionHash: string | null): string | null =>
    sessionHash === null ? null
      : (options.db.prepare('SELECT browser_device_id FROM sessions WHERE session_hash = ?').get(sessionHash) as { browser_device_id: string | null } | undefined)?.browser_device_id ?? null;
  const onNotificationCreated = (data: HubEventMap['notification-created'][0]): void => {
    for (const conn of where(mayReadNotifications)) sendEvent(conn, 'notification', { id: data.id, kind: data.kind, severity: data.severity, title: data.title });
  };
  const onWebAccessChanged = (): void => {
    for (const conn of where((c) => c.principal.kind === 'owner-cookie')) sendEvent(conn, 'web-access-changed', {});
  };
  // Owner views: owner sockets and device sockets (an enrolled desktop shows its owner the same pages); the event carries
  // only the topic and is withheld from sockets below protocol 3.
  const pendingViews = new Map<OwnerViewTopic, NodeJS.Timeout>();
  const notifyOwnerView = (topic: OwnerViewTopic): void => {
    if (pendingViews.has(topic)) return;
    const timer = setTimeout(() => {
      pendingViews.delete(topic);
      for (const conn of where((c) => topic !== 'notifications' || mayReadNotifications(c))) sendEvent(conn, 'owner-view-changed', { topic });
    }, timings.ownerViewDelayMs);
    timer.unref();
    pendingViews.set(topic, timer);
  };
  const onViewRegistryChanged = (): void => notifyOwnerView('devices');
  const onViewRecordsChanged = (): void => notifyOwnerView('sync');
  const stopAuditViews = onAudit(options.db, (notice) => { for (const topic of ownerViewTopicsForAudit(notice)) notifyOwnerView(topic); });
  app.hubEvents.on('device-registry-changed', onViewRegistryChanged);
  app.hubEvents.on('records-changed', onViewRecordsChanged);
  app.hubEvents.on('records-changed', onRecordsChanged);
  app.hubEvents.on('web-access-changed', onWebAccessChanged);
  app.hubEvents.on('notification-created', onNotificationCreated);
  app.hubEvents.on('device-registry-changed', onRegistryChanged);
  app.hubEvents.on('owner-recovered', onOwnerRecovered);
  app.hubEvents.on('session-revoked', onSessionRevoked);
  app.hubEvents.on('device-revoked', onDeviceGone);
  app.hubEvents.on('device-unenrolled', onDeviceGone);
  app.hubEvents.on('tls-next-pin', onNextPin);

  const broadcastPresence = (deviceId: string): void => {
    const entry = presence.entry(deviceId);
    for (const conn of where(isOwner)) sendEvent(conn, 'presence-changed', entry);
  };
  const presenceChange = (deviceId: string, delta: 1 | -1): void => {
    const flipped = delta === 1 ? presence.connect(deviceId) : presence.disconnect(deviceId);
    if (!flipped) return;
    app.hubEvents.emit('device-registry-changed', { deviceId, change: 'presence' });
    broadcastPresence(deviceId);
  };
  const setActivity = (deviceId: string, activity: PresenceActivity | null): void => {
    if (activity?.kind === 'tool' && !isKnownTool(activity.id)) return;
    if (presence.setActivity(deviceId, activity)) broadcastPresence(deviceId);
  };

  // Item presence (32-SS6, PD-275): only the owner's browser (cookie) sockets, which show it. Guests cannot join this socket and hear it on their own.
  const isBrowser = (c: Connection): boolean => c.principal.kind === 'owner-cookie';
  const othersOn = (itemId: string) => options.itemPresence.others(itemId, { kind: 'owner', id: OWNER_PRESENCE_ID });
  /** The list last sent per item, so the owner's own comings and goings say nothing. */
  const toldItems = new Map<string, string>();
  const stopItemPresence = options.itemPresence.onChange((itemId) => {
    const people = othersOn(itemId);
    const next = JSON.stringify(people);
    if ((toldItems.get(itemId) ?? '[]') === next) return;
    if (people.length === 0) toldItems.delete(itemId);
    else toldItems.set(itemId, next);
    for (const conn of where(isBrowser)) sendEvent(conn, 'item-presence', { itemId, people });
  });
  const stopItemComments = options.itemComments?.onChange((itemId) => {
    for (const conn of where(isBrowser)) sendEvent(conn, 'item-comments', { itemId });
  });

  app.addHook('preClose', async () => {
    for (const conn of [...connections]) close(conn, 1001, 'server shutting down');
    for (const conn of connections) { for (const t of conn.timers) clearInterval(t); if (conn.idle) clearTimeout(conn.idle); }
  });
  app.addHook('onClose', async () => {
    stopAuditViews();
    stopItemPresence();
    stopItemComments?.();
    for (const timer of pendingViews.values()) clearTimeout(timer);
    pendingViews.clear();
    app.hubEvents.off('device-registry-changed', onViewRegistryChanged);
    app.hubEvents.off('records-changed', onViewRecordsChanged);
    app.hubEvents.off('records-changed', onRecordsChanged);
    app.hubEvents.off('web-access-changed', onWebAccessChanged);
    app.hubEvents.off('notification-created', onNotificationCreated);
    app.hubEvents.off('device-registry-changed', onRegistryChanged);
    app.hubEvents.off('owner-recovered', onOwnerRecovered);
    app.hubEvents.off('session-revoked', onSessionRevoked);
    app.hubEvents.off('device-revoked', onDeviceGone);
    app.hubEvents.off('device-unenrolled', onDeviceGone);
    app.hubEvents.off('tls-next-pin', onNextPin);
  });

  const authHook = async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> => {
    const principal = authenticateUpgrade(request, options, 'realtime');
    if (!principal) return reply.code(401).type('application/json').header('Cache-Control', 'no-store').send(envelope('unauthorized', 'Authentication is required.'));
    principals.set(request, principal);
    return undefined;
  };

  function handleConnection(socket: WebSocket, principal: WsPrincipal): void {
    const conn: Connection = { socket, principal, helloed: false, protocol: 0, presenceId: null, timers: [], idle: undefined, recent: [] };
    connections.add(conn);
    let counted = false;

    const armIdle = (ms: number, code: number): void => {
      if (conn.idle) clearTimeout(conn.idle);
      conn.idle = setTimeout(() => close(conn, code, 'timeout'), ms);
    };
    // Until hello arrives the (short) hello timeout applies, afterwards the idle timeout.
    armIdle(timings.helloTimeoutMs, REALTIME_CLOSE_CODES.protocolError);

    const revalidate = setInterval(() => {
      if (getAuthorityState(options.db) === 'transferred') close(conn, REALTIME_CLOSE_CODES.transferred, 'hub transferred');
      else if (!principal.stillValid(options.now())) close(conn, REALTIME_CLOSE_CODES.unauthorized, 'credential no longer valid');
    }, timings.revalidateIntervalMs);
    revalidate.unref();
    conn.timers.push(revalidate);

    socket.on('close', () => {
      connections.delete(conn);
      for (const t of conn.timers) clearInterval(t);
      if (conn.idle) clearTimeout(conn.idle);
      if (counted && conn.presenceId) presenceChange(conn.presenceId, -1);
    });
    socket.on('error', () => { /* the close handler cleans up */ });

    socket.on('message', (data: Buffer, isBinary: boolean) => {
      // A socket that survived the transfer (or opened in the instant before it) answers nothing, not even a welcome (PD-071).
      if (getAuthorityState(options.db) === 'transferred') { close(conn, REALTIME_CLOSE_CODES.transferred, 'hub transferred'); return; }
      const at = options.now();
      const cutoff = at - timings.rateLimit.windowMs;
      conn.recent = conn.recent.filter((t) => t > cutoff);
      conn.recent.push(at);
      if (conn.recent.length > timings.rateLimit.max) { close(conn, REALTIME_CLOSE_CODES.rateLimited, 'rate limited'); return; }
      if (isBinary || data.length > REALTIME_MAX_MESSAGE_BYTES) { close(conn, REALTIME_CLOSE_CODES.protocolError, 'invalid message'); return; }
      let parsed: unknown;
      try { parsed = JSON.parse(data.toString('utf8')); } catch { close(conn, REALTIME_CLOSE_CODES.protocolError, 'invalid message'); return; }
      if (!Value.Check(RealtimeClientMessage, parsed)) { close(conn, REALTIME_CLOSE_CODES.protocolError, 'invalid message'); return; }
      const message = parsed;
      if (!principal.stillValid(at)) { close(conn, REALTIME_CLOSE_CODES.unauthorized, 'credential no longer valid'); return; }

      if (!conn.helloed) {
        if (message.type !== 'hello') { close(conn, REALTIME_CLOSE_CODES.protocolError, 'hello required'); return; }
        const compat = checkProtocolCompatibility(
          { protocolVersion: HUB_PROTOCOL_VERSION, minClientProtocol: HUB_MIN_CLIENT_PROTOCOL },
          { protocolVersion: message.protocolVersion, minHubProtocol: message.minHubProtocol },
        );
        if (compat !== 'compatible') {
          send(conn, { type: 'error', code: 'unsupported-protocol' });
          close(conn, REALTIME_CLOSE_CODES.unsupportedProtocol, 'unsupported protocol');
          return;
        }
        conn.helloed = true;
        conn.protocol = message.protocolVersion;
        armIdle(timings.idleTimeoutMs, REALTIME_CLOSE_CODES.heartbeatTimeout);
        conn.presenceId = principal.deviceId ?? (principal.kind === 'owner-cookie' ? browserOfSession(principal.sessionHash) : null);
        if (conn.presenceId) {
          touchLastSeen(options.db, conn.presenceId, at);
          counted = true;
          presenceChange(conn.presenceId, 1);
        }
        const next = options.db.prepare("SELECT spki_sha256 FROM tls_pins WHERE state = 'next' LIMIT 1").get() as { spki_sha256: string } | undefined;
        send(conn, {
          type: 'welcome', protocolVersion: HUB_PROTOCOL_VERSION, sessionKind: principal.kind, deviceId: principal.deviceId,
          heartbeatIntervalMs: timings.heartbeatIntervalMs, tls: { spkiSha256: options.activeSpki(), nextSpkiSha256: next?.spki_sha256 ?? null, proxySpkiSha256: proxyPinSpkis(options.db) },
          authorityEpoch: getAuthorityEpoch(options.db),
        });
        // Who is already on an item, so a page that connects (or reconnects) late is not blank until something changes.
        if (isBrowser(conn)) {
          for (const itemId of options.itemPresence.occupied()) {
            const people = othersOn(itemId);
            if (people.length > 0) sendEvent(conn, 'item-presence', { itemId, people });
          }
        }
        return;
      }

      armIdle(timings.idleTimeoutMs, REALTIME_CLOSE_CODES.heartbeatTimeout);
      switch (message.type) {
        case 'hello': close(conn, REALTIME_CLOSE_CODES.protocolError, 'duplicate hello'); return;
        case 'heartbeat':
          if (conn.presenceId) touchLastSeen(options.db, conn.presenceId, at);
          return;
        case 'activity':
          if (conn.presenceId) setActivity(conn.presenceId, message.activity);
          return;
        case 'tls-pin-ack':
          if (principal.deviceId) acknowledgeTlsPin(options.db, principal.deviceId, message.spkiSha256, at);
          return;
      }
    });
  }

  // `@fastify/websocket` is registered once by the WebSocket host (ws-host.ts) before this scope loads.
  app.register(async (scope) => {
    scope.get(HUB_REALTIME_PATH, { websocket: true, preValidation: authHook }, (socket, request) => {
      const principal = principals.get(request);
      if (!principal) { socket.close(REALTIME_CLOSE_CODES.unauthorized, 'unauthorized'); return; }
      handleConnection(socket, principal);
    });
  });
  return hub;
}

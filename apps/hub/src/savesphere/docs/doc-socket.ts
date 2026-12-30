import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import Value from 'typebox/value';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import type { WebSocket } from 'ws';
import { COLLAB_FRAME_AWARENESS, COLLAB_FRAME_SYNC, decodeFrame, encodeFrame } from '@dude-devtools/collab-doc';
import {
  HUB_MIN_CLIENT_PROTOCOL, HUB_PROTOCOL_VERSION, HUB_SAVESPHERE_DOC_PATH, REALTIME_CLOSE_CODES, REALTIME_HEARTBEAT_INTERVAL_MS, REALTIME_HELLO_TIMEOUT_MS,
  REALTIME_IDLE_TIMEOUT_MS, SAVESPHERE_DOC_MAX_CHANNELS, SAVESPHERE_DOC_MAX_CONTROL_BYTES, SAVESPHERE_DOC_MAX_FRAME_BYTES, SAVESPHERE_DOC_RATE_LIMIT_BYTES,
  SAVESPHERE_DOC_RATE_LIMIT_FRAMES, SAVESPHERE_DOC_RATE_LIMIT_WINDOW_MS, SaveSphereDocClientControl, checkProtocolCompatibility,
} from '@dude-devtools/contracts/hub';
import type { SaveSphereDocErrorCode, SaveSphereDocServerControl } from '@dude-devtools/contracts/hub';
import { noteBodyDocId } from '@dude-devtools/savesphere';
import type { Db } from '@dude-devtools/sqlite-store';
import { getAuthorityState } from '../../hub/authority.js';
import type { HostGuard } from '../../security/host-guard.js';
import { envelope } from '../../server/errors.js';
import { getOwner } from '../../auth/owner.js';
import { OWNER_PRESENCE_ID, presenceName } from '../../realtime/item-presence.js';
import type { ItemPresence } from '../../realtime/item-presence.js';
import { authenticateUpgrade } from '../../realtime/ws-auth.js';
import type { WsPrincipal } from '../../realtime/ws-auth.js';
import { DocError, docRefOf } from './doc-store.js';
import type { DocAppliedEvent, DocRef, DocStore } from './doc-store.js';

export interface DocSocketTimings {
  helloTimeoutMs: number;
  idleTimeoutMs: number;
  heartbeatIntervalMs: number;
  /** How often the credential and the transfer state are re-checked. */
  revalidateIntervalMs: number;
  /** Frames and inbound bytes allowed per window per connection. */
  rateLimit: { max: number; windowMs: number; maxBytes: number };
}

export const DEFAULT_DOC_SOCKET_TIMINGS: DocSocketTimings = {
  helloTimeoutMs: REALTIME_HELLO_TIMEOUT_MS,
  idleTimeoutMs: REALTIME_IDLE_TIMEOUT_MS,
  heartbeatIntervalMs: REALTIME_HEARTBEAT_INTERVAL_MS,
  revalidateIntervalMs: 60_000,
  rateLimit: { max: SAVESPHERE_DOC_RATE_LIMIT_FRAMES, windowMs: SAVESPHERE_DOC_RATE_LIMIT_WINDOW_MS, maxBytes: SAVESPHERE_DOC_RATE_LIMIT_BYTES },
};

export interface DocSocketOptions {
  /** `dude-devtools.db`: the credential, the session and the transfer state. */
  db: Db;
  now: () => number;
  hostGuard: HostGuard;
  /** The document store; without it (SaveSphere storage not set up) the socket authenticates and answers every `open` with `unavailable`. */
  store: DocStore | undefined;
  /** An open channel counts its owner as being on the item (PD-275). */
  presence: ItemPresence;
  timings?: Partial<DocSocketTimings>;
}

export interface DocSocketHub {
  connectionCount(): number;
  /** Open channels on any document of `itemId` across every socket. */
  subscriberCount(itemId: string): number;
  /** Ends every channel on `itemId` (the item was purged: the owner's editors learn it is gone); the sockets stay open. */
  endItem(itemId: string): void;
  /** Closes every document socket with `code` (a transferred Hub closes them with 4004, PD-071). */
  closeAll(code: number, reason?: string): void;
}

declare module 'fastify' {
  interface FastifyInstance { saveSphereDocSockets: DocSocketHub }
}

/** A socket whose outgoing queue passes this is closed (1013, try again later) instead of buffering without bound. */
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;
/** The credential is re-checked at most this often while frames flow; the revalidate timer and push events cover the rest. */
const VALIDITY_RECHECK_MS = 1000;

const DOC_ERROR_MESSAGES: Record<SaveSphereDocErrorCode, string> = {
  'not-found': 'No such note.',
  'unsupported-type': 'This item has no editable body.',
  'update-too-large': 'The change is larger than one update may be.',
  'doc-too-large': 'The change would make the note larger than a note may be.',
  'invalid-update': 'The update could not be read.',
  limit: 'A document socket limit was reached.',
  unavailable: 'Notes are not available.',
};

/** An authenticated owner session: the upgrade refuses a device token. */
type OwnerPrincipal = WsPrincipal & { kind: 'owner-cookie' | 'owner-bearer' };

interface Connection {
  socket: WebSocket;
  principal: OwnerPrincipal;
  helloed: boolean;
  subs: Map<number, Sub>;
  /** Channels the Hub ended (the item was purged): frames still in flight for them are dropped, not protocol errors. */
  ended: Set<number>;
  timers: Array<NodeJS.Timeout>;
  idle: NodeJS.Timeout | undefined;
  recent: Array<{ at: number; bytes: number }>;
  validatedAt: number;
}

interface Sub {
  readonly conn: Connection;
  readonly channel: number;
  readonly itemId: string;
  /** The document the channel is on: the item's note body unless the client asked for another (PD-218). */
  readonly docId: string;
  readonly ref: DocRef;
  /** Takes the owner off the item's "who is here" list. */
  readonly leave: () => void;
  torn: boolean;
}

const MESSAGE_STEP1 = syncProtocol.messageYjsSyncStep1;
const MESSAGE_STEP2 = syncProtocol.messageYjsSyncStep2;
const MESSAGE_UPDATE = syncProtocol.messageYjsUpdate;

function syncMessage(type: number, payload: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, type);
  encoding.writeVarUint8Array(encoder, payload);
  return encoding.toUint8Array(encoder);
}

/**
 * The SaveSphere document socket (PD-158, PD-161). Credential: owner cookie or owner bearer only (a device token is refused before the
 * upgrade). One channel per open note, JSON control frames next to binary `[channel][kind][y-protocols payload]` frames (the collaboration
 * codec, sync kind only): after `open` the Hub sends sync step 1; a client step 1 is answered with the diff as step 2; a client step 2 or update
 * is applied through the doc store, answered with an `ack` carrying the Hub's per-document number, and relayed to every other channel on the
 * item. Awareness is not carried (a later milestone decides presence for notes). Vault items are never in `items`, so they cannot be opened.
 * Needs `registerWsHost` first.
 */
export function registerDocSocket(app: FastifyInstance, options: DocSocketOptions): DocSocketHub {
  const { db, store } = options;
  const timings: DocSocketTimings = { ...DEFAULT_DOC_SOCKET_TIMINGS, ...options.timings, rateLimit: { ...DEFAULT_DOC_SOCKET_TIMINGS.rateLimit, ...options.timings?.rateLimit } };
  const connections = new Set<Connection>();
  /** Open channels by `doc_id`. */
  const rooms = new Map<string, Set<Sub>>();
  const subsOfItem = (itemId: string): Sub[] => [...rooms.values()].flatMap((room) => [...room]).filter((sub) => sub.itemId === itemId);
  const principals = new WeakMap<FastifyRequest, OwnerPrincipal>();

  const hub: DocSocketHub = {
    connectionCount: () => connections.size,
    subscriberCount: (itemId) => subsOfItem(itemId).length,
    endItem: (itemId) => {
      for (const sub of subsOfItem(itemId)) endSub(sub, 'not-found');
    },
    closeAll: (code, reason = '') => {
      for (const conn of [...connections]) close(conn, code, reason);
    },
  };
  app.decorate('saveSphereDocSockets', hub);

  const sendControl = (conn: Connection, message: SaveSphereDocServerControl): void => {
    if (conn.socket.readyState === conn.socket.OPEN) conn.socket.send(JSON.stringify(message));
  };
  const sendDocError = (conn: Connection, channel: number, code: SaveSphereDocErrorCode): void =>
    sendControl(conn, { type: 'doc-error', channel, code, message: DOC_ERROR_MESSAGES[code] });
  const sendSync = (sub: Sub, message: Uint8Array): void => {
    const { socket } = sub.conn;
    if (socket.readyState !== socket.OPEN) return;
    if (socket.bufferedAmount > MAX_BUFFERED_BYTES) { close(sub.conn, 1013, 'slow consumer'); return; }
    try { socket.send(encodeFrame(sub.channel, COLLAB_FRAME_SYNC, message), { binary: true }); } catch { close(sub.conn, 1011, 'send failed'); }
  };
  const close = (conn: Connection, code: number, reason = ''): void => {
    // A closing socket stops counting at once, not when the peer answers the close.
    for (const sub of conn.subs.values()) sub.leave();
    if (conn.socket.readyState === conn.socket.OPEN || conn.socket.readyState === conn.socket.CONNECTING) conn.socket.close(code, reason);
  };

  function teardown(sub: Sub): void {
    if (sub.torn) return;
    sub.torn = true;
    sub.leave();
    const room = rooms.get(sub.docId);
    room?.delete(sub);
    if (room?.size === 0) rooms.delete(sub.docId);
    if (sub.conn.subs.get(sub.channel) === sub) sub.conn.subs.delete(sub.channel);
  }

  /** The Hub ends a channel (the item is gone): tell the client and remember the channel so late frames are ignored. */
  function endSub(sub: Sub, code: SaveSphereDocErrorCode): void {
    const { conn, channel } = sub;
    teardown(sub);
    conn.ended.add(channel);
    sendDocError(conn, channel, code);
  }

  function teardownConnection(conn: Connection): void {
    for (const sub of [...conn.subs.values()]) teardown(sub);
    conn.ended.clear();
  }

  const codeOf = (error: unknown): SaveSphereDocErrorCode => {
    if (error instanceof DocError) {
      switch (error.code) {
        case 'not-found': case 'unsupported-type': case 'update-too-large': case 'doc-too-large': case 'invalid-update': return error.code;
        case 'batch-too-large': return 'update-too-large';
      }
    }
    return 'unavailable';
  };

  // Every applied update (this socket's, an HTTP push's, the Hub's own repair) reaches every channel on the document except the one that wrote it.
  const stopRelay = store?.onApplied((event: DocAppliedEvent) => {
    const message = syncMessage(MESSAGE_UPDATE, event.update);
    for (const sub of [...(rooms.get(event.docId) ?? [])]) if (sub !== event.source) sendSync(sub, message);
  });

  function open(conn: Connection, channel: number, itemId: string, docId: string | undefined): void {
    conn.ended.delete(channel);
    if (store === undefined) { sendDocError(conn, channel, 'unavailable'); return; }
    if (conn.subs.has(channel)) { sendDocError(conn, channel, 'limit'); return; }
    if (conn.subs.size >= SAVESPHERE_DOC_MAX_CHANNELS) { sendDocError(conn, channel, 'limit'); return; }
    const ref = docRefOf(itemId, docId);
    let vector: Uint8Array;
    let seq: number;
    let opened: string;
    try {
      vector = store.stateVector(ref);
      seq = store.ensureDoc(ref);
      opened = docId ?? noteBodyDocId(itemId);
    } catch (error) {
      sendDocError(conn, channel, codeOf(error));
      return;
    }
    // One channel per document on a connection (an item's body and its canvas may both be open).
    for (const existing of conn.subs.values()) if (existing.docId === opened) { sendDocError(conn, channel, 'limit'); return; }
    const leave = options.presence.join(itemId, { kind: 'owner', id: OWNER_PRESENCE_ID, name: presenceName(getOwner(db)?.displayName, 'Owner') });
    const sub: Sub = { conn, channel, itemId, docId: opened, ref, leave, torn: false };
    conn.subs.set(channel, sub);
    const room = rooms.get(opened) ?? new Set<Sub>();
    room.add(sub);
    rooms.set(opened, room);
    sendControl(conn, { type: 'opened', channel, item: itemId, seq, ...(docId === undefined ? {} : { doc: docId }) });
    sendSync(sub, syncMessage(MESSAGE_STEP1, vector));
  }

  /** Returns false for a message that is not valid sync protocol (the connection is not trusted any further). */
  function handleSync(sub: Sub, payload: Uint8Array): boolean {
    if (store === undefined) return true;
    const decoder = decoding.createDecoder(payload);
    const type = decoding.readVarUint(decoder);
    if (type !== MESSAGE_STEP1 && type !== MESSAGE_STEP2 && type !== MESSAGE_UPDATE) return false;
    const body = decoding.readVarUint8Array(decoder);
    if (decoding.hasContent(decoder)) return false;
    try {
      if (type === MESSAGE_STEP1) {
        sendSync(sub, syncMessage(MESSAGE_STEP2, store.diffSince(sub.ref, body)));
        return true;
      }
      const principal = sub.conn.principal;
      const applied = store.applyUpdate(sub.ref, body, principal.deviceId ?? principal.boundDeviceId, { source: sub });
      sendControl(sub.conn, { type: 'ack', channel: sub.channel, seq: applied.seq, duplicate: applied.duplicate });
    } catch (error) {
      const code = codeOf(error);
      if (code === 'not-found') endSub(sub, code);
      else sendDocError(sub.conn, sub.channel, code);
    }
    return true;
  }

  // --- Credential events ----------------------------------------------------------------------------------------------

  const onSessionRevoked = (data: { sessionHash: string }): void => {
    for (const conn of [...connections].filter((c) => c.principal.sessionHash === data.sessionHash)) close(conn, REALTIME_CLOSE_CODES.revoked, 'session revoked');
  };
  const onDeviceGone = (data: { deviceId: string }): void => {
    for (const conn of [...connections].filter((c) => c.principal.boundDeviceId === data.deviceId)) close(conn, REALTIME_CLOSE_CODES.revoked, 'device revoked');
  };
  app.hubEvents.on('session-revoked', onSessionRevoked);
  app.hubEvents.on('device-revoked', onDeviceGone);
  app.hubEvents.on('device-unenrolled', onDeviceGone);

  app.addHook('preClose', async () => {
    for (const conn of [...connections]) close(conn, 1001, 'server shutting down');
    for (const conn of [...connections]) {
      for (const t of conn.timers) clearInterval(t);
      if (conn.idle) clearTimeout(conn.idle);
      teardownConnection(conn);
    }
  });
  app.addHook('onClose', async () => {
    stopRelay?.();
    app.hubEvents.off('session-revoked', onSessionRevoked);
    app.hubEvents.off('device-revoked', onDeviceGone);
    app.hubEvents.off('device-unenrolled', onDeviceGone);
  });

  // --- Connections ------------------------------------------------------------------------------------------------------

  const authHook = async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> => {
    const principal = authenticateUpgrade(request, options, 'collab');
    // Owner sessions only: a device syncs documents over the HTTP log, and a device token never becomes a document socket.
    if (!principal || principal.kind === 'device') return reply.code(401).type('application/json').header('Cache-Control', 'no-store').send(envelope('unauthorized', 'Authentication is required.'));
    principals.set(request, principal as OwnerPrincipal);
    return undefined;
  };

  function handleConnection(socket: WebSocket, principal: OwnerPrincipal): void {
    const conn: Connection = { socket, principal, helloed: false, subs: new Map(), ended: new Set(), timers: [], idle: undefined, recent: [], validatedAt: options.now() };
    connections.add(conn);

    const armIdle = (ms: number, code: number): void => {
      if (conn.idle) clearTimeout(conn.idle);
      conn.idle = setTimeout(() => close(conn, code, 'timeout'), ms);
    };
    armIdle(timings.helloTimeoutMs, REALTIME_CLOSE_CODES.protocolError);

    const revalidate = setInterval(() => {
      if (getAuthorityState(db) === 'transferred') { close(conn, REALTIME_CLOSE_CODES.transferred, 'hub transferred'); return; }
      if (!principal.stillValid(options.now())) close(conn, REALTIME_CLOSE_CODES.unauthorized, 'credential no longer valid');
    }, timings.revalidateIntervalMs);
    revalidate.unref();
    conn.timers.push(revalidate);

    socket.on('close', () => {
      connections.delete(conn);
      for (const t of conn.timers) clearInterval(t);
      if (conn.idle) clearTimeout(conn.idle);
      teardownConnection(conn);
    });
    socket.on('error', () => { /* the close handler cleans up */ });

    const protocolError = (): void => close(conn, REALTIME_CLOSE_CODES.protocolError, 'invalid message');

    socket.on('message', (data: Buffer, isBinary: boolean) => {
      // A socket that survived the transfer (or opened in the instant before it) answers nothing, not even a welcome (PD-071).
      if (getAuthorityState(db) === 'transferred') { close(conn, REALTIME_CLOSE_CODES.transferred, 'hub transferred'); return; }
      const at = options.now();
      const cutoff = at - timings.rateLimit.windowMs;
      conn.recent = conn.recent.filter((entry) => entry.at > cutoff);
      conn.recent.push({ at, bytes: data.length });
      if (conn.recent.length > timings.rateLimit.max || conn.recent.reduce((sum, entry) => sum + entry.bytes, 0) > timings.rateLimit.maxBytes) {
        close(conn, REALTIME_CLOSE_CODES.rateLimited, 'rate limited');
        return;
      }
      if (at - conn.validatedAt >= VALIDITY_RECHECK_MS || !isBinary) {
        if (!principal.stillValid(at)) { close(conn, REALTIME_CLOSE_CODES.unauthorized, 'credential no longer valid'); return; }
        conn.validatedAt = at;
      }

      if (isBinary) {
        if (!conn.helloed || data.length > SAVESPHERE_DOC_MAX_FRAME_BYTES) { protocolError(); return; }
        armIdle(timings.idleTimeoutMs, REALTIME_CLOSE_CODES.heartbeatTimeout);
        const frame = decodeFrame(data);
        if (frame === null || frame.kind === COLLAB_FRAME_AWARENESS) { protocolError(); return; }
        const sub = conn.subs.get(frame.channel);
        if (sub === undefined) {
          if (conn.ended.has(frame.channel)) return;
          protocolError();
          return;
        }
        try {
          if (!handleSync(sub, frame.payload)) protocolError();
        } catch {
          // A malformed sync message: nothing was applied; the connection is not trusted any further.
          protocolError();
        }
        return;
      }

      if (data.length > SAVESPHERE_DOC_MAX_CONTROL_BYTES) { protocolError(); return; }
      let parsed: unknown;
      try { parsed = JSON.parse(data.toString('utf8')); } catch { protocolError(); return; }
      if (!Value.Check(SaveSphereDocClientControl, parsed)) { protocolError(); return; }
      const message = parsed;

      if (!conn.helloed) {
        if (message.type !== 'hello') { close(conn, REALTIME_CLOSE_CODES.protocolError, 'hello required'); return; }
        const compat = checkProtocolCompatibility(
          { protocolVersion: HUB_PROTOCOL_VERSION, minClientProtocol: HUB_MIN_CLIENT_PROTOCOL },
          { protocolVersion: message.protocolVersion, minHubProtocol: message.minHubProtocol },
        );
        if (compat !== 'compatible' || message.protocolVersion < 3) {
          sendControl(conn, { type: 'error', code: 'unsupported-protocol' });
          close(conn, REALTIME_CLOSE_CODES.unsupportedProtocol, 'unsupported protocol');
          return;
        }
        conn.helloed = true;
        armIdle(timings.idleTimeoutMs, REALTIME_CLOSE_CODES.heartbeatTimeout);
        sendControl(conn, { type: 'welcome', protocolVersion: HUB_PROTOCOL_VERSION, sessionKind: principal.kind, heartbeatIntervalMs: timings.heartbeatIntervalMs });
        return;
      }

      armIdle(timings.idleTimeoutMs, REALTIME_CLOSE_CODES.heartbeatTimeout);
      switch (message.type) {
        case 'hello': close(conn, REALTIME_CLOSE_CODES.protocolError, 'duplicate hello'); return;
        case 'heartbeat': return;
        case 'open': open(conn, message.channel, message.item, message.doc); return;
        case 'close': {
          conn.ended.delete(message.channel);
          const sub = conn.subs.get(message.channel);
          if (sub) teardown(sub);
          return;
        }
      }
    });
  }

  // `@fastify/websocket` is registered once by the WebSocket host (ws-host.ts) before this scope loads.
  app.register(async (scope) => {
    scope.get(HUB_SAVESPHERE_DOC_PATH, { websocket: true, preValidation: authHook }, (socket, request) => {
      const principal = principals.get(request);
      if (!principal) { socket.close(REALTIME_CLOSE_CODES.unauthorized, 'unauthorized'); return; }
      handleConnection(socket, principal);
    });
  });
  return hub;
}

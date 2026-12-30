import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import Value from 'typebox/value';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import type { WebSocket } from 'ws';
import { COLLAB_FRAME_SYNC, decodeFrame, encodeFrame } from '@dude-devtools/collab-doc';
import {
  HUB_GUEST_DOC_CLOSE_REFUSED, HUB_GUEST_DOC_MAX_CONNECTIONS, HUB_GUEST_DOC_PATH, HUB_GUEST_DOC_QUOTA, HUB_GUEST_DOC_RATE_LIMIT_BYTES, HUB_GUEST_DOC_RATE_LIMIT_CHARS, HUB_GUEST_DOC_RATE_LIMIT_FRAMES,
  HUB_GUEST_DOC_RATE_LIMIT_WORK_MS,
  HUB_GUEST_DOC_RATE_LIMIT_WINDOW_MS, HUB_MIN_CLIENT_PROTOCOL, HUB_PROTOCOL_VERSION, REALTIME_CLOSE_CODES, REALTIME_HEARTBEAT_INTERVAL_MS, REALTIME_HELLO_TIMEOUT_MS,
  REALTIME_IDLE_TIMEOUT_MS, SAVESPHERE_DOC_MAX_CHANNELS, SAVESPHERE_DOC_MAX_CONTROL_BYTES, SAVESPHERE_DOC_MAX_FRAME_BYTES, SaveSphereDocClientControl, SaveSphereGuestPresenceClientControl,
  checkProtocolCompatibility,
} from '@dude-devtools/contracts/hub';
import type { HubGuestDocEnding, HubGuestDocRefusal, SaveSphereDocErrorCode, SaveSphereGuestDocServerControl } from '@dude-devtools/contracts/hub';
import type { DocKind } from '@dude-devtools/savesphere/doc-kinds';
import { orphanedInkMaps } from '@dude-devtools/savesphere-doc';
import type { Db } from '@dude-devtools/sqlite-store';
import type { GuestStore, ResolvedGuestSession } from '../../auth/guest/guest-store.js';
import { getAuthorityState } from '../../hub/authority.js';
import { presenceName } from '../../realtime/item-presence.js';
import type { ItemComments } from '../../realtime/item-comments.js';
import type { ItemPresence } from '../../realtime/item-presence.js';
import { audit } from '../../security/audit.js';
import { GUEST_COOKIE, parseCookies } from '../../security/cookies.js';
import type { HostGuard } from '../../security/host-guard.js';
import { tooMany } from '../../security/rate-limit.js';
import type { RateLimiter } from '../../security/rate-limit.js';
import { envelope } from '../../server/errors.js';
import { createGrantResolver } from '../sharing/grant-resolver.js';
import type { GuestAccess } from '../sharing/grant-resolver.js';
import { hasPending } from '../sharing/guest-copy.js';
import { createGuestDocumentReader } from '../sharing/guest-document.js';
import type { GuestDocumentReader } from '../sharing/guest-document.js';
import { currentAccess } from '../sharing/guest-stream.js';
import { guestDocUsage } from '../sharing/guest-records.js';
import { validateGuestWrite } from '../sharing/guest-write.js';
import type { ReachEngine } from '../sharing/target-reach.js';
import { DocError } from './doc-store.js';
import type { DecodedUpdate, DocAppliedEvent, DocRef, DocStore } from './doc-store.js';

export interface GuestDocSocketTimings {
  helloTimeoutMs: number;
  idleTimeoutMs: number;
  heartbeatIntervalMs: number;
  /** How often the session, the sharing switch and every channel's access are checked again: what ends access closes the socket within this. */
  checkIntervalMs: number;
  /** Open sockets per guest. */
  maxConnections: number;
  /** Frames, inbound bytes, added text characters and time spent on documents per window, per guest over all their sockets. */
  rateLimit: { max: number; windowMs: number; maxBytes: number; maxChars: number; maxWorkMs: number };
  /** What a guest may ever write to documents. */
  quota: { dayBytes: number; totalBytes: number; dayChars: number; totalChars: number };
}

export type GuestDocSocketOverrides = Partial<Omit<GuestDocSocketTimings, 'rateLimit' | 'quota'>> & { rateLimit?: Partial<GuestDocSocketTimings['rateLimit']>; quota?: Partial<GuestDocSocketTimings['quota']> };

export const DEFAULT_GUEST_DOC_SOCKET_TIMINGS: GuestDocSocketTimings = {
  helloTimeoutMs: REALTIME_HELLO_TIMEOUT_MS,
  idleTimeoutMs: REALTIME_IDLE_TIMEOUT_MS,
  heartbeatIntervalMs: REALTIME_HEARTBEAT_INTERVAL_MS,
  checkIntervalMs: 1000,
  maxConnections: HUB_GUEST_DOC_MAX_CONNECTIONS,
  rateLimit: { max: HUB_GUEST_DOC_RATE_LIMIT_FRAMES, windowMs: HUB_GUEST_DOC_RATE_LIMIT_WINDOW_MS, maxBytes: HUB_GUEST_DOC_RATE_LIMIT_BYTES, maxChars: HUB_GUEST_DOC_RATE_LIMIT_CHARS, maxWorkMs: HUB_GUEST_DOC_RATE_LIMIT_WORK_MS },
  quota: HUB_GUEST_DOC_QUOTA,
};

export interface GuestDocSocketOptions {
  /** `dude-devtools.db`: the transfer state and the audit log. */
  db: Db;
  now: () => number;
  hostGuard: HostGuard;
  store: DocStore | undefined;
  /** `savesphere.db`: shares, items and what guests wrote. */
  contentDb: () => Db | undefined;
  engine: () => ReachEngine | undefined;
  guests: GuestStore;
  sharingActive: () => boolean;
  limiter: RateLimiter;
  /** Who has each item open (PD-275): a guest counts while they hold it, and a presence socket hears the others. */
  presence: ItemPresence;
  /** Which items' comments changed (PD-276): a presence socket watching one is told to read them again. */
  comments?: ItemComments;
  timings?: GuestDocSocketOverrides;
}

/** A socket whose outgoing queue passes this is closed (1013) instead of buffering without bound. */
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;
/** Refused writes recorded per guest and hour: enough to see a probe, too few to push other events out of the log. */
const AUDITED_REFUSALS_PER_HOUR = 20;

const DOC_ERROR_MESSAGES: Record<SaveSphereDocErrorCode, string> = {
  'not-found': 'No such document.',
  'unsupported-type': 'This item has no editable body.',
  'update-too-large': 'The change is larger than one update may be.',
  'doc-too-large': 'The change would make the document larger than it may be.',
  'invalid-update': 'The update could not be read.',
  limit: 'A document socket limit was reached.',
  unavailable: 'The document is not available right now.',
};

const MESSAGE_STEP1 = syncProtocol.messageYjsSyncStep1;
const MESSAGE_STEP2 = syncProtocol.messageYjsSyncStep2;
const MESSAGE_UPDATE = syncProtocol.messageYjsUpdate;
const EMPTY_VECTOR = Y.encodeStateVector(new Map<number, number>());

function syncMessage(type: number, payload: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, type);
  encoding.writeVarUint8Array(encoder, payload);
  return encoding.toUint8Array(encoder);
}

/** A state vector that also covers what `update` carries. */
function advance(vector: Uint8Array, update: Uint8Array): Uint8Array {
  const known = Y.decodeStateVector(vector);
  for (const { id, length } of Y.decodeUpdate(update).structs) known.set(id.client, Math.max(known.get(id.client) ?? 0, id.clock + length));
  return Y.encodeStateVector(known);
}

interface Connection {
  socket: WebSocket;
  session: ResolvedGuestSession;
  helloed: boolean;
  closing: boolean;
  subs: Map<number, Sub>;
  ended: Set<number>;
  timers: NodeJS.Timeout[];
  idle: NodeJS.Timeout | undefined;
  /** What the guest may reach now (resolved again after any write). */
  access: (() => GuestAccess) | undefined;
  accessDb: Db | undefined;
  /** A presence socket (`?presence=1`) takes `watch` and nothing about documents. */
  readonly presenceOnly: boolean;
  watch: { itemId: string; leave: () => void; told: string | undefined } | undefined;
}

interface Sub {
  readonly conn: Connection;
  readonly channel: number;
  readonly itemId: string;
  readonly docId: string;
  readonly kind: DocKind;
  readonly ref: DocRef;
  /** What the guest could do with the item when the channel opened; any change closes the socket. */
  readonly capabilities: string;
  /** What the guest has: a state vector, kept once their own step 1 was answered. */
  vector: Uint8Array | undefined;
  /** The stored revision that vector was taken at. */
  stamp: string;
  torn: boolean;
  /** Takes the guest off the item's "who is here" list. */
  readonly leave: () => void;
}

interface Guest {
  connections: number;
  presenceConnections: number;
  recent: Array<{ at: number; bytes: number }>;
  refusals: number[];
  /** Characters added and milliseconds spent on documents, within the window. */
  chars: Array<{ at: number; n: number }>;
  work: Array<{ at: number; n: number }>;
}

/**
 * The guest document socket (32-SS6, Milestone 1068; PD-274, PD-281): the SaveSphere document protocol for a guest, on its own path with its own credential.
 *
 * - Credential: the guest session cookie with a matching Origin, checked before the upgrade. An `Authorization` header is refused and no owner cookie is read.
 * - Every channel is one document of one item the grant resolver gives this guest. `edit` makes it writable.
 * - What goes out is only what the Hub computes from its own loaded document after preparing it (`guest-document.ts`): never a writer's bytes, the log or the stored state, for another guest's edit and the
 *   owner's alike.
 * - What comes in is checked whole (`guest-write.ts`) before the store applies it, with the guest recorded in the same transaction. A refused write closes the socket and changes nothing.
 * - The session, the sharing switch and every channel's access are checked on each frame, before each relay and on a timer.
 * - Presence (Milestone 1072, PD-275): an open channel counts the guest as being on the item. A presence socket (`?presence=1`, counted apart) opens no document: `watch` names one item the guest can read,
 *   and the socket hears who else is on it, names only. It closes like any other when access ends.
 * Needs `registerWsHost` first.
 */
export function registerGuestDocSocket(app: FastifyInstance, options: GuestDocSocketOptions): void {
  const { db, store } = options;
  const timings: GuestDocSocketTimings = { ...DEFAULT_GUEST_DOC_SOCKET_TIMINGS, ...options.timings, rateLimit: { ...DEFAULT_GUEST_DOC_SOCKET_TIMINGS.rateLimit, ...options.timings?.rateLimit }, quota: { ...DEFAULT_GUEST_DOC_SOCKET_TIMINGS.quota, ...options.timings?.quota } };
  const connections = new Set<Connection>();
  const guests = new Map<string, Guest>();
  const rooms = new Map<string, Set<Sub>>();
  const sessions = new WeakMap<FastifyRequest, ResolvedGuestSession>();

  const guestOf = (guestId: string): Guest => {
    let guest = guests.get(guestId);
    if (guest === undefined) guests.set(guestId, (guest = { connections: 0, presenceConnections: 0, recent: [], refusals: [], chars: [], work: [] }));
    return guest;
  };

  const spent = (log: Array<{ at: number; n: number }>): number => {
    const since = options.now() - timings.rateLimit.windowMs;
    while (log.length > 0 && log[0]!.at <= since) log.shift();
    return log.reduce((sum, entry) => sum + entry.n, 0);
  };

  /** Runs what reads or writes a document, unless the guest has used up the window's time; what it takes counts against it. */
  function metered(conn: Connection, run: () => void): void {
    const guest = guestOf(conn.session.guestId);
    if (spent(guest.work) >= timings.rateLimit.maxWorkMs) return close(conn, REALTIME_CLOSE_CODES.rateLimited, 'rate limited');
    const from = performance.now();
    try {
      run();
    } finally {
      guest.work.push({ at: options.now(), n: performance.now() - from });
    }
  }

  /** Takes a connection off every item's "who is here" list, at once and not when the peer answers the close. */
  const release = (conn: Connection): void => {
    conn.watch?.leave();
    for (const sub of conn.subs.values()) sub.leave();
  };
  const close = (conn: Connection, code: number, reason = ''): void => {
    conn.closing = true;
    release(conn);
    if (conn.socket.readyState === conn.socket.OPEN || conn.socket.readyState === conn.socket.CONNECTING) conn.socket.close(code, reason);
  };
  const end = (conn: Connection, ending: HubGuestDocEnding): void => close(conn, REALTIME_CLOSE_CODES.revoked, ending);
  const sendControl = (conn: Connection, message: SaveSphereGuestDocServerControl): void => {
    if (!conn.closing && conn.socket.readyState === conn.socket.OPEN) conn.socket.send(JSON.stringify(message));
  };
  const sendDocError = (conn: Connection, channel: number, code: SaveSphereDocErrorCode): void =>
    sendControl(conn, { type: 'doc-error', channel, code, message: DOC_ERROR_MESSAGES[code] });
  const sendSync = (sub: Sub, message: Uint8Array): void => {
    const { socket } = sub.conn;
    if (sub.conn.closing || socket.readyState !== socket.OPEN) return;
    if (socket.bufferedAmount > MAX_BUFFERED_BYTES) { close(sub.conn, 1013, 'slow consumer'); return; }
    try { socket.send(encodeFrame(sub.channel, COLLAB_FRAME_SYNC, message), { binary: true }); } catch { close(sub.conn, 1011, 'send failed'); }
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

  function endSub(sub: Sub, code: SaveSphereDocErrorCode): void {
    teardown(sub);
    sub.conn.ended.add(sub.channel);
    sendDocError(sub.conn, sub.channel, code);
  }

  /** The guest's access now; undefined while `savesphere.db` is not there. */
  function accessOf(conn: Connection): GuestAccess | undefined {
    const content = options.contentDb();
    if (content === undefined) return undefined;
    if (conn.access === undefined || conn.accessDb !== content) {
      const resolver = createGrantResolver({ db: content, now: options.now, engine: options.engine });
      conn.accessDb = content;
      conn.access = currentAccess({ db: content, now: options.now, accessMs: timings.checkIntervalMs, resolve: () => resolver.access(conn.session.guestId) });
    }
    return conn.access();
  }

  const capabilitiesOf = (access: GuestAccess, itemId: string): string | null => {
    const item = access.item(itemId);
    return item === null ? null : [...item.capabilities].sort().join(',');
  };

  /** Whether the connection may go on; when not, it is closed with why. Anything that cannot be checked counts as ended. */
  function allowed(conn: Connection): boolean {
    if (conn.closing) return false;
    try {
      if (getAuthorityState(db) === 'transferred') { close(conn, REALTIME_CLOSE_CODES.transferred, 'hub transferred'); return false; }
      if (!options.guests.isSessionLive(conn.session.sessionHash)) { end(conn, 'session-ended'); return false; }
      if (!options.sharingActive()) { end(conn, 'sharing-off'); return false; }
      if (conn.subs.size === 0 && conn.watch === undefined) return true;
      const access = accessOf(conn);
      if (access === undefined) { end(conn, 'sharing-off'); return false; }
      // Watching needs only to read the item: a change of capability leaves it.
      if (conn.watch !== undefined && capabilitiesOf(access, conn.watch.itemId) === null) { end(conn, 'access-ended'); return false; }
      for (const sub of conn.subs.values()) {
        const now = capabilitiesOf(access, sub.itemId);
        if (now === null) { end(conn, 'access-ended'); return false; }
        if (now !== sub.capabilities) { end(conn, 'access-changed'); return false; }
      }
      return true;
    } catch {
      end(conn, 'access-ended');
      return false;
    }
  }

  const reader = (): GuestDocumentReader | undefined => {
    const content = options.contentDb();
    return content === undefined || store === undefined ? undefined : createGuestDocumentReader({ db: content, docs: store });
  };
  const stampOf = (from: GuestDocumentReader, sub: { itemId: string; docId: string }): string => from.revision(sub.itemId, sub.docId)?.stamp ?? '';

  // --- Relay ----------------------------------------------------------------------------------------------------------

  const dirty = new Set<string>();
  let scheduled: NodeJS.Immediate | undefined;

  /** Sends every channel on a changed document what it is missing, computed from the prepared document. */
  function flush(): void {
    scheduled = undefined;
    const docIds = [...dirty];
    dirty.clear();
    for (const docId of docIds) {
      try {
        relay(docId);
      } catch {
        // A document that cannot be read now (purged, or a database closing): the channels learn it at the next check.
      }
    }
  }

  function relay(docId: string): void {
    const subs = [...(rooms.get(docId) ?? [])].filter((sub) => !sub.torn && allowed(sub.conn) && sub.vector !== undefined);
    const first = subs[0];
    const from = reader();
    if (first === undefined || from === undefined || store === undefined) return;
    // `collect: false`: orphaned ink is the materializer's to clear, after its quiet period.
    const read = from.read(first.itemId, docId, { collect: false });
    if (read.status !== 'ok') return;
    // Strokes of deleted blocks are still in the document: they are not sent, and the collection that follows brings this back.
    if (first.kind === 'note-body' && store.hubEdit(first.ref, (doc) => orphanedInkMaps(doc).some((orphan) => orphan.strokes > 0)).result) return;
    const stamp = stampOf(from, first);
    for (const sub of subs) {
      if (sub.torn || sub.vector === undefined || sub.stamp === stamp) continue;
      const vector = store.stateVector(sub.ref);
      sendSync(sub, syncMessage(MESSAGE_UPDATE, store.diffSince(sub.ref, sub.vector)));
      sub.vector = vector;
      sub.stamp = stamp;
    }
  }

  const stopRelay = store?.onApplied((event: DocAppliedEvent) => {
    if (!rooms.has(event.docId)) return;
    dirty.add(event.docId);
    scheduled ??= setImmediate(flush);
  });

  // --- Presence -----------------------------------------------------------------------------------------------------

  const enter = (conn: Connection, itemId: string): (() => void) =>
    options.presence.join(itemId, { kind: 'guest', id: conn.session.guestId, name: presenceName(conn.session.displayName, 'Guest') });

  function tell(conn: Connection): void {
    const watch = conn.watch;
    if (watch === undefined) return;
    const people = options.presence.others(watch.itemId, { kind: 'guest', id: conn.session.guestId });
    const next = JSON.stringify(people);
    if (watch.told === next) return;
    watch.told = next;
    sendControl(conn, { type: 'presence', item: watch.itemId, people });
  }

  function watch(conn: Connection, itemId: string): void {
    const access = accessOf(conn);
    // An item the guest cannot reach and one that does not exist answer alike.
    if (access === undefined || capabilitiesOf(access, itemId) === null) return end(conn, 'access-ended');
    conn.watch?.leave();
    conn.watch = { itemId, leave: enter(conn, itemId), told: undefined };
    tell(conn);
  }

  const moved = new Set<string>();
  let telling: NodeJS.Immediate | undefined;

  function tellWatchers(): void {
    telling = undefined;
    const items = new Set(moved);
    moved.clear();
    for (const conn of connections) if (conn.watch !== undefined && items.has(conn.watch.itemId) && allowed(conn)) tell(conn);
  }

  const stopComments = options.comments?.onChange((itemId) => {
    // `allowed` ends a connection whose watched item the guest can no longer read.
    for (const conn of connections) if (conn.watch?.itemId === itemId && allowed(conn)) sendControl(conn, { type: 'comments', item: itemId });
  });

  const stopPresence = options.presence.onChange((itemId) => {
    moved.add(itemId);
    telling ??= setImmediate(tellWatchers);
  });

  // --- Channels -------------------------------------------------------------------------------------------------------

  function open(conn: Connection, channel: number, itemId: string, requested: string | undefined): void {
    conn.ended.delete(channel);
    const from = reader();
    if (from === undefined || store === undefined) return sendDocError(conn, channel, 'unavailable');
    if (conn.subs.has(channel) || conn.subs.size >= SAVESPHERE_DOC_MAX_CHANNELS) return sendDocError(conn, channel, 'limit');
    const access = accessOf(conn);
    const capabilities = access === undefined ? null : capabilitiesOf(access, itemId);
    // An item the guest cannot reach and one that does not exist answer alike.
    if (access === undefined || capabilities === null) return sendDocError(conn, channel, 'not-found');
    const read = from.read(itemId, requested);
    if (read.status !== 'ok') return sendDocError(conn, channel, read.status === 'missing' ? 'not-found' : 'unavailable');
    for (const existing of conn.subs.values()) if (existing.docId === read.docId) return sendDocError(conn, channel, 'limit');
    const ref: DocRef = { itemId, docId: read.docId };
    const seq = store.ensureDoc(ref);
    const sub: Sub = { conn, channel, itemId, docId: read.docId, kind: read.kind, ref, capabilities, vector: undefined, stamp: '', torn: false, leave: enter(conn, itemId) };
    conn.subs.set(channel, sub);
    const room = rooms.get(read.docId) ?? new Set<Sub>();
    room.add(sub);
    rooms.set(read.docId, room);
    sendControl(conn, { type: 'opened', channel, item: itemId, seq, writable: access.can(itemId, 'edit'), ...(requested === undefined ? {} : { doc: requested }) });
    sendSync(sub, syncMessage(MESSAGE_STEP1, store.stateVector(ref)));
  }

  /** The guest's step 1: the prepared document, as what their vector misses. */
  function answer(sub: Sub, vector: Uint8Array): void {
    const from = reader();
    if (from === undefined || store === undefined) return endSub(sub, 'unavailable');
    const read = from.read(sub.itemId, sub.docId);
    if (read.status !== 'ok') return endSub(sub, read.status === 'missing' ? 'not-found' : 'unavailable');
    const held = store.stateVector(sub.ref);
    sendSync(sub, syncMessage(MESSAGE_STEP2, store.diffSince(sub.ref, vector)));
    sub.vector = held;
    sub.stamp = stampOf(from, sub);
  }

  function refuse(sub: Sub, reason: HubGuestDocRefusal, ip: string): void {
    const { conn } = sub;
    const guest = guestOf(conn.session.guestId);
    const at = options.now();
    guest.refusals = guest.refusals.filter((time) => time > at - 3_600_000);
    if (guest.refusals.length < AUDITED_REFUSALS_PER_HOUR) {
      guest.refusals.push(at);
      audit(db, { event: 'guest.refused', outcome: 'denied', actorKind: 'guest', actorId: conn.session.guestId, ip, detail: { purpose: 'doc-write', reason, itemId: sub.itemId }, now: at });
    }
    sendControl(conn, { type: 'refused', channel: sub.channel, reason });
    close(conn, HUB_GUEST_DOC_CLOSE_REFUSED, reason);
  }

  /** A step 2 or an update from the guest. */
  function write(sub: Sub, update: Uint8Array, ip: string): void {
    const { conn } = sub;
    const content = options.contentDb();
    const from = reader();
    const access = accessOf(conn);
    if (content === undefined || from === undefined || access === undefined || store === undefined) return endSub(sub, 'unavailable');
    const before = stampOf(from, sub);
    // A PDF layer whose attachment went to the trash is no longer part of the item.
    if (before === '') return endSub(sub, 'not-found');
    let decoded: DecodedUpdate;
    try { decoded = Y.decodeUpdate(update); } catch { return refuse(sub, 'invalid-update', ip); }
    try {
      // What changes nothing (the handshake's empty answer) and what a viewer may not send are both settled before anything reads the whole document.
      const effect = store.updateEffect(sub.ref, decoded);
      if (!effect.changes) return sendControl(conn, { type: 'ack', channel: sub.channel, seq: store.ensureDoc(sub.ref), duplicate: true });
      const writable = access.can(sub.itemId, 'edit');
      if (!writable) return refuse(sub, 'read-only', ip);
      const guest = guestOf(conn.session.guestId);
      const typed = spent(guest.chars);
      if (typed > 0 && typed + effect.chars > timings.rateLimit.maxChars) return close(conn, REALTIME_CLOSE_CODES.rateLimited, 'rate limited');
      const used = guestDocUsage(content, conn.session.guestId, new Date(options.now()).toISOString());
      const { quota } = timings;
      if (
        used.dayBytes + update.byteLength > quota.dayBytes || used.totalBytes + update.byteLength > quota.totalBytes
        || used.dayChars + effect.chars > quota.dayChars || used.totalChars + effect.chars > quota.totalChars
      ) return refuse(sub, 'quota', ip);
      guest.chars.push({ at: options.now(), n: effect.chars });
      // A document waiting for an update that has not arrived is neither served nor written by a guest.
      if (store.hubEdit(sub.ref, hasPending).result) return endSub(sub, 'unavailable');
      const verdict = validateGuestWrite({
        state: store.diffSince(sub.ref, EMPTY_VECTOR), update, kind: sub.kind, docId: sub.docId, itemId: sub.itemId, guestId: conn.session.guestId, db: content,
        writable, canRead: (itemId) => access.item(itemId) !== null,
      });
      if (verdict.status === 'refused') return refuse(sub, verdict.reason, ip);
      if (verdict.status === 'noop') return sendControl(conn, { type: 'ack', channel: sub.channel, seq: store.ensureDoc(sub.ref), duplicate: true });
      const applied = store.applyUpdate(sub.ref, update, null, { source: sub, guest: { ...verdict.write, shares: access.shareIdsOfItem(sub.itemId), chars: effect.chars } });
      if (sub.vector !== undefined) {
        sub.vector = advance(sub.vector, update);
        // Their own write is not sent back; anything else that is still unsent keeps the older stamp.
        if (sub.stamp === before) sub.stamp = stampOf(from, sub);
      }
      sendControl(conn, { type: 'ack', channel: sub.channel, seq: applied.seq, duplicate: applied.duplicate });
    } catch (error) {
      if (!(error instanceof DocError)) throw error;
      if (error.code === 'not-found' || error.code === 'unsupported-type') return endSub(sub, 'not-found');
      return refuse(sub, error.code === 'invalid-update' ? 'invalid-update' : 'too-large', ip);
    }
  }

  /** False for a message that is not valid sync protocol. */
  function handleSync(sub: Sub, payload: Uint8Array, ip: string): boolean {
    const decoder = decoding.createDecoder(payload);
    const type = decoding.readVarUint(decoder);
    if (type !== MESSAGE_STEP1 && type !== MESSAGE_STEP2 && type !== MESSAGE_UPDATE) return false;
    const body = decoding.readVarUint8Array(decoder);
    if (decoding.hasContent(decoder)) return false;
    metered(sub.conn, () => {
      if (type === MESSAGE_STEP1) answer(sub, body);
      else write(sub, body, ip);
    });
    return true;
  }

  // --- Connections ----------------------------------------------------------------------------------------------------

  const isPresence = (request: FastifyRequest): boolean => (request.query as { presence?: unknown }).presence === '1';

  const authHook = async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> => {
    const refused = (status: 401 | 403, message: string): FastifyReply =>
      reply.code(status).type('application/json').header('Cache-Control', 'no-store').send(envelope(status === 403 ? 'forbidden' : 'unauthorized', message));
    const cookies = parseCookies(request.headers.cookie);
    const token = cookies.values.get(GUEST_COOKIE);
    const origin = request.headers.origin;
    const site = request.headers['sec-fetch-site'];
    if (token === undefined || cookies.duplicates.has(GUEST_COOKIE) || request.headers.authorization !== undefined) return refused(401, 'Authentication is required.');
    if (typeof origin !== 'string' || !options.hostGuard.isRequestAllowed(request) || !options.hostGuard.originMatches(request, origin) || (site !== undefined && site !== 'same-origin')) {
      return refused(401, 'Authentication is required.');
    }
    const session = options.guests.resolveSession(token);
    if (session === null) return refused(401, 'Authentication is required.');
    if (!options.sharingActive()) return refused(403, 'Sharing is not turned on.');
    const wait = options.limiter.checkGuest(session.guestId);
    if (wait > 0) return tooMany(reply, wait);
    const open = guestOf(session.guestId);
    if ((isPresence(request) ? open.presenceConnections : open.connections) >= timings.maxConnections) return tooMany(reply, Math.ceil(timings.rateLimit.windowMs / 1000));
    sessions.set(request, session);
    return undefined;
  };

  function handleConnection(socket: WebSocket, session: ResolvedGuestSession, ip: string, presenceOnly: boolean): void {
    const guest = guestOf(session.guestId);
    const conn: Connection = {
      socket, session, helloed: false, closing: false, subs: new Map(), ended: new Set(), timers: [], idle: undefined, access: undefined, accessDb: undefined, presenceOnly, watch: undefined,
    };
    connections.add(conn);
    const count = (by: number): number => (presenceOnly ? (guest.presenceConnections += by) : (guest.connections += by));
    count(1);

    const armIdle = (ms: number, code: number): void => {
      if (conn.idle) clearTimeout(conn.idle);
      conn.idle = setTimeout(() => close(conn, code, 'timeout'), ms);
    };
    const check = setInterval(() => { allowed(conn); }, timings.checkIntervalMs);
    check.unref();
    conn.timers.push(check);

    socket.on('close', () => {
      conn.closing = true;
      connections.delete(conn);
      count(-1);
      release(conn);
      for (const timer of conn.timers) clearInterval(timer);
      if (conn.idle) clearTimeout(conn.idle);
      for (const sub of [...conn.subs.values()]) teardown(sub);
    });
    socket.on('error', () => { /* the close handler cleans up */ });
    // Upgrades that raced past the check in the auth hook.
    if (count(0) > timings.maxConnections) return close(conn, REALTIME_CLOSE_CODES.rateLimited, 'too many connections');
    armIdle(timings.helloTimeoutMs, REALTIME_CLOSE_CODES.protocolError);

    const protocolError = (): void => close(conn, REALTIME_CLOSE_CODES.protocolError, 'invalid message');

    socket.on('message', (data: Buffer, isBinary: boolean) => {
      // Frames still in flight after a close (a refused write among them) are never acted on.
      if (conn.closing) return;
      const at = options.now();
      guest.recent = guest.recent.filter((entry) => entry.at > at - timings.rateLimit.windowMs);
      guest.recent.push({ at, bytes: data.length });
      if (guest.recent.length > timings.rateLimit.max || guest.recent.reduce((sum, entry) => sum + entry.bytes, 0) > timings.rateLimit.maxBytes) {
        return close(conn, REALTIME_CLOSE_CODES.rateLimited, 'rate limited');
      }
      if (!allowed(conn)) return;

      if (isBinary) {
        if (conn.presenceOnly || !conn.helloed || data.length > SAVESPHERE_DOC_MAX_FRAME_BYTES) return protocolError();
        armIdle(timings.idleTimeoutMs, REALTIME_CLOSE_CODES.heartbeatTimeout);
        const frame = decodeFrame(data);
        if (frame === null || frame.kind !== COLLAB_FRAME_SYNC) return protocolError();
        const sub = conn.subs.get(frame.channel);
        if (sub === undefined) return conn.ended.has(frame.channel) ? undefined : protocolError();
        try {
          if (!handleSync(sub, frame.payload, ip)) protocolError();
        } catch {
          protocolError();
        }
        return;
      }

      if (data.length > SAVESPHERE_DOC_MAX_CONTROL_BYTES) return protocolError();
      let message: unknown;
      try { message = JSON.parse(data.toString('utf8')); } catch { return protocolError(); }
      if (!Value.Check(conn.presenceOnly ? SaveSphereGuestPresenceClientControl : SaveSphereDocClientControl, message)) return protocolError();
      const control = message as SaveSphereDocClientControl | SaveSphereGuestPresenceClientControl;

      if (!conn.helloed) {
        if (control.type !== 'hello') return close(conn, REALTIME_CLOSE_CODES.protocolError, 'hello required');
        const compat = checkProtocolCompatibility(
          { protocolVersion: HUB_PROTOCOL_VERSION, minClientProtocol: HUB_MIN_CLIENT_PROTOCOL },
          { protocolVersion: control.protocolVersion, minHubProtocol: control.minHubProtocol },
        );
        if (compat !== 'compatible' || control.protocolVersion < 3) {
          sendControl(conn, { type: 'error', code: 'unsupported-protocol' });
          return close(conn, REALTIME_CLOSE_CODES.unsupportedProtocol, 'unsupported protocol');
        }
        conn.helloed = true;
        armIdle(timings.idleTimeoutMs, REALTIME_CLOSE_CODES.heartbeatTimeout);
        return sendControl(conn, { type: 'welcome', protocolVersion: HUB_PROTOCOL_VERSION, sessionKind: 'guest', heartbeatIntervalMs: timings.heartbeatIntervalMs });
      }

      armIdle(timings.idleTimeoutMs, REALTIME_CLOSE_CODES.heartbeatTimeout);
      switch (control.type) {
        case 'hello': return close(conn, REALTIME_CLOSE_CODES.protocolError, 'duplicate hello');
        case 'heartbeat': return;
        case 'watch':
          try { watch(conn, control.item); } catch { end(conn, 'access-ended'); }
          return;
        case 'open':
          try { metered(conn, () => open(conn, control.channel, control.item, control.doc)); } catch { sendDocError(conn, control.channel, 'unavailable'); }
          return;
        case 'close': {
          conn.ended.delete(control.channel);
          const sub = conn.subs.get(control.channel);
          if (sub) teardown(sub);
          return;
        }
      }
    });
  }

  app.addHook('preClose', async () => {
    if (scheduled) clearImmediate(scheduled);
    stopPresence();
    stopComments?.();
    if (telling) clearImmediate(telling);
    for (const conn of [...connections]) {
      close(conn, 1001, 'server shutting down');
      for (const timer of conn.timers) clearInterval(timer);
      if (conn.idle) clearTimeout(conn.idle);
      for (const sub of [...conn.subs.values()]) teardown(sub);
    }
  });
  app.addHook('onClose', async () => { stopRelay?.(); });

  // `@fastify/websocket` is registered once by the WebSocket host (ws-host.ts) before this scope loads.
  app.register(async (scope) => {
    scope.get(HUB_GUEST_DOC_PATH, { websocket: true, preValidation: authHook }, (socket, request) => {
      const session = sessions.get(request);
      if (!session) { socket.close(REALTIME_CLOSE_CODES.unauthorized, 'unauthorized'); return; }
      handleConnection(socket, session, request.ip, isPresence(request));
    });
  });
}

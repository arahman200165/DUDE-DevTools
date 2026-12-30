import Type, { type Static } from 'typebox';
import { HUB_REALTIME_DEPTH_PROTOCOL } from './protocol.js';
import { PresenceActivity, PresenceEntry } from './presence.schema.js';
import { NotificationEventData } from './notifications.schema.js';
import { SaveSphereItemPresence } from './savesphere-presence.schema.js';
import { OWNER_VIEW_TOPICS } from './owner-view-topics.js';
import type { OwnerViewTopic } from './owner-view-topics.js';

/** The authenticated Hub WebSocket (PD-034). No synchronization rides on it in 31C. */
export const HUB_REALTIME_PATH = '/api/v1/realtime';
export const REALTIME_HEARTBEAT_INTERVAL_MS = 25_000;
/** The shortest and longest heartbeat period a client will run, whatever a Hub announces. */
export const REALTIME_HEARTBEAT_MIN_MS = 1_000;
export const REALTIME_HEARTBEAT_MAX_MS = 5 * 60_000;

/**
 * The period for a socket's heartbeat timer. A Hub announces `heartbeatIntervalMs` in its welcome frame; that value is remote
 * input, so a hostile or broken server could otherwise make a client fire a send every millisecond (or never, for `Infinity`/`NaN`).
 * A missing, non-numeric or non-positive value falls back to `fallbackMs`; anything else is clamped to the min/max above.
 */
export function heartbeatIntervalMs(announced: unknown, fallbackMs: number = REALTIME_HEARTBEAT_INTERVAL_MS): number {
  if (typeof announced !== 'number' || !Number.isFinite(announced) || announced <= 0) return fallbackMs;
  return Math.min(REALTIME_HEARTBEAT_MAX_MS, Math.max(REALTIME_HEARTBEAT_MIN_MS, announced));
}
export const REALTIME_IDLE_TIMEOUT_MS = 60_000;
export const REALTIME_HELLO_TIMEOUT_MS = 10_000;
export const REALTIME_MAX_MESSAGE_BYTES = 16 * 1024;

export const REALTIME_CLOSE_CODES = {
  unauthorized: 4001,
  revoked: 4003,
  /** The Hub was retired by `backup create --for-transfer` (PD-071); every socket is closed with this code. */
  transferred: 4004,
  unsupportedProtocol: 4008,
  heartbeatTimeout: 4009,
  protocolError: 4010,
  rateLimited: 4029,
} as const;
export type RealtimeCloseCode = (typeof REALTIME_CLOSE_CODES)[keyof typeof REALTIME_CLOSE_CODES];

const SpkiSha256 = Type.String({ pattern: '^[A-Za-z0-9_-]{43}$' });

export const RealtimeClientMessage = Type.Union([
  Type.Object({ type: Type.Literal('hello'), protocolVersion: Type.Integer({ minimum: 1 }), minHubProtocol: Type.Integer({ minimum: 1 }) }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('heartbeat') }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('tls-pin-ack'), spkiSha256: SpkiSha256 }, { additionalProperties: false }),
  /** Protocol 3 (PD-108): sent only to a Hub whose welcome declared protocol 3, and only when the device opted in. */
  Type.Object({ type: Type.Literal('activity'), activity: Type.Union([PresenceActivity, Type.Null()]) }, { additionalProperties: false }),
]);
export type RealtimeClientMessage = Static<typeof RealtimeClientMessage>;

export const REALTIME_SESSION_KINDS = ['owner-cookie', 'owner-bearer', 'device'] as const;
export const REALTIME_EVENTS = ['device-registry-changed', 'session-revoked', 'device-revoked', 'tls-next-pin', 'owner-recovered', 'changes-available', 'web-access-changed', 'presence-changed', 'owner-view-changed', 'notification', 'item-presence', 'item-comments'] as const;

export const RealtimeServerMessage = Type.Union([
  Type.Object({
    type: Type.Literal('welcome'),
    protocolVersion: Type.Integer({ minimum: 1 }),
    sessionKind: Type.Union([Type.Literal('owner-cookie'), Type.Literal('owner-bearer'), Type.Literal('device')]),
    deviceId: Type.Union([Type.String(), Type.Null()]),
    heartbeatIntervalMs: Type.Integer({ minimum: 1 }),
    tls: Type.Object({ spkiSha256: SpkiSha256, nextSpkiSha256: Type.Union([SpkiSha256, Type.Null()]), proxySpkiSha256: Type.Optional(Type.Array(SpkiSha256)) }),
    /** Authority epoch of the Hub. Absent on Hubs that predate authority epochs. */
    authorityEpoch: Type.Optional(Type.Integer({ minimum: 1 })),
  }),
  Type.Object({
    type: Type.Literal('event'),
    event: Type.Union([Type.Literal('device-registry-changed'), Type.Literal('session-revoked'), Type.Literal('device-revoked'), Type.Literal('tls-next-pin'), Type.Literal('owner-recovered'), Type.Literal('changes-available'), Type.Literal('web-access-changed'), Type.Literal('presence-changed'), Type.Literal('owner-view-changed'), Type.Literal('notification'), Type.Literal('item-presence'), Type.Literal('item-comments')]),
    data: Type.Record(Type.String(), Type.Unknown()),
  }),
  Type.Object({ type: Type.Literal('error'), code: Type.String() }),
]);
export type RealtimeServerMessage = Static<typeof RealtimeServerMessage>;

/** Payload of the changes-available event (device sockets and owner cookie sockets, PD-054): the environment head revision. */
export const ChangesAvailableData = Type.Object({ revision: Type.Integer({ minimum: 0 }) });
export type ChangesAvailableData = Static<typeof ChangesAvailableData>;

export type RealtimeEvent = (typeof REALTIME_EVENTS)[number];

export { OWNER_VIEW_TOPICS, isOwnerViewTopic } from './owner-view-topics.js';
export type { OwnerViewTopic } from './owner-view-topics.js';

/**
 * The payload of each realtime event. The wire schema keeps `data` an open record so a client tolerates fields added
 * later; the Hub sends exactly these shapes.
 */
export const RealtimeEventData = {
  'device-registry-changed': Type.Object({
    deviceId: Type.String(),
    change: Type.Union([Type.Literal('enrolled'), Type.Literal('renamed'), Type.Literal('revoked'), Type.Literal('unenrolled'), Type.Literal('recovery-trust'), Type.Literal('updated'), Type.Literal('presence')]),
  }),
  'session-revoked': Type.Object({ sessionId: Type.String() }),
  'device-revoked': Type.Object({ deviceId: Type.String() }),
  'tls-next-pin': Type.Object({ spkiSha256: SpkiSha256, kind: Type.Optional(Type.Literal('proxy')) }),
  'owner-recovered': Type.Object({ deviceId: Type.String(), at: Type.String() }),
  'changes-available': ChangesAvailableData,
  'web-access-changed': Type.Object({}),
  'presence-changed': PresenceEntry,
  'owner-view-changed': Type.Object({ topic: Type.Unsafe<OwnerViewTopic>({ type: 'string', enum: [...OWNER_VIEW_TOPICS] }) }),
  /** A Hub notification was created (PD-109); sent to owner sockets and to device sockets holding the notification-reader grant (PD-110). */
  'notification': NotificationEventData,
  /** Who else has one item open (32-SS6, PD-275); owner browser (cookie) sockets only. */
  'item-presence': SaveSphereItemPresence,
  /** An item's comments changed (32-SS6, Milestone 1073; owner browser sockets only): the id alone, so the page reads the threads again. */
  'item-comments': Type.Object({ itemId: Type.String({ pattern: '^[A-Za-z0-9_-]{1,64}$' }) }),
} satisfies Record<RealtimeEvent, unknown>;
export type RealtimeEventDataOf<E extends RealtimeEvent> = Static<(typeof RealtimeEventData)[E]>;

/**
 * Events introduced in 31J. They reach only sockets whose hello declared protocol 3 or later, because shipped clients
 * validate every event against the contract they were built with and would drop the connection (PD-100).
 */
export const REALTIME_DEPTH_EVENTS: readonly RealtimeEvent[] = ['presence-changed', 'owner-view-changed', 'notification', 'item-presence', 'item-comments'];

export function realtimeEventAllowed(event: RealtimeEvent, clientProtocol: number, depthEvents: readonly RealtimeEvent[] = REALTIME_DEPTH_EVENTS): boolean {
  return clientProtocol >= HUB_REALTIME_DEPTH_PROTOCOL || !depthEvents.includes(event);
}

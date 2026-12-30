import Type, { type Static } from 'typebox';
import type { HubGuestDocRefusal } from './guest-paths.js';
import { SaveSpherePresencePeople } from './savesphere-presence.schema.js';
import { HUB_GUEST_DOC_REFUSALS } from './guest-paths.js';

/**
 * The SaveSphere document socket (32-SS2, Milestone 866, PD-158, PD-161, PD-176). A WebSocket for the Yjs clients of a rich note (the web
 * and the Electron editor): JSON control frames (text) travel next to binary frames laid out as the collaboration socket's
 * `[channel][kind: 0 sync][y-protocols payload]` (the codec lives in `@dude-devtools/collab-doc`; contracts cannot depend on it). Credential: an owner
 * cookie or owner bearer session, checked before the upgrade (a device token is refused: devices sync documents over the HTTP log of
 * Milestone 867); anything else is a plain 401 and never becomes a socket. Hello and close codes are those of the realtime socket
 * (`REALTIME_CLOSE_CODES`).
 *
 * Catch-up is state-vector based and only here (PD-158): after `opened` the Hub sends sync step 1 with its state vector, answers a client
 * step 1 with the missing diff as step 2, and applies a client step 2 or update. Every applied client update is answered with an `ack`
 * carrying the Hub's per-document sequence number (the editor's "saved to Hub" state, PD-164); every other socket of the same item receives
 * the update as a sync update frame. An update over the PD-161 ceilings is answered with a `doc-error` and the channel stays open.
 *
 * Document kinds (32-SS4, Milestone 967, PD-218): `open` takes an optional `doc` (a `doc_id`) beside the item. Without it the channel is the item's `note-body`, the only document there was
 * before 32-SS4; with it the channel is that document of the item (its `canvas`, or one of its `pdf-annotations` layers). `opened` echoes `doc` only when the client sent it. One channel per document
 * on a connection; the PD-161 ceilings apply to each document on its own.
 */
export const HUB_SAVESPHERE_DOC_PATH = '/api/v1/savesphere/doc';

/** A binary frame larger than this closes the connection with the protocol-error code (a frame within it that breaks a ceiling is a typed `doc-error`). */
export const SAVESPHERE_DOC_MAX_FRAME_BYTES = 512 * 1024;
/** Largest JSON control frame. */
export const SAVESPHERE_DOC_MAX_CONTROL_BYTES = 1024;
/** Items one connection can have open; channels are numbered 1 to this value. */
export const SAVESPHERE_DOC_MAX_CHANNELS = 8;
/** At most this many frames (control and binary) per connection per window, or the connection is closed with the rate-limited code. */
export const SAVESPHERE_DOC_RATE_LIMIT_FRAMES = 600;
export const SAVESPHERE_DOC_RATE_LIMIT_WINDOW_MS = 10_000;
/** At most this many inbound bytes per connection per window (the same close code). */
export const SAVESPHERE_DOC_RATE_LIMIT_BYTES = 8 * 1024 * 1024;

const Channel = Type.Integer({ minimum: 1, maximum: SAVESPHERE_DOC_MAX_CHANNELS });
const ItemId = Type.String({ pattern: '^[A-Za-z0-9_-]{1,64}$' });
/** A `doc_id` (PD-218): `<kind>:<item or attachment id>` and, for `pdf-annotations`, `:<sha256>`. Mirrors `docKindOfId` in `@dude-devtools/savesphere` (a parity spec pins them). */
export const SAVESPHERE_DOC_ID_PATTERN = '^((note-body|canvas):[A-Za-z0-9_-]{1,64}|pdf-annotations:[A-Za-z0-9_-]{1,64}:[0-9a-f]{64})$';
export const SAVESPHERE_DOC_ID_MAX_LENGTH = 160;
export const SAVESPHERE_DOC_KINDS = ['note-body', 'canvas', 'pdf-annotations'] as const;
export type SaveSphereDocKind = (typeof SAVESPHERE_DOC_KINDS)[number];
export const SaveSphereDocId = Type.String({ pattern: SAVESPHERE_DOC_ID_PATTERN, maxLength: SAVESPHERE_DOC_ID_MAX_LENGTH });

export const SAVESPHERE_DOC_ERROR_CODES = ['not-found', 'unsupported-type', 'update-too-large', 'doc-too-large', 'invalid-update', 'limit', 'unavailable'] as const;
export type SaveSphereDocErrorCode = (typeof SAVESPHERE_DOC_ERROR_CODES)[number];

export const SaveSphereDocClientControl = Type.Union([
  Type.Object({ type: Type.Literal('hello'), protocolVersion: Type.Integer({ minimum: 1 }), minHubProtocol: Type.Integer({ minimum: 1 }) }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('open'), channel: Channel, item: ItemId, doc: Type.Optional(SaveSphereDocId) }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('close'), channel: Channel }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('heartbeat') }, { additionalProperties: false }),
]);
export type SaveSphereDocClientControl = Static<typeof SaveSphereDocClientControl>;

export const SaveSphereDocServerControl = Type.Union([
  Type.Object({
    type: Type.Literal('welcome'),
    protocolVersion: Type.Integer({ minimum: 1 }),
    sessionKind: Type.Union([Type.Literal('owner-cookie'), Type.Literal('owner-bearer')]),
    heartbeatIntervalMs: Type.Integer({ minimum: 1 }),
  }, { additionalProperties: false }),
  /** `seq` is the newest update number of the document when it was opened. */
  Type.Object({ type: Type.Literal('opened'), channel: Channel, item: ItemId, doc: Type.Optional(SaveSphereDocId), seq: Type.Integer({ minimum: 0 }) }, { additionalProperties: false }),
  /** The Hub applied (or recognized as already applied, `duplicate`) the client's update and numbered it `seq`. */
  Type.Object({ type: Type.Literal('ack'), channel: Channel, seq: Type.Integer({ minimum: 0 }), duplicate: Type.Boolean() }, { additionalProperties: false }),
  Type.Object({
    type: Type.Literal('doc-error'),
    channel: Channel,
    code: Type.Unsafe<SaveSphereDocErrorCode>({ type: 'string', enum: [...SAVESPHERE_DOC_ERROR_CODES] }),
    message: Type.Optional(Type.String({ maxLength: 200 })),
  }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('error'), code: Type.String({ maxLength: 64 }) }, { additionalProperties: false }),
]);
export type SaveSphereDocServerControl = Static<typeof SaveSphereDocServerControl>;

/** What the Hub sends on the guest document socket (32-SS6, Milestone 1068). The client sends `SaveSphereDocClientControl`. */
export const SaveSphereGuestDocServerControl = Type.Union([
  Type.Object({ type: Type.Literal('welcome'), protocolVersion: Type.Integer({ minimum: 1 }), sessionKind: Type.Literal('guest'), heartbeatIntervalMs: Type.Integer({ minimum: 1 }) }, { additionalProperties: false }),
  /** `writable` is whether the guest may edit; a write on a channel that is not writable closes the socket. */
  Type.Object({ type: Type.Literal('opened'), channel: Channel, item: ItemId, doc: Type.Optional(SaveSphereDocId), seq: Type.Integer({ minimum: 0 }), writable: Type.Boolean() }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('ack'), channel: Channel, seq: Type.Integer({ minimum: 0 }), duplicate: Type.Boolean() }, { additionalProperties: false }),
  /** On a presence socket: who else has the watched item open (Milestone 1072, PD-275), sent after `watch` and on every change. */
  Type.Object({ type: Type.Literal('presence'), item: ItemId, people: SaveSpherePresencePeople }, { additionalProperties: false }),
  /** Presence sockets only (Milestone 1073): the watched item's comments changed; read the threads again. */
  Type.Object({ type: Type.Literal('comments'), item: ItemId }, { additionalProperties: false }),
  /** Sent just before the Hub closes the socket over a write it refused. */
  Type.Object({ type: Type.Literal('refused'), channel: Channel, reason: Type.Unsafe<HubGuestDocRefusal>({ type: 'string', enum: [...HUB_GUEST_DOC_REFUSALS] }) }, { additionalProperties: false }),
  Type.Object({
    type: Type.Literal('doc-error'),
    channel: Channel,
    code: Type.Unsafe<SaveSphereDocErrorCode>({ type: 'string', enum: [...SAVESPHERE_DOC_ERROR_CODES] }),
    message: Type.Optional(Type.String({ maxLength: 200 })),
  }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('error'), code: Type.String({ maxLength: 64 }) }, { additionalProperties: false }),
]);
export type SaveSphereGuestDocServerControl = Static<typeof SaveSphereGuestDocServerControl>;

import Type, { type Static } from 'typebox';
import { SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';

/**
 * Sharing, the OWNER side (32-SS6, Milestone 1054; PD-269, PD-271, PD-272, PD-279, PD-280): guests, invites, shares, presets and the sharing switch. These are the wire shapes only; the routes and their client
 * methods arrive with Milestone 1059. Nothing here is ever answered to a guest or a public visitor: they get the separate shapes of `savesphere-guest-view.schema.ts`.
 *
 * The closed sets and bounds are a structural copy of `packages/savesphere/src/sharing/` (the contracts depend on no SaveSphere package); `apps/hub/src/savesphere/sharing/sharing-contract-parity.spec.ts` pins them.
 * No shape carries a token hash or the Google subject; the one-time invite link appears only in the answer to creating the invite.
 */

export const SAVESPHERE_SHARE_CAPABILITIES = ['comment', 'edit', 'add', 'tasks', 'move', 'trash', 'organize', 'history', 'download', 'search', 'aiText'] as const;
export const SAVESPHERE_SHARE_TARGET_KINDS = ['item', 'notebook', 'saved-search', 'view', 'task-list'] as const;
export const SAVESPHERE_TASK_LIST_SOURCES = ['notebook', 'view'] as const;
export const SAVESPHERE_GUEST_AI_POLICIES = ['full', 'read', 'excluded'] as const;
export const SAVESPHERE_GUEST_STATES = ['invited', 'bound', 'revoked'] as const;
export const SAVESPHERE_INVITE_STATES = ['live', 'consumed', 'expired', 'revoked'] as const;
export const SAVESPHERE_SHARING_LIMITS = {
  guests: 25,
  shares: 200,
  includedItemsPerShare: 1000,
  ownerPresets: 50,
  presetNameMaxLength: 80,
  guestDisplayNameMaxLength: 80,
  guestEmailMaxLength: 254,
} as const;

const strEnum = <T extends readonly string[]>(values: T) => Type.Unsafe<T[number]>(Type.String({ enum: [...values] }));
const closed = { additionalProperties: false } as const;

const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN, maxLength: 64 });
const Instant = Type.String({ minLength: 1, maxLength: 40 });
const NullableInstant = Type.Union([Instant, Type.Null()]);
const Email = Type.String({ pattern: '^[^\\s@]+@[^\\s@]+$', maxLength: SAVESPHERE_SHARING_LIMITS.guestEmailMaxLength });
const DisplayName = Type.String({ maxLength: SAVESPHERE_SHARING_LIMITS.guestDisplayNameMaxLength });
const PresetName = Type.String({ minLength: 1, maxLength: SAVESPHERE_SHARING_LIMITS.presetNameMaxLength });

export const SaveSphereShareCapabilities = Type.Array(strEnum(SAVESPHERE_SHARE_CAPABILITIES), { maxItems: SAVESPHERE_SHARE_CAPABILITIES.length, uniqueItems: true });
export type SaveSphereShareCapabilities = Static<typeof SaveSphereShareCapabilities>;

export const SaveSphereShareTarget = Type.Union([
  Type.Object({ kind: strEnum(['item', 'notebook', 'saved-search', 'view'] as const), id: Id }, closed),
  Type.Object({ kind: Type.Literal('task-list'), source: strEnum(SAVESPHERE_TASK_LIST_SOURCES), id: Id }, closed),
]);
export type SaveSphereShareTarget = Static<typeof SaveSphereShareTarget>;

// ---- Guests and invites -------------------------------------------------------------------------------------------------------------------------------

export const SaveSphereGuest = Type.Object({
  guestId: Id,
  email: Email,
  displayName: DisplayName,
  state: strEnum(SAVESPHERE_GUEST_STATES),
  createdAt: Instant,
  boundAt: NullableInstant,
  lastSeenAt: NullableInstant,
  revokedAt: NullableInstant,
  liveSessions: Type.Integer({ minimum: 0 }),
  shareIds: Type.Array(Id, { maxItems: SAVESPHERE_SHARING_LIMITS.shares }),
}, closed);
export type SaveSphereGuest = Static<typeof SaveSphereGuest>;

/** A guest's session as the owner sees it; `sessionId` is the public handle (a prefix of the hash), never the credential. */
export const SaveSphereGuestSession = Type.Object({
  sessionId: Type.String({ minLength: 1, maxLength: 32 }),
  createdAt: Instant,
  lastActiveAt: Instant,
  expiresAt: Instant,
  userAgent: Type.Union([Type.String({ maxLength: 256 }), Type.Null()]),
  ip: Type.Union([Type.String({ maxLength: 64 }), Type.Null()]),
}, closed);
export type SaveSphereGuestSession = Static<typeof SaveSphereGuestSession>;

export const SaveSphereGuestInvite = Type.Object({
  inviteId: Id,
  guestId: Id,
  email: Email,
  shareId: Id,
  state: strEnum(SAVESPHERE_INVITE_STATES),
  createdAt: Instant,
  expiresAt: Instant,
  consumedAt: NullableInstant,
}, closed);
export type SaveSphereGuestInvite = Static<typeof SaveSphereGuestInvite>;

export const SaveSphereGuestsResponse = Type.Object({
  guests: Type.Array(SaveSphereGuest),
  invites: Type.Array(SaveSphereGuestInvite),
}, closed);
export type SaveSphereGuestsResponse = Static<typeof SaveSphereGuestsResponse>;

export const SaveSphereGuestSessionsResponse = Type.Object({ sessions: Type.Array(SaveSphereGuestSession) }, closed);
export type SaveSphereGuestSessionsResponse = Static<typeof SaveSphereGuestSessionsResponse>;

export const SaveSphereGuestInviteCreateRequest = Type.Object({ email: Email, shareId: Id, displayName: Type.Optional(DisplayName) }, closed);
export type SaveSphereGuestInviteCreateRequest = Static<typeof SaveSphereGuestInviteCreateRequest>;

/** `link` carries the one-time token and is answered only here; the Hub keeps its hash. */
export const SaveSphereGuestInviteCreateResponse = Type.Object({
  guest: SaveSphereGuest,
  invite: SaveSphereGuestInvite,
  link: Type.String({ minLength: 1, maxLength: 2048 }),
}, closed);
export type SaveSphereGuestInviteCreateResponse = Static<typeof SaveSphereGuestInviteCreateResponse>;

// ---- Shares -------------------------------------------------------------------------------------------------------------------------------------------

const IncludedItemIds = Type.Array(Id, { maxItems: SAVESPHERE_SHARING_LIMITS.includedItemsPerShare, uniqueItems: true });
const MemberGuestIds = Type.Array(Id, { maxItems: SAVESPHERE_SHARING_LIMITS.guests, uniqueItems: true });

export const SaveSphereShare = Type.Object({
  id: Id,
  target: SaveSphereShareTarget,
  capabilities: SaveSphereShareCapabilities,
  aiPolicy: strEnum(SAVESPHERE_GUEST_AI_POLICIES),
  /** Null is never. */
  expiresAt: NullableInstant,
  includedItemIds: IncludedItemIds,
  memberGuestIds: MemberGuestIds,
  revision: Type.Integer({ minimum: 1 }),
  createdAt: Instant,
  updatedAt: Instant,
  revokedAt: NullableInstant,
}, closed);
export type SaveSphereShare = Static<typeof SaveSphereShare>;

export const SaveSphereSharesResponse = Type.Object({ shares: Type.Array(SaveSphereShare) }, closed);
export type SaveSphereSharesResponse = Static<typeof SaveSphereSharesResponse>;

/** The capabilities are sent in full (a preset only fills the dialog). An omitted `aiPolicy` takes the global default. */
export const SaveSphereShareCreateRequest = Type.Object({
  target: SaveSphereShareTarget,
  capabilities: SaveSphereShareCapabilities,
  aiPolicy: Type.Optional(strEnum(SAVESPHERE_GUEST_AI_POLICIES)),
  expiresAt: Type.Optional(NullableInstant),
  includedItemIds: Type.Optional(IncludedItemIds),
  memberGuestIds: Type.Optional(MemberGuestIds),
}, closed);
export type SaveSphereShareCreateRequest = Static<typeof SaveSphereShareCreateRequest>;

/** A share's target never changes. */
export const SaveSphereShareUpdateRequest = Type.Object({
  basedOnRevision: Type.Integer({ minimum: 1 }),
  capabilities: Type.Optional(SaveSphereShareCapabilities),
  aiPolicy: Type.Optional(strEnum(SAVESPHERE_GUEST_AI_POLICIES)),
  expiresAt: Type.Optional(NullableInstant),
  includedItemIds: Type.Optional(IncludedItemIds),
  memberGuestIds: Type.Optional(MemberGuestIds),
}, closed);
export type SaveSphereShareUpdateRequest = Static<typeof SaveSphereShareUpdateRequest>;

// ---- Presets ------------------------------------------------------------------------------------------------------------------------------------------

export const SaveSphereSharePreset = Type.Object({
  /** `builtin:<name>` for a built-in preset. */
  id: Type.String({ pattern: '^(builtin:)?[A-Za-z0-9_-]{1,64}$' }),
  name: PresetName,
  capabilities: SaveSphereShareCapabilities,
  builtin: Type.Boolean(),
}, closed);
export type SaveSphereSharePreset = Static<typeof SaveSphereSharePreset>;

export const SaveSphereSharePresetsResponse = Type.Object({ presets: Type.Array(SaveSphereSharePreset) }, closed);
export type SaveSphereSharePresetsResponse = Static<typeof SaveSphereSharePresetsResponse>;

export const SaveSphereSharePresetCreateRequest = Type.Object({ name: PresetName, capabilities: SaveSphereShareCapabilities }, closed);
export type SaveSphereSharePresetCreateRequest = Static<typeof SaveSphereSharePresetCreateRequest>;

export const SaveSphereSharePresetUpdateRequest = Type.Object({ name: Type.Optional(PresetName), capabilities: Type.Optional(SaveSphereShareCapabilities) }, { ...closed, minProperties: 1 });
export type SaveSphereSharePresetUpdateRequest = Static<typeof SaveSphereSharePresetUpdateRequest>;

// ---- The switch and pause -----------------------------------------------------------------------------------------------------------------------------

export const SaveSphereSharingState = Type.Object({
  enabled: Type.Boolean(),
  paused: Type.Boolean(),
  aiGuestDefault: strEnum(SAVESPHERE_GUEST_AI_POLICIES),
}, closed);
export type SaveSphereSharingState = Static<typeof SaveSphereSharingState>;

export const SaveSphereSharingSettingsUpdate = Type.Object({
  enabled: Type.Optional(Type.Boolean()),
  aiGuestDefault: Type.Optional(strEnum(SAVESPHERE_GUEST_AI_POLICIES)),
}, { ...closed, minProperties: 1 });
export type SaveSphereSharingSettingsUpdate = Static<typeof SaveSphereSharingSettingsUpdate>;

/** `true` is "Pause all sharing"; `false` turns it back on. */
export const SaveSphereSharingPauseRequest = Type.Object({ paused: Type.Boolean() }, closed);
export type SaveSphereSharingPauseRequest = Static<typeof SaveSphereSharingPauseRequest>;

export const SaveSphereSharingPauseResponse = Type.Object({
  state: SaveSphereSharingState,
  closedSessions: Type.Integer({ minimum: 0 }),
}, closed);
export type SaveSphereSharingPauseResponse = Static<typeof SaveSphereSharingPauseResponse>;

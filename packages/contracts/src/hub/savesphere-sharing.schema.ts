import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_PATH, SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';
import { DIGEST_FAILURE_CODES, DIGEST_SEND_PROVIDERS } from './savesphere-notify-digest.schema.js';

/**
 * Sharing, the OWNER side (32-SS6, Milestones 1054 and 1059; PD-269, PD-271 to PD-273, PD-279, PD-280): guests, invites, shares, presets and the sharing switch. Nothing here is ever answered to a guest or a
 * public visitor: they get the separate shapes of `savesphere-guest-view.schema.ts`.
 *
 * Credential type, every route: OWNER (owner cookie plus CSRF in the browser, owner bearer on the desktop); a device or vault token is 403, a guest cookie, an ingest token or nothing is 401.
 * Whatever gives anyone more access or loosens a protection (a new share or invite; more members, items or capabilities; a later expiry; a looser AI policy; resume; switching sharing on; "Treat as mine") also
 * needs the password ENTERED within the last 5 minutes on every session kind (`POST /auth/step-up`, 403 `step-up-required`).
 *
 * - `GET|PATCH /savesphere/sharing`, `POST /savesphere/sharing/pause`, `GET /savesphere/sharing/overview`, `POST /savesphere/sharing/marks`, `POST /savesphere/sharing/treat-as-mine`
 * - `GET|POST /savesphere/shares`, `POST /savesphere/shares/candidates`, `GET|PATCH /savesphere/shares/:shareId`, `POST /savesphere/shares/:shareId/revoke`,
 *   `POST /savesphere/shares/:shareId/members`, `DELETE .../members/:guestId`, `POST /savesphere/shares/:shareId/items`, `DELETE .../items/:itemId`
 * - `GET|POST /savesphere/presets`, `PATCH|DELETE /savesphere/presets/:presetId`
 * - `GET /savesphere/guests`, `POST /savesphere/guests/invites`, `POST /savesphere/guests/invites/:inviteId/revoke`, `POST /savesphere/guests/:guestId/revoke`,
 *   `GET /savesphere/guests/:guestId/sessions`, `POST .../sessions/revoke`, `DELETE .../sessions/:sessionId`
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

/** What happened to the invite email (Milestone 1079). Whatever it says, `link` can be copied and sent by hand. */
export const SAVESPHERE_INVITE_EMAIL_STATUSES = ['sent', 'not-configured', 'rate-limited', 'failed'] as const;
export const SaveSphereInviteEmailResult = Type.Object({
  status: strEnum(SAVESPHERE_INVITE_EMAIL_STATUSES),
  code: Type.Union([strEnum(DIGEST_FAILURE_CODES), Type.Null()]),
}, closed);
export type SaveSphereInviteEmailResult = Static<typeof SaveSphereInviteEmailResult>;

/** Which account the owner allowed to email invites (null: none), and the accounts that could; `sendScopeGranted` is the provider send grant. */
export const SaveSphereInviteMailState = Type.Object({
  accountId: Type.Union([Id, Type.Null()]),
  accounts: Type.Array(Type.Object({ id: Id, provider: strEnum(DIGEST_SEND_PROVIDERS), accountHint: Type.String({ maxLength: 320 }), sendScopeGranted: Type.Boolean() }, closed), { maxItems: 32 }),
}, closed);
export type SaveSphereInviteMailState = Static<typeof SaveSphereInviteMailState>;

/** An account id records the consent (step-up); null withdraws it. */
export const SaveSphereInviteMailUpdate = Type.Object({ accountId: Type.Union([Id, Type.Null()]) }, closed);
export type SaveSphereInviteMailUpdate = Static<typeof SaveSphereInviteMailUpdate>;

/** `link` carries the one-time token and is answered only here; the Hub keeps its hash. */
export const SaveSphereGuestInviteCreateResponse = Type.Object({
  guest: SaveSphereGuest,
  invite: SaveSphereGuestInvite,
  link: Type.String({ minLength: 1, maxLength: 2048 }),
  email: SaveSphereInviteEmailResult,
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
  /** True while this Hub is published through its managed Cloudflare Tunnel: the share screen then says Cloudflare can read the traffic (PD-284). */
  viaTunnel: Type.Optional(Type.Boolean()),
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

// ---- "Treat as mine" (Milestone 1076, PD-280) --------------------------------------------------------------------------------------------------------

/** The owner takes guest-written content as their own, so AI readers treat it as theirs: one passage, a whole item, or a tag or notebook name. Audited. */
export const SaveSphereTreatAsMineRequest = Type.Union([
  Type.Object({ kind: Type.Literal('block'), itemId: Id, blockId: Type.String({ minLength: 1, maxLength: 128 }) }, closed),
  Type.Object({ kind: Type.Literal('item'), itemId: Id }, closed),
  Type.Object({ kind: Type.Literal('tag'), tagId: Id }, closed),
  Type.Object({ kind: Type.Literal('notebook'), notebookId: Id }, closed),
]);
export type SaveSphereTreatAsMineRequest = Static<typeof SaveSphereTreatAsMineRequest>;

// ---- Paths, parameters and the remaining request shapes (Milestone 1059) ------------------------------------------------------------------------------

export const HUB_SAVESPHERE_SHARING_PATH = `${HUB_SAVESPHERE_PATH}/sharing`;
export const HUB_SAVESPHERE_SHARING_PAUSE_PATH = `${HUB_SAVESPHERE_SHARING_PATH}/pause`;
export const HUB_SAVESPHERE_TREAT_AS_MINE_PATH = `${HUB_SAVESPHERE_SHARING_PATH}/treat-as-mine`;
export const HUB_SAVESPHERE_SHARES_PATH = `${HUB_SAVESPHERE_PATH}/shares`;
export const HUB_SAVESPHERE_SHARE_CANDIDATES_PATH = `${HUB_SAVESPHERE_SHARES_PATH}/candidates`;
export const HUB_SAVESPHERE_SHARE_PRESETS_PATH = `${HUB_SAVESPHERE_PATH}/presets`;
export const HUB_SAVESPHERE_GUESTS_PATH = `${HUB_SAVESPHERE_PATH}/guests`;
export const HUB_SAVESPHERE_GUEST_INVITES_PATH = `${HUB_SAVESPHERE_GUESTS_PATH}/invites`;

export const saveSphereSharePath = (id: string): string => `${HUB_SAVESPHERE_SHARES_PATH}/${encodeURIComponent(id)}`;
export const saveSphereShareRevokePath = (id: string): string => `${saveSphereSharePath(id)}/revoke`;
export const saveSphereShareMembersPath = (id: string): string => `${saveSphereSharePath(id)}/members`;
export const saveSphereShareMemberPath = (id: string, guestId: string): string => `${saveSphereShareMembersPath(id)}/${encodeURIComponent(guestId)}`;
export const saveSphereShareItemsPath = (id: string): string => `${saveSphereSharePath(id)}/items`;
export const saveSphereShareItemPath = (id: string, itemId: string): string => `${saveSphereShareItemsPath(id)}/${encodeURIComponent(itemId)}`;
export const saveSphereSharePresetPath = (id: string): string => `${HUB_SAVESPHERE_SHARE_PRESETS_PATH}/${encodeURIComponent(id)}`;
export const saveSphereGuestInviteRevokePath = (inviteId: string): string => `${HUB_SAVESPHERE_GUEST_INVITES_PATH}/${encodeURIComponent(inviteId)}/revoke`;
export const saveSphereGuestPath = (guestId: string): string => `${HUB_SAVESPHERE_GUESTS_PATH}/${encodeURIComponent(guestId)}`;
export const saveSphereGuestRevokePath = (guestId: string): string => `${saveSphereGuestPath(guestId)}/revoke`;
export const saveSphereGuestSessionsPath = (guestId: string): string => `${saveSphereGuestPath(guestId)}/sessions`;
export const saveSphereGuestSessionsRevokePath = (guestId: string): string => `${saveSphereGuestSessionsPath(guestId)}/revoke`;
export const saveSphereGuestSessionPath = (guestId: string, sessionId: string): string => `${saveSphereGuestSessionsPath(guestId)}/${encodeURIComponent(sessionId)}`;

export const SaveSphereShareParams = Type.Object({ shareId: Id }, closed);
export const SaveSphereShareMemberParams = Type.Object({ shareId: Id, guestId: Id }, closed);
export const SaveSphereShareItemParams = Type.Object({ shareId: Id, itemId: Id }, closed);
export const SaveSphereSharePresetParams = Type.Object({ presetId: Type.String({ pattern: '^(builtin:)?[A-Za-z0-9_-]{1,64}$' }) }, closed);
export const SaveSphereGuestInviteParams = Type.Object({ inviteId: Id }, closed);
export const SaveSphereGuestParams = Type.Object({ guestId: Id }, closed);
export const SaveSphereGuestSessionParams = Type.Object({ guestId: Id, sessionId: Type.String({ pattern: '^[0-9a-f]{16}$' }) }, closed);

/** Ended shares are left out unless `includeRevoked`. `targetId` also matches a task list over that notebook or view; add `targetKind` to narrow. */
export const SaveSphereShareListQuery = Type.Object({
  targetKind: Type.Optional(strEnum(SAVESPHERE_SHARE_TARGET_KINDS)),
  targetId: Type.Optional(Id),
  guestId: Type.Optional(Id),
  includeRevoked: Type.Optional(strEnum(['true', 'false'] as const)),
}, closed);
export type SaveSphereShareListQuery = Static<typeof SaveSphereShareListQuery>;

export const SaveSphereShareMembersAddRequest = Type.Object({ guestIds: Type.Array(Id, { minItems: 1, maxItems: SAVESPHERE_SHARING_LIMITS.guests, uniqueItems: true }) }, closed);
export type SaveSphereShareMembersAddRequest = Static<typeof SaveSphereShareMembersAddRequest>;

export const SaveSphereShareItemsAddRequest = Type.Object({ itemIds: Type.Array(Id, { minItems: 1, maxItems: SAVESPHERE_SHARING_LIMITS.includedItemsPerShare, uniqueItems: true }) }, closed);
export type SaveSphereShareItemsAddRequest = Static<typeof SaveSphereShareItemsAddRequest>;

/** The share dialog's list (PD-273): for a share not yet made, or an existing one given its target and included items. A read, sent as a body. */
export const SaveSphereShareCandidatesRequest = Type.Object({ target: SaveSphereShareTarget, includedItemIds: Type.Optional(IncludedItemIds) }, closed);
export type SaveSphereShareCandidatesRequest = Static<typeof SaveSphereShareCandidatesRequest>;

export const SaveSphereShareCandidatesResponse = Type.Object({
  items: Type.Array(Type.Object({
    itemId: Id, type: Type.String(), title: Type.String(),
    via: Type.Array(strEnum(['wikilink', 'card', 'relation', 'link'] as const), { maxItems: 4 }),
  }, closed)),
  /** Typed `[[Title]]` links of the reached items that name no item. */
  unresolved: Type.Array(Type.Object({ fromItemId: Id, fromTitle: Type.String(), text: Type.String() }, closed)),
  truncated: Type.Boolean(),
}, closed);
export type SaveSphereShareCandidatesResponse = Static<typeof SaveSphereShareCandidatesResponse>;

export const SaveSphereGuestInviteRevokeResponse = Type.Object({ invite: SaveSphereGuestInvite }, closed);
export type SaveSphereGuestInviteRevokeResponse = Static<typeof SaveSphereGuestInviteRevokeResponse>;

export const SaveSphereGuestRevokeResponse = Type.Object({
  guest: SaveSphereGuest,
  closedSessions: Type.Integer({ minimum: 0 }),
  revokedInvites: Type.Integer({ minimum: 0 }),
}, closed);
export type SaveSphereGuestRevokeResponse = Static<typeof SaveSphereGuestRevokeResponse>;

export const SaveSphereGuestSessionsRevokeResponse = Type.Object({ closedSessions: Type.Integer({ minimum: 0 }) }, closed);
export type SaveSphereGuestSessionsRevokeResponse = Static<typeof SaveSphereGuestSessionsRevokeResponse>;

// ---- The Sharing screen and share marks (Milestone 1078; PD-271, PD-279, PD-280) -----------------------------------------------------------------------

export const HUB_SAVESPHERE_SHARING_OVERVIEW_PATH = `${HUB_SAVESPHERE_SHARING_PATH}/overview`;
export const HUB_SAVESPHERE_SHARE_MARKS_PATH = `${HUB_SAVESPHERE_SHARING_PATH}/marks`;
export const HUB_SAVESPHERE_INVITE_MAIL_PATH = `${HUB_SAVESPHERE_SHARING_PATH}/invite-mail`;
export const SAVESPHERE_SHARE_MARKS_ITEMS_MAX = 200;
/** How a live share or link reaches an item. */
export const SAVESPHERE_SHARE_MARK_VIA = ['item', 'notebook', 'query', 'included'] as const;

/** What a guest can have done (Milestone 1079); `join` is redeeming an invite. */
export const SAVESPHERE_GUEST_ACTIVITY_ACTIONS = ['join', 'comment', 'edit', 'create', 'task', 'task-complete', 'rename', 'tag', 'property', 'annotation-layer', 'upload', 'move', 'remove', 'trash', 'restore'] as const;
export const SAVESPHERE_GUEST_ACTIVITY_ROWS_MAX = 100;

/**
 * What is shared now, for the owner's marks and the Sharing screen. `targets` names every target of a share or link that is not revoked (`name` is empty when the thing is gone); `notebooks` is every
 * notebook a live share or link reaches, nested ones included (`tasksOnly`: only its tasks are reached); `guestNotebooks` and `guestTags` are the names a guest wrote that are not yet taken as the owner's.
 */
export const SaveSphereShareOverviewResponse = Type.Object({
  targets: Type.Array(Type.Object({ target: SaveSphereShareTarget, name: Type.String() }, closed)),
  notebooks: Type.Array(Type.Object({ notebookId: Id, people: Type.Boolean(), link: Type.Boolean(), tasksOnly: Type.Boolean() }, closed)),
  guestNotebooks: Type.Array(Type.Object({ notebookId: Id, name: Type.String() }, closed)),
  guestTags: Type.Array(Type.Object({ tagId: Id, name: Type.String() }, closed)),
  /** Newest first, one row per guest and item or notebook per hour; `itemId` and `collectionId` are both null for `join`. */
  activity: Type.Array(Type.Object({
    guestId: Id, itemId: Type.Union([Id, Type.Null()]), collectionId: Type.Union([Id, Type.Null()]), name: Type.String(), at: Instant,
    actions: Type.Array(strEnum(SAVESPHERE_GUEST_ACTIVITY_ACTIONS)),
  }, closed), { maxItems: SAVESPHERE_GUEST_ACTIVITY_ROWS_MAX }),
}, closed);
export type SaveSphereShareOverviewResponse = Static<typeof SaveSphereShareOverviewResponse>;

/** A read, sent as a body. */
export const SaveSphereShareMarksRequest = Type.Object({ itemIds: Type.Array(Id, { minItems: 1, maxItems: SAVESPHERE_SHARE_MARKS_ITEMS_MAX, uniqueItems: true }) }, closed);
export type SaveSphereShareMarksRequest = Static<typeof SaveSphereShareMarksRequest>;

/** Only items with something to say are listed. */
export const SaveSphereShareMarksResponse = Type.Object({
  items: Type.Array(Type.Object({
    itemId: Id, people: Type.Boolean(), link: Type.Boolean(),
    via: Type.Array(strEnum(SAVESPHERE_SHARE_MARK_VIA), { maxItems: SAVESPHERE_SHARE_MARK_VIA.length, uniqueItems: true }),
    guestCreated: Type.Boolean(), guestWritten: Type.Boolean(),
  }, closed), { maxItems: SAVESPHERE_SHARE_MARKS_ITEMS_MAX }),
}, closed);
export type SaveSphereShareMarksResponse = Static<typeof SaveSphereShareMarksResponse>;

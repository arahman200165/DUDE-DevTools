import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_PATH, HUB_SAVESPHERE_PATHS } from './savesphere-notes.schema.js';

/**
 * SaveSphere version history and the history setting (32-SS2, Milestone 873, PD-165, PD-166, PD-170). Credential: the OWNER on every route (owner cookie with CSRF in
 * the browser, owner bearer on desktop; a device token is 403, an ingest token or anything else 401). History is online-only (PD-170): no replica carries it.
 *
 * - `GET  /api/v1/savesphere/items/:id/history`                       the item's versions, newest first (document snapshots and metadata revisions), keyset paged.
 * - `GET  /api/v1/savesphere/items/:id/history/compare?from=&to=`     both versions' plain text and a line diff; `current` names the live state.
 * - `POST /api/v1/savesphere/items/:id/history/named`                save the note body as it is now as a named version, which thinning keeps; audit `savesphere.version-named` (ids only, never the name).
 * - `POST /api/v1/savesphere/items/:id/history/:versionId/restore`    restore a version as a forward edit (PD-166); audit `savesphere.version-restored`.
 * - `GET|PUT /api/v1/savesphere/settings/history`                     the tier settings of PD-165 with their floors; PUT audits `savesphere.settings-changed`.
 *
 * A version id is `doc.<snapshotId>` (a full-state document snapshot: `idle`, `named`, `pre-restore`, `restore-base`) or `meta.<revision>` (the item's title, pin, archive and
 * trash state as of that metadata revision; tags and collections are not part of it). A restore of a document version writes a `pre-restore` snapshot of the live body first and
 * applies the difference as forward updates of at most 64 KiB, so the restore is itself a version and history only grows; a restore of a metadata version re-applies its
 * title, pin and archive state as a new revision (the state it replaces is already a version). Comparing two versions needs the same source (both document or both metadata).
 * The texts are plain text (one line per text block; capped at `SAVESPHERE_HISTORY_TEXT_MAX_BYTES` with `truncated`), never markup.
 */
export const HUB_SAVESPHERE_HISTORY_SETTINGS_PATH = `${HUB_SAVESPHERE_PATH}/settings/history`;
const seg = encodeURIComponent;
export const saveSphereItemHistoryPath = (id: string): string => `${HUB_SAVESPHERE_PATHS.items}/${seg(id)}/history`;
export const saveSphereItemNamedVersionPath = (id: string): string => `${saveSphereItemHistoryPath(id)}/named`;
export const saveSphereItemHistoryComparePath = (id: string): string => `${saveSphereItemHistoryPath(id)}/compare`;
export const saveSphereItemVersionRestorePath = (id: string, versionId: string): string => `${saveSphereItemHistoryPath(id)}/${seg(versionId)}/restore`;

export const SAVESPHERE_HISTORY_VERSION_ID_PATTERN = '^(doc|meta)\\.[A-Za-z0-9_-]{1,64}$';
/** A compare endpoint is a version id or `current` (the live body or the current metadata of the item). */
export const SAVESPHERE_HISTORY_COMPARE_REF_PATTERN = '^((doc|meta)\\.[A-Za-z0-9_-]{1,64}|current)$';
export const SAVESPHERE_HISTORY_DEFAULT_LIMIT = 50;
export const SAVESPHERE_HISTORY_MAX_LIMIT = 200;
/** Most UTF-8 bytes of one version's text a compare returns. */
export const SAVESPHERE_HISTORY_TEXT_MAX_BYTES = 512 * 1024;
export const SAVESPHERE_HISTORY_SOURCES = ['document', 'metadata'] as const;
export type SaveSphereHistorySource = (typeof SAVESPHERE_HISTORY_SOURCES)[number];
export const SAVESPHERE_HISTORY_KINDS = ['idle', 'named', 'pre-restore', 'restore-base', 'metadata'] as const;
export type SaveSphereHistoryKind = (typeof SAVESPHERE_HISTORY_KINDS)[number];
/** Keys of the history settings (`settings` table of migration 0011). */
export const SAVESPHERE_HISTORY_TIERS_KEY = 'history.tiers';

const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });
const Instant = Type.String({ minLength: 1, maxLength: 40 });
const NullableInt = Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]);

export const SaveSphereHistoryVersion = Type.Object({
  id: Type.String({ pattern: SAVESPHERE_HISTORY_VERSION_ID_PATTERN }),
  source: strEnum(SAVESPHERE_HISTORY_SOURCES),
  kind: strEnum(SAVESPHERE_HISTORY_KINDS),
  createdAt: Instant,
  /** The owner's label of a `named` snapshot. */
  label: Type.Union([Type.String({ maxLength: 120 }), Type.Null()]),
  /** The document update number a snapshot covers (documents only). */
  seq: NullableInt,
  /** The item revision of a metadata version. */
  revision: NullableInt,
  /** The stored state size of a document snapshot. */
  bytes: NullableInt,
  /** Present (`ai`) on a metadata version that an applied AI organization proposal made (Milestone 1032, PD-257): the history shows it attributed to AI. Omitted for the owner's own and every document version. */
  actor: Type.Optional(Type.Literal('ai')),
});
export type SaveSphereHistoryVersion = Static<typeof SaveSphereHistoryVersion>;

export const SaveSphereHistoryQuery = Type.Object(
  {
    limit: Type.Optional(Type.String({ pattern: '^[1-9][0-9]{0,2}$' })),
    cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 400 })),
  },
  { additionalProperties: false },
);
export type SaveSphereHistoryQuery = Static<typeof SaveSphereHistoryQuery>;

export const SaveSphereHistoryResponse = Type.Object({
  itemId: Type.String(),
  versions: Type.Array(SaveSphereHistoryVersion),
  nextCursor: Type.Union([Type.String(), Type.Null()]),
});
export type SaveSphereHistoryResponse = Static<typeof SaveSphereHistoryResponse>;

export const SaveSphereHistoryCompareQuery = Type.Object(
  {
    from: Type.String({ pattern: SAVESPHERE_HISTORY_COMPARE_REF_PATTERN }),
    to: Type.String({ pattern: SAVESPHERE_HISTORY_COMPARE_REF_PATTERN }),
  },
  { additionalProperties: false },
);
export type SaveSphereHistoryCompareQuery = Static<typeof SaveSphereHistoryCompareQuery>;

export const SaveSphereHistoryParams = Type.Object({
  id: Type.String({ pattern: '^[A-Za-z0-9_-]{1,64}$' }),
  versionId: Type.String({ pattern: SAVESPHERE_HISTORY_VERSION_ID_PATTERN }),
});

export const SaveSphereHistoryContent = Type.Object({
  /** The version id, or `current`. */
  id: Type.String(),
  source: strEnum(SAVESPHERE_HISTORY_SOURCES),
  kind: Type.Union([strEnum(SAVESPHERE_HISTORY_KINDS), Type.Literal('current')]),
  createdAt: Type.Union([Instant, Type.Null()]),
  label: Type.Union([Type.String({ maxLength: 120 }), Type.Null()]),
  text: Type.String(),
  /** The text was cut at `SAVESPHERE_HISTORY_TEXT_MAX_BYTES`. */
  truncated: Type.Boolean(),
});
export type SaveSphereHistoryContent = Static<typeof SaveSphereHistoryContent>;

export const SaveSphereHistoryDiffLine = Type.Object({ op: Type.Union([Type.Literal('same'), Type.Literal('add'), Type.Literal('remove')]), text: Type.String() });
export type SaveSphereHistoryDiffLine = Static<typeof SaveSphereHistoryDiffLine>;

export const SaveSphereHistoryCompareResponse = Type.Object({
  itemId: Type.String(),
  from: SaveSphereHistoryContent,
  to: SaveSphereHistoryContent,
  /** A line diff from `from` to `to`. */
  lines: Type.Array(SaveSphereHistoryDiffLine),
  added: Type.Integer({ minimum: 0 }),
  removed: Type.Integer({ minimum: 0 }),
  /** The changed middle was too large to match line by line and is shown as one replacement. */
  approximate: Type.Boolean(),
});
export type SaveSphereHistoryCompareResponse = Static<typeof SaveSphereHistoryCompareResponse>;

/** Named versions are kept for ever, so one item holds at most this many. */
export const SAVESPHERE_NAMED_VERSIONS_MAX = 200;
export const SaveSphereNameVersionRequest = Type.Object({ label: Type.String({ minLength: 1, maxLength: 120 }) }, { additionalProperties: false });
export type SaveSphereNameVersionRequest = Static<typeof SaveSphereNameVersionRequest>;

export const SaveSphereHistoryRestoreResponse = Type.Object({
  itemId: Type.String(),
  restoredVersionId: Type.String(),
  /** The `pre-restore` snapshot written first (a document restore that changed something), as a version id; null otherwise. */
  preRestoreVersionId: Type.Union([Type.String(), Type.Null()]),
  /** The restore changed the item (a restore to what is already live changes nothing and writes nothing). */
  changed: Type.Boolean(),
  /** The document's newest update number afterwards (document restores). */
  seq: NullableInt,
});
export type SaveSphereHistoryRestoreResponse = Static<typeof SaveSphereHistoryRestoreResponse>;

// ---- History setting ------------------------------------------------------------------------------------------------------------------------------

/** `keepAllDays`: every idle snapshot and metadata revision is kept this long. Until `dailyUntilDays`: one per UTC day. After that: one per UTC month. */
export const SaveSphereHistoryTiers = Type.Object({
  keepAllDays: Type.Integer(),
  dailyUntilDays: Type.Integer(),
});
export type SaveSphereHistoryTiers = Static<typeof SaveSphereHistoryTiers>;

/** The PUT body: whole numbers of days; the Hub enforces the floors and answers 400 `invalid` with the reason. */
export const SaveSphereHistorySettingsRequest = Type.Object({ keepAllDays: Type.Integer(), dailyUntilDays: Type.Integer() }, { additionalProperties: false });
export type SaveSphereHistorySettingsRequest = Static<typeof SaveSphereHistorySettingsRequest>;

const Range = Type.Object({ min: Type.Integer(), max: Type.Integer() });
export const SaveSphereHistorySettings = Type.Object({
  tiers: SaveSphereHistoryTiers,
  defaults: SaveSphereHistoryTiers,
  /** The floors and ceilings that keep history from being turned off (`TIER_LIMITS` of `@dude-devtools/savesphere`). */
  limits: Type.Object({ keepAllDays: Range, dailyUntilDays: Range, minDailySpanDays: Type.Integer() }),
  /** When the owner last changed them; null while the defaults are in force. */
  updatedAt: Type.Union([Instant, Type.Null()]),
});
export type SaveSphereHistorySettings = Static<typeof SaveSphereHistorySettings>;

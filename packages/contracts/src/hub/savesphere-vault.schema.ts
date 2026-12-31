import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_PATH, SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';

/**
 * The SaveSphere vault routes (32-SS2, Milestone 883, PD-156, PD-175, PD-176, PD-177): the Hub's personal vault, built on the vault service of Milestone 882.
 * Every route is under `/api/v1/savesphere/vault`, never under `/items`, `/search` or `/feed`: a vault item never appears in the ordinary item, search, feed,
 * replica or document-socket routes (those hold notes and files only), and the vault routes never return an ordinary item.
 *
 * Credentials, route by route (the Hub's closed credential types, `credentials.ts`):
 * - the OWNER (owner cookie with CSRF in the browser, owner bearer on desktop): every route below except `token`;
 * - the VAULT TOKEN (`dvt_`, minted by `POST /vault/token`, PD-177): ONLY `status`, `unlock`, `lock`, the item routes, `revisions`, `search` and `copy`. It can NOT
 *   create, rotate or destroy the vault, can NOT use `unlock-recovery`, and is refused (403) on every route outside `/vault`;
 * - a DEVICE TOKEN (`ddt_`): only `POST /vault/token`, together with the owner password in the body. Nothing else under `/vault` accepts one (403).
 * An ingest token or anything else is 401, an anonymous request 401. No route here is in the gating allowlist.
 *
 * Step-up: `create`, `unlock`, `unlock-recovery`, `rotate`, `destroy/preview` and `destroy` need a recent owner password confirmation (403 `step-up-required`, the Hub's
 * existing response; the owner bearer is always stepped up like on the purge routes). For a vault token, MINTING the token is that confirmation: it counts for
 * `unlock` during the first `STEP_UP_WINDOW_MS` of the token's life and never again (the app mints a new token to unlock again).
 *
 * Every vault response, success or refusal, carries `Cache-Control: no-store`. Plaintext appears ONLY in the answers of an unlocked vault to an authorised caller:
 * item `fields`, `copy`, revisions, the recovery key (once, from `create` and `rotate`). A locked vault answers 409 with reason `vault-locked` and reveals no title.
 *
 * Failures. Standard envelope plus a SaveSphere `reason`: 409 `vault-locked`, `recovery-required` (the machine-bound wrap is gone: use the recovery key), `vault-exists`,
 * 404 `no-vault`, 403 `step-up-required`, 403 `invalid-recovery-key` (counted by the `recovery-code` throttle, so repeated wrong keys answer 423 `locked`), 403 and 409
 * for a bad or stale destroy token, 400 `invalid` or `limit-exceeded`, 404 `not-found`. A refusal never contains a title, a field value or a key.
 *
 * Audit (ids, counts, field NAMES and reason codes only): `savesphere.vault-created`, `-unlocked`, `-locked`, `-unlock-failed`, `-recovery-used`, `-secret-copied`,
 * `-rotated`, `-destroyed` from the service, and `savesphere.vault-token-minted` / `-denied` from `POST /vault/token`. Reads, edits, searches and listings are not audited.
 *
 * - `GET  /vault/status`            where the vault is (`none`, `locked`, `unlocked`, `recovery-required`) and its counts; readable while locked.
 * - `POST /vault/create`            step-up; makes the vault; returns the recovery key ONCE and leaves it unlocked.
 * - `POST /vault/unlock`            step-up; opens it with the machine-bound wrap.
 * - `POST /vault/unlock-recovery`   step-up; opens it with the recovery key and re-wraps the key under this machine. Owner only.
 * - `POST /vault/lock`              zeroes the key and the index.
 * - `POST /vault/items`, `GET /vault/items`, `GET` and `PATCH /vault/items/:id`, `POST /vault/items/:id/trash` and `/restore`: the item CRUD. `PATCH` is last writer wins; a stale
 *   `basedOnRevision` only sets `superseded` on the answer.
 * - `GET  /vault/items/:id/revisions`, `GET /vault/items/:id/revisions/:revision`: the bounded history (about ten previous states).
 * - `POST /vault/search`            in-memory substring search over titles and non-secret fields; a password or ID number is never indexed.
 * - `POST /vault/items/:id/copy`    the value of ONE named field, for the clipboard; audits the item id and the field name.
 * - `POST /vault/rotate`            step-up; new data key, every record re-encrypted, a new recovery key (once). Owner only, unlocked.
 * - `POST /vault/destroy/preview`   step-up; changes nothing; says what a destroy removes and issues a single-use 60-second token bound to the session and the exact contents.
 * - `POST /vault/destroy`           step-up and that token; deletes every vault row and the machine key (Destructive-Action Contract; consequence class database-write and filesystem-write).
 * - `POST` and `GET /vault/items/:id/files`, `PUT` and `GET /vault/items/:id/files/:fileId/chunks/:index`, `POST .../complete`: encrypted files of an item (32-SS6, Milestone 1088).
 *   A file is announced (name, media type, size), sent as `SAVESPHERE_VAULT_FILE_CHUNK_BYTES` chunks of base64 in JSON and completed; reads are chunk by chunk.
 * - `POST .../files/:fileId/delete/preview` and `/delete`: step-up and a single-use token (Destructive-Action Contract; database-write).
 * - `POST /vault/token`             DEVICE token plus the owner password in the body; mints a short-lived vault-scoped bearer (default 10 minutes, at most 15), returned once.
 */
export const HUB_SAVESPHERE_VAULT_PATH = `${HUB_SAVESPHERE_PATH}/vault`;
export const HUB_SAVESPHERE_VAULT_PATHS = {
  status: `${HUB_SAVESPHERE_VAULT_PATH}/status`,
  create: `${HUB_SAVESPHERE_VAULT_PATH}/create`,
  unlock: `${HUB_SAVESPHERE_VAULT_PATH}/unlock`,
  unlockRecovery: `${HUB_SAVESPHERE_VAULT_PATH}/unlock-recovery`,
  lock: `${HUB_SAVESPHERE_VAULT_PATH}/lock`,
  token: `${HUB_SAVESPHERE_VAULT_PATH}/token`,
  items: `${HUB_SAVESPHERE_VAULT_PATH}/items`,
  search: `${HUB_SAVESPHERE_VAULT_PATH}/search`,
  rotate: `${HUB_SAVESPHERE_VAULT_PATH}/rotate`,
  destroyPreview: `${HUB_SAVESPHERE_VAULT_PATH}/destroy/preview`,
  destroy: `${HUB_SAVESPHERE_VAULT_PATH}/destroy`,
  movePreview: `${HUB_SAVESPHERE_VAULT_PATH}/move/preview`,
  move: `${HUB_SAVESPHERE_VAULT_PATH}/move`,
} as const;

const seg = encodeURIComponent;
export const saveSphereVaultItemPath = (id: string): string => `${HUB_SAVESPHERE_VAULT_PATHS.items}/${seg(id)}`;
export const saveSphereVaultItemTrashPath = (id: string): string => `${saveSphereVaultItemPath(id)}/trash`;
export const saveSphereVaultItemRestorePath = (id: string): string => `${saveSphereVaultItemPath(id)}/restore`;
export const saveSphereVaultItemCopyPath = (id: string): string => `${saveSphereVaultItemPath(id)}/copy`;
export const saveSphereVaultRevisionsPath = (id: string): string => `${saveSphereVaultItemPath(id)}/revisions`;
export const saveSphereVaultRevisionPath = (id: string, revision: number): string => `${saveSphereVaultRevisionsPath(id)}/${String(revision)}`;
export const saveSphereVaultFilesPath = (id: string): string => `${saveSphereVaultItemPath(id)}/files`;
export const saveSphereVaultFilePath = (id: string, fileId: string): string => `${saveSphereVaultFilesPath(id)}/${seg(fileId)}`;
export const saveSphereVaultFileChunkPath = (id: string, fileId: string, index: number): string => `${saveSphereVaultFilePath(id, fileId)}/chunks/${String(index)}`;
export const saveSphereVaultFileCompletePath = (id: string, fileId: string): string => `${saveSphereVaultFilePath(id, fileId)}/complete`;
export const saveSphereVaultFileDeletePreviewPath = (id: string, fileId: string): string => `${saveSphereVaultFilePath(id, fileId)}/delete/preview`;
export const saveSphereVaultFileDeletePath = (id: string, fileId: string): string => `${saveSphereVaultFilePath(id, fileId)}/delete`;

/** The vault item types and their closed field sets (a mirror of the vault service's own tables, pinned equal by a Hub spec). */
export const SAVESPHERE_VAULT_ITEM_TYPES = ['secure-note', 'credential', 'id-record'] as const;
export type SaveSphereVaultItemType = (typeof SAVESPHERE_VAULT_ITEM_TYPES)[number];
export const SAVESPHERE_VAULT_FIELDS: Readonly<Record<SaveSphereVaultItemType, readonly string[]>> = {
  'secure-note': ['body'],
  credential: ['username', 'password', 'url', 'notes'],
  'id-record': ['kind', 'number', 'holder', 'issuer', 'expires', 'notes'],
};
export const SAVESPHERE_VAULT_STATES = ['none', 'locked', 'unlocked', 'recovery-required'] as const;
export type SaveSphereVaultState = (typeof SAVESPHERE_VAULT_STATES)[number];

/** Plaintext limits in UTF-8 bytes: a secure note's `body`, every other field, and a whole item. */
export const SAVESPHERE_VAULT_NOTE_BODY_MAX_BYTES = 1024 * 1024;
export const SAVESPHERE_VAULT_FIELD_MAX_BYTES = 64 * 1024;
export const SAVESPHERE_VAULT_ITEM_MAX_BYTES = SAVESPHERE_VAULT_NOTE_BODY_MAX_BYTES + SAVESPHERE_VAULT_FIELD_MAX_BYTES;
/** JSON escaping can multiply an item's text by six, so the item routes take up to this many body bytes. */
export const SAVESPHERE_VAULT_BODY_LIMIT = 8 * 1024 * 1024;
/** A vault file is stored and moved in chunks of this many plaintext bytes (every chunk but the last is exactly this long). */
export const SAVESPHERE_VAULT_FILE_CHUNK_BYTES = 4 * 1024 * 1024;
export const SAVESPHERE_VAULT_FILE_MAX_BYTES = 512 * 1024 * 1024;
export const SAVESPHERE_VAULT_FILES_PER_ITEM = 100;
export const SAVESPHERE_VAULT_FILE_NAME_MAX_CHARS = 255;
export const SAVESPHERE_VAULT_FILE_TYPE_MAX_CHARS = 127;
/** A file name is one path segment without control characters; a media type has no control characters. The Hub refuses the rest, and so does the desktop grammar before it sends. */
export const SAVESPHERE_VAULT_FILE_NAME_FORBIDDEN = /[\u0000-\u001f\u007f\\/]/;
export const SAVESPHERE_VAULT_FILE_TYPE_FORBIDDEN = /[\u0000-\u001f\u007f]/;
const CHUNK_BASE64_MAX = Math.ceil(SAVESPHERE_VAULT_FILE_CHUNK_BYTES / 3) * 4;
export const SAVESPHERE_VAULT_FILE_CHUNK_BODY_LIMIT = CHUNK_BASE64_MAX + 1024;
export const SAVESPHERE_VAULT_FILE_DELETE_ACTION = 'savesphere.vault-file-delete';
export const saveSphereVaultFileChunkCount = (size: number): number => Math.ceil(size / SAVESPHERE_VAULT_FILE_CHUNK_BYTES);
/** The vault search returns at most this many hits (the service's own cap). */
export const SAVESPHERE_VAULT_SEARCH_LIMIT = 50;

/** The vault token (PD-177): `dvt_` plus 256 random bits. Short-lived, vault-scoped, held in memory only by the app. */
export const SAVESPHERE_VAULT_TOKEN_TTL_SECONDS = { default: 600, min: 60, max: 900 } as const;
export const SAVESPHERE_VAULT_TOKEN_SCOPE = 'vault';

/** The confirmation action of destroying the vault and its consequence class tags (the vocabulary of `@dude-devtools/domain` `ConsequenceClass`). */
export const SAVESPHERE_VAULT_DESTROY_ACTION = 'savesphere.vault-destroy';
export const SAVESPHERE_VAULT_DESTROY_CONSEQUENCE_CLASS = ['database-write', 'filesystem-write'] as const;

const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN });
const Instant = Type.String({ minLength: 1, maxLength: 40 });
const NullableInstant = Type.Union([Instant, Type.Null()]);
const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });
const Count = Type.Integer({ minimum: 0 });
const ItemType = strEnum(SAVESPHERE_VAULT_ITEM_TYPES);
/** Request fields: names are checked against the type's closed set by the service; every value is a string. */
const FieldsIn = Type.Record(Type.String(), Type.String(), { maxProperties: 8 });
const FieldsOut = Type.Record(Type.String(), Type.String());

export const SaveSphereVaultIdParams = Type.Object({ id: Id });
export type SaveSphereVaultIdParams = Static<typeof SaveSphereVaultIdParams>;
export const SaveSphereVaultRevisionParams = Type.Object({ id: Id, revision: Type.String({ pattern: '^[1-9][0-9]{0,8}$' }) });
export type SaveSphereVaultRevisionParams = Static<typeof SaveSphereVaultRevisionParams>;
export const SaveSphereVaultEmptyRequest = Type.Object({}, { additionalProperties: false });
export type SaveSphereVaultEmptyRequest = Static<typeof SaveSphereVaultEmptyRequest>;

/**
 * The desktop vault session (32-SS5, Milestone 1043, PD-261, PD-263). The Electron main process holds a vault token (`dvt_`) and tells the Hub that the request comes from the desktop app by `client: 'desktop'` on
 * `unlock` and `lock`; the Hub then ALSO writes `savesphere.vault-desktop-unlock` / `savesphere.vault-desktop-lock` (device id, counts and a closed reason; never a title, a field, a token or a password) next to the
 * vault service's own `vault-unlocked` / `vault-locked` row. `client` is accepted only with a VAULT TOKEN (400 `invalid` otherwise), and only from a desktop-kind device the Hub already knows. `reason` is the closed
 * list below (`lock` only); without it a desktop lock is audited as `manual`. A body without either field is exactly the old `{}` of every other client.
 */
export const SAVESPHERE_VAULT_CLIENTS = ['desktop'] as const;
export type SaveSphereVaultClient = (typeof SAVESPHERE_VAULT_CLIENTS)[number];
export const SAVESPHERE_VAULT_DESKTOP_LOCK_REASONS = ['manual', 'idle', 'suspend', 'lock-screen', 'quit', 'token-expired'] as const;
export type SaveSphereVaultDesktopLockReason = (typeof SAVESPHERE_VAULT_DESKTOP_LOCK_REASONS)[number];
export const SaveSphereVaultUnlockRequest = Type.Object({ client: Type.Optional(Type.Unsafe<SaveSphereVaultClient>({ type: 'string', enum: [...SAVESPHERE_VAULT_CLIENTS] })) }, { additionalProperties: false });
export type SaveSphereVaultUnlockRequest = Static<typeof SaveSphereVaultUnlockRequest>;
export const SaveSphereVaultLockRequest = Type.Object(
  {
    client: Type.Optional(Type.Unsafe<SaveSphereVaultClient>({ type: 'string', enum: [...SAVESPHERE_VAULT_CLIENTS] })),
    reason: Type.Optional(Type.Unsafe<SaveSphereVaultDesktopLockReason>({ type: 'string', enum: [...SAVESPHERE_VAULT_DESKTOP_LOCK_REASONS] })),
  },
  { additionalProperties: false },
);
export type SaveSphereVaultLockRequest = Static<typeof SaveSphereVaultLockRequest>;

export const SaveSphereVaultStatus = Type.Object({
  state: strEnum(SAVESPHERE_VAULT_STATES),
  version: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]),
  createdAt: NullableInstant,
  rotatedAt: NullableInstant,
  /** Live items, trashed items and stored previous revisions: counts only, readable while locked. */
  items: Count,
  trashed: Count,
  revisions: Count,
  idleTimeoutMs: Count,
  /** When an unlocked vault locks itself if nothing happens; null while locked. */
  autoLockAt: NullableInstant,
});
export type SaveSphereVaultStatus = Static<typeof SaveSphereVaultStatus>;

/** The answer of `create`: the recovery key is shown ONCE and the Hub keeps no copy. */
export const SaveSphereVaultCreateResponse = Type.Object({ recoveryKey: Type.String(), status: SaveSphereVaultStatus });
export type SaveSphereVaultCreateResponse = Static<typeof SaveSphereVaultCreateResponse>;

export const SaveSphereVaultUnlockRecoveryRequest = Type.Object({ recoveryKey: Type.String({ minLength: 1, maxLength: 128 }) }, { additionalProperties: false });
export type SaveSphereVaultUnlockRecoveryRequest = Static<typeof SaveSphereVaultUnlockRecoveryRequest>;

export const SaveSphereVaultLockResponse = Type.Object({ wasUnlocked: Type.Boolean(), status: SaveSphereVaultStatus });
export type SaveSphereVaultLockResponse = Static<typeof SaveSphereVaultLockResponse>;

export const SaveSphereVaultItemSummary = Type.Object({
  id: Id,
  type: ItemType,
  title: Type.String(),
  revision: Type.Integer({ minimum: 1 }),
  createdAt: Instant,
  updatedAt: Instant,
  trashedAt: NullableInstant,
});
export type SaveSphereVaultItemSummary = Static<typeof SaveSphereVaultItemSummary>;

/** A decrypted item. Only ever the body of an authorised, unlocked read. */
export const SaveSphereVaultItem = Type.Object({
  id: Id,
  type: ItemType,
  title: Type.String(),
  revision: Type.Integer({ minimum: 1 }),
  createdAt: Instant,
  updatedAt: Instant,
  trashedAt: NullableInstant,
  fields: FieldsOut,
});
export type SaveSphereVaultItem = Static<typeof SaveSphereVaultItem>;

export const SaveSphereVaultItemCreateRequest = Type.Object({ type: ItemType, title: Type.String({ minLength: 1, maxLength: 1000 }), fields: Type.Optional(FieldsIn) }, { additionalProperties: false });
export type SaveSphereVaultItemCreateRequest = Static<typeof SaveSphereVaultItemCreateRequest>;

export const SaveSphereVaultItemUpdateRequest = Type.Object(
  { title: Type.Optional(Type.String({ minLength: 1, maxLength: 1000 })), fields: Type.Optional(FieldsIn), basedOnRevision: Type.Optional(Type.Integer({ minimum: 1 })) },
  { additionalProperties: false, minProperties: 1 },
);
export type SaveSphereVaultItemUpdateRequest = Static<typeof SaveSphereVaultItemUpdateRequest>;

/** Last writer wins: `superseded` is true when the item had moved past `basedOnRevision` and this write replaced that newer state (still in its revision history). */
export const SaveSphereVaultUpdateResponse = Type.Object({ item: SaveSphereVaultItem, superseded: Type.Boolean() });
export type SaveSphereVaultUpdateResponse = Static<typeof SaveSphereVaultUpdateResponse>;

export const SaveSphereVaultListQuery = Type.Object({ trashed: Type.Optional(strEnum(['true', 'false'] as const)) });
export type SaveSphereVaultListQuery = Static<typeof SaveSphereVaultListQuery>;
export const SaveSphereVaultListResponse = Type.Object({ items: Type.Array(SaveSphereVaultItemSummary) });
export type SaveSphereVaultListResponse = Static<typeof SaveSphereVaultListResponse>;

export const SaveSphereVaultRevisionsResponse = Type.Object({ revisions: Type.Array(Type.Object({ revision: Type.Integer({ minimum: 1 }), createdAt: Instant })) });
export type SaveSphereVaultRevisionsResponse = Static<typeof SaveSphereVaultRevisionsResponse>;

export const SaveSphereVaultSearchRequest = Type.Object(
  { q: Type.String({ minLength: 1, maxLength: 200 }), trashed: Type.Optional(Type.Boolean()), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: SAVESPHERE_VAULT_SEARCH_LIMIT })) },
  { additionalProperties: false },
);
export type SaveSphereVaultSearchRequest = Static<typeof SaveSphereVaultSearchRequest>;

export const SaveSphereVaultCopyRequest = Type.Object({ field: Type.String({ minLength: 1, maxLength: 40 }) }, { additionalProperties: false });
export type SaveSphereVaultCopyRequest = Static<typeof SaveSphereVaultCopyRequest>;
/** The plaintext of one named field. The response is `Cache-Control: no-store`; the app clears the clipboard after a short time. */
export const SaveSphereVaultCopyResponse = Type.Object({ value: Type.String() });
export type SaveSphereVaultCopyResponse = Static<typeof SaveSphereVaultCopyResponse>;

export const SaveSphereVaultRotateResponse = Type.Object({ recoveryKey: Type.String(), items: Count, revisions: Count });
export type SaveSphereVaultRotateResponse = Static<typeof SaveSphereVaultRotateResponse>;

export const SaveSphereVaultDestroyPreview = Type.Object({
  action: Type.Literal(SAVESPHERE_VAULT_DESTROY_ACTION),
  consequenceClass: Type.Array(Type.String()),
  items: Count,
  trashed: Count,
  revisions: Count,
  /** Encrypted files the destroy removes. */
  files: Count,
  state: strEnum(SAVESPHERE_VAULT_STATES),
  /** Single use, 60 seconds, bound to the session and to the exact vault contents (every item id and revision). */
  confirmToken: Type.String(),
  expiresAt: Type.String(),
});
export type SaveSphereVaultDestroyPreview = Static<typeof SaveSphereVaultDestroyPreview>;

export const SaveSphereVaultDestroyRequest = Type.Object({ confirmToken: Type.String({ minLength: 1, maxLength: 256 }) }, { additionalProperties: false });
export type SaveSphereVaultDestroyRequest = Static<typeof SaveSphereVaultDestroyRequest>;
export const SaveSphereVaultDestroyResponse = Type.Object({ items: Count, revisions: Count });
export type SaveSphereVaultDestroyResponse = Static<typeof SaveSphereVaultDestroyResponse>;

/**
 * Moving a library item into the vault (32-SS6, Milestone 1088, PD-287). Owner only, step-up, an unlocked vault. `move/preview` changes nothing and returns what the
 * move keeps, deletes and cannot reach, plus a single-use 60-second token bound to the session and to the item's exact state; `move` needs that token (and
 * `moveFiles: true` when the item has files: they are encrypted into the vault and their plain copies deleted). Audit `savesphere.item-moved-to-vault` (ids and counts).
 */
export const SAVESPHERE_VAULT_MOVE_ACTION = 'savesphere.vault-move';
export const SaveSphereVaultMovePreviewRequest = Type.Object({ itemId: Id }, { additionalProperties: false });
export type SaveSphereVaultMovePreviewRequest = Static<typeof SaveSphereVaultMovePreviewRequest>;
export const SaveSphereVaultMovePreview = Type.Object({
  action: Type.Literal(SAVESPHERE_VAULT_MOVE_ACTION),
  consequenceClass: Type.Array(Type.String()),
  itemId: Id,
  title: Type.String(),
  /** UTF-8 size of the text the vault item will hold. */
  textBytes: Count,
  /** The files that move into the vault, encrypted. `shared`: another item holds the same file, so its plain copy stays there. */
  files: Type.Array(Type.Object({ name: Type.String(), size: Count, shared: Type.Boolean() })),
  versions: Count,
  comments: Count,
  shares: Count,
  publicLinks: Count,
  copilotThreads: Count,
  exportPackages: Count,
  /** Other items that keep a copy of its content (conflict copies, annotated PDF copies) and are not moved. */
  relatedCopies: Count,
  /** What the move cannot keep or cannot reach, in sentences, the older-backups one first. */
  warnings: Type.Array(Type.String()),
  confirmToken: Type.String(),
  expiresAt: Instant,
});
export type SaveSphereVaultMovePreview = Static<typeof SaveSphereVaultMovePreview>;
export const SaveSphereVaultMoveRequest = Type.Object({ itemId: Id, confirmToken: Type.String({ minLength: 1, maxLength: 256 }), moveFiles: Type.Optional(Type.Boolean()) }, { additionalProperties: false });
export type SaveSphereVaultMoveRequest = Static<typeof SaveSphereVaultMoveRequest>;
export const SaveSphereVaultMoveResponse = Type.Object({
  vaultItemId: Id,
  /** True when some plain copy could not be removed yet; the Hub retries at the next move and at its next start. */
  cleanupPending: Type.Boolean(),
});
export type SaveSphereVaultMoveResponse = Static<typeof SaveSphereVaultMoveResponse>;

const Index = Type.String({ pattern: '^(0|[1-9][0-9]{0,6})$' });
export const SaveSphereVaultFileParams = Type.Object({ id: Id, fileId: Id });
export type SaveSphereVaultFileParams = Static<typeof SaveSphereVaultFileParams>;
export const SaveSphereVaultFileChunkParams = Type.Object({ id: Id, fileId: Id, index: Index });
export type SaveSphereVaultFileChunkParams = Static<typeof SaveSphereVaultFileChunkParams>;
/** Announces a file. Name and type are stored encrypted with the content. */
export const SaveSphereVaultFileBeginRequest = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: SAVESPHERE_VAULT_FILE_NAME_MAX_CHARS }),
    type: Type.String({ maxLength: SAVESPHERE_VAULT_FILE_TYPE_MAX_CHARS }),
    size: Type.Integer({ minimum: 0, maximum: SAVESPHERE_VAULT_FILE_MAX_BYTES }),
  },
  { additionalProperties: false },
);
export type SaveSphereVaultFileBeginRequest = Static<typeof SaveSphereVaultFileBeginRequest>;
export const SaveSphereVaultFileBeginResponse = Type.Object({ fileId: Id, chunkBytes: Type.Integer({ minimum: 1 }), chunkCount: Count });
export type SaveSphereVaultFileBeginResponse = Static<typeof SaveSphereVaultFileBeginResponse>;
/** One chunk, base64. Chunks may be sent again; the last one sent wins. */
export const SaveSphereVaultFileChunk = Type.Object({ data: Type.String({ maxLength: CHUNK_BASE64_MAX }) }, { additionalProperties: false });
export type SaveSphereVaultFileChunk = Static<typeof SaveSphereVaultFileChunk>;
export const SaveSphereVaultFileChunkAck = Type.Object({ index: Count });
export type SaveSphereVaultFileChunkAck = Static<typeof SaveSphereVaultFileChunkAck>;
export const SaveSphereVaultFile = Type.Object({ id: Id, name: Type.String(), type: Type.String(), size: Count, chunkCount: Count, createdAt: Instant });
export type SaveSphereVaultFile = Static<typeof SaveSphereVaultFile>;
export const SaveSphereVaultFileListResponse = Type.Object({ files: Type.Array(SaveSphereVaultFile) });
export type SaveSphereVaultFileListResponse = Static<typeof SaveSphereVaultFileListResponse>;
export const SaveSphereVaultFileDeletePreview = Type.Object({
  action: Type.Literal(SAVESPHERE_VAULT_FILE_DELETE_ACTION),
  consequenceClass: Type.Array(Type.String()),
  fileId: Id,
  name: Type.String(),
  size: Count,
  /** Single use, 60 seconds, bound to the session and to this file. */
  confirmToken: Type.String(),
  expiresAt: Instant,
});
export type SaveSphereVaultFileDeletePreview = Static<typeof SaveSphereVaultFileDeletePreview>;
export const SaveSphereVaultFileDeleteResponse = Type.Object({ deleted: Type.Boolean() });
export type SaveSphereVaultFileDeleteResponse = Static<typeof SaveSphereVaultFileDeleteResponse>;

/** `POST /vault/token`: the owner password, re-entered on the phone just now, and an optional lifetime (default 10 minutes, at most 15). */
export const SaveSphereVaultTokenRequest = Type.Object(
  {
    password: Type.String({ minLength: 1, maxLength: 1024 }),
    ttlSeconds: Type.Optional(Type.Integer({ minimum: SAVESPHERE_VAULT_TOKEN_TTL_SECONDS.min, maximum: SAVESPHERE_VAULT_TOKEN_TTL_SECONDS.max })),
  },
  { additionalProperties: false },
);
export type SaveSphereVaultTokenRequest = Static<typeof SaveSphereVaultTokenRequest>;

/** The minted token, returned ONCE (the Hub stores only its hash). Hold it in memory only; never persist it. */
export const SaveSphereVaultTokenResponse = Type.Object({
  token: Type.String(),
  scope: Type.Literal(SAVESPHERE_VAULT_TOKEN_SCOPE),
  expiresAt: Type.String(),
  /** How long this token can still `unlock` (its minting is the step-up). */
  unlockUntil: Type.String(),
});
export type SaveSphereVaultTokenResponse = Static<typeof SaveSphereVaultTokenResponse>;

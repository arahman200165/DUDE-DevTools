import { SAVESPHERE_VAULT_DESKTOP_LOCK_REASONS, SAVESPHERE_VAULT_ITEM_MAX_BYTES, SAVESPHERE_VAULT_NOTE_BODY_MAX_BYTES, SAVESPHERE_VAULT_FIELDS, SAVESPHERE_VAULT_ITEM_TYPES,
  SAVESPHERE_VAULT_FILE_CHUNK_BYTES, SAVESPHERE_VAULT_FILE_MAX_BYTES, SAVESPHERE_VAULT_FILE_NAME_MAX_CHARS, SAVESPHERE_VAULT_FILE_TYPE_MAX_CHARS, saveSphereVaultFileChunkCount,
  SAVESPHERE_VAULT_FILE_NAME_FORBIDDEN, SAVESPHERE_VAULT_FILE_TYPE_FORBIDDEN } from '../hub/savesphere-vault.schema.js';
import type {
  SaveSphereVaultCopyResponse, SaveSphereVaultDesktopLockReason, SaveSphereVaultItem, SaveSphereVaultItemSummary, SaveSphereVaultItemType, SaveSphereVaultListResponse, SaveSphereVaultLockResponse,
  SaveSphereVaultStatus, SaveSphereVaultTokenResponse, SaveSphereVaultUpdateResponse, SaveSphereVaultRevisionsResponse, SaveSphereVaultFile, SaveSphereVaultFileBeginResponse, SaveSphereVaultFileChunk, SaveSphereVaultFileChunkAck,
  SaveSphereVaultFileDeletePreview, SaveSphereVaultFileDeleteResponse, SaveSphereVaultFileListResponse,
} from '../hub/savesphere-vault.schema.js';

/**
 * The desktop vault, Device Agent side (32-SS5, Milestone 1043, PD-261, PD-264). **Electron main owns the vault session** (`apps/desktop/savesphere-vault-session.ts`): the owner password it was given once, the
 * `dvt_` vault token and every decrypted value live in main's memory and nowhere else. The Device Agent is only the TRANSPORT main cannot be: it alone holds the device credential and the pinned (or public-CA)
 * connection to the Hub, so two main-only RPC methods let main use it without a second copy of either:
 *
 * - **`vault.mint`** `{ password }`: `POST /vault/token` with the DEVICE token and the owner password (`authRetryOn403: false`: a 403 is a wrong password), answers the token response.
 * - **`vault.call`** `{ token, op, params }`: one of the closed `VAULT_AGENT_OPS` against the vault routes with the VAULT TOKEN as the bearer and NO device credential, through the pinned transport.
 *
 * The Agent is STATELESS for the vault: it keeps no token, password, key or answer past the call (no field, no cache, no store row, no log line, no journal), refuses anything outside the closed table, and
 * turns every Hub failure into one of the closed `vault-*` codes with a fixed sentence (the Hub's own message is never forwarded; a failure carries no value). Both methods are main-only: no renderer channel
 * forwards them, and the renderer's own channels (`dude:savesphereVault:*`) are generated from `DESKTOP_VAULT_REQUESTS` below, which is also the grammar main applies BEFORE it builds an op.
 *
 * The vault is online-only (PD-264): nothing here reads or writes the replica, the outbox, the mirror or a file.
 */

/** The ops a vault token may use (the Hub refuses the token on create, recovery, rotate and destroy, so they are not here, and neither is anything that is not the vault). */
export const VAULT_AGENT_OPS = ['status', 'unlock', 'lock', 'list', 'get', 'create', 'update', 'trash', 'restore', 'copy', 'listFiles', 'beginFile', 'putFileChunk', 'completeFile', 'getFileChunk', 'previewFileDelete', 'deleteFile',
  'search', 'listRevisions', 'getRevision'] as const;
export type VaultAgentOp = (typeof VAULT_AGENT_OPS)[number];

/** `dvt_` plus 256 random bits, base64url (the Hub's `VAULT_TOKEN_PREFIX` and body). */
export const VAULT_AGENT_TOKEN_RE = /^dvt_[A-Za-z0-9_-]{43}$/;
/** The owner password as `POST /vault/token` takes it (the Hub's own bound is 1 to 1024). */
export const VAULT_PASSWORD_MAX = 1024;
/** A Hub id (`SAVESPHERE_ID_PATTERN`) of a vault item, which is a UUID the Hub made: this side accepts only that shape. */
export const VAULT_ITEM_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const VAULT_TITLE_MAX = 200;
export const VAULT_QUERY_MAX = 200;
/** One field value (a note body is the long one) and a whole item, in characters (the Hub applies the exact byte limits again, per field). */
export const VAULT_FIELD_MAX_CHARS = SAVESPHERE_VAULT_NOTE_BODY_MAX_BYTES;
export const VAULT_ITEM_MAX_CHARS = SAVESPHERE_VAULT_ITEM_MAX_BYTES;

export type VaultOpParams = {
  status: Record<string, never>;
  unlock: Record<string, never>;
  lock: { reason: SaveSphereVaultDesktopLockReason };
  list: { trashed?: boolean };
  get: { id: string };
  create: { type: SaveSphereVaultItemType; title: string; fields?: Record<string, string> };
  update: { id: string; title?: string; fields?: Record<string, string>; basedOnRevision?: number };
  trash: { id: string };
  restore: { id: string };
  copy: { id: string; field: string };
  /** The files of an item (32-SS6, Milestone 1088). `data` is one chunk as base64. */
  listFiles: { id: string };
  beginFile: { id: string; name: string; type: string; size: number };
  putFileChunk: { id: string; fileId: string; index: number; data: string };
  completeFile: { id: string; fileId: string };
  getFileChunk: { id: string; fileId: string; index: number };
  previewFileDelete: { id: string; fileId: string };
  deleteFile: { id: string; fileId: string; confirmToken: string };
  /** Titles and non-secret fields only (the Hub's rule); the query is never kept. */
  search: { q: string };
  listRevisions: { id: string };
  getRevision: { id: string; revision: number };
};
export type VaultOpResults = {
  status: SaveSphereVaultStatus;
  unlock: SaveSphereVaultStatus;
  lock: SaveSphereVaultLockResponse;
  list: SaveSphereVaultListResponse;
  get: SaveSphereVaultItem;
  create: SaveSphereVaultItem;
  update: SaveSphereVaultUpdateResponse;
  trash: SaveSphereVaultItemSummary;
  restore: SaveSphereVaultItemSummary;
  copy: SaveSphereVaultCopyResponse;
  listFiles: SaveSphereVaultFileListResponse;
  beginFile: SaveSphereVaultFileBeginResponse;
  putFileChunk: SaveSphereVaultFileChunkAck;
  completeFile: SaveSphereVaultFile;
  getFileChunk: SaveSphereVaultFileChunk;
  previewFileDelete: SaveSphereVaultFileDeletePreview;
  deleteFile: SaveSphereVaultFileDeleteResponse;
  search: SaveSphereVaultListResponse;
  listRevisions: SaveSphereVaultRevisionsResponse;
  getRevision: SaveSphereVaultItem;
};

/** The closed failure codes of the vault methods (the Agent's `vault-*` RPC codes and main's renderer codes share them). */
export const VAULT_FAILURE_CODES = [
  'wrong-password', 'locked-out', 'vault-locked', 'no-vault', 'recovery-required', 'step-up-required', 'session-ended', 'not-found', 'invalid', 'limit-exceeded', 'conflict', 'unavailable', 'failed',
] as const;
export type VaultFailureCode = (typeof VAULT_FAILURE_CODES)[number];
/** The fixed sentence for a failure code: nothing from the Hub, nothing from a value. */
export const VAULT_FAILURE_MESSAGES: Readonly<Record<VaultFailureCode, string>> = {
  'wrong-password': 'The password is incorrect.',
  'locked-out': 'Too many wrong passwords. Wait a while before trying again.',
  'vault-locked': 'The vault is locked.',
  'no-vault': 'There is no vault yet. Set it up from the Hub in a browser.',
  'recovery-required': 'This Hub cannot open the vault without the recovery key. Use the Hub in a browser.',
  'step-up-required': 'Confirm your password again to use the vault.',
  'session-ended': 'The vault session ended. Unlock the vault again.',
  'not-found': 'That vault item was not found.',
  invalid: 'The vault did not accept that.',
  'limit-exceeded': 'The vault is full or the item is too large.',
  conflict: 'The vault could not do that right now.',
  unavailable: 'The vault is not available right now.',
  failed: 'The vault request failed.',
};
export const isVaultFailureCode = (value: unknown): value is VaultFailureCode => typeof value === 'string' && (VAULT_FAILURE_CODES as readonly string[]).includes(value);
/** The Agent's RPC error code for a vault failure. */
export const vaultRpcCode = (code: VaultFailureCode): string => `vault-${code}`;
export const vaultFailureOfRpcCode = (code: string): VaultFailureCode | null => (code.startsWith('vault-') && isVaultFailureCode(code.slice(6)) ? (code.slice(6) as VaultFailureCode) : null);

export interface VaultAgentMethodMap {
  'vault.mint': { params: { password: string }; result: SaveSphereVaultTokenResponse };
  'vault.call': { params: { token: string; op: VaultAgentOp; params: unknown }; result: unknown };
}
export type VaultAgentMethod = keyof VaultAgentMethodMap;
export type VaultParsed<P> = { readonly ok: true; readonly params: P } | { readonly ok: false; readonly message: string };

const isPlain = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
/** A closed key list: every key allowed, none extra, and never a prototype-pollution name (`Object.keys` of a parsed JSON object lists `__proto__` as an own key). */
const keysWithin = (value: Record<string, unknown>, allowed: readonly string[]): boolean => Object.keys(value).every((key) => allowed.includes(key));
const bad = (message: string): { ok: false; message: string } => ({ ok: false, message });

/** `fields` of a create or update: at most 8 own string values whose names are the item type's closed set, within the size limits. */
const ALL_FIELD_NAMES: readonly string[] = [...new Set(SAVESPHERE_VAULT_ITEM_TYPES.flatMap((type) => SAVESPHERE_VAULT_FIELDS[type]))];

function parseFields(value: unknown, type: SaveSphereVaultItemType | null): Record<string, string> | null {
  if (!isPlain(value)) return null;
  const names = Object.keys(value);
  if (names.length > 8) return null;
  // An update names fields without the type (the Hub checks them against the stored item's type), so there a name only has to be one some vault type has. A name is never `__proto__` or anything else outside the list.
  const allowed = type === null ? ALL_FIELD_NAMES : SAVESPHERE_VAULT_FIELDS[type];
  const out: Record<string, string> = {};
  let total = 0;
  for (const name of names) {
    const raw = value[name];
    if (typeof raw !== 'string' || raw.length > VAULT_FIELD_MAX_CHARS || !allowed.includes(name)) return null;
    total += raw.length;
    out[name] = raw;
  }
  return total > VAULT_ITEM_MAX_CHARS ? null : out;
}

const parseId = (v: unknown): string | null => (typeof v === 'string' && VAULT_ITEM_ID_RE.test(v) ? v : null);
const parseTitle = (v: unknown): string | null => (typeof v === 'string' && v.trim().length > 0 && v.length <= VAULT_TITLE_MAX ? v : null);

/** One chunk as padded base64, at most `SAVESPHERE_VAULT_FILE_CHUNK_BYTES` long. Never empty: a file of no bytes has no chunk. */
export const VAULT_FILE_CHUNK_BASE64_MAX = Math.ceil(SAVESPHERE_VAULT_FILE_CHUNK_BYTES / 3) * 4;
export const isVaultChunkData = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= VAULT_FILE_CHUNK_BASE64_MAX && v.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(v);
const VAULT_FILE_CHUNKS_MAX = saveSphereVaultFileChunkCount(SAVESPHERE_VAULT_FILE_MAX_BYTES);
const CONFIRM_TOKEN_RE = /^[A-Za-z0-9_-]{1,256}$/;

/** Exactly `keys`, with `id` (and `fileId` when listed) as vault ids. */
function idsAnd(v: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (!isPlain(v) || !keysWithin(v, keys) || Object.keys(v).length !== keys.length) return null;
  if (parseId(v['id']) === null || (keys.includes('fileId') && parseId(v['fileId']) === null)) return null;
  return v;
}
const chunkIndex = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < VAULT_FILE_CHUNKS_MAX;

/** The strict grammar of each op's parameters. Anything else (extra key, wrong type, oversize, non-UUID id, unknown field name, pollution key) is refused. Never throws. */
export const VAULT_OP_PARSERS: { readonly [O in VaultAgentOp]: (value: unknown) => VaultParsed<VaultOpParams[O]> } = {
  status: (v) => (isPlain(v) && Object.keys(v).length === 0 ? { ok: true, params: {} } : bad('Expected no parameters.')),
  unlock: (v) => (isPlain(v) && Object.keys(v).length === 0 ? { ok: true, params: {} } : bad('Expected no parameters.')),
  lock: (v) => {
    if (!isPlain(v) || !keysWithin(v, ['reason']) || Object.keys(v).length !== 1) return bad('Expected { reason }.');
    const reason = v['reason'];
    return typeof reason === 'string' && (SAVESPHERE_VAULT_DESKTOP_LOCK_REASONS as readonly string[]).includes(reason)
      ? { ok: true, params: { reason: reason as SaveSphereVaultDesktopLockReason } }
      : bad('reason is not a lock reason.');
  },
  list: (v) => {
    if (!isPlain(v) || !keysWithin(v, ['trashed'])) return bad('Expected { trashed? }.');
    if (v['trashed'] === undefined) return { ok: true, params: {} };
    return typeof v['trashed'] === 'boolean' ? { ok: true, params: { trashed: v['trashed'] } } : bad('trashed must be a boolean.');
  },
  get: (v) => {
    const id = isPlain(v) && keysWithin(v, ['id']) && Object.keys(v).length === 1 ? parseId(v['id']) : null;
    return id === null ? bad('Expected { id } with a vault item id.') : { ok: true, params: { id } };
  },
  trash: (v) => {
    const id = isPlain(v) && keysWithin(v, ['id']) && Object.keys(v).length === 1 ? parseId(v['id']) : null;
    return id === null ? bad('Expected { id } with a vault item id.') : { ok: true, params: { id } };
  },
  restore: (v) => {
    const id = isPlain(v) && keysWithin(v, ['id']) && Object.keys(v).length === 1 ? parseId(v['id']) : null;
    return id === null ? bad('Expected { id } with a vault item id.') : { ok: true, params: { id } };
  },
  copy: (v) => {
    if (!isPlain(v) || !keysWithin(v, ['id', 'field']) || Object.keys(v).length !== 2) return bad('Expected { id, field }.');
    const id = parseId(v['id']);
    const field = v['field'];
    const known = SAVESPHERE_VAULT_ITEM_TYPES.some((type) => typeof field === 'string' && SAVESPHERE_VAULT_FIELDS[type].includes(field));
    return id === null || typeof field !== 'string' || !known ? bad('Expected { id, field } with a vault item id and a field name.') : { ok: true, params: { id, field } };
  },
  create: (v) => {
    if (!isPlain(v) || !keysWithin(v, ['type', 'title', 'fields'])) return bad('Expected { type, title, fields? }.');
    const type = v['type'];
    if (typeof type !== 'string' || !(SAVESPHERE_VAULT_ITEM_TYPES as readonly string[]).includes(type)) return bad('type is not a vault item type.');
    const title = parseTitle(v['title']);
    if (title === null) return bad('title must be 1 to 200 characters.');
    if (v['fields'] === undefined) return { ok: true, params: { type: type as SaveSphereVaultItemType, title } };
    const fields = parseFields(v['fields'], type as SaveSphereVaultItemType);
    return fields === null ? bad('fields are not valid for that type.') : { ok: true, params: { type: type as SaveSphereVaultItemType, title, fields } };
  },
  update: (v) => {
    if (!isPlain(v) || !keysWithin(v, ['id', 'title', 'fields', 'basedOnRevision'])) return bad('Expected { id, title?, fields?, basedOnRevision? }.');
    const id = parseId(v['id']);
    if (id === null) return bad('id must be a vault item id.');
    const params: VaultOpParams['update'] = { id };
    if (v['title'] !== undefined) {
      const title = parseTitle(v['title']);
      if (title === null) return bad('title must be 1 to 200 characters.');
      params.title = title;
    }
    if (v['fields'] !== undefined) {
      const fields = parseFields(v['fields'], null);
      if (fields === null) return bad('fields are not valid.');
      params.fields = fields;
    }
    if (v['basedOnRevision'] !== undefined) {
      const revision = v['basedOnRevision'];
      if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 1 || revision > 1_000_000) return bad('basedOnRevision must be a positive integer.');
      params.basedOnRevision = revision;
    }
    return params.title === undefined && params.fields === undefined ? bad('Give a title or fields to change.') : { ok: true, params };
  },
  listFiles: (v) => {
    const p = idsAnd(v, ['id']);
    return p === null ? bad('Expected { id } with a vault item id.') : { ok: true, params: { id: p['id'] as string } };
  },
  beginFile: (v) => {
    const p = idsAnd(v, ['id', 'name', 'type', 'size']);
    const { name, type, size } = p ?? {};
    return p === null || typeof name !== 'string' || name.length < 1 || name.length > SAVESPHERE_VAULT_FILE_NAME_MAX_CHARS || SAVESPHERE_VAULT_FILE_NAME_FORBIDDEN.test(name) || typeof type !== 'string' || type.length > SAVESPHERE_VAULT_FILE_TYPE_MAX_CHARS || SAVESPHERE_VAULT_FILE_TYPE_FORBIDDEN.test(type)
      || typeof size !== 'number' || !Number.isInteger(size) || size < 0 || size > SAVESPHERE_VAULT_FILE_MAX_BYTES
      ? bad('Expected { id, name, type, size } within the file limits.')
      : { ok: true, params: { id: p['id'] as string, name, type, size } };
  },
  putFileChunk: (v) => {
    const p = idsAnd(v, ['id', 'fileId', 'index', 'data']);
    const { index, data } = p ?? {};
    return p === null || !chunkIndex(index) || !isVaultChunkData(data) ? bad('Expected { id, fileId, index, data }.') : { ok: true, params: { id: p['id'] as string, fileId: p['fileId'] as string, index, data } };
  },
  completeFile: (v) => {
    const p = idsAnd(v, ['id', 'fileId']);
    return p === null ? bad('Expected { id, fileId }.') : { ok: true, params: { id: p['id'] as string, fileId: p['fileId'] as string } };
  },
  getFileChunk: (v) => {
    const p = idsAnd(v, ['id', 'fileId', 'index']);
    const index = p?.['index'];
    return p === null || !chunkIndex(index) ? bad('Expected { id, fileId, index }.') : { ok: true, params: { id: p['id'] as string, fileId: p['fileId'] as string, index } };
  },
  previewFileDelete: (v) => {
    const p = idsAnd(v, ['id', 'fileId']);
    return p === null ? bad('Expected { id, fileId }.') : { ok: true, params: { id: p['id'] as string, fileId: p['fileId'] as string } };
  },
  deleteFile: (v) => {
    const p = idsAnd(v, ['id', 'fileId', 'confirmToken']);
    const token = p?.['confirmToken'];
    return p === null || typeof token !== 'string' || !CONFIRM_TOKEN_RE.test(token) ? bad('Expected { id, fileId, confirmToken }.') : { ok: true, params: { id: p['id'] as string, fileId: p['fileId'] as string, confirmToken: token } };
  },
  search: (v) => {
    const q = isPlain(v) && keysWithin(v, ['q']) && Object.keys(v).length === 1 ? v['q'] : null;
    return typeof q === 'string' && q.length >= 1 && q.length <= VAULT_QUERY_MAX ? { ok: true, params: { q } } : bad('Expected { q } of 1 to 200 characters.');
  },
  listRevisions: (v) => {
    const p = idsAnd(v, ['id']);
    return p === null ? bad('Expected { id } with a vault item id.') : { ok: true, params: { id: p['id'] as string } };
  },
  getRevision: (v) => {
    const p = idsAnd(v, ['id', 'revision']);
    const revision = p?.['revision'];
    return p === null || typeof revision !== 'number' || !Number.isInteger(revision) || revision < 1 || revision > 999_999_999
      ? bad('Expected { id, revision }.')
      : { ok: true, params: { id: p['id'] as string, revision } };
  },
};

/** The `vault.call` and `vault.mint` parameter grammars (main applies them, the Agent applies them again). */
export const VAULT_METHODS = {
  'vault.mint': {
    parse: (v: unknown): VaultParsed<{ password: string }> => {
      if (!isPlain(v) || Object.keys(v).length !== 1 || typeof v['password'] !== 'string') return bad('Expected { password }.');
      const password = v['password'];
      return password.length >= 1 && password.length <= VAULT_PASSWORD_MAX ? { ok: true, params: { password } } : bad('The password must be 1 to 1024 characters.');
    },
  },
  'vault.call': {
    parse: (v: unknown): VaultParsed<{ token: string; op: VaultAgentOp; params: VaultOpParams[VaultAgentOp] }> => {
      if (!isPlain(v) || Object.keys(v).length !== 3 || !keysWithin(v, ['token', 'op', 'params'])) return bad('Expected { token, op, params }.');
      const { token, op } = v;
      if (typeof token !== 'string' || !VAULT_AGENT_TOKEN_RE.test(token)) return bad('The vault token is not valid.');
      if (typeof op !== 'string' || !(VAULT_AGENT_OPS as readonly string[]).includes(op)) return bad('That vault operation does not exist.');
      const parsed = (VAULT_OP_PARSERS[op as VaultAgentOp] as (value: unknown) => VaultParsed<VaultOpParams[VaultAgentOp]>)(v['params']);
      return parsed.ok ? { ok: true, params: { token, op: op as VaultAgentOp, params: parsed.params } } : parsed;
    },
  },
} as const;

export const VAULT_AGENT_METHODS = Object.keys(VAULT_METHODS) as VaultAgentMethod[];
export const isVaultAgentMethod = (value: unknown): value is VaultAgentMethod => typeof value === 'string' && (VAULT_AGENT_METHODS as readonly string[]).includes(value);

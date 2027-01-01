/**
 * Markdown mirror, Device Agent side (32-SS3, Milestone 919 part B, PD-195). Desktop main owns the folder grant, the engine and every file write; the Agent only keeps the durable journal of
 * the device store (migration 0009 `mirror-journal`): for every mirrored item the relative path it was last written to, the SHA-256 of the exact text main wrote there (echo suppression and
 * the "was this file edited outside?" check), the raw front matter that was written beside it (the document has no front-matter field, PD-195), when, and a closed state. A second row per
 * grant keeps the initial-sync cursor. The tables are MAIN-ONLY (no renderer channel forwards them), `local-only` (never synced, never in diagnostics, never in a backup) and per device.
 *
 * `grantId` is the id main gave the standing grant (`isFolderId` shape). Nothing here carries file text: only paths relative to the granted folder, hashes and the front matter block.
 */

export const MIRROR_JOURNAL_STATES = ['written', 'needs-attention', 'recycled', 'released', 'gone'] as const;
/** `written`: the file at `path` holds exactly `textHash`. `needs-attention`: the mirror could not write safely (see `reason`); nothing was overwritten. `recycled`: the item was trashed and the
 * file went to the Recycle Bin. `released`: the item left the mirrored notebooks; its file stays where it is and is no longer touched. `gone` (Milestone 920): the FILE was deleted on disk, so
 * the incoming side moved the item to the SaveSphere trash (recoverable); the file is not there and the outgoing side never recycles it again. */
export type MirrorJournalState = (typeof MIRROR_JOURNAL_STATES)[number];

/** Closed reasons for `needs-attention`, shown to the owner as fixed sentences (never free text, never a path). */
export const MIRROR_JOURNAL_REASONS = ['edited-outside', 'path-occupied', 'file-missing', 'attachment-unavailable', 'attachment-failed', 'recycle-unavailable', 'move-blocked', 'conflict', 'too-large', 'front-matter-refused', 'removed-kept'] as const;
export type MirrorJournalReason = (typeof MIRROR_JOURNAL_REASONS)[number];

export const MIRROR_JOURNAL_BATCH_MAX = 200;
export const MIRROR_JOURNAL_PAGE_MAX = 500;
export const MIRROR_REL_PATH_MAX = 1024;
/** The most other files one row remembers; the oldest are dropped past it. */
export const MIRROR_ROW_FILES_MAX = 1000;
/** One more file the mirror wrote for an item (an attachment copy, an ink SVG, a canvas sidecar, a conflict copy) and the hash of what it wrote there. */
export interface MirrorJournalFile { path: string; hash: string }
export const MIRROR_FRONT_MATTER_STORE_MAX = 64 * 1024;
/** The longest base body the journal keeps (PD-204: a file over 2 MiB is never applied, so it never has a base). */
export const MIRROR_BASE_BODY_MAX_CHARS = 2 * 1024 * 1024;

export interface MirrorJournalRecord {
  itemId: string;
  /** Relative to the granted folder, `/`-separated. */
  path: string;
  /** SHA-256 hex of the exact UTF-8 bytes main last wrote at `path`. */
  textHash: string;
  /** The raw front matter (no fences) written with it, re-emitted on the next write; null for a file with none. */
  frontMatterRaw: string | null;
  /** Epoch milliseconds of the write. */
  writtenAt: number;
  state: MirrorJournalState;
  reason: MirrorJournalReason | null;
  /** A conflict-safe sibling the mirror wrote instead of overwriting (relative path) and the hash of its text, else null. */
  conflictPath: string | null;
  conflictHash: string | null;
  /**
   * Milestone 920 (journal migration 0010): the BODY (no front matter, attachment links in their blob form, as the document's Markdown writes them) the file and the item last agreed on: the merge base of
   * the incoming side. `undefined` on a write means "leave the stored base alone" (the outgoing engine spreads a row it read without a base); `null` clears it. Returned by `lookupPath`, `lookupPaths` and
   * `lookup` with `withBase`, never by `page`.
   */
  baseBody?: string | null;
  /**
   * The other files written for the item. On a write these are ADDED to what the row already holds (a conflict copy is added by the store itself); a row is only ever forgotten whole. Absent from a row with none.
   */
  files?: MirrorJournalFile[];
}

/** A journal row of an item the Hub permanently removed (moved to the vault, or purged). `shared`: paths among its files that a row of a surviving item also holds. */
export type MirrorRemovedRecord = MirrorJournalRecord & { shared?: string[] };

export interface MirrorJournalCounts {
  byState: Record<MirrorJournalState, number>;
  /** Rows in `needs-attention` per reason (the panel's conflict count is `byReason.conflict`). */
  byReason: Record<MirrorJournalReason, number>;
  lastWrittenAt: number | null;
}

/** One needs-attention row as data for the panel: ids and paths, never a sentence. */
export interface MirrorAttentionEntry {
  itemId: string;
  path: string;
  reason: MirrorJournalReason;
  conflictPath: string | null;
  writtenAt: number;
}
export const MIRROR_ATTENTION_LIMIT_MAX = 200;

export interface MirrorCursorRecord {
  /** The last item id whose first push finished; null before the first batch. */
  cursor: string | null;
  /** True once the initial sync visited every item. */
  done: boolean;
}

export interface MirrorAgentMethodMap {
  'mirror.journal.lookup': { params: { grantId: string; itemIds: string[]; withBase?: boolean }; result: MirrorJournalRecord[] };
  /** Milestone 920: the rows for up to 200 relative paths (each matched case-insensitively, one row per distinct row), with their base bodies: the catch-up scan reads a batch with ONE call. */
  'mirror.journal.lookupPaths': { params: { grantId: string; paths: string[] }; result: MirrorJournalRecord[] };
  /** Milestone 920: the `needs-attention` rows (newest first) for the panel, and how many there are in all. */
  'mirror.journal.attention': { params: { grantId: string; limit: number }; result: { entries: MirrorAttentionEntry[]; total: number } };
  /** The row whose `path` (case-insensitively) is this relative path, if any (the incoming side, Milestone 920, maps a file back to its item). */
  'mirror.journal.lookupPath': { params: { grantId: string; path: string }; result: MirrorJournalRecord | null };
  /** One page of a grant's journal in item-id order; `after` is the last id of the previous page (null for the first). */
  'mirror.journal.page': { params: { grantId: string; after: string | null; limit: number }; result: { entries: MirrorJournalRecord[]; next: string | null } };
  'mirror.journal.record': { params: { grantId: string; entries: MirrorJournalRecord[] }; result: { recorded: number } };
  /** Forgets one item's row (`itemId`) or the whole grant's journal and cursor (no `itemId`): the grant was revoked. Never touches a file. */
  'mirror.journal.forget': { params: { grantId: string; itemId?: string }; result: { removed: number } };
  'mirror.journal.counts': { params: { grantId: string }; result: MirrorJournalCounts };
  /**
   * The grant's rows whose item this replica LEARNED FROM THE HUB'S FEED was permanently removed (never a row that is merely missing from the replica). `after`/`next` page over those item ids.
   */
  'mirror.journal.removed': { params: { grantId: string; after: string | null; limit: number }; result: { entries: MirrorRemovedRecord[]; next: string | null } };
  /** Which of these items were permanently removed, by the same proof. */
  'mirror.items.removed': { params: { itemIds: string[] }; result: { itemIds: string[] } };
  'mirror.cursor.get': { params: { grantId: string }; result: MirrorCursorRecord };
  'mirror.cursor.set': { params: { grantId: string; cursor: string | null; done: boolean }; result: { ok: true } };
}
export type MirrorAgentMethod = keyof MirrorAgentMethodMap;

export type MirrorParsed<P> = { readonly ok: true; readonly params: P } | { readonly ok: false; readonly message: string };
export type MirrorParser<P> = (value: unknown) => MirrorParsed<P>;

const bad = (message: string): { ok: false; message: string } => ({ ok: false, message });
const isPlain = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
function closed(v: unknown, allowed: readonly string[]): Record<string, unknown> | null {
  if (!isPlain(v)) return null;
  for (const key of Object.keys(v)) if (!allowed.includes(key)) return null;
  return v;
}
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const SHA_RE = /^[0-9a-f]{64}$/;
const GRANT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const ITEM_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

export const isMirrorGrantId = (v: unknown): v is string => typeof v === 'string' && GRANT_ID_RE.test(v);
export const isMirrorItemId = (v: unknown): v is string => typeof v === 'string' && ITEM_ID_RE.test(v);

/** A relative, `/`-separated path under the granted folder: no leading slash, drive, UNC, backslash, `..`, `.`, empty segment or control character. */
export function isMirrorRelPath(v: unknown): v is string {
  if (typeof v !== 'string' || v.length < 1 || v.length > MIRROR_REL_PATH_MAX) return false;
  if (v.startsWith('/') || v.includes('\\') || /^[A-Za-z]:/.test(v) || /[\u0000-\u001f]/.test(v)) return false;
  return !v.split('/').some((segment) => segment === '' || segment === '..' || segment === '.');
}

function parseRecord(value: unknown): MirrorJournalRecord | null {
  const o = closed(value, ['itemId', 'path', 'textHash', 'frontMatterRaw', 'writtenAt', 'state', 'reason', 'conflictPath', 'conflictHash', 'baseBody', 'files']);
  if (o === null || !isMirrorItemId(o['itemId']) || !isMirrorRelPath(o['path']) || typeof o['textHash'] !== 'string' || !SHA_RE.test(o['textHash'])) return null;
  if (o['frontMatterRaw'] !== null && !(typeof o['frontMatterRaw'] === 'string' && o['frontMatterRaw'].length <= MIRROR_FRONT_MATTER_STORE_MAX)) return null;
  if (!isInt(o['writtenAt'], 0, Number.MAX_SAFE_INTEGER)) return null;
  if (typeof o['state'] !== 'string' || !(MIRROR_JOURNAL_STATES as readonly string[]).includes(o['state'])) return null;
  if (o['reason'] !== null && !(typeof o['reason'] === 'string' && (MIRROR_JOURNAL_REASONS as readonly string[]).includes(o['reason']))) return null;
  if (o['conflictPath'] !== null && !isMirrorRelPath(o['conflictPath'])) return null;
  if (o['conflictHash'] !== null && !(typeof o['conflictHash'] === 'string' && SHA_RE.test(o['conflictHash']))) return null;
  if (o['baseBody'] !== undefined && o['baseBody'] !== null && !(typeof o['baseBody'] === 'string' && o['baseBody'].length <= MIRROR_BASE_BODY_MAX_CHARS)) return null;
  const files: MirrorJournalFile[] = [];
  if (o['files'] !== undefined) {
    if (!Array.isArray(o['files']) || o['files'].length > MIRROR_ROW_FILES_MAX) return null;
    for (const value of o['files']) {
      const file = closed(value, ['path', 'hash']);
      if (file === null || !isMirrorRelPath(file['path']) || typeof file['hash'] !== 'string' || !SHA_RE.test(file['hash'])) return null;
      files.push({ path: file['path'], hash: file['hash'] });
    }
  }
  return {
    ...(o['files'] === undefined ? {} : { files }),
    itemId: o['itemId'], path: o['path'], textHash: o['textHash'], frontMatterRaw: o['frontMatterRaw'] as string | null, writtenAt: o['writtenAt'], state: o['state'] as MirrorJournalState,
    reason: o['reason'] as MirrorJournalReason | null, conflictPath: o['conflictPath'] as string | null, conflictHash: o['conflictHash'] as string | null,
    ...(o['baseBody'] === undefined ? {} : { baseBody: o['baseBody'] as string | null }),
  };
}

export const MIRROR_METHODS = {
  'mirror.journal.lookup': {
    parse: ((v) => {
      const o = closed(v, ['grantId', 'itemIds', 'withBase']);
      if (o === null || !isMirrorGrantId(o['grantId']) || !Array.isArray(o['itemIds']) || o['itemIds'].length > MIRROR_JOURNAL_BATCH_MAX || !o['itemIds'].every(isMirrorItemId)) return bad('Expected { grantId, itemIds (at most 200), withBase? }.');
      if (o['withBase'] !== undefined && typeof o['withBase'] !== 'boolean') return bad('withBase must be a boolean.');
      return { ok: true, params: { grantId: o['grantId'], itemIds: [...(o['itemIds'] as string[])], ...(o['withBase'] === undefined ? {} : { withBase: o['withBase'] }) } };
    }) satisfies MirrorParser<{ grantId: string; itemIds: string[]; withBase?: boolean }>,
  },
  'mirror.journal.lookupPaths': {
    parse: ((v) => {
      const o = closed(v, ['grantId', 'paths']);
      if (o === null || !isMirrorGrantId(o['grantId']) || !Array.isArray(o['paths']) || o['paths'].length > MIRROR_JOURNAL_BATCH_MAX || !o['paths'].every(isMirrorRelPath)) return bad('Expected { grantId, paths (at most 200) }.');
      return { ok: true, params: { grantId: o['grantId'], paths: [...(o['paths'] as string[])] } };
    }) satisfies MirrorParser<{ grantId: string; paths: string[] }>,
  },
  'mirror.journal.attention': {
    parse: ((v) => {
      const o = closed(v, ['grantId', 'limit']);
      if (o === null || !isMirrorGrantId(o['grantId']) || !isInt(o['limit'], 1, MIRROR_ATTENTION_LIMIT_MAX)) return bad('Expected { grantId, limit (1 to 200) }.');
      return { ok: true, params: { grantId: o['grantId'], limit: o['limit'] } };
    }) satisfies MirrorParser<{ grantId: string; limit: number }>,
  },
  'mirror.journal.lookupPath': {
    parse: ((v) => {
      const o = closed(v, ['grantId', 'path']);
      if (o === null || !isMirrorGrantId(o['grantId']) || !isMirrorRelPath(o['path'])) return bad('Expected { grantId, path }.');
      return { ok: true, params: { grantId: o['grantId'], path: o['path'] } };
    }) satisfies MirrorParser<{ grantId: string; path: string }>,
  },
  'mirror.journal.page': {
    parse: ((v) => {
      const o = closed(v, ['grantId', 'after', 'limit']);
      if (o === null || !isMirrorGrantId(o['grantId']) || !isInt(o['limit'], 1, MIRROR_JOURNAL_PAGE_MAX)) return bad('Expected { grantId, after, limit (1 to 500) }.');
      if (o['after'] !== null && !isMirrorItemId(o['after'])) return bad('after is not valid.');
      return { ok: true, params: { grantId: o['grantId'], after: o['after'] as string | null, limit: o['limit'] } };
    }) satisfies MirrorParser<{ grantId: string; after: string | null; limit: number }>,
  },
  'mirror.journal.record': {
    parse: ((v) => {
      const o = closed(v, ['grantId', 'entries']);
      if (o === null || !isMirrorGrantId(o['grantId']) || !Array.isArray(o['entries']) || o['entries'].length > MIRROR_JOURNAL_BATCH_MAX) return bad('Expected { grantId, entries (at most 200) }.');
      const entries: MirrorJournalRecord[] = [];
      for (const item of o['entries']) {
        const record = parseRecord(item);
        if (record === null) return bad('A journal entry is not valid.');
        entries.push(record);
      }
      return { ok: true, params: { grantId: o['grantId'], entries } };
    }) satisfies MirrorParser<{ grantId: string; entries: MirrorJournalRecord[] }>,
  },
  'mirror.journal.forget': {
    parse: ((v) => {
      const o = closed(v, ['grantId', 'itemId']);
      if (o === null || !isMirrorGrantId(o['grantId']) || (o['itemId'] !== undefined && !isMirrorItemId(o['itemId']))) return bad('Expected { grantId, itemId? }.');
      return { ok: true, params: { grantId: o['grantId'], ...(o['itemId'] === undefined ? {} : { itemId: o['itemId'] as string }) } };
    }) satisfies MirrorParser<{ grantId: string; itemId?: string }>,
  },
  'mirror.journal.counts': {
    parse: ((v) => {
      const o = closed(v, ['grantId']);
      return o !== null && isMirrorGrantId(o['grantId']) ? { ok: true, params: { grantId: o['grantId'] } } : bad('Expected { grantId }.');
    }) satisfies MirrorParser<{ grantId: string }>,
  },
  'mirror.journal.removed': {
    parse: ((v) => {
      const o = closed(v, ['grantId', 'after', 'limit']);
      if (o === null || !isMirrorGrantId(o['grantId']) || !isInt(o['limit'], 1, MIRROR_JOURNAL_BATCH_MAX)) return bad('Expected { grantId, after, limit (1 to 200) }.');
      if (o['after'] !== null && !isMirrorItemId(o['after'])) return bad('after is not valid.');
      return { ok: true, params: { grantId: o['grantId'], after: o['after'] as string | null, limit: o['limit'] } };
    }) satisfies MirrorParser<{ grantId: string; after: string | null; limit: number }>,
  },
  'mirror.items.removed': {
    parse: ((v) => {
      const o = closed(v, ['itemIds']);
      return o !== null && Array.isArray(o['itemIds']) && o['itemIds'].length <= MIRROR_JOURNAL_BATCH_MAX && o['itemIds'].every(isMirrorItemId)
        ? { ok: true, params: { itemIds: [...(o['itemIds'] as string[])] } }
        : bad('Expected { itemIds (at most 200) }.');
    }) satisfies MirrorParser<{ itemIds: string[] }>,
  },
  'mirror.cursor.get': {
    parse: ((v) => {
      const o = closed(v, ['grantId']);
      return o !== null && isMirrorGrantId(o['grantId']) ? { ok: true, params: { grantId: o['grantId'] } } : bad('Expected { grantId }.');
    }) satisfies MirrorParser<{ grantId: string }>,
  },
  'mirror.cursor.set': {
    parse: ((v) => {
      const o = closed(v, ['grantId', 'cursor', 'done']);
      if (o === null || !isMirrorGrantId(o['grantId']) || typeof o['done'] !== 'boolean' || (o['cursor'] !== null && !isMirrorItemId(o['cursor']))) return bad('Expected { grantId, cursor, done }.');
      return { ok: true, params: { grantId: o['grantId'], cursor: o['cursor'] as string | null, done: o['done'] } };
    }) satisfies MirrorParser<{ grantId: string; cursor: string | null; done: boolean }>,
  },
} as const satisfies { readonly [M in MirrorAgentMethod]: { readonly parse: MirrorParser<MirrorAgentMethodMap[M]['params']> } };

export const MIRROR_AGENT_METHODS = Object.keys(MIRROR_METHODS) as MirrorAgentMethod[];

export function isMirrorAgentMethod(value: unknown): value is MirrorAgentMethod {
  return typeof value === 'string' && (MIRROR_AGENT_METHODS as readonly string[]).includes(value);
}

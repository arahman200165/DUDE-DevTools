import type { SaveSphereReplicaPreview } from '../hub/savesphere-replica.schema.js';

/**
 * The SaveSphere replica as the Device Agent serves it to desktop main (32-SS2, Milestone 878, PD-169, PD-171). The Agent owns
 * `savesphere-replica.db`, stores Yjs updates as opaque bytes (it never imports Yjs) and syncs it with the Hub; the renderer builds the Y.Doc.
 *
 * ONE table, `SAVESPHERE_METHODS`, names every method, its IPC channel (`dude:savesphere:*`), its argument arity and its strict parser. Desktop main
 * parses with it before the Agent is called and the Agent parses again before it acts, so a hostile caller meets the same closed grammar twice:
 * a plain object with exactly the known keys, bounded strings and numbers, ids of the Hub's id shape, base64 payloads bounded by the document
 * ceilings (PD-161: at most 256 KiB per update). Bytes travel as base64 text because the Agent pipe and IPC carry JSON.
 */

export const SAVESPHERE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** One update frame: PD-161. Repeated here because this module must not import the document package. */
export const SAVESPHERE_UPDATE_MAX_BYTES = 256 * 1024;
export const SAVESPHERE_UPDATE_MAX_BASE64 = Math.ceil(SAVESPHERE_UPDATE_MAX_BYTES / 3) * 4;
/** The most bytes of one document `savesphere.doc.read` answers (a 4 MiB state plus its log); more is refused `too-large`, never truncated. */
export const SAVESPHERE_DOC_READ_MAX_BYTES = 24 * 1024 * 1024;
/** The largest slice `savesphere.attachments.read` returns in one call. */
export const SAVESPHERE_ATTACHMENT_SLICE_MAX_BYTES = 8 * 1024 * 1024;
export const SAVESPHERE_ATTACHMENT_SLICE_DEFAULT_BYTES = 4 * 1024 * 1024;
export const SAVESPHERE_DERIVED_MAX = { passages: 10_000, links: 10_000, passageChars: 64 * 1024, totalChars: 8 * 1024 * 1024 } as const;
export const SAVESPHERE_SAVE_STATES_MAX_IDS = 200;
/** Item ids one `savesphere.changed` event names before it says `itemsTruncated` and the renderer reloads what it shows. */
export const SAVESPHERE_CHANGE_ITEMS_MAX = 200;

// ---- Wire types ---------------------------------------------------------------------------------------------------------------------------

/** The closed save-state vocabulary of PD-164 (`SAVE_STATES` in `@dude-devtools/savesphere`; the Agent asserts they agree). */
export type SaveSphereLocalSaveState = 'locally-saved' | 'pending-upload' | 'saved-to-hub' | 'failed';

/** The base kinds a replica holds (PD-243: the four SS1-SS4 kinds plus the five SS5 built-ins; the vault types never reach a replica). */
export type SaveSphereLocalItemType = 'note' | 'file' | 'bookmark' | 'canvas' | 'task' | 'journal' | 'flashcard' | 'person' | 'event';

export interface SaveSphereLocalItem {
  id: string;
  /** `bookmark` from Milestone 898 (replica version 2). */
  type: SaveSphereLocalItemType;
  /** The owner-defined type row (PD-243, replica version 5); null means the built-in type of the base kind. */
  typeId?: string | null;
  title: string;
  pinned: boolean;
  archived: boolean;
  needsReview: boolean;
  trashedAt: string | null;
  purgeEligible: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
  collectionIds: string[];
  tags: string[];
  deletedEdit: boolean;
  conflictOf: string | null;
  createdByDevice: string | null;
  /** `pending`: a local edit the Hub has not confirmed; `failed`: the Hub refused it (see `savesphere.ops.list`). */
  syncState: 'synced' | 'pending' | 'failed';
  /** The inbox fields (PD-183, Milestone 898): untriaged while `inboxAt` is set. Optional so a renderer built before them still compiles. */
  inboxAt?: string | null;
  inboxReason?: 'capture' | 'duplicate' | 'needs-review' | 'import-report' | null;
  snoozedUntil?: string | null;
}

export interface SaveSphereLocalCollection {
  id: string; kind: string; name: string; parentId: string | null; sort: number; revision: number; createdAt: string; updatedAt: string; trashedAt: string | null;
}
export interface SaveSphereLocalTag { name: string; id: string | null; itemCount: number }
export interface SaveSphereLocalLink {
  linkId: string; kind: string; source: string; label: string | null; fromItemId: string; fromBlockId: string | null; toItemId: string | null; toBlockId: string | null;
  targetText: string | null; toTitle: string | null; createdAt: string;
}
export interface SaveSphereLocalBacklink {
  linkId: string; kind: string; source: string; label: string | null; fromItemId: string; fromTitle: string; fromTrashed: boolean; fromBlockId: string | null; toBlockId: string | null; createdAt: string;
}
export interface SaveSphereLocalAttachment {
  id: string; itemId: string; sha256: string; name: string; mediaType: string; size: number; role: string; trashedAt: string | null; createdAt: string;
  /** `present`: the bytes are on this device (viewable offline); `partial`/`absent`: not yet, or evicted (a view fetches them from the Hub within the budget). */
  blob: 'absent' | 'partial' | 'present';
}
export interface SaveSphereLocalRange { start: number; end: number }
export interface SaveSphereLocalSearchHit {
  item: SaveSphereLocalItem; score: number; titleRanges: SaveSphereLocalRange[];
  /** `attachmentId` (Milestone 988, PD-232): for an `ocr` or `annotation` passage the Hub fed, the PDF or image the text was found in, when known. */
  snippet: { blockId: string; kind: string; text: string; ranges: SaveSphereLocalRange[]; attachmentId?: string } | null;
}
export interface SaveSphereLocalSearchPage { results: SaveSphereLocalSearchHit[]; nextOffset: number | null }

/** One record of the metadata outbox. `conflict` and `rejected` stay until `savesphere.ops.dismiss`. */
export interface SaveSphereLocalOp {
  opId: string; type: string; itemId: string | null; state: 'pending' | 'inflight' | 'acked' | 'conflict' | 'rejected'; status: string | null;
  conflictCopyId: string | null; deletedEdit: boolean; reason: string | null; message: string | null; createdAt: string; updatedAt: string;
}

/** A document as the renderer rebuilds it: apply `snapshot`, then every `updates` in order, then every `pending` (the local edits the Hub has not numbered). All bytes are base64 and opaque. */
export interface SaveSphereLocalDoc {
  itemId: string;
  snapshot: string | null;
  updates: Array<{ seq: number; update: string }>;
  pending: Array<{ opId: string; update: string }>;
  baseSeq: number;
  lastSeq: number;
}

export interface SaveSphereLocalItemSave {
  itemId: string;
  state: SaveSphereLocalSaveState;
  /** Metadata operations plus document updates not yet acknowledged. */
  outstanding: number;
  /** The Hub kept a conflict copy of, or deleted-edit-restored, this item: the owner has a record to look at. */
  conflict: boolean;
  error: string | null;
}

export interface SaveSphereLocalUsage { databaseBytes: number; blobBytes: number; usedBytes: number; budgetBytes: number; overBudget: boolean }
export interface SaveSphereLocalOutbox {
  ops: Record<'pending' | 'inflight' | 'acked' | 'conflict' | 'rejected', number>;
  docUpdates: { pending: number; inflight: number; failed: number };
}
export interface SaveSphereLocalRun {
  startedAt: string; finishedAt: string;
  outcome: 'ok' | 'partial' | 'blocked' | 'failed' | 'not-enabled';
  stoppedIn: 'feed' | 'ops' | 'docs-push' | 'docs-pull' | 'blobs' | null;
  error: null | { phase: string; kind: string; reason?: string; message: string };
  retryAfterMs: number | null;
  moreToDo: boolean;
  feedEntries: number; opsSent: number; docsPushed: number; docsPulled: number; blobsFetched: number;
}

/**
 * The phase says what the replica is doing and why it may not: `category-off` (the SaveSphere sync category is off on this device, so nothing opens or syncs),
 * `not-enabled`, `needs-confirm` (enabled, waiting for the budget confirmation: nothing is downloaded before it), `blocked` (sync cannot run: `blockedBy`
 * is the Device Agent's sync phase, for example `needs-first-sync`, `paused`, `revoked`), `offline` (the Hub is unreachable: reads and edits still work),
 * `syncing`, `idle`, `error` (the last run failed; `lastRun.error` and `message` say how) and `unavailable` (the replica file is corrupt or newer than
 * this build; it is never deleted by itself).
 */
export type SaveSphereLocalPhase = 'category-off' | 'not-enabled' | 'needs-confirm' | 'blocked' | 'offline' | 'syncing' | 'idle' | 'error' | 'unavailable';
export interface SaveSphereLocalStatus {
  phase: SaveSphereLocalPhase;
  categoryEnabled: boolean;
  enabled: boolean;
  confirmed: boolean;
  confirmedAt: string | null;
  budgetBytes: number | null;
  blockedBy: string | null;
  /** A short sentence for the owner (no paths, no credentials); null when there is nothing to say. */
  message: string | null;
  /** The replica files on disk, whether or not the category is on: this is what `savesphere.wipe` deletes. */
  localCopy: { exists: boolean; bytes: number };
  usage: SaveSphereLocalUsage | null;
  counts: { items: number; notes: number; files: number; trashed: number } | null;
  /** The whole replica's save state in the PD-164 vocabulary: `failed` beats `pending-upload` beats `locally-saved` beats `saved-to-hub`. */
  save: { state: SaveSphereLocalSaveState; outstanding: number; failed: number; conflicts: number };
  outbox: SaveSphereLocalOutbox | null;
  lastSyncedAt: string | null;
  feedSeq: number;
  headSeq: number;
  lastRun: SaveSphereLocalRun | null;
}

/** What changed, pushed as `savesphere.changed`. `source: 'local'` is a write made through this API (the caller already knows); `sync` came from the Hub, and a `docs` entry then means remote updates were stored. */
export interface SaveSphereLocalChange {
  source: 'local' | 'sync';
  items: string[];
  /** True when the item list was too long (or unknown, such as after a wipe): reload what is shown. */
  itemsTruncated: boolean;
  docs: string[];
  state: boolean;
  outbox: boolean;
  blobs: boolean;
}

export interface SaveSphereLocalItemFilter {
  collectionId?: string;
  includeDescendants?: boolean;
  tag?: string;
  type?: SaveSphereLocalItemType;
  pinned?: boolean;
  archived?: boolean | 'any';
  trashed?: boolean | 'any';
  needsReview?: boolean;
  sort?: 'updated' | 'created' | 'title' | 'trashed';
  direction?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}
export interface SaveSphereLocalSearchOptions {
  collectionId?: string;
  includeDescendants?: boolean;
  tag?: string;
  type?: SaveSphereLocalItemType;
  archived?: boolean | 'any';
  trashed?: boolean | 'any';
  from?: string;
  to?: string;
  dateField?: 'updated' | 'created';
  limit?: number;
  offset?: number;
}
export interface SaveSphereLocalItemPatch { title?: string; pinned?: boolean; archived?: boolean; tags?: string[]; collectionIds?: string[] }
export interface SaveSphereLocalDerived {
  passages: Array<{ blockId: string; kind: string; text: string }>;
  links: Array<{ blockId: string; targetItemId: string; targetBlockId?: string; label?: string }>;
}

export interface SaveSphereLocalAttachmentSlice {
  /** Base64 of the bytes `start` to `end` inclusive. */
  base64: string;
  start: number;
  end: number;
  size: number;
  name: string;
  mediaType: string;
  /** True when this call had to fetch the file from the Hub first (it was not on this device). */
  fetchedFromHub: boolean;
}

type None = Record<string, never>;

export interface SaveSphereAgentMethodMap {
  'savesphere.status': { params: None; result: SaveSphereLocalStatus };
  /** Needs the `savesphere` sync category on (`category-off`). Enables on the Hub (idempotent), opens the replica and answers the first-sync preview for `budgetBytes`; downloads nothing. */
  'savesphere.enable': { params: { budgetBytes?: number }; result: { status: SaveSphereLocalStatus; preview: SaveSphereReplicaPreview } };
  /** The owner confirmed the preview and budget: records them on the Hub and here, then the first sync starts. */
  'savesphere.confirm': { params: { budgetBytes?: number }; result: SaveSphereLocalStatus };
  /** Stops replicating (tells the Hub when it can, turns the sync category off) and KEEPS the local copy and unsent edits; `savesphere.wipe` deletes it. */
  'savesphere.disable': { params: None; result: SaveSphereLocalStatus };
  /** Deletes the local copy (database, documents, attachments). Refused with `pending-changes` while edits have not reached the Hub unless `discardPending`. Tells the Hub the replica is gone when it can. */
  'savesphere.wipe': { params: { discardPending?: boolean }; result: SaveSphereLocalStatus };
  'savesphere.budget.get': { params: None; result: { budgetBytes: number | null; usage: SaveSphereLocalUsage | null } };
  /** 256 MiB to 1 TiB; evicts least recently used unpinned attachments when the new budget is smaller than the usage. */
  'savesphere.budget.set': { params: { budgetBytes: number }; result: SaveSphereLocalStatus };
  'savesphere.syncNow': { params: None; result: SaveSphereLocalStatus };
  'savesphere.items.list': { params: { filter?: SaveSphereLocalItemFilter }; result: SaveSphereLocalItem[] };
  'savesphere.items.get': { params: { itemId: string }; result: SaveSphereLocalItem | null };
  'savesphere.items.search': { params: { q: string; options?: SaveSphereLocalSearchOptions }; result: SaveSphereLocalSearchPage };
  'savesphere.items.needsReview': { params: { limit?: number }; result: SaveSphereLocalItem[] };
  'savesphere.tags.list': { params: None; result: SaveSphereLocalTag[] };
  'savesphere.collections.list': { params: { includeTrashed?: boolean }; result: SaveSphereLocalCollection[] };
  'savesphere.links.list': { params: { itemId: string }; result: SaveSphereLocalLink[] };
  'savesphere.backlinks.list': { params: { itemId: string; includeTrashed?: boolean }; result: SaveSphereLocalBacklink[] };
  'savesphere.attachments.list': { params: { itemId: string }; result: SaveSphereLocalAttachment[] };
  /** A note only (a file needs an upload on the Hub). The row is written locally with its outbox operation in one transaction. */
  'savesphere.items.create': { params: { id?: string; title?: string; pinned?: boolean; archived?: boolean; tags?: string[]; collectionIds?: string[] }; result: SaveSphereLocalItem };
  'savesphere.items.edit': { params: { itemId: string; patch: SaveSphereLocalItemPatch }; result: SaveSphereLocalItem };
  'savesphere.items.trash': { params: { itemId: string }; result: SaveSphereLocalItem };
  'savesphere.items.restore': { params: { itemId: string }; result: SaveSphereLocalItem };
  /** Null when the replica holds no document for the item yet (a new note: the renderer seeds one and appends its first update). */
  /**
   * `docId` (Milestone 994, PD-218) addresses a canvas document: `canvas:<itemId>` with the same `itemId`. Absent, the call is the item's note-body alias as before. A `pdf-annotations`
   * doc id is refused by the parser (the renderer opens no annotation document through the replica).
   */
  'savesphere.doc.read': { params: { itemId: string; docId?: string }; result: SaveSphereLocalDoc | null };
  /** `update` is one opaque Yjs update (at most 256 KiB decoded); `derived` replaces the item's passages and links in the same transaction. Repeating an `opId` stores nothing. */
  'savesphere.doc.append': { params: { itemId: string; docId?: string; update: string; opId?: string; derived?: SaveSphereLocalDerived }; result: { opId: string; duplicate: boolean; save: SaveSphereLocalItemSave } };
  /** After applying remote updates (`savesphere.doc.stale` lists the notes that need it): replaces the item's passages and links. */
  'savesphere.doc.setDerived': { params: { itemId: string; docId?: string; derived: SaveSphereLocalDerived }; result: { ok: true } };
  /** The documents that need it: a note's item id (its note-body alias) or a canvas's `canvas:<itemId>` doc id (Milestone 994); pass either back as the `itemId`/`docId` of `setDerived`. */
  'savesphere.doc.stale': { params: None; result: { itemIds: string[] } };
  /** Save state per item (PD-164). With `itemIds` (at most 200) one row each; without, every item that is not settled. */
  'savesphere.saveStates': { params: { itemIds?: string[] }; result: SaveSphereLocalItemSave[] };
  'savesphere.ops.list': { params: { states?: Array<'pending' | 'inflight' | 'acked' | 'conflict' | 'rejected'> }; result: SaveSphereLocalOp[] };
  'savesphere.ops.dismiss': { params: { opId: string }; result: { dismissed: boolean } };
  /** A slice of an attachment (default 4 MiB, at most 8 MiB). Served from this device when it holds the file; otherwise fetched from the Hub when it fits the budget (`blob-unavailable` offline or over budget). */
  'savesphere.attachments.read': { params: { attachmentId: string; start?: number; length?: number }; result: SaveSphereLocalAttachmentSlice };
}

export type SaveSphereAgentMethod = keyof SaveSphereAgentMethodMap;

// ---- Strict parsers --------------------------------------------------------------------------------------------------------------------------

export type SaveSphereParsed<P> = { readonly ok: true; readonly params: P } | { readonly ok: false; readonly message: string };
export type SaveSphereParser<P> = (value: unknown) => SaveSphereParsed<P>;

const bad = (message: string): { ok: false; message: string } => ({ ok: false, message });
const isPlain = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
/** The object when it is plain and every key is allowed, else null. Own enumerable keys only; `__proto__` is never allowed. */
function closed(v: unknown, allowed: readonly string[]): Record<string, unknown> | null {
  if (!isPlain(v)) return null;
  for (const key of Object.keys(v)) if (!allowed.includes(key)) return null;
  return v;
}
const isId = (v: unknown): v is string => typeof v === 'string' && SAVESPHERE_ID_RE.test(v);
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

/** Decoded size of a well-formed base64 text, or -1. */
export function saveSphereBase64Size(text: unknown): number {
  if (typeof text !== 'string' || text.length === 0 || text.length % 4 !== 0 || !BASE64_RE.test(text)) return -1;
  const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  return (text.length / 4) * 3 - padding;
}

const none: SaveSphereParser<None> = (v) => (closed(v, []) === null ? bad('Takes no parameters.') : { ok: true, params: {} });

function optBudget(v: unknown): number | undefined | null {
  if (v === undefined) return undefined;
  // The Hub's bounds are 256 MiB to 1 TiB; the Agent and the Hub re-check them, this only keeps the value a safe whole number.
  return isInt(v, 1, 2 ** 50) ? v : null;
}

const budgetOptional: SaveSphereParser<{ budgetBytes?: number }> = (v) => {
  const o = closed(v, ['budgetBytes']);
  if (o === null) return bad('Expected { budgetBytes? }.');
  const b = optBudget(o['budgetBytes']);
  if (b === null) return bad('budgetBytes must be a whole number of bytes.');
  return { ok: true, params: b === undefined ? {} : { budgetBytes: b } };
};

const itemIdOnly: SaveSphereParser<{ itemId: string }> = (v) => {
  const o = closed(v, ['itemId']);
  return o !== null && isId(o['itemId']) ? { ok: true, params: { itemId: o['itemId'] } } : bad('Expected { itemId }.');
};

/** The document ids the renderer RPC accepts beside an item id: `canvas:<itemId>` for that same item and nothing else (a note body is the item id alone). */
export const SAVESPHERE_CANVAS_DOC_PREFIX = 'canvas:';
export function isSaveSphereCanvasDocRef(itemId: string, docId: unknown): docId is string {
  return typeof docId === 'string' && docId.length === SAVESPHERE_CANVAS_DOC_PREFIX.length + itemId.length && docId.startsWith(SAVESPHERE_CANVAS_DOC_PREFIX)
    && docId.slice(SAVESPHERE_CANVAS_DOC_PREFIX.length) === itemId && SAVESPHERE_ID_RE.test(itemId);
}
/** `undefined` when absent, the doc id when it is a valid canvas doc id of `itemId`, `null` when it is present and not. */
function optDocRef(itemId: string, v: unknown): string | undefined | null {
  if (v === undefined) return undefined;
  return isSaveSphereCanvasDocRef(itemId, v) ? v : null;
}

const itemAndDoc: SaveSphereParser<{ itemId: string; docId?: string }> = (v) => {
  const o = closed(v, ['itemId', 'docId']);
  if (o === null || !isId(o['itemId'])) return bad('Expected { itemId, docId? }.');
  const docId = optDocRef(o['itemId'], o['docId']);
  if (docId === null) return bad('docId must be canvas:<itemId> of the same item.');
  return { ok: true, params: docId === undefined ? { itemId: o['itemId'] } : { itemId: o['itemId'], docId } };
};

const TAG_MAX = 200;
const TAGS_MAX = 50;
const TITLE_MAX = 300;
function stringList(v: unknown, itemMax: number, countMax: number, idShape: boolean): string[] | null {
  if (!Array.isArray(v) || v.length > countMax) return null;
  const out: string[] = [];
  for (const entry of v) {
    if (typeof entry !== 'string' || entry.length === 0 || entry.length > itemMax) return null;
    if (idShape && !SAVESPHERE_ID_RE.test(entry)) return null;
    out.push(entry);
  }
  return out;
}

function parsePatch(v: unknown): SaveSphereLocalItemPatch | null {
  const o = closed(v, ['title', 'pinned', 'archived', 'tags', 'collectionIds']);
  if (o === null || Object.keys(o).length === 0) return null;
  const patch: SaveSphereLocalItemPatch = {};
  if (o['title'] !== undefined) { if (typeof o['title'] !== 'string' || o['title'].length > TITLE_MAX) return null; patch.title = o['title']; }
  if (o['pinned'] !== undefined) { if (!isBool(o['pinned'])) return null; patch.pinned = o['pinned']; }
  if (o['archived'] !== undefined) { if (!isBool(o['archived'])) return null; patch.archived = o['archived']; }
  if (o['tags'] !== undefined) { const tags = stringList(o['tags'], TAG_MAX, TAGS_MAX, false); if (tags === null) return null; patch.tags = tags; }
  if (o['collectionIds'] !== undefined) { const ids = stringList(o['collectionIds'], 64, TAGS_MAX, true); if (ids === null) return null; patch.collectionIds = ids; }
  return patch;
}

const TRI = (v: unknown): v is boolean | 'any' => v === 'any' || isBool(v);

const LOCAL_ITEM_TYPES: readonly SaveSphereLocalItemType[] = ['note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event'];

function parseFilter(v: unknown, keys: readonly string[], search: boolean): Record<string, unknown> | null {
  const o = closed(v, keys);
  if (o === null) return null;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(o)) {
    if (value === undefined) continue;
    switch (key) {
      case 'collectionId': if (!isId(value)) return null; break;
      case 'includeDescendants': case 'pinned': case 'needsReview': if (!isBool(value)) return null; break;
      case 'tag': if (typeof value !== 'string' || value.length === 0 || value.length > TAG_MAX) return null; break;
      case 'type': if (typeof value !== 'string' || !LOCAL_ITEM_TYPES.includes(value as SaveSphereLocalItemType)) return null; break;
      case 'archived': case 'trashed': if (!TRI(value)) return null; break;
      case 'sort': if (value !== 'updated' && value !== 'created' && value !== 'title' && value !== 'trashed') return null; break;
      case 'direction': if (value !== 'asc' && value !== 'desc') return null; break;
      case 'dateField': if (value !== 'updated' && value !== 'created') return null; break;
      case 'from': case 'to': if (typeof value !== 'string' || value.length === 0 || value.length > 40) return null; break;
      case 'limit': if (!isInt(value, 1, search ? 50 : 500)) return null; break;
      case 'offset': if (!isInt(value, 0, search ? 500 : 1_000_000)) return null; break;
      default: return null;
    }
    out[key] = value;
  }
  return out;
}

const LIST_KEYS = ['collectionId', 'includeDescendants', 'tag', 'type', 'pinned', 'archived', 'trashed', 'needsReview', 'sort', 'direction', 'limit', 'offset'] as const;
const SEARCH_KEYS = ['collectionId', 'includeDescendants', 'tag', 'type', 'archived', 'trashed', 'from', 'to', 'dateField', 'limit', 'offset'] as const;

function parseDerived(v: unknown): SaveSphereLocalDerived | null {
  const o = closed(v, ['passages', 'links']);
  if (o === null || !Array.isArray(o['passages']) || !Array.isArray(o['links'])) return null;
  if (o['passages'].length > SAVESPHERE_DERIVED_MAX.passages || o['links'].length > SAVESPHERE_DERIVED_MAX.links) return null;
  const passages: SaveSphereLocalDerived['passages'] = [];
  let total = 0;
  for (const p of o['passages']) {
    const e = closed(p, ['blockId', 'kind', 'text']);
    if (e === null || !isId(e['blockId']) || typeof e['kind'] !== 'string' || e['kind'].length === 0 || e['kind'].length > 32) return null;
    if (typeof e['text'] !== 'string' || e['text'].length > SAVESPHERE_DERIVED_MAX.passageChars) return null;
    total += e['text'].length;
    if (total > SAVESPHERE_DERIVED_MAX.totalChars) return null;
    passages.push({ blockId: e['blockId'], kind: e['kind'], text: e['text'] });
  }
  const links: SaveSphereLocalDerived['links'] = [];
  for (const l of o['links']) {
    const e = closed(l, ['blockId', 'targetItemId', 'targetBlockId', 'label']);
    if (e === null || !isId(e['blockId']) || !isId(e['targetItemId'])) return null;
    if (e['targetBlockId'] !== undefined && !isId(e['targetBlockId'])) return null;
    if (e['label'] !== undefined && (typeof e['label'] !== 'string' || e['label'].length === 0 || e['label'].length > 200)) return null;
    links.push({
      blockId: e['blockId'], targetItemId: e['targetItemId'],
      ...(e['targetBlockId'] === undefined ? {} : { targetBlockId: e['targetBlockId'] as string }), ...(e['label'] === undefined ? {} : { label: e['label'] as string }),
    });
  }
  return { passages, links };
}

const OP_STATES = ['pending', 'inflight', 'acked', 'conflict', 'rejected'] as const;

interface MethodDefinition<M extends SaveSphereAgentMethod> {
  readonly channel: string;
  /** Exact number of arguments the renderer passes: 0, or 1 (one plain object). */
  readonly arity: 0 | 1;
  readonly parse: SaveSphereParser<SaveSphereAgentMethodMap[M]['params']>;
}

export const SAVESPHERE_METHODS = {
  'savesphere.status': { channel: 'dude:savesphere:status', arity: 0, parse: none },
  'savesphere.enable': { channel: 'dude:savesphere:enable', arity: 1, parse: budgetOptional },
  'savesphere.confirm': { channel: 'dude:savesphere:confirm', arity: 1, parse: budgetOptional },
  'savesphere.disable': { channel: 'dude:savesphere:disable', arity: 0, parse: none },
  'savesphere.wipe': {
    channel: 'dude:savesphere:wipe', arity: 1,
    parse: (v) => {
      const o = closed(v, ['discardPending']);
      if (o === null || (o['discardPending'] !== undefined && !isBool(o['discardPending']))) return bad('Expected { discardPending? }.');
      return { ok: true, params: o['discardPending'] === undefined ? {} : { discardPending: o['discardPending'] } };
    },
  },
  'savesphere.budget.get': { channel: 'dude:savesphere:budget:get', arity: 0, parse: none },
  'savesphere.budget.set': {
    channel: 'dude:savesphere:budget:set', arity: 1,
    parse: (v) => {
      const o = closed(v, ['budgetBytes']);
      return o !== null && isInt(o['budgetBytes'], 1, 2 ** 50) ? { ok: true, params: { budgetBytes: o['budgetBytes'] } } : bad('Expected { budgetBytes } as a whole number of bytes.');
    },
  },
  'savesphere.syncNow': { channel: 'dude:savesphere:syncNow', arity: 0, parse: none },
  'savesphere.items.list': {
    channel: 'dude:savesphere:items:list', arity: 1,
    parse: (v) => {
      const o = closed(v, ['filter']);
      if (o === null) return bad('Expected { filter? }.');
      if (o['filter'] === undefined) return { ok: true, params: {} };
      const filter = parseFilter(o['filter'], LIST_KEYS, false);
      return filter === null ? bad('The filter is not valid.') : { ok: true, params: { filter: filter as SaveSphereLocalItemFilter } };
    },
  },
  'savesphere.items.get': { channel: 'dude:savesphere:items:get', arity: 1, parse: itemIdOnly },
  'savesphere.items.search': {
    channel: 'dude:savesphere:items:search', arity: 1,
    parse: (v) => {
      const o = closed(v, ['q', 'options']);
      if (o === null || typeof o['q'] !== 'string' || o['q'].length > 256) return bad('Expected { q, options? } with q of at most 256 characters.');
      if (o['options'] === undefined) return { ok: true, params: { q: o['q'] } };
      const options = parseFilter(o['options'], SEARCH_KEYS, true);
      return options === null ? bad('The search options are not valid.') : { ok: true, params: { q: o['q'], options: options as SaveSphereLocalSearchOptions } };
    },
  },
  'savesphere.items.needsReview': {
    channel: 'dude:savesphere:items:needsReview', arity: 1,
    parse: (v) => {
      const o = closed(v, ['limit']);
      if (o === null || (o['limit'] !== undefined && !isInt(o['limit'], 1, 500))) return bad('Expected { limit? } from 1 to 500.');
      return { ok: true, params: o['limit'] === undefined ? {} : { limit: o['limit'] as number } };
    },
  },
  'savesphere.tags.list': { channel: 'dude:savesphere:tags:list', arity: 0, parse: none },
  'savesphere.collections.list': {
    channel: 'dude:savesphere:collections:list', arity: 1,
    parse: (v) => {
      const o = closed(v, ['includeTrashed']);
      if (o === null || (o['includeTrashed'] !== undefined && !isBool(o['includeTrashed']))) return bad('Expected { includeTrashed? }.');
      return { ok: true, params: o['includeTrashed'] === undefined ? {} : { includeTrashed: o['includeTrashed'] } };
    },
  },
  'savesphere.links.list': { channel: 'dude:savesphere:links:list', arity: 1, parse: itemIdOnly },
  'savesphere.backlinks.list': {
    channel: 'dude:savesphere:backlinks:list', arity: 1,
    parse: (v) => {
      const o = closed(v, ['itemId', 'includeTrashed']);
      if (o === null || !isId(o['itemId']) || (o['includeTrashed'] !== undefined && !isBool(o['includeTrashed']))) return bad('Expected { itemId, includeTrashed? }.');
      return { ok: true, params: { itemId: o['itemId'], ...(o['includeTrashed'] === undefined ? {} : { includeTrashed: o['includeTrashed'] }) } };
    },
  },
  'savesphere.attachments.list': { channel: 'dude:savesphere:attachments:list', arity: 1, parse: itemIdOnly },
  'savesphere.items.create': {
    channel: 'dude:savesphere:items:create', arity: 1,
    parse: (v) => {
      const o = closed(v, ['id', 'title', 'pinned', 'archived', 'tags', 'collectionIds']);
      if (o === null) return bad('Expected { id?, title?, pinned?, archived?, tags?, collectionIds? }.');
      const params: SaveSphereAgentMethodMap['savesphere.items.create']['params'] = {};
      if (o['id'] !== undefined) { if (!isId(o['id'])) return bad('id is not a valid id.'); params.id = o['id']; }
      if (o['title'] !== undefined) { if (typeof o['title'] !== 'string' || o['title'].length > TITLE_MAX) return bad('title is too long.'); params.title = o['title']; }
      if (o['pinned'] !== undefined) { if (!isBool(o['pinned'])) return bad('pinned must be a boolean.'); params.pinned = o['pinned']; }
      if (o['archived'] !== undefined) { if (!isBool(o['archived'])) return bad('archived must be a boolean.'); params.archived = o['archived']; }
      if (o['tags'] !== undefined) { const tags = stringList(o['tags'], TAG_MAX, TAGS_MAX, false); if (tags === null) return bad('tags are not valid.'); params.tags = tags; }
      if (o['collectionIds'] !== undefined) { const ids = stringList(o['collectionIds'], 64, TAGS_MAX, true); if (ids === null) return bad('collectionIds are not valid.'); params.collectionIds = ids; }
      return { ok: true, params };
    },
  },
  'savesphere.items.edit': {
    channel: 'dude:savesphere:items:edit', arity: 1,
    parse: (v) => {
      const o = closed(v, ['itemId', 'patch']);
      if (o === null || !isId(o['itemId'])) return bad('Expected { itemId, patch }.');
      const patch = parsePatch(o['patch']);
      return patch === null ? bad('The patch is not valid.') : { ok: true, params: { itemId: o['itemId'], patch } };
    },
  },
  'savesphere.items.trash': { channel: 'dude:savesphere:items:trash', arity: 1, parse: itemIdOnly },
  'savesphere.items.restore': { channel: 'dude:savesphere:items:restore', arity: 1, parse: itemIdOnly },
  'savesphere.doc.read': { channel: 'dude:savesphere:doc:read', arity: 1, parse: itemAndDoc },
  'savesphere.doc.append': {
    channel: 'dude:savesphere:doc:append', arity: 1,
    parse: (v) => {
      const o = closed(v, ['itemId', 'docId', 'update', 'opId', 'derived']);
      if (o === null || !isId(o['itemId'])) return bad('Expected { itemId, docId?, update, opId?, derived? }.');
      const docId = optDocRef(o['itemId'], o['docId']);
      if (docId === null) return bad('docId must be canvas:<itemId> of the same item.');
      const size = saveSphereBase64Size(o['update']);
      if (size < 1 || size > SAVESPHERE_UPDATE_MAX_BYTES) return bad('update must be base64 of 1 byte to 256 KiB.');
      if (o['opId'] !== undefined && !isId(o['opId'])) return bad('opId is not a valid id.');
      const params: SaveSphereAgentMethodMap['savesphere.doc.append']['params'] = { itemId: o['itemId'], update: o['update'] as string };
      if (docId !== undefined) params.docId = docId;
      if (o['opId'] !== undefined) params.opId = o['opId'] as string;
      if (o['derived'] !== undefined) {
        const derived = parseDerived(o['derived']);
        if (derived === null) return bad('derived is not valid.');
        params.derived = derived;
      }
      return { ok: true, params };
    },
  },
  'savesphere.doc.setDerived': {
    channel: 'dude:savesphere:doc:setDerived', arity: 1,
    parse: (v) => {
      const o = closed(v, ['itemId', 'docId', 'derived']);
      if (o === null || !isId(o['itemId'])) return bad('Expected { itemId, docId?, derived }.');
      const docId = optDocRef(o['itemId'], o['docId']);
      if (docId === null) return bad('docId must be canvas:<itemId> of the same item.');
      const derived = parseDerived(o['derived']);
      return derived === null ? bad('derived is not valid.') : { ok: true, params: { itemId: o['itemId'], ...(docId === undefined ? {} : { docId }), derived } };
    },
  },
  'savesphere.doc.stale': { channel: 'dude:savesphere:doc:stale', arity: 0, parse: none },
  'savesphere.saveStates': {
    channel: 'dude:savesphere:saveStates', arity: 1,
    parse: (v) => {
      const o = closed(v, ['itemIds']);
      if (o === null) return bad('Expected { itemIds? }.');
      if (o['itemIds'] === undefined) return { ok: true, params: {} };
      const ids = stringList(o['itemIds'], 64, SAVESPHERE_SAVE_STATES_MAX_IDS, true);
      return ids === null || ids.length === 0 ? bad('itemIds must be 1 to 200 ids.') : { ok: true, params: { itemIds: ids } };
    },
  },
  'savesphere.ops.list': {
    channel: 'dude:savesphere:ops:list', arity: 1,
    parse: (v) => {
      const o = closed(v, ['states']);
      if (o === null) return bad('Expected { states? }.');
      if (o['states'] === undefined) return { ok: true, params: {} };
      if (!Array.isArray(o['states']) || o['states'].length === 0 || o['states'].length > OP_STATES.length || !o['states'].every((s) => (OP_STATES as readonly unknown[]).includes(s))) return bad('states are not valid.');
      return { ok: true, params: { states: [...new Set(o['states'] as typeof OP_STATES[number][])] } };
    },
  },
  'savesphere.ops.dismiss': {
    channel: 'dude:savesphere:ops:dismiss', arity: 1,
    parse: (v) => {
      const o = closed(v, ['opId']);
      return o !== null && typeof o['opId'] === 'string' && o['opId'].length > 0 && o['opId'].length <= 128 ? { ok: true, params: { opId: o['opId'] } } : bad('Expected { opId }.');
    },
  },
  'savesphere.attachments.read': {
    channel: 'dude:savesphere:attachments:read', arity: 1,
    parse: (v) => {
      const o = closed(v, ['attachmentId', 'start', 'length']);
      if (o === null || !isId(o['attachmentId'])) return bad('Expected { attachmentId, start?, length? }.');
      if (o['start'] !== undefined && !isInt(o['start'], 0, 2 ** 50)) return bad('start must be a whole number of bytes.');
      if (o['length'] !== undefined && !isInt(o['length'], 1, SAVESPHERE_ATTACHMENT_SLICE_MAX_BYTES)) return bad('length must be 1 byte to 8 MiB.');
      return {
        ok: true,
        params: { attachmentId: o['attachmentId'], ...(o['start'] === undefined ? {} : { start: o['start'] as number }), ...(o['length'] === undefined ? {} : { length: o['length'] as number }) },
      };
    },
  },
} satisfies { [M in SaveSphereAgentMethod]: MethodDefinition<M> };

export const SAVESPHERE_AGENT_METHODS = Object.keys(SAVESPHERE_METHODS) as SaveSphereAgentMethod[];
export const isSaveSphereAgentMethod = (value: unknown): value is SaveSphereAgentMethod => typeof value === 'string' && Object.hasOwn(SAVESPHERE_METHODS, value);

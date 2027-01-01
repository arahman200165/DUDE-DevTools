import { COLLECTION_DEPTH_MAX } from '../limits.js';
import { isVaultItemType } from '../item.js';
import { utf8ByteLength } from '../text-bytes.js';
import { trimEndChars, trimStartChars } from '../string-trim.js';

/**
 * The Markdown mirror's file layout (32-SS3, Milestone 919, PD-195): where each item's `.md` file and each attachment lives under the granted folder. Pure and deterministic: the same items,
 * notebooks and options always give the same paths, and a rename or a move of an item gives a (from, to) plan. No file is read or written here; the Electron engine (Milestone 919 part B)
 * writes, and Milestone 920 reads, through these names.
 *
 * Rules (the choices PD-195 left open are recorded in the Milestone 919 entry of the plan):
 *  - **File name:** `<sanitized title> [<id suffix>].md`. The suffix is the last 8 hex digits of the item ID (the random tail of a UUIDv7; its first digits are a timestamp), lengthened to 12, 16,
 *    ... only for an item whose path collides case-insensitively with an earlier item's (item IDs sort the order, so the outcome does not depend on the input order).
 *  - **Folders:** the notebook chain from the top-level notebook down to the item's primary notebook, one sanitized segment each. An item in several notebooks lives in its PRIMARY one: the
 *    notebook with the smallest ID (UUIDv7 sorts by creation time, so the oldest notebook that is in scope), because membership is a set and has no order of its own. Items with no notebook sit in
 *    the root of the granted folder (only when every notebook is mirrored). Two sibling notebooks whose names fold to the same text get the later one's ID suffix.
 *  - **Windows safety:** NFC; forbidden characters, control characters, zero-width and bidi characters removed or replaced; no trailing dot or space and no leading dot; the device names `CON`, `PRN`,
 *    `AUX`, `NUL`, `COM0-9`, `LPT0-9` (also with a superscript digit, and with an extension) are prefixed with `_`; folder names that equal a reserved directory get ` (notebook)`.
 *  - **Length:** a component is at most 255 UTF-8 bytes and the whole path at most `maxPath` (default 240, leaving room for the conflict-file suffix); titles are cut to fit, folders are shortened,
 *    and when even that does not fit the file goes to the root of the folder (`flattened`).
 *  - **Reserved directories:** `_attachments/` (every attachment, flat, as `<8 hex of its SHA-256>-<name>`) and `.savesphere/` (the engine's private state). No notebook folder takes either name.
 *  - **What is mirrored:** notes and bookmarks that are not in the trash. File items have no Markdown body and are left out in this milestone; the vault types are NEVER mirrored.
 *  - **Canvases (32-SS4, Milestone 990, PD-233):** a canvas that is not in the trash is two READ-ONLY files with the same stem rules, `<sanitized title> [<id suffix>].canvas.svg` and `<sanitized title> [<id suffix>].canvas.json`.
 *    Both names take part in the case-insensitive collision check (the suffix lengthens the same way) and the plan carries the second as `sidecarPath`. Neither is read back as a note.
 */

export const MIRROR_ATTACHMENTS_DIR = '_attachments';
/** The engine's private directory under the granted folder (journal, temporary files). Never an item or notebook folder. */
export const MIRROR_STATE_DIR = '.savesphere';
export const MIRROR_RESERVED_DIRS: readonly string[] = [MIRROR_ATTACHMENTS_DIR, MIRROR_STATE_DIR];
export const MIRROR_FILE_EXTENSION = '.md';
/** A canvas's read-only SVG and its JSON sidecar (Milestone 990). */
export const MIRROR_CANVAS_SVG_EXTENSION = '.canvas.svg';
export const MIRROR_CANVAS_JSON_EXTENSION = '.canvas.json';
/** The longest relative-plus-root path the layout plans for. Windows' classic limit is 260; the rest is the room a conflict file's suffix needs. */
export const MIRROR_MAX_PATH = 240;
/** Characters a conflict copy adds to a file name: ` (conflict <device> <time>)`. */
export const MIRROR_CONFLICT_RESERVE = 56;
export const MIRROR_TITLE_MAX_CHARS = 100;
export const MIRROR_SEGMENT_MAX_CHARS = 48;
export const MIRROR_SEGMENT_MIN_CHARS = 8;
const COMPONENT_MAX_BYTES = 200;
const DEFAULT_ROOT_LENGTH = 60;
const ID_SUFFIX_LENGTHS = [8, 12, 16, 20, 24, 32] as const;
const HASH_PREFIX_LENGTHS = [8, 12, 16, 24, 64] as const;

const DEVICE_NAME = /^(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$)$/i;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
const INVISIBLE = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\ufff9-\ufffc]/g;
const FORBIDDEN = /[<>:"/\\|?*]/g;

const codePoints = (text: string): string[] => Array.from(text);

/** Replaces lone surrogates (which no file system keeps faithfully) with U+FFFD, then NFC-normalizes. */
function wellFormed(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) { out += text[i]! + text[i + 1]!; i++; }
    else if (c >= 0xd800 && c <= 0xdfff) out += '�';
    else out += text[i]!;
  }
  return out.normalize('NFC');
}

function trimEnds(name: string): string {
  const trimmed = trimStartChars(trimEndChars(name, '. '), ' ');
  return trimmed.startsWith('.') ? `_${trimStartChars(trimmed, '.')}` : trimmed;
}

/** Cuts `text` to at most `maxChars` code points and `COMPONENT_MAX_BYTES` UTF-8 bytes (never inside a surrogate pair). */
function clamp(text: string, maxChars: number, maxBytes = COMPONENT_MAX_BYTES): string {
  let chars = codePoints(text);
  if (chars.length > maxChars) chars = chars.slice(0, maxChars);
  let out = chars.join('');
  while (utf8ByteLength(out) > maxBytes && chars.length > 0) { chars.pop(); out = chars.join(''); }
  return out;
}

/**
 * One path component from free text: Windows-safe, NFC, never empty, never a device name, never a dot name, at most `maxChars` characters. Deterministic and idempotent
 * (`sanitizeSegment(sanitizeSegment(x)) === sanitizeSegment(x)`).
 */
export function sanitizeSegment(name: string, maxChars: number = MIRROR_TITLE_MAX_CHARS): string {
  let text = wellFormed(name).replace(CONTROL, ' ').replace(INVISIBLE, '').replace(FORBIDDEN, '_').replace(/\s+/g, ' ');
  text = trimEnds(text);
  text = trimEnds(clamp(text, Math.max(1, maxChars)));
  if (text.length === 0) return 'Untitled';
  const stem = text.split('.')[0]!.trimEnd();
  if (DEVICE_NAME.test(stem)) text = `_${text}`;
  return text;
}

/** The comparison form of a path: what a case-insensitive file system treats as the same name. */
export const mirrorFoldKey = (path: string): string => wellFormed(path).toLowerCase();

/** The last `length` hex digits of an item ID without its dashes, lower-case. */
export function shortIdOf(id: string, length = 8): string {
  const hex = id.replace(/-/g, '').toLowerCase().replace(/[^0-9a-f]/g, '0');
  return hex.length <= length ? hex.padStart(length, '0') : hex.slice(hex.length - length);
}

const ID_SUFFIX_IN_NAME = /\s\[([0-9a-f]{8,32})\]\.md$/;
/** The ID suffix of a mirror file name (`Title [a1b2c3d4].md`), or null for a file the mirror did not name. A conflict copy keeps the original's suffix before its own text and is not matched. */
export function parseMirrorFileName(fileName: string): { title: string; idSuffix: string } | null {
  const m = ID_SUFFIX_IN_NAME.exec(fileName);
  return m === null ? null : { title: fileName.slice(0, m.index), idSuffix: m[1]! };
}

// ---- inputs and outputs -------------------------------------------------------------------------------------------------------------------------------------------------

export interface MirrorNotebook {
  id: string;
  name: string;
  parentId: string | null;
  /** A trashed notebook (or one under a trashed notebook) is not a folder. */
  trashed?: boolean;
}

export interface MirrorAttachmentInput {
  id: string;
  /** Lower-case hex SHA-256 of the bytes (the blob identity). */
  sha256: string;
  name: string;
}

export interface MirrorItemInput {
  id: string;
  /** An item type; the vault types are never mirrored. */
  type: string;
  title: string;
  trashed?: boolean;
  /** Every collection ID the item belongs to; the ones that are not (live) notebooks are ignored. */
  collectionIds: readonly string[];
  attachments?: readonly MirrorAttachmentInput[];
}

export type MirrorScope = { all: true } | { all?: false; notebookIds: readonly string[] };

export interface MirrorLayoutOptions {
  scope: MirrorScope;
  /** Length of the granted folder's absolute path, for the path budget (default 60). */
  rootPathLength?: number;
  maxPath?: number;
}

export interface MirrorAttachmentPlan {
  attachmentId: string;
  sha256: string;
  /** Relative to the granted folder, `/`-separated: `_attachments/<hash>-<name>`. */
  path: string;
}

export interface MirrorFilePlan {
  itemId: string;
  /** Relative to the granted folder, `/`-separated. */
  path: string;
  /** The folder part of `path` (`''` for the root). */
  directory: string;
  fileName: string;
  /** The notebook the item lives in, or null for the root. */
  notebookId: string | null;
  idSuffix: string;
  /** A canvas only (Milestone 990): the path of its JSON sidecar, beside `path` and with the same stem (`<stem>.canvas.json`). */
  sidecarPath?: string;
  /** The notebook folders were dropped because the path would not fit. */
  flattened: boolean;
  attachments: MirrorAttachmentPlan[];
}

export type MirrorExclusionReason = 'vault' | 'trashed' | 'not-mirrored-type' | 'out-of-scope';

export interface MirrorLayout {
  /** Sorted by path (folded). */
  files: MirrorFilePlan[];
  byItemId: ReadonlyMap<string, MirrorFilePlan>;
  /** Every attachment path to keep, with the blob it holds (a path is shared by identical attachments). */
  attachmentPaths: ReadonlyMap<string, { sha256: string; name: string }>;
  excluded: Array<{ itemId: string; reason: MirrorExclusionReason }>;
}

const MIRRORED_TYPES: readonly string[] = ['note', 'bookmark', 'canvas', 'file'];

// ---- notebooks ---------------------------------------------------------------------------------------------------------------------------------------------------------

interface NotebookNode { id: string; name: string; parentId: string | null }

/** The live notebooks, with a trashed notebook's subtree removed and a broken parent link (missing, cyclic or too deep) cut to the root. */
function liveNotebooks(notebooks: readonly MirrorNotebook[]): Map<string, NotebookNode> {
  const byId = new Map(notebooks.map((n) => [n.id, n] as const));
  const live = new Map<string, NotebookNode>();
  for (const nb of notebooks) {
    const chain: string[] = [];
    const seen = new Set<string>();
    let cur: MirrorNotebook | undefined = nb;
    let dead = false;
    while (cur !== undefined) {
      if (cur.trashed === true) { dead = true; break; }
      if (seen.has(cur.id)) break;
      seen.add(cur.id);
      chain.push(cur.id);
      cur = cur.parentId === null ? undefined : byId.get(cur.parentId);
      if (chain.length > COLLECTION_DEPTH_MAX) break;
    }
    if (!dead) live.set(nb.id, { id: nb.id, name: nb.name, parentId: nb.parentId });
  }
  for (const node of live.values()) if (node.parentId !== null && !live.has(node.parentId)) node.parentId = null;
  // cut cycles and over-deep chains: walk each chain and detach at the first repeat or past the depth limit
  for (const node of live.values()) {
    const seen = new Set<string>([node.id]);
    let depth = 1;
    let cur = node;
    while (cur.parentId !== null) {
      const parent = live.get(cur.parentId);
      if (parent === undefined || seen.has(parent.id) || depth >= COLLECTION_DEPTH_MAX) { cur.parentId = null; break; }
      seen.add(parent.id);
      depth++;
      cur = parent;
    }
  }
  return live;
}

/** The notebooks in `scope`: the chosen ones and their descendants (or every live notebook for `all`). */
function scopedNotebookIds(live: Map<string, NotebookNode>, scope: MirrorScope): Set<string> {
  if (scope.all === true) return new Set(live.keys());
  const chosen = new Set(scope.notebookIds.filter((id) => live.has(id)));
  const out = new Set<string>();
  for (const node of live.values()) {
    let cur: NotebookNode | undefined = node;
    for (let hops = 0; cur !== undefined && hops <= COLLECTION_DEPTH_MAX; hops++) {
      if (chosen.has(cur.id)) { out.add(node.id); break; }
      cur = cur.parentId === null ? undefined : live.get(cur.parentId);
    }
  }
  return out;
}

/** Folder segments per notebook: sanitized, deduplicated among siblings (case-insensitively) and clear of the reserved directories. */
function notebookSegments(live: Map<string, NotebookNode>, segmentMax: number): Map<string, string> {
  const segments = new Map<string, string>();
  const byParent = new Map<string | null, NotebookNode[]>();
  for (const node of live.values()) byParent.set(node.parentId, [...(byParent.get(node.parentId) ?? []), node]);
  for (const siblings of byParent.values()) {
    const taken = new Set<string>();
    for (const node of siblings.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
      let name = sanitizeSegment(node.name, segmentMax);
      if (MIRROR_RESERVED_DIRS.some((dir) => mirrorFoldKey(dir) === mirrorFoldKey(name))) name = `${name} (notebook)`;
      if (taken.has(mirrorFoldKey(name))) name = `${sanitizeSegment(node.name, Math.max(1, segmentMax - 11))} [${shortIdOf(node.id)}]`;
      taken.add(mirrorFoldKey(name));
      segments.set(node.id, name);
    }
  }
  return segments;
}

function chainOf(live: Map<string, NotebookNode>, id: string): string[] {
  const out: string[] = [];
  let cur = live.get(id);
  while (cur !== undefined && out.length < COLLECTION_DEPTH_MAX) {
    out.unshift(cur.id);
    cur = cur.parentId === null ? undefined : live.get(cur.parentId);
  }
  return out;
}

// ---- the plan -----------------------------------------------------------------------------------------------------------------------------------------------------------

function attachmentFileName(sha256: string, name: string, hashLength: number): string {
  const safe = sanitizeSegment(name, 80);
  const dot = safe.lastIndexOf('.');
  const hasExt = dot > 0 && safe.length - dot <= 16;
  const stem = hasExt ? safe.slice(0, dot) : safe;
  const ext = hasExt ? safe.slice(dot) : '';
  const room = Math.max(1, COMPONENT_MAX_BYTES - hashLength - 1 - utf8ByteLength(ext) - 2);
  return `${sha256.slice(0, hashLength)}-${sanitizeSegment(clamp(stem, 80, room), 80)}${ext}`;
}

/** The relative link from a file in `directory` to a path under the granted folder (`../_attachments/x`). Each segment is percent-encoded for a Markdown link target. */
export function relativeMirrorLink(directory: string, target: string): string {
  const depth = directory === '' ? 0 : directory.split('/').length;
  const encoded = target.split('/').map((part) => part.replace(/[\s()<>\\%#?]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)).join('/');
  return `${'../'.repeat(depth)}${encoded}`;
}

/** Builds the layout for `items`. Never throws on hostile titles or names: they are sanitized. */
export function planMirrorLayout(items: readonly MirrorItemInput[], notebooks: readonly MirrorNotebook[], options: MirrorLayoutOptions): MirrorLayout {
  const maxPath = options.maxPath ?? MIRROR_MAX_PATH;
  const rootLength = Math.max(0, options.rootPathLength ?? DEFAULT_ROOT_LENGTH);
  const budget = Math.max(24, maxPath - rootLength - 1);
  const live = liveNotebooks(notebooks);
  const inScope = scopedNotebookIds(live, options.scope);
  const excluded: MirrorLayout['excluded'] = [];

  // folder segments, shortened so a chain of the deepest notebook still leaves room for a file
  const depth = Math.max(1, ...[...live.keys()].map((id) => chainOf(live, id).length));
  const segmentMax = Math.max(MIRROR_SEGMENT_MIN_CHARS, Math.min(MIRROR_SEGMENT_MAX_CHARS, Math.floor((budget * 0.4 - depth) / depth)));
  const segments = notebookSegments(live, segmentMax);

  interface Pending { item: MirrorItemInput; notebookId: string | null; dirParts: string[]; flattened: boolean; baseTitle: string }
  const pending: Pending[] = [];
  const sorted = [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const item of sorted) {
    if (isVaultItemType(item.type)) { excluded.push({ itemId: item.id, reason: 'vault' }); continue; }
    if (!MIRRORED_TYPES.includes(item.type)) { excluded.push({ itemId: item.id, reason: 'not-mirrored-type' }); continue; }
    if (item.trashed === true) { excluded.push({ itemId: item.id, reason: 'trashed' }); continue; }
    const memberOf = item.collectionIds.filter((id) => inScope.has(id)).sort();
    const primary = memberOf[0] ?? null;
    if (primary === null && !(options.scope.all === true)) {
      // unfiled items belong to "all notebooks" only; an item in a chosen notebook's tree always has a primary
      excluded.push({ itemId: item.id, reason: 'out-of-scope' });
      continue;
    }
    pending.push({ item, notebookId: primary, dirParts: primary === null ? [] : chainOf(live, primary).map((id) => segments.get(id)!), flattened: false, baseTitle: sanitizeSegment(item.title, MIRROR_TITLE_MAX_CHARS) });
  }

  const plans = new Map<string, MirrorFilePlan>();
  const usedKeys = new Map<string, string>();
  const attachmentPaths = new Map<string, { sha256: string; name: string }>();
  const attachmentKeys = new Map<string, string>();

  const build = (entry: Pending, suffixLength: number): MirrorFilePlan => {
    const { item } = entry;
    const suffix = shortIdOf(item.id, suffixLength);
    const isCanvas = item.type === 'canvas';
    const extension = isCanvas ? MIRROR_CANVAS_SVG_EXTENSION : MIRROR_FILE_EXTENSION;
    const overhead = 1 + 1 + suffix.length + 1 + extension.length; // ' [' + id + ']' + '.md' (or '.canvas.svg')
    let dirParts = entry.dirParts;
    let flattened = false;
    const dirLength = (): number => (dirParts.length === 0 ? 0 : dirParts.reduce((n, s) => n + s.length, 0) + dirParts.length);
    let room = budget - dirLength() - overhead - MIRROR_CONFLICT_RESERVE;
    if (room < 8 && dirParts.length > 0) { dirParts = []; flattened = true; room = budget - overhead - MIRROR_CONFLICT_RESERVE; }
    const title = sanitizeSegment(entry.baseTitle, Math.max(1, Math.min(MIRROR_TITLE_MAX_CHARS, room)));
    const fileName = `${title} [${suffix}]${extension}`;
    const directory = dirParts.join('/');
    const sidecarName = `${title} [${suffix}]${MIRROR_CANVAS_JSON_EXTENSION}`;
    return {
      itemId: item.id,
      path: directory === '' ? fileName : `${directory}/${fileName}`,
      ...(isCanvas ? { sidecarPath: directory === '' ? sidecarName : `${directory}/${sidecarName}` } : {}),
      directory,
      fileName,
      notebookId: flattened ? null : entry.notebookId,
      idSuffix: suffix,
      flattened,
      attachments: [],
    };
  };

  for (const entry of pending) {
    let plan = build(entry, ID_SUFFIX_LENGTHS[0]);
    const taken = (p: MirrorFilePlan): boolean => usedKeys.has(mirrorFoldKey(p.path)) || (p.sidecarPath !== undefined && usedKeys.has(mirrorFoldKey(p.sidecarPath)));
    for (let i = 1; taken(plan) && i < ID_SUFFIX_LENGTHS.length; i++) plan = build(entry, ID_SUFFIX_LENGTHS[i]!);
    usedKeys.set(mirrorFoldKey(plan.path), entry.item.id);
    if (plan.sidecarPath !== undefined) usedKeys.set(mirrorFoldKey(plan.sidecarPath), entry.item.id);
    plans.set(entry.item.id, plan);
  }

  for (const entry of pending) {
    const plan = plans.get(entry.item.id)!;
    for (const att of entry.item.attachments ?? []) {
      if (!/^[0-9a-f]{64}$/.test(att.sha256)) continue;
      let path = '';
      for (const length of HASH_PREFIX_LENGTHS) {
        path = `${MIRROR_ATTACHMENTS_DIR}/${attachmentFileName(att.sha256, att.name, length)}`;
        const owner = attachmentKeys.get(mirrorFoldKey(path));
        // the same bytes under the same name share one file; a different blob that folds to the same name takes a longer hash prefix
        if (owner === undefined || owner === att.sha256) break;
      }
      attachmentKeys.set(mirrorFoldKey(path), att.sha256);
      if (!attachmentPaths.has(path)) attachmentPaths.set(path, { sha256: att.sha256, name: att.name });
      plan.attachments.push({ attachmentId: att.id, sha256: att.sha256, path });
    }
  }

  const files = [...plans.values()].sort((a, b) => { const x = mirrorFoldKey(a.path); const y = mirrorFoldKey(b.path); return x < y ? -1 : x > y ? 1 : 0; });
  return { files, byItemId: plans, attachmentPaths, excluded };
}

// ---- moves -----------------------------------------------------------------------------------------------------------------------------------------------------------------

export interface MirrorMove {
  itemId: string;
  from: string;
  to: string;
  /** The two paths differ only in case: on a case-insensitive file system this is one rename, not a collision. */
  caseOnly: boolean;
}

export interface MirrorMovePlan {
  moves: MirrorMove[];
  /** In the new layout and not in `previous`: to be written. */
  added: string[];
  /** In `previous` and not in the new layout (trashed, out of scope or deleted): the engine decides what happens to the file (the Recycle Bin, never a hard delete). */
  removed: Array<{ itemId: string; path: string }>;
}

/** What has to move so the folder matches `next`, given the path each item had (`previous`: item ID to relative path). Sorted by item ID. */
export function planMirrorMoves(previous: ReadonlyMap<string, string>, next: MirrorLayout): MirrorMovePlan {
  const moves: MirrorMove[] = [];
  const added: string[] = [];
  const removed: Array<{ itemId: string; path: string }> = [];
  for (const [itemId, plan] of [...next.byItemId.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const from = previous.get(itemId);
    if (from === undefined) added.push(itemId);
    else if (from !== plan.path) moves.push({ itemId, from, to: plan.path, caseOnly: mirrorFoldKey(from) === mirrorFoldKey(plan.path) });
  }
  for (const [itemId, path] of [...previous.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) if (!next.byItemId.has(itemId)) removed.push({ itemId, path });
  return { moves, added, removed };
}

// ---- attachment links ------------------------------------------------------------------------------------------------------------------------------------------------

const BLOB_HREF = /\]\(\/api\/v1\/savesphere\/blobs\/([0-9a-f]{64})\)/g;

/** Applies `edit` to the parts of a Markdown text that are not fenced code, math blocks or inline code spans. */
function mapOutsideCode(markdown: string, edit: (segment: string) => string): string {
  const lines = markdown.split('\n');
  let fence: { char: string; length: number } | null = null;
  let math = false;
  const out: string[] = [];
  for (const line of lines) {
    if (fence !== null) {
      const close = new RegExp(`^ {0,3}${fence.char === '`' ? '`' : '~'}{${fence.length},}[ \\t]*$`).test(line);
      if (close) fence = null;
      out.push(line);
      continue;
    }
    if (math) { if (/^ *\$\$ *$/.test(line)) math = false; out.push(line); continue; }
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (open !== null) { fence = { char: open[1]![0]!, length: open[1]!.length }; out.push(line); continue; }
    if (/^ *\$\$ *$/.test(line)) { math = true; out.push(line); continue; }
    // split around inline code spans (a run of backticks closes with a run of the same length on the same line)
    let result = '';
    let rest = line;
    for (;;) {
      const start = /`+/.exec(rest);
      if (start === null) { result += edit(rest); break; }
      const run = start[0];
      const closeAt = rest.indexOf(run, start.index + run.length);
      if (closeAt < 0) { result += edit(rest); break; }
      result += edit(rest.slice(0, start.index)) + rest.slice(start.index, closeAt + run.length);
      rest = rest.slice(closeAt + run.length);
    }
    out.push(result);
  }
  return out.join('\n');
}

/** Every path an attachment can have under `_attachments/` (the layout takes a longer hash prefix when two different blobs fold to one name): the incoming side tries each. */
export function mirrorAttachmentCandidatePaths(sha256: string, name: string): string[] {
  return HASH_PREFIX_LENGTHS.map((length) => `${MIRROR_ATTACHMENTS_DIR}/${attachmentFileName(sha256, name, length)}`);
}

/**
 * Outgoing: rewrites the blob links of a note (`](/api/v1/savesphere/blobs/<sha256>)`, how imports and captures write an attachment, PD-182) into relative links to the attachment files
 * (`](../_attachments/<hash>-<name>)`). A blob that is not one of the item's attachments is left as written. Code blocks and code spans are never touched.
 */
export function blobLinksToMirrorPaths(markdown: string, directory: string, attachments: ReadonlyArray<{ sha256: string; path: string }>): string {
  if (attachments.length === 0) return markdown;
  const bySha = new Map(attachments.map((a) => [a.sha256, a.path] as const));
  return mapOutsideCode(markdown, (segment) => segment.replace(BLOB_HREF, (whole, sha: string) => {
    const path = bySha.get(sha);
    return path === undefined ? whole : `](${relativeMirrorLink(directory, path)})`;
  }));
}

/**
 * Incoming: the inverse. A relative link into `_attachments/<hash>-<name>` becomes the blob link again, resolved by the item's attachment table (`path` as `planMirrorLayout` gave it).
 * A link to a file the item does not have (a new image dropped into the folder) is left alone for the importer of Milestone 920 to decide.
 */
export function mirrorPathsToBlobLinks(markdown: string, attachments: ReadonlyArray<{ sha256: string; path: string }>): string {
  if (attachments.length === 0) return markdown;
  const byPath = new Map(attachments.map((a) => [mirrorFoldKey(a.path), a.sha256] as const));
  return mapOutsideCode(markdown, (segment) => segment.replace(/\]\(((?:\.\.?\/){0,32})(_attachments\/[^)\s]{1,1024})\)/g, (whole, _up: string, rel: string) => {
    let decoded: string;
    try { decoded = decodeURIComponent(rel); } catch { return whole; }
    const sha = byPath.get(mirrorFoldKey(decoded));
    return sha === undefined ? whole : `](/api/v1/savesphere/blobs/${sha})`;
  }));
}

// ---- ink and image sidecars (32-SS4, Milestone 969, PD-223) -----------------------------------------------------------------------------------------------------

/** The suffix of the directory beside a mirror file that holds its SVG sidecars: `<file stem>.ink/<blockId>.svg`. */
export const MIRROR_INK_DIR_SUFFIX = '.ink';
/** The directory name the document form of a note's Markdown uses for its ink links (`noteToMarkdown`'s default); the mirror rewrites it to the file's own `<stem>.ink` and back. */
export const MIRROR_INK_DOC_DIR = `item${MIRROR_INK_DIR_SUFFIX}`;
const INK_SIDECAR_FILE = /^[A-Za-z0-9_-]{1,64}\.svg$/;

/** The sidecar directory name of a mirror file name: `Title [a1b2c3d4].md` gives `Title [a1b2c3d4].ink`. */
export function mirrorInkDirName(fileName: string): string {
  return `${fileName.replace(/\.md$/i, '')}${MIRROR_INK_DIR_SUFFIX}`;
}

/** The relative path of one sidecar of a mirror file (`directory` and `fileName` as `MirrorFilePlan` gives them); null for a block ID that is not a safe file name. */
export function mirrorInkSidecarPath(directory: string, fileName: string, blockId: string): string | null {
  const file = `${blockId}.svg`;
  if (!INK_SIDECAR_FILE.test(file)) return null;
  const dir = mirrorInkDirName(fileName);
  return directory === '' ? `${dir}/${file}` : `${directory}/${dir}/${file}`;
}

/**
 * Whether a relative path is an ink or image-overlay SVG the mirror wrote (`<name>.ink/<blockId>.svg`). These files are READ-ONLY toward the document: an edit to one is ignored (and counted by the
 * engine), never applied, and the next push puts the document's version back.
 */
export function isMirrorSidecarPath(path: string): boolean {
  const parts = path.split('/');
  const file = parts[parts.length - 1] ?? '';
  const dir = parts[parts.length - 2] ?? '';
  if (isMirrorCanvasPath(path)) return true;
  return parts.length >= 2 && dir.length > MIRROR_INK_DIR_SUFFIX.length && dir.toLowerCase().endsWith(MIRROR_INK_DIR_SUFFIX) && INK_SIDECAR_FILE.test(file);
}

const CANVAS_FILE = /\s\[[0-9a-f]{8,32}\]\.canvas\.(?:svg|json)$/;
/**
 * Whether a relative path is one of a canvas's two read-only files the mirror wrote (`<title> [<id>].canvas.svg` or `.canvas.json`, Milestone 990). An edit to one is ignored, never read as a note, and the next
 * push puts the canvas's version back; the incoming side never treats a missing one as the owner deleting the canvas.
 */
export const isMirrorCanvasPath = (path: string): boolean => CANVAS_FILE.test(path.split('/').pop() ?? '') && !path.split('/').some((part) => part.startsWith('.'));

// The link target is bounded (no real path is this long): an unbounded `[^)\s]*?` rescans to the end of the text from every `](`, which is quadratic on a hostile document.
const INK_LINK = /\]\(([^)\s]{0,1024}?\.ink)\/([A-Za-z0-9_-]{1,64}\.svg)\)/g;
const encodeInkDir = (dir: string): string => dir.replace(/[\s()<>\\%#?]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);

/** Outgoing: the document form's `](item.ink/<id>.svg)` links become `](<file stem>.ink/<id>.svg)` for the file named `fileName`. Code blocks and spans are never touched. */
export function inkLinksToMirrorPaths(markdown: string, fileName: string): string {
  if (!markdown.includes(`](${MIRROR_INK_DOC_DIR}/`)) return markdown;
  const dir = encodeInkDir(mirrorInkDirName(fileName));
  return mapOutsideCode(markdown, (segment) => segment.replace(INK_LINK, (whole, from: string, file: string) => (from === MIRROR_INK_DOC_DIR ? `](${dir}/${file})` : whole)));
}

/** Incoming: the inverse. A link into the file's own `<stem>.ink` directory becomes the document form again, so the merge base and the file compare equal; any other path is left as written. */
export function mirrorPathsToInkLinks(markdown: string, fileName: string): string {
  if (!markdown.includes('.ink/')) return markdown;
  const own = mirrorInkDirName(fileName);
  return mapOutsideCode(markdown, (segment) => segment.replace(INK_LINK, (whole, from: string, file: string) => {
    let decoded: string;
    try { decoded = decodeURIComponent(from); } catch { return whole; }
    return mirrorFoldKey(decoded) === mirrorFoldKey(own) ? `](${MIRROR_INK_DOC_DIR}/${file})` : whole;
  }));
}

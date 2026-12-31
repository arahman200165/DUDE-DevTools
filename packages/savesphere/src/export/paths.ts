import { EXPORT_ANNOTATIONS_DIR, EXPORT_INK_DIR_SUFFIX, EXPORT_ITEMS_DIR, EXPORT_MANIFEST_PATH, EXPORT_NAME_MAX_BYTES, EXPORT_ORIGINALS_DIR, EXPORT_STATES_DIR, EXPORT_STRUCTURE_PATH, EXPORT_VAULT_PATH } from './format.js';
import type { ExportPartKind } from './format.js';
import { collapseRuns, trimEndChars, trimStartChars } from '../string-trim.js';

/**
 * Export path safety (Milestone 885). A package path is `<dir>/<name>` or one of three fixed top-level names, and every `<name>` comes from a CLOSED
 * charset: Unicode letters, digits and marks plus `. _ - ( )` and space, NFC-normalised, never starting with a dot, space or hyphen, never ending with a dot or
 * space, at most 96 UTF-8 bytes, never a reserved Windows device name (`CON`, `NUL`, `COM1`... with or without an extension). Anything else (`..`, a
 * leading `/`, a backslash, a drive colon, NUL or any control or bidirectional character, a deeper directory) is refused by `isSafeExportPath`, so an
 * import can reject a hostile or hand-edited package before it touches the disk. Pure and host-free.
 */
const encoder = new TextEncoder();
const NAME_START = /^[\p{L}\p{N}_]/u;
const NAME_BODY = /^[\p{L}\p{N}\p{M}._ ()-]+$/u;
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i;
const STATE_NAME = /^[A-Za-z0-9_-]{1,64}\.json$/;
const ANNOTATION_NAME = /^(0|[1-9][0-9]{0,6})\.json$/;
const INK_SIDECAR_NAME = /^[A-Za-z0-9_-]{1,64}\.svg$/;
const SHARED_DIRS: readonly string[] = [EXPORT_ITEMS_DIR, EXPORT_STATES_DIR, EXPORT_ANNOTATIONS_DIR, EXPORT_ORIGINALS_DIR];
const FIXED: readonly string[] = [EXPORT_MANIFEST_PATH, EXPORT_STRUCTURE_PATH, EXPORT_VAULT_PATH];

const utf8Length = (text: string): number => encoder.encode(text).length;

/** True when `name` is a single acceptable file name (the rules above). */
export function isSafeExportName(name: string): boolean {
  if (typeof name !== 'string' || name.length === 0 || name !== name.normalize('NFC')) return false;
  if (utf8Length(name) > EXPORT_NAME_MAX_BYTES) return false;
  if (!NAME_START.test(name) || !NAME_BODY.test(name)) return false;
  if (/[. ]$/.test(name) || name.includes('..')) return false;
  const stem = name.split('.')[0]!.trimEnd();
  return !RESERVED.test(stem);
}

/** True when `path` is a path an export may contain: a fixed top-level name, `items/<name>.md`, `items/<name>.ink/<blockId>.svg`, `states/<id>.json` or `originals/<name>`. */
export function isSafeExportPath(path: string): boolean {
  if (typeof path !== 'string' || path.length === 0 || path.length > 200) return false;
  if (FIXED.includes(path)) return true;
  const parts = path.split('/');
  if (parts.length === 3) return parts[0] === EXPORT_ITEMS_DIR && parts[1]!.endsWith(EXPORT_INK_DIR_SUFFIX) && isSafeExportName(parts[1]!) && INK_SIDECAR_NAME.test(parts[2]!);
  if (parts.length !== 2) return false;
  const [dir, name] = parts as [string, string];
  if (!SHARED_DIRS.includes(dir)) return false;
  if (dir === EXPORT_STATES_DIR) return STATE_NAME.test(name);
  if (dir === EXPORT_ANNOTATIONS_DIR) return ANNOTATION_NAME.test(name);
  if (!isSafeExportName(name)) return false;
  return dir !== EXPORT_ITEMS_DIR || name.endsWith('.md');
}

/** The part kind a safe path implies (`structure` for `structure.json` and every state file), or null for `manifest.json` and an unsafe path. */
export function exportKindOfPath(path: string): ExportPartKind | null {
  if (!isSafeExportPath(path) || path === EXPORT_MANIFEST_PATH) return null;
  if (path === EXPORT_STRUCTURE_PATH || path.startsWith(`${EXPORT_STATES_DIR}/`) || path.startsWith(`${EXPORT_ANNOTATIONS_DIR}/`)) return 'structure';
  if (path === EXPORT_VAULT_PATH) return 'vault';
  if (path.split('/').length === 3) return 'item-ink';
  return path.startsWith(`${EXPORT_ITEMS_DIR}/`) ? 'item-markdown' : 'original';
}

/** Cuts `text` to at most `maxBytes` UTF-8 bytes on a code point boundary. */
function cutBytes(text: string, maxBytes: number): string {
  let out = '';
  let bytes = 0;
  for (const ch of text) {
    const size = utf8Length(ch);
    if (bytes + size > maxBytes) break;
    out += ch;
    bytes += size;
  }
  return out;
}

/**
 * A file stem from display text: NFC, characters outside the closed set become `_`, runs of `_` and spaces collapse, a leading or trailing dot, space or
 * hyphen is dropped, the result is cut to `maxBytes` bytes. Returns `fallback` when nothing is left. Does not add an extension.
 */
export function sanitizeExportStem(text: string, fallback: string, maxBytes: number = EXPORT_NAME_MAX_BYTES - 8): string {
  let out = String(text).normalize('NFC').replace(/[^\p{L}\p{N}\p{M}._ ()-]/gu, '_');
  out = collapseRuns(collapseRuns(collapseRuns(out, '.'), ' '), '_');
  out = trimEndChars(trimStartChars(out, '-._ '), '-. ');
  out = trimEndChars(cutBytes(out, maxBytes), '-. ');
  if (out.length === 0 || !NAME_START.test(out)) out = out.length === 0 ? fallback : `_${out}`;
  if (RESERVED.test(out.split('.')[0]!.trimEnd())) out = `_${out}`;
  return out;
}

/** A trailing extension (`.pdf`) of a display name: 1 to 16 ASCII letters and digits, lower-cased; otherwise an empty string. */
export function exportExtensionOf(name: string): string {
  const match = /\.([A-Za-z0-9]{1,16})$/.exec(String(name).normalize('NFC'));
  return match === null ? '' : `.${match[1]!.toLowerCase()}`;
}

/** The case- and normalisation-insensitive identity two names collide on (a Windows or macOS extraction would merge them). */
export const exportCollisionKey = (path: string): string => path.normalize('NFKC').toLowerCase();

/**
 * Allocates package paths with no collisions. `claim` returns `<dir>/<stem><ext>`; if that path (compared by `exportCollisionKey`) is taken the stem gets
 * ` (2)`, ` (3)`... before the extension, and the stem is shortened first when the suffix would push the name past the byte limit.
 */
export function createExportPathAllocator(): { claim(dir: string, stem: string, ext: string): string } {
  const used = new Set<string>();
  return {
    claim(dir, stem, ext) {
      for (let n = 1; ; n++) {
        const suffix = n === 1 ? '' : ` (${n})`;
        const room = EXPORT_NAME_MAX_BYTES - utf8Length(ext) - utf8Length(suffix);
        const base = trimEndChars(cutBytes(stem, Math.max(1, room)), '-. ') || '_';
        const path = `${dir}/${base}${suffix}${ext}`;
        const key = exportCollisionKey(path);
        if (!used.has(key)) {
          used.add(key);
          return path;
        }
      }
    },
  };
}

/** `items/<title>.md` allocation: the display title becomes the stem (`untitled` when empty). */
export const markdownStemOf = (title: string): string => sanitizeExportStem(title, 'untitled', EXPORT_NAME_MAX_BYTES - 8);

/** The stem and extension of an original from its display name (`file` when empty). */
export function originalNameParts(name: string): { stem: string; ext: string } {
  const ext = exportExtensionOf(name);
  const withoutExt = ext === '' ? name : name.slice(0, name.length - ext.length);
  return { stem: sanitizeExportStem(withoutExt, 'file', EXPORT_NAME_MAX_BYTES - 8 - utf8Length(ext)), ext };
}

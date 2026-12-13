/**
 * Canvas-keyed ink recognition records (32-SS4, Milestone 992; PD-224, PD-233). The note mechanism (`savesphere-doc`'s `inktext:<blockId>` maps, keyed by an ink block or atom) does not generalise to a canvas:
 * a canvas has no block or atom to key a record by, and its ink is many independent elements that the user selects ad hoc. So a canvas keeps a minimal variant of its own: ONE root map, `inktext:canvas`,
 * whose entries are plain records keyed by a content hash of the ink they were read from (the element IDs, their stroke bytes and their transforms, in drawing order). A record is a cache of what an engine read:
 *
 *  - the same selection of unchanged ink finds its record and converts without asking the engine again (on any device that has the document);
 *  - changing a stroke (or moving it: the transform is part of the key) changes the key, so a stale record is never applied to different ink;
 *  - a record names the engine, its version and language, and is only used for a recogniser of the same id and version;
 *  - the map is bounded: at most `CANVAS_RECOGNITION_LIMITS.maxRecords` records (the oldest are dropped on write), each at most `maxLines` lines of `maxLineChars` characters, so a hostile or damaged
 *    record cannot grow the document; a malformed record reads as absent.
 *
 * Records are written OUTSIDE the undo history (a plain transaction with its own origin): converting is one undo step, recognising is not an edit. Searching canvas ink with these records (passages in the
 * library search) is `canvas-passages.ts` (Milestone 994).
 */
import * as Y from 'yjs';
import type { CanvasElement } from './types.js';

/** The root map of a canvas document that holds the records. */
export const CANVAS_RECOGNITION_MAP = 'inktext:canvas';

export const CANVAS_RECOGNITION_LIMITS = { maxRecords: 64, maxLines: 200, maxLineChars: 1000, maxTotalChars: 16000, maxStrokeIds: 1000, maxStrokeIdChars: 64, maxEngineChars: 64 } as const;

/** The origin of the writes of this module, so a history manager (which tracks its own origin) never records them. */
export const CANVAS_RECOGNITION_ORIGIN = 'canvas-ink-recognition';

export interface CanvasRecognitionLine {
  text: string;
  strokeIds: string[];
}

export interface CanvasRecognitionRecord {
  engine: string;
  version: string;
  language: string;
  /** Where the engine ran: this device, or the Hub (Milestone 994). */
  source: 'device' | 'hub';
  lines: CanvasRecognitionLine[];
  /** Milliseconds since the epoch when it was read; only used to drop the oldest. */
  at: number;
}

// two interleaved 32-bit FNV-1a hashes: 64 bits, written as 16 hex digits. Not a security hash: a cache key over the user's own ink.
function fnv(seed: number, parts: readonly (string | Uint8Array | number)[]): number {
  let h = seed >>> 0;
  const byte = (b: number): void => {
    h ^= b & 0xff;
    h = Math.imul(h, 0x01000193) >>> 0;
  };
  for (const part of parts) {
    if (typeof part === 'string') for (let i = 0; i < part.length; i++) { const c = part.charCodeAt(i); byte(c); byte(c >> 8); }
    else if (typeof part === 'number') {
      const buf = new DataView(new ArrayBuffer(8));
      buf.setFloat64(0, part);
      for (let i = 0; i < 8; i++) byte(buf.getUint8(i));
    } else for (let i = 0; i < part.length; i++) byte(part[i]!);
    byte(0xff); // a separator, so ("ab","c") and ("a","bc") differ
  }
  return h >>> 0;
}

/**
 * The record key of a selection of ink elements: a hash of, for each element in the given order, its ID, its stroke bytes, its colour-independent geometry (the blob) and its transform. The order is the
 * caller's (drawing order), so the same set in the same order is the same key.
 */
export function recognitionKeyOf(elements: readonly Pick<CanvasElement, 'id' | 'data' | 'transform'>[]): string {
  const parts: (string | Uint8Array | number)[] = [];
  for (const el of elements) {
    parts.push(el.id);
    if (el.data instanceof Uint8Array) parts.push(el.data);
    if (el.transform) parts.push(...el.transform);
  }
  const a = fnv(0x811c9dc5, parts);
  const b = fnv(0x9e3779b1, [a, ...parts]);
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

const isRecord = (v: unknown): v is CanvasRecognitionRecord => {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  if (typeof r.engine !== 'string' || typeof r.version !== 'string' || typeof r.language !== 'string' || typeof r.at !== 'number' || !Number.isFinite(r.at)) return false;
  if (r.source !== 'device' && r.source !== 'hub') return false;
  if (r.engine.length > CANVAS_RECOGNITION_LIMITS.maxEngineChars || r.version.length > CANVAS_RECOGNITION_LIMITS.maxEngineChars) return false;
  if (!Array.isArray(r.lines) || r.lines.length > CANVAS_RECOGNITION_LIMITS.maxLines) return false;
  let total = 0;
  for (const l of r.lines as unknown[]) {
    if (typeof l !== 'object' || l === null) return false;
    const line = l as Record<string, unknown>;
    if (typeof line.text !== 'string' || line.text.length === 0 || line.text.length > CANVAS_RECOGNITION_LIMITS.maxLineChars) return false;
    if (!Array.isArray(line.strokeIds) || line.strokeIds.length > CANVAS_RECOGNITION_LIMITS.maxStrokeIds || !line.strokeIds.every((id) => typeof id === 'string' && id.length <= CANVAS_RECOGNITION_LIMITS.maxStrokeIdChars)) return false;
    total += line.text.length;
  }
  return total <= CANVAS_RECOGNITION_LIMITS.maxTotalChars;
};

const cleanText = (value: string): string => value.normalize('NFC').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();

/** An engine's lines as record lines: cleaned, bounded, stroke IDs kept only when they name a stroke of the input. */
export function boundRecognitionLines(lines: readonly { text: string; strokeIds?: readonly string[] }[], knownStrokeIds: ReadonlySet<string>): CanvasRecognitionLine[] {
  const out: CanvasRecognitionLine[] = [];
  let total = 0;
  for (const raw of lines) {
    if (out.length >= CANVAS_RECOGNITION_LIMITS.maxLines) break;
    let text = typeof raw.text === 'string' ? cleanText(raw.text) : '';
    if (text.length === 0) continue;
    if (text.length > CANVAS_RECOGNITION_LIMITS.maxLineChars) text = text.slice(0, CANVAS_RECOGNITION_LIMITS.maxLineChars).trimEnd();
    const room = CANVAS_RECOGNITION_LIMITS.maxTotalChars - total;
    if (room <= 0) break;
    if (text.length > room) text = text.slice(0, room).trimEnd();
    if (text.length === 0) break;
    total += text.length;
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const id of raw.strokeIds ?? []) {
      if (ids.length >= CANVAS_RECOGNITION_LIMITS.maxStrokeIds) break;
      if (typeof id !== 'string' || id.length === 0 || id.length > CANVAS_RECOGNITION_LIMITS.maxStrokeIdChars || seen.has(id) || !knownStrokeIds.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
    out.push({ text, strokeIds: ids });
  }
  return out;
}

/** The record under a key, or `undefined` when there is none or it is damaged (a damaged record is as good as absent). */
export function readRecognition(doc: Y.Doc, key: string): CanvasRecognitionRecord | undefined {
  const v = doc.getMap<unknown>(CANVAS_RECOGNITION_MAP).get(key);
  return isRecord(v) ? v : undefined;
}

/** Every well-formed record of the document (damaged ones are skipped), in map order. Used to index handwriting for search (Milestone 994). */
export function readRecognitionRecords(doc: Y.Doc): CanvasRecognitionRecord[] {
  const out: CanvasRecognitionRecord[] = [];
  doc.getMap<unknown>(CANVAS_RECOGNITION_MAP).forEach((v) => {
    if (isRecord(v)) out.push(v);
  });
  return out;
}

/** Store a record (replacing the one under the key), dropping the oldest records past the bound, in one transaction outside the undo history. */
export function writeRecognition(doc: Y.Doc, key: string, record: CanvasRecognitionRecord): void {
  const map = doc.getMap<unknown>(CANVAS_RECOGNITION_MAP);
  doc.transact(() => {
    map.set(key, record);
    if (map.size <= CANVAS_RECOGNITION_LIMITS.maxRecords) return;
    const aged = [...map.entries()].map(([k, v]) => ({ k, at: isRecord(v) ? v.at : -Infinity })).sort((a, b) => a.at - b.at);
    for (const old of aged.slice(0, map.size - CANVAS_RECOGNITION_LIMITS.maxRecords)) if (old.k !== key) map.delete(old.k);
  }, CANVAS_RECOGNITION_ORIGIN);
}

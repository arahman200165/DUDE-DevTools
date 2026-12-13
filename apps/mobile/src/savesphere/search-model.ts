import { SEARCH_DEFAULT_LIMIT, SEARCH_MAX_OFFSET, SEARCH_QUERY_MAX } from './query';
import { itemTitle, itemFlags, TYPE_LABELS } from './item-model';
import type { SearchHit, SearchOptions, SearchPage } from './types';
import { passageWhereLabel } from '@dude-devtools/savesphere/derived-passages';

/**
 * The Android search box (32-SS2, Milestone 880): input to a replica query, hits to rows with structured highlights. FTS5 runs on this device (`MobileReplica.search`), so
 * it works offline; ranges are UTF-16 offsets (`parseHighlighted`), and a screen renders `segments` as plain `Text`, never markup built from the user's text.
 */

export const SEARCH_DEBOUNCE_MS = 250;
/** A query under two characters is not sent (the prefix index starts at two). */
export const SEARCH_MIN_CHARS = 2;
export const SEARCH_PAGE_SIZE = SEARCH_DEFAULT_LIMIT;

/** The text to search for, or null when there is nothing to send yet (blank or too short). Over-long input is cut at the replica's cap. */
export function normalizeQuery(text: string): string | null {
  const trimmed = text.trim();
  if ([...trimmed].length < SEARCH_MIN_CHARS) return null;
  return trimmed.length > SEARCH_QUERY_MAX ? trimmed.slice(0, SEARCH_QUERY_MAX) : trimmed;
}

export const searchOptionsFor = (offset: number, limit: number = SEARCH_PAGE_SIZE): SearchOptions => ({ limit, offset });

export interface TextSegment { readonly text: string; readonly match: boolean }

/** Splits text into plain and matched runs. Ranges that are out of order, overlapping or outside the text are repaired or dropped rather than trusted. */
export function segments(text: string, ranges: readonly { start: number; end: number }[]): readonly TextSegment[] {
  const clean = ranges
    .filter((r) => Number.isInteger(r.start) && Number.isInteger(r.end) && r.end > r.start && r.start >= 0 && r.start < text.length)
    .map((r) => ({ start: r.start, end: Math.min(r.end, text.length) }))
    .sort((a, b) => a.start - b.start);
  const out: TextSegment[] = [];
  let at = 0;
  for (const range of clean) {
    const start = Math.max(range.start, at);
    if (range.end <= start) continue;
    if (start > at) out.push({ text: text.slice(at, start), match: false });
    out.push({ text: text.slice(start, range.end), match: true });
    at = range.end;
  }
  if (at < text.length) out.push({ text: text.slice(at), match: false });
  return out.length === 0 ? [{ text, match: false }] : out;
}

export interface SearchRowModel {
  readonly id: string;
  /** The item type: a canvas hit opens the canvas at the element the passage is in (`item-route.ts`). */
  readonly type: SearchHit['item']['type'];
  /** The title with its matches marked; the plain title when only the body matched. */
  readonly title: readonly TextSegment[];
  readonly typeLabel: string;
  readonly flags: readonly string[];
  /** Where the words matched in the body, with the matches marked; null for a title-only hit. */
  readonly snippet: readonly TextSegment[] | null;
  /** Where the passage was found when it is not note text (`in handwriting`, `in a scan`, `in an annotation`), else null. */
  readonly where: string | null;
  /** The block the passage is in, which the note opens at (null for a title-only hit). */
  readonly blockId: string | null;
  readonly accessibilityLabel: string;
}

/** The passage kinds that say where a hit is (PD-232); text kinds (paragraph, heading, ...) need no label. Closed: any other kind is not shown. */
const WHERE_LABELS: ReadonlyMap<string, string> = new Map([['ink', 'in handwriting'], ['ocr', 'in a scan'], ['annotation', 'in an annotation']]);

/** `in a scan, page 4` / `in an annotation, page 2` for a derived passage whose block ID names a page (the portable `passageWhereLabel`, Milestone 988); the plain labels otherwise. */
export function whereLabel(kind: string, blockId?: string): string | null {
  const plain = WHERE_LABELS.get(kind) ?? null;
  if (plain === null || blockId === undefined || (kind !== 'ocr' && kind !== 'annotation')) return plain;
  return `in ${passageWhereLabel(kind, blockId)}`;
}

export function toSearchRow(hit: SearchHit): SearchRowModel {
  const plainTitle = itemTitle(hit.item);
  // An empty title shows "Untitled" (no ranges apply to it).
  const title = hit.item.title.trim() === '' ? [{ text: plainTitle, match: false }] : segments(hit.item.title, hit.titleRanges);
  const snippet = hit.snippet === null ? null : segments(hit.snippet.text, hit.snippet.ranges);
  const flags = itemFlags(hit.item);
  const where = hit.snippet === null ? null : whereLabel(hit.snippet.kind, hit.snippet.blockId);
  const spoken = [plainTitle, TYPE_LABELS[hit.item.type], ...flags, ...(hit.snippet === null ? [] : [`match${where === null ? '' : ' ' + where}: ${hit.snippet.text}`])];
  return { id: hit.item.id, type: hit.item.type, title, typeLabel: TYPE_LABELS[hit.item.type], flags, snippet, where, blockId: hit.snippet?.blockId ?? null, accessibilityLabel: spoken.join(', ') };
}

export interface SearchState {
  readonly rows: readonly SearchRowModel[];
  readonly nextOffset: number | null;
}
export const EMPTY_SEARCH: SearchState = { rows: [], nextOffset: null };

/** Appends a result page without repeating an item (a re-rank between pages can show one twice). */
export function appendSearch(state: SearchState, page: SearchPage): SearchState {
  const seen = new Set(state.rows.map((row) => row.id));
  return { rows: [...state.rows, ...page.results.map(toSearchRow).filter((row) => !seen.has(row.id))], nextOffset: page.nextOffset !== null && page.nextOffset <= SEARCH_MAX_OFFSET ? page.nextOffset : null };
}

export function searchStatus(query: string | null, state: SearchState): string {
  if (query === null) return `Type at least ${SEARCH_MIN_CHARS} characters to search titles and text on this device.`;
  if (state.rows.length === 0) return 'No matches on this device.';
  return `${state.rows.length} ${state.rows.length === 1 ? 'match' : 'matches'}${state.nextOffset === null ? '' : ', more available'}. Search works offline.`;
}

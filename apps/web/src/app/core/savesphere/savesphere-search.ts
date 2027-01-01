import type { SaveSphereHighlightRange, SaveSphereSearchHeader, SaveSphereSearchHit, SaveSphereSearchOptions } from '@dude-devtools/contracts/hub';
import { passageJump, passageWhereLabel, transcriptMoment } from '@dude-devtools/savesphere';
import { canvasJumpQuery, canvasRoute } from './canvas/canvas-jump';
import { pdfJumpQuery, pdfViewerRoute } from './pdf/savesphere-pdf-open';
import type { SaveSphereFilters } from './savesphere-filters';
import { formatTimestamp, seekQueryParams } from './savesphere-transcript';
import { UNTITLED, toItemRow, type ItemRowModel } from './savesphere-view-model';

/**
 * The pure half of the SaveSphere search screen (Milestone 872, chunk B; PD-168): turning what the owner typed and chose into the Hub's query, and a hit into
 * something a template can draw without ever building markup from text. Highlights are STRUCTURED (`[start, end)` UTF-16 ranges into plain text), so a
 * matched run is a `{ text, mark }` segment the template renders as a text node inside or outside a `<mark>`; user text is never an `innerHTML`.
 */

/** Mirrors `SAVESPHERE_SEARCH_QUERY_MAX`, `SAVESPHERE_SEARCH_DEFAULT_LIMIT` and `SAVESPHERE_SEARCH_MAX_OFFSET` (the spec compares them with the contract). */
export const SEARCH_QUERY_MAX = 256;
export const SEARCH_PAGE_SIZE = 20;
export const SEARCH_MAX_OFFSET = 500;
/** Idle time after the last keystroke before the Hub is asked. */
export const SEARCH_DEBOUNCE_MS = 250;

const isHigh = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

/** The text the Hub is asked about: trimmed, at most 256 UTF-16 units (never cut inside a surrogate pair), or null when there is nothing to search for. */
export function normalizeSearchQuery(raw: string): string | null {
  let text = raw.trim();
  if (text === '') return null;
  if (text.length > SEARCH_QUERY_MAX) {
    text = text.slice(0, SEARCH_QUERY_MAX);
    if (isHigh(text.charCodeAt(text.length - 1))) text = text.slice(0, -1);
    text = text.trimEnd();
  }
  return text === '' ? null : text;
}

/** One run of a text: `mark` is true for a matched run. Adjacent runs always differ in `mark`. */
export interface TextSegment {
  readonly text: string;
  readonly mark: boolean;
}

/**
 * Splits `text` into plain and marked runs for the `[start, end)` UTF-16 `ranges` the Hub sent. Defensive about every way a range can be wrong: negative,
 * past the end, empty, inverted, unsorted, overlapping or touching (those merge), non-integers, and a boundary that falls inside a surrogate pair (the run
 * grows to take the whole character, so no lone surrogate is ever rendered). With no usable range the whole text is one plain run; an empty text has none.
 */
export function textSegments(text: string, ranges: readonly SaveSphereHighlightRange[]): readonly TextSegment[] {
  if (text === '') return [];
  const usable: { start: number; end: number }[] = [];
  for (const range of ranges) {
    if (!Number.isFinite(range.start) || !Number.isFinite(range.end)) continue;
    let start = Math.max(0, Math.floor(range.start));
    let end = Math.min(text.length, Math.floor(range.end));
    if (end <= start) continue;
    if (start > 0 && isLow(text.charCodeAt(start)) && isHigh(text.charCodeAt(start - 1))) start -= 1;
    if (end < text.length && isLow(text.charCodeAt(end)) && isHigh(text.charCodeAt(end - 1))) end += 1;
    usable.push({ start, end });
  }
  if (usable.length === 0) return [{ text, mark: false }];
  usable.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: { start: number; end: number }[] = [];
  for (const range of usable) {
    const last = merged[merged.length - 1];
    if (last !== undefined && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  const out: TextSegment[] = [];
  let at = 0;
  for (const range of merged) {
    if (range.start > at) out.push({ text: text.slice(at, range.start), mark: false });
    out.push({ text: text.slice(range.start, range.end), mark: true });
    at = range.end;
  }
  if (at < text.length) out.push({ text: text.slice(at), mark: false });
  return out;
}

export type MatchKind = 'title' | 'body' | 'both' | 'meaning';

export const MATCH_LABELS: Readonly<Record<MatchKind, string>> = { title: 'Title match', body: 'Body match', both: 'Title and body match', meaning: 'Similar meaning' };

export interface SearchSnippetModel {
  readonly segments: readonly TextSegment[];
  /** The block that holds the passage; it travels as the link fragment, and the editor scrolls to it and marks it when the note opens (`blockIdFromUrl`). */
  readonly blockId: string;
  /** Where the passage is (`heading`, `code`, ...; `handwriting`; `a scan, page 4`; `an annotation, page 2`), or null for plain paragraphs. The template shows it as "in <label>". */
  readonly kindLabel: string | null;
  /** For a transcript passage (Milestone 1030): where it lies in the recording, `mm:ss`, shown as a chip; null for every other passage. */
  readonly momentLabel: string | null;
}

/** Where a result link goes: the item (at a block, as before) or, for a scan or annotation hit with a known PDF, the viewer at the page (Milestone 988, PD-232). */
export interface SearchHitLink {
  readonly commands: readonly string[];
  readonly queryParams: Readonly<Record<string, string>> | null;
  readonly fragment: string | null;
  /** True when the link opens the PDF viewer at a page. */
  readonly opensPdf: boolean;
}

export interface SearchHitRowModel {
  readonly item: ItemRowModel;
  readonly titleSegments: readonly TextSegment[];
  readonly match: MatchKind;
  readonly matchLabel: string;
  readonly snippet: SearchSnippetModel | null;
  /** The block anchor of a passage hit, or null for a title hit. */
  readonly fragment: string | null;
  readonly link: SearchHitLink;
}

/** Closed passage kinds that read better than their identifier (the label is shown as "in <label>"): handwriting, and the derived-text kinds PD-232 adds. */
const KIND_LABELS: ReadonlyMap<string, string> = new Map([['ink', 'handwriting'], ['ocr', 'a scan'], ['annotation', 'an annotation']]);

/** The passage kinds that are worth naming; a paragraph is the default and needs no label. A hit on a canvas always says where ("in a canvas", "in handwriting on a canvas", Milestone 994). */
export function snippetKindLabel(kind: string, blockId?: string, itemType?: string): string | null {
  if (itemType === 'canvas') return kind === 'ink' ? 'handwriting on a canvas' : 'a canvas';
  // A scan or an annotation says its page when the block ID carries one ("a scan, page 4").
  if (kind === 'transcript') return 'a transcript';
  if (blockId !== undefined && (kind === 'ocr' || kind === 'annotation')) return passageWhereLabel(kind, blockId);
  const named = KIND_LABELS.get(kind);
  if (named !== undefined) return named;
  const clean = kind.toLowerCase().replace(/[^a-z]+/g, ' ').trim();
  return clean === '' || clean === 'paragraph' ? null : clean;
}

export function toSearchHitRow(hit: SaveSphereSearchHit, now: number): SearchHitRowModel {
  const row = toItemRow(hit.item, now);
  const titleSegments: readonly TextSegment[] = hit.item.title.trim() === '' ? [{ text: UNTITLED, mark: false }] : textSegments(hit.item.title, hit.titleRanges);
  const snippet: SearchSnippetModel | null = hit.snippet === null
    ? null
    : { segments: textSegments(hit.snippet.text, hit.snippet.ranges), blockId: hit.snippet.blockId, kindLabel: snippetKindLabel(hit.snippet.kind, hit.snippet.blockId, hit.item.type), momentLabel: transcriptStartMs(hit.snippet) === null ? null : formatTimestamp(transcriptStartMs(hit.snippet)!) };
  const titleHit = hit.titleRanges.length > 0;
  // A hit only the vector search found (Milestone 1029) matched by meaning: there is no word in it to point at.
  const match: MatchKind = hit.matchedBy === 'vector' ? 'meaning' : titleHit && snippet !== null ? 'both' : snippet !== null ? 'body' : 'title';
  return { item: row, titleSegments, match, matchLabel: MATCH_LABELS[match], snippet, fragment: snippet?.blockId ?? null, link: hitLink(hit) };
}

/** The start of a transcript hit's passage in milliseconds: the Hub's `startMs`, else the block ID's (a replica sends no `startMs`); null for any other passage. */
export function transcriptStartMs(snippet: { readonly kind: string; readonly blockId: string; readonly startMs?: number | undefined }): number | null {
  if (snippet.kind !== 'transcript') return null;
  return snippet.startMs ?? transcriptMoment(snippet.kind, snippet.blockId)?.startMs ?? null;
}

/**
 * Where a result opens. A note passage, a handwriting block and a title hit open the item (the note scrolls to the block). A scan or annotation passage of a PDF the Hub named opens the viewer at the page, with
 * the annotation selected for an annotation hit; a single image (no page) and an annotation of an item with several PDF layers (no attachment named) open the item, which still shows the file.
 */
export function hitLink(hit: SaveSphereSearchHit): SearchHitLink {
  const snippet = hit.snippet;
  // A canvas opens its page; a text or handwriting hit names the element, which the page centres and selects (Milestone 994).
  if (hit.item.type === 'canvas') {
    const query = snippet === null ? null : canvasJumpQuery(snippet.blockId);
    return { commands: canvasRoute(hit.item.id), queryParams: query, fragment: null, opensPdf: false };
  }
  const itemLink: SearchHitLink = { commands: ['/savesphere', hit.item.id], queryParams: null, fragment: snippet?.blockId ?? null, opensPdf: false };
  if (snippet === null) return itemLink;
  // A transcript passage opens the item and moves the recording's player to the moment (`?t=<seconds>&a=<attachment>`, Milestone 1030, PD-256).
  const startMs = transcriptStartMs(snippet);
  if (startMs !== null) return { commands: ['/savesphere', hit.item.id], queryParams: seekQueryParams(startMs, snippet.attachmentId), fragment: null, opensPdf: false };
  const jump = passageJump(snippet.kind, snippet.blockId, snippet.attachmentId);
  if (jump === null || jump.attachmentId === null || jump.page < 1) return itemLink;
  return { commands: pdfViewerRoute(hit.item.id, jump.attachmentId), queryParams: pdfJumpQuery({ page: jump.page, annotationId: jump.annotationId }), fragment: null, opensPdf: true };
}

/** The block ID a result link jumps to: the fragment of an in-app URL (`/savesphere/<id>#<blockId>`), or null when there is none or it is not decodable text. */
export function blockIdFromUrl(url: string): string | null {
  const hash = url.indexOf('#');
  if (hash < 0) return null;
  const raw = url.slice(hash + 1);
  try {
    const id = decodeURIComponent(raw);
    return id === '' ? null : id;
  } catch {
    return null;
  }
}

/** Adds a page of hits, dropping any item already shown (the ranking depends on the whole corpus, so a page can repeat an item after an edit). */
export function appendHits(current: readonly SaveSphereSearchHit[], next: readonly SaveSphereSearchHit[]): readonly SaveSphereSearchHit[] {
  const seen = new Set(current.map((hit) => hit.item.id));
  return [...current, ...next.filter((hit) => !seen.has(hit.item.id))];
}

// ---- Search mode and the result header (Milestone 1029, PD-255) -------------------------------------------------------------------------------------------

/** The owner's mode choice: Hybrid (keyword and meaning together, the default) or Keyword only. */
export type SearchModeChoice = 'hybrid' | 'keyword';
export const DEFAULT_SEARCH_MODE: SearchModeChoice = 'hybrid';

const DEGRADED_REASONS: Readonly<Record<NonNullable<SaveSphereSearchHeader['degraded']>, string>> = {
  'no-model': 'the local model is not installed',
  'vectors-unavailable': 'the vector library is not available on this Hub',
  'backfill-running': 'the index is still being built',
  'vectors-empty': 'nothing is indexed yet',
  'query-embed-failed': 'the search text could not be embedded this time',
};

export interface SearchHeaderNotice {
  /** One plain line when the search fell back to keyword results, else null. */
  readonly notice: string | null;
  /** `hybrid` or `semantic` for a search that ran that way, else null (a plain keyword search needs no badge). */
  readonly badge: string | null;
}

/** What to say about how a search ran. A replica or an older Hub sends no header: nothing is said. */
export function searchHeaderNotice(header: SaveSphereSearchHeader | null | undefined): SearchHeaderNotice {
  if (header === null || header === undefined) return { notice: null, badge: null };
  if (header.degraded !== null) return { notice: `Semantic search is not ready: showing keyword results (${DEGRADED_REASONS[header.degraded]}).`, badge: null };
  return { notice: null, badge: header.mode === 'fts' ? null : header.mode };
}

// ---- Filters -------------------------------------------------------------------------------------------------------------------------------------------

export type SearchDateField = 'updated' | 'created';

/** The date inputs as the owner typed them (`yyyy-mm-dd` or empty): days in their own time zone. */
export interface SearchDateRange {
  readonly from: string;
  readonly to: string;
  readonly field: SearchDateField;
}

export const EMPTY_DATE_RANGE: SearchDateRange = { from: '', to: '', field: 'updated' };

export const hasDateRange = (range: SearchDateRange): boolean => range.from !== '' || range.to !== '';

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A local calendar day as a `Date` at the given time, or null when the text is not a real date. */
function localDay(day: string, hours: number, minutes: number, seconds: number, ms: number): Date | null {
  const m = DAY.exec(day);
  if (m === null) return null;
  const [year, month, date] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const d = new Date(year, month - 1, date, hours, minutes, seconds, ms);
  return d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === date ? d : null;
}

/** A sentence for a date range the Hub should not be asked about, or null when it is fine (or empty). */
export function validateDateRange(range: SearchDateRange): string | null {
  const from = range.from === '' ? null : localDay(range.from, 0, 0, 0, 0);
  const to = range.to === '' ? null : localDay(range.to, 23, 59, 59, 999);
  if (range.from !== '' && from === null) return 'The start date is not a valid date.';
  if (range.to !== '' && to === null) return 'The end date is not a valid date.';
  if (from !== null && to !== null && from.getTime() > to.getTime()) return 'The start date is after the end date.';
  return null;
}

/** The filters the search route has no equivalent for: shown as a note so a chip that does nothing is never silent. */
export function searchIgnoredFilters(filters: SaveSphereFilters): readonly string[] {
  return [...(filters.title.trim() !== '' ? ['Title'] : []), ...(filters.pinnedOnly ? ['Pinned'] : []), ...(filters.needsReviewOnly ? ['Needs review'] : [])];
}

/**
 * The api-client search options for the list filters, the date range and a page offset. The view decides archived and trash like it does for the list (the
 * library hides archived items, Archived shows only those, Trash searches only the trash). A day is the owner's local day, sent as the instants it spans
 * (the Hub treats a bare date as UTC midnight, which would shift the day and drop the end date's own day). An invalid range adds no date limit; callers show
 * `validateDateRange`'s sentence instead of asking.
 */
export function toSearchOptions(filters: SaveSphereFilters, range: SearchDateRange, offset = 0, mode: SearchModeChoice = DEFAULT_SEARCH_MODE): SaveSphereSearchOptions {
  const options: SaveSphereSearchOptions = { limit: SEARCH_PAGE_SIZE };
  // Hybrid is the Hub's own default when its index is ready (and a Hub without one answers keyword results), so only the explicit keyword choice is sent.
  if (mode === 'keyword') options.mode = 'fts';
  if (offset > 0) options.offset = Math.min(offset, SEARCH_MAX_OFFSET);
  if (filters.view === 'archived') options.archived = true;
  else if (filters.view === 'trash') {
    options.trashed = true;
    options.archived = 'any';
  } else options.archived = false;
  if (filters.type !== 'any') options.type = filters.type;
  if (filters.tag !== null) options.tag = filters.tag;
  if (filters.collectionId !== null) {
    options.collectionId = filters.collectionId;
    options.includeDescendants = filters.includeDescendants;
  }
  if (validateDateRange(range) === null) {
    const from = range.from === '' ? null : localDay(range.from, 0, 0, 0, 0);
    const to = range.to === '' ? null : localDay(range.to, 23, 59, 59, 999);
    if (from !== null) options.from = from.toISOString();
    if (to !== null) options.to = to.toISOString();
    if (from !== null || to !== null) options.dateField = range.field;
  }
  return options;
}

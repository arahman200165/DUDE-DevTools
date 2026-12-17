import { describe, expect, it } from 'vitest';
import {
  SAVESPHERE_SEARCH_DEFAULT_LIMIT, SAVESPHERE_SEARCH_MAX_OFFSET, SAVESPHERE_SEARCH_QUERY_MAX,
} from '@dude-devtools/contracts/hub';
import { DEFAULT_SAVESPHERE_FILTERS, type SaveSphereFilters } from './savesphere-filters';
import {
  EMPTY_DATE_RANGE, SEARCH_MAX_OFFSET, SEARCH_PAGE_SIZE, SEARCH_QUERY_MAX, appendHits, normalizeSearchQuery, searchIgnoredFilters, blockIdFromUrl, snippetKindLabel, textSegments, toSearchHitRow,
  searchHeaderNotice, toSearchOptions, validateDateRange,
} from './savesphere-search';
import { hit, item } from './testing/fake-savesphere-port';
import { pdfJumpFromQuery, pdfJumpQuery } from './pdf/savesphere-pdf-open';

const filters = (patch: Partial<SaveSphereFilters> = {}): SaveSphereFilters => ({ ...DEFAULT_SAVESPHERE_FILTERS, ...patch });

describe('search contract mirrors', () => {
  it('agree with the contract constants', () => {
    expect(SEARCH_QUERY_MAX).toBe(SAVESPHERE_SEARCH_QUERY_MAX);
    expect(SEARCH_PAGE_SIZE).toBe(SAVESPHERE_SEARCH_DEFAULT_LIMIT);
    expect(SEARCH_MAX_OFFSET).toBe(SAVESPHERE_SEARCH_MAX_OFFSET);
  });
});

describe('normalizeSearchQuery', () => {
  it('trims, treats blanks as nothing and caps at the Hub limit without splitting a pair', () => {
    expect(normalizeSearchQuery('  hello ')).toBe('hello');
    expect(normalizeSearchQuery('   ')).toBeNull();
    expect(normalizeSearchQuery('')).toBeNull();
    expect(normalizeSearchQuery('a'.repeat(300))).toHaveLength(256);
    const cut = normalizeSearchQuery(`${'a'.repeat(255)}\u{1F600}`);
    expect(cut).toBe('a'.repeat(255));
    expect(normalizeSearchQuery('a'.repeat(300))).toBe('a'.repeat(256));
  });
});

describe('textSegments', () => {
  it('splits a text into plain and marked runs', () => {
    expect(textSegments('hello world', [{ start: 6, end: 11 }])).toEqual([{ text: 'hello ', mark: false }, { text: 'world', mark: true }]);
    expect(textSegments('hello world', [{ start: 0, end: 5 }, { start: 6, end: 11 }])).toEqual([
      { text: 'hello', mark: true }, { text: ' ', mark: false }, { text: 'world', mark: true },
    ]);
  });

  it('returns the whole text plain without ranges and nothing for an empty text', () => {
    expect(textSegments('abc', [])).toEqual([{ text: 'abc', mark: false }]);
    expect(textSegments('', [{ start: 0, end: 3 }])).toEqual([]);
  });

  it('merges overlapping, touching and unsorted ranges', () => {
    expect(textSegments('abcdefgh', [{ start: 4, end: 6 }, { start: 1, end: 3 }, { start: 2, end: 5 }])).toEqual([
      { text: 'a', mark: false }, { text: 'bcdef', mark: true }, { text: 'gh', mark: false },
    ]);
    expect(textSegments('abcd', [{ start: 0, end: 2 }, { start: 2, end: 4 }])).toEqual([{ text: 'abcd', mark: true }]);
  });

  it('clamps out-of-bounds ranges and ignores empty, inverted and non-finite ones', () => {
    expect(textSegments('abc', [{ start: 1, end: 99 }])).toEqual([{ text: 'a', mark: false }, { text: 'bc', mark: true }]);
    expect(textSegments('abc', [{ start: -5, end: 2 }])).toEqual([{ text: 'ab', mark: true }, { text: 'c', mark: false }]);
    expect(textSegments('abc', [{ start: 5, end: 9 }, { start: 2, end: 2 }, { start: 2, end: 1 }, { start: Number.NaN, end: 2 }, { start: 0, end: Number.POSITIVE_INFINITY }])).toEqual([
      { text: 'abc', mark: false },
    ]);
  });

  it('never renders half of a surrogate pair: a boundary inside an emoji takes the whole character', () => {
    const text = 'a\u{1F600}b';
    expect(text.length).toBe(4);
    expect(textSegments(text, [{ start: 2, end: 3 }])).toEqual([{ text: 'a', mark: false }, { text: '\u{1F600}', mark: true }, { text: 'b', mark: false }]);
    expect(textSegments(text, [{ start: 0, end: 2 }])).toEqual([{ text: 'a\u{1F600}', mark: true }, { text: 'b', mark: false }]);
    for (const segment of textSegments(text, [{ start: 1, end: 2 }, { start: 3, end: 4 }])) expect(segment.text).toBe([...segment.text].join(''));
  });

  it('keeps combining marks and accented text exact (offsets are UTF-16 units of the stored text)', () => {
    const text = 'café au lait';
    expect(textSegments(text, [{ start: 0, end: 4 }])).toEqual([{ text: 'café', mark: true }, { text: ' au lait', mark: false }]);
  });

  it('keeps markup-looking text as plain text (the template renders it as text nodes)', () => {
    expect(textSegments('<b>x</b>', [{ start: 0, end: 3 }])).toEqual([{ text: '<b>', mark: true }, { text: 'x</b>', mark: false }]);
  });
});

describe('toSearchHitRow', () => {
  const NOW = Date.parse('2026-12-02T10:00:00.000Z');

  it('marks a title hit and has no snippet or fragment', () => {
    const row = toSearchHitRow(hit(item('a', { title: 'Meeting notes' }), { titleRanges: [{ start: 0, end: 7 }] }), NOW);
    expect(row.titleSegments).toEqual([{ text: 'Meeting', mark: true }, { text: ' notes', mark: false }]);
    expect(row.match).toBe('title');
    expect(row.matchLabel).toBe('Title match');
    expect(row.snippet).toBeNull();
    expect(row.fragment).toBeNull();
  });

  it('shows a body hit with its marked passage, kind and block anchor', () => {
    const row = toSearchHitRow(hit(item('a', { title: 'Plan' }), { snippet: { blockId: 'blk1', kind: 'heading', text: '...budget review...', ranges: [{ start: 3, end: 9 }] } }), NOW);
    expect(row.match).toBe('body');
    expect(row.snippet?.segments).toEqual([{ text: '...', mark: false }, { text: 'budget', mark: true }, { text: ' review...', mark: false }]);
    expect(row.snippet?.kindLabel).toBe('heading');
    expect(row.fragment).toBe('blk1');
  });

  it('reports both when the title and a passage matched, and an untitled item without marks', () => {
    const both = toSearchHitRow(hit(item('a', { title: 'Budget' }), { titleRanges: [{ start: 0, end: 6 }], snippet: { blockId: 'b', kind: 'paragraph', text: 'budget', ranges: [{ start: 0, end: 6 }] } }), NOW);
    expect(both.match).toBe('both');
    expect(both.snippet?.kindLabel).toBeNull();
    const untitled = toSearchHitRow(hit(item('a', { title: '  ' })), NOW);
    expect(untitled.titleSegments).toEqual([{ text: 'Untitled', mark: false }]);
  });

  it('words the passage kind from closed text only', () => {
    expect(snippetKindLabel('paragraph')).toBeNull();
    expect(snippetKindLabel('code-block')).toBe('code block');
    expect(snippetKindLabel('<x>')).toBe('x');
    expect(snippetKindLabel('')).toBeNull();
  });

  it('says where handwriting was found, and names the derived-text kinds', () => {
    expect(snippetKindLabel('ink')).toBe('handwriting');
    expect(snippetKindLabel('ocr')).toBe('a scan');
    expect(snippetKindLabel('annotation')).toBe('an annotation');
    expect(snippetKindLabel('constructor')).toBe('constructor');
    const row = toSearchHitRow(hit(item('a', { title: 'Sketchbook' }), { snippet: { blockId: 'ink1', kind: 'ink', text: 'buy milk', ranges: [{ start: 0, end: 3 }] } }), NOW);
    expect(row.snippet?.kindLabel).toBe('handwriting');
    expect(row.match).toBe('body');
    // The jump target: the link fragment is the block ID of the ink block.
    expect(row.fragment).toBe('ink1');
  });
});

describe('where a derived-text result was found and where it opens (Milestone 988, PD-232)', () => {
  const NOW = Date.parse('2026-12-02T10:00:00.000Z');
  const snippet = (kind: string, blockId: string, attachmentId?: string) => ({ snippet: { blockId, kind, text: 'pelican census', ranges: [{ start: 0, end: 7 }], ...(attachmentId === undefined ? {} : { attachmentId }) } });
  const open = (kind: string, blockId: string, attachmentId?: string) => toSearchHitRow(hit(item('f1', { title: 'Folder' }), snippet(kind, blockId, attachmentId)), NOW);

  it('says "a scan, page 4" and "an annotation, page 2" and keeps the plain words where there is no page', () => {
    expect(open('ocr', 'p4.art1', 'att1').snippet?.kindLabel).toBe('a scan, page 4');
    expect(open('annotation', 'p1.c9', 'att1').snippet?.kindLabel).toBe('an annotation, page 2');
    expect(open('ocr', 'img.art1', 'att1').snippet?.kindLabel).toBe('a scan');
    expect(open('ink', 'ink1').snippet?.kindLabel).toBe('handwriting');
    expect(snippetKindLabel('ocr', 'weird')).toBe('a scan');
    expect(snippetKindLabel('paragraph', 'p4.a')).toBeNull();
  });

  it('opens the PDF viewer at the page for a scan, and selects the annotation for an annotation hit', () => {
    expect(open('ocr', 'p4.art1', 'att1').link).toEqual({ commands: ['/savesphere', 'f1', 'pdf', 'att1'], queryParams: { page: '4' }, fragment: null, opensPdf: true });
    expect(open('annotation', 'p1.c9', 'att1').link).toEqual({ commands: ['/savesphere', 'f1', 'pdf', 'att1'], queryParams: { page: '2', annotation: 'c9' }, fragment: null, opensPdf: true });
    expect(open('annotation', 'p0.ink', 'att1').link.queryParams).toEqual({ page: '1' });
  });

  it('opens the item (at the block) when there is nothing to open at a page: a single image, no attachment named, handwriting, a note paragraph, a title hit', () => {
    expect(open('ocr', 'img.art1', 'att1').link).toEqual({ commands: ['/savesphere', 'f1'], queryParams: null, fragment: 'img.art1', opensPdf: false });
    expect(open('annotation', 'p1.c9').link.opensPdf).toBe(false);
    expect(open('ink', 'ink1', 'att1').link).toEqual({ commands: ['/savesphere', 'f1'], queryParams: null, fragment: 'ink1', opensPdf: false });
    expect(open('paragraph', 'blk', 'att1').link.opensPdf).toBe(false);
    expect(toSearchHitRow(hit(item('f1')), NOW).link).toEqual({ commands: ['/savesphere', 'f1'], queryParams: null, fragment: null, opensPdf: false });
  });

  it('reads the jump back from the viewer URL strictly', () => {
    const read = (q: Record<string, string>) => pdfJumpFromQuery((name) => q[name] ?? null);
    expect(read(pdfJumpQuery({ page: 4, annotationId: 'c9' }))).toEqual({ page: 4, annotationId: 'c9' });
    expect(read({ page: '12' })).toEqual({ page: 12, annotationId: null });
    for (const bad of [{} as Record<string, string>, { page: '0' }, { page: '-1' }, { page: '4.5' }, { page: '04' }, { page: '100000' }, { page: 'x' }, { annotation: 'c9' }]) expect(read(bad), JSON.stringify(bad)).toBeNull();
    expect(read({ page: '3', annotation: '<script>' })).toEqual({ page: 3, annotationId: null });
  });
});

describe('a transcript result opens the item at the moment (Milestone 1030, PD-256)', () => {
  const NOW = Date.parse('2026-12-02T10:00:00.000Z');
  const open = (snippet: Record<string, unknown>) => toSearchHitRow(hit(item('r1', { title: 'Lecture' }), { snippet: { text: 'the zeppelin docked', ranges: [{ start: 4, end: 12 }], ...snippet } as never }), NOW);

  it('shows the timestamp chip and opens the item with ?t= and the recording, taking the Hub\'s startMs first', () => {
    const row = open({ blockId: 't65-98.art1', kind: 'transcript', attachmentId: 'att1', startMs: 65_000, endMs: 98_000 });
    expect(row.snippet?.kindLabel).toBe('a transcript');
    expect(row.snippet?.momentLabel).toBe('01:05');
    expect(row.link).toEqual({ commands: ['/savesphere', 'r1'], queryParams: { t: '65', a: 'att1' }, fragment: null, opensPdf: false });
  });

  it('reads the moment from the block ID when there is no startMs (a replica sends none), and from an older block ID without an end', () => {
    expect(open({ blockId: 't3725.art1', kind: 'transcript', attachmentId: 'att1' }).snippet?.momentLabel).toBe('1:02:05');
    expect(open({ blockId: 't3725.art1', kind: 'transcript', attachmentId: 'att1' }).link.queryParams).toEqual({ t: '3725', a: 'att1' });
    expect(open({ blockId: 't7-9.art1', kind: 'transcript' }).link.queryParams).toEqual({ t: '7' });
  });

  it('gives no chip and the plain item link for a transcript block ID that cannot be read, and for every other kind', () => {
    const bad = open({ blockId: 'junk', kind: 'transcript' });
    expect(bad.snippet?.momentLabel).toBeNull();
    expect(bad.link.queryParams).toBeNull();
    expect(open({ blockId: 'p4.art1', kind: 'ocr', attachmentId: 'att1' }).snippet?.momentLabel).toBeNull();
    expect(open({ blockId: 'blk', kind: 'paragraph' }).snippet?.momentLabel).toBeNull();
  });
});

describe('blockIdFromUrl', () => {
  it('reads the block ID of a result link, and nothing for a plain note link or a broken escape', () => {
    expect(blockIdFromUrl('/savesphere/n1#ink1')).toBe('ink1');
    expect(blockIdFromUrl('/savesphere/n1#a%20b')).toBe('a b');
    expect(blockIdFromUrl('/savesphere/n1')).toBeNull();
    expect(blockIdFromUrl('/savesphere/n1#')).toBeNull();
    expect(blockIdFromUrl('/savesphere/n1#%E0%A4%A')).toBeNull();
  });
});

describe('appendHits', () => {
  it('adds a page and drops an item already shown', () => {
    const a = hit(item('a'));
    const b = hit(item('b'));
    expect(appendHits([a], [a, b]).map((h) => h.item.id)).toEqual(['a', 'b']);
  });
});

describe('toSearchOptions', () => {
  it('maps the view, type, tag and collection filters', () => {
    expect(toSearchOptions(filters(), EMPTY_DATE_RANGE)).toEqual({ limit: 20, archived: false });
    expect(toSearchOptions(filters({ view: 'archived' }), EMPTY_DATE_RANGE)).toEqual({ limit: 20, archived: true });
    expect(toSearchOptions(filters({ view: 'trash' }), EMPTY_DATE_RANGE)).toEqual({ limit: 20, trashed: true, archived: 'any' });
    expect(toSearchOptions(filters({ type: 'file', tag: 'x', collectionId: 'c1', includeDescendants: false }), EMPTY_DATE_RANGE)).toEqual({
      limit: 20, archived: false, type: 'file', tag: 'x', collectionId: 'c1', includeDescendants: false,
    });
  });

  it('adds the offset for a later page, capped at the Hub maximum', () => {
    expect(toSearchOptions(filters(), EMPTY_DATE_RANGE, 20)).toMatchObject({ offset: 20 });
    expect(toSearchOptions(filters(), EMPTY_DATE_RANGE, 9999)).toMatchObject({ offset: 500 });
    expect(toSearchOptions(filters(), EMPTY_DATE_RANGE, 0).offset).toBeUndefined();
  });

  it('turns local days into the instants they span and names the date field', () => {
    const options = toSearchOptions(filters(), { from: '2026-12-01', to: '2026-12-01', field: 'created' });
    expect(options.dateField).toBe('created');
    expect(options.from).toBe(new Date(2026, 11, 1, 0, 0, 0, 0).toISOString());
    expect(options.to).toBe(new Date(2026, 11, 1, 23, 59, 59, 999).toISOString());
    expect(Date.parse(options.to as string)).toBeGreaterThan(Date.parse(options.from as string));
    const fromOnly = toSearchOptions(filters(), { from: '2026-12-01', to: '', field: 'updated' });
    expect(fromOnly.to).toBeUndefined();
    expect(fromOnly.dateField).toBe('updated');
  });

  it('adds no date limit for an invalid range', () => {
    const options = toSearchOptions(filters(), { from: '2026-12-05', to: '2026-12-01', field: 'updated' });
    expect(options.from).toBeUndefined();
    expect(options.to).toBeUndefined();
    expect(options.dateField).toBeUndefined();
  });

  it('never sends pinned or needs-review (the route has neither) and says which were left out', () => {
    expect(toSearchOptions(filters({ pinnedOnly: true, needsReviewOnly: true }), EMPTY_DATE_RANGE)).toEqual({ limit: 20, archived: false });
    expect(searchIgnoredFilters(filters({ pinnedOnly: true, needsReviewOnly: true }))).toEqual(['Pinned', 'Needs review']);
    expect(searchIgnoredFilters(filters())).toEqual([]);
  });
});

describe('validateDateRange', () => {
  it('accepts an empty, a one-sided and an ordered range', () => {
    expect(validateDateRange(EMPTY_DATE_RANGE)).toBeNull();
    expect(validateDateRange({ from: '2026-12-01', to: '', field: 'updated' })).toBeNull();
    expect(validateDateRange({ from: '2026-12-01', to: '2026-12-01', field: 'updated' })).toBeNull();
  });

  it('refuses inverted ranges and impossible dates with a sentence', () => {
    expect(validateDateRange({ from: '2026-12-02', to: '2026-12-01', field: 'updated' })).toBe('The start date is after the end date.');
    expect(validateDateRange({ from: '2026-02-31', to: '', field: 'updated' })).toContain('start date is not a valid');
    expect(validateDateRange({ from: '', to: 'tomorrow', field: 'updated' })).toContain('end date is not a valid');
  });
});

describe('hybrid search mode and the result header (Milestone 1029)', () => {
  const header = (patch: Record<string, unknown> = {}) => ({ mode: 'hybrid' as const, degraded: null, ftsHits: 3, vectorHits: 4, vectorCoverage: 1, timingMs: { fts: 1, embed: 1, vector: 1, total: 3 }, ...patch });

  it('sends only the explicit keyword choice: the Hub\'s default (hybrid when ready, keyword otherwise) needs no parameter', () => {
    expect(toSearchOptions(filters(), EMPTY_DATE_RANGE)).toEqual({ limit: 20, archived: false });
    expect(toSearchOptions(filters(), EMPTY_DATE_RANGE, 0, 'hybrid')).toEqual({ limit: 20, archived: false });
    expect(toSearchOptions(filters(), EMPTY_DATE_RANGE, 20, 'keyword')).toEqual({ limit: 20, offset: 20, archived: false, mode: 'fts' });
  });

  it('says one plain line when the search fell back to keyword results, and shows a badge when it ran hybrid', () => {
    expect(searchHeaderNotice(header({ mode: 'fts', degraded: 'no-model' }))).toEqual({ notice: 'Semantic search is not ready: showing keyword results (the local model is not installed).', badge: null });
    for (const degraded of ['vectors-unavailable', 'backfill-running', 'vectors-empty', 'query-embed-failed'] as const) {
      expect(searchHeaderNotice(header({ mode: 'fts', degraded })).notice, degraded).toMatch(/^Semantic search is not ready: showing keyword results \(.+\)\.$/);
    }
    expect(searchHeaderNotice(header())).toEqual({ notice: null, badge: 'hybrid' });
    expect(searchHeaderNotice(header({ mode: 'semantic' }))).toEqual({ notice: null, badge: 'semantic' });
  });

  it('says nothing for a plain keyword search, a replica or an older Hub (no header)', () => {
    expect(searchHeaderNotice(header({ mode: 'fts' }))).toEqual({ notice: null, badge: null });
    expect(searchHeaderNotice(null)).toEqual({ notice: null, badge: null });
    expect(searchHeaderNotice(undefined)).toEqual({ notice: null, badge: null });
  });

  it('labels a hit only the meaning search found as a similar-meaning match', () => {
    const row = toSearchHitRow({ ...hit(item('a'), { snippet: { blockId: 'b1', kind: 'paragraph', text: 'plain text', ranges: [] } }), matchedBy: 'vector' }, Date.now());
    expect(row.matchLabel).toBe('Similar meaning');
    expect(toSearchHitRow({ ...hit(item('a'), { snippet: { blockId: 'b1', kind: 'paragraph', text: 'plain text', ranges: [{ start: 0, end: 5 }] } }), matchedBy: 'both' }, Date.now()).matchLabel).toBe('Body match');
  });
});

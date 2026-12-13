import { describe, expect, it } from 'vitest';
import { SAVE_STATES } from '@dude-devtools/savesphere/save-state';
import {
  CONFLICT_COPY_REASON, DELETED_EDIT_REASON, EDITING_NOTE, GENERIC_REVIEW_REASON, attachmentAvailability, attachmentFailure, itemFlags, reviewReason, rowChip, saveChip, toAttachmentRow,
  toBacklinks, toBody, toItemRow, visibleAttachments,
} from './item-model';
import { EMPTY_PAGE, LIST_PAGE_SIZE, appendPage, emptyMessage, itemFilterFor, notebookChoices, tagChoices, toggleFilter } from './list-model';
import type { AttachmentRow, BacklinkRow, CollectionRow } from './query';
import { EMPTY_SEARCH, SEARCH_MIN_CHARS, appendSearch, normalizeQuery, searchOptionsFor, searchStatus, segments, toSearchRow, whereLabel } from './search-model';
import type { ReplicaItem, SearchHit } from './types';

const NOW = Date.parse('2026-12-06T12:00:00.000Z');
const item = (id: string, overrides: Partial<ReplicaItem> = {}): ReplicaItem => ({
  id, type: 'note', title: `Item ${id}`, pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1, createdAt: '2026-12-06T11:00:00.000Z',
  updatedAt: '2026-12-06T11:30:00.000Z', collectionIds: [], tags: [], deletedEdit: false, conflictOf: null, createdByDevice: null, syncState: 'synced', ...overrides,
});
const attachment = (overrides: Partial<AttachmentRow> = {}): AttachmentRow => ({
  id: 'att', itemId: 'a', sha256: 'a'.repeat(64), name: 'plan.pdf', mediaType: 'application/pdf', size: 2048, role: 'attachment', trashedAt: null, createdAt: '', blob: 'absent', ...overrides,
});

describe('save-state chip (PD-164 vocabulary)', () => {
  it('uses exactly the four words, one per state, with a word for screen readers and a count of waiting changes', () => {
    expect(SAVE_STATES.map(state => saveChip({ state, outstanding: 0, conflict: false }).label)).toEqual(['locally saved', 'pending upload', 'saved to Hub', 'failed']);
    expect(saveChip({ state: 'locally-saved', outstanding: 2, conflict: false }).accessibilityLabel).toBe('Save state: locally saved, 2 changes waiting');
    expect(saveChip({ state: 'failed', outstanding: 1, conflict: false })).toMatchObject({ tone: 'error', accessibilityLabel: 'Save state: failed, 1 change waiting' });
    expect(saveChip(undefined)).toMatchObject({ state: 'saved-to-hub', label: 'saved to Hub', tone: 'ok' });
  });
  it('shows no chip on a settled row, so a long list stays quiet', () => {
    expect(rowChip(undefined)).toBeNull();
    expect(rowChip({ state: 'saved-to-hub', outstanding: 0, conflict: false })).toBeNull();
    expect(rowChip({ state: 'pending-upload', outstanding: 1, conflict: false })?.label).toBe('pending upload');
  });
});

describe('rows and flags', () => {
  it('builds a row with text flags, the chip and a spoken label', () => {
    const row = toItemRow(item('a', { title: '  ', pinned: true, tags: ['x'], needsReview: true, conflictOf: 'b' }), { itemId: 'a', state: 'failed', outstanding: 1, conflict: false, error: null }, NOW);
    expect(row.title).toBe('Untitled');
    expect(row.flags).toEqual(['Pinned', 'Needs review', 'Conflict copy']);
    expect(row.chip?.label).toBe('failed');
    expect(row.updated).toBe('30 min ago');
    expect(row.accessibilityLabel).toBe('Untitled, Note, Pinned, Needs review, Conflict copy, failed, updated 30 min ago');
    expect(itemFlags(item('t', { trashedAt: 'x', purgeEligible: true, archived: true, deletedEdit: true }))).toEqual(['Archived', 'In trash, eligible for purge', 'Edited after deletion']);
  });
});

describe('Needs review reasons (PD-159, PD-160)', () => {
  it('words a conflict copy, an edit after deletion and anything else in fixed sentences, with the original linked for a copy', () => {
    expect(reviewReason(item('c', { conflictOf: 'orig' }))).toMatchObject({ kind: 'conflict-copy', text: CONFLICT_COPY_REASON, link: { itemId: 'orig', label: 'Open the original' } });
    expect(reviewReason(item('d', { deletedEdit: true }))).toMatchObject({ kind: 'deleted-edit', text: DELETED_EDIT_REASON, link: null });
    expect(reviewReason(item('o'))).toMatchObject({ kind: 'other', text: GENERIC_REVIEW_REASON });
    expect(reviewReason(item('c', { conflictOf: 'orig', deletedEdit: true })).kind).toBe('conflict-copy');
    expect(CONFLICT_COPY_REASON).toBe('Edited on two devices — this is the copy of the other version.');
    expect(DELETED_EDIT_REASON).toBe('Edited while deleted elsewhere — kept in trash with your edit.');
  });
});

describe('attachment availability', () => {
  it('says "On this device" for a present file and "Not downloaded" otherwise, and says when the Hub is needed', () => {
    expect(attachmentAvailability(attachment({ blob: 'present' }), { offline: true, freeBytes: 0 })).toEqual({ kind: 'on-device', label: 'On this device', note: null, canOpen: true });
    for (const blob of ['absent', 'partial'] as const) {
      expect(attachmentAvailability(attachment({ blob }), { offline: false, freeBytes: null })).toMatchObject({ kind: 'not-downloaded', label: 'Not downloaded', canOpen: true, note: expect.stringContaining('fetches it from the Hub') });
    }
    expect(attachmentAvailability(attachment(), { offline: true, freeBytes: null })).toMatchObject({ kind: 'needs-hub', canOpen: false, note: expect.stringContaining('needs the Hub') });
    expect(attachmentAvailability(attachment({ size: 5000 }), { offline: false, freeBytes: 1000 })).toMatchObject({ kind: 'over-budget', canOpen: false, note: expect.stringContaining('does not fit what is left of your storage budget') });
  });
  it('builds the row with an action word that matches the state and a spoken label that includes the note', () => {
    const present = toAttachmentRow(attachment({ blob: 'present', role: 'original' }), { offline: false, freeBytes: null });
    expect(present).toMatchObject({ sizeLabel: '2.0 KiB', roleLabel: 'Original file', actionLabel: 'Open', trashed: false });
    const missing = toAttachmentRow(attachment(), { offline: true, freeBytes: null });
    expect(missing.actionLabel).toBe('Download and open');
    expect(missing.accessibilityLabel).toMatch(/plan\.pdf, 2\.0 KiB, Not downloaded\. Not downloaded — needs the Hub/);
  });
  it('hides removed attachments unless asked, and words each engine refusal without the raw error', () => {
    const rows = [attachment({ id: 'a' }), attachment({ id: 'b', trashedAt: 'x' })];
    expect(visibleAttachments(rows, false).map(r => r.id)).toEqual(['a']);
    expect(visibleAttachments(rows, true)).toHaveLength(2);
    expect(attachmentFailure({ reason: 'over-budget' })).toMatch(/does not fit your storage budget/);
    expect(attachmentFailure({ reason: 'not-on-hub' })).toBe('The Hub no longer has this file.');
    expect(attachmentFailure({ reason: 'mismatch' })).toMatch(/checksum/);
    expect(attachmentFailure({ reason: 'not-synced' })).toMatch(/has not reached this device/);
    expect(attachmentFailure(new Error('token ddt_secret'))).not.toMatch(/secret/);
  });
});

describe('backlinks and the read-only body', () => {
  it('lists each linking item once, names the trash and an untitled source', () => {
    const rows: BacklinkRow[] = [
      { linkId: '1', kind: 'wikilink', source: 'derived', label: null, fromItemId: 'a', fromTitle: 'Alpha', fromTrashed: false, fromBlockId: null, toBlockId: null, createdAt: '' },
      { linkId: '2', kind: 'wikilink', source: 'derived', label: null, fromItemId: 'a', fromTitle: 'Alpha', fromTrashed: false, fromBlockId: 'x', toBlockId: null, createdAt: '' },
      { linkId: '3', kind: 'wikilink', source: 'derived', label: null, fromItemId: 'b', fromTitle: ' ', fromTrashed: true, fromBlockId: null, toBlockId: null, createdAt: '' },
    ];
    expect(toBacklinks(rows)).toEqual([
      { itemId: 'a', title: 'Alpha', note: null, accessibilityLabel: 'Linked from Alpha' },
      { itemId: 'b', title: 'Untitled', note: 'In trash', accessibilityLabel: 'Linked from Untitled, in trash' },
    ]);
  });
  it('shows passages as plain blocks in order with the editing line, drops blank blocks and cautions when the text is missing or old', () => {
    const passages = [{ blockId: 'h', kind: 'heading', text: 'Plan' }, { blockId: 'b', kind: 'listItem', text: ' ' }, { blockId: 'p', kind: 'paragraph', text: 'First' }];
    const body = toBody({ type: 'note' }, passages, false);
    expect(body.blocks).toEqual([{ blockId: 'h', kind: 'heading', text: 'Plan' }, { blockId: 'p', kind: 'paragraph', text: 'First' }]);
    expect(body.caution).toBeNull();
    expect(body.editingNote).toBe(EDITING_NOTE);
    expect(toBody({ type: 'note' }, passages, true).caution).toMatch(/out of date/);
    expect(toBody({ type: 'note' }, [], false).caution).toMatch(/no text on this device yet/);
    expect(toBody({ type: 'note' }, [], true).caution).toMatch(/cannot be shown as plain text yet/);
    expect(toBody({ type: 'file' }, passages, false)).toEqual({ blocks: [], caution: null, editingNote: EDITING_NOTE });
  });
});

describe('list paging and filters', () => {
  it('maps each view to a replica query: recent, pinned, and Needs review including trashed and archived', () => {
    expect(itemFilterFor({ view: 'recent' }, 0)).toEqual({ limit: LIST_PAGE_SIZE, offset: 0, sort: 'updated', direction: 'desc' });
    expect(itemFilterFor({ view: 'pinned', tag: 'x' }, 30)).toMatchObject({ pinned: true, tag: 'x', offset: 30 });
    expect(itemFilterFor({ view: 'needs-review' }, 0)).toMatchObject({ needsReview: true, trashed: 'any', archived: 'any' });
    expect(itemFilterFor({ view: 'recent', collectionId: 'c1' }, 0)).toMatchObject({ collectionId: 'c1', includeDescendants: true });
  });
  it('appends a page without duplicates, advances by what the page held, and ends on a short page', () => {
    let page = appendPage(EMPTY_PAGE, [item('a'), item('b')], 2);
    expect(page).toMatchObject({ offset: 2, done: false });
    page = appendPage(page, [item('b'), item('c')], 2);
    expect(page.items.map(i => i.id)).toEqual(['a', 'b', 'c']);
    expect(page.offset).toBe(4);
    page = appendPage(page, [item('d')], 2);
    expect(page).toMatchObject({ done: true, offset: 5 });
  });
  it('words an empty list for no data, each view and a filter', () => {
    expect(emptyMessage({ view: 'recent' }, false)).toMatch(/Nothing is on this device yet/);
    expect(emptyMessage({ view: 'needs-review' }, true)).toBe('Nothing needs review.');
    expect(emptyMessage({ view: 'recent', tag: 'x' }, true)).toBe('No items match this filter.');
  });
  it('flattens notebooks in tree order with depth, survives an orphan and a cycle, and labels tags with their counts', () => {
    const c = (id: string, name: string, parentId: string | null): CollectionRow => ({ id, kind: 'notebook', name, parentId, sort: 0, revision: 1, createdAt: '', updatedAt: '', trashedAt: null });
    const choices = notebookChoices([c('a', 'Work', null), c('b', 'Plans', 'a'), c('o', 'Orphan', 'gone'), c('x', 'X', 'y'), c('y', 'Y', 'x')]);
    expect(choices.map(n => [n.id, n.depth])).toEqual([['a', 0], ['b', 1], ['o', 0]]);
    expect(choices[1].label).toBe('  Plans');
    expect(tagChoices([{ name: 'idea', itemCount: 3 }])).toEqual([{ name: 'idea', label: 'idea (3)' }]);
  });
  it('toggles a filter off when the active value is chosen again, and keeps the others', () => {
    const on = toggleFilter({ view: 'recent' }, { tag: 'x' });
    expect(on).toEqual({ view: 'recent', tag: 'x' });
    expect(toggleFilter(on, { tag: 'x' })).toEqual({ view: 'recent' });
    expect(toggleFilter(on, { collectionId: 'c' })).toEqual({ view: 'recent', tag: 'x', collectionId: 'c' });
    expect(toggleFilter(on, { view: 'pinned' })).toEqual({ view: 'pinned', tag: 'x' });
  });
});

describe('search mapping', () => {
  it('sends nothing for blank or one-character input, trims, and cuts over-long text at the cap', () => {
    expect(normalizeQuery('   ')).toBeNull();
    expect(normalizeQuery('a')).toBeNull();
    expect(normalizeQuery(' ab ')).toBe('ab');
    expect(normalizeQuery('😀')).toBeNull();
    expect(normalizeQuery('x'.repeat(300))).toHaveLength(256);
    expect(SEARCH_MIN_CHARS).toBe(2);
    expect(searchOptionsFor(20)).toEqual({ limit: 20, offset: 20 });
  });
  it('splits text into plain and matched runs and repairs bad ranges instead of trusting them', () => {
    expect(segments('hello world', [{ start: 6, end: 11 }])).toEqual([{ text: 'hello ', match: false }, { text: 'world', match: true }]);
    expect(segments('hello', [{ start: 3, end: 99 }, { start: 0, end: 2 }])).toEqual([{ text: 'he', match: true }, { text: 'l', match: false }, { text: 'lo', match: true }]);
    expect(segments('abc', [{ start: 0, end: 2 }, { start: 1, end: 3 }])).toEqual([{ text: 'ab', match: true }, { text: 'c', match: true }]);
    expect(segments('abc', [{ start: 5, end: 9 }, { start: 2, end: 2 }, { start: -1, end: 1 }])).toEqual([{ text: 'abc', match: false }]);
    expect(segments('', [])).toEqual([{ text: '', match: false }]);
  });
  it('maps a hit to a row with the title and snippet highlights and a spoken label; an untitled hit has no title highlight', () => {
    const hit: SearchHit = { item: item('a', { title: 'Zebra plan', tags: [] }), score: -1, titleRanges: [{ start: 0, end: 5 }], snippet: { blockId: 'p', kind: 'paragraph', text: '…a zebra crossing', ranges: [{ start: 3, end: 8 }] } };
    const row = toSearchRow(hit);
    expect(row.title).toEqual([{ text: 'Zebra', match: true }, { text: ' plan', match: false }]);
    expect(row.snippet).toEqual([{ text: '…a ', match: false }, { text: 'zebra', match: true }, { text: ' crossing', match: false }]);
    expect(row.accessibilityLabel).toBe('Zebra plan, Note, match: …a zebra crossing');
    const bare = toSearchRow({ item: item('b', { title: '' }), score: 0, titleRanges: [{ start: 0, end: 3 }], snippet: null });
    expect(bare.title).toEqual([{ text: 'Untitled', match: false }]);
    expect(bare.snippet).toBeNull();
  });
  it('says where a handwriting hit was found and carries its block, and keeps note-text hits unlabelled', () => {
    const ink: SearchHit = { item: item('i', { title: 'Sketchbook' }), score: -1, titleRanges: [], snippet: { blockId: 'ink-1', kind: 'ink', text: 'buy milk', ranges: [{ start: 0, end: 3 }] } };
    const row = toSearchRow(ink);
    expect(row.where).toBe('in handwriting');
    expect(row.blockId).toBe('ink-1');
    expect(row.accessibilityLabel).toBe('Sketchbook, Note, match in handwriting: buy milk');
    const text = toSearchRow({ ...ink, snippet: { ...ink.snippet!, kind: 'heading', blockId: 'h1' } });
    expect(text.where).toBeNull();
    expect(text.blockId).toBe('h1');
    expect(whereLabel('ocr')).toBe('in a scan');
    expect(whereLabel('annotation')).toBe('in an annotation');
    expect(whereLabel('constructor')).toBeNull();
    // Milestone 988: a scan or an annotation says its page; a single image and handwriting keep the plain words.
    expect(whereLabel('ocr', 'p4.art1')).toBe('in a scan, page 4');
    expect(whereLabel('annotation', 'p1.c9')).toBe('in an annotation, page 2');
    expect(whereLabel('ocr', 'img.art1')).toBe('in a scan');
    expect(whereLabel('ink', 'p1.ink')).toBe('in handwriting');
    const scan = toSearchRow({ ...ink, snippet: { ...ink.snippet!, kind: 'ocr', blockId: 'p4.art1', attachmentId: 'att1' } });
    expect(scan.where).toBe('in a scan, page 4');
    expect(scan.accessibilityLabel).toBe('Sketchbook, Note, match in a scan, page 4: buy milk');
    const titleOnly = toSearchRow({ item: item('t'), score: 0, titleRanges: [{ start: 0, end: 1 }], snippet: null });
    expect([titleOnly.where, titleOnly.blockId]).toEqual([null, null]);
  });
  it('appends result pages without repeating an item, honours the offset ceiling and words the status', () => {
    const hit = (id: string): SearchHit => ({ item: item(id), score: 0, titleRanges: [], snippet: null });
    let state = appendSearch(EMPTY_SEARCH, { results: [hit('a'), hit('b')], nextOffset: 2 });
    state = appendSearch(state, { results: [hit('b'), hit('c')], nextOffset: null });
    expect(state.rows.map(r => r.id)).toEqual(['a', 'b', 'c']);
    expect(state.nextOffset).toBeNull();
    expect(appendSearch(EMPTY_SEARCH, { results: [hit('a')], nextOffset: 600 }).nextOffset).toBeNull();
    expect(searchStatus(null, EMPTY_SEARCH)).toMatch(/at least 2 characters/);
    expect(searchStatus('zz', EMPTY_SEARCH)).toBe('No matches on this device.');
    expect(searchStatus('zz', { rows: state.rows, nextOffset: 20 })).toBe('3 matches, more available. Search works offline.');
  });
});

describe('canvases in the rows, the body and the search (Milestone 994 part B)', () => {
  const canvas = (id: string, over: Partial<ReplicaItem> = {}): ReplicaItem => item(id, { type: 'canvas', title: 'Board', ...over });
  it('labels a canvas row Canvas, carries its type for routing and speaks it', () => {
    const row = toItemRow(canvas('cv', { tags: ['plan'], pinned: true }), undefined, NOW);
    expect([row.type, row.typeLabel, row.title]).toEqual(['canvas', 'Canvas', 'Board']);
    expect(row.accessibilityLabel).toMatch(/^Board, Canvas, Pinned, updated /);
    expect(toItemRow(item('n'), undefined, NOW).type).toBe('note');
  });
  it('shows the text found on a canvas read-only, with its own words when there is none', () => {
    const passages = [{ blockId: 'el_1', kind: 'paragraph', text: 'Plan the week', itemId: 'cv' }, { blockId: 'el_2', kind: 'ink', text: '  ', itemId: 'cv' }, { blockId: 'el_3', kind: 'ink', text: 'buy milk', itemId: 'cv' }] as never;
    const body = toBody(canvas('cv'), passages, false);
    expect(body.blocks.map(b => [b.blockId, b.text])).toEqual([['el_1', 'Plan the week'], ['el_3', 'buy milk']]);
    expect(body.caution).toBeNull();
    const empty = toBody(canvas('cv'), [], false);
    expect(empty.blocks).toEqual([]);
    expect(empty.caution).toMatch(/canvas/);
    expect(empty.caution).not.toMatch(/\bnote\b/);
  });
  it('a canvas search hit names its element for the jump, in typed text and in handwriting', () => {
    const typed = toSearchRow({ item: canvas('cv'), score: 1, titleRanges: [], snippet: { blockId: 'el_1', kind: 'paragraph', text: 'Plan the week', ranges: [{ start: 0, end: 4 }] } });
    expect([typed.type, typed.typeLabel, typed.blockId, typed.where]).toEqual(['canvas', 'Canvas', 'el_1', null]);
    const ink = toSearchRow({ item: canvas('cv'), score: 1, titleRanges: [], snippet: { blockId: 'el_9', kind: 'ink', text: 'buy milk', ranges: [] } });
    expect([ink.blockId, ink.where]).toEqual(['el_9', 'in handwriting']);
    expect(ink.accessibilityLabel).toBe('Board, Canvas, match in handwriting: buy milk');
    const titleOnly = toSearchRow({ item: canvas('cv'), score: 1, titleRanges: [{ start: 0, end: 5 }], snippet: null });
    expect(titleOnly.blockId).toBeNull();
  });
});

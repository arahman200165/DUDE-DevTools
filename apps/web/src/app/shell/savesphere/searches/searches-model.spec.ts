import { describe, expect, it } from 'vitest';
import { SAVESPHERE_SMART_COLLECTION_MEMBERS_MAX, SAVESPHERE_SAVED_SEARCHES_MAX, SAVESPHERE_STRUCTURE_LIMITS } from '@dude-devtools/contracts/hub';
import { validateQuery } from '@dude-devtools/savesphere';
import { idleFlow, beginPreview, previewArrived, beginApply } from '../types/confirm-flow';
import { draftToRaw } from '../views/query-builder-model';
import {
  SAVED_SEARCHES_MAX, SEARCH_NAME_MAX, SMART_MEMBERS_MAX, checkName, describeQuery, draftFromLibrary, draftFromSearch, freezeResultText, freezeRows, freezeView, hasSearchToSave, movedIds, orderSearches, searchEntries,
  searchOfCollection, smartCollectionIds, storedQueryOf, undoResultText, type FreezeFlow,
} from './searches-model';
import { freezePreview, libraryState, savedSearch, uuid7 } from './testing/searches-fixtures';

describe('the limits mirror the contract', () => {
  it('has the same member cap and saved-search limit as the Hub', () => {
    expect(SMART_MEMBERS_MAX).toBe(SAVESPHERE_SMART_COLLECTION_MEMBERS_MAX);
    expect(SAVED_SEARCHES_MAX).toBe(SAVESPHERE_SAVED_SEARCHES_MAX);
    expect(SEARCH_NAME_MAX).toBe(SAVESPHERE_STRUCTURE_LIMITS.savedSearchNameMaxLength);
  });
});

describe('the list', () => {
  const list = [
    savedSearch('b', { position: 1 }),
    savedSearch('a', { position: 1 }),
    savedSearch('first', { position: 0 }),
    savedSearch('gone', { position: 0, deletedAt: '2026-12-13T11:00:00.000Z' }),
    savedSearch('copy', { position: 0, conflictOf: 'a' }),
    savedSearch('s-smart', { position: 2, smartCollectionOf: 'c1' }),
    savedSearch('s-frozen', { position: 3, smartCollectionOf: 'c2', deletedAt: '2026-12-13T11:00:00.000Z' }),
  ];

  it('orders live searches by position then id and drops trashed and conflict copies', () => {
    expect(orderSearches(list).map((s) => s.id)).toEqual(['first', 'a', 'b', 's-smart']);
  });

  it('knows a collection is smart only while its search is live (a frozen one is a normal collection)', () => {
    expect([...smartCollectionIds(list)]).toEqual(['c1']);
    expect(searchOfCollection(list, 'c1')?.id).toBe('s-smart');
    expect(searchOfCollection(list, 'c2')).toBeUndefined();
  });

  it('labels a smart entry with its collection name and falls back to the search name', () => {
    const named = searchEntries(list, (id) => (id === 'c1' ? 'My smart one' : null));
    expect(named.find((e) => e.search.id === 's-smart')).toMatchObject({ smart: true, label: 'My smart one' });
    expect(named.find((e) => e.search.id === 'a')).toMatchObject({ smart: false, label: 'Search a' });
    expect(searchEntries(list, () => null).find((e) => e.smart)?.label).toBe('Search s-smart');
  });

  it('moves one entry up or down and refuses the ends', () => {
    expect(movedIds(['a', 'b', 'c'], 'b', 'up')).toEqual(['b', 'a', 'c']);
    expect(movedIds(['a', 'b', 'c'], 'b', 'down')).toEqual(['a', 'c', 'b']);
    expect(movedIds(['a', 'b', 'c'], 'a', 'up')).toBeNull();
    expect(movedIds(['a', 'b', 'c'], 'c', 'down')).toBeNull();
    expect(movedIds(['a'], 'x', 'down')).toBeNull();
  });

  it('checks a name', () => {
    expect(checkName('  Weekly  ')).toEqual({ ok: true, name: 'Weekly' });
    expect(checkName('   ')).toMatchObject({ ok: false });
    expect(checkName('x'.repeat(121))).toMatchObject({ ok: false });
  });
});

describe('the search box and filters as a query', () => {
  it('maps the text and each filter to a condition of one AND group, and validates', () => {
    const draft = draftFromLibrary(libraryState({
      text: '  roadmap ', filters: { type: 'note', tag: 'work', collectionId: uuid7(5), includeDescendants: true, pinnedOnly: true, needsReviewOnly: true }, range: { field: 'created', from: '2026-01-01', to: '2026-02-01' },
    }));
    expect(draft.text).toBe('roadmap');
    const conditions = draft.filters[0]!.conditions;
    expect(draft.filters[0]!.mode).toBe('and');
    expect(conditions).toContainEqual({ field: 'type', op: 'kind-is', values: ['note'] });
    expect(conditions).toContainEqual({ field: 'tags', op: 'has', value: 'work' });
    expect(conditions).toContainEqual({ field: 'collections', op: 'in-descendants', values: [uuid7(5)] });
    expect(conditions).toContainEqual({ field: 'flag', flag: 'pinned', value: true });
    expect(conditions).toContainEqual({ field: 'flag', flag: 'needs-review', value: true });
    expect(conditions).toContainEqual({ field: 'flag', flag: 'archived', value: false });
    expect(conditions).toContainEqual({ field: 'date', dateField: 'created', op: 'between', from: '2026-01-01', to: '2026-02-01' });
    const checked = validateQuery(draftToRaw(draft), []);
    expect(checked.ok).toBe(true);
  });

  it('keeps the descendant choice, the Archived and Trash views and open-ended dates', () => {
    const own = draftFromLibrary(libraryState({ filters: { collectionId: uuid7(5), includeDescendants: false, view: 'archived' }, range: { from: '2026-03-10' } }));
    const c = own.filters[0]!.conditions;
    expect(c).toContainEqual({ field: 'collections', op: 'in', values: [uuid7(5)] });
    expect(c).toContainEqual({ field: 'flag', flag: 'archived', value: true });
    // "after" is exclusive, so the day before keeps the start day itself
    expect(c).toContainEqual({ field: 'date', dateField: 'updated', op: 'after', value: '2026-03-09' });
    const end = draftFromLibrary(libraryState({ filters: { view: 'trash' }, range: { to: '2026-03-10' } })).filters[0]!.conditions;
    expect(end).toContainEqual({ field: 'flag', flag: 'trashed', value: true });
    expect(end).toContainEqual({ field: 'date', dateField: 'updated', op: 'before', value: '2026-03-11' });
    expect(validateQuery(draftToRaw(own), []).ok).toBe(true);
  });

  it('ignores an invalid date range and an over-long text is cut to the limit', () => {
    const draft = draftFromLibrary(libraryState({ text: 'x'.repeat(400), range: { from: '2026-03-10', to: '2026-03-01' } }));
    expect(draft.text.length).toBe(256);
    expect(draft.filters[0]!.conditions.some((c) => c.field === 'date')).toBe(false);
  });

  it('has something to save only when a text, a date, a filter or another view is set', () => {
    expect(hasSearchToSave(libraryState())).toBe(false);
    expect(hasSearchToSave(libraryState({ text: 'a' }))).toBe(true);
    expect(hasSearchToSave(libraryState({ filters: { tag: 't' } }))).toBe(true);
    expect(hasSearchToSave(libraryState({ filters: { view: 'trash' } }))).toBe(true);
    expect(hasSearchToSave(libraryState({ range: { from: '2026-01-01' } }))).toBe(true);
    expect(hasSearchToSave(libraryState({ range: { from: '2026-02-01', to: '2026-01-01' } }))).toBe(false);
  });

  it('round-trips through the stored form and back to an editable draft', () => {
    const draft = draftFromLibrary(libraryState({ text: 'q', filters: { tag: 'work' } }));
    const stored = storedQueryOf(draft);
    expect(stored.text).toBe('q');
    const back = draftFromSearch({ query: stored });
    expect(back.text).toBe('q');
    expect(back.filters).toEqual(draft.filters);
    expect(back.source).toEqual({ kind: 'all' });
  });

  it('describes a stored query in plain lines with values as data after a colon', () => {
    const lines = describeQuery(storedQueryOf(draftFromLibrary(libraryState({ text: 'q', filters: { tag: 'work', collectionId: uuid7(5), pinnedOnly: true, type: 'file' } }))), { collection: (id) => (id === uuid7(5) ? 'Inbox zero' : null) });
    expect(lines).toEqual(expect.arrayContaining(['Text: q', 'Tag: work', 'Type: files', 'Pinned', 'Not archived']));
    expect(lines.some((line) => line.endsWith(': Inbox zero'))).toBe(true);
    expect(describeQuery({ text: '', filters: [] }, { collection: () => null })).toEqual([]);
  });
});

describe('the freeze view', () => {
  const ready = (at: number): FreezeFlow => previewArrived(beginPreview(idleFlow() as FreezeFlow, { collectionId: 'c1' }), freezePreview(), 'tok', at);

  it('lists the members, the skipped trashed items and the truncation, and words the result', () => {
    expect(freezeRows(freezePreview())).toEqual([
      { label: 'Items that become members', value: '12' }, { label: 'Skipped (in the trash)', value: '2' }, { label: 'Cut at the member limit', value: 'No' },
    ]);
    expect(freezeRows(freezePreview({ skippedTrashed: 0, truncated: true }))[1]).toEqual({ label: 'Cut at the member limit', value: 'Yes, only the first 5,000 are frozen' });
    expect(freezeResultText({ frozen: 1, skippedTrashed: 0, truncated: false })).toContain('1 item is now in this collection');
    expect(freezeResultText({ frozen: 12, skippedTrashed: 2, truncated: true })).toMatch(/2 items in the trash were left out.*first 5,000/);
    expect(undoResultText(12)).toContain('smart collection again');
  });

  it('enables Confirm only for a fresh preview and counts the 60 seconds down', () => {
    expect(freezeView(idleFlow() as FreezeFlow, 0)).toMatchObject({ confirmEnabled: false, secondsLeft: null, expiryText: null });
    const fresh = freezeView(ready(1000), 1000 + 20_000);
    expect(fresh).toMatchObject({ confirmEnabled: true, expired: false, secondsLeft: 40 });
    expect(fresh.expiryText).toContain('valid for 40 more seconds');
    const old = freezeView(ready(1000), 1000 + 60_000);
    expect(old).toMatchObject({ confirmEnabled: false, expired: true, secondsLeft: 0 });
    expect(old.expiryText).toContain('expired');
    expect(beginApply(ready(1000), 1000 + 60_000, false)).toBeNull();
  });
});

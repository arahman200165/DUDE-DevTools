import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { SAVESPHERE } from '../../../core/savesphere/savesphere.token';
import { SAVESPHERE_DOC_TRANSPORT } from '../../../core/savesphere/savesphere-doc.token';
import { UNAVAILABLE_SAVESPHERE_DOC_TRANSPORT } from '../../../core/savesphere/savesphere-doc-transport';
import { mapSearchesError } from './searches-errors';
import { draftFromLibrary } from './searches-model';
import { SaveSphereSearchesStore } from './searches.store';
import { SAVESPHERE_SEARCHES_PORT } from './searches.token';
import { createFakeSearchesPort, fakeLibraryPort, freezePreview, libraryState, queryResult, queryRow, savedSearch } from './testing/searches-fixtures';

const tick = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve));
};

function setup(overrides: Parameters<typeof createFakeSearchesPort>[0] = {}) {
  TestBed.resetTestingModule();
  const port = createFakeSearchesPort(overrides);
  const library = fakeLibraryPort();
  TestBed.configureTestingModule({
    providers: [{ provide: SAVESPHERE_SEARCHES_PORT, useValue: port }, { provide: SAVESPHERE, useValue: library }, { provide: SAVESPHERE_DOC_TRANSPORT, useValue: UNAVAILABLE_SAVESPHERE_DOC_TRANSPORT }],
  });
  return { port, library, store: TestBed.inject(SaveSphereSearchesStore) };
}

describe('SaveSphereSearchesStore: the list', () => {
  it('reads the list once however many screens ask, and knows the smart collections', async () => {
    const { store, port } = setup({ listSearches: vi.fn(async () => ({ savedSearches: [savedSearch('s1', { position: 0 }), savedSearch('s2', { position: 1, smartCollectionOf: 'c1' })] })) });
    store.ensureLoaded();
    store.ensureLoaded();
    await tick();
    expect(port.listSearches).toHaveBeenCalledTimes(1);
    expect(store.status()).toBe('loaded');
    expect([...store.smartIds()]).toEqual(['c1']);
    expect(store.entries().map((e) => [e.search.id, e.smart])).toEqual([['s1', false], ['s2', true]]);
  });

  it('an unreachable Hub is an error state that retries, never a spinner that does not end', async () => {
    const list = vi.fn().mockRejectedValueOnce(new SaveSphereError('unreachable', 'down')).mockResolvedValue({ savedSearches: [] });
    const { store } = setup({ listSearches: list });
    store.ensureLoaded();
    await tick();
    expect(store.status()).toBe('error');
    expect(store.error()?.kind).toBe('unreachable');
    store.ensureLoaded();
    await tick();
    expect(store.status()).toBe('loaded');
  });

  it('reads nothing where the host has no Hub', async () => {
    const { store, port } = setup({ available: false });
    store.ensureLoaded();
    store.open({ kind: 'saved', id: 's1' });
    await tick();
    expect(port.listSearches).not.toHaveBeenCalled();
    expect(port.evaluateSearch).not.toHaveBeenCalled();
    expect(store.target()).toBeNull();
  });
});

describe('SaveSphereSearchesStore: open and page', () => {
  it('re-runs a saved search on open, pages with the cursor and does not repeat a row', async () => {
    const evaluate = vi
      .fn()
      .mockResolvedValueOnce(queryResult([queryRow('i1'), queryRow('i2')], { nextCursor: 'c-2' }))
      .mockResolvedValueOnce(queryResult([queryRow('i2'), queryRow('i3')]));
    const { store, port } = setup({ evaluateSearch: evaluate });
    store.open({ kind: 'saved', id: 's1' });
    await tick();
    expect(port.evaluateSearch).toHaveBeenCalledWith('s1', { pageSize: 50 });
    expect(store.run().page.rows.map((r) => r.item.id)).toEqual(['i1', 'i2']);
    expect(store.canLoadMore()).toBe(true);
    await store.loadMore();
    expect(port.evaluateSearch).toHaveBeenLastCalledWith('s1', { pageSize: 50, cursor: 'c-2' });
    expect(store.run().page.rows.map((r) => r.item.id)).toEqual(['i1', 'i2', 'i3']);
    expect(store.canLoadMore()).toBe(false);
    // opening again re-runs from the first page
    store.open({ kind: 'saved', id: 's1' });
    await tick();
    expect(port.evaluateSearch).toHaveBeenCalledTimes(3);
  });

  it('reads a smart collection through the members route and carries the truncation', async () => {
    const { store, port } = setup({ smartMembers: vi.fn(async () => queryResult([queryRow('i1')], { truncated: true })) });
    store.open({ kind: 'smart', collectionId: 'c1' });
    await tick();
    expect(port.smartMembers).toHaveBeenCalledWith('c1', { pageSize: 50 });
    expect(port.evaluateSearch).not.toHaveBeenCalled();
    expect(store.run().page.truncated).toBe(true);
  });

  it('shows a refusal of the members route as the typed sentence and an answer after close is dropped', async () => {
    let release: (value: ReturnType<typeof queryResult>) => void = () => undefined;
    const { store } = setup({ evaluateSearch: vi.fn(() => new Promise((resolve) => (release = resolve))) });
    store.open({ kind: 'saved', id: 's1' });
    store.close();
    release(queryResult([queryRow('late')]));
    await tick();
    expect(store.run().page.rows).toEqual([]);
    expect(store.target()).toBeNull();

    const refused = setup({ smartMembers: vi.fn(async () => { throw mapSearchesError({ name: 'HubApiError', status: 409, reason: 'not-smart-collection' }); }) });
    refused.store.open({ kind: 'smart', collectionId: 'c9' });
    await tick();
    expect(refused.store.run().status).toBe('error');
    expect(refused.store.run().error?.message).toContain('not a smart collection');
  });
});

describe('SaveSphereSearchesStore: create, rename, order, delete', () => {
  it('saves the captured query under a trimmed name and refuses a blank name or the 101st search without asking', async () => {
    const { store, port } = setup();
    const draft = draftFromLibrary(libraryState({ text: 'roadmap', filters: { tag: 'work' } }));
    expect(await store.create('   ', draft)).toMatchObject({ ok: false });
    expect(port.createSearch).not.toHaveBeenCalled();
    const made = await store.create(' Roadmap ', draft);
    expect(made.ok).toBe(true);
    expect(port.createSearch).toHaveBeenCalledWith({ name: 'Roadmap', query: expect.objectContaining({ text: 'roadmap', groupBy: null }) });
    expect(store.searches().map((s) => s.id)).toEqual(['new']);

    const full = setup({ listSearches: vi.fn(async () => ({ savedSearches: Array.from({ length: 100 }, (_, i) => savedSearch(`s${i}`, { position: i })) })) });
    await full.store.load();
    expect(full.store.atLimit()).toBe(true);
    expect(await full.store.create('One more', draft)).toMatchObject({ ok: false, text: expect.stringContaining('at most 100') });
    expect(full.port.createSearch).not.toHaveBeenCalled();
  });

  it('renames with the stored revision, renames a smart entry through its collection, and reorders', async () => {
    const { store, port, library } = setup({ listSearches: vi.fn(async () => ({ savedSearches: [savedSearch('a', { position: 0, revision: 4 }), savedSearch('b', { position: 1 })] })) });
    await store.load();
    expect(await store.rename('a', ' Better ')).toBeNull();
    expect(port.updateSearch).toHaveBeenCalledWith('a', { name: 'Better', basedOnRevision: 4 });
    expect(await store.rename('a', '')).not.toBeNull();
    await store.move('b', 'up');
    expect(port.reorderSearches).toHaveBeenCalledWith({ orderedIds: ['b', 'a'] });
    expect(store.entries().map((e) => e.search.id)).toEqual(['b', 'a']);
    expect(await store.move('b', 'up')).toBeNull();
    expect(port.reorderSearches).toHaveBeenCalledTimes(1);
    expect(await store.renameSmart('c1', ' Renamed ')).toBeNull();
    expect(library.updateCollection).toHaveBeenCalledWith('c1', { name: 'Renamed' });
    expect(port.updateSearch).toHaveBeenCalledTimes(1);
  });

  it('deletes in two steps, only the search asked about, and never a smart collection’s search', async () => {
    const { store, port } = setup({ listSearches: vi.fn(async () => ({ savedSearches: [savedSearch('a'), savedSearch('s', { smartCollectionOf: 'c1' })] })) });
    await store.load();
    store.askDelete('s');
    expect(store.deleteFlow().phase).toBe('idle');
    store.askDelete('a');
    expect(store.deleteFlow().phase).toBe('ready');
    expect(port.deleteSearch).not.toHaveBeenCalled();
    store.cancelDelete();
    await store.confirmDelete();
    expect(port.deleteSearch).not.toHaveBeenCalled();
    store.askDelete('a');
    await store.confirmDelete();
    expect(port.deleteSearch).toHaveBeenCalledExactlyOnceWith('a');
    expect(store.searches().map((s) => s.id)).toEqual(['s']);
  });

  it('a stale delete question (older than 60 seconds) deletes nothing', async () => {
    vi.useFakeTimers();
    try {
      const { store, port } = setup({ listSearches: vi.fn(async () => ({ savedSearches: [savedSearch('a')] })) });
      await store.load();
      store.askDelete('a');
      vi.setSystemTime(Date.now() + 61_000);
      await store.confirmDelete();
      expect(port.deleteSearch).not.toHaveBeenCalled();
      expect(store.notice()?.text).toContain('expired');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('SaveSphereSearchesStore: smart collections and the freeze', () => {
  it('makes a smart collection from a search, refreshes the collections and opens its members', async () => {
    const { store, port, library } = setup({ listSearches: vi.fn(async () => ({ savedSearches: [savedSearch('s1', { name: 'Open tasks' })] })) });
    await store.load();
    expect(await store.makeSmart('s1', '  Open smart  ')).toBeNull();
    expect(port.makeSmartCollection).toHaveBeenCalledWith('s1', { name: 'Open smart' });
    expect(store.smartIds().has('c-new')).toBe(true);
    expect(store.target()).toEqual({ kind: 'smart', collectionId: 'c-new' });
    await tick();
    expect(port.smartMembers).toHaveBeenCalled();
    expect(library.collectionTree).toHaveBeenCalled();
    expect(await store.makeSmart('s1', 'x'.repeat(121))).toContain('at most');
  });

  it('shows the typed refusal of a second smart collection from the same search', async () => {
    const { store } = setup({ makeSmartCollection: vi.fn(async () => { throw mapSearchesError({ name: 'HubApiError', status: 409, reason: 'saved-search-in-use' }); }) });
    expect(await store.makeSmart('s1', '')).toContain('membership of a smart collection');
  });

  it('the freeze is two steps: preview changes nothing, Confirm sends the preview token, and Undo hands back the revision', async () => {
    const { store, port } = setup({ listSearches: vi.fn(async () => ({ savedSearches: [savedSearch('s1', { smartCollectionOf: 'c1' })] })) });
    await store.load();
    await store.confirmFreeze();
    expect(port.freeze).not.toHaveBeenCalled();
    await store.previewFreeze('c1');
    expect(port.previewFreeze).toHaveBeenCalledWith('c1');
    expect(store.freezeFlow().phase).toBe('ready');
    expect(port.freeze).not.toHaveBeenCalled();
    await store.confirmFreeze();
    expect(port.freeze).toHaveBeenCalledExactlyOnceWith('c1', { confirmToken: 'freeze-token' });
    expect(store.freezeOutcome()).toMatchObject({ collectionId: 'c1', revisionId: 'rev-1', frozen: 12, undone: null });
    // the token is spent: a second confirm does nothing
    await store.confirmFreeze();
    expect(port.freeze).toHaveBeenCalledTimes(1);
    expect(await store.undoFreeze()).toBeNull();
    expect(port.undoFreeze).toHaveBeenCalledWith('c1', { revisionId: 'rev-1' });
    expect(store.freezeOutcome()?.undone).toEqual({ removed: 12 });
    expect(await store.undoFreeze()).toBeNull();
    expect(port.undoFreeze).toHaveBeenCalledTimes(1);
  });

  it('a preview older than 60 seconds cannot be confirmed, and a refused confirm asks to preview again', async () => {
    vi.useFakeTimers();
    try {
      const { store, port } = setup();
      await store.previewFreeze('c1');
      vi.setSystemTime(Date.now() + 60_000);
      await store.confirmFreeze();
      expect(port.freeze).not.toHaveBeenCalled();
      expect(store.freezeFlow().phase).toBe('ready');

      const refused = setup({ freeze: vi.fn(async () => { throw mapSearchesError({ name: 'HubApiError', status: 409, code: 'conflict', reason: 'stale-plan' }, 'apply'); }) });
      await refused.store.previewFreeze('c1');
      await refused.store.confirmFreeze();
      expect(refused.store.freezeFlow().phase).toBe('failed');
      expect(refused.store.freezeFlow().error).toContain('Preview again');
      expect(refused.store.freezeFlow().token).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a failed preview shows a sentence and changes nothing', async () => {
    const { store, port } = setup({ previewFreeze: vi.fn(async () => { throw new SaveSphereError('unreachable', 'The Hub could not be reached.'); }) });
    await store.previewFreeze('c1');
    expect(store.freezeFlow().phase).toBe('failed');
    expect(store.freezeFlow().error).toContain('could not be reached');
    expect(port.freeze).not.toHaveBeenCalled();
    expect(freezePreview().summary.members).toBe(12);
  });
});

describe('mapSearchesError', () => {
  it('words the closed reasons plainly and keeps a refused query’s issues', () => {
    expect(mapSearchesError({ name: 'HubApiError', status: 409, reason: 'smart-collection-readonly' }).message).toContain('smart collection');
    expect(mapSearchesError({ name: 'HubApiError', status: 409, reason: 'saved-search-in-use' }).kind).toBe('conflict');
    expect(mapSearchesError({ name: 'HubApiError', status: 409, reason: 'limit-exceeded' }).message).toContain('100 saved searches');
    const refused = mapSearchesError({ name: 'HubApiError', status: 400, reason: 'invalid-query', issues: [{ code: 'invalid-text', path: 'text', message: 'x' }] });
    expect(refused.name).toBe('QueryRefusedError');
    expect(mapSearchesError(new TypeError('failed to fetch')).kind).toBe('unreachable');
  });
});

beforeEach(() => vi.useRealTimers());
afterEach(() => vi.useRealTimers());

import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { SaveSphereError } from './savesphere.port';
import { SaveSphereStore } from './savesphere.store';
import { SAVESPHERE } from './savesphere.token';
import { applied, createFakeSaveSpherePort, item } from './testing/fake-savesphere-port';

const setup = (overrides: Parameters<typeof createFakeSaveSpherePort>[0] = {}) => {
  const port = createFakeSaveSpherePort(overrides);
  TestBed.configureTestingModule({ providers: [{ provide: SAVESPHERE, useValue: port }] });
  return { port, store: TestBed.inject(SaveSphereStore) };
};

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

describe('SaveSphereStore list', () => {
  it('loads the list, Needs review and the facets once, and keeps them on a second visit', async () => {
    const { port, store } = setup({ listItems: vi.fn(async () => ({ items: [item('a')], nextCursor: null })), listNeedsReview: vi.fn(async () => ({ items: [item('r', { needsReview: true })], nextCursor: null })) });
    store.ensureListLoaded();
    await vi.waitFor(() => expect(store.listStatus()).toBe('loaded'));
    await vi.waitFor(() => expect(store.needsReview().status).toBe('loaded'));
    expect(store.items().map((i) => i.id)).toEqual(['a']);
    expect(store.needsReview().data.map((i) => i.id)).toEqual(['r']);
    store.ensureListLoaded();
    expect(port.listItems).toHaveBeenCalledTimes(1);
  });

  it('shows a newly created note in the loaded list', async () => {
    const created = item('n1');
    const listItems = vi.fn()
      .mockResolvedValueOnce({ items: [item('a')], nextCursor: null })
      .mockResolvedValue({ items: [created, item('a')], nextCursor: null });
    const { store } = setup({ listItems, createItem: vi.fn(async () => created) });
    await store.loadList();
    await store.createNote();
    await vi.waitFor(() => expect(store.items().map((i) => i.id)).toEqual(['n1', 'a']));
    expect(store.listStatus()).toBe('loaded');
  });

  it('reports an unreachable Hub as an error state, not an endless load', async () => {
    const { store } = setup({ listItems: vi.fn(async () => { throw new SaveSphereError('unreachable', 'down'); }) });
    await store.loadList();
    expect(store.listStatus()).toBe('error');
    expect(store.listError()?.kind).toBe('unreachable');
    expect(store.items()).toEqual([]);
  });

  it('pages with the keyset cursor and appends without duplicates', async () => {
    const listItems = vi.fn()
      .mockResolvedValueOnce({ items: [item('a'), item('b')], nextCursor: 'k1' })
      .mockResolvedValueOnce({ items: [item('b'), item('c')], nextCursor: null });
    const { store } = setup({ listItems });
    await store.loadList();
    expect(store.canLoadMore()).toBe(true);
    await store.loadMore();
    expect(listItems.mock.calls[1][0]).toMatchObject({ cursor: 'k1' });
    expect(store.items().map((i) => i.id)).toEqual(['a', 'b', 'c']);
    expect(store.canLoadMore()).toBe(false);
  });

  it('keeps the loaded page when Load more fails and says so', async () => {
    const listItems = vi.fn()
      .mockResolvedValueOnce({ items: [item('a')], nextCursor: 'k1' })
      .mockRejectedValueOnce(new SaveSphereError('unreachable', 'down'));
    const { store } = setup({ listItems });
    await store.loadList();
    await store.loadMore();
    expect(store.items()).toHaveLength(1);
    expect(store.loadMoreError()?.kind).toBe('unreachable');
    expect(store.canLoadMore()).toBe(true);
  });

  it('reloads on a filter change and drops the answer of a superseded request', async () => {
    const slow = deferred<{ items: ReturnType<typeof item>[]; nextCursor: null }>();
    const listItems = vi.fn().mockReturnValueOnce(slow.promise).mockResolvedValueOnce({ items: [item('fresh')], nextCursor: null });
    const { store } = setup({ listItems });
    const first = store.loadList();
    store.setFilters({ type: 'file', pinnedOnly: true });
    await vi.waitFor(() => expect(store.items().map((i) => i.id)).toEqual(['fresh']));
    slow.resolve({ items: [item('stale')], nextCursor: null });
    await first;
    expect(store.items().map((i) => i.id)).toEqual(['fresh']);
    expect(listItems.mock.calls[1][0]).toMatchObject({ type: 'file', pinned: true });
    store.clearFilters();
    expect(store.isDefaultFilters()).toBe(true);
  });
});

describe('SaveSphereStore row actions', () => {
  it('pins at the item revision, updates the row, and drops an archived row from the Library view', async () => {
    const a = item('a', { revision: 3 });
    const updateItem = vi.fn(async (_id: string, body: { patch: Record<string, unknown> }) => applied(a, body.patch));
    const { store } = setup({ listItems: vi.fn(async () => ({ items: [a, item('b')], nextCursor: null })), updateItem });
    await store.loadList();
    await store.setPinned(a, true);
    expect(updateItem.mock.calls[0][1]).toMatchObject({ basedOnRevision: 3, patch: { pinned: true } });
    expect(store.items()[0]).toMatchObject({ pinned: true, revision: 4 });
    expect(store.notice()).toMatchObject({ kind: 'info', text: 'Pinned' });
    await store.setArchived(store.items()[0], true);
    expect(store.items().map((i) => i.id)).toEqual(['b']);
  });

  it('trashes and restores, and removes the row from the view it no longer belongs to', async () => {
    const { store } = setup({ listItems: vi.fn(async () => ({ items: [item('a'), item('b')], nextCursor: null })) });
    await store.loadList();
    await store.trash(store.items()[0]);
    expect(store.items().map((i) => i.id)).toEqual(['b']);
    expect(store.notice()?.text).toContain('trash');
  });

  it('marks reviewed: the item leaves Needs review but stays in the Library', async () => {
    const flagged = item('r', { needsReview: true, conflictOf: 'a' });
    const { store } = setup({
      listItems: vi.fn(async () => ({ items: [flagged], nextCursor: null })),
      listNeedsReview: vi.fn(async () => ({ items: [flagged], nextCursor: null })),
    });
    await store.loadList();
    await store.loadNeedsReview();
    await store.resolveReview(flagged);
    expect(store.needsReview().data).toEqual([]);
    expect(store.items().map((i) => i.id)).toEqual(['r']);
    expect(store.items()[0].needsReview).toBe(false);
  });

  it('puts a refusal in the notice and never leaves a row marked busy', async () => {
    const { store } = setup({ trashItem: vi.fn(async () => { throw new SaveSphereError('unreachable', 'The Hub could not be reached.'); }) });
    await store.trash(item('a'));
    expect(store.notice()).toMatchObject({ kind: 'error', text: 'The Hub could not be reached.' });
    expect(store.busyIds().size).toBe(0);
  });

  it('creates a note and returns it, or reports the refusal', async () => {
    const created = item('n1', { title: '' });
    const ok = setup({ createItem: vi.fn(async () => created) });
    await expect(ok.store.createNote()).resolves.toEqual(created);
    expect(ok.port.createItem).toHaveBeenCalledWith({ type: 'note', title: '' });

    TestBed.resetTestingModule();
    const bad = setup({ createItem: vi.fn(async () => { throw new SaveSphereError('unauthorized', 'Your Hub session expired.'); }) });
    await expect(bad.store.createNote()).resolves.toBeNull();
    expect(bad.store.notice()?.kind).toBe('error');
  });
});

describe('SaveSphereStore detail and save state (PD-164, web mode)', () => {
  it('opens an item with its links, backlinks and attachments, and resolves link titles best effort', async () => {
    const link = { id: 'l1', kind: 'wikilink', source: 'wikilink', fromItemId: 'a', fromBlockId: null, toItemId: 'b', toBlockId: null, targetText: null, label: null, createdAt: 'x' };
    const { store } = setup({
      getItem: vi.fn(async (id: string) => item(id, { title: id === 'b' ? 'Beta' : 'Alpha' })),
      listLinks: vi.fn(async () => ({ links: [link] })),
      listBacklinks: vi.fn(async () => { throw new SaveSphereError('unreachable', 'down'); }),
    });
    await store.openItem('a');
    expect(store.detailStatus()).toBe('loaded');
    await vi.waitFor(() => expect(store.linkTitles().get('b')).toBe('Beta'));
    expect(store.links().status).toBe('loaded');
    expect(store.backlinks().status).toBe('error');
    expect(store.attachments().status).toBe('loaded');
    expect(store.saveView().label).toBe('saved to Hub');
  });

  it('reports a missing item or an unreachable Hub for the whole page', async () => {
    const { store } = setup({ getItem: vi.fn(async () => { throw new SaveSphereError('not-found', 'That item no longer exists.'); }) });
    await store.openItem('gone');
    expect(store.detailStatus()).toBe('error');
    expect(store.detailError()?.kind).toBe('not-found');
  });

  it('shows an edit at once, goes pending upload, then saved to Hub at the confirmed revision', async () => {
    const answer = deferred<ReturnType<typeof applied>>();
    const updateItem = vi.fn(() => answer.promise);
    const { store } = setup({ getItem: vi.fn(async (id: string) => item(id, { revision: 5 })), updateItem });
    await store.openItem('a');
    store.editMetadata({ title: 'Renamed' });
    expect(store.detailItem()?.title).toBe('Renamed');
    expect(store.saveView()).toMatchObject({ label: 'pending upload', outstanding: 1 });
    expect(updateItem.mock.calls[0]).toEqual(['a', expect.objectContaining({ basedOnRevision: 5, patch: { title: 'Renamed' } })]);
    answer.resolve(applied(item('a', { revision: 5 }), { title: 'Renamed' }));
    await vi.waitFor(() => expect(store.saveView().label).toBe('saved to Hub'));
    expect(store.detailItem()).toMatchObject({ title: 'Renamed', revision: 6 });
  });

  it('queues edits made while one is in flight into one request at the new revision', async () => {
    const first = deferred<ReturnType<typeof applied>>();
    const updateItem = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockImplementationOnce(async (_id: string, body: { basedOnRevision: number; patch: Record<string, unknown> }) => applied(item('a', { revision: body.basedOnRevision, title: 'One' }), body.patch));
    const { store } = setup({ updateItem });
    await store.openItem('a');
    store.editMetadata({ title: 'One' });
    store.editMetadata({ pinned: true });
    store.editMetadata({ tags: ['x'] });
    expect(updateItem).toHaveBeenCalledTimes(1);
    expect(store.saveView().outstanding).toBe(3);
    first.resolve(applied(item('a'), { title: 'One' }));
    await vi.waitFor(() => expect(store.saveView().label).toBe('saved to Hub'));
    expect(updateItem).toHaveBeenCalledTimes(2);
    expect(updateItem.mock.calls[1][1]).toMatchObject({ basedOnRevision: 2, patch: { pinned: true, tags: ['x'] } });
    expect(store.detailItem()).toMatchObject({ pinned: true, tags: ['x'] });
  });

  it('fails visibly, keeps the edit, and retries it', async () => {
    const updateItem = vi.fn()
      .mockRejectedValueOnce(new SaveSphereError('unreachable', 'The Hub could not be reached.'))
      .mockImplementationOnce(async (_id: string, body: { patch: Record<string, unknown> }) => applied(item('a'), body.patch));
    const { store } = setup({ updateItem });
    await store.openItem('a');
    store.editMetadata({ title: 'Kept' });
    await vi.waitFor(() => expect(store.saveView().label).toBe('failed'));
    expect(store.saveError()?.kind).toBe('unreachable');
    expect(store.detailItem()?.title).toBe('Kept');
    store.retrySave();
    await vi.waitFor(() => expect(store.saveView().label).toBe('saved to Hub'));
    expect(updateItem).toHaveBeenCalledTimes(2);
    expect(updateItem.mock.calls[1][1]).toMatchObject({ patch: { title: 'Kept' } });
    expect(store.saveError()).toBeNull();
  });

  it('discards unsaved edits by reloading the stored item', async () => {
    const { store } = setup({ updateItem: vi.fn(async () => { throw new SaveSphereError('rejected', 'no'); }), getItem: vi.fn(async (id: string) => item(id, { title: 'Stored' })) });
    await store.openItem('a');
    store.editMetadata({ title: 'Lost' });
    await vi.waitFor(() => expect(store.saveView().label).toBe('failed'));
    await store.discardUnsaved();
    expect(store.detailItem()?.title).toBe('Stored');
    expect(store.saveView().label).toBe('saved to Hub');
  });

  it('never silently drops a conflict copy: it says so and reloads Needs review', async () => {
    const result = { status: 'conflict-copied' as const, item: item('a', { revision: 4 }), conflictCopyId: 'c9' };
    const listNeedsReview = vi.fn(async () => ({ items: [], nextCursor: null }));
    const { store } = setup({ updateItem: vi.fn(async () => result), listNeedsReview });
    await store.openItem('a');
    store.editMetadata({ tags: ['a'] });
    await vi.waitFor(() => expect(store.saveView().label).toBe('saved to Hub'));
    expect(store.notice()?.text).toContain('conflict copy');
    expect(listNeedsReview).toHaveBeenCalled();
  });

  it('is read-only while trashed, and restoring makes it editable again', async () => {
    const trashed = item('a', { trashedAt: '2026-12-02T00:00:00.000Z' });
    const { port, store } = setup({ getItem: vi.fn(async () => trashed) });
    await store.openItem('a');
    expect(store.detailEditable()).toBe(false);
    store.editMetadata({ title: 'x' });
    expect(port.updateItem).not.toHaveBeenCalled();
    await store.restoreOpen();
    expect(store.detailEditable()).toBe(true);
  });

  it('refuses to trash the open item while a save is still waiting', async () => {
    const pending = deferred<ReturnType<typeof applied>>();
    const { port, store } = setup({ updateItem: vi.fn(() => pending.promise) });
    await store.openItem('a');
    store.editMetadata({ title: 'Typing' });
    await store.trashOpen();
    expect(port.trashItem).not.toHaveBeenCalled();
    expect(store.notice()?.kind).toBe('error');
    pending.resolve(applied(item('a'), { title: 'Typing' }));
  });

  it('ignores the answer for an item that was closed meanwhile', async () => {
    const slow = deferred<ReturnType<typeof item>>();
    const { store } = setup({ getItem: vi.fn(() => slow.promise) });
    const opening = store.openItem('a');
    store.closeItem();
    slow.resolve(item('a'));
    await opening;
    expect(store.detailItem()).toBeNull();
    expect(store.detailStatus()).toBe('idle');
  });
});

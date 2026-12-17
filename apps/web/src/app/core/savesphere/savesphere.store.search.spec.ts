import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SaveSphereError } from './savesphere.port';
import { SaveSphereStore } from './savesphere.store';
import { SAVESPHERE } from './savesphere.token';
import { attachment, createFakeSaveSpherePort, hit, item } from './testing/fake-savesphere-port';

const setup = (overrides: Parameters<typeof createFakeSaveSpherePort>[0] = {}) => {
  TestBed.resetTestingModule();
  const port = createFakeSaveSpherePort(overrides);
  TestBed.configureTestingModule({ providers: [{ provide: SAVESPHERE, useValue: port }] });
  return { port, store: TestBed.inject(SaveSphereStore) };
};

const file = (name = 'report.pdf', size = 100): File => ({ name, size, type: 'application/pdf' }) as unknown as File;
const flush = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

describe('SaveSphereStore search (Milestone 872, chunk B)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('asks the Hub after the pause, once, with the filters mapped', async () => {
    const { port, store } = setup({ search: vi.fn(async () => ({ results: [hit(item('a'))], nextOffset: 20 })) });
    store.setFilters({ tag: 'x' });
    store.setSearchText('b');
    store.setSearchText('bu');
    store.setSearchText('  budget ');
    expect(port.search).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300);
    expect(port.search).toHaveBeenCalledTimes(1);
    expect(port.search).toHaveBeenCalledWith('budget', { limit: 20, archived: false, tag: 'x' });
    expect(store.searchStatus()).toBe('loaded');
    expect(store.searchHits().map((h) => h.item.id)).toEqual(['a']);
    expect(store.canLoadMoreSearch()).toBe(true);
    expect(store.searching()).toBe(true);
  });

  it('goes back to the plain list for an empty or blank box and drops pending and stale work', async () => {
    let resolve!: (page: { results: never[]; nextOffset: null }) => void;
    const { port, store } = setup({ search: vi.fn(() => new Promise((r) => { resolve = r as typeof resolve; })) });
    store.setSearchText('slow');
    await vi.advanceTimersByTimeAsync(300);
    expect(store.searchStatus()).toBe('loading');
    store.setSearchText('   ');
    expect(store.searching()).toBe(false);
    expect(store.searchStatus()).toBe('idle');
    resolve({ results: [], nextOffset: null });
    await flush();
    expect(store.searchStatus()).toBe('idle');
    store.setSearchText('quick');
    store.clearSearch();
    await vi.advanceTimersByTimeAsync(300);
    expect(port.search).toHaveBeenCalledTimes(1);
    expect(store.searchText()).toBe('');
  });

  it('keeps only the latest answer when queries overlap', async () => {
    const resolvers: ((page: { results: ReturnType<typeof hit>[]; nextOffset: null }) => void)[] = [];
    const { store } = setup({ search: vi.fn(() => new Promise((r) => { resolvers.push(r as (typeof resolvers)[number]); })) });
    store.setSearchText('one');
    await vi.advanceTimersByTimeAsync(300);
    store.setSearchText('two');
    await vi.advanceTimersByTimeAsync(300);
    resolvers[1]({ results: [hit(item('two'))], nextOffset: null });
    await flush();
    resolvers[0]({ results: [hit(item('one'))], nextOffset: null });
    await flush();
    expect(store.searchHits().map((h) => h.item.id)).toEqual(['two']);
  });

  it('runs at once on Enter and re-asks when a filter or the date range changes', async () => {
    const { port, store } = setup();
    store.setSearchText('budget');
    store.searchNow();
    await flush();
    expect(port.search).toHaveBeenCalledTimes(1);
    store.setFilters({ type: 'file' });
    await flush();
    expect(port.search).toHaveBeenLastCalledWith('budget', { limit: 20, archived: false, type: 'file' });
    store.setSearchRange({ from: '2026-12-01' });
    await flush();
    expect(port.search).toHaveBeenCalledTimes(3);
    expect((vi.mocked(port.search).mock.calls[2][1] as { dateField?: string }).dateField).toBe('updated');
  });

  it('does not ask the Hub for an invalid date range and shows the sentence instead', async () => {
    const { port, store } = setup({ search: vi.fn(async () => ({ results: [hit(item('a'))], nextOffset: null })) });
    store.setSearchText('budget');
    store.searchNow();
    await flush();
    store.setSearchRange({ from: '2026-12-05', to: '2026-12-01' });
    await flush();
    expect(port.search).toHaveBeenCalledTimes(1);
    expect(store.searchDateError()).toBe('The start date is after the end date.');
    expect(store.searchHits()).toEqual([]);
    expect(store.searchStatus()).toBe('idle');
  });

  it('pages by offset, without repeating an item, and keeps the results when a page fails', async () => {
    const pages = [
      { results: [hit(item('a')), hit(item('b'))], nextOffset: 2 },
      { results: [hit(item('b')), hit(item('c'))], nextOffset: null },
    ];
    const { port, store } = setup({ search: vi.fn(async () => pages.shift() as never) });
    store.setSearchText('budget');
    store.searchNow();
    await flush();
    await store.loadMoreSearch();
    expect(port.search).toHaveBeenLastCalledWith('budget', { limit: 20, archived: false, offset: 2 });
    expect(store.searchHits().map((h) => h.item.id)).toEqual(['a', 'b', 'c']);
    expect(store.canLoadMoreSearch()).toBe(false);

    const failing = setup({ search: vi.fn().mockResolvedValueOnce({ results: [hit(item('a'))], nextOffset: 1 }).mockRejectedValueOnce(new SaveSphereError('unreachable', 'down')) });
    const store2 = failing.store;
    store2.setSearchText('x');
    store2.searchNow();
    await flush();
    await store2.loadMoreSearch();
    expect(store2.searchMoreError()?.message).toBe('down');
    expect(store2.searchHits()).toHaveLength(1);
    expect(store2.canLoadMoreSearch()).toBe(true);
  });

  it('reports a Hub that cannot be reached as an error state with no results', async () => {
    const { store } = setup({ search: vi.fn(async () => { throw new SaveSphereError('unreachable', 'The Hub could not be reached.'); }) });
    store.setSearchText('budget');
    store.searchNow();
    await flush();
    expect(store.searchStatus()).toBe('error');
    expect(store.searchError()?.kind).toBe('unreachable');
    expect(store.searchHits()).toEqual([]);
  });

  it('never puts the query anywhere but the Hub request', async () => {
    const spies = [vi.spyOn(console, 'log'), vi.spyOn(console, 'info'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error'), vi.spyOn(console, 'debug')];
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const { store } = setup();
    store.setSearchText('secret-query-text');
    store.searchNow();
    await flush();
    expect(setItem).not.toHaveBeenCalled();
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    expect(globalThis.location.href).not.toContain('secret-query-text');
    vi.restoreAllMocks();
  });

  it('keeps the Hub\'s result header, sends the keyword choice and searches again when the mode changes (Milestone 1029)', async () => {
    const header = { mode: 'fts' as const, degraded: 'no-model' as const, ftsHits: 1, vectorHits: 0, vectorCoverage: null, timingMs: { fts: 1, embed: 0, vector: 0, total: 1 } };
    const { port, store } = setup({ search: vi.fn(async () => ({ results: [hit(item('a'))], nextOffset: null, header })) });
    store.setSearchText('budget');
    await vi.advanceTimersByTimeAsync(300);
    expect(store.searchMode()).toBe('hybrid');
    expect(store.searchHeader()).toEqual(header);
    expect(port.search).toHaveBeenLastCalledWith('budget', { limit: 20, archived: false });
    store.setSearchMode('keyword');
    await flush();
    expect(port.search).toHaveBeenCalledTimes(2);
    expect(port.search).toHaveBeenLastCalledWith('budget', { limit: 20, archived: false, mode: 'fts' });
    store.setSearchMode('keyword');
    await flush();
    expect(port.search).toHaveBeenCalledTimes(2);
    store.clearSearch();
    expect(store.searchHeader()).toBeNull();
  });
});

describe('SaveSphereStore attachments and uploads (Milestone 872, chunk B)', () => {
  const open = async (overrides: Parameters<typeof createFakeSaveSpherePort>[0] = {}, id = 'a', type: 'note' | 'file' = 'note') => {
    const made = setup({ getItem: vi.fn(async (itemId: string) => item(itemId, { type })), ...overrides });
    await made.store.openItem(id);
    await flush();
    return made;
  };

  it('uploads, then adopts the finished upload as an attachment and lists it', async () => {
    const { port, store } = await open();
    store.uploadAttachment(file('a.png', 10));
    await flush();
    expect(port.uploadFile).toHaveBeenCalledTimes(1);
    expect(port.addAttachment).toHaveBeenCalledWith('a', { uploadId: 'up-1' });
    expect(store.uploads()).toHaveLength(1);
    expect(store.uploads()[0]).toMatchObject({ phase: 'done', uploadId: 'up-1', receivedBytes: 10 });
    expect(store.attachments().data.map((x) => x.id)).toEqual(['att-new']);
    expect(store.notice()).toEqual({ kind: 'info', text: 'Added upload.png.' });
  });

  it('refuses an empty file, a trashed item and a file item before any request', async () => {
    const { port, store } = await open();
    store.uploadAttachment(file('empty.txt', 0));
    expect(store.notice()?.text).toContain('is empty');
    expect(port.uploadFile).not.toHaveBeenCalled();
    const trashed = await open({ getItem: vi.fn(async (id: string) => item(id, { trashedAt: '2026-12-02T00:00:00.000Z' })) });
    trashed.store.uploadAttachment(file());
    expect(trashed.store.notice()?.text).toContain('Restore this item');
    expect(trashed.port.uploadFile).not.toHaveBeenCalled();
  });

  it('refuses a second file on a file item', async () => {
    const { port, store } = await open({}, 'f1', 'file');
    store.uploadAttachment(file());
    expect(store.notice()?.text).toBe('A file item holds only its own file.');
    expect(port.uploadFile).not.toHaveBeenCalled();
  });

  it('fails resumably on a dropped network and Retry resumes the Hub session', async () => {
    let attempt = 0;
    const uploadFile = vi.fn(async (f: File, o?: { uploadId?: string; onSession?: (id: string) => void; onProgress?: (p: { receivedBytes: number; totalBytes: number }) => void }) => {
      attempt++;
      o?.onSession?.('up-7');
      if (attempt === 1) {
        o?.onProgress?.({ receivedBytes: 40, totalBytes: f.size });
        throw new SaveSphereError('unreachable', 'The Hub could not be reached. Nothing was changed. Check that it is running, then retry.');
      }
      return { uploadId: o?.uploadId ?? 'wrong', sha256: 'a'.repeat(64), size: f.size };
    });
    const { store } = await open({ uploadFile });
    store.uploadAttachment(file('a.png', 100));
    await flush();
    const failed = store.uploads()[0];
    expect(failed).toMatchObject({ phase: 'failed', resumable: true, uploadId: 'up-7', receivedBytes: 40 });
    expect(store.notice()?.kind).toBe('error');
    store.retryUpload(failed.key);
    await flush();
    expect(uploadFile.mock.calls[1][1]).toMatchObject({ uploadId: 'up-7' });
    expect(store.uploads()[0].phase).toBe('done');
  });

  it('starts over after a refusal, and a refused attach is a failed job with the Hub sentence', async () => {
    const addAttachment = vi.fn().mockRejectedValueOnce(Object.assign(new Error('Hub words'), { name: 'HubApiError', status: 400, code: 'invalid-request', reason: 'invalid' })).mockResolvedValue(undefined as never);
    const { port, store } = await open({ addAttachment });
    store.uploadAttachment(file('a.png', 100));
    await flush();
    expect(store.uploads()[0]).toMatchObject({ phase: 'failed', resumable: false, error: 'Hub words' });
    store.retryUpload(store.uploads()[0].key);
    await flush();
    expect(port.uploadFile).toHaveBeenCalledTimes(2);
    expect((vi.mocked(port.uploadFile).mock.calls[1][1] as { uploadId?: string }).uploadId).toBeUndefined();
  });

  it('cancels a running upload: aborts the transfer, abandons the Hub session and lets nothing attach', async () => {
    let signal: AbortSignal | undefined;
    const uploadFile = vi.fn((_f: File, o?: { signal?: AbortSignal; onSession?: (id: string) => void }) => new Promise<never>((_resolve, reject) => {
      signal = o?.signal;
      o?.onSession?.('up-3');
      o?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('The upload was cancelled.'), { name: 'AbortError' })));
    }));
    const { port, store } = await open({ uploadFile });
    store.uploadAttachment(file('big.bin', 100));
    await flush();
    store.cancelUpload(store.uploads()[0].key);
    await flush();
    expect(signal?.aborted).toBe(true);
    expect(port.abortUpload).toHaveBeenCalledWith('up-3');
    expect(port.addAttachment).not.toHaveBeenCalled();
    expect(store.uploads()[0].phase).toBe('cancelled');
    store.dismissUpload(store.uploads()[0].key);
    expect(store.uploads()).toEqual([]);
  });

  it('creates a File item from a file and shows it in the list', async () => {
    const { port, store } = setup({ createItem: vi.fn(async () => item('new1', { type: 'file', title: 'report.pdf' })) });
    store.createFileItem(file('report.pdf', 100));
    await flush();
    expect(port.createItem).toHaveBeenCalledWith({ type: 'file', file: { uploadId: 'up-1' } });
    expect(store.uploads()[0]).toMatchObject({ phase: 'done', resultItemId: 'new1' });
    expect(port.listItems).toHaveBeenCalled();
  });

  it('trashes and restores an attachment in place, and will not trash an original', async () => {
    const list = [attachment('x'), attachment('o', { role: 'original' })];
    const { port, store } = await open({ listAttachments: vi.fn(async () => ({ attachments: list })) });
    await store.trashAttachment(list[0]);
    expect(port.trashAttachment).toHaveBeenCalledWith('a', 'x');
    expect(store.attachments().data.find((x) => x.id === 'x')?.trashedAt).not.toBeNull();
    await store.restoreAttachment(store.attachments().data.find((x) => x.id === 'x')!);
    expect(store.attachments().data.find((x) => x.id === 'x')?.trashedAt).toBeNull();
    await store.trashAttachment(list[1]);
    expect(port.trashAttachment).toHaveBeenCalledTimes(1);
    expect(store.notice()?.text).toContain('goes to the trash with its item');
  });

  it('shows the Hub failure of a trash as a fixed notice and leaves the list alone', async () => {
    const list = [attachment('x')];
    const { store } = await open({
      listAttachments: vi.fn(async () => ({ attachments: list })),
      trashAttachment: vi.fn(async () => { throw new SaveSphereError('unreachable', 'The Hub could not be reached.'); }),
    });
    await store.trashAttachment(list[0]);
    expect(store.notice()).toEqual({ kind: 'error', text: 'The Hub could not be reached.' });
    expect(store.attachments().data[0].trashedAt).toBeNull();
  });
});

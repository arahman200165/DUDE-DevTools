import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { SaveSphereError } from './savesphere.port';
import { SaveSphereStore } from './savesphere.store';
import { SAVESPHERE } from './savesphere.token';
import { createFakeSaveSpherePort, historySettings, item, version } from './testing/fake-savesphere-port';

const setup = (overrides: Parameters<typeof createFakeSaveSpherePort>[0] = {}) => {
  TestBed.resetTestingModule();
  const port = createFakeSaveSpherePort(overrides);
  TestBed.configureTestingModule({ providers: [{ provide: SAVESPHERE, useValue: port }] });
  return { port, store: TestBed.inject(SaveSphereStore) };
};

const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

const versions = [
  version('doc.c', { createdAt: '2026-12-06T14:00:00.000Z' }),
  version('doc.b', { createdAt: '2026-12-05T10:00:00.000Z' }),
  version('meta.2', { createdAt: '2026-12-04T10:00:00.000Z' }),
  version('doc.a', { createdAt: '2026-12-01T10:00:00.000Z' }),
];
const page = (list = versions, nextCursor: string | null = null) => async (itemId: string) => ({ itemId, versions: list, nextCursor });

const opened = async (overrides: Parameters<typeof createFakeSaveSpherePort>[0] = {}) => {
  const ctx = setup({ history: vi.fn(page()), ...overrides });
  await ctx.store.openItem('a');
  await ctx.store.loadHistory();
  return ctx;
};

describe('SaveSphereStore history (Milestone 873, chunk B)', () => {
  it('is Hub-live only and does not load with the item', async () => {
    const { port, store } = setup();
    expect(store.historyAvailable).toBe(true);
    await store.openItem('a');
    expect(port.history).not.toHaveBeenCalled();
    expect(store.historyStatus()).toBe('idle');
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: SAVESPHERE, useValue: createFakeSaveSpherePort({ kind: 'desktop', available: true, capabilities: { history: false, purge: false, markReviewed: false, vault: false } }) }] });
    expect(TestBed.inject(SaveSphereStore).historyAvailable).toBe(false);
  });

  it('lists the versions of the open item and pages further ones in without duplicates', async () => {
    const history = vi.fn(async (itemId: string, p?: { cursor?: string }) =>
      p?.cursor === undefined ? { itemId, versions: versions.slice(0, 2), nextCursor: 'c1' } : { itemId, versions: versions.slice(1), nextCursor: null });
    const { store } = await opened({ history });
    expect(history).toHaveBeenCalledWith('a', { limit: 50 });
    expect(store.historyStatus()).toBe('loaded');
    expect(store.historyVersions().map((v) => v.id)).toEqual(['doc.c', 'doc.b']);
    expect(store.canLoadMoreHistory()).toBe(true);
    await store.loadMoreHistory();
    expect(history).toHaveBeenLastCalledWith('a', { limit: 50, cursor: 'c1' });
    expect(store.historyVersions().map((v) => v.id)).toEqual(['doc.c', 'doc.b', 'meta.2', 'doc.a']);
    expect(store.canLoadMoreHistory()).toBe(false);
  });

  it('saves the open note under a name, reloads the list, and keeps quiet for a blank name', async () => {
    const { port, store } = await opened();
    await expect(store.nameCurrentVersion('   ')).resolves.toBe(false);
    expect(port.nameVersion).not.toHaveBeenCalled();
    await expect(store.nameCurrentVersion(' Draft one ')).resolves.toBe(true);
    expect(port.nameVersion).toHaveBeenCalledWith('a', 'Draft one');
    expect(port.history).toHaveBeenCalledTimes(2);
    expect(store.historyNotice()?.kind).toBe('info');
  });

  it('reports a failed list with the sentence of its kind and recovers on a retry', async () => {
    const history = vi.fn().mockRejectedValueOnce(new SaveSphereError('unreachable', 'down')).mockImplementation(page());
    const { store } = setup({ history });
    await store.openItem('a');
    await store.loadHistory();
    expect(store.historyStatus()).toBe('error');
    expect(store.historyError()?.kind).toBe('unreachable');
    await store.loadHistory();
    expect(store.historyStatus()).toBe('loaded');
    expect(store.historyError()).toBeNull();
  });

  it('drops a list answer that arrives after another item was opened', async () => {
    const slow = deferred<{ itemId: string; versions: typeof versions; nextCursor: null }>();
    const { store } = setup({ history: vi.fn(() => slow.promise) });
    await store.openItem('a');
    const loading = store.loadHistory();
    await store.openItem('b');
    slow.resolve({ itemId: 'a', versions, nextCursor: null });
    await loading;
    expect(store.historyVersions()).toEqual([]);
    expect(store.historyStatus()).toBe('idle');
  });

  it('keeps only the latest list answer when refreshes overlap', async () => {
    const first = deferred<{ itemId: string; versions: typeof versions; nextCursor: null }>();
    const history = vi.fn().mockReturnValueOnce(first.promise).mockImplementationOnce(page(versions.slice(0, 1)));
    const { store } = setup({ history });
    await store.openItem('a');
    const stale = store.loadHistory();
    await store.loadHistory();
    first.resolve({ itemId: 'a', versions, nextCursor: null });
    await stale;
    expect(store.historyVersions().map((v) => v.id)).toEqual(['doc.c']);
  });

  it('compares one pick with the current state and two older to newer', async () => {
    const { port, store } = await opened();
    store.toggleHistoryVersion('doc.b');
    await flush();
    expect(port.compareVersions).toHaveBeenLastCalledWith('a', 'doc.b', 'current');
    expect(store.compareStatus()).toBe('loaded');
    expect(store.comparison()).toMatchObject({ added: 1, removed: 1 });
    store.toggleHistoryVersion('doc.c');
    await flush();
    expect(port.compareVersions).toHaveBeenLastCalledWith('a', 'doc.b', 'doc.c');
    store.clearHistorySelection();
    await flush();
    expect(store.comparison()).toBeNull();
    expect(store.compareStatus()).toBe('idle');
  });

  it('shows the failure of a compare and never an older answer over a newer pick', async () => {
    const slow = deferred<never>();
    const compareVersions = vi.fn().mockReturnValueOnce(slow.promise).mockRejectedValueOnce(new SaveSphereError('rejected', 'Compare refused'));
    const { store } = await opened({ compareVersions });
    store.toggleHistoryVersion('doc.b');
    store.toggleHistoryVersion('doc.b');
    store.toggleHistoryVersion('doc.a');
    await flush();
    expect(store.compareStatus()).toBe('error');
    expect(store.compareError()?.message).toBe('Compare refused');
    slow.resolve({ itemId: 'a', lines: [], added: 9, removed: 9, approximate: false, from: {}, to: {} } as never);
    await flush();
    expect(store.comparison()).toBeNull();
    expect(store.compareStatus()).toBe('error');
  });

  it('restores a document version, says so, clears the picks and re-reads the item and the list', async () => {
    const getItem = vi.fn(async (id: string) => item(id, { revision: 7, updatedAt: '2026-12-06T16:00:00.000Z' }));
    const history = vi.fn(page());
    const { port, store } = await opened({ getItem, history });
    store.toggleHistoryVersion('doc.b');
    await flush();
    getItem.mockClear();
    history.mockClear();
    await store.restoreHistoryVersion('doc.b');
    expect(port.restoreVersion).toHaveBeenCalledWith('a', 'doc.b');
    expect(store.historyNotice()).toMatchObject({ kind: 'info' });
    expect(store.historyNotice()?.text).toContain('pre-restore version');
    expect(getItem).toHaveBeenCalledWith('a');
    expect(history).toHaveBeenCalledTimes(1);
    expect(store.detailItem()?.revision).toBe(7);
    expect(store.historySelection()).toEqual([]);
    expect(store.restoring()).toBeNull();
  });

  it('says nothing changed and does not re-read when the Hub changed nothing', async () => {
    const restoreVersion = vi.fn(async (itemId: string, versionId: string) => ({ itemId, restoredVersionId: versionId, preRestoreVersionId: null, changed: false, seq: 3 }));
    const getItem = vi.fn(async (id: string) => item(id));
    const { store } = await opened({ restoreVersion, getItem });
    getItem.mockClear();
    await store.restoreHistoryVersion('doc.b');
    expect(store.historyNotice()?.text).toBe('Nothing changed: the item already matches that version.');
    expect(getItem).not.toHaveBeenCalled();
  });

  it('shows a failed restore and leaves the list as it was', async () => {
    const restoreVersion = vi.fn().mockRejectedValue(new SaveSphereError('conflict', 'The item changed somewhere else, so this change was not applied. Reload it and try again.'));
    const { store } = await opened({ restoreVersion });
    await store.restoreHistoryVersion('doc.b');
    expect(store.historyNotice()).toMatchObject({ kind: 'error' });
    expect(store.historyVersions()).toHaveLength(4);
    expect(store.restoring()).toBeNull();
  });

  it('is read-only for a trashed item: no request, and a sentence', async () => {
    const { port, store } = await opened({ getItem: vi.fn(async (id: string) => item(id, { trashedAt: '2026-12-02T10:00:00.000Z' })) });
    await store.restoreHistoryVersion('doc.b');
    expect(port.restoreVersion).not.toHaveBeenCalled();
    expect(store.historyNotice()?.text).toContain('from the trash');
    expect(store.historyStatus()).toBe('loaded');
  });

  it('refuses a metadata restore while title edits are on their way, and allows a document restore', async () => {
    const gate = deferred<ReturnType<typeof item> extends infer I ? { status: 'applied'; item: I } : never>();
    const { port, store } = await opened({ updateItem: vi.fn(() => gate.promise) });
    store.editMetadata({ title: 'New' });
    await store.restoreHistoryVersion('meta.2');
    expect(port.restoreVersion).not.toHaveBeenCalled();
    expect(store.historyNotice()?.text).toContain('Wait for the save');
    await store.restoreHistoryVersion('doc.b');
    expect(port.restoreVersion).toHaveBeenCalledWith('a', 'doc.b');
  });

  it('ignores a restore for a version that is not listed and a second restore while one runs', async () => {
    const slow = deferred<{ itemId: string; restoredVersionId: string; preRestoreVersionId: null; changed: boolean; seq: null }>();
    const { port, store } = await opened({ restoreVersion: vi.fn(() => slow.promise) });
    await store.restoreHistoryVersion('doc.zzz');
    expect(port.restoreVersion).not.toHaveBeenCalled();
    const first = store.restoreHistoryVersion('doc.b');
    expect(store.restoring()).toBe('doc.b');
    await store.restoreHistoryVersion('doc.a');
    expect(port.restoreVersion).toHaveBeenCalledTimes(1);
    slow.resolve({ itemId: 'a', restoredVersionId: 'doc.b', preRestoreVersionId: null, changed: false, seq: null });
    await first;
    expect(store.restoring()).toBeNull();
  });

  it('does not announce or refresh a restore that finishes after another item was opened', async () => {
    const slow = deferred<{ itemId: string; restoredVersionId: string; preRestoreVersionId: string; changed: boolean; seq: number }>();
    const getItem = vi.fn(async (id: string) => item(id));
    const { store } = await opened({ restoreVersion: vi.fn(() => slow.promise), getItem });
    const pending = store.restoreHistoryVersion('doc.b');
    await store.openItem('b');
    getItem.mockClear();
    slow.resolve({ itemId: 'a', restoredVersionId: 'doc.b', preRestoreVersionId: 'doc.pre', changed: true, seq: 4 });
    await pending;
    expect(store.historyNotice()).toBeNull();
    expect(getItem).not.toHaveBeenCalled();
    expect(store.detailItem()?.id).toBe('b');
  });

  it('forgets everything about the history when another item is opened', async () => {
    const { store } = await opened();
    store.toggleHistoryVersion('doc.b');
    await flush();
    await store.openItem('b');
    expect(store.historyVersions()).toEqual([]);
    expect(store.historySelection()).toEqual([]);
    expect(store.comparison()).toBeNull();
    expect(store.historyStatus()).toBe('idle');
  });

  describe('settings', () => {
    it('loads the tiers with their floors and saves valid days', async () => {
      const { port, store } = setup();
      await store.loadHistorySettings();
      expect(store.historySettings().data?.limits.keepAllDays.min).toBe(14);
      await expect(store.saveHistorySettings({ keepAllDays: '30', dailyUntilDays: '200' })).resolves.toBeNull();
      expect(port.setHistorySettings).toHaveBeenCalledWith({ keepAllDays: 30, dailyUntilDays: 200 });
      expect(store.historySettings().data?.tiers).toEqual({ keepAllDays: 30, dailyUntilDays: 200 });
      expect(store.historyNotice()?.text).toContain('thinned');
    });

    it('checks the floors before asking the Hub, and shows the Hub sentence when it refuses anyway', async () => {
      const refusal = new SaveSphereError('rejected', 'dailyUntilDays must be at least 30 days after keepAllDays');
      const { port, store } = setup({ setHistorySettings: vi.fn().mockRejectedValue(refusal) });
      await store.loadHistorySettings();
      await expect(store.saveHistorySettings({ keepAllDays: '7', dailyUntilDays: '365' })).resolves.toBe('Keep every version must be 14 to 3650 days.');
      expect(port.setHistorySettings).not.toHaveBeenCalled();
      await expect(store.saveHistorySettings({ keepAllDays: '90', dailyUntilDays: '365' })).resolves.toBe('dailyUntilDays must be at least 30 days after keepAllDays');
      expect(store.historySettings().saving).toBe(false);
      expect(store.historySettings().data).toEqual(historySettings());
    });

    it('reports a failed load and does nothing before the settings are known', async () => {
      const { port, store } = setup({ getHistorySettings: vi.fn().mockRejectedValue(new SaveSphereError('unreachable', 'down')) });
      await expect(store.saveHistorySettings({ keepAllDays: '30', dailyUntilDays: '200' })).resolves.toBeNull();
      expect(port.setHistorySettings).not.toHaveBeenCalled();
      await store.loadHistorySettings();
      expect(store.historySettings()).toMatchObject({ status: 'error', error: { kind: 'unreachable' } });
    });
  });
});

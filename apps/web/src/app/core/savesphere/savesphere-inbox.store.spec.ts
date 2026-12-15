import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@angular/core';
import { CAPTURE_QUEUE_VIEW } from './savesphere-capture-queue';
import { SaveSphereInboxStore } from './savesphere-inbox.store';
import { SaveSphereError } from './savesphere.port';
import { SAVESPHERE } from './savesphere.token';
import { bulk, createFakeSaveSpherePort, inboxEntry, item } from './testing/fake-savesphere-port';

const entries = (...ids: string[]) => ids.map((id) => inboxEntry(item(id)));
const page = (ids: string[], nextCursor: string | null = null) => ({ entries: entries(...ids), nextCursor });

const setup = (overrides: Parameters<typeof createFakeSaveSpherePort>[0] = {}) => {
  TestBed.resetTestingModule();
  const port = createFakeSaveSpherePort(overrides);
  TestBed.configureTestingModule({ providers: [{ provide: SAVESPHERE, useValue: port }] });
  return { port, store: TestBed.inject(SaveSphereInboxStore) };
};

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
};

describe('SaveSphereInboxStore (Milestone 899)', () => {
  afterEach(() => vi.useRealTimers());

  describe('availability', () => {
    it('is unavailable (and never calls the Hub) on a host without the inbox capability', async () => {
      const { port, store } = setup({ capabilities: { history: false, purge: false, markReviewed: false, vault: false, inbox: false } });
      expect(store.available).toBe(false);
      await store.load();
      await store.refreshCount();
      expect(await store.triage(['a'], 'done')).toBe(false);
      expect(port.inboxList).not.toHaveBeenCalled();
      expect(port.inboxCount).not.toHaveBeenCalled();
      expect(port.inboxTriage).not.toHaveBeenCalled();
    });

    it('has an empty capture queue by default and takes the PWA queue from the token', () => {
      expect(setup().store.captureQueue.entries()).toEqual([]);
      TestBed.resetTestingModule();
      const entriesSignal = signal([{ key: 'k', label: 'Note', kind: 'Text', state: 'locally-saved' as const, capturedAt: '2026-12-08T10:00:00.000Z', attempts: 0, reason: null }]);
      TestBed.configureTestingModule({ providers: [{ provide: SAVESPHERE, useValue: createFakeSaveSpherePort() }, { provide: CAPTURE_QUEUE_VIEW, useValue: { entries: entriesSignal } }] });
      expect(TestBed.inject(SaveSphereInboxStore).captureQueue.entries()).toHaveLength(1);
    });
  });

  describe('loading', () => {
    it('loads the first page with the default query and pages with the cursor', async () => {
      const { port, store } = setup({ inboxList: vi.fn(async (options?: { cursor?: string }) => (options?.cursor === undefined ? page(['a', 'b'], 'c1') : page(['b', 'c']))) });
      await store.load();
      expect(port.inboxList).toHaveBeenCalledWith({ tab: 'all', snoozed: 'hide', limit: 50 });
      expect(store.status()).toBe('loaded');
      expect(store.ids()).toEqual(['a', 'b']);
      expect(store.hasMore()).toBe(true);
      await store.loadMore();
      // An id already shown is not added twice.
      expect(store.ids()).toEqual(['a', 'b', 'c']);
      expect(store.hasMore()).toBe(false);
    });

    it('says an unreachable Hub with Retry state, and keeps the rows on a failed quiet refresh', async () => {
      const { port, store } = setup();
      vi.mocked(port.inboxList).mockRejectedValueOnce(new TypeError('Failed to fetch'));
      await store.load();
      expect(store.status()).toBe('error');
      expect(store.error()?.kind).toBe('unreachable');
      vi.mocked(port.inboxList).mockResolvedValueOnce(page(['a']));
      await store.load();
      expect(store.status()).toBe('loaded');
      vi.mocked(port.inboxList).mockRejectedValueOnce(new TypeError('Failed to fetch'));
      await store.load(true);
      expect(store.status()).toBe('loaded');
      expect(store.ids()).toEqual(['a']);
    });

    it('keeps a failed "Load more" retryable without losing the rows', async () => {
      const { port, store } = setup({ inboxList: vi.fn(async () => page(['a'], 'c1')) });
      await store.load();
      vi.mocked(port.inboxList).mockRejectedValueOnce(new TypeError('Failed to fetch'));
      await store.loadMore();
      expect(store.moreStatus()).toBe('error');
      expect(store.ids()).toEqual(['a']);
      expect(store.hasMore()).toBe(true);
    });

    it('drops a superseded answer when the filters changed meanwhile', async () => {
      const slow = deferred<ReturnType<typeof page>>();
      const { port, store } = setup();
      vi.mocked(port.inboxList).mockReturnValueOnce(slow.promise).mockResolvedValueOnce(page(['fresh']));
      const first = store.load();
      store.setFilters({ tab: 'duplicates' });
      await Promise.resolve();
      slow.resolve(page(['stale']));
      await first;
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(store.ids()).toEqual(['fresh']);
      expect(port.inboxList).toHaveBeenLastCalledWith({ tab: 'duplicates', snoozed: 'hide', limit: 50 });
    });
  });

  describe('filters and selection', () => {
    it('reloads on a filter change, clears the selection, and ignores an unchanged filter', async () => {
      const { port, store } = setup({ inboxList: vi.fn(async () => page(['a', 'b'])) });
      await store.load();
      store.toggle('a');
      expect(store.selected().size).toBe(1);
      store.setFilters({ tab: 'all' });
      expect(port.inboxList).toHaveBeenCalledTimes(1);
      store.setFilters({ snoozedOnly: true, type: 'bookmark', channel: 'gmail' });
      expect(store.selected().size).toBe(0);
      await Promise.resolve();
      expect(port.inboxList).toHaveBeenLastCalledWith({ tab: 'all', snoozed: 'only', type: 'bookmark', channel: 'gmail', limit: 50 });
    });

    it('selects all shown, up to the bulk limit, and says so', async () => {
      const ids = Array.from({ length: 205 }, (_, i) => `i${i}`);
      const { store } = setup({ inboxList: vi.fn(async () => page(ids)) });
      await store.load();
      store.selectAll();
      expect(store.selected().size).toBe(200);
      expect(store.notice()?.text).toContain('first 200');
      store.toggle('i204');
      expect(store.selected().has('i204')).toBe(false);
      expect(store.notice()?.kind).toBe('error');
      store.clearSelection();
      expect(store.selected().size).toBe(0);
    });
  });

  describe('triage', () => {
    it('removes the settled items, keeps a failed one selected, words the result and refreshes the count', async () => {
      const { port, store } = setup({
        inboxList: vi.fn(async () => page(['a', 'b', 'c'])),
        inboxTriage: vi.fn(async () => ({
          action: 'archive' as const, applied: 1, unchanged: 1, failed: 1,
          results: [{ itemId: 'a', status: 'applied' as const }, { itemId: 'b', status: 'unchanged' as const }, { itemId: 'c', status: 'failed' as const, reason: 'not-found' as const }],
        })),
      });
      await store.load();
      for (const id of ['a', 'b', 'c']) store.toggle(id);
      const ok = await store.triage(['a', 'b', 'c'], 'archive');
      expect(ok).toBe(false);
      expect(port.inboxTriage).toHaveBeenCalledWith({ itemIds: ['a', 'b', 'c'], action: 'archive' });
      expect(store.ids()).toEqual(['c']);
      expect([...store.selected()]).toEqual(['c']);
      expect(store.notice()).toEqual({ kind: 'error', text: '1 item archived; 1 item was already that way; 1 item could not be changed (the first no longer exists).' });
      expect(port.inboxCount).toHaveBeenCalled();
      expect(store.busy()).toBe(false);
    });

    it('sends a notebook for file and tags for tag, and an info notice when everything applied', async () => {
      const { port, store } = setup({ inboxList: vi.fn(async () => page(['a'])) });
      await store.load();
      expect(await store.triage(['a'], 'file', { collectionId: 'nb1' })).toBe(true);
      expect(port.inboxTriage).toHaveBeenLastCalledWith({ itemIds: ['a'], action: 'file', collectionId: 'nb1' });
      expect(store.notice()).toEqual({ kind: 'info', text: '1 item filed.' });
      await store.triage(['x'], 'tag', { tags: ['t1', 't2'] });
      expect(port.inboxTriage).toHaveBeenLastCalledWith({ itemIds: ['x'], action: 'tag', tags: ['t1', 't2'] });
    });

    it('sends 200 at a time and merges the answers', async () => {
      const ids = Array.from({ length: 450 }, (_, i) => `i${i}`);
      const { port, store } = setup({ inboxList: vi.fn(async () => page(ids.slice(0, 50))) });
      await store.load();
      await store.triage(ids, 'done');
      expect(vi.mocked(port.inboxTriage).mock.calls.map((call) => (call[0] as { itemIds: string[] }).itemIds.length)).toEqual([200, 200, 50]);
      expect(store.notice()?.text).toBe('450 items marked done.');
      expect(store.ids()).toEqual([]);
    });

    it('applies what an earlier chunk settled even when a later one fails outright, and says why', async () => {
      const ids = Array.from({ length: 250 }, (_, i) => `i${i}`);
      const inboxTriage = vi.fn()
        .mockImplementationOnce(async (body: { itemIds: string[] }) => bulk('trash', body.itemIds))
        .mockRejectedValueOnce(new TypeError('Failed to fetch'));
      const { store } = setup({ inboxList: vi.fn(async () => page(['i0', 'i201'])), inboxTriage });
      await store.load();
      expect(await store.triage(ids, 'trash')).toBe(false);
      expect(store.ids()).toEqual(['i201']);
      expect(store.notice()?.kind).toBe('error');
      expect(store.notice()?.text).toContain('200 items moved to the trash.');
      expect(store.notice()?.text).toContain('could not be reached');
    });

    it('runs one action at a time and nothing for an empty selection', async () => {
      const slow = deferred<ReturnType<typeof bulk>>();
      const { port, store } = setup({ inboxList: vi.fn(async () => page(['a'])), inboxTriage: vi.fn(() => slow.promise) });
      await store.load();
      const first = store.triage(['a'], 'done');
      expect(store.busy()).toBe(true);
      expect(await store.triage(['a'], 'archive')).toBe(false);
      expect(await store.triage([], 'done')).toBe(false);
      slow.resolve(bulk('done', ['a']));
      await first;
      expect(port.inboxTriage).toHaveBeenCalledTimes(1);
    });
  });

  describe('snooze', () => {
    it('hides the snoozed items from the default view, and brings them back from the snoozed view', async () => {
      const { port, store } = setup({ inboxList: vi.fn(async () => page(['a', 'b'])) });
      await store.load();
      await store.snooze(['a'], '2026-12-09T08:00:00.000Z');
      expect(port.inboxSnooze).toHaveBeenCalledWith({ itemIds: ['a'], until: '2026-12-09T08:00:00.000Z' });
      expect(store.ids()).toEqual(['b']);
      expect(store.notice()?.text).toBe('1 item snoozed.');

      store.setFilters({ snoozedOnly: true });
      await Promise.resolve();
      await store.load();
      await store.snooze(['a'], null);
      expect(port.inboxSnooze).toHaveBeenLastCalledWith({ itemIds: ['a'], until: null });
      expect(store.notice()?.text).toBe('1 item brought back.');
    });
  });

  describe('the count and the wake timer', () => {
    it('reads the numbers, keeps the last ones when a read fails, and asks again when the next snooze ends', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-08T12:00:00.000Z'));
      const inboxCount = vi.fn()
        .mockResolvedValueOnce({ total: 4, needsReview: 1, duplicates: 2, snoozed: 1, nextWakeAt: '2026-12-08T12:00:10.000Z' })
        .mockResolvedValueOnce({ total: 5, needsReview: 1, duplicates: 2, snoozed: 0, nextWakeAt: null });
      const { store } = setup({ inboxCount });
      await store.refreshCount();
      expect(store.count()).toMatchObject({ total: 4, snoozed: 1 });
      await vi.advanceTimersByTimeAsync(11_000);
      expect(inboxCount).toHaveBeenCalledTimes(2);
      expect(store.count().total).toBe(5);
      inboxCount.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      await store.refreshCount();
      expect(store.count().total).toBe(5);
    });

    it('treats a refused call as a mapped error, not a crash', async () => {
      const { store } = setup({ inboxList: vi.fn(async () => { throw new SaveSphereError('unauthorized', 'x'); }) });
      await store.load();
      expect(store.error()?.kind).toBe('unauthorized');
    });
  });
  describe('the desktop\'s own inbox (Milestone 1022, PD-261)', () => {
    const LOCAL = { history: false, purge: false, markReviewed: false, vault: false, inbox: false, inboxLocal: true };
    const subscribe = vi.fn();

    it('is available from the replica, offers Convert to task, and is not the Hub inbox', () => {
      const convert = vi.fn(async (body: { itemIds: readonly string[] }) => bulk('done', body.itemIds));
      const { store } = setup({ capabilities: LOCAL, inboxConvertToTask: convert });
      expect(store.available).toBe(true);
      expect(store.local).toBe(true);
      expect(store.canConvert).toBe(true);
      const hub = setup();
      expect(hub.store.local).toBe(false);
      expect(hub.store.canConvert).toBe(false);
      // Neither capability: unavailable, and a port that is not yet available says so (the desktop learns its status asynchronously).
      expect(setup({ capabilities: { ...LOCAL, inboxLocal: false } }).store.available).toBe(false);
      expect(setup({ capabilities: LOCAL, available: false }).store.available).toBe(false);
    });

    it('converts the selection to tasks per item, takes the settled ones out of the list and says so once', async () => {
      const convert = vi.fn(async (body: { itemIds: readonly string[] }) => ({
        action: 'done' as const, applied: 1, unchanged: 0, failed: 1,
        results: [{ itemId: body.itemIds[0] as string, status: 'applied' as const }, { itemId: body.itemIds[1] as string, status: 'failed' as const, reason: 'type-immutable' as const }],
      }));
      const { store } = setup({ capabilities: LOCAL, inboxConvertToTask: convert, inboxList: vi.fn(async () => page(['a', 'b'])) });
      await store.load();
      expect(await store.convertToTask(['a', 'b'])).toBe(false);
      expect(convert).toHaveBeenCalledWith({ itemIds: ['a', 'b'] });
      expect(store.ids()).toEqual(['b']);
      expect(store.notice()).toEqual({ kind: 'error', text: '1 item turned into tasks; 1 item could not be changed (the first cannot be changed that way (it may already be a task)).' });
    });

    it('refuses to convert where the port has no such method (Hub web) and never calls the Hub', async () => {
      const { port, store } = setup();
      expect(await store.convertToTask(['a'])).toBe(false);
      expect(port.inboxTriage).not.toHaveBeenCalled();
    });

    it('follows the replica: a sync refreshes the count and the shown rows, quietly and not while an action runs', async () => {
      vi.useFakeTimers();
      let listener: ((event: unknown) => void) | undefined;
      subscribe.mockImplementation((fn: (event: unknown) => void) => { listener = fn; return () => { listener = undefined; }; });
      const inboxList = vi.fn(async () => page(['a']));
      const inboxCount = vi.fn(async () => ({ total: 1, needsReview: 0, duplicates: 0, snoozed: 0, nextWakeAt: null as string | null }));
      const { store } = setup({ capabilities: LOCAL, inboxList, inboxCount, replica: { subscribe } });
      await store.load();
      expect(subscribe).toHaveBeenCalledTimes(1);
      await store.load();
      expect(subscribe).toHaveBeenCalledTimes(1);
      listener?.({ kind: 'status', status: {} });
      await vi.advanceTimersByTimeAsync(400);
      expect(inboxCount).not.toHaveBeenCalled();
      listener?.({ kind: 'changed', change: { source: 'sync', items: ['x'] } });
      listener?.({ kind: 'changed', change: { source: 'sync', items: ['y'] } });
      await vi.advanceTimersByTimeAsync(400);
      expect(inboxCount).toHaveBeenCalledTimes(1);
      expect(inboxList).toHaveBeenCalledTimes(3);
    });

    it('does not watch anything on Hub web', async () => {
      const replicaSubscribe = vi.fn(() => () => undefined);
      const { store } = setup({ replica: { subscribe: replicaSubscribe } });
      await store.load();
      expect(replicaSubscribe).not.toHaveBeenCalled();
    });
  });
});

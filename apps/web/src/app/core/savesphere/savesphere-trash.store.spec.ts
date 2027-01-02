import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PURGE_TOKEN_TTL_MS } from './savesphere-purge';
import { SaveSphereTrashStore } from './savesphere-trash.store';
import { SaveSphereError } from './savesphere.port';
import { SAVESPHERE } from './savesphere.token';
import { createFakeSaveSpherePort, item, purgePreview, purgeResponse, trashSummary } from './testing/fake-savesphere-port';

const setup = (overrides: Parameters<typeof createFakeSaveSpherePort>[0] = {}) => {
  TestBed.resetTestingModule();
  const port = createFakeSaveSpherePort(overrides);
  TestBed.configureTestingModule({ providers: [{ provide: SAVESPHERE, useValue: port }] });
  return { port, store: TestBed.inject(SaveSphereTrashStore) };
};

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const refused = (reason: string, kind: SaveSphereError['kind'] = 'rejected') => new SaveSphereError(kind, `fixed sentence for ${reason}`, reason);

/** A store with the eligible-set preview on screen and the owner's acknowledgement given. */
const ready = async (overrides: Parameters<typeof createFakeSaveSpherePort>[0] = {}) => {
  const ctx = setup(overrides);
  await ctx.store.startPurge({ mode: 'eligible' });
  ctx.store.setAcknowledged(true);
  return ctx;
};

describe('SaveSphereTrashStore (Milestone 874)', () => {
  afterEach(() => vi.useRealTimers());

  describe('the trash summary', () => {
    it('reads the counts and the Hub retention, and says nothing is loaded until asked', async () => {
      const { port, store } = setup({ trashSummary: vi.fn(async () => trashSummary({ trashed: 9, purgeEligible: 4, retentionDays: 21 })) });
      expect(port.trashSummary).not.toHaveBeenCalled();
      expect(store.retentionDays()).toBe(30);
      await store.loadSummary();
      expect(store.summary()).toMatchObject({ status: 'loaded', data: { trashed: 9, purgeEligible: 4 } });
      expect(store.retentionDays()).toBe(21);
    });

    it('keeps the last counts and shows a fixed sentence when the Hub cannot be reached', async () => {
      const { port, store } = setup();
      await store.loadSummary();
      vi.mocked(port.trashSummary).mockRejectedValueOnce(new TypeError('Failed to fetch'));
      await store.loadSummary();
      expect(store.summary()).toMatchObject({ status: 'error', data: { trashed: 3 }, error: { kind: 'unreachable' } });
    });

    it('drops a superseded answer', async () => {
      const first = deferred<ReturnType<typeof trashSummary>>();
      const { port, store } = setup();
      vi.mocked(port.trashSummary).mockReturnValueOnce(first.promise).mockResolvedValueOnce(trashSummary({ trashed: 7 }));
      const slow = store.loadSummary();
      await store.loadSummary();
      first.resolve(trashSummary({ trashed: 1 }));
      await slow;
      expect(store.summary().data?.trashed).toBe(7);
    });

    it('is a no-op where purge is not available', async () => {
      const { port, store } = setup({ available: false, kind: 'unavailable', capabilities: { history: false, purge: false, markReviewed: false, vault: false } });
      await store.loadSummary();
      await store.startPurge({ mode: 'eligible' });
      expect(port.trashSummary).not.toHaveBeenCalled();
      expect(port.previewPurge).not.toHaveBeenCalled();
      expect(store.purgeAvailable).toBe(false);
      expect(store.open()).toBe(false);
    });
  });

  describe('the preview', () => {
    it('previews the eligible set with no list and holds the result, deleting nothing', async () => {
      const { port, store } = setup();
      const started = store.startPurge({ mode: 'eligible' });
      expect(store.flow().phase).toBe('previewing');
      await started;
      expect(port.previewPurge).toHaveBeenCalledWith(undefined);
      expect(store.flow()).toMatchObject({ phase: 'ready', acknowledged: false, preview: { confirmToken: 'token-1' } });
      expect(store.canConfirm()).toBe(false);
      expect(port.purge).not.toHaveBeenCalled();
    });

    it('previews exactly the chosen trashed items for a row action', async () => {
      const { port, store } = setup();
      await store.startPurge({ mode: 'items', itemIds: ['a'] });
      expect(port.previewPurge).toHaveBeenCalledWith(['a']);
      expect(store.flow().selection).toEqual({ mode: 'items', itemIds: ['a'] });
    });

    it('needs the acknowledgement, and an empty preview can never be confirmed', async () => {
      const { store } = setup({ previewPurge: vi.fn(async () => purgePreview({ items: 0, attachments: 0 })) });
      await store.startPurge({ mode: 'eligible' });
      store.setAcknowledged(true);
      expect(store.canConfirm()).toBe(false);
      const ctx = setup();
      await ctx.store.startPurge({ mode: 'eligible' });
      expect(ctx.store.canConfirm()).toBe(false);
      ctx.store.setAcknowledged(true);
      expect(ctx.store.canConfirm()).toBe(true);
      ctx.store.setAcknowledged(false);
      expect(ctx.store.canConfirm()).toBe(false);
    });

    it('ends in failed with the fixed sentence when the preview is refused, including a cancelled password prompt', async () => {
      const { store } = setup({ previewPurge: vi.fn(async () => { throw refused('step-up-required'); }) });
      await store.startPurge({ mode: 'eligible' });
      expect(store.flow()).toMatchObject({ phase: 'failed', error: { reason: 'step-up-required' } });
      expect(store.canConfirm()).toBe(false);
    });

    it('repreviews the same selection after a failure', async () => {
      const { port, store } = setup();
      vi.mocked(port.previewPurge).mockRejectedValueOnce(new TypeError('Failed to fetch'));
      await store.startPurge({ mode: 'items', itemIds: ['a', 'b'] });
      expect(store.flow().phase).toBe('failed');
      await store.repreview();
      expect(port.previewPurge).toHaveBeenLastCalledWith(['a', 'b']);
      expect(store.flow().phase).toBe('ready');
    });

    it('drops the answer of a preview that was cancelled or replaced meanwhile', async () => {
      const slow = deferred<ReturnType<typeof purgePreview>>();
      const { port, store } = setup();
      vi.mocked(port.previewPurge).mockReturnValueOnce(slow.promise);
      const first = store.startPurge({ mode: 'eligible' });
      store.closePurge();
      slow.resolve(purgePreview({}, 'late'));
      await first;
      expect(store.flow().phase).toBe('closed');

      const old = deferred<ReturnType<typeof purgePreview>>();
      vi.mocked(port.previewPurge).mockReturnValueOnce(old.promise).mockResolvedValueOnce(purgePreview({ mode: 'items', items: 1 }, 'newer'));
      const stale = store.startPurge({ mode: 'eligible' });
      await store.startPurge({ mode: 'items', itemIds: ['a'] });
      old.resolve(purgePreview({}, 'older'));
      await stale;
      expect(store.flow()).toMatchObject({ phase: 'ready', selection: { mode: 'items' }, preview: { confirmToken: 'newer' } });
    });
  });

  describe('the apply', () => {
    it('sends the frozen selection with the preview token, then reports and refreshes', async () => {
      const { port, store } = await ready();
      vi.mocked(port.listItems).mockClear();
      await store.confirmPurge();
      expect(port.purge).toHaveBeenCalledWith({ confirmToken: 'token-1' });
      expect(store.flow()).toMatchObject({ phase: 'done', result: { purged: 2 }, error: null });
      expect(store.resultText()).toContain('Deleted 2 items permanently');
      expect(store.resultText()).toContain('Backups keep these items');
      expect(store.canConfirm()).toBe(false);
      await flush();
      expect(port.trashSummary).toHaveBeenCalled();
    });

    it('sends the chosen item list the preview described', async () => {
      const ctx = setup({ previewPurge: vi.fn(async () => purgePreview({ mode: 'items', items: 1 }, 'one')) });
      await ctx.store.startPurge({ mode: 'items', itemIds: ['a'] });
      ctx.store.setAcknowledged(true);
      await ctx.store.confirmPurge();
      expect(ctx.port.purge).toHaveBeenCalledWith({ itemIds: ['a'], confirmToken: 'one' });
    });

    it('does nothing without the acknowledgement, and ignores a second confirm while one is in flight', async () => {
      const ctx = setup();
      await ctx.store.startPurge({ mode: 'eligible' });
      await ctx.store.confirmPurge();
      expect(ctx.port.purge).not.toHaveBeenCalled();
      ctx.store.setAcknowledged(true);
      const inFlight = deferred<ReturnType<typeof purgeResponse>>();
      vi.mocked(ctx.port.purge).mockReturnValueOnce(inFlight.promise);
      const first = ctx.store.confirmPurge();
      expect(ctx.store.flow().phase).toBe('applying');
      await ctx.store.confirmPurge();
      ctx.store.closePurge();
      expect(ctx.store.flow().phase).toBe('applying');
      inFlight.resolve(purgeResponse());
      await first;
      expect(ctx.port.purge).toHaveBeenCalledTimes(1);
      expect(ctx.store.flow().phase).toBe('done');
    });

    it('refuses a preview older than the 60-second confirmation without sending it', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T10:00:00.000Z'));
      const { port, store } = await ready();
      vi.setSystemTime(new Date(Date.parse('2026-12-06T10:00:00.000Z') + PURGE_TOKEN_TTL_MS + 1));
      await store.confirmPurge();
      expect(port.purge).not.toHaveBeenCalled();
      expect(store.flow()).toMatchObject({ phase: 'failed', acknowledged: false, error: { reason: 'confirmation-expired' } });
      expect(store.flow().error?.message).toContain('Preview the purge again');
      await store.repreview();
      expect(store.flow().phase).toBe('ready');
      expect(store.flow().acknowledged).toBe(false);
    });

    it('ends in failed when the Hub refuses the token as expired or spent, and needs a new preview', async () => {
      const { port, store } = await ready();
      vi.mocked(port.purge).mockRejectedValueOnce(refused('confirmation-expired'));
      await store.confirmPurge();
      expect(store.flow()).toMatchObject({ phase: 'failed', acknowledged: false, error: { reason: 'confirmation-expired' }, result: null });
      expect(store.canConfirm()).toBe(false);
      await store.confirmPurge();
      expect(port.purge).toHaveBeenCalledTimes(1);
    });

    it('ends in failed when the selection changed since the preview and refreshes the counts and the list', async () => {
      const { port, store } = await ready();
      vi.mocked(port.listItems).mockClear();
      vi.mocked(port.trashSummary).mockClear();
      vi.mocked(port.purge).mockRejectedValueOnce(refused('selection-changed', 'conflict'));
      await store.confirmPurge();
      expect(store.flow()).toMatchObject({ phase: 'failed', error: { kind: 'conflict', reason: 'selection-changed' } });
      await flush();
      expect(port.trashSummary).toHaveBeenCalledTimes(1);
      expect(port.listItems).toHaveBeenCalled();
    });

    it('keeps the preview and the acknowledgement when the password prompt was cancelled, so the owner can try again', async () => {
      const { port, store } = await ready();
      vi.mocked(port.purge).mockRejectedValueOnce(refused('step-up-required'));
      await store.confirmPurge();
      expect(store.flow()).toMatchObject({ phase: 'ready', acknowledged: true, error: { reason: 'step-up-required' } });
      expect(store.canConfirm()).toBe(true);
      await store.confirmPurge();
      expect(port.purge).toHaveBeenCalledTimes(2);
      expect(store.flow()).toMatchObject({ phase: 'done', error: null });
    });

    it('treats an unreachable Hub as failed, never as done', async () => {
      const { port, store } = await ready();
      vi.mocked(port.purge).mockRejectedValueOnce(new TypeError('Failed to fetch'));
      await store.confirmPurge();
      expect(store.flow()).toMatchObject({ phase: 'failed', error: { kind: 'unreachable' } });
      expect(store.resultText()).toBeNull();
    });

    it('closes after a result and starts clean', async () => {
      const { store } = await ready();
      await store.confirmPurge();
      store.closePurge();
      expect(store.flow()).toMatchObject({ phase: 'closed', preview: null, result: null, selection: null });
      expect(store.open()).toBe(false);
    });
  });
});

describe('SaveSphereTrashStore multi-select (Destructive-Action Contract)', () => {
  const shown = [item('a'), item('b'), item('v', { type: 'secure-note' })];

  it('choosing rows, select all and clearing call nothing on the Hub', () => {
    const { port, store } = setup();
    store.setSelected('a', true);
    store.selectAll(shown);
    expect(store.selectedOf(shown)).toEqual(['a', 'b']);
    store.setSelected('a', false);
    expect(store.selectedOf(shown)).toEqual(['b']);
    store.clearSelection();
    expect(store.selectedOf(shown)).toEqual([]);
    expect(port.previewPurge).not.toHaveBeenCalled();
    expect(port.purge).not.toHaveBeenCalled();
  });

  it('only previews the ticked rows still on screen, and deletes only after the acknowledgement and confirm', async () => {
    const { port, store } = setup();
    store.selectAll(shown);
    await store.purgeSelected([shown[0]!, shown[2]!]);
    expect(port.previewPurge).toHaveBeenCalledWith(['a']);
    expect(port.purge).not.toHaveBeenCalled();
    await store.confirmPurge();
    expect(port.purge).not.toHaveBeenCalled();
    store.setAcknowledged(true);
    await store.confirmPurge();
    expect(port.purge).toHaveBeenCalledWith(expect.objectContaining({ itemIds: ['a'] }));
    expect(store.selected().size).toBe(0);
  });

  it('asks nothing when no row is ticked', async () => {
    const { port, store } = setup();
    await store.purgeSelected(shown);
    expect(port.previewPurge).not.toHaveBeenCalled();
    expect(store.open()).toBe(false);
  });
});

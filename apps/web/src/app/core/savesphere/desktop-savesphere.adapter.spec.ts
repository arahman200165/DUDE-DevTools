import { describe, expect, it, vi } from 'vitest';
import { fakeSaveSphereBridge } from '../platform/testing/fake-savesphere-bridge';
import { createDesktopSaveSphere, replicaIsAvailable } from './desktop-savesphere.adapter';
import { SaveSphereError } from './savesphere.port';

const setup = (initial = {}) => {
  const bridge = fakeSaveSphereBridge(initial);
  const port = createDesktopSaveSphere({ bridge: () => bridge, loadApplier: async () => ({ refreshStaleDerived: vi.fn(async () => 0) }) });
  return { bridge, port };
};

describe('desktop SaveSphere adapter (the port over the replica bridge)', () => {
  it('derives available from the replica status and follows pushed changes', async () => {
    const { bridge, port } = setup({ phase: 'category-off', categoryEnabled: false, enabled: false, confirmed: false });
    expect(port.kind).toBe('desktop');
    expect(port.available).toBe(false);
    await port.ready;
    expect(port.available).toBe(false);
    bridge.setStatus({ phase: 'idle', categoryEnabled: true, enabled: true, confirmed: true });
    bridge.emitStatus();
    expect(port.available).toBe(true);
    // enabled but not yet confirmed: the first-sync budget prompt has not been answered, so nothing is shown
    bridge.setStatus({ phase: 'needs-confirm', confirmed: false });
    bridge.emitStatus();
    expect(port.available).toBe(false);
    bridge.setStatus({ phase: 'offline', confirmed: true });
    bridge.emitStatus();
    expect(port.available).toBe(true);
    bridge.setStatus({ phase: 'unavailable' });
    bridge.emitStatus();
    expect(port.available).toBe(false);
  });

  it('is available from the first status the Agent answers', async () => {
    const { port } = setup();
    expect(port.available).toBe(false);
    await port.ready;
    expect(port.available).toBe(true);
    expect(replicaIsAvailable(null)).toBe(false);
  });

  it('lists with offset paging, reads, edits metadata and trashes and restores', async () => {
    const { bridge, port } = setup();
    await port.ready;
    for (const n of [1, 2, 3]) bridge.seedItem({ id: `n${n}`, title: `Note ${n}`, updatedAt: `2026-12-0${n}T10:00:00.000Z` });
    const first = await port.listItems({ limit: 2 });
    expect(first.items.map((i) => i.id)).toEqual(['n3', 'n2']);
    expect(first.nextCursor).toBe('2');
    const second = await port.listItems({ limit: 2, cursor: first.nextCursor! });
    expect(second.items.map((i) => i.id)).toEqual(['n1']);
    expect(second.nextCursor).toBeNull();

    const item = await port.getItem('n1');
    expect(item).not.toHaveProperty('syncState');
    await expect(port.getItem('missing')).rejects.toMatchObject({ kind: 'not-found' });

    const edited = await port.updateItem('n1', { basedOnRevision: item.revision, patch: { title: 'Renamed', tags: ['a'] } });
    expect(edited).toMatchObject({ status: 'applied', replicaState: 'pending', item: { title: 'Renamed', tags: ['a'] } });
    const same = await port.updateItem('n1', { basedOnRevision: item.revision, patch: { title: 'Renamed' } });
    expect(same.status).toBe('unchanged');
    await expect(port.updateItem('missing', { basedOnRevision: 1, patch: { title: 'x' } })).rejects.toMatchObject({ kind: 'not-found' });

    expect((await port.trashItem('n1')).trashedAt).not.toBeNull();
    expect((await port.listItems({ trashed: true })).items.map((i) => i.id)).toEqual(['n1']);
    expect((await port.restoreItem('n1')).trashedAt).toBeNull();
    const created = await port.createItem({ type: 'note', title: 'Fresh' });
    expect(created.title).toBe('Fresh');
  });

  it('searches and maps highlighted ranges to the Hub result shape', async () => {
    const { bridge, port } = setup();
    await port.ready;
    bridge.seedItem({ id: 'a', title: 'Garden plans' });
    const page = await port.search('garden', { limit: 5 });
    expect(page.nextOffset).toBeNull();
    expect(page.results[0]).toEqual({ item: expect.objectContaining({ id: 'a' }), score: 1, titleRanges: [{ start: 0, end: 6 }], snippet: null });
    expect(bridge.calls.find((c) => c.method === 'searchItems')?.params).toEqual({ q: 'garden', options: { limit: 5 } });
  });

  it('answers tags, collections (flat and as a tree), links, backlinks and attachments from the replica', async () => {
    const { bridge, port } = setup();
    await port.ready;
    bridge.seedItem({ id: 'a', tags: ['x'] });
    expect((await port.listTags()).tags).toEqual([expect.objectContaining({ name: 'x', itemCount: 1, id: 'local:x' })]);
    expect(await port.listLinks('a')).toEqual({ links: [] });
    expect(await port.listBacklinks('a')).toEqual({ links: [], nextCursor: null });
    expect(await port.listAttachments('a')).toEqual({ attachments: [] });
    expect(await port.collectionTree()).toEqual({ collections: [] });
  });

  it('offers the structure screens only when the preload carries the Milestone 1021 methods', () => {
    const { bridge, port } = setup();
    expect(port.capabilities.structure).toBeUndefined();
    const withStructure = createDesktopSaveSphere({ bridge: () => ({ ...bridge, taskAgenda: vi.fn() }) as never, loadApplier: async () => ({ refreshStaleDerived: vi.fn(async () => 0) }) });
    expect(withStructure.capabilities).toMatchObject({ structure: true, inbox: false });
  });

  it('offers the inbox screen (inboxLocal, never inbox) only when the preload carries the Milestone 1022 methods, and answers it from the replica through the lazy module', async () => {
    const { bridge, port } = setup();
    await port.ready;
    expect(port.capabilities.inboxLocal).toBeUndefined();
    await expect(port.inboxList({})).rejects.toMatchObject({ kind: 'unavailable', message: expect.stringContaining('not available in this build') });
    const listInbox = vi.fn(async () => ({ ok: true as const, result: { entries: [], nextCursor: null, now: '2026-12-14T10:00:00.000Z' } }));
    const inboxCount = vi.fn(async () => ({ ok: true as const, result: { total: 2, needsReview: 1, duplicates: 0, snoozed: 0, nextWakeAt: null, now: '2026-12-14T10:00:00.000Z' } }));
    const triageInbox = vi.fn(async () => ({ ok: true as const, result: { action: 'done', results: [{ itemId: 'a', status: 'applied' }], applied: 1, unchanged: 0, failed: 0 } }));
    const withInbox = createDesktopSaveSphere({ bridge: () => ({ ...bridge, listInbox, inboxCount, triageInbox, taskAgenda: vi.fn() }) as never, loadApplier: async () => ({ refreshStaleDerived: vi.fn(async () => 0) }) });
    expect(withInbox.capabilities).toMatchObject({ inbox: false, inboxLocal: true, structure: true });
    expect(await withInbox.inboxCount()).toEqual({ total: 2, needsReview: 1, duplicates: 0, snoozed: 0, nextWakeAt: null });
    await withInbox.inboxTriage({ itemIds: ['a'], action: 'done' });
    expect(triageInbox).toHaveBeenCalledWith({ itemIds: ['a'], action: 'done' });
    await withInbox.inboxSnooze({ itemIds: ['a'], until: null });
    expect(triageInbox).toHaveBeenLastCalledWith({ itemIds: ['a'], action: 'unsnooze' });
    expect(typeof withInbox.inboxConvertToTask).toBe('function');
    // An inbox without the structure methods still shows the inbox screen.
    const inboxOnly = createDesktopSaveSphere({ bridge: () => ({ ...bridge, listInbox, inboxCount, triageInbox }) as never, loadApplier: async () => ({ refreshStaleDerived: vi.fn(async () => 0) }) });
    expect(inboxOnly.capabilities).toMatchObject({ inbox: false, inboxLocal: true });
    expect(inboxOnly.capabilities.structure).toBeUndefined();
  });

  it('keeps every Hub-only operation unavailable with a "needs the Hub" sentence and no capabilities', async () => {
    const { bridge, port } = setup();
    await port.ready;
    expect(port.capabilities).toEqual({ history: false, purge: false, markReviewed: false, vault: false, inbox: false });
    const calls: Array<() => Promise<unknown>> = [
      () => port.history('a'), () => port.compareVersions('a', 'x', 'current'), () => port.restoreVersion('a', 'x'), () => port.getHistorySettings(),
      () => port.setHistorySettings({ keepAllDays: 90, dailyUntilDays: 365 }), () => port.trashSummary(), () => port.previewPurge(), () => port.purge({ confirmToken: 't' }),
      () => port.createItem({ type: 'file', file: { uploadId: 'u' } }), () => port.resolveReview('a'), () => port.createCollection({ name: 'n' }),
      () => port.renameTag('t', 'n'), () => port.createLink({ fromItemId: 'a', toItemId: 'b', kind: 'related' }), () => port.addAttachment('a', { uploadId: 'u' }),
      () => port.uploadFile(new File(['x'], 'x.txt')), () => port.getBookmark('a'), () => port.refetchBookmark('a'), () => port.archiveBookmark('a'),
    ];
    for (const call of calls) {
      const error = await call().then(() => null, (e: unknown) => e);
      expect(error).toBeInstanceOf(SaveSphereError);
      expect(error).toMatchObject({ kind: 'unavailable', message: expect.stringContaining('needs the Hub') });
    }
    // none of them reached the Agent
    expect(bridge.calls.filter((c) => c.method !== 'status')).toEqual([]);
  });

  it('maps an Agent refusal and a thrown call to fixed sentences', async () => {
    const { bridge, port } = setup();
    await port.ready;
    bridge.listItems = () => Promise.resolve({ ok: false, error: { code: 'consent-required', message: 'secret detail' } });
    await expect(port.listItems()).rejects.toMatchObject({ kind: 'unavailable', reason: 'consent-required', message: expect.not.stringContaining('secret') });
    bridge.listItems = () => Promise.reject(new Error('ipc broke'));
    await expect(port.listItems()).rejects.toMatchObject({ kind: 'unreachable' });
  });

  it('refreshes stale derived data after the Hub changed documents', async () => {
    const bridge = fakeSaveSphereBridge();
    const refresh = vi.fn(async () => 0);
    const port = createDesktopSaveSphere({ bridge: () => bridge, loadApplier: async () => ({ refreshStaleDerived: refresh }) });
    await port.ready;
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    bridge.emitChanged({ source: 'local', docs: ['a'] });
    bridge.emitChanged({ source: 'sync', docs: ['a'] });
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
  });
});

describe('desktop SaveSphere adapter: documents (Milestone 994)', () => {
  it('exposes no document access of its own: a canvas document is opened only by the lazy doc link and the derived refresher, which hand the whole bridge to the applier', async () => {
    const bridge = fakeSaveSphereBridge();
    const refresh = vi.fn(async (_io: unknown) => 0);
    const port = createDesktopSaveSphere({ bridge: () => bridge, loadApplier: async () => ({ refreshStaleDerived: refresh }) });
    await port.ready;
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    for (const name of ['readDoc', 'appendDocUpdate', 'setDerived', 'listStaleDerived', 'docId']) expect(name in port, name).toBe(false);
    // The refresher gets the bridge itself, so a `canvas:<itemId>` entry of `savesphere.doc.stale` reaches `setDerived` with its docId (see replica-doc-applier.spec.ts).
    expect(refresh.mock.calls[0]![0]).toBe(bridge);
  });
});

describe('desktop SaveSphere adapter: the replica facet', () => {
  it('forwards pushed changes and status changes to every subscriber until it unsubscribes', async () => {
    const { bridge, port } = setup();
    await port.ready;
    const first = vi.fn();
    const second = vi.fn();
    const off = port.replica.subscribe(first);
    port.replica.subscribe(second);
    bridge.emitChanged({ source: 'sync', items: ['a'] });
    bridge.setStatus({ phase: 'offline' });
    bridge.emitStatus();
    expect(first).toHaveBeenCalledTimes(2);
    expect(first.mock.calls[0]?.[0]).toMatchObject({ kind: 'changed', change: { source: 'sync', items: ['a'] } });
    expect(first.mock.calls[1]?.[0]).toMatchObject({ kind: 'status', status: { phase: 'offline' } });
    expect(port.replica.status()?.phase).toBe('offline');
    off();
    bridge.emitChanged({ source: 'local' });
    expect(first).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenCalledTimes(3);
  });

  it('a throwing subscriber does not stop the others', async () => {
    const { bridge, port } = setup();
    await port.ready;
    const later = vi.fn();
    port.replica.subscribe(() => { throw new Error('boom'); });
    port.replica.subscribe(later);
    bridge.emitChanged();
    expect(later).toHaveBeenCalledTimes(1);
  });

  it('lists only refused changes, with the reason code and no Hub text, and dismisses them', async () => {
    const { bridge, port } = setup();
    await port.ready;
    bridge.seedOp({ opId: 'r1', itemId: 'a', state: 'rejected', reason: 'stale-revision', message: 'free text from the Hub' });
    bridge.seedOp({ opId: 'c1', itemId: 'b', state: 'conflict' });
    const failed = await port.replica.listFailedOps();
    expect(failed).toEqual([{ opId: 'r1', itemId: 'a', type: 'item.update', reason: 'stale-revision', createdAt: expect.any(String) }]);
    expect(JSON.stringify(failed)).not.toContain('free text');
    await port.replica.dismissOp('r1');
    expect(await port.replica.listFailedOps()).toEqual([]);
  });

  it('wipe answers wiped, or kept when edits are unsent and discard was not asked', async () => {
    const { bridge, port } = setup();
    await port.ready;
    bridge.seedItem({ id: 'n' });
    await port.createItem({ type: 'note', title: 'unsent' });
    await expect(port.replica.wipe()).resolves.toBe('kept');
    await expect(port.replica.wipe({ discardPending: true })).resolves.toBe('wiped');
    expect(bridge.calls.filter((c) => c.method === 'wipe').map((c) => c.params)).toEqual([{}, { discardPending: true }]);
  });

  it('the chip input of one item comes from the replica save states', async () => {
    const { bridge, port } = setup();
    await port.ready;
    bridge.seedItem({ id: 'n' });
    expect(await port.replica.saveStatus('n')).toEqual({ state: 'saved-to-hub', outstanding: 0 });
    await port.updateItem('n', { basedOnRevision: 1, patch: { title: 'edited' } });
    expect(await port.replica.saveStatus('n')).toEqual({ state: 'locally-saved', outstanding: 1 });
    bridge.settle();
    expect(await port.replica.saveStatus('n')).toEqual({ state: 'saved-to-hub', outstanding: 0 });
  });

  it('enable asks for a preview (no confirm), confirm and budget pass the budget through', async () => {
    const { bridge, port } = setup({ phase: 'category-off', categoryEnabled: false, enabled: false, confirmed: false });
    await port.ready;
    await port.replica.enable();
    await port.replica.enable(2 * 1024 ** 3);
    expect(bridge.calls.filter((c) => c.method === 'enable').map((c) => c.params)).toEqual([{}, { budgetBytes: 2 * 1024 ** 3 }]);
    expect(bridge.calls.some((c) => c.method === 'confirm')).toBe(false);
    await port.replica.confirm(3 * 1024 ** 3);
    await port.replica.setBudget(4 * 1024 ** 3);
    expect(bridge.calls.filter((c) => c.method === 'confirm' || c.method === 'setBudget').map((c) => c.params)).toEqual([{ budgetBytes: 3 * 1024 ** 3 }, { budgetBytes: 4 * 1024 ** 3 }]);
  });

  describe('attachment bytes', () => {
    const row = (id: string, size: number) => ({ id, itemId: 'n', sha256: 'a'.repeat(64), name: `${id}.bin`, mediaType: 'application/octet-stream', size, role: 'attachment', trashedAt: null, createdAt: '2026-12-06T10:00:00.000Z' });

    it('reads a whole file across slices into one Blob', async () => {
      const { bridge, port } = setup();
      await port.ready;
      const bytes = new Uint8Array(9 * 1024 * 1024).map((_, i) => i % 251);
      bridge.seedAttachment(row('big', bytes.length), bytes);
      const file = await port.replica.readAttachment('big');
      expect(file).toMatchObject({ name: 'big.bin', mediaType: 'application/octet-stream', fetchedFromHub: false });
      expect(file.blob.size).toBe(bytes.length);
      expect(bridge.calls.filter((c) => c.method === 'readAttachment')).toHaveLength(3);
      const back = new Uint8Array(await file.blob.arrayBuffer());
      expect([back[0], back[251], back[bytes.length - 1]]).toEqual([bytes[0], bytes[251], bytes[bytes.length - 1]]);
    });

    it('reads an empty file and flags a file that was not downloaded as unavailable with the honest sentence', async () => {
      const { bridge, port } = setup();
      await port.ready;
      bridge.seedAttachment(row('empty', 0), new Uint8Array(0));
      expect((await port.replica.readAttachment('empty')).blob.size).toBe(0);
      bridge.seedAbsentAttachment(row('gone', 10));
      const error = await port.replica.readAttachment('gone').then(() => null, (e: unknown) => e);
      expect(error).toBeInstanceOf(SaveSphereError);
      expect(error).toMatchObject({ kind: 'unavailable', reason: 'blob-unavailable', message: expect.stringContaining('not downloaded to this device') });
    });

    it('maps the row copy state and refuses a file too large to open in memory', async () => {
      const { bridge, port } = setup();
      await port.ready;
      bridge.seedAttachment(row('p', 3), new Uint8Array([1, 2, 3]));
      bridge.seedAbsentAttachment(row('a', 3));
      const rows = (await port.listAttachments('n')).attachments as Array<{ id: string; localCopy?: string }>;
      expect(Object.fromEntries(rows.map((r) => [r.id, r.localCopy]))).toEqual({ p: 'present', a: 'absent' });
      bridge.seedAttachment(row('huge', 300 * 1024 * 1024), new Uint8Array(1));
      bridge.readAttachment = () => Promise.resolve({ ok: true, result: { base64: '', start: 0, end: 0, size: 300 * 1024 * 1024, name: 'huge', mediaType: 'x/y', fetchedFromHub: false } });
      await expect(port.replica.readAttachment('huge')).rejects.toMatchObject({ kind: 'too-large', message: expect.stringContaining('256 MiB') });
    });
  });
});

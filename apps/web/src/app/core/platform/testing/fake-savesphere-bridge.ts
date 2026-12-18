import type {
  DesktopHubResult, DesktopSaveSphereBridge,
} from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import type { SaveSphereReplicaPreview } from '@dude-devtools/contracts/hub';
import type {
  SaveSphereNotifyStatus, SaveSphereLocalAttachment, SaveSphereLocalChange, SaveSphereLocalItem, SaveSphereLocalItemSave, SaveSphereLocalOp, SaveSphereLocalStatus,
} from '@dude-devtools/contracts';

/**
 * An in-memory `DesktopSaveSphereBridge` for web specs (32-SS2, Milestone 878). It follows the real contract where a screen can see it: items are written
 * optimistically and read back, a local edit is `locally-saved` until `settle()` (the Hub acknowledging), documents keep opaque base64 updates in order, a trashed item
 * leaves the default list, attachments are served from memory, and `emitChanged` / `emitStatus` push the same events the Agent does. It enforces none of the
 * Agent's validation (main and the Agent do, and have specs): a call it does not model answers an empty success. Pass it as
 * `fakeElectronBridge({ savesphere: fakeSaveSphereBridge() })`.
 */
export interface FakeSaveSphereBridge extends DesktopSaveSphereBridge {
  /** Every call in order, for assertions. */
  readonly calls: Array<{ method: string; params: unknown }>;
  /** The Hub acknowledged everything: every item becomes `saved-to-hub` and its pending document updates are numbered. */
  settle(): void;
  seedItem(item: Partial<SaveSphereLocalItem> & { id: string }): SaveSphereLocalItem;
  seedAttachment(attachment: Omit<SaveSphereLocalAttachment, 'blob'>, bytes: Uint8Array): void;
  /** An attachment row whose bytes are not on the device: `readAttachment` answers `blob-unavailable` for it. */
  seedAbsentAttachment(attachment: Omit<SaveSphereLocalAttachment, 'blob'>): void;
  seedOp(op: Partial<SaveSphereLocalOp> & { opId: string }): void;
  setStatus(patch: Partial<SaveSphereLocalStatus>): void;
  emitChanged(change?: Partial<SaveSphereLocalChange>): void;
  emitStatus(): void;
  /** The Agent's reminder-toast counters (32-SS5, Milestone 1040). */
  setNotifyStatus(status: SaveSphereNotifyStatus): void;
  /** Main pushes the validated path of a clicked toast. */
  emitNotifyOpen(path: string): void;
}

const ok = <T>(result: T): DesktopHubResult<T> => ({ ok: true, result });
const fail = (code: string, message: string): DesktopHubResult<never> => ({ ok: false, error: { code, message } });
const NOW = '2026-12-06T10:00:00.000Z';
const b64 = (bytes: Uint8Array): string => { let text = ''; for (const byte of bytes) text += String.fromCharCode(byte); return btoa(text); };

export function fakeSaveSphereBridge(initial: Partial<SaveSphereLocalStatus> = {}): FakeSaveSphereBridge {
  const items = new Map<string, SaveSphereLocalItem>();
  const docs = new Map<string, Array<{ opId: string; update: string }>>();
  const attachments = new Map<string, { row: SaveSphereLocalAttachment; bytes: Uint8Array }>();
  const unsettled = new Set<string>();
  const ops: SaveSphereLocalOp[] = [];
  const calls: Array<{ method: string; params: unknown }> = [];
  const statusListeners = new Set<(status: SaveSphereLocalStatus) => void>();
  const changeListeners = new Set<(change: SaveSphereLocalChange) => void>();
  let next = 1;
  let status: SaveSphereLocalStatus = {
    phase: 'idle', categoryEnabled: true, enabled: true, confirmed: true, confirmedAt: NOW, budgetBytes: 10 * 1024 ** 3, blockedBy: null, message: null,
    localCopy: { exists: true, bytes: 0 }, usage: { databaseBytes: 0, blobBytes: 0, usedBytes: 0, budgetBytes: 10 * 1024 ** 3, overBudget: false },
    counts: { items: 0, notes: 0, files: 0, trashed: 0 }, save: { state: 'saved-to-hub', outstanding: 0, failed: 0, conflicts: 0 },
    outbox: { ops: { pending: 0, inflight: 0, acked: 0, conflict: 0, rejected: 0 }, docUpdates: { pending: 0, inflight: 0, failed: 0 } },
    lastSyncedAt: NOW, feedSeq: 0, headSeq: 0, lastRun: null, ...initial,
  };

  const record = <T>(method: string, params: unknown, result: () => DesktopHubResult<T>): Promise<DesktopHubResult<T>> => {
    calls.push({ method, params });
    return Promise.resolve(result());
  };
  const item = (id: string): SaveSphereLocalItem | undefined => items.get(id);
  const touch = (id: string, patch: Partial<SaveSphereLocalItem>): SaveSphereLocalItem => {
    const updated = { ...(items.get(id) as SaveSphereLocalItem), ...patch, updatedAt: NOW, syncState: 'pending' as const };
    items.set(id, updated);
    unsettled.add(id);
    return updated;
  };
  const saveOf = (id: string): SaveSphereLocalItemSave => ({
    itemId: id, state: unsettled.has(id) ? 'locally-saved' : 'saved-to-hub', outstanding: unsettled.has(id) ? 1 : 0, conflict: false, error: null,
  });
  const seed = (partial: Partial<SaveSphereLocalItem> & { id: string }): SaveSphereLocalItem => {
    const row: SaveSphereLocalItem = {
      type: 'note', title: '', pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1, createdAt: NOW, updatedAt: NOW, collectionIds: [],
      tags: [], deletedEdit: false, conflictOf: null, createdByDevice: null, syncState: 'synced', ...partial,
    };
    items.set(row.id, row);
    return row;
  };
  const emitChanged = (change: Partial<SaveSphereLocalChange> = {}): void => {
    const full: SaveSphereLocalChange = { source: 'sync', items: [], itemsTruncated: false, docs: [], state: false, outbox: false, blobs: false, ...change };
    for (const listener of [...changeListeners]) listener(full);
  };
  let notifyStatus: SaveSphereNotifyStatus = { desktopToast: { supported: true, deniedCount: 0 } };
  const openListeners = new Set<(path: string) => void>();
  const emitStatus = (): void => { for (const listener of [...statusListeners]) listener(status); };
  const visible = (): SaveSphereLocalItem[] => [...items.values()].filter((i) => i.trashedAt === null && !i.archived).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));

  return {
    calls,
    status: () => record('status', {}, () => ok(status)),
    enable: (params) => record('enable', params, () => ok({
      status, preview: { requiredBytes: 0, fits: true, allFits: true, overByBytes: 0 } as unknown as SaveSphereReplicaPreview,
    })),
    confirm: (params) => record('confirm', params, () => ok(status)),
    disable: () => record('disable', {}, () => { status = { ...status, phase: 'category-off', categoryEnabled: false, enabled: false, confirmed: false }; return ok(status); }),
    wipe: (params) => record('wipe', params, () => {
      if (unsettled.size > 0 && params?.discardPending !== true) return fail('pending-changes', 'Some changes have not reached the Hub yet.');
      items.clear(); docs.clear(); unsettled.clear();
      status = { ...status, phase: 'not-enabled', enabled: false, confirmed: false, localCopy: { exists: false, bytes: 0 } };
      return ok(status);
    }),
    getBudget: () => record('getBudget', {}, () => ok({ budgetBytes: status.budgetBytes, usage: status.usage })),
    setBudget: (params) => record('setBudget', params, () => { status = { ...status, budgetBytes: params.budgetBytes }; return ok(status); }),
    syncNow: () => record('syncNow', {}, () => ok(status)),
    listItems: (params) => record('listItems', params ?? {}, () => {
      const f = params?.filter ?? {};
      let list = [...items.values()].filter((i) => (f.trashed === true ? i.trashedAt !== null : f.trashed === 'any' ? true : i.trashedAt === null) && (f.archived === true ? i.archived : f.archived === 'any' ? true : !i.archived));
      if (f.tag !== undefined) list = list.filter((i) => i.tags.includes(f.tag as string));
      if (f.pinned !== undefined) list = list.filter((i) => i.pinned === f.pinned);
      if (f.collectionId !== undefined) list = list.filter((i) => i.collectionIds.includes(f.collectionId as string));
      list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
      return ok(list.slice(f.offset ?? 0, (f.offset ?? 0) + (f.limit ?? 50)));
    }),
    getItem: (params) => record('getItem', params, () => ok(item(params.itemId) ?? null)),
    searchItems: (params) => record('searchItems', params, () => {
      const q = params.q.trim().toLowerCase();
      const results = q === '' ? [] : visible().filter((i) => i.title.toLowerCase().includes(q)).map((i) => {
        const start = i.title.toLowerCase().indexOf(q);
        return { item: i, score: 1, titleRanges: [{ start, end: start + q.length }], snippet: null };
      });
      return ok({ results, nextOffset: null });
    }),
    listNeedsReview: (params) => record('listNeedsReview', params ?? {}, () => ok([...items.values()].filter((i) => i.needsReview))),
    listTags: () => record('listTags', {}, () => {
      const counts = new Map<string, number>();
      for (const i of items.values()) if (i.trashedAt === null) for (const t of i.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
      return ok([...counts].sort(([a], [b]) => a.localeCompare(b)).map(([name, itemCount]) => ({ name, id: null, itemCount })));
    }),
    listCollections: (params) => record('listCollections', params ?? {}, () => ok([])),
    listLinks: (params) => record('listLinks', params, () => ok([])),
    listBacklinks: (params) => record('listBacklinks', params, () => ok([])),
    listAttachments: (params) => record('listAttachments', params, () => ok([...attachments.values()].map((a) => a.row).filter((a) => a.itemId === params.itemId))),
    createItem: (params) => record('createItem', params ?? {}, () => {
      const id = params?.id ?? `local-${next++}`;
      const created = seed({ id, title: params?.title ?? '', pinned: params?.pinned ?? false, archived: params?.archived ?? false, tags: params?.tags ?? [], collectionIds: params?.collectionIds ?? [], syncState: 'pending' });
      unsettled.add(id);
      return ok(created);
    }),
    editItem: (params) => record('editItem', params, () => (item(params.itemId) === undefined ? fail('not-found', 'No such item.') : ok(touch(params.itemId, params.patch)))),
    trashItem: (params) => record('trashItem', params, () => (item(params.itemId) === undefined ? fail('not-found', 'No such item.') : ok(touch(params.itemId, { trashedAt: NOW })))),
    restoreItem: (params) => record('restoreItem', params, () => (item(params.itemId) === undefined ? fail('not-found', 'No such item.') : ok(touch(params.itemId, { trashedAt: null })))),
    readDoc: (params) => record('readDoc', params, () => {
      const pending = docs.get(params.itemId);
      return ok(pending === undefined ? null : { itemId: params.itemId, snapshot: null, updates: [], pending: [...pending], baseSeq: 0, lastSeq: 0 });
    }),
    appendDocUpdate: (params) => record('appendDocUpdate', params, () => {
      if (item(params.itemId) === undefined) return fail('not-found', 'No such item.');
      const list = docs.get(params.itemId) ?? [];
      const opId = params.opId ?? `op-${next++}`;
      const duplicate = list.some((u) => u.opId === opId);
      if (!duplicate) { list.push({ opId, update: params.update }); docs.set(params.itemId, list); touch(params.itemId, {}); }
      return ok({ opId, duplicate, save: saveOf(params.itemId) });
    }),
    setDerived: (params) => record('setDerived', params, () => ok({ ok: true as const })),
    listStaleDerived: () => record('listStaleDerived', {}, () => ok({ itemIds: [] })),
    getSaveStates: (params) => record('getSaveStates', params ?? {}, () => ok((params?.itemIds ?? [...unsettled]).map(saveOf))),
    listOps: (params) => record('listOps', params ?? {}, () => ok(ops.filter((o) => params?.states === undefined || params.states.includes(o.state)))),
    dismissOp: (params) => record('dismissOp', params, () => {
      const at = ops.findIndex((o) => o.opId === params.opId);
      if (at >= 0) ops.splice(at, 1);
      return ok({ dismissed: at >= 0 });
    }),
    readAttachment: (params) => record('readAttachment', params, () => {
      const found = attachments.get(params.attachmentId);
      if (found === undefined) return fail('not-found', 'That attachment is not on this device.');
      if (found.row.blob === 'absent') return fail('blob-unavailable', 'This file is not stored on this device and the Hub cannot be reached for it right now.');
      const start = params.start ?? 0;
      const end = Math.min(found.bytes.byteLength, start + (params.length ?? 4 * 1024 * 1024)) - 1;
      return ok({ base64: b64(found.bytes.slice(start, end + 1)), start, end, size: found.bytes.byteLength, name: found.row.name, mediaType: found.row.mediaType, fetchedFromHub: false });
    }),
    onStatusChanged: (callback) => { statusListeners.add(callback); return () => { statusListeners.delete(callback); }; },
    onChanged: (callback) => { changeListeners.add(callback); return () => { changeListeners.delete(callback); }; },
    notifyStatus: async () => { calls.push({ method: 'notifyStatus', params: undefined }); return ok(notifyStatus); },
    onNotifyOpen: (callback) => { openListeners.add(callback); return () => { openListeners.delete(callback); }; },
    settle() {
      for (const id of unsettled) items.set(id, { ...(items.get(id) as SaveSphereLocalItem), syncState: 'synced' });
      for (const list of docs.values()) list.length = 0;
      unsettled.clear();
    },
    seedItem: seed,
    seedAttachment(row, bytes) { attachments.set(row.id, { row: { ...row, blob: 'present' }, bytes }); },
    seedAbsentAttachment(row) { attachments.set(row.id, { row: { ...row, blob: 'absent' }, bytes: new Uint8Array(0) }); },
    seedOp(op) {
      ops.push({ type: 'item.update', itemId: null, state: 'rejected', status: null, conflictCopyId: null, deletedEdit: false, reason: null, message: null, createdAt: NOW, updatedAt: NOW, ...op });
    },
    setStatus(patch) { status = { ...status, ...patch }; },
    emitChanged,
    emitStatus,
    setNotifyStatus: (next) => { notifyStatus = next; },
    emitNotifyOpen: (path) => { for (const listener of [...openListeners]) listener(path); },
  };
}

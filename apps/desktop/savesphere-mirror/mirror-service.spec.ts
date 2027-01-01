import { dirname } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MIRROR_TEST_ROOT, NB1, NB2, ITEM1, ITEM2, createServiceKit, payload } from './mirror-test-kit';

const OWNER = 7;
const ALL = { all: true } as const;

async function grantAll(kit = createServiceKit()) {
  const preview = await kit.service.preview(OWNER, { rootPath: MIRROR_TEST_ROOT, scope: ALL });
  await kit.service.confirm(OWNER, preview.token);
  return { kit, preview, grantId: kit.stored.grants[0]!.id };
}

describe('mirror service: the grant preview', () => {
  it('counts what would be written and names the consequence, writing nothing', async () => {
    const kit = createServiceKit();
    const preview = await kit.service.preview(OWNER, { rootPath: MIRROR_TEST_ROOT, scope: ALL });
    expect(preview).toMatchObject({ consequence: 'filesystem-write', files: 3, notes: 2, bookmarks: 0, fileItems: 1, collisions: 0, change: false, folderName: 'mirror' });
    expect(preview.samples).toHaveLength(3);
    expect(kit.stored.saves).toBe(0);
    expect(kit.stored.grants).toEqual([]);
    expect(kit.mem.calls.filter((c) => /^(writeTemp|writeNew|rename|mkdirp)/.test(c))).toEqual([]);
  });

  it('counts a canvas on its own line, as one item of two files (Milestone 990)', async () => {
    const kit = createServiceKit({ library: [
      { id: 'item-00000001', type: 'note', title: 'Meeting notes', trashed: false, collectionIds: [] },
      { id: 'item-00000005', type: 'canvas', title: 'Board', trashed: false, collectionIds: [] },
      { id: 'item-00000006', type: 'canvas', title: 'Old board', trashed: true, collectionIds: [] },
    ] });
    const preview = await kit.service.preview(OWNER, { rootPath: MIRROR_TEST_ROOT, scope: ALL });
    expect(preview).toMatchObject({ files: 2, notes: 1, bookmarks: 0, canvases: 1, fileItems: 0 });
    expect(preview.samples.some((s) => s.endsWith('.canvas.svg'))).toBe(true);
  });

  it('counts a path that is already occupied as a collision', async () => {
    const kit = createServiceKit();
    const first = await kit.service.preview(OWNER, { rootPath: MIRROR_TEST_ROOT, scope: ALL });
    kit.mem.put(first.samples[0]!, 'already here');
    expect((await kit.service.preview(OWNER, { rootPath: MIRROR_TEST_ROOT, scope: ALL })).collisions).toBe(1);
  });

  it('limits the count to the chosen notebooks', async () => {
    const kit = createServiceKit();
    const preview = await kit.service.preview(OWNER, { rootPath: MIRROR_TEST_ROOT, scope: { notebookIds: [NB1] } });
    expect(preview.files).toBe(1);
    expect(preview.notebookNames).toEqual(['Work']);
  });

  it('refuses a folder that was not picked, an unusable folder, a link and an unknown notebook', async () => {
    const kit = createServiceKit({ granted: false });
    await expect(kit.service.preview(OWNER, { rootPath: MIRROR_TEST_ROOT, scope: ALL })).rejects.toMatchObject({ code: 'not-granted' });
    kit.state.granted = true;
    await expect(kit.service.preview(OWNER, { rootPath: 'C:\\', scope: ALL })).rejects.toMatchObject({ code: 'folder-unusable' });
    await expect(kit.service.preview(OWNER, { rootPath: 'relative', scope: ALL })).rejects.toMatchObject({ code: 'folder-unusable' });
    await expect(kit.service.preview(OWNER, { rootPath: 'C:\\notes\\missing', scope: ALL })).rejects.toMatchObject({ code: 'folder-unusable' });
    await expect(kit.service.preview(OWNER, { rootPath: MIRROR_TEST_ROOT, scope: { notebookIds: ['nb-unknown00'] } })).rejects.toMatchObject({ code: 'bad-request' });
    kit.mem.entries.set(kit.mem.root, { kind: 'link', bytes: new Uint8Array(), mtimeMs: 1 });
    await expect(kit.service.preview(OWNER, { rootPath: MIRROR_TEST_ROOT, scope: ALL })).rejects.toMatchObject({ code: 'folder-unusable' });
  });

  it('refuses a forbidden root such as the app data folder', async () => {
    const kit = createServiceKit();
    const service = (await import('./mirror-service')).createMirrorService({
      engine: kit.engine, journal: kit.journal.port, library: kit.library.port, grants: { load: async () => [], save: async () => undefined }, fs: kit.mem.fs, isRootGranted: () => true, onChange: () => undefined,
      forbiddenRoots: () => [dirname(MIRROR_TEST_ROOT)],
    });
    await expect(service.preview(OWNER, { rootPath: MIRROR_TEST_ROOT, scope: ALL })).rejects.toMatchObject({ code: 'folder-unusable' });
  });

  it('refuses when the replica is not ready or the library is too large', async () => {
    const kit = createServiceKit();
    kit.library.state.down = true;
    await expect(kit.service.preview(OWNER, { rootPath: MIRROR_TEST_ROOT, scope: ALL })).rejects.toMatchObject({ code: 'replica-unavailable' });
    kit.library.state.down = false; kit.library.state.truncated = true;
    await expect(kit.service.preview(OWNER, { rootPath: MIRROR_TEST_ROOT, scope: ALL })).rejects.toMatchObject({ code: 'too-large' });
  });
});

describe('mirror service: grants', () => {
  it('confirm creates one grant for the folder and a repeat preview and confirm changes it instead of adding another', async () => {
    const { kit, grantId } = await grantAll();
    expect(kit.stored.grants).toHaveLength(1);
    expect(kit.stored.grants[0]).toMatchObject({ root: MIRROR_TEST_ROOT, scope: { all: true }, folderName: 'mirror' });
    const change = await kit.service.preview(OWNER, { rootPath: MIRROR_TEST_ROOT, scope: { notebookIds: [NB2] } });
    expect(change.change).toBe(true);
    const status = await kit.service.confirm(OWNER, change.token);
    expect(kit.stored.grants).toHaveLength(1);
    expect(kit.stored.grants[0]).toMatchObject({ id: grantId, scope: { notebookIds: [NB2] } });
    expect(status.grants).toHaveLength(1);
  });

  it('refuses a folder that overlaps another grant', async () => {
    const { kit } = await grantAll();
    kit.mem.put('sub/x.md', 'x');
    await expect(kit.service.preview(OWNER, { rootPath: `${MIRROR_TEST_ROOT}${process.platform === 'win32' ? '\\' : '/'}sub`, scope: ALL })).rejects.toMatchObject({ code: 'overlap' });
  });

  it('revoke removes authority, forgets the journal, deletes no file and is one step', async () => {
    const { kit, grantId } = await grantAll();
    await kit.service.push(payload());
    const files = kit.mem.files();
    expect(files.length).toBeGreaterThan(0);
    const status = await kit.service.revoke(grantId);
    expect(status.grants).toEqual([]);
    expect(kit.stored.grants).toEqual([]);
    expect(kit.journal.rows.size).toBe(0);
    expect(kit.mem.files()).toEqual(files);
    expect(kit.trash.trashed).toEqual([]);
    await expect(kit.service.revoke(grantId)).rejects.toMatchObject({ code: 'not-found' });
    await expect(kit.service.revoke('../x')).rejects.toMatchObject({ code: 'not-found' });
  });

  it('pushes nothing once revoked', async () => {
    const { kit, grantId } = await grantAll();
    await kit.service.revoke(grantId);
    expect(await kit.service.push(payload())).toEqual({ grants: [] });
    expect(kit.mem.files()).toEqual([]);
  });
});

describe('mirror service: push and initial sync', () => {
  it('pushes an item to every grant and reports the outcome per grant', async () => {
    const { kit, grantId } = await grantAll();
    const result = await kit.service.push(payload());
    expect(result).toEqual({ grants: [{ grantId, outcome: 'written' }] });
    expect((await kit.service.status()).grants[0]).toMatchObject({ written: 1, needsAttention: 0, phase: 'catching-up' });
  });

  it('records an unreachable Agent as a closed error and writes nothing', async () => {
    const { kit, grantId } = await grantAll();
    kit.journal.behaviour.down = true;
    expect(await kit.service.push(payload())).toEqual({ grants: [{ grantId, outcome: 'refused', reason: 'agent-unavailable' }] });
    expect((await kit.service.status()).grants[0]!.lastError).toBe('agent-unavailable');
    expect(kit.mem.files()).toEqual([]);
  });

  it('hands out the unmirrored in-scope ids in batches and finishes', async () => {
    const { kit, grantId } = await grantAll();
    const first = await kit.service.initialSync({ grantId, limit: 1, restart: false });
    expect(first.total).toBe(3);
    expect(first.itemIds).toEqual([ITEM1]);
    expect(first.done).toBe(false);
    await kit.service.push(payload({ itemId: first.itemIds[0]! }));
    const second = await kit.service.initialSync({ grantId, completedThrough: first.itemIds[0], limit: 5, restart: false });
    expect(second.itemIds).toEqual([ITEM2, 'item-00000003']);
    await kit.service.push(payload({ itemId: ITEM2, collectionIds: [NB2], notebooks: [{ id: NB2, name: 'Home', parentId: null }], title: 'Groceries' }));
    await kit.service.push(payload({ itemId: 'item-00000003', type: 'file', title: 'scan.pdf', collectionIds: [], notebooks: [] }));
    const third = await kit.service.initialSync({ grantId, completedThrough: 'item-00000003', limit: 5, restart: false });
    expect(third).toMatchObject({ itemIds: [], done: true });
    expect((await kit.service.status()).grants[0]!.initialSync.done).toBe(true);
  });

  it('skips items that already have a journal row and restarts on request', async () => {
    const { kit, grantId } = await grantAll();
    await kit.service.push(payload());
    const batch = await kit.service.initialSync({ grantId, limit: 10, restart: false });
    expect(batch.itemIds).toEqual([ITEM2, 'item-00000003']);
    const again = await kit.service.initialSync({ grantId, limit: 10, restart: true });
    expect(again.itemIds).toEqual([ITEM2, 'item-00000003']);
  });

  it('unknown grant is not-found', async () => {
    const kit = createServiceKit();
    await expect(kit.service.initialSync({ grantId: 'nope', limit: 5, restart: false })).rejects.toMatchObject({ code: 'not-found' });
  });

  it('reports the folder as unavailable when it disappears', async () => {
    const { kit } = await grantAll();
    kit.mem.entries.delete(kit.mem.root);
    expect((await kit.service.status()).grants[0]).toMatchObject({ phase: 'unavailable', folderAvailable: false, lastError: 'folder-unavailable' });
  });
});

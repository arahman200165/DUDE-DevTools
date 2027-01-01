import * as Y from 'yjs';
import { describe, expect, it, vi } from 'vitest';
import type { DesktopHubResult } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import type { SaveSphereLocalAttachment, SaveSphereLocalCollection, SaveSphereLocalDoc, SaveSphereLocalItem } from '@dude-devtools/contracts';
import { createNoteDoc, updateToBase64 } from '@dude-devtools/savesphere-doc';
import { CanvasStore } from '@dude-devtools/savesphere-canvas';
import { MirrorPayloadBuilder, notebookChains, replicaDocToBody, replicaDocToCanvas, type MirrorReplicaPort } from './mirror-payload-builder';

const ok = <T>(result: T): Promise<DesktopHubResult<T>> => Promise.resolve({ ok: true, result });
const NOW = '2026-12-09T10:00:00.000Z';

const item = (over: Partial<SaveSphereLocalItem> = {}): SaveSphereLocalItem => ({
  id: 'n1', type: 'note', title: 'A note', pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-02T00:00:00Z',
  collectionIds: ['c2'], tags: ['x', 'y'], deletedEdit: false, conflictOf: null, createdByDevice: null, syncState: 'synced', ...over,
});
const collection = (id: string, name: string, parentId: string | null, over: Partial<SaveSphereLocalCollection> = {}): SaveSphereLocalCollection => ({
  id, kind: 'notebook', name, parentId, sort: 0, revision: 1, createdAt: NOW, updatedAt: NOW, trashedAt: null, ...over,
});
const attachment = (id: string, over: Partial<SaveSphereLocalAttachment> = {}): SaveSphereLocalAttachment => ({
  id, itemId: 'n1', sha256: `sha-${id}`, name: `${id}.png`, mediaType: 'image/png', size: 10, role: 'attachment', trashedAt: null, createdAt: NOW, blob: 'present', ...over,
});

function setup(state: { items?: Array<SaveSphereLocalItem | null>; collections?: SaveSphereLocalCollection[]; attachments?: SaveSphereLocalAttachment[]; body?: string; time?: { now: number } } = {}) {
  const items = state.items ?? [item()];
  const collections = state.collections ?? [collection('c1', 'Work', null), collection('c2', 'Projects', 'c1')];
  const attachments = state.attachments ?? [];
  const replica = {
    getItem: vi.fn(() => ok(items[0] ?? null)),
    listCollections: vi.fn(() => ok(collections)),
    listAttachments: vi.fn(() => ok(attachments)),
  };
  const docToBody = vi.fn(async (_id: string) => state.body ?? 'hello\n');
  const time = state.time ?? { now: 0 };
  const builder = new MirrorPayloadBuilder({ replica: () => replica as unknown as MirrorReplicaPort, docToBody, now: () => time.now });
  return { builder, replica, docToBody, time };
}

describe('MirrorPayloadBuilder', () => {
  it('builds a note: title, times, tags, the notebook chain with parents, ids and the body', async () => {
    const { builder, docToBody } = setup();
    expect(await builder.build('n1')).toEqual({
      itemId: 'n1', type: 'note', title: 'A note', trashed: false, body: 'hello\n', tags: ['x', 'y'],
      notebooks: [{ id: 'c2', name: 'Projects', parentId: 'c1' }, { id: 'c1', name: 'Work', parentId: null }],
      collectionIds: ['c2'], created: '2026-12-01T00:00:00Z', updated: '2026-12-02T00:00:00Z', attachments: [],
    });
    expect(docToBody).toHaveBeenCalledWith('n1');
  });

  it('a bookmark is mirrored like a note', async () => {
    const { builder } = setup({ items: [item({ type: 'bookmark' })] });
    expect((await builder.build('n1'))?.type).toBe('bookmark');
  });

  it('anything else is null: an unknown (vault) type, a gone item', async () => {
    for (const type of ['vault-login', 'weird']) {
      const { builder, docToBody } = setup({ items: [item({ type: type as never })] });
      expect(await builder.build('n1')).toBeNull();
      expect(docToBody).not.toHaveBeenCalled();
    }
    expect(await setup({ items: [null] }).builder.build('n1')).toBeNull();
  });

  it('a file item becomes a page linking its files, without reading a document', async () => {
    const { builder, docToBody } = setup({ items: [item({ type: 'file' })], attachments: [attachment('a1', { name: 'scan [1].pdf' })] });
    expect(await builder.build('n1')).toMatchObject({ type: 'file', body: '[scan \\[1\\].pdf](/api/v1/savesphere/blobs/sha-a1)\n' });
    expect(docToBody).not.toHaveBeenCalled();
  });

  it('a trashed item sends trashed: true and an empty body without reading the document', async () => {
    const { builder, docToBody } = setup({ items: [item({ trashedAt: NOW })] });
    expect(await builder.build('n1')).toMatchObject({ trashed: true, body: '' });
    expect(docToBody).not.toHaveBeenCalled();
  });

  it('sends only attachments that are not trashed, with sha256, name and size', async () => {
    const { builder } = setup({ attachments: [attachment('a1', { size: 7 }), attachment('a2', { trashedAt: NOW })] });
    expect((await builder.build('n1'))?.attachments).toEqual([{ id: 'a1', sha256: 'sha-a1', name: 'a1.png', size: 7 }]);
  });

  it('every collection of the item gets its chain, shared ancestors once; an item in none has no notebooks', async () => {
    const collections = [collection('c1', 'Work', null), collection('c2', 'Projects', 'c1'), collection('c3', 'Ideas', 'c1'), collection('c4', 'Home', null)];
    const both = setup({ items: [item({ collectionIds: ['c2', 'c3'] })], collections });
    expect((await both.builder.build('n1'))?.notebooks.map((n) => n.id)).toEqual(['c2', 'c1', 'c3']);
    const none = setup({ items: [item({ collectionIds: [] })], collections });
    expect((await none.builder.build('n1'))?.notebooks).toEqual([]);
  });

  it('reads the collection list once within its time window and again after it', async () => {
    const { builder, replica, time } = setup();
    await builder.build('n1');
    await builder.build('n1');
    expect(replica.listCollections).toHaveBeenCalledTimes(1);
    time.now = 5000;
    await builder.build('n1');
    expect(replica.listCollections).toHaveBeenCalledTimes(2);
  });

  it('rejects (a transient failure for the driver) when the replica answers an error or is absent', async () => {
    const { builder, replica } = setup();
    replica.getItem.mockImplementationOnce(() => Promise.resolve({ ok: false, error: { code: 'unavailable', message: 'x' } }) as never);
    await expect(builder.build('n1')).rejects.toThrow('unavailable');
    const absent = new MirrorPayloadBuilder({ replica: () => undefined, docToBody: async () => '' });
    await expect(absent.build('n1')).rejects.toThrow('unavailable');
  });
});

describe('notebookChains', () => {
  it('stops at a missing parent and cuts a cycle', () => {
    const byId = new Map([collection('a', 'A', 'missing'), collection('b', 'B', 'c'), collection('c', 'C', 'b')].map((row) => [row.id, row] as const));
    expect(notebookChains(['a'], byId).map((n) => n.id)).toEqual(['a']);
    expect(notebookChains(['b'], byId).map((n) => n.id)).toEqual(['b', 'c']);
    expect(notebookChains(['nope'], byId)).toEqual([]);
  });
});

describe('replicaDocToBody', () => {
  function storedNote(text: string): SaveSphereLocalDoc {
    const doc = createNoteDoc();
    const fragment = doc.getXmlFragment('content');
    const p = new Y.XmlElement('paragraph');
    p.setAttribute('blockId', 'b1');
    fragment.insert(0, [p]);
    const t = new Y.XmlText();
    p.insert(0, [t]);
    t.insert(0, text);
    return { itemId: 'n1', snapshot: updateToBase64(Y.encodeStateAsUpdate(doc)), updates: [], pending: [], baseSeq: 0, lastSeq: 0 };
  }

  it('rebuilds the document from the replica bytes and renders Markdown (a real round trip)', async () => {
    const readDoc = vi.fn(() => ok(storedNote('Hello mirror')));
    const body = await replicaDocToBody(() => ({ readDoc } as never))('n1');
    expect(readDoc).toHaveBeenCalledWith({ itemId: 'n1' });
    expect(body).toContain('Hello mirror');
    expect(body.startsWith('---')).toBe(false);
  });

  it('an item with no stored document renders an empty body', async () => {
    const body = await replicaDocToBody(() => ({ readDoc: () => ok(null) } as never))('n1');
    expect(body).toBe('');
  });

  it('rejects when the replica cannot be read or is absent', async () => {
    await expect(replicaDocToBody(() => ({ readDoc: () => Promise.resolve({ ok: false, error: { code: 'unavailable', message: 'x' } }) } as never))('n1')).rejects.toThrow('unavailable');
    await expect(replicaDocToBody(() => undefined)('n1')).rejects.toThrow('unavailable');
  });
});

describe('MirrorPayloadBuilder: ink sidecars', () => {
  it('carries the SVG sidecars of a note, none for a trashed one, and none when the option is absent', async () => {
    const sidecars = [{ blockId: 'ink1', svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' }];
    const replica = { getItem: vi.fn(() => ok(item())), listCollections: vi.fn(() => ok([])), listAttachments: vi.fn(() => ok([])) };
    const make = (it: SaveSphereLocalItem, withSidecars: boolean) => new MirrorPayloadBuilder({
      replica: () => ({ ...replica, getItem: vi.fn(() => ok(it)) }) as unknown as MirrorReplicaPort, docToBody: async () => 'x\n', ...(withSidecars ? { docToSidecars: async () => sidecars } : {}),
    });
    expect((await make(item(), true).build('n1'))?.inkSidecars).toEqual(sidecars);
    expect((await make(item({ trashedAt: NOW }), true).build('n1'))?.inkSidecars).toBeUndefined();
    expect((await make(item(), false).build('n1'))?.inkSidecars).toBeUndefined();
  });
});

describe('MirrorPayloadBuilder: canvas items (Milestone 990)', () => {
  const files = { svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>', json: '{}\n' };
  const make = (it: SaveSphereLocalItem, withReader: boolean) => {
    const docToBody = vi.fn(async () => 'never\n');
    const docToCanvas = vi.fn(async () => files);
    const builder = new MirrorPayloadBuilder({
      replica: () => ({ getItem: vi.fn(() => ok(it)), listCollections: vi.fn(() => ok([])), listAttachments: vi.fn(() => ok([])) }) as unknown as MirrorReplicaPort,
      docToBody, ...(withReader ? { docToCanvas } : {}),
    });
    return { builder, docToBody, docToCanvas };
  };

  it('a canvas carries its two files and an empty body, and never reads a note body', async () => {
    const { builder, docToBody, docToCanvas } = make(item({ type: 'canvas' as never }), true);
    const payload = await builder.build('n1');
    expect(payload).toMatchObject({ itemId: 'n1', type: 'canvas', trashed: false, body: '', canvas: files });
    expect(payload?.inkSidecars).toBeUndefined();
    expect(docToBody).not.toHaveBeenCalled();
    expect(docToCanvas).toHaveBeenCalledWith('n1');
  });

  it('a trashed canvas sends trashed: true with no files and reads nothing', async () => {
    const { builder, docToCanvas } = make(item({ type: 'canvas' as never, trashedAt: NOW }), true);
    const payload = await builder.build('n1');
    expect(payload).toMatchObject({ type: 'canvas', trashed: true, body: '' });
    expect(payload?.canvas).toBeUndefined();
    expect(docToCanvas).not.toHaveBeenCalled();
  });

  it('is not mirrored (null) while no canvas reader is wired, so the default build is unchanged', async () => {
    expect(await make(item({ type: 'canvas' as never }), false).builder.build('n1')).toBeNull();
  });
});

describe('replicaDocToCanvas (Milestone 994: the default mirror wiring reads a canvas)', () => {
  function storedCanvas(itemId: string): SaveSphereLocalDoc {
    const store = new CanvasStore();
    store.add({ id: 't1', kind: 'text', transform: [10, 10], w: 120, h: 30, text: 'Mirror me </text><script>x</script>' });
    const snapshot = updateToBase64(Y.encodeStateAsUpdate(store.doc));
    return { itemId, snapshot, updates: [], pending: [], baseSeq: 0, lastSeq: 0 };
  }

  it('reads the document BY its canvas doc id and writes the two read-only files (SVG and JSON), escaped', async () => {
    const readDoc = vi.fn(() => ok(storedCanvas('c1')));
    const files = await replicaDocToCanvas(() => ({ readDoc } as never))('c1');
    expect(readDoc).toHaveBeenCalledWith({ itemId: 'c1', docId: 'canvas:c1' });
    expect(files.svg.startsWith('<svg')).toBe(true);
    expect(files.svg).toContain('Mirror me');
    expect(files.svg).not.toContain('<script>');
    const json = JSON.parse(files.json) as { format: string; readOnly: boolean };
    expect(json).toMatchObject({ format: 'dude-savesphere-canvas-mirror', readOnly: true });
  });

  it('an empty or missing canvas document still mirrors as an empty canvas, and an unreadable replica rejects', async () => {
    const files = await replicaDocToCanvas(() => ({ readDoc: () => ok(null) } as never))('c1');
    expect(files.svg).toContain('<svg');
    await expect(replicaDocToCanvas(() => ({ readDoc: () => Promise.resolve({ ok: false, error: { code: 'unavailable', message: 'x' } }) } as never))('c1')).rejects.toThrow('unavailable');
    await expect(replicaDocToCanvas(() => undefined)('c1')).rejects.toThrow('unavailable');
  });

  it('the builder, given this reader, builds a canvas payload for a live canvas item and nothing for a trashed one', async () => {
    const replica = (it: SaveSphereLocalItem) => ({ getItem: vi.fn(() => ok(it)), listCollections: vi.fn(() => ok([])), listAttachments: vi.fn(() => ok([])), readDoc: vi.fn(() => ok(storedCanvas('c1'))) });
    const make = (it: SaveSphereLocalItem) => new MirrorPayloadBuilder({ replica: () => replica(it) as unknown as MirrorReplicaPort, docToBody: async () => 'never', docToCanvas: replicaDocToCanvas(() => replica(it) as never) });
    const live = await make(item({ id: 'c1', type: 'canvas' as never })).build('c1');
    expect(live).toMatchObject({ type: 'canvas', body: '' });
    expect(live?.canvas?.svg).toContain('Mirror me');
    expect((await make(item({ id: 'c1', type: 'canvas' as never, trashedAt: NOW })).build('c1'))?.canvas).toBeUndefined();
  });
});

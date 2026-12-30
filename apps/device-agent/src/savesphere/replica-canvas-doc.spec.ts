import { afterEach, describe, expect, it, vi } from 'vitest';
import { canvasDocId } from '@dude-devtools/savesphere';
import type { SaveSphereReplicaPassage } from '@dude-devtools/contracts/hub';
import { bytesOf, feedEntry, hubItem, makeReplica } from './replica-fixtures.js';
import { cleanupReplicaDirs, makeRuntimeRig } from './replica-runtime-fixtures.js';
import type { RuntimeRig } from './replica-runtime-fixtures.js';
import { SaveSphereRuntimeError } from './replica-runtime.js';

/**
 * A canvas document through the replica (32-SS4, Milestone 994, PD-218, PD-232): the renderer opens `canvas:<itemId>` by doc_id, edits offline, and derives the canvas's search passages itself (the Agent never decodes
 * Yjs). The kinds are `paragraph` (a text element) and `ink` (recognized handwriting), the block id is the element id, a canvas derives no links, and the note flow is untouched.
 */
const closers: Array<() => void> = [];
afterEach(() => { while (closers.length > 0) closers.pop()?.(); });
afterEach(cleanupReplicaDirs);
function setup(): ReturnType<typeof makeReplica> {
  const made = makeReplica();
  closers.push(made.close);
  return made;
}
const page = (ids: string[]) => ({ entries: ids.map((id, i) => feedEntry(i + 1, 'item', id)), nextSeq: ids.length, headSeq: ids.length });
const b64 = (...values: number[]): string => Buffer.from(Uint8Array.from(values)).toString('base64');
const derivedOf = (...passages: Array<[string, 'paragraph' | 'ink', string]>) => ({ passages: passages.map(([blockId, kind, text]) => ({ blockId, kind, text })), links: [] });

describe('a canvas document on the replica', () => {
  it('stores a local update with its derived passages, finds the text and the handwriting offline, and says what each is', () => {
    const { replica } = setup();
    replica.applyFeedPage(page(['c1', 'n1']), { items: [hubItem('c1', { type: 'canvas', title: 'Whiteboard' }), hubItem('n1')] });
    replica.appendLocalUpdate(canvasDocId('c1'), bytesOf(1, 2), { derived: derivedOf(['el_text1', 'paragraph', 'quokka launch plan'], ['stroke-7', 'ink', 'pelican census']) });
    const typed = replica.search('quokka').results[0]!;
    expect(typed.item.id).toBe('c1');
    expect(typed.snippet).toMatchObject({ blockId: 'el_text1', kind: 'paragraph' });
    expect(replica.search('pelican').results[0]!.snippet).toMatchObject({ blockId: 'stroke-7', kind: 'ink' });
    expect(replica.materializeDoc(canvasDocId('c1'))).toMatchObject({ itemId: 'c1', docId: 'canvas:c1', kind: 'canvas' });
    expect(replica.listLinks('c1')).toEqual([]);
    // The note body of a note is a separate flow and still works by its bare item id.
    replica.appendLocalUpdate('n1', bytesOf(3), { derived: { passages: [{ blockId: 'b1', kind: 'paragraph', text: 'zebra crossing' }], links: [{ blockId: 'b1', targetItemId: 'c1' }] } });
    expect(replica.search('zebra').results.map((r) => r.item.id)).toEqual(['n1']);
    expect(replica.search('quokka').results.map((r) => r.item.id)).toEqual(['c1']);
  });

  it('replaces only its own derived rows on every derive and keeps what the Hub fed for the item', () => {
    const { replica } = setup();
    const ocr: SaveSphereReplicaPassage = { kind: 'ocr', blockId: 'p1.art1', text: 'scanned harbour receipt', page: 1, attachmentId: 'att1' };
    replica.applyFeedPage({ entries: [feedEntry(1, 'item', 'c1'), feedEntry(2, 'passages', 'c1')], nextSeq: 2, headSeq: 2 }, {
      items: [hubItem('c1', { type: 'canvas' })], passages: [{ itemId: 'c1', passages: [ocr], truncated: false }],
    });
    replica.appendLocalUpdate(canvasDocId('c1'), bytesOf(1), { derived: derivedOf(['e1', 'paragraph', 'first words']) });
    replica.replaceDerived(canvasDocId('c1'), derivedOf(['e2', 'ink', 'second words']));
    expect(replica.search('first').results).toEqual([]);
    expect(replica.search('second').results[0]!.snippet).toMatchObject({ blockId: 'e2', kind: 'ink' });
    expect(replica.search('harbour').results[0]!.snippet).toMatchObject({ kind: 'ocr' });
    // An empty derive (the canvas was cleared) removes the canvas's rows and still leaves the fed scan text.
    replica.replaceDerived(canvasDocId('c1'), { passages: [], links: [] });
    expect(replica.search('second').results).toEqual([]);
    expect(replica.search('harbour').results).toHaveLength(1);
  });

  it('marks a canvas stale when remote updates or a snapshot arrive, lists it by doc id, and a note by its item id', () => {
    const { replica } = setup();
    replica.applyFeedPage(page(['c1', 'n1']), { items: [hubItem('c1', { type: 'canvas' }), hubItem('n1')] });
    expect(replica.staleDerivedDocs()).toEqual([]);
    replica.applyPulledUpdates(canvasDocId('c1'), [{ seq: 1, bytes: bytesOf(1) }], 1);
    replica.applyPulledUpdates('n1', [{ seq: 1, bytes: bytesOf(2) }], 1);
    expect(replica.staleDerivedDocs().sort()).toEqual(['canvas:c1', 'n1']);
    replica.replaceDerived(canvasDocId('c1'), derivedOf(['e1', 'ink', 'remote handwriting']));
    expect(replica.staleDerivedDocs()).toEqual(['n1']);
    replica.applyDocSnapshot(canvasDocId('c1'), bytesOf(9), 5);
    expect(replica.staleDerivedDocs().sort()).toEqual(['canvas:c1', 'n1']);
    // A local edit alone never marks it stale (the writer derived it).
    replica.replaceDerived(canvasDocId('c1'), { passages: [], links: [] });
    replica.replaceDerived('n1', { passages: [], links: [] });
    replica.appendLocalUpdate(canvasDocId('c1'), bytesOf(4), { derived: derivedOf(['e1', 'paragraph', 'mine']) });
    expect(replica.staleDerivedDocs()).toEqual([]);
  });

  it('refuses a canvas doc id of a note, an unknown item, a canvas derive with links, and derived passages for a pdf-annotations layer', () => {
    const { replica } = setup();
    replica.applyFeedPage(page(['c1', 'n1']), { items: [hubItem('c1', { type: 'canvas' }), hubItem('n1')] });
    expect(() => replica.appendLocalUpdate(canvasDocId('n1'), bytesOf(1), { derived: derivedOf(['e', 'paragraph', 'x']) })).toThrow(expect.objectContaining({ code: 'not-a-note' }));
    expect(() => replica.replaceDerived(canvasDocId('n1'), derivedOf(['e', 'paragraph', 'x']))).toThrow(expect.objectContaining({ code: 'not-a-note' }));
    expect(() => replica.replaceDerived(canvasDocId('ghost'), derivedOf(['e', 'paragraph', 'x']))).toThrow(expect.objectContaining({ code: 'unknown-item' }));
    expect(() => replica.replaceDerived('c1', derivedOf(['e', 'paragraph', 'x']))).toThrow(expect.objectContaining({ code: 'not-a-note' }));
    expect(() => replica.appendLocalUpdate(canvasDocId('c1'), bytesOf(1), { derived: { passages: [], links: [{ blockId: 'e', targetItemId: 'n1' }] } })).toThrow(expect.objectContaining({ code: 'invalid' }));
    expect(replica.outbox().docUpdates.pending).toBe(0);
    expect(replica.search('x').results).toEqual([]);
  });

  it('keeps hostile passage text inert: it is stored and found as plain text, an oversize one is skipped, too many are refused', () => {
    const { replica } = setup();
    replica.applyFeedPage(page(['c1']), { items: [hubItem('c1', { type: 'canvas' })] });
    const hostile = `<img src=x onerror=alert(1)> '); DROP TABLE passages; -- "quoted" NEAR(a b) hostilemarker`;
    replica.appendLocalUpdate(canvasDocId('c1'), bytesOf(1), { derived: derivedOf(['e1', 'paragraph', hostile], ['e2', 'ink', 'x'.repeat(64 * 1024 + 1)]) });
    const hit = replica.search('hostilemarker').results[0]!;
    expect(hit.item.id).toBe('c1');
    expect(hit.snippet!.text).toContain('DROP TABLE');
    expect(replica.search('xxxx').results).toEqual([]);
    expect(() => replica.replaceDerived(canvasDocId('c1'), { passages: Array.from({ length: 10_001 }, (_, i) => ({ blockId: `e${i}`, kind: 'ink', text: 't' })), links: [] })).toThrow(expect.objectContaining({ code: 'limit' }));
    expect(replica.search('hostilemarker').results).toHaveLength(1);
  });
});

describe('a canvas item in lists, search and metadata operations', () => {
  it('filters the list and the search by type canvas, and finds a canvas by its text and handwriting', () => {
    const { replica } = setup();
    replica.applyFeedPage(page(['c1', 'n1', 'f1']), { items: [hubItem('c1', { type: 'canvas', title: 'Board' }), hubItem('n1', { title: 'Note' }), hubItem('f1', { type: 'file', title: 'File' })] });
    replica.appendLocalUpdate(canvasDocId('c1'), bytesOf(1), { derived: derivedOf(['t1', 'paragraph', 'shared marker typed'], ['s1', 'ink', 'shared marker handwritten']) });
    replica.appendLocalUpdate('n1', bytesOf(2), { derived: { passages: [{ blockId: 'b1', kind: 'paragraph', text: 'shared marker in a note' }], links: [] } });
    expect(replica.listItems({ type: 'canvas' }).map((i) => i.id)).toEqual(['c1']);
    expect(replica.listItems({ type: 'note' }).map((i) => i.id)).toEqual(['n1']);
    const hits = replica.search('shared', { type: 'canvas' }).results;
    expect(hits.map((r) => r.item.id)).toEqual(['c1']);
    expect(['paragraph', 'ink']).toContain(hits[0]!.snippet!.kind);
    expect(replica.search('handwritten', { type: 'canvas' }).results[0]!.snippet).toMatchObject({ blockId: 's1', kind: 'ink' });
    expect(replica.search('shared').results.map((r) => r.item.id).sort()).toEqual(['c1', 'n1']);
    expect(() => replica.listItems({ type: 'credential' as 'note' })).toThrow(expect.objectContaining({ code: 'vault-type' }));
  });

  it('edits, trashes, restores, tags and files a canvas item like any other, queueing the operations', () => {
    const { replica } = setup();
    replica.applyFeedPage({ entries: [feedEntry(1, 'item', 'c1')], nextSeq: 1, headSeq: 1 }, { items: [hubItem('c1', { type: 'canvas', title: 'Board' })] });
    expect(replica.editItem('c1', { title: 'Renamed', pinned: true, tags: ['sketch'] })).toMatchObject({ type: 'canvas', title: 'Renamed', pinned: true, tags: ['sketch'], syncState: 'pending' });
    expect(replica.trashItem('c1')).toMatchObject({ type: 'canvas' });
    expect(replica.getItem('c1')?.trashedAt).not.toBeNull();
    expect(replica.listItems({ type: 'canvas' })).toEqual([]);
    expect(replica.listItems({ type: 'canvas', trashed: true }).map((i) => i.id)).toEqual(['c1']);
    expect(replica.restoreItem('c1').trashedAt).toBeNull();
    expect(replica.listOps().length).toBeGreaterThan(0);
    // A canvas is created on a device (Milestone 1080), with an empty document; a file is not.
    const made = replica.createItem({ type: 'canvas', title: 'x' });
    expect(replica.db.prepare('SELECT kind FROM docs WHERE item_id = ?').get(made.id)).toEqual({ kind: 'canvas' });
    expect(() => replica.createItem({ type: 'file' as 'note', title: 'y' })).toThrow(expect.objectContaining({ code: 'invalid' }));
  });
});

describe('a canvas document through the renderer RPC (Milestone 994)', () => {
  async function confirmed(rig: RuntimeRig): Promise<void> {
    rig.runtime.start();
    await rig.runtime.call('savesphere.enable', {});
    await rig.runtime.call('savesphere.confirm', {});
    await vi.waitFor(() => expect(rig.runtime.status().lastRun?.outcome).toMatch(/^(ok|partial)$/));
  }
  const refusal = async (promise: Promise<unknown>): Promise<string> => {
    try { await promise; } catch (error) { if (error instanceof SaveSphereRuntimeError) return error.code; throw error; }
    return 'no-error';
  };

  it('opens by doc_id, edits offline, searches offline and pushes the update with its docId once online', async () => {
    const rig = makeRuntimeRig();
    rig.hub.addItem(hubItem('c1', { type: 'canvas', title: 'Board' }));
    rig.hub.addItem(hubItem('n1'));
    await confirmed(rig);
    rig.manager.set('offline');
    // The first sync fetched the Hub's (empty) canvas state, so the document exists and has nothing pending.
    expect(await rig.runtime.call('savesphere.doc.read', { itemId: 'c1', docId: 'canvas:c1' })).toMatchObject({ itemId: 'c1', pending: [], updates: [] });
    const appended = await rig.runtime.call('savesphere.doc.append', {
      itemId: 'c1', docId: 'canvas:c1', update: b64(5, 5), opId: 'cu1', derived: { passages: [{ blockId: 'el1', kind: 'ink', text: 'platypus handwriting' }], links: [] },
    });
    expect(appended).toMatchObject({ opId: 'cu1', duplicate: false, save: { itemId: 'c1', state: 'locally-saved' } });
    expect(await rig.runtime.call('savesphere.doc.read', { itemId: 'c1', docId: 'canvas:c1' })).toMatchObject({ itemId: 'c1', pending: [{ opId: 'cu1', update: b64(5, 5) }] });
    // The bare item id is the note-body alias, and a canvas has none.
    expect(await rig.runtime.call('savesphere.doc.read', { itemId: 'c1' })).toBeNull();
    const found = await rig.runtime.call('savesphere.items.search', { q: 'platypus' });
    expect(found.results.map((r) => r.item.id)).toEqual(['c1']);
    expect(found.results[0]!.snippet).toMatchObject({ blockId: 'el1', kind: 'ink' });
    // A note keeps working by its item id beside it.
    await rig.runtime.call('savesphere.doc.append', { itemId: 'n1', update: b64(6), derived: { passages: [{ blockId: 'b1', kind: 'paragraph', text: 'narwhal' }], links: [] } });
    expect(await rig.runtime.call('savesphere.doc.read', { itemId: 'n1' })).toMatchObject({ pending: [{ update: b64(6) }] });

    rig.manager.set('online');
    await vi.waitFor(() => expect(rig.runtime.status().save.state).toBe('saved-to-hub'));
    expect(rig.hub.docIdsSeen).toContain('canvas:c1');
    expect([...(rig.hub.docs.get('canvas:c1')?.entries[0]?.bytes ?? [])]).toEqual([5, 5]);
    expect([...(rig.hub.docs.get('n1')?.entries[0]?.bytes ?? [])]).toEqual([6]);
  });

  it('lists a canvas whose remote updates arrived as stale by doc id, and setDerived with that docId clears it', async () => {
    const rig = makeRuntimeRig();
    rig.hub.addItem(hubItem('c1', { type: 'canvas' }));
    await confirmed(rig);
    rig.hub.acceptDocUpdates('c1', [bytesOf(1, 2)], 'canvas:c1');
    await rig.runtime.call('savesphere.syncNow', {});
    await vi.waitFor(async () => expect(await rig.runtime.call('savesphere.doc.stale', {})).toEqual({ itemIds: ['canvas:c1'] }));
    expect(await rig.runtime.call('savesphere.doc.setDerived', { itemId: 'c1', docId: 'canvas:c1', derived: { passages: [{ blockId: 'el1', kind: 'ink', text: 'remote ink' }], links: [] } })).toEqual({ ok: true });
    expect(await rig.runtime.call('savesphere.doc.stale', {})).toEqual({ itemIds: [] });
    expect((await rig.runtime.call('savesphere.items.search', { q: 'remote' })).results.map((r) => r.item.id)).toEqual(['c1']);
  });

  it('refuses a foreign or malformed docId at the parser, and a canvas doc id of a note at the replica', async () => {
    const rig = makeRuntimeRig();
    rig.hub.addItem(hubItem('c1', { type: 'canvas' }));
    rig.hub.addItem(hubItem('n1'));
    await confirmed(rig);
    const call = (method: 'savesphere.doc.read' | 'savesphere.doc.append', p: Record<string, unknown>) => refusal(rig.runtime.call(method, p as never));
    expect(await call('savesphere.doc.read', { itemId: 'c1', docId: 'canvas:c2' })).toBe('invalid-params');
    expect(await call('savesphere.doc.read', { itemId: 'c1', docId: 'pdf-annotations:c1' })).toBe('invalid-params');
    expect(await call('savesphere.doc.append', { itemId: 'c1', docId: 'note-body:c1', update: b64(1) })).toBe('invalid-params');
    expect(await call('savesphere.doc.append', { itemId: 'n1', docId: 'canvas:n1', update: b64(1) })).not.toBe('no-error');
    expect(await rig.runtime.call('savesphere.doc.read', { itemId: 'n1' })).toMatchObject({ itemId: 'n1', pending: [] });
    expect(rig.runtime.status().save.state).toBe('saved-to-hub');
  });
});

import * as Y from 'yjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNoteDoc, extractFromDoc, findDuplicateBlockIds, updateFromBase64, updateToBase64 } from '@dude-devtools/savesphere-doc';
import { CanvasStore } from '@dude-devtools/savesphere-canvas';
import { fakeSaveSphereBridge, type FakeSaveSphereBridge } from '../platform/testing/fake-savesphere-bridge';
import { createDesktopDocTransport } from './desktop-doc.transport';
import { SaveSphereDocSession } from './doc-session';
import { saveStatusFromReplica } from './savesphere-replica-map';

function paragraph(doc: Y.Doc, text: string, blockId: string): void {
  doc.transact(() => {
    const fragment = doc.getXmlFragment('content');
    const p = new Y.XmlElement('paragraph');
    p.setAttribute('blockId', blockId);
    fragment.insert(fragment.length, [p]);
    const t = new Y.XmlText();
    p.insert(0, [t]);
    t.insert(0, text);
  });
}

const updateOf = (build: (doc: Y.Doc) => void): Uint8Array => {
  const doc = createNoteDoc();
  let out: Uint8Array = new Uint8Array();
  doc.on('update', (u: Uint8Array) => { out = out.byteLength === 0 ? u : Y.mergeUpdates([out, u]); });
  build(doc);
  return out;
};

const sessions: SaveSphereDocSession[] = [];
function open(bridge: FakeSaveSphereBridge | undefined, itemId = 'n1') {
  const doc = createNoteDoc();
  const session = new SaveSphereDocSession({ itemId, doc, transport: createDesktopDocTransport({ bridge: () => bridge }), flushDelayMs: 2 });
  sessions.push(session);
  return { doc, session };
}
const texts = (doc: Y.Doc): string[] => extractFromDoc(doc).passages.map((p) => p.text);
const appends = (bridge: FakeSaveSphereBridge) => bridge.calls.filter((c) => c.method === 'appendDocUpdate').map((c) => c.params as { itemId: string; update: string; derived?: { passages: unknown[] } });

afterEach(() => {
  for (const session of sessions.splice(0)) session.destroy();
});

describe('desktop document link (the replica as the editor session\'s Hub)', () => {
  it('goes live offline with the replica\'s content, so the editor can be built', async () => {
    const bridge = fakeSaveSphereBridge();
    bridge.seedItem({ id: 'n1' });
    await bridge.appendDocUpdate({ itemId: 'n1', update: updateToBase64(updateOf((d) => paragraph(d, 'from the replica', 'b1'))) });
    const { doc, session } = open(bridge);
    await vi.waitFor(() => expect(session.synced()).toBe(true));
    expect(session.connection()).toBe('live');
    expect(session.writable()).toBe(true);
    expect(texts(doc)).toEqual(['from the replica']);
  });

  it('writes an edit to the replica as opaque bytes with derived data and shows locally saved, then saved to Hub once the Agent settles', async () => {
    const bridge = fakeSaveSphereBridge();
    bridge.seedItem({ id: 'n1' });
    const { doc, session } = open(bridge);
    await vi.waitFor(() => expect(session.synced()).toBe(true));
    paragraph(doc, 'typed offline', 'b1');
    await vi.waitFor(() => expect(appends(bridge)).toHaveLength(1));
    const sent = appends(bridge)[0]!;
    const replay = createNoteDoc();
    Y.applyUpdate(replay, updateFromBase64(sent.update));
    expect(texts(replay)).toEqual(['typed offline']);
    expect(sent.derived?.passages).toEqual([{ blockId: 'b1', kind: 'paragraph', text: 'typed offline' }]);
    await vi.waitFor(() => expect(session.saveStatus()).toEqual({ state: 'locally-saved', outstanding: 1 }));
    expect(session.lastAckedSeq()).not.toBeNull();

    bridge.settle();
    bridge.emitChanged({ source: 'sync', outbox: true });
    await vi.waitFor(() => expect(session.saveStatus()).toEqual({ state: 'saved-to-hub', outstanding: 0 }));
  });

  it('applies what the Hub changed to the open editor document and refreshes the derived data, without sending it back', async () => {
    const bridge = fakeSaveSphereBridge();
    bridge.seedItem({ id: 'n1' });
    const { doc, session } = open(bridge);
    await vi.waitFor(() => expect(session.synced()).toBe(true));
    await bridge.appendDocUpdate({ itemId: 'n1', update: updateToBase64(updateOf((d) => paragraph(d, 'from the Hub', 'h1'))) });
    const before = appends(bridge).length;
    bridge.emitChanged({ source: 'sync', docs: ['n1'] });
    await vi.waitFor(() => expect(texts(doc)).toEqual(['from the Hub']));
    await vi.waitFor(() => expect(bridge.calls.some((c) => c.method === 'setDerived')).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(appends(bridge)).toHaveLength(before);
  });

  it('repairs duplicate block IDs when a live note opens and stores the repair', async () => {
    const bridge = fakeSaveSphereBridge();
    bridge.seedItem({ id: 'n1' });
    await bridge.appendDocUpdate({ itemId: 'n1', update: updateToBase64(updateOf((d) => { paragraph(d, 'a', 'dup'); paragraph(d, 'b', 'dup'); })) });
    const before = appends(bridge).length;
    const { doc, session } = open(bridge);
    await vi.waitFor(() => expect(session.synced()).toBe(true));
    expect(findDuplicateBlockIds(doc).size).toBe(0);
    expect(appends(bridge)).toHaveLength(before + 1);
  });

  it('leaves a trashed note untouched (no repair)', async () => {
    const bridge = fakeSaveSphereBridge();
    bridge.seedItem({ id: 'n1', trashedAt: '2026-12-01T00:00:00.000Z' });
    await bridge.appendDocUpdate({ itemId: 'n1', update: updateToBase64(updateOf((d) => { paragraph(d, 'a', 'dup'); paragraph(d, 'b', 'dup'); })) });
    const before = appends(bridge).length;
    const { doc, session } = open(bridge);
    await vi.waitFor(() => expect(session.synced()).toBe(true));
    expect(findDuplicateBlockIds(doc).size).toBe(1);
    expect(appends(bridge)).toHaveLength(before);
  });

  it('refuses a missing note and a file item, and reports a build without the bridge as unavailable', async () => {
    const bridge = fakeSaveSphereBridge();
    bridge.seedItem({ id: 'f1', type: 'file' });
    const missing = open(bridge, 'nope');
    await vi.waitFor(() => expect(missing.session.connection()).toBe('refused'));
    expect(missing.session.issue()?.error.kind).toBe('not-found');
    const file = open(bridge, 'f1');
    await vi.waitFor(() => expect(file.session.connection()).toBe('refused'));
    const none = open(undefined);
    expect(none.session.connection()).toBe('unavailable');
  });

  it('shows failed when the replica refuses a change and sends it again on Retry', async () => {
    const bridge = fakeSaveSphereBridge();
    bridge.seedItem({ id: 'n1' });
    const { doc, session } = open(bridge);
    await vi.waitFor(() => expect(session.synced()).toBe(true));
    const original = bridge.appendDocUpdate;
    bridge.appendDocUpdate = () => Promise.resolve({ ok: false, error: { code: 'not-found', message: 'gone' } });
    paragraph(doc, 'kept in the editor', 'b1');
    await vi.waitFor(() => expect(session.saveStatus().state).toBe('failed'));
    expect(session.issue()).not.toBeNull();
    bridge.appendDocUpdate = original;
    session.retry();
    await vi.waitFor(() => expect(session.saveStatus().state).toBe('locally-saved'));
    const replay = createNoteDoc();
    for (const call of appends(bridge)) Y.applyUpdate(replay, updateFromBase64(call.update));
    expect(texts(replay)).toEqual(['kept in the editor']);
  });
});

describe('replica save state to the PD-164 chip', () => {
  it('maps every state, including locally saved, and clamps the count', () => {
    for (const state of ['locally-saved', 'pending-upload', 'saved-to-hub', 'failed'] as const) {
      expect(saveStatusFromReplica({ state, outstanding: 2 })).toEqual({ state, outstanding: 2 });
    }
    expect(saveStatusFromReplica({ state: 'saved-to-hub', outstanding: -1 })).toEqual({ state: 'saved-to-hub', outstanding: 0 });
  });
});

/**
 * The fake bridge keys a document by item id; a canvas is addressed by `canvas:<itemId>` (Milestone 994), so these cases wrap the fake with a bridge that keys by `docId ?? itemId`, like the Agent,
 * and records the exact parameters.
 */
function canvasBridge() {
  const bridge = fakeSaveSphereBridge();
  const docs = new Map<string, Array<{ opId: string; update: string }>>();
  const appended: Array<{ itemId: string; docId?: string; update: string; derived?: { passages: Array<{ blockId: string; kind: string; text: string }>; links: unknown[] } }> = [];
  const derived: Array<{ itemId: string; docId?: string; derived: { passages: unknown[]; links: unknown[] } }> = [];
  const reads: Array<{ itemId: string; docId?: string }> = [];
  bridge.readDoc = (p) => {
    reads.push(p);
    const pending = docs.get(p.docId ?? p.itemId);
    return Promise.resolve({ ok: true, result: pending === undefined ? null : { itemId: p.itemId, snapshot: null, updates: [], pending: [...pending], baseSeq: 0, lastSeq: 0 } });
  };
  bridge.appendDocUpdate = (p) => {
    appended.push(p);
    const key = p.docId ?? p.itemId;
    const list = docs.get(key) ?? [];
    list.push({ opId: `op${appended.length}`, update: p.update });
    docs.set(key, list);
    return Promise.resolve({ ok: true, result: { opId: `op${appended.length}`, duplicate: false, save: { itemId: p.itemId, state: 'locally-saved', outstanding: 1, conflict: false, error: null } } });
  };
  bridge.setDerived = (p) => { derived.push(p); return Promise.resolve({ ok: true, result: { ok: true as const } }); };
  /** What the Agent would hold after the Hub's updates arrived (a numbered update the replica stored). */
  const arrive = (key: string, update: Uint8Array): void => { const list = docs.get(key) ?? []; list.push({ opId: `hub${list.length}`, update: updateToBase64(update) }); docs.set(key, list); };
  return { bridge, appended, derived, reads, arrive };
}

const canvasSessions: Array<{ destroy(): void }> = [];
afterEach(() => { for (const s of canvasSessions.splice(0)) s.destroy(); });
/** `docId` defaults to the item's canvas doc id; `null` opens the note-body alias. */
function openCanvas(bridge: FakeSaveSphereBridge, itemId: string, docId: string | null = `canvas:${itemId}`) {
  const store = new CanvasStore();
  const session = new SaveSphereDocSession({ itemId, ...(docId === null ? {} : { docId }), doc: store.doc, transport: createDesktopDocTransport({ bridge: () => bridge }), flushDelayMs: 2 });
  canvasSessions.push(session);
  return { store, session };
}
const textElement = (id: string, text: string) => ({ id, kind: 'text' as const, transform: [0, 0] as [number, number], w: 100, h: 30, text });

describe('desktop document link: a canvas document (Milestone 994)', () => {
  it('opens canvas:<itemId> by doc id, echoes the doc in `opened`, and goes live offline', async () => {
    const { bridge, reads } = canvasBridge();
    bridge.seedItem({ id: 'c1', type: 'canvas' });
    const control: unknown[] = [];
    const link = createDesktopDocTransport({ bridge: () => bridge }).start({ welcome: () => undefined, control: (m) => { control.push(m); }, frame: () => undefined, down: () => undefined });
    link.sendControl({ type: 'open', channel: 7, item: 'c1', doc: 'canvas:c1' });
    await vi.waitFor(() => expect(control).toHaveLength(1));
    expect(control[0]).toEqual({ type: 'opened', channel: 7, item: 'c1', doc: 'canvas:c1', seq: 0 });
    expect(reads).toEqual([{ itemId: 'c1', docId: 'canvas:c1' }]);
    // A note's open echoes no doc, as the Hub's does not.
    bridge.seedItem({ id: 'n1' });
    link.sendControl({ type: 'open', channel: 8, item: 'n1' });
    await vi.waitFor(() => expect(control).toHaveLength(2));
    expect(control[1]).toEqual({ type: 'opened', channel: 8, item: 'n1', seq: 0 });
    link.stop();
  });

  it('writes a local edit to the replica with the docId and the derived passages, hostile text included, and no links', async () => {
    const { bridge, appended } = canvasBridge();
    bridge.seedItem({ id: 'c1', type: 'canvas' });
    const { store, session } = openCanvas(bridge, 'c1');
    await vi.waitFor(() => expect(session.synced()).toBe(true));
    expect(session.connection()).toBe('live');
    const hostile = `<script>alert(1)</script> '); DROP TABLE passages; -- \u0000 quokka`;
    store.add(textElement('el1', hostile));
    await vi.waitFor(() => expect(appended.length).toBeGreaterThan(0));
    expect(appended.every((a) => a.itemId === 'c1' && a.docId === 'canvas:c1')).toBe(true);
    const last = appended.at(-1)!;
    expect(last.derived!.links).toEqual([]);
    expect(last.derived!.passages).toEqual([{ blockId: 'el1', kind: 'paragraph', text: '<script>alert(1)</script> \'); DROP TABLE passages; -- quokka' }]);
    // What was appended rebuilds the same canvas.
    const replay = new CanvasStore();
    for (const a of appended) Y.applyUpdate(replay.doc, updateFromBase64(a.update));
    expect(replay.get('el1')).toBeDefined();
  });

  it('applies what the Hub changed to the open canvas and re-derives its passages with the docId, without sending it back', async () => {
    const { bridge, appended, derived, arrive } = canvasBridge();
    bridge.seedItem({ id: 'c1', type: 'canvas' });
    const { store, session } = openCanvas(bridge, 'c1');
    await vi.waitFor(() => expect(session.synced()).toBe(true));
    const remote = new CanvasStore();
    const remoteUpdates: Uint8Array[] = [];
    remote.doc.on('update', (u: Uint8Array) => remoteUpdates.push(u));
    remote.add(textElement('hub1', 'typed on another device'));
    for (const u of remoteUpdates) arrive('canvas:c1', u);
    bridge.emitChanged({ source: 'sync', docs: ['c1'] });
    await vi.waitFor(() => expect(store.get('hub1')).toBeDefined());
    await vi.waitFor(() => expect(derived).toHaveLength(1));
    expect(derived[0]).toMatchObject({ itemId: 'c1', docId: 'canvas:c1' });
    expect(derived[0]!.derived.passages).toEqual([{ blockId: 'hub1', kind: 'paragraph', text: 'typed on another device' }]);
    expect(derived[0]!.derived.links).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(appended).toEqual([]);
  });

  it('does not misroute: a canvas doc id of a note, a note open of a canvas, another item\'s canvas id and an annotation layer are all refused and write nothing', async () => {
    const { bridge, appended, reads } = canvasBridge();
    bridge.seedItem({ id: 'n1' });
    bridge.seedItem({ id: 'c1', type: 'canvas' });
    const cardOfNote = openCanvas(bridge, 'n1');
    await vi.waitFor(() => expect(cardOfNote.session.connection()).toBe('refused'));
    // The link's own answer for each refusal.
    const control: Array<{ type: string; code?: string }> = [];
    const link = createDesktopDocTransport({ bridge: () => bridge }).start({ welcome: () => undefined, control: (m) => { control.push(m as never); }, frame: () => undefined, down: () => undefined });
    link.sendControl({ type: 'open', channel: 1, item: 'n1', doc: 'canvas:n1' });
    await vi.waitFor(() => expect(control).toHaveLength(1));
    link.sendControl({ type: 'open', channel: 2, item: 'c1' });
    await vi.waitFor(() => expect(control).toHaveLength(2));
    link.sendControl({ type: 'open', channel: 3, item: 'c1', doc: 'canvas:n1' });
    link.sendControl({ type: 'open', channel: 4, item: 'c1', doc: 'pdf-annotations:att1:abc' });
    await vi.waitFor(() => expect(control).toHaveLength(4));
    expect(control.map((m) => [m.type, m.code])).toEqual([['doc-error', 'unsupported-type'], ['doc-error', 'unsupported-type'], ['doc-error', 'unavailable'], ['doc-error', 'unavailable']]);
    link.stop();
    const noteOfCanvas = openCanvas(bridge, 'c1', null);
    await vi.waitFor(() => expect(noteOfCanvas.session.connection()).toBe('refused'));
    const foreign = openCanvas(bridge, 'c1', 'canvas:n1');
    await vi.waitFor(() => expect(foreign.session.connection()).toBe('refused'));
    const layer = openCanvas(bridge, 'c1', 'pdf-annotations:att1:abc');
    await vi.waitFor(() => expect(layer.session.connection()).toBe('refused'));
    expect(appended).toEqual([]);
    expect(reads).toEqual([]);
  });

  it('refuses a vault or unknown item for a canvas doc id and never reads a document', async () => {
    const { bridge, appended, reads } = canvasBridge();
    const missing = openCanvas(bridge, 'ghost');
    await vi.waitFor(() => expect(missing.session.connection()).toBe('refused'));
    expect(missing.session.issue()?.error.kind).toBe('not-found');
    // The replica never holds a vault item, so its `getItem` answers null: same refusal.
    const vault = openCanvas(bridge, 'vault1');
    await vi.waitFor(() => expect(vault.session.connection()).toBe('refused'));
    expect(appended).toEqual([]);
    expect(reads).toEqual([]);
  });
});

describe('desktop document link: a PDF annotation layer (Milestone 1104)', () => {
  const LAYER = `pdf-annotations:att1:${'a'.repeat(64)}`;

  it('opens the layer of a file item, appends without derived data, and keeps the last change made before the page is left', async () => {
    const bridge = fakeSaveSphereBridge();
    bridge.seedItem({ id: 'f1', type: 'file' });
    const doc = new Y.Doc();
    const session = new SaveSphereDocSession({ itemId: 'f1', docId: LAYER, doc, transport: createDesktopDocTransport({ bridge: () => bridge }), flushDelayMs: 60_000 });
    await vi.waitFor(() => expect(session.synced()).toBe(true));
    doc.getMap('pages').set('0', 'highlight');
    // Leaving at once: the buffered change is flushed and the link stops in the same turn.
    session.destroy();
    await vi.waitFor(() => expect(appends(bridge)).toHaveLength(1));
    expect(appends(bridge)[0]).toEqual({ itemId: 'f1', docId: LAYER, update: expect.any(String) });
    const replay = new Y.Doc();
    Y.applyUpdate(replay, updateFromBase64(appends(bridge)[0]!.update));
    expect(replay.getMap('pages').get('0')).toBe('highlight');
    expect(bridge.calls.some((c) => c.method === 'setDerived')).toBe(false);
  });
});

import * as Y from 'yjs';
import { describe, expect, it, vi } from 'vitest';
import { updateToBase64 } from '@dude-devtools/savesphere-doc';
import { CanvasStore, canvasCardItemIds, cardData, type ElementInit } from '@dude-devtools/savesphere-canvas';
import type { SaveSphereLocalDoc } from '@dude-devtools/contracts';
import { ReplicaDocApplier, type ReplicaDocIo } from './replica-doc-applier';

/**
 * The desktop Agent replica leg of the canvas offline additive-merge matrix (32-SS4, Milestone 995, PD-233). The replica applier is the real one, opened by doc id (`canvas:c1`): the Agent's stored bytes in,
 * the Hub's updates applied by `syncRemote` under the remote origin, local edits arriving as session frames and appended with their derived passages and the doc id. The Android document and the Hub web client are
 * plain `Y.Doc`s whose updates the stored log carries in. Every scenario is delivered in every order of its three events, and the "offline edit, then reconnect" case opens the applier with its edits already
 * pending. Every order must end in the same document; the applier must append exactly its own edits and never send the others back.
 */
const SAVE = { itemId: 'c1', state: 'locally-saved' as const, outstanding: 1, conflict: false, error: null };
const CANVAS = 'canvas:c1';
const ok = <T>(result: T) => Promise.resolve({ ok: true as const, result });

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]));
}

const shape = (id: string, x: number): ElementInit => ({ id, kind: 'shape', transform: [x, 0], w: 80, h: 60, data: { shape: 'rectangle' }, style: { stroke: '#ffffff', sw: 2 } });
const text = (id: string, body: string): ElementInit => ({ id, kind: 'text', transform: [0, 200], w: 200, h: 40, text: body });
const card = (id: string, item: string): ElementInit => ({ id, kind: 'card', transform: [0, 0], w: 200, h: 100, data: cardData(item) });

function baseStore(): CanvasStore {
  const s = new CanvasStore();
  s.doc.clientID = 7;
  s.addMany([shape('sh1', 0), shape('sh2', 100), text('tx1', 'first words'), card('k1', 'n1'), card('k2', 'n2')]);
  return s;
}
const BASE = Y.encodeStateAsUpdate(baseStore().doc);

/** A replica of the base with its own client id, and the updates its edits make. */
function fork(clientID: number): { store: CanvasStore; edit(run: (s: CanvasStore) => void): Uint8Array[] } {
  const doc = new Y.Doc();
  doc.clientID = clientID;
  Y.applyUpdate(doc, BASE);
  const store = new CanvasStore(doc);
  return {
    store,
    edit(run) {
      const out: Uint8Array[] = [];
      const on = (u: Uint8Array): void => void out.push(u);
      doc.on('update', on);
      run(store);
      doc.off('update', on);
      return out;
    },
  };
}

/** The replica's stored log, which the Agent fills from the Hub. */
function makeIo(pending: readonly Uint8Array[] = []) {
  const stored: SaveSphereLocalDoc = {
    itemId: 'c1', snapshot: updateToBase64(BASE), updates: [], pending: pending.map((u, i) => ({ opId: `p${i}`, update: updateToBase64(u) })), baseSeq: 0, lastSeq: 0,
  };
  const appended: Array<{ itemId: string; docId?: string; update: string; derived?: { passages: Array<{ blockId: string; kind: string; text: string }>; links: unknown[] } }> = [];
  const io = {
    readDoc: vi.fn(() => ok(structuredClone(stored))),
    appendDocUpdate: vi.fn((p: (typeof appended)[number]) => { appended.push(p); return ok({ opId: `op${appended.length}`, duplicate: false, save: SAVE }); }),
    setDerived: vi.fn(() => ok({ ok: true as const })),
    getItem: vi.fn(() => ok(null)),
    getSaveStates: vi.fn(() => ok([SAVE])),
    listStaleDerived: vi.fn(() => ok({ itemIds: [] as string[] })),
  };
  const deliver = (updates: readonly Uint8Array[]): void => {
    for (const u of updates) stored.updates.push({ seq: stored.updates.length + 1, update: updateToBase64(u) });
    stored.lastSeq = stored.updates.length;
  };
  return { io: io as unknown as ReplicaDocIo & typeof io, appended, deliver };
}

const canonical = (doc: Y.Doc): string => new CanvasStore(doc).canonicalJson();
const storeOf = (doc: Y.Doc): CanvasStore => new CanvasStore(doc);

interface Event {
  name: string;
  run(applier: ReplicaDocApplier, deliver: (u: readonly Uint8Array[]) => void): Promise<void>;
}
const sessionEvent = (name: string, updates: readonly Uint8Array[]): Event => ({
  name,
  run: async (applier) => {
    for (const u of updates) expect(await applier.applyFromSession(u)).toMatchObject({ ok: true });
  },
});
const remoteEvent = (name: string, updates: readonly Uint8Array[]): Event => ({
  name,
  run: async (applier, deliver) => {
    deliver(updates);
    await applier.syncRemote();
  },
});

/** Each order on a fresh applier; every order gives the same document, and `check` sees what each applier appended. */
async function inEveryOrder(events: readonly Event[], check: (applier: ReplicaDocApplier, appended: ReturnType<typeof makeIo>['appended']) => void, pending: readonly Uint8Array[] = []): Promise<Y.Doc> {
  let first: Y.Doc | undefined;
  let want = '';
  for (const order of permutations(events)) {
    const { io, appended, deliver } = makeIo(pending);
    const applier = await ReplicaDocApplier.open(io, 'c1', { docId: CANVAS, repair: false });
    for (const event of order) await event.run(applier, deliver);
    await applier.idle();
    const label = order.map((e) => e.name).join(' > ');
    if (first === undefined) {
      first = new Y.Doc();
      Y.applyUpdate(first, Y.encodeStateAsUpdate(applier.doc));
      want = canonical(first);
    } else expect(canonical(applier.doc), label).toBe(want);
    check(applier, appended);
    applier.dispose();
  }
  return first!;
}

describe('Agent replica canvas merge matrix (the real ReplicaDocApplier)', () => {
  it('agent, android and Hub web edits of every kind arrive in every order: one document, the union, and only the agent\'s own edits are appended (with the doc id, passages and no links)', async () => {
    const agent = fork(1101).edit((s) => s.addMany([shape('a-sh', 300), text('a-tx', 'agent zebra'), card('a-k', 'n3')]));
    const android = fork(2202).edit((s) => { s.addMany([shape('b-sh', 400), text('b-tx', 'android yak')]); s.move(['sh1'], 5, 5); });
    const web = fork(3303).edit((s) => { s.addMany([card('w-k', 'n4')]); s.restyle(['sh2'], { fill: '#ff0000' }); });
    const doc = await inEveryOrder(
      [sessionEvent('agent', agent), remoteEvent('android', android), remoteEvent('web', web)],
      (_applier, appended) => {
        expect(appended).toHaveLength(agent.length); // the agent's own transactions, never the Hub's or Android's
        for (const a of appended) {
          expect(a.itemId).toBe('c1');
          expect(a.docId).toBe(CANVAS);
          expect(a.derived!.links).toEqual([]);
        }
      },
    );
    const s = storeOf(doc);
    for (const id of ['a-sh', 'a-tx', 'a-k', 'b-sh', 'b-tx', 'w-k', 'sh1', 'sh2', 'tx1', 'k1', 'k2']) expect(s.has(id), id).toBe(true);
    expect(s.size).toBe(5 + 3 + 2 + 1);
    expect(s.map.get('sh1')!.get('x')).toEqual([5, 5]);
    expect(s.get('sh2')!.style).toMatchObject({ fill: '#ff0000' });
    expect(canvasCardItemIds(doc)).toEqual(['n1', 'n2', 'n3', 'n4']);
  });

  it('delete wins over a concurrent move, restyle and text edit, and a card removal and re-add keep the item', async () => {
    const node = (s: CanvasStore, id: string): Y.XmlText => (s.fragment(id)!.get(0) as Y.XmlElement).get(0) as Y.XmlText;
    const agent = fork(1101).edit((s) => { s.remove(['sh1', 'tx1', 'k1']); });
    const android = fork(2202).edit((s) => { s.move(['sh1'], 40, 40); s.restyle(['sh1'], { fill: '#00ff00' }); node(s, 'tx1').insert(0, 'LATE '); s.addMany([card('k1-again', 'n1')]); });
    const web = fork(3303).edit((s) => { s.reorder(['sh1'], 'front'); s.move(['sh2'], 1, 1); });
    const doc = await inEveryOrder([sessionEvent('agent', agent), remoteEvent('android', android), remoteEvent('web', web)], (_a, appended) => expect(appended).toHaveLength(agent.length));
    const s = storeOf(doc);
    expect(s.has('sh1')).toBe(false);
    expect(s.has('tx1')).toBe(false);
    expect(s.has('k1')).toBe(false);
    expect(canvasCardItemIds(doc)).toEqual(['n1', 'n2']); // the item n1 is still carded: by the card the android added while the agent removed the other
  });

  it('offline edit then reconnect: the agent\'s edits are already pending when the applier opens, the Hub and Android updates arrive afterwards in every order, and nothing is sent twice', async () => {
    const agent = fork(1101).edit((s) => { s.addMany([shape('off-sh', 500), text('off-tx', 'edited offline')]); s.remove(['k2']); });
    const android = fork(2202).edit((s) => { s.addMany([card('k2-b', 'n2')]); s.move(['sh2'], 7, 7); });
    const web = fork(3303).edit((s) => { s.addMany([text('web-tx', 'from the hub')]); s.remove(['sh1']); });
    const doc = await inEveryOrder(
      [remoteEvent('android', android), remoteEvent('web', web)],
      (applier, appended) => {
        expect(appended).toEqual([]); // pending edits are the Agent's stored outbox: opening and syncing never re-appends them
        expect(applier.docId).toBe(CANVAS);
      },
      agent,
    );
    const s = storeOf(doc);
    for (const id of ['off-sh', 'off-tx', 'k2-b', 'web-tx', 'sh2']) expect(s.has(id), id).toBe(true);
    expect(s.has('sh1')).toBe(false);
    expect(s.has('k2')).toBe(false);
    expect(canvasCardItemIds(doc)).toEqual(['n1', 'n2']);
    expect(s.map.get('sh2')!.get('x')).toEqual([107, 7]);
  });
});

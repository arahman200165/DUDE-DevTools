import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { CANVAS_LIMITS, CanvasStore, cardData, chunkElements, type ElementInit } from '@dude-devtools/savesphere-canvas';
import { canvasDocId } from '@dude-devtools/savesphere';
import { DOC_UPDATE_CEILING_BYTES, captureUpdates } from '@dude-devtools/savesphere-doc';
import { openNotesFixture } from '../notes-fixture.js';
import { MATERIALIZE_QUIET_MS } from './materializer.js';
import { blocksOf, manualScheduler } from './doc-test-helpers.js';
import type { DocStore } from './doc-store.js';
import { createDocServices } from './wire.js';

/**
 * The Hub web leg of the canvas offline additive-merge matrix (32-SS4, Milestone 995). The Hub is the third replica: the real document store, the card-link indexer and the passage indexer on a real
 * `savesphere.db`, driven by two client replicas labelled `agent` (the desktop replica) and `android` (the Android WebView document) and by the Hub web client itself (`web`); the clients are plain `Y.Doc`s here
 * (their own paths are in `packages/savesphere-canvas/src/merge-matrix.spec.ts`, `apps/web/.../replica-doc-applier.spec.ts`, `apps/device-agent` and `packages/savesphere-editor`). Each scenario makes its
 * offline edits from one shared base and pushes the three bundles to a fresh Hub in EVERY order; the Hub's document, the card LINKS derived from it and the text PASSAGES derived from it must be identical
 * whatever the order; then each client reconnects (pulls everything it lacks through `pullUpdates`) and must hold exactly the Hub's document.
 */
interface Fixture extends ReturnType<typeof openNotesFixture> {
  docs: DocStore;
  tick: () => void;
  item(id: string, type?: string): string;
}
const open: Fixture[] = [];
afterEach(() => { for (const f of open.splice(0)) { f.docs.dispose(); f.close(); } });

const REF = (id: string) => ({ itemId: id, docId: canvasDocId(id) });

function fixture(): Fixture {
  const base = openNotesFixture('2026-12-12T00:00:00.000Z');
  const clock = { t: base.now() };
  const scheduler = manualScheduler(clock);
  const docs = createDocServices({ ctx: base.ctx, links: base.links, scheduler });
  const iso = (): string => new Date(base.now()).toISOString();
  const f: Fixture = {
    ...base, docs,
    tick: () => scheduler.advance(MATERIALIZE_QUIET_MS),
    item(id, type = 'note') {
      base.db.prepare('INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, ?, ?, ?, ?)').run(id, type, `Item ${id}`, iso(), iso());
      if (type === 'canvas') docs.ensureDoc(REF(id));
      return id;
    },
  };
  open.push(f);
  return f;
}

const CLIENT = { agent: 1101, android: 2202, web: 3303 } as const;
type Role = keyof typeof CLIENT;
const ROLES: readonly Role[] = ['agent', 'android', 'web'];
const DEVICE: Record<Role, string> = { agent: 'dev-agent', android: 'dev-android', web: 'web-owner' };

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]));
}

const shape = (id: string, x: number, y = 0): ElementInit => ({ id, kind: 'shape', transform: [x, y], w: 80, h: 60, data: { shape: 'rectangle' }, style: { stroke: '#ffffff', sw: 2 } });
const text = (id: string, body: string): ElementInit => ({ id, kind: 'text', transform: [0, 300], w: 200, h: 40, text: body });
const card = (id: string, item: string): ElementInit => ({ id, kind: 'card', transform: [0, 0], w: 200, h: 100, data: cardData(item) });
const textNode = (s: CanvasStore, id: string): Y.XmlText => (s.fragment(id)!.get(0) as Y.XmlElement).get(0) as Y.XmlText;

/** The base: a frame with a card inside, two cards (items n1 and n2), two texts, two shapes. */
function baseUpdates(): Uint8Array[] {
  const s = new CanvasStore();
  s.doc.clientID = 7;
  return captureUpdates(s.doc, () => {
    s.addMany([
      { id: 'fr', kind: 'frame', transform: [0, 0], w: 800, h: 600, style: { title: 'Frame' } },
      { ...card('card-n3', 'n3'), parent: 'fr' },
      card('card-n1', 'n1'), card('card-n2', 'n2'),
      text('tx1', 'first words'), text('tx2', 'second words'),
      shape('sh1', 0), shape('sh2', 100),
    ]);
  });
}
const BASE = baseUpdates();
const BASE_STATE = ((): Uint8Array => {
  const d = new Y.Doc();
  for (const u of BASE) Y.applyUpdate(d, u);
  return Y.encodeStateAsUpdate(d);
})();

function client(role: Role): { store: CanvasStore; edit(run: (s: CanvasStore) => void): Uint8Array[] } {
  const doc = new Y.Doc();
  doc.clientID = CLIENT[role];
  Y.applyUpdate(doc, BASE_STATE);
  const store = new CanvasStore(doc);
  return { store, edit: (run) => captureUpdates(doc, () => run(store)) };
}

const hubStore = (f: Fixture, id: string): CanvasStore => {
  const s = new CanvasStore();
  Y.applyUpdate(s.doc, f.docs.getState(REF(id)).state);
  return s;
};
const targets = (f: Fixture, canvas: string): string[] => f.links.listFrom(canvas).map((l) => l.toItemId ?? '').sort();
const passages = (f: Fixture, id: string): Array<[string, string]> => blocksOf(f.db, id).map((b) => [b.block_id, b.text]).sort((a, b) => a[0].localeCompare(b[0])) as Array<[string, string]>;

type Edits = Partial<Record<Role, (s: CanvasStore) => void>>;

interface Outcome {
  doc: CanvasStore;
  links: string[];
  passages: Array<[string, string]>;
  f: Fixture;
}

/** Push the three offline bundles to a fresh Hub in every order, require one outcome, reconnect every client, and return the (first) outcome. */
function inEveryOrder(edits: Edits): Outcome {
  const bundles = Object.fromEntries(ROLES.map((r) => [r, client(r).edit(edits[r] ?? (() => undefined))])) as Record<Role, Uint8Array[]>;
  let first: Outcome | undefined;
  let want: { json: string; links: string[]; passages: Array<[string, string]> } | undefined;
  for (const order of permutations([...ROLES])) {
    const f = fixture();
    for (const id of ['n1', 'n2', 'n3', 'n4', 'n5', 'n6']) f.item(id);
    f.item('c1', 'canvas');
    for (const u of BASE) f.docs.applyUpdate(REF('c1'), u, 'base');
    f.tick();
    for (const role of order) {
      for (const u of bundles[role]) f.docs.applyUpdate(REF('c1'), u, DEVICE[role]);
      f.tick();
    }
    const doc = hubStore(f, 'c1');
    const got = { json: doc.canonicalJson(), links: targets(f, 'c1'), passages: passages(f, 'c1') };
    if (want === undefined) {
      want = got;
      first = { doc, links: got.links, passages: got.passages, f };
    } else expect(got, order.join(' > ')).toEqual(want);
    // the derived rows are a function of the merged document alone
    expect(got.links).toEqual(derivedItems(doc));
    // every client reconnects: it pulls the log from 0 and holds exactly the Hub's document
    for (const role of ROLES) {
      const c = client(role);
      for (const u of bundles[role]) Y.applyUpdate(c.store.doc, u, 'self');
      for (const pulled of f.docs.pullUpdates(REF('c1'), 0, 100_000).updates) Y.applyUpdate(c.store.doc, pulled.update, 'remote');
      expect(c.store.canonicalJson(), `${role} after reconnect, order ${order.join(' > ')}`).toBe(want.json);
    }
  }
  return first!;
}

/** The items the merged document's cards name (the oracle: read from the store, independent of the indexer), minus none: every item here is an ordinary one. */
const derivedItems = (doc: CanvasStore): string[] => [...new Set(doc.list().filter((e) => e.kind === 'card').map((e) => (e.data as { item?: string } | undefined)?.item).filter((v): v is string => typeof v === 'string' && v !== 'c1'))].sort();

describe('Hub canvas merge matrix: documents, card links and passages follow the merged document in every push order', () => {
  it('each client adds elements of several kinds (cards, text, shapes): the union, links to every item carded, passages for every text', () => {
    const m = inEveryOrder({
      agent: (s) => s.addMany([card('a-card', 'n4'), text('a-tx', 'agent zebra'), shape('a-sh', 300)]),
      android: (s) => s.addMany([card('b-card', 'n5'), text('b-tx', 'android yak'), shape('b-sh', 400)]),
      web: (s) => s.addMany([card('w-card', 'n6'), text('w-tx', 'web walrus'), shape('w-sh', 500)]),
    });
    expect(m.doc.size).toBe(8 + 9);
    expect(m.links).toEqual(['n1', 'n2', 'n3', 'n4', 'n5', 'n6']);
    expect(m.passages.map(([id]) => id)).toEqual(['a-tx', 'b-tx', 'tx1', 'tx2', 'w-tx']);
    expect(m.f.search.search({ q: 'walrus' }).results.map((r) => r.item.id)).toEqual(['c1']);
    expect(m.f.links.backlinks('n5').links.map((l) => l.fromItemId)).toEqual(['c1']);
  });

  it('the last card for an item: removed on one client while another adds a new card for it, the link stays; removed by two clients, the link goes; a card inside a deleted frame goes with it', () => {
    const m = inEveryOrder({
      agent: (s) => s.remove(['card-n1', 'card-n2']),
      android: (s) => s.addMany([card('n1-again', 'n1')]),
      web: (s) => s.remove(['card-n2', 'fr'], { deleteChildren: true }),
    });
    expect(m.links).toEqual(['n1']); // n2 removed twice, n3 went with its frame, n1 re-carded concurrently
    expect(m.f.links.backlinks('n1').links.map((l) => l.fromItemId)).toEqual(['c1']);
    expect(m.f.links.backlinks('n2').links).toEqual([]);
    expect(m.f.links.backlinks('n3').links).toEqual([]);
  });

  it('delete wins over a text edit and over a move; the passage of the deleted text is gone and the other keeps both edits', () => {
    const m = inEveryOrder({
      agent: (s) => s.remove(['tx1']),
      android: (s) => {
        textNode(s, 'tx1').insert(0, 'LATE ');
        textNode(s, 'tx2').insert(0, 'android: ');
        s.move(['tx1', 'sh1'], 9, 9);
      },
      web: (s) => textNode(s, 'tx2').insert(textNode(s, 'tx2').length, ' +web'),
    });
    expect(m.doc.has('tx1')).toBe(false);
    expect(m.passages).toEqual([['tx2', 'android: second words +web']]);
    expect(m.doc.map.get('sh1')!.get('x')).toEqual([9, 9]);
  });

  it('a connector to a shape deleted elsewhere stays and is free; concurrent z changes keep every element once; the Hub log replays to the same document', () => {
    const m = inEveryOrder({
      agent: (s) => {
        s.addMany([{ id: 'cn', kind: 'connector', pointA: [0, 0], pointB: [50, 50], bindA: 'sh1', bindB: 'sh2' }]);
        s.reorder(['sh1'], 'front');
      },
      android: (s) => {
        s.remove(['sh2']);
        s.reorder(['sh1'], 'back');
      },
      web: (s) => s.reorder(['tx1', 'tx2'], 'front'),
    });
    expect(m.doc.has('cn')).toBe(true);
    expect(m.doc.connector('cn')!.bBound).toBe(false);
    expect(m.doc.connector('cn')!.aBound).toBe(true);
    expect(new Set(m.doc.ids()).size).toBe(m.doc.size);
  });
});

describe('Hub canvas caps and the sync limits under merge', () => {
  it('a 300-element paste is one update under the 64 KiB transaction rule and far under the Hub\'s 256 KiB update ceiling; the Hub accepts it and derives the rows', () => {
    const f = fixture();
    f.item('c1', 'canvas');
    f.item('n1');
    const writer = new CanvasStore();
    const pasted: ElementInit[] = Array.from({ length: 300 }, (_, i) => (i % 3 === 0 ? text(`t${i}`, `paste words ${i}`) : i % 3 === 1 ? card(`k${i}`, 'n1') : shape(`s${i}`, i * 10)));
    const updates = captureUpdates(writer.doc, () => writer.addMany(pasted));
    expect(updates).toHaveLength(1);
    expect(updates[0]!.length).toBeLessThan(64 * 1024);
    expect(updates[0]!.length).toBeLessThan(DOC_UPDATE_CEILING_BYTES);
    f.docs.applyUpdate(REF('c1'), updates[0]!, 'dev-1');
    f.tick();
    expect(hubStore(f, 'c1').size).toBe(300);
    expect(targets(f, 'c1')).toEqual(['n1']);
    expect(passages(f, 'c1')).toHaveLength(100);
  });

  it('two clients that each fill a canvas to exactly the 10,000 cap merge on the Hub to 10,100 elements: the Hub refuses the writer that would pass the cap, keeps what it had, and still takes edits and removals', () => {
    const f = fixture();
    f.item('c1', 'canvas');
    f.item('n1');
    const seed = new CanvasStore();
    seed.doc.clientID = 7;
    const shapes = (prefix: string, n: number): ElementInit[] => Array.from({ length: n }, (_, i) => shape(`${prefix}${String(i).padStart(5, '0')}`, (i % 100) * 90, Math.floor(i / 100) * 70));
    const baseUpdates9900 = captureUpdates(seed.doc, () => {
      for (const batch of chunkElements(shapes('b', 9900))) seed.addMany(batch);
    });
    for (const u of baseUpdates9900) f.docs.applyUpdate(REF('c1'), u, 'base');
    const make = (clientID: number, prefix: string): Uint8Array[] => {
      const d = new Y.Doc();
      d.clientID = clientID;
      Y.applyUpdate(d, Y.encodeStateAsUpdate(seed.doc));
      const s = new CanvasStore(d);
      return captureUpdates(d, () => {
        for (const batch of chunkElements([...shapes(prefix, 99), card(`${prefix}card`, 'n1')])) s.addMany(batch);
      });
    };
    for (const u of make(1101, 'a')) f.docs.applyUpdate(REF('c1'), u, 'dev');
    // The second writer is hostile to the cap: its paste would make 10,100.
    expect(() => { for (const u of make(2202, 'c')) f.docs.applyUpdate(REF('c1'), u, 'dev'); }).toThrow(expect.objectContaining({ code: 'doc-too-large', limit: CANVAS_LIMITS.maxElements }));
    f.tick();
    const merged = hubStore(f, 'c1');
    expect(merged.size).toBe(10_000);
    expect(merged.status()).toMatchObject({ overLimit: false, full: true });
    expect(merged.encodedSize()).toBeLessThan(CANVAS_LIMITS.maxDocBytes);
    const trimmer = new Y.Doc();
    Y.applyUpdate(trimmer, f.docs.getState(REF('c1')).state);
    for (const u of captureUpdates(trimmer, () => new CanvasStore(trimmer).remove(['b00000']))) f.docs.applyUpdate(REF('c1'), u, 'dev');
    expect(hubStore(f, 'c1').size).toBe(9_999);
    expect(targets(f, 'c1')).toEqual(['n1']);
    expect(() => merged.addMany([shape('x', 1)])).toThrow(expect.objectContaining({ code: 'too-many-elements' }));
  }, 120_000);

  it('refuses an imported canvas document that holds more than the cap', () => {
    const f = fixture();
    f.item('c2', 'canvas');
    const writer = new CanvasStore();
    for (const batch of chunkElements(Array.from({ length: 300 }, (_, i) => shape(`s${i}`, i * 10)))) writer.addMany(batch);
    const elements = writer.doc.getMap('elements');
    const sample = elements.get('s0') as Y.Map<unknown>;
    writer.doc.transact(() => { for (let i = 0; i < CANVAS_LIMITS.maxElements; i += 1) elements.set(`x${i}`, sample.clone()); });
    expect(() => f.docs.importDoc(REF('c2'), Y.encodeStateAsUpdate(writer.doc), 0)).toThrow(expect.objectContaining({ code: 'doc-too-large' }));
  }, 120_000);
});

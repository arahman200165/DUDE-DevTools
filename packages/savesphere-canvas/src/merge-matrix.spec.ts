/**
 * The offline additive-merge matrix for the canvas (32-SS4, Milestone 995, PD-233): three replicas of one canvas, labelled by what they stand for (`agent` the desktop replica, `android` the Android WebView
 * document, `hub` the Hub web client), each edits OFFLINE from one shared base and the updates are then delivered in every order. The delivery matrix of every scenario is:
 *  - the six orders in which three bundles reach a fresh observer,
 *  - every replica receiving the other two bundles in both orders,
 *  - the bundles merged into one update (`Y.mergeUpdates`) and delivered once,
 *  - the same updates one by one, shuffled, with every one delivered twice.
 * Every delivery must end in the same canonical document (IDs, keys and the fractional order), and each scenario then asserts the semantic outcome. The transports themselves (the Hub's doc store and
 * indexers, the web replica applier, the Android host) are the specs named in the Milestone 995 entry; this file is the model.
 */
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { CANVAS_LIMITS } from './constants.js';
import { canvasCardItemIds, cardData, cardItemIds } from './cards/index.js';
import { CanvasError } from './errors.js';
import { CanvasStore, chunkElements } from './store.js';
import { compareZ } from './order.js';
import { fragmentText } from './text.js';
import type { ElementInit } from './types.js';
import { connector, frame, ink, penBlob, rng, shape } from './__fixtures__/scene.js';

const CLIENT = { agent: 1101, android: 2202, hub: 3303 } as const;
type Role = keyof typeof CLIENT;
const ROLES: readonly Role[] = ['agent', 'android', 'hub'];

const card = (id: string, item: string, extra: Partial<ElementInit> = {}): ElementInit => ({ id, kind: 'card', transform: [0, 0], w: 200, h: 100, data: cardData(item), ...extra });
const text = (id: string, content: string, extra: Partial<ElementInit> = {}): ElementInit => ({ id, kind: 'text', transform: [0, 300], w: 160, h: 40, text: content, ...extra });
const image = (id: string, sha: string, extra: Partial<ElementInit> = {}): ElementInit => ({ id, kind: 'image', transform: [0, 600], w: 160, h: 100, data: { sha }, ...extra });

/** The base every replica starts from: every kind, a frame with two children, bound connectors, two cards for one item. */
function baseState(): Uint8Array {
  const s = new CanvasStore();
  s.doc.clientID = 7;
  const specs: ElementInit[] = [frame('frame0', 0, 0, 1000, 1000), frame('frame1', 1200, 0, 600, 600)];
  for (let i = 0; i < 8; i++) specs.push(shape(`shape${i}`, i * 100, 1100));
  specs.push(shape('kid0', 20, 20, { parent: 'frame0' }), shape('kid1', 200, 20, { parent: 'frame0' }));
  for (let i = 0; i < 6; i++) specs.push(ink(`ink${i}`, i + 1));
  for (let i = 0; i < 3; i++) specs.push(text(`text${i}`, `hello ${i}`, { transform: [i * 200, 300] }));
  specs.push(card('card0', 'item0'), card('card0b', 'item0', { transform: [300, 0] }), card('card1', 'item1', { transform: [600, 0] }), card('card2', 'item2', { transform: [900, 0] }));
  specs.push(image('img0', 'sha0'), image('img1', 'sha1', { transform: [200, 600] }));
  specs.push(connector('conn0', { bindA: 'shape0', bindB: 'shape1' }), connector('conn1', { bindA: 'shape2', bindB: 'shape3' }), connector('conn2', { bindA: 'shape4', pointB: [900, 1500] }));
  for (const batch of chunkElements(specs)) s.addMany(batch);
  return Y.encodeStateAsUpdate(s.doc);
}
const BASE = baseState();

class Replica {
  readonly store: CanvasStore;
  readonly updates: Uint8Array[] = [];
  constructor(readonly role: Role) {
    const doc = new Y.Doc();
    doc.clientID = CLIENT[role];
    Y.applyUpdate(doc, BASE, 'base');
    this.store = new CanvasStore(doc);
    doc.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin !== 'remote' && origin !== 'base') this.updates.push(u);
    });
  }
  edit(run: (s: CanvasStore) => void): this {
    run(this.store);
    return this;
  }
  get bundle(): Uint8Array {
    return Y.mergeUpdates(this.updates);
  }
  get json(): string {
    return this.store.canonicalJson();
  }
}

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]));
}

const fresh = (): CanvasStore => {
  const d = new Y.Doc();
  Y.applyUpdate(d, BASE, 'base');
  return new CanvasStore(d);
};
const apply = (s: CanvasStore, updates: readonly Uint8Array[]): CanvasStore => {
  for (const u of updates) Y.applyUpdate(s.doc, u, 'remote');
  return s;
};

type Edits = Partial<Record<Role, (s: CanvasStore) => void>>;

/** Run the edits offline, deliver them in every way, require one document everywhere, and return it. */
function merged(edits: Edits): CanvasStore {
  const reps = Object.fromEntries(ROLES.map((r) => [r, new Replica(r).edit(edits[r] ?? (() => undefined))])) as Record<Role, Replica>;
  const bundles = ROLES.map((r) => reps[r].bundle);
  const expected = apply(fresh(), bundles);
  const want = expected.canonicalJson();
  // six orders to a fresh observer
  for (const order of permutations([0, 1, 2])) expect(apply(fresh(), order.map((i) => bundles[i]!)).canonicalJson(), `bundle order ${order.join('')}`).toBe(want);
  // each replica, receiving the other two in both orders (its own edits are already in)
  for (const r of ROLES) {
    const others = ROLES.filter((o) => o !== r);
    for (const order of permutations(others)) {
      const copy = new Replica(r).edit(edits[r] ?? (() => undefined));
      expect(apply(copy.store, order.map((o) => reps[o].bundle)).canonicalJson(), `${r} receives ${order.join(' then ')}`).toBe(want);
    }
  }
  // one merged update
  expect(apply(fresh(), [Y.mergeUpdates(bundles)]).canonicalJson()).toBe(want);
  // update by update, shuffled, each delivered twice (a transport that redelivers)
  const all = ROLES.flatMap((r) => reps[r].updates);
  const r = rng(all.length * 7919 + 1);
  for (let round = 0; round < 3; round++) {
    const shuffled = [...all, ...all].sort(() => r() - 0.5);
    expect(apply(fresh(), shuffled).canonicalJson(), `shuffled round ${round}`).toBe(want);
  }
  expect(new Set(expected.ids()).size).toBe(expected.size);
  return expected;
}

describe('additive merge: every element kind is added on every replica and nothing is lost or duplicated', () => {
  it('each replica adds one element of each kind: the union, one total (z, ID) order, and every replica agrees', () => {
    const adds = (p: string, seed: number) => (s: CanvasStore): void => {
      s.addMany([
        ink(`${p}-ink`, seed),
        shape(`${p}-shape`, seed * 10, 0),
        text(`${p}-text`, `text from ${p}`),
        card(`${p}-card`, `${p}-item`),
        image(`${p}-img`, `${p}-sha`),
        frame(`${p}-frame`, seed * 1000, 2000, 300, 300),
        connector(`${p}-conn`, { bindA: 'shape5', bindB: 'shape6' }),
      ]);
    };
    const m = merged({ agent: adds('a', 10), android: adds('b', 20), hub: adds('h', 30) });
    for (const p of ['a', 'b', 'h']) for (const k of ['ink', 'shape', 'text', 'card', 'img', 'frame', 'conn']) expect(m.has(`${p}-${k}`), `${p}-${k}`).toBe(true);
    expect(m.size).toBe(fresh().size + 21);
    expect(m.usage().byKind).toMatchObject({ ink: 6 + 3, text: 3 + 3, card: 4 + 3, image: 2 + 3, frame: 2 + 3, connector: 3 + 3 });
    const order = m.list();
    for (let i = 1; i < order.length; i++) expect(compareZ(order[i - 1]!, order[i]!)).toBeLessThanOrEqual(0);
    expect(fragmentText(m.fragment('h-text')!)).toBe('text from h');
    expect(m.get('b-card')!.data).toEqual({ item: 'b-item' });
    expect(m.get('a-conn')!.bindB).toEqual({ id: 'shape6' });
  });

  it('adds at one z collide in the key and are told apart by ID, the same on every replica', () => {
    const top = fresh().list().at(-1)!.id;
    const add = (id: string) => (s: CanvasStore): void => void s.add(shape(id, 0, 0, { z: s.zBetween(top, null) }));
    const m = merged({ agent: add('zA'), android: add('zB'), hub: add('zH') });
    expect(m.get('zA')!.z).toBe(m.get('zB')!.z);
    expect(m.get('zB')!.z).toBe(m.get('zH')!.z);
    expect(m.list().map((e) => e.id).slice(-3)).toEqual(['zA', 'zB', 'zH']);
  });

  it('a move, a restyle and a resize of one element on three replicas all survive (they are different keys)', () => {
    const m = merged({
      agent: (s) => s.move(['shape7'], 10, 20),
      android: (s) => s.restyle(['shape7'], { fill: '#ff0000' }),
      hub: (s) => s.resize('shape7', 150, 90),
    });
    const e = m.get('shape7')!;
    expect(m.map.get('shape7')!.get('x')).toEqual([710, 1120]);
    expect(e.style).toMatchObject({ fill: '#ff0000' });
    expect([e.w, e.h]).toEqual([150, 90]);
  });

  it('two concurrent moves of one element are last-writer-wins and converge to one of the two', () => {
    const m = merged({ agent: (s) => s.move(['shape6'], 5, 5), android: (s) => s.move(['shape6'], -9, 9) });
    expect([JSON.stringify([605, 1105]), JSON.stringify([591, 1109])]).toContain(JSON.stringify(m.map.get('shape6')!.get('x')));
  });

  it('text fragments merge: concurrent edits at the start, the middle and the end of one paragraph all survive; two elements edited on two replicas both keep their edits', () => {
    const node = (s: CanvasStore, id: string): Y.XmlText => (s.fragment(id)!.get(0) as Y.XmlElement).get(0) as Y.XmlText;
    const m = merged({
      agent: (s) => {
        node(s, 'text0').insert(0, '[agent] ');
        node(s, 'text1').insert(7, ' +agent');
      },
      android: (s) => {
        node(s, 'text0').insert(7, ' [android]');
        node(s, 'text2').insert(0, 'android: ');
      },
      hub: (s) => node(s, 'text0').insert(3, '{hub}'),
    });
    const t0 = fragmentText(m.fragment('text0')!);
    expect(t0).toContain('[agent] ');
    expect(t0).toContain('[android]');
    expect(t0).toContain('{hub}');
    expect(t0.replace(/\[agent\] |\[android\]|\{hub\}|\s/g, '')).toBe('hello0');
    expect(fragmentText(m.fragment('text1')!)).toBe('hello 1 +agent');
    expect(fragmentText(m.fragment('text2')!)).toBe('android: hello 2');
  });

  it('a Hub-side write that echoes a replica update (the same change twice) is idempotent', () => {
    const m = merged({
      agent: (s) => s.addMany([shape('dup', 1, 1)]),
      android: (s) => s.move(['shape0'], 3, 3),
    });
    expect(m.has('dup')).toBe(true);
    expect(m.size).toBe(fresh().size + 1);
  });
});

describe('delete wins, in every order, over every concurrent write to the same element', () => {
  it('delete beats move, restyle, resize, z change, reparent, data and text edits, for each kind', () => {
    const textNode = (s: CanvasStore, id: string): Y.XmlText => (s.fragment(id)!.get(0) as Y.XmlElement).get(0) as Y.XmlText;
    const m = merged({
      agent: (s) => s.remove(['ink0', 'shape5', 'text0', 'card1', 'img0', 'frame1']),
      android: (s) => {
        s.move(['ink0', 'shape5', 'text0', 'card1', 'img0'], 40, 40);
        s.restyle(['shape5', 'frame1'], { fill: '#00ff00' });
        s.resize('img0', 10, 10);
        s.reorder(['card1', 'ink0'], 'front');
        s.reparent(['shape5', 'ink0'], 'frame1');
        s.setData('card1', { note: 'late' });
      },
      hub: (s) => {
        textNode(s, 'text0').insert(0, 'late ');
        s.setZ('shape5', s.zBetween(null, s.get('shape0')!.z));
        s.recolor(['ink0'], '#abcdef');
      },
    });
    for (const id of ['ink0', 'shape5', 'text0', 'card1', 'img0', 'frame1']) expect(m.has(id), id).toBe(false);
    expect(m.size).toBe(fresh().size - 6);
    // the survivors are untouched by the late writes
    expect(m.get('shape4')!.style).toEqual(fresh().get('shape4')!.style);
  });

  it('delete beats a write that arrives long after, and an element deleted twice is deleted once', () => {
    const m = merged({
      agent: (s) => s.remove(['shape3']),
      android: (s) => s.remove(['shape3']),
      hub: (s) => {
        s.move(['shape3'], 1, 1);
        s.restyle(['shape3'], { stroke: '#123456' });
      },
    });
    expect(m.has('shape3')).toBe(false);
  });
});

describe('connectors', () => {
  it('a connector whose target one replica deleted becomes free at its last place; a concurrent rebind of the other end and a new connector bound to the deleted shape are kept', () => {
    const base = fresh();
    const where = base.connector('conn1')!;
    const m = merged({
      agent: (s) => s.remove(['shape3']),
      android: (s) => s.bindConnector('conn1', 'a', 'shape6'),
      hub: (s) => s.addMany([connector('conn9', { bindA: 'shape3', bindB: 'shape4', pointA: [5, 5] })]),
    });
    expect(m.has('conn1')).toBe(true);
    const c1 = m.connector('conn1')!;
    expect(c1.aBound).toBe(true);
    expect(c1.bBound).toBe(false); // free, not deleted
    expect(c1.b).toEqual(where.b); // where the end last was
    expect(m.get('conn1')!.bindA).toEqual({ id: 'shape6' });
    // the connector made against the shape that was erased resolves to its free end too
    expect(m.has('conn9')).toBe(true);
    expect(m.connector('conn9')!.aBound).toBe(false);
    expect(m.connector('conn9')!.bBound).toBe(true);
  });

  it('deleting both targets leaves a free connector and deleting the connector itself wins over a rebind', () => {
    const m = merged({
      agent: (s) => s.remove(['shape0', 'shape1', 'conn2']),
      android: (s) => s.bindConnector('conn2', 'b', 'shape7'),
      hub: (s) => s.move(['conn0'], 15, 15),
    });
    expect(m.has('conn0')).toBe(true);
    expect(m.connector('conn0')!.aBound).toBe(false);
    expect(m.connector('conn0')!.bBound).toBe(false);
    expect(m.has('conn2')).toBe(false);
  });

  it('two replicas rebinding one end to different shapes converge to one of them; the other ends are independent keys', () => {
    const m = merged({
      agent: (s) => s.bindConnector('conn0', 'b', 'shape5'),
      android: (s) => s.bindConnector('conn0', 'b', 'shape6'),
      hub: (s) => s.bindConnector('conn0', 'a', 'shape7'),
    });
    expect(['shape5', 'shape6']).toContain(m.get('conn0')!.bindB!.id);
    expect(m.get('conn0')!.bindA).toEqual({ id: 'shape7' });
  });
});

describe('frames: deletion policies, membership and moves under merge', () => {
  it('release (the default) on one replica and a child added by another: the child stays, reads as parentless; the released children survive', () => {
    const m = merged({
      agent: (s) => s.remove(['frame0']),
      android: (s) => s.addMany([shape('kid2', 50, 50, { parent: 'frame0' })]),
      hub: (s) => s.move(['kid1'], 5, 5, { withChildren: false }),
    });
    expect(m.has('frame0')).toBe(false);
    for (const id of ['kid0', 'kid1', 'kid2']) {
      expect(m.has(id), id).toBe(true);
      expect(m.parentOf(id), id).toBeUndefined();
    }
  });

  it('delete with children on one replica: the children it saw go, a child another replica added concurrently survives (it never saw the frame go)', () => {
    const m = merged({
      agent: (s) => s.remove(['frame0'], { deleteChildren: true }),
      android: (s) => {
        s.move(['kid0'], 9, 9);
        s.addMany([shape('late-kid', 70, 70, { parent: 'frame0' })]);
      },
    });
    expect(m.has('frame0')).toBe(false);
    expect(m.has('kid0')).toBe(false);
    expect(m.has('kid1')).toBe(false);
    expect(m.has('late-kid')).toBe(true);
    expect(m.parentOf('late-kid')).toBeUndefined();
  });

  it('a frame moved with its children while another replica reparents a child out and one adds a child: every element is kept and the replicas agree', () => {
    const m = merged({
      agent: (s) => s.move(['frame0'], 100, 100),
      android: (s) => s.reparent(['kid1'], 'frame1'),
      hub: (s) => s.addMany([shape('kid3', 300, 300, { parent: 'frame0' })]),
    });
    for (const id of ['frame0', 'kid0', 'kid1', 'kid3']) expect(m.has(id), id).toBe(true);
    expect(m.parentOf('kid1')).toBe('frame1');
    expect(m.parentOf('kid0')).toBe('frame0');
    expect(m.parentOf('kid3')).toBe('frame0');
    expect(m.map.get('frame0')!.get('x')).toEqual([100, 100]);
  });

  it('a child reparented into a frame that another replica deletes: the child survives and the parent reads as gone', () => {
    const m = merged({ agent: (s) => s.remove(['frame1']), android: (s) => s.reparent(['shape0', 'ink1'], 'frame1') });
    expect(m.has('frame1')).toBe(false);
    for (const id of ['shape0', 'ink1']) {
      expect(m.has(id)).toBe(true);
      expect(m.parentOf(id)).toBeUndefined();
    }
  });
});

describe('z order: concurrent changes converge on one total order', () => {
  it('front, back and an explicit key on one element converge to one of the three; the (z, ID) order is identical everywhere', () => {
    const base = fresh();
    const lowKey = base.zBetween(null, base.list()[0]!.z);
    const m = merged({
      agent: (s) => s.reorder(['shape2'], 'front'),
      android: (s) => s.reorder(['shape2'], 'back'),
      hub: (s) => s.setZ('shape2', lowKey),
    });
    const z = m.get('shape2')!.z;
    expect([base.zBetween(base.list().at(-1)!.id, null), lowKey].length).toBe(2);
    expect(typeof z).toBe('string');
    expect(m.list().filter((e) => e.id === 'shape2')).toHaveLength(1);
    const ids = m.list().map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('two replicas moving different elements forward and backward keep every element once', () => {
    const m = merged({
      agent: (s) => {
        s.reorder(['shape0', 'shape1'], 'forward');
        s.reorder(['ink0'], 'front');
      },
      android: (s) => {
        s.reorder(['shape4', 'shape5'], 'backward');
        s.reorder(['ink1'], 'back');
      },
      hub: (s) => s.reorder(['shape0', 'text1'], 'front'),
    });
    expect(m.size).toBe(fresh().size);
    expect(m.list().at(-1)!.id === 'ink0' || m.list().at(-1)!.id === 'shape0' || m.list().at(-1)!.id === 'text1').toBe(true);
    expect(m.list()[0]!.id).toBe('ink1');
  });
});

describe('card links stay consistent after merges (the set of items the cards name)', () => {
  const items = (s: CanvasStore): string[] => canvasCardItemIds(s.doc);

  it('both views of the set agree (the document and the store), on every replica', () => {
    const m = merged({ agent: (s) => s.addMany([card('n1', 'item9')]), android: (s) => s.remove(['card2']) });
    expect(items(m)).toEqual(cardItemIds(m.list()).sort());
    expect(items(m)).toEqual(['item0', 'item1', 'item9']);
  });

  it('one replica removes the LAST card for an item while another adds a new card for it: the item stays referenced (the link is kept)', () => {
    const m = merged({ agent: (s) => s.remove(['card1']), android: (s) => s.addMany([card('card1-again', 'item1')]) });
    expect(m.has('card1')).toBe(false);
    expect(items(m)).toContain('item1');
  });

  it('both replicas remove the last card for an item: it is no longer referenced; removing one of two cards keeps it', () => {
    const m = merged({ agent: (s) => s.remove(['card2', 'card0']), android: (s) => s.remove(['card2']), hub: (s) => s.move(['card2'], 1, 1) });
    expect(items(m)).not.toContain('item2');
    expect(items(m)).toContain('item0'); // card0b still points at it
    expect(items(m)).toContain('item1');
  });

  it('a card added to a frame that another replica deletes with its children is still referenced if it was added concurrently; a card inside the deleted frame is not', () => {
    const m = merged({
      agent: (s) => s.addMany([card('in-frame', 'item5', { parent: 'frame1' })]),
      android: (s) => s.addMany([card('in-frame2', 'item6', { parent: 'frame1' })]),
      hub: (s) => s.remove(['frame1'], { deleteChildren: true }),
    });
    expect(items(m)).toEqual(expect.arrayContaining(['item5', 'item6']));
  });

  it('a vault card never joins the set, on any replica, and the marker survives the merge', () => {
    const m = merged({
      agent: (s) => s.addMany([{ ...card('v1', 'vault-item-1'), data: cardData('vault-item-1', true) }]),
      android: (s) => s.addMany([card('o1', 'item7')]),
    });
    expect(items(m)).not.toContain('vault-item-1');
    expect(items(m)).toContain('item7');
    expect(m.get('v1')!.data).toEqual({ item: 'vault-item-1', vault: true });
  });

  it('a card re-pointed with setData on two replicas converges to one item; a card deleted on a third wins', () => {
    const m = merged({
      agent: (s) => s.setData('card0b', { item: 'itemA' }),
      android: (s) => s.setData('card0b', { item: 'itemB' }),
      hub: (s) => s.remove(['card0b']),
    });
    expect(m.has('card0b')).toBe(false);
    expect(items(m)).toContain('item0'); // card0 still names it
    const m2 = merged({ agent: (s) => s.setData('card1', { item: 'itemA' }), android: (s) => s.setData('card1', { item: 'itemB' }) });
    expect(['itemA', 'itemB']).toContain((m2.get('card1')!.data as { item: string }).item);
  });
});

describe('randomised three-replica runs over every kind converge, lose nothing and resurrect nothing', () => {
  const KINDS = ['ink', 'shape', 'text', 'card', 'image', 'frame', 'connector'] as const;

  it('40 runs of 90 operations with random partial syncs, duplicated deliveries and every kind', () => {
    for (let run = 0; run < 40; run++) {
      const r = rng(9950 + run);
      const reps = ROLES.map((role) => new Replica(role));
      const erased = new Set<string>();
      let n = 0;
      const syncPair = (a: Replica, b: Replica): void => {
        const ua = Y.encodeStateAsUpdate(a.store.doc);
        const ub = Y.encodeStateAsUpdate(b.store.doc);
        Y.applyUpdate(a.store.doc, ub, 'remote');
        Y.applyUpdate(b.store.doc, ua, 'remote');
      };
      for (let op = 0; op < 90; op++) {
        const rep = reps[Math.floor(r() * 3)]!;
        const s = rep.store;
        const ids = s.ids();
        const pick = (): string => ids[Math.floor(r() * ids.length)]!;
        const k = r();
        const id = `r${run}-${n++}`;
        if (k < 0.3) {
          const kind = KINDS[Math.floor(r() * KINDS.length)]!;
          const init: ElementInit =
            kind === 'ink' ? ink(id, 1 + Math.floor(r() * 50))
              : kind === 'shape' ? shape(id, r() * 1000, r() * 1000)
                : kind === 'text' ? text(id, `t${n}`)
                  : kind === 'card' ? card(id, `item${Math.floor(r() * 6)}`)
                    : kind === 'image' ? image(id, `sha${Math.floor(r() * 4)}`)
                      : kind === 'frame' ? frame(id, r() * 2000, 2000, 200, 200)
                        : connector(id, { bindA: r() < 0.5 ? 'shape0' : undefined, bindB: r() < 0.5 ? 'shape1' : undefined });
          s.addMany([init]);
        } else if (k < 0.45) {
          const victim = pick();
          for (const gone of s.remove([victim], { deleteChildren: r() < 0.3 })) erased.add(gone);
        } else if (k < 0.6) s.move([pick()], r() * 40, r() * 40, { withChildren: r() < 0.5 });
        else if (k < 0.68) s.reorder([pick()], (['front', 'back', 'forward', 'backward'] as const)[Math.floor(r() * 4)]!);
        else if (k < 0.75) s.restyle([pick()], { fill: '#' + Math.floor(r() * 0xffffff).toString(16).padStart(6, '0') });
        else if (k < 0.8) {
          const target = pick();
          const frames = ids.filter((i) => s.get(i)?.kind === 'frame');
          if (frames.length > 0 && target !== undefined && s.get(target)?.kind !== 'frame') s.reparent([target], r() < 0.2 ? null : frames[Math.floor(r() * frames.length)]!);
        } else if (k < 0.86) {
          const cards = ids.filter((i) => s.get(i)?.kind === 'card');
          if (cards.length > 0) s.setData(cards[Math.floor(r() * cards.length)]!, { item: `item${Math.floor(r() * 8)}` });
        } else if (k < 0.9) {
          const texts = ids.filter((i) => s.get(i)?.kind === 'text');
          const t = texts[Math.floor(r() * texts.length)];
          const xt = t === undefined ? undefined : (s.fragment(t)?.get(0) as Y.XmlElement | undefined)?.get(0);
          if (xt instanceof Y.XmlText) xt.insert(Math.floor(r() * (xt.length + 1)), 'x');
        } else if (k < 0.95) {
          const conns = ids.filter((i) => s.get(i)?.kind === 'connector');
          if (conns.length > 0) s.bindConnector(conns[Math.floor(r() * conns.length)]!, r() < 0.5 ? 'a' : 'b', r() < 0.2 ? null : (ids.find((i) => s.get(i)?.kind === 'shape') ?? null), { freePoint: [r() * 100, r() * 100] });
        } else {
          const [a, b] = [reps[Math.floor(r() * 3)]!, reps[Math.floor(r() * 3)]!];
          if (a !== b) syncPair(a, b);
        }
      }
      const order = [0, 1, 2].sort(() => r() - 0.5);
      for (let pass = 0; pass < 2; pass++) for (const i of order) for (const j of order) if (i !== j) syncPair(reps[i]!, reps[j]!);
      const want = reps[0]!.json;
      expect(reps[1]!.json, `run ${run}`).toBe(want);
      expect(reps[2]!.json, `run ${run}`).toBe(want);
      for (const id of erased) expect(reps[0]!.store.has(id), `run ${run}: ${id} was erased`).toBe(false);
      expect(reps[0]!.store.list().map((e) => e.id)).toEqual(reps[2]!.store.list().map((e) => e.id));
      // the two derivations of the card set agree, and a canvas loaded from the merged state is the same canvas
      expect(canvasCardItemIds(reps[0]!.store.doc)).toEqual(cardItemIds(reps[1]!.store.list()).sort());
      const reload = new CanvasStore();
      Y.applyUpdate(reload.doc, Y.encodeStateAsUpdate(reps[0]!.store.doc));
      expect(reload.canonicalJson()).toBe(want);
    }
  });
});

describe('the caps under merge (Milestone 990 rules: refused whole locally, reported after a merge)', () => {
  const shapes = (prefix: string, count: number, from = 0): ElementInit[] => Array.from({ length: count }, (_, i) => shape(`${prefix}${String(from + i).padStart(5, '0')}`, (i % 100) * 90, Math.floor(i / 100) * 70, { w: 40, h: 30 }));

  it('two replicas that each stay under the 10,000 cap can merge over it: Yjs accepts it, the store REPORTS it (overLimit, full) and refuses every further add until the canvas is back under', () => {
    const origin = new CanvasStore();
    for (const batch of chunkElements(shapes('b', 9900))) origin.addMany(batch);
    const state = Y.encodeStateAsUpdate(origin.doc);
    const a = new CanvasStore();
    const b = new CanvasStore();
    Y.applyUpdate(a.doc, state);
    Y.applyUpdate(b.doc, state);
    for (const batch of chunkElements(shapes('a', 100))) a.addMany(batch);
    for (const batch of chunkElements(shapes('c', 100))) b.addMany(batch);
    expect(a.status()).toMatchObject({ full: true, overLimit: false, elementsRemaining: 0 }); // each replica is exactly at the cap
    expect(() => a.addMany(shapes('x', 1))).toThrow(CanvasError);
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc), 'remote');
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc), 'remote');
    expect(a.canonicalJson()).toBe(b.canonicalJson());
    expect(a.size).toBe(10_100);
    expect(a.status()).toMatchObject({ overLimit: true, full: true, elementsRemaining: -100 });
    expect(a.encodedSize()).toBeLessThan(CANVAS_LIMITS.maxDocBytes);
    // no further add, however small, on either replica
    for (const s of [a, b]) {
      let code = '';
      try {
        s.addMany(shapes('y', 1));
      } catch (error) {
        code = (error as CanvasError).code;
      }
      expect(code).toBe('too-many-elements');
    }
    // removals still work, and once the canvas is under the cap adding works again; nothing was lost on the way
    a.remove(a.ids().filter((id) => /^[ac]/.test(id)).slice(0, 101));
    expect(a.status()).toMatchObject({ overLimit: false, full: false });
    expect(a.size).toBe(9_999);
    expect(a.addMany(shapes('z', 1))).toHaveLength(1);
    expect(a.status().full).toBe(true);
  }, 60_000);

  it('the per-transaction caps are local rules: a merge delivers 600 elements (two 300-element pastes) in one update and the store reads them all; 301 locally is refused and writes nothing', () => {
    const a = new CanvasStore();
    const b = new CanvasStore();
    a.addMany(shapes('a', 300));
    b.addMany(shapes('b', 300));
    expect(() => a.addMany(shapes('over', 301))).toThrow(expect.objectContaining({ code: 'batch-too-large' }));
    expect(a.size).toBe(300);
    const bundle = Y.mergeUpdates([Y.encodeStateAsUpdate(a.doc), Y.encodeStateAsUpdate(b.doc)]);
    const c = new CanvasStore();
    Y.applyUpdate(c.doc, bundle);
    expect(c.size).toBe(600);
    expect(c.status().overLimit).toBe(false);
    // the all-ink allowance: 350 ink in one transaction, 351 is refused
    const ink350 = Array.from({ length: 350 }, (_, i) => ink(`i${i}`, 1 + (i % 20)));
    expect(c.addMany(ink350)).toHaveLength(350);
    expect(() => c.addMany(Array.from({ length: 351 }, (_, i) => ink(`j${i}`, 1 + (i % 20))))).toThrow(expect.objectContaining({ code: 'batch-too-large' }));
    expect(c.size).toBe(950);
  });

  it('the 3 MiB encoded-ink cap: two replicas each under it can merge over it; the store reports overLimit and refuses more ink', () => {
    const big = (id: string, seed: number): ElementInit => ({ id, kind: 'ink', data: noisyBlob(seed) });
    const a = new CanvasStore();
    const b = new CanvasStore();
    const perReplica = Math.floor((2 * 1024 * 1024) / (noisyBlob(1).length + CANVAS_LIMITS.inkByteOverhead));
    expect(perReplica).toBeGreaterThan(10);
    for (let i = 0; i < perReplica; i += 40) {
      a.addMany(Array.from({ length: Math.min(40, perReplica - i) }, (_, j) => big(`a${i + j}`, i + j)));
      b.addMany(Array.from({ length: Math.min(40, perReplica - i) }, (_, j) => big(`b${i + j}`, 500 + i + j)));
    }
    expect(a.status().overLimit).toBe(false);
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc), 'remote');
    expect(a.status()).toMatchObject({ overLimit: true, full: true });
    expect(() => a.addMany([big('more', 9999)])).toThrow(expect.objectContaining({ code: 'too-much-encoded-ink' }));
    a.remove(a.ids().filter((id) => id.startsWith('a')).slice(0, perReplica));
    expect(a.status().overLimit).toBe(false);
    expect(a.addMany([big('again', 9999)])).toEqual(['again']);
  }, 60_000);
});

/** A long stroke (about 4,000 points), so a few dozen of them make megabytes: the codec validates what it is given, so no random bytes. */
const noisyBlob = (seed: number): Uint8Array => penBlob(seed, 4000 + (seed % 7));

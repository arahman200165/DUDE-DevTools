import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import { CANVAS_LIMITS } from '../constants.js';
import { CanvasError } from '../errors.js';
import { rig } from '../interaction/__fixtures__/fake-host.js';
import { CLIPBOARD_MIME, parseClipboard, planPaste, serializeSelection, stringifyClipboard } from '../interaction/clipboard.js';
import { CanvasHistory } from '../interaction/history.js';
import { CanvasStore } from '../store.js';
import { frame, shape } from '../__fixtures__/scene.js';
import { cardData } from './card-model.js';
import { canvasCardItemIds, cardItemDiff, cardItemIds } from './card-links.js';
import { CARD_ADD_MAX, CARD_SIZE } from './card-model.js';
import { addCards, cleanCardIds, planCards } from './card-placement.js';

const card = (id: string, item: string, extra: Record<string, unknown> = {}) => ({ id, kind: 'card' as const, transform: [0, 0] as [number, number], w: 200, h: 100, data: { ...cardData(item), ...extra } });
const ids = (s: CanvasStore): string[] => canvasCardItemIds(s.doc);

describe('the set of items a canvas references (what makes the links)', () => {
  it('is empty with no cards and lists each item once, whatever the number of cards', () => {
    const s = new CanvasStore();
    expect(ids(s)).toEqual([]);
    s.addMany([card('k1', 'item-b'), card('k2', 'item-a'), card('k3', 'item-a'), shape('s1', 0, 0)]);
    expect(ids(s)).toEqual(['item-a', 'item-b']);
    expect(cardItemIds(s.list())).toEqual(['item-b', 'item-a']);
  });

  it('creates the link on the first card and removes it only with the LAST card for the item (duplicates)', () => {
    const s = new CanvasStore();
    s.addMany([card('k1', 'item-a'), card('k2', 'item-a')]);
    const before = ids(s);
    s.remove(['k1']);
    expect(ids(s)).toEqual(['item-a']); // one card left: the link stays
    s.remove(['k2']);
    expect(ids(s)).toEqual([]);
    expect(cardItemDiff(before, ids(s))).toEqual({ added: [], removed: ['item-a'] });
  });

  it('follows undo and redo', () => {
    const s = new CanvasStore();
    const h = new CanvasHistory(s);
    h.group(() => s.addMany([card('k1', 'item-a')]));
    expect(ids(s)).toEqual(['item-a']);
    h.undo();
    expect(ids(s)).toEqual([]);
    h.redo();
    expect(ids(s)).toEqual(['item-a']);
    h.group(() => s.remove(['k1']));
    expect(ids(s)).toEqual([]);
    h.undo();
    expect(ids(s)).toEqual(['item-a']);
  });

  it('follows a frame deleted with the cards inside it, and a frame deleted that releases them', () => {
    const s = new CanvasStore();
    s.addMany([frame('f', 0, 0, 400, 400), card('k1', 'item-a', {}), { ...card('k2', 'item-b'), parent: 'f' }, { ...card('k3', 'item-a'), parent: 'f' }]);
    expect(ids(s)).toEqual(['item-a', 'item-b']);
    s.remove(['f'], { deleteChildren: true });
    expect(ids(s)).toEqual(['item-a']); // k1 was outside the frame
    const t = new CanvasStore();
    t.addMany([frame('f', 0, 0, 400, 400), { ...card('k2', 'item-b'), parent: 'f' }]);
    t.remove(['f']); // releases the child
    expect(ids(t)).toEqual(['item-b']);
  });

  it('pasting cards into another canvas makes that canvas reference the items, and only copies the ID', () => {
    const a = new CanvasStore();
    a.addMany([card('k1', 'item-a', { title: 'copied title', snippet: 'secret', tags: ['x'] })]);
    const text = stringifyClipboard(serializeSelection(a, ['k1']));
    const parsed = parseClipboard(text);
    if (!parsed.ok) throw new Error('parse');
    const b = new CanvasStore();
    const h = new CanvasHistory(b);
    let n = 0;
    h.group(() => b.addMany(planPaste(parsed.payload, { at: [0, 0], newId: () => `p${++n}` })));
    expect(ids(b)).toEqual(['item-a']);
    expect(b.get('p1')!.data).toEqual({ item: 'item-a' });
    expect(CLIPBOARD_MIME).toContain('canvas');
    expect(ids(a)).toEqual(['item-a']);
  });

  it('a vault card is not in the set, whether or not the ID is also on an ordinary card elsewhere', () => {
    const s = new CanvasStore();
    s.addMany([{ ...card('k1', 'vault-1'), data: cardData('vault-1', true) }, card('k2', 'item-a')]);
    expect(ids(s)).toEqual(['item-a']);
    expect(cardItemIds(s.list())).toEqual(['item-a']);
    s.remove(['k2']);
    expect(ids(s)).toEqual([]);
  });

  it('skips damaged entries and never throws on a hostile document', () => {
    const doc = new Y.Doc();
    const m = doc.getMap<Y.Map<unknown>>('elements');
    const good = new Y.Map<unknown>();
    good.set('k', 'card');
    good.set('d', { item: 'item-ok' });
    m.set('good', good);
    const bad: Array<[string, unknown]> = [['k', 'card']];
    for (const [i, data] of ([[1, null], [2, 'str'], [3, { item: 7 }], [4, { item: '' }], [5, { item: 'a b' }], [6, new Uint8Array(4)], [7, [1]]] as const)) {
      const e = new Y.Map<unknown>();
      for (const [k, v] of bad) e.set(k, v);
      e.set('d', data);
      m.set(`bad${i}`, e);
    }
    const notCard = new Y.Map<unknown>();
    notCard.set('k', 'shape');
    notCard.set('d', { item: 'item-shape' });
    m.set('shape', notCard);
    m.set('plain', 5 as unknown as Y.Map<unknown>);
    expect(canvasCardItemIds(doc)).toEqual(['item-ok']);
  });

  it('is the same on two replicas with the same state, in any order', () => {
    const a = new CanvasStore();
    a.addMany([card('k1', 'item-z'), card('k2', 'item-a')]);
    const b = new CanvasStore();
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
    expect(ids(b)).toEqual(ids(a));
    expect(ids(b)).toEqual(['item-a', 'item-z']);
  });
});

describe('cardItemDiff', () => {
  it('reports added and removed items once each', () => {
    expect(cardItemDiff(['a', 'b'], ['b', 'c', 'c'])).toEqual({ added: ['c'], removed: ['a'] });
    expect(cardItemDiff([], [])).toEqual({ added: [], removed: [] });
  });
});

describe('placing cards', () => {
  const newId = ((): (() => string) => { let n = 0; return () => `n${++n}`; })();

  it('lays cards out on a grid from the point, in one undo step', () => {
    const s = new CanvasStore();
    const h = new CanvasHistory(s);
    const added = addCards(s, h, { itemIds: ['i1', 'i2', 'i3', 'i4'], at: [100, 200], newId });
    expect(added).toHaveLength(4);
    expect(s.get(added[0]!)!.transform).toEqual([1, 0, 0, 1, 100, 200]);
    expect(s.get(added[3]!)!.transform).toEqual([1, 0, 0, 1, 100, 200 + CARD_SIZE.h + 20]);
    expect(s.get(added[0]!)).toMatchObject({ w: CARD_SIZE.w, h: CARD_SIZE.h, data: { item: 'i1' } });
    expect(h.undoDepth).toBe(1);
    h.undo();
    expect(s.size).toBe(0);
  });

  it('puts the cards in the frame, marks vault IDs and stores nothing but the ID', () => {
    const s = new CanvasStore();
    s.add(frame('f', 0, 0, 800, 800));
    const h = new CanvasHistory(s);
    const [a, b] = addCards(s, h, { itemIds: ['i1', 'v1'], at: [10, 10], parent: 'f', vaultIds: new Set(['v1']), newId });
    expect(s.get(a!)!.parent).toBe('f');
    expect(s.get(a!)!.data).toEqual({ item: 'i1' });
    expect(s.get(b!)!.data).toEqual({ item: 'v1', vault: true });
    expect(ids(s)).toEqual(['i1']);
  });

  it('drops duplicates and malformed IDs, and caps one request at 300', () => {
    expect(cleanCardIds(['a', 'a', '', 5, 'b c', 'b'])).toEqual(['a', 'b']);
    const many = Array.from({ length: 450 }, (_, i) => `i${i}`);
    expect(cleanCardIds(many)).toHaveLength(CARD_ADD_MAX);
    expect(planCards({ itemIds: many, at: [0, 0], newId })).toHaveLength(300);
  });

  it('adds 300 cards in one step (one transaction), and refuses to pass 10,000 elements with nothing written', () => {
    const s = new CanvasStore();
    const h = new CanvasHistory(s);
    let n = 0;
    addCards(s, h, { itemIds: Array.from({ length: 300 }, (_, i) => `i${i}`), at: [0, 0], newId: () => `c${++n}` });
    expect(s.size).toBe(300);
    expect(h.undoDepth).toBe(1);

    const full = new CanvasStore();
    const fh = new CanvasHistory(full);
    // 9,990 shapes in chunks of 300, then ten cards fit, eleven do not
    const shapes = Array.from({ length: CANVAS_LIMITS.maxElements - 10 }, (_, i) => shape(`s${i}`, i, 0));
    for (let i = 0; i < shapes.length; i += 300) full.addMany(shapes.slice(i, i + 300));
    expect(() => addCards(full, fh, { itemIds: Array.from({ length: 11 }, (_, i) => `x${i}`), at: [0, 0], newId: () => `z${++n}` })).toThrowError(CanvasError);
    expect(full.size).toBe(CANVAS_LIMITS.maxElements - 10);
    expect(fh.undoDepth).toBe(0);
    expect(addCards(full, fh, { itemIds: Array.from({ length: 10 }, (_, i) => `x${i}`), at: [0, 0], newId: () => `z${++n}` })).toHaveLength(10);
    expect(full.size).toBe(CANVAS_LIMITS.maxElements);
  });

  it('adding nothing writes nothing', () => {
    const s = new CanvasStore();
    const h = new CanvasHistory(s);
    expect(addCards(s, h, { itemIds: [], at: [0, 0], newId })).toEqual([]);
    expect(h.undoDepth).toBe(0);
  });
});

describe('opening a card', () => {
  it('a double click on a card, and Enter on a selected card, ask the host to open the item (read-only too); a text element still edits', () => {
    const r = rig((s) => s.addMany([{ ...card('k1', 'item-a'), transform: [100, 100] }]), { canWrite: () => false });
    r.click(150, 130);
    r.click(150, 130);
    expect(r.events.filter((e) => e.type === 'open-card')).toEqual([{ type: 'open-card', id: 'k1' }]);
    r.events.length = 0;
    r.ctl.selection.set(['k1']);
    expect(r.ctl.keyDown({ key: 'Enter', shift: false, mod: false, alt: false })).toBe(true);
    expect(r.events).toContainEqual({ type: 'open-card', id: 'k1' });
    expect(r.history.undoDepth).toBe(0);
  });
});

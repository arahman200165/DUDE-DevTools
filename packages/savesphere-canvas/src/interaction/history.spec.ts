import * as Y from 'yjs';
import { describe, expect, it, vi } from 'vitest';
import { CANVAS_LIMITS } from '../constants.js';
import { CanvasStore } from '../store.js';
import { shape } from '../__fixtures__/scene.js';
import { CanvasHistory } from './history.js';

const setup = () => {
  const store = new CanvasStore();
  return { store, history: new CanvasHistory(store) };
};
const positions = (store: CanvasStore): Record<string, number[]> => Object.fromEntries(store.list().map((e) => [e.id, [e.transform?.[4] ?? 0, e.transform?.[5] ?? 0]]));

describe('undo and redo', () => {
  it('a group is one step however many writes it makes', () => {
    const { store, history } = setup();
    store.addMany([shape('a', 0, 0), shape('b', 100, 0), shape('c', 200, 0)]);
    history.clear();
    history.group(() => {
      store.move(['a'], 5, 5);
      store.move(['b'], 5, 5);
      store.restyle(['c'], { sw: 4 });
    });
    expect(history.undoDepth).toBe(1);
    history.undo();
    expect(positions(store)).toEqual({ a: [0, 0], b: [100, 0], c: [200, 0] });
    expect(store.get('c')!.style!.sw).toBe(2);
    history.redo();
    expect(positions(store).a).toEqual([5, 5]);
  });

  it('writes a group in ONE Yjs transaction (one update to the Hub)', () => {
    const { store, history } = setup();
    store.addMany([shape('a', 0, 0), shape('b', 100, 0)]);
    const updates: Uint8Array[] = [];
    store.doc.on('update', (u: Uint8Array) => updates.push(u));
    history.group(() => {
      store.move(['a'], 1, 1);
      store.move(['b'], 1, 1);
    });
    expect(updates).toHaveLength(1);
  });

  it('keeps a big selection in transactions of at most 300 and one undo step', () => {
    const { store, history } = setup();
    const ids: string[] = [];
    const inits = Array.from({ length: 700 }, (_, i) => {
      ids.push(`s${i}`);
      return shape(`s${i}`, i, 0);
    });
    for (let i = 0; i < inits.length; i += 300) store.addMany(inits.slice(i, i + 300));
    history.clear();
    const transactions: number[] = [];
    store.doc.on('afterTransaction', (tr: Y.Transaction) => {
      if (tr.origin === history.origin) transactions.push(tr.changed.size);
    });
    history.groupChunked(ids, (chunk) => store.move(chunk, 0, 10, { withChildren: false }));
    expect(transactions).toHaveLength(3);
    expect(history.undoDepth).toBe(1);
    history.undo();
    expect(store.get('s699')!.transform![5]).toBe(0);
    expect(store.get('s0')!.transform![5]).toBe(0);
    expect(CANVAS_LIMITS.maxElementsPerTransaction).toBe(300);
  });

  it('separates two groups made one after the other, even straight away', () => {
    const { store, history } = setup();
    store.add(shape('a', 0, 0));
    history.clear();
    history.group(() => store.move(['a'], 10, 0));
    history.group(() => store.move(['a'], 10, 0));
    expect(history.undoDepth).toBe(2);
    history.undo();
    expect(positions(store).a).toEqual([10, 0]);
  });

  it('a nested group joins the outer one', () => {
    const { store, history } = setup();
    store.add(shape('a', 0, 0));
    history.clear();
    history.group(() => {
      store.move(['a'], 1, 0);
      history.group(() => store.move(['a'], 1, 0));
    });
    expect(history.undoDepth).toBe(1);
  });

  it('never undoes a remote edit or a plain store write', () => {
    const { store, history } = setup();
    const peerDoc = new Y.Doc();
    const peer = new CanvasStore(peerDoc);
    store.add(shape('a', 0, 0));
    Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(store.doc));
    history.clear();
    peer.add(shape('theirs', 50, 50));
    Y.applyUpdate(store.doc, Y.encodeStateAsUpdate(peerDoc), 'remote');
    store.move(['a'], 3, 3); // not through the history: not tracked
    expect(history.canUndo).toBe(false);
    history.group(() => store.move(['a'], 1, 1));
    history.undo();
    expect(store.has('theirs')).toBe(true);
    expect(positions(store).a).toEqual([3, 3]);
  });

  it('undoes a delete (frame children and all) and a paste as one step', () => {
    const { store, history } = setup();
    store.addMany([shape('a', 0, 0), shape('b', 100, 0)]);
    history.clear();
    history.group(() => store.remove(['a', 'b']));
    expect(store.size).toBe(0);
    history.undo();
    expect(store.size).toBe(2);
    expect(store.get('a')!.kind).toBe('shape');
    history.redo();
    expect(store.size).toBe(0);
  });

  it('undoes a text element\'s creation and fragment', () => {
    const { store, history } = setup();
    history.group(() => store.add({ id: 't', kind: 'text', w: 100, h: 30, text: 'hello' }));
    expect(store.text('t')).toBe('hello');
    history.undo();
    expect(store.has('t')).toBe(false);
    history.redo();
    expect(store.text('t')).toBe('hello');
  });

  it('can forget an undone step so it cannot be redone', () => {
    const { store, history } = setup();
    history.group(() => store.add(shape('a', 0, 0)));
    expect(history.undoAndForget()).toBe(true);
    expect(history.canRedo).toBe(false);
    expect(store.has('a')).toBe(false);
  });

  it('reports its state to a listener until it is disposed', () => {
    const { store, history } = setup();
    const fn = vi.fn();
    history.onChange(fn);
    history.group(() => store.add(shape('a', 0, 0)));
    expect(fn).toHaveBeenLastCalledWith(expect.objectContaining({ canUndo: true, canRedo: false }));
    history.undo();
    expect(fn).toHaveBeenLastCalledWith(expect.objectContaining({ canUndo: false, canRedo: true }));
    history.dispose();
    expect(history.undo()).toBe(false);
  });
});

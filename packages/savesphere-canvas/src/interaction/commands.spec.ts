import { describe, expect, it } from 'vitest';
import { CanvasStore } from '../store.js';
import { frame, shape } from '../__fixtures__/scene.js';
import { commitBoxResize, commitDelete, commitMatrix, commitReorder, commitRestyle, frameAtPoint, planReparent } from './commands.js';
import { CanvasHistory } from './history.js';

const setup = (init: (s: CanvasStore) => void) => {
  const store = new CanvasStore();
  init(store);
  const history = new CanvasHistory(store);
  history.clear();
  return { store, history };
};
const at = (store: CanvasStore, id: string): number[] => [store.get(id)!.transform![4], store.get(id)!.transform![5]];

describe('commitMatrix', () => {
  it('moves a frame with its children in one transaction and one undo step', () => {
    const { store, history } = setup((s) => s.addMany([frame('f', 0, 0, 300, 300), shape('in', 20, 20, { parent: 'f' }), shape('other', 500, 0)]));
    let updates = 0;
    store.doc.on('update', () => updates++);
    commitMatrix(store, history, ['f'], [1, 0, 0, 1, 40, 50]);
    expect(updates).toBe(1);
    expect(at(store, 'in')).toEqual([60, 70]);
    expect(at(store, 'other')).toEqual([500, 0]);
    expect(history.undoDepth).toBe(1);
    history.undo();
    expect(at(store, 'f')).toEqual([0, 0]);
    expect(at(store, 'in')).toEqual([20, 20]);
  });

  it('writes a selection of more than 300 elements in chunks, as one undo step', () => {
    const { store, history } = setup((s) => {
      for (let i = 0; i < 700; i += 100) s.addMany(Array.from({ length: 100 }, (_, j) => shape(`e${i + j}`, i + j, 0)));
    });
    const ids = store.ids();
    const sizes: number[] = [];
    store.doc.on('update', (u: Uint8Array) => sizes.push(u.length));
    commitMatrix(store, history, ids, [1, 0, 0, 1, 0, 10]);
    expect(sizes.length).toBe(3); // 700 elements: three transactions of at most 300
    expect(ids.every((id) => at(store, id)[1] === 10)).toBe(true);
    expect(history.undoDepth).toBe(1);
    history.undo();
    expect(ids.every((id) => at(store, id)[1] === 0)).toBe(true);
    expect(history.canUndo).toBe(false);
  });

  it('reparents on a plain move: into the frame under the centre, out of it, and not a frame into itself', () => {
    const { store, history } = setup((s) => s.addMany([frame('f', 400, 0, 300, 300), shape('a', 0, 0), shape('b', 450, 50, { parent: 'f' })]));
    commitMatrix(store, history, ['a'], [1, 0, 0, 1, 500, 50], { reparent: true });
    expect(store.get('a')!.parent).toBe('f');
    commitMatrix(store, history, ['b'], [1, 0, 0, 1, -450, 0], { reparent: true });
    expect(store.get('b')!.parent).toBeUndefined();
    expect(history.undoDepth).toBe(2);
    expect(planReparent(store, ['f'])).toEqual([]);
  });
});

describe('the other commits', () => {
  it('resizes a box by matrix without leaving a scale in the transform', () => {
    const { store, history } = setup((s) => s.add(shape('a', 100, 100)));
    expect(commitBoxResize(store, history, 'a', [2, 0, 0, 1, 0, 0])).toBe(true);
    expect(store.get('a')!.w).toBe(160);
    expect(store.get('a')!.transform![0]).toBeCloseTo(1, 9);
    expect(history.undoDepth).toBe(1);
  });

  it('deletes releasing the children of a frame, as one step, and returns what it removed', () => {
    const { store, history } = setup((s) => s.addMany([frame('f', 0, 0, 200, 200), shape('in', 10, 10, { parent: 'f' })]));
    expect(commitDelete(store, history, ['f'])).toEqual(['f']);
    expect(store.has('in')).toBe(true);
    expect(store.get('in')!.parent).toBeUndefined();
    expect(commitDelete(store, history, ['ghost'])).toEqual([]);
    expect(history.undoDepth).toBe(1);
  });

  it('reorders and restyles each as one step', () => {
    const { store, history } = setup((s) => s.addMany([shape('a', 0, 0), shape('b', 0, 0), shape('c', 0, 0)]));
    commitReorder(store, history, ['a'], 'front');
    expect(store.list().at(-1)!.id).toBe('a');
    commitRestyle(store, history, ['b', 'c'], { stroke: 'accent', sw: 3 });
    expect(store.get('c')!.style).toMatchObject({ stroke: 'accent', sw: 3 });
    expect(history.undoDepth).toBe(2);
  });

  it('finds the innermost topmost frame at a point', () => {
    const { store } = setup((s) => s.addMany([frame('outer', 0, 0, 500, 500), frame('inner', 100, 100, 200, 200, { parent: 'outer' })]));
    expect(frameAtPoint(store, [150, 150])).toBe('inner');
    expect(frameAtPoint(store, [450, 450])).toBe('outer');
    expect(frameAtPoint(store, [150, 150], new Set(['inner']))).toBe('outer');
    expect(frameAtPoint(store, [900, 900])).toBeUndefined();
  });
});

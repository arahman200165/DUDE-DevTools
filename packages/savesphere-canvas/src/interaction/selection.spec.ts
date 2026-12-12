import { describe, expect, it, vi } from 'vitest';
import { CanvasIndex } from '../spatial-index.js';
import { CanvasStore } from '../store.js';
import { connector, frame, shape } from '../__fixtures__/scene.js';
import { applyClick, marqueeModeFor, marqueeSelect, movingSet, rectBetween, selectAllIds, selectWithinFrame, SelectionModel } from './selection.js';

function scene() {
  const store = new CanvasStore();
  store.addMany([
    shape('a', 0, 0, { style: { sw: 0 } }), // 0..80 x 0..60
    shape('b', 200, 0, { style: { sw: 0 } }),
    shape('c', 0, 200, { style: { sw: 0 } }),
    frame('f', 500, 0, 400, 300),
    shape('in', 520, 40, { style: { sw: 0 }, parent: 'f' }),
    shape('in2', 700, 100, { style: { sw: 0 }, parent: 'f' }),
    connector('link', { bindA: { id: 'a' }, bindB: { id: 'b' } }),
  ]);
  return { store, index: new CanvasIndex(store) };
}

describe('the selection model', () => {
  it('keeps the order of selection, reports changes once and ignores no-ops', () => {
    const sel = new SelectionModel();
    const seen: string[][] = [];
    sel.onChange((ids) => seen.push([...ids]));
    expect(sel.set(['a', 'b'])).toBe(true);
    expect(sel.set(['a', 'b'])).toBe(false);
    expect(sel.add(['c', 'a'])).toBe(true);
    expect(sel.list()).toEqual(['a', 'b', 'c']);
    expect(sel.primary).toBe('c');
    expect(sel.toggle('a')).toBe(true);
    expect(sel.has('a')).toBe(false);
    expect(sel.clear()).toBe(true);
    expect(sel.clear()).toBe(false);
    expect(seen).toEqual([['a', 'b'], ['a', 'b', 'c'], ['b', 'c'], []]);
  });

  it('drops ids that no longer exist', () => {
    const { store } = scene();
    const sel = new SelectionModel();
    sel.set(['a', 'ghost']);
    expect(sel.prune(store)).toBe(true);
    expect(sel.list()).toEqual(['a']);
    expect(sel.prune(store)).toBe(false);
  });

  it('stops notifying a listener that unsubscribed', () => {
    const sel = new SelectionModel();
    const fn = vi.fn();
    const off = sel.onChange(fn);
    off();
    sel.set(['a']);
    expect(fn).not.toHaveBeenCalled();
  });
});

describe('click selection', () => {
  it('a click selects one element, shift toggles, empty space clears (shift keeps)', () => {
    const sel = new SelectionModel();
    expect(applyClick(sel, { hit: 'a', shift: false })).toBe('selected');
    expect(applyClick(sel, { hit: 'b', shift: true })).toBe('toggled');
    expect(sel.list()).toEqual(['a', 'b']);
    expect(applyClick(sel, { hit: 'a', shift: true })).toBe('toggled');
    expect(sel.list()).toEqual(['b']);
    expect(applyClick(sel, { hit: undefined, shift: true })).toBe('kept');
    expect(sel.size).toBe(1);
    expect(applyClick(sel, { hit: 'c', shift: false })).toBe('selected');
    expect(sel.list()).toEqual(['c']);
    expect(applyClick(sel, { hit: undefined, shift: false })).toBe('cleared');
    expect(sel.size).toBe(0);
  });

  it('a click on an element already in a group keeps the group (the controller narrows it on release)', () => {
    const sel = new SelectionModel();
    sel.set(['a', 'b']);
    expect(applyClick(sel, { hit: 'a', shift: false })).toBe('selected');
    expect(sel.list()).toEqual(['a', 'b']);
  });
});

describe('marquee', () => {
  it('goes by direction: left to right takes what it contains, right to left what it touches', () => {
    expect(marqueeModeFor(0, 10)).toBe('contain');
    expect(marqueeModeFor(10, 0)).toBe('intersect');
    const { index } = scene();
    // covers all of a and half of b
    const rect = rectBetween(-10, -10, 240, 70);
    expect(marqueeSelect(index, rect, 'contain')).toEqual(['a', 'link']); // the connector between a and b lies inside it
    expect(marqueeSelect(index, rect, 'intersect').sort()).toEqual(['a', 'b', 'link'].sort());
  });

  it('returns elements in draw order', () => {
    const { index } = scene();
    const ids = marqueeSelect(index, rectBetween(-10, -10, 400, 300), 'contain');
    expect(ids).toEqual(['a', 'b', 'c', 'link']);
  });

  it('takes a frame only when the box holds the whole frame, never for crossing it', () => {
    const { index } = scene();
    const inside = rectBetween(510, 30, 640, 120); // inside the frame, around 'in' only
    expect(marqueeSelect(index, inside, 'intersect')).toEqual(['in']);
    const around = rectBetween(480, -40, 920, 320);
    expect(marqueeSelect(index, around, 'intersect')).toEqual(expect.arrayContaining(['f', 'in', 'in2']));
    expect(marqueeSelect(index, rectBetween(480, -40, 700, 120), 'intersect')).not.toContain('f');
  });

  it('can filter what is selectable', () => {
    const { index } = scene();
    expect(marqueeSelect(index, rectBetween(-10, -10, 400, 300), 'contain', { filter: (e) => e.kind === 'shape' })).toEqual(['a', 'b', 'c']);
  });
});

describe('select all, select within a frame, the moving set', () => {
  it('selects everything in z order and the inside of one frame', () => {
    const { store } = scene();
    expect(selectAllIds(store)).toEqual(['a', 'b', 'c', 'f', 'in', 'in2', 'link']);
    expect(selectWithinFrame(store, 'f')).toEqual(['in', 'in2']);
    expect(selectWithinFrame(store, 'nope')).toEqual([]);
  });

  it('a dragged frame brings its children, once each, and drops ids that are gone', () => {
    const { store } = scene();
    expect(movingSet(store, ['f', 'in', 'ghost']).sort()).toEqual(['f', 'in', 'in2']);
    expect(movingSet(store, ['a'])).toEqual(['a']);
  });
});

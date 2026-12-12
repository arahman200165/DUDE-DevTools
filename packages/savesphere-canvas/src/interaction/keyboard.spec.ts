import { describe, expect, it } from 'vitest';
import { CanvasStore } from '../store.js';
import { connector, frame, shape } from '../__fixtures__/scene.js';
import { CANVAS_SHORTCUTS, accessibleWindow, describeElement, elementLabel, keyToAction, stepFocus, type KeyInput } from './keyboard.js';

const key = (k: string, over: Partial<KeyInput> = {}): KeyInput => ({ key: k, mod: false, shift: false, alt: false, ...over });
const sel = { hasSelection: true, editing: false };
const none = { hasSelection: false, editing: false };

describe('the shortcut map', () => {
  it('undo, redo (two ways), select all, duplicate, copy, cut, paste', () => {
    expect(keyToAction(key('z', { mod: true }), none)).toEqual({ type: 'undo' });
    expect(keyToAction(key('Z', { mod: true, shift: true }), none)).toEqual({ type: 'redo' });
    expect(keyToAction(key('y', { mod: true }), none)).toEqual({ type: 'redo' });
    expect(keyToAction(key('a', { mod: true }), none)).toEqual({ type: 'select-all' });
    expect(keyToAction(key('a', { mod: true, shift: true }), sel)).toEqual({ type: 'select-within-frame' });
    expect(keyToAction(key('d', { mod: true }), sel)).toEqual({ type: 'duplicate' });
    expect(keyToAction(key('c', { mod: true }), sel)).toEqual({ type: 'copy' });
    expect(keyToAction(key('x', { mod: true }), sel)).toEqual({ type: 'cut' });
    expect(keyToAction(key('v', { mod: true }), none)).toEqual({ type: 'paste' });
  });

  it('commands that need a selection are not the canvas\'s without one (the browser keeps its default)', () => {
    for (const k of [key('d', { mod: true }), key('c', { mod: true }), key('x', { mod: true }), key('Delete'), key('Backspace'), key('ArrowLeft'), key('Enter'), key(']'), key('[')]) expect(keyToAction(k, none)).toBeUndefined();
  });

  it('nudges by one, or ten with Shift', () => {
    expect(keyToAction(key('ArrowLeft'), sel)).toEqual({ type: 'nudge', dx: -1, dy: 0 });
    expect(keyToAction(key('ArrowDown', { shift: true }), sel)).toEqual({ type: 'nudge', dx: 0, dy: 10 });
    expect(keyToAction(key('ArrowUp'), sel)).toEqual({ type: 'nudge', dx: 0, dy: -1 });
    expect(keyToAction(key('ArrowRight', { shift: true }), sel)).toEqual({ type: 'nudge', dx: 10, dy: 0 });
  });

  it('delete, enter to edit, escape, tab, zoom and fit', () => {
    expect(keyToAction(key('Delete'), sel)).toEqual({ type: 'delete' });
    expect(keyToAction(key('Backspace'), sel)).toEqual({ type: 'delete' });
    expect(keyToAction(key('Enter'), sel)).toEqual({ type: 'edit' });
    expect(keyToAction(key('Escape'), none)).toEqual({ type: 'deselect' });
    expect(keyToAction(key('Tab'), none)).toEqual({ type: 'focus-next' });
    expect(keyToAction(key('Tab', { shift: true }), none)).toEqual({ type: 'focus-previous' });
    expect(keyToAction(key('+'), none)).toEqual({ type: 'zoom-in' });
    expect(keyToAction(key('='), none)).toEqual({ type: 'zoom-in' });
    expect(keyToAction(key('-'), none)).toEqual({ type: 'zoom-out' });
    expect(keyToAction(key('0'), none)).toEqual({ type: 'zoom-fit' });
    expect(keyToAction(key('1'), none)).toEqual({ type: 'zoom-actual' });
    expect(keyToAction(key('0', { mod: true }), none)).toEqual({ type: 'zoom-actual' });
  });

  it('z order and tools', () => {
    expect(keyToAction(key(']'), sel)).toEqual({ type: 'reorder', move: 'forward' });
    expect(keyToAction(key('['), sel)).toEqual({ type: 'reorder', move: 'backward' });
    expect(keyToAction(key(']', { mod: true }), sel)).toEqual({ type: 'reorder', move: 'front' });
    expect(keyToAction(key('[', { mod: true }), sel)).toEqual({ type: 'reorder', move: 'back' });
    expect(keyToAction(key('r'), none)).toEqual({ type: 'tool', tool: 'rectangle' });
    expect(keyToAction(key('V'), none)).toEqual({ type: 'tool', tool: 'select' });
    expect(keyToAction(key('t'), none)).toEqual({ type: 'tool', tool: 'text' });
    expect(keyToAction(key('r', { shift: true }), none)).toBeUndefined();
    expect(keyToAction(key('q'), none)).toBeUndefined();
    expect(keyToAction(key('?'), none)).toEqual({ type: 'help' });
  });

  it('leaves the keys to the text editor while one is open, except Escape, and to a toolbar text field', () => {
    const editing = { hasSelection: true, editing: true };
    for (const k of [key('z', { mod: true }), key('Delete'), key('r'), key('ArrowLeft'), key('Tab')]) expect(keyToAction(k, editing)).toBeUndefined();
    expect(keyToAction(key('Escape'), editing)).toEqual({ type: 'deselect' });
    expect(keyToAction(key('Delete'), { ...sel, inTextField: true })).toBeUndefined();
  });

  it('ignores Alt chords and other Ctrl chords', () => {
    expect(keyToAction(key('r', { alt: true }), none)).toBeUndefined();
    expect(keyToAction(key('q', { mod: true }), none)).toBeUndefined();
    expect(keyToAction(key('z', { mod: true, alt: true }), none)).toBeUndefined();
  });

  it('every documented shortcut is real: the help list names keys the map answers', () => {
    const probes: Record<string, KeyInput[]> = {
      'V': [key('v')], 'H': [key('h')], 'R': [key('r')], 'O': [key('o')], 'D': [key('d')], 'G': [key('g')], 'L': [key('l')], 'C': [key('c')], 'F': [key('f')], 'T': [key('t')], 'P': [key('p')],
      'Ctrl+A': [key('a', { mod: true })], 'Ctrl+Shift+A': [key('a', { mod: true, shift: true })], 'Escape': [key('Escape')],
      'Ctrl+Z': [key('z', { mod: true })], 'Ctrl+Shift+Z or Ctrl+Y': [key('z', { mod: true, shift: true }), key('y', { mod: true })],
      'Ctrl+C, Ctrl+X, Ctrl+V': [key('c', { mod: true }), key('x', { mod: true }), key('v', { mod: true })], 'Ctrl+D': [key('d', { mod: true })],
      'Delete': [key('Delete')], 'Enter': [key('Enter')], 'Arrow keys': [key('ArrowLeft')], ']  [': [key(']'), key('[')],
      'Ctrl+]  Ctrl+[': [key(']', { mod: true }), key('[', { mod: true })], '+  -': [key('+'), key('-')], '0': [key('0')], '1 or Ctrl+0': [key('1'), key('0', { mod: true })],
      'Tab, Shift+Tab': [key('Tab'), key('Tab', { shift: true })], '?': [key('?')],
    };
    const prose = new Set(['Shift+click', 'Alt while dragging', 'Shift while dragging', 'Space + drag, middle button, two fingers']);
    for (const s of CANVAS_SHORTCUTS) {
      if (prose.has(s.keys)) continue;
      const list = probes[s.keys];
      expect(list, `no probe for ${s.keys}`).toBeDefined();
      for (const k of list!) expect(keyToAction(k, sel), s.keys).toBeDefined();
    }
    expect(new Set(CANVAS_SHORTCUTS.map((s) => s.group)).size).toBeGreaterThanOrEqual(5);
  });
});

describe('moving focus through the elements in z order', () => {
  const order = ['a', 'b', 'c'];
  it('Tab starts at the first, Shift+Tab at the last, and both stop at the ends so focus can leave', () => {
    expect(stepFocus(order, undefined, 1)).toBe('a');
    expect(stepFocus(order, undefined, -1)).toBe('c');
    expect(stepFocus(order, 'a', 1)).toBe('b');
    expect(stepFocus(order, 'b', -1)).toBe('a');
    expect(stepFocus(order, 'c', 1)).toBe('leave');
    expect(stepFocus(order, 'a', -1)).toBe('leave');
    expect(stepFocus([], undefined, 1)).toBe('leave');
    expect(stepFocus(order, 'gone', 1)).toBe('a');
  });

  it('reaches every element exactly once', () => {
    const all = Array.from({ length: 50 }, (_, i) => `e${i}`);
    const seen: string[] = [];
    let cur: string | undefined;
    for (let i = 0; i < 60; i++) {
      const next = stepFocus(all, cur, 1);
      if (next === 'leave') break;
      seen.push(next);
      cur = next;
    }
    expect(seen).toEqual(all);
  });
});

describe('what a screen reader hears', () => {
  function scene() {
    const store = new CanvasStore();
    store.addMany([
      shape('r', 0, 0),
      shape('e', 100, 0, { data: { shape: 'ellipse' } }),
      frame('f', 0, 200, 300, 200, { style: { title: 'Plan' } }),
      shape('in', 20, 220, { parent: 'f' }),
      { id: 't', kind: 'text', w: 100, h: 30, text: 'hello   there\nworld' },
      { id: 'empty', kind: 'text', w: 100, h: 30 },
      connector('c', { bindA: { id: 'r' }, bindB: { id: 'e' } }),
      connector('free'),
    ]);
    return store;
  }

  it('names each kind', () => {
    const store = scene();
    const label = (id: string): string => elementLabel(store, store.get(id)!);
    expect(label('r')).toBe('Rectangle');
    expect(label('e')).toBe('Ellipse');
    expect(label('f')).toBe('Frame: Plan');
    expect(label('t')).toBe('Text: hello there world');
    expect(label('empty')).toBe('Empty text');
    expect(label('c')).toBe('Connector from Rectangle to Ellipse');
    expect(label('free')).toBe('Connector from a free end to a free end');
  });

  it('announces the label, the position and the contents of a frame', () => {
    const store = scene();
    expect(describeElement(store, store.get('f')!, 3, 8)).toBe('Frame: Plan, 3 of 8, 1 item inside');
    expect(describeElement(store, store.get('r')!, 1, 8)).toBe('Rectangle, 1 of 8');
  });

  it('windows the accessible list around the focused element with the true positions', () => {
    const store = new CanvasStore();
    const ids = Array.from({ length: 200 }, (_, i) => `s${String(i).padStart(3, '0')}`);
    for (let i = 0; i < ids.length; i += 100) store.addMany(ids.slice(i, i + 100).map((id, j) => shape(id, i + j, 0)));
    const order = store.list().map((e) => e.id);
    const w = accessibleWindow(store, order, order[100], 20);
    expect(w.total).toBe(200);
    expect(w.items).toHaveLength(20);
    expect(w.items.map((i) => i.id)).toContain(order[100]);
    expect(w.items[0]!.position).toBe(91);
    const top = accessibleWindow(store, order, undefined, 20);
    expect(top.items[0]!.position).toBe(1);
    const bottom = accessibleWindow(store, order, order[199], 20);
    expect(bottom.items.at(-1)!.position).toBe(200);
    expect(accessibleWindow(store, [], undefined).items).toEqual([]);
  });
});

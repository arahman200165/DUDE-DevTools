import { describe, expect, it } from 'vitest';
import { DEFAULT_DRAW_STYLE, keyToAction } from '@dude-devtools/savesphere-canvas';
import { TOOL_DEFS, buildToolbar, flatButtons, modeView, nextStop, resolveStop, shortcutGroups, type ToolbarState } from './savesphere-canvas-toolbar';

const state = (over: Partial<ToolbarState> = {}): ToolbarState => ({
  writable: true,
  started: true,
  tool: 'select',
  style: { ...DEFAULT_DRAW_STYLE },
  snap: { elements: true, grid: 0 },
  hasSelection: false,
  canUndo: false,
  canRedo: false,
  finger: false,
  zoomPercent: 100,
  ...over,
});
const ids = (s: ToolbarState): string[] => flatButtons(buildToolbar(s)).map((b) => b.id);
const find = (s: ToolbarState, id: string) => flatButtons(buildToolbar(s)).find((b) => b.id === id);

describe('the canvas toolbar view model', () => {
  it('offers every tool, the style controls, undo and redo, z order, snapping, zoom and help to someone who can write', () => {
    const all = ids(state());
    for (const t of TOOL_DEFS) expect(all).toContain(`tool:${t.tool}`);
    for (const id of ['stroke:fg', 'fill:none', 'fill:surface', 'width:2', 'undo', 'redo', 'duplicate', 'delete', 'z:front', 'z:forward', 'z:backward', 'z:back', 'snap:elements', 'snap:grid', 'finger', 'zoom:in', 'zoom:out', 'zoom:actual', 'zoom:fit', 'help']) expect(all).toContain(id);
    expect(new Set(all).size).toBe(all.length);
  });

  it('a view-only canvas offers Select, Hand, zoom and help, and nothing that writes', () => {
    const all = ids(state({ writable: false }));
    expect(all.filter((id) => id.startsWith('tool:'))).toEqual(['tool:select', 'tool:hand']);
    for (const id of ['undo', 'redo', 'delete', 'duplicate', 'finger', 'snap:grid', 'z:front', 'stroke:fg', 'fill:none', 'width:1']) expect(all).not.toContain(id);
    for (const id of ['zoom:in', 'zoom:out', 'zoom:fit', 'help']) expect(all).toContain(id);
  });

  it('marks the active tool, colour and width as pressed and the rest as not', () => {
    const s = state({ tool: 'ellipse', style: { stroke: 'accent', fill: 'surface', sw: 4 }, snap: { elements: false, grid: 20 }, finger: true });
    expect(find(s, 'tool:ellipse')!.pressed).toBe(true);
    expect(find(s, 'tool:select')!.pressed).toBe(false);
    expect(find(s, 'stroke:accent')!.pressed).toBe(true);
    expect(find(s, 'stroke:fg')!.pressed).toBe(false);
    expect(find(s, 'fill:surface')!.pressed).toBe(true);
    expect(find(s, 'fill:none')!.pressed).toBe(false);
    expect(find(state({ style: { stroke: 'fg', fill: null, sw: 2 } }), 'fill:none')!.pressed).toBe(true);
    expect(find(s, 'width:4')!.pressed).toBe(true);
    expect(find(s, 'snap:elements')!.pressed).toBe(false);
    expect(find(s, 'snap:grid')!.pressed).toBe(true);
    expect(find(s, 'finger')!.pressed).toBe(true);
  });

  it('disables what has nothing to act on', () => {
    expect(find(state(), 'undo')!.disabled).toBe(true);
    expect(find(state(), 'delete')!.disabled).toBe(true);
    expect(find(state(), 'z:front')!.disabled).toBe(true);
    const busy = state({ canUndo: true, canRedo: true, hasSelection: true });
    for (const id of ['undo', 'redo', 'delete', 'duplicate', 'z:front']) expect(find(busy, id)!.disabled).toBe(false);
    expect(find(state({ started: false }), 'zoom:fit')!.disabled).toBe(true);
    expect(find(state({ started: false }), 'tool:select')!.disabled).toBe(true);
  });

  it('every button has an accessible name, and swatches use theme token utilities only', () => {
    for (const b of flatButtons(buildToolbar(state()))) {
      expect(b.label.length).toBeGreaterThan(0);
      if (b.swatch) expect(b.swatch).toMatch(/^bg-(text|text-muted|accent|border|bg|panel-elevated)$/);
      expect(b.text !== undefined || b.swatch !== undefined || b.none === true).toBe(true);
    }
  });

  it('puts the shortcut in the tooltip, and the shortcuts it names are real', () => {
    expect(find(state(), 'tool:rectangle')!.label).toBe('Rectangle (R)');
    expect(find(state(), 'undo')!.label).toBe('Undo (Ctrl+Z)');
    for (const t of TOOL_DEFS) expect(keyToAction({ key: t.key.toLowerCase(), mod: false, shift: false, alt: false }, { hasSelection: false, editing: false })).toEqual({ type: 'tool', tool: t.tool });
  });

  it('shows the zoom on the actual size button', () => {
    expect(find(state({ zoomPercent: 250 }), 'zoom:actual')!.text).toBe('250%');
  });

  it('a button does what it says', () => {
    expect(find(state(), 'tool:text')!.action).toEqual({ kind: 'tool', tool: 'text' });
    expect(find(state(), 'width:8')!.action).toEqual({ kind: 'width', sw: 8 });
    expect(find(state(), 'fill:none')!.action).toEqual({ kind: 'fill', value: null });
    expect(find(state(), 'z:back')!.action).toEqual({ kind: 'action', action: { type: 'reorder', move: 'back' } });
    expect(find(state(), 'redo')!.action).toEqual({ kind: 'action', action: { type: 'redo' } });
  });
});

describe('roving focus', () => {
  const groups = buildToolbar(state());
  it('moves with the arrow keys, wraps, and skips what is disabled', () => {
    expect(nextStop(groups, 'tool:select', 'ArrowRight')).toBe('tool:hand');
    expect(nextStop(groups, 'tool:select', 'ArrowLeft')).toBe('help');
    expect(nextStop(groups, 'tool:hand', 'Home')).toBe('tool:select');
    expect(nextStop(groups, 'tool:hand', 'End')).toBe('help');
    expect(nextStop(groups, 'tool:hand', 'a')).toBeUndefined();
    // with an empty history and no selection the edit and order groups are disabled: the arrow keys step over them
    expect(nextStop(groups, 'width:8', 'ArrowRight')).toBe('snap:elements');
  });

  it('keeps a stop that still exists and otherwise falls back to the first', () => {
    expect(resolveStop(groups, 'tool:ellipse')).toBe('tool:ellipse');
    expect(resolveStop(groups, 'finger')).toBe('finger');
    expect(resolveStop(buildToolbar(state({ writable: false })), 'finger')).toBe('tool:select');
    expect(resolveStop(groups, null)).toBe('tool:select');
  });
});

describe('the mode sentence', () => {
  it('says what to do when editable and why it is view only otherwise', () => {
    expect(modeView(true).hint).toMatch(/Press \? for every shortcut/);
    expect(modeView(true).label).toBe('Canvas, editable');
    const off = modeView(false, 'offline');
    expect(off.writable).toBe(false);
    expect(off.hint).toMatch(/^View only\. The Hub link is down\./);
    expect(off.label).toBe('Canvas, view only');
    expect(modeView(false).hint).toMatch(/^View only\. Scroll to pan/);
    expect(modeView(false, 'trashed').hint).toMatch(/in the trash/);
  });

  it('groups the shortcut list for the help panel and loses none', () => {
    const groups = shortcutGroups();
    expect(groups.map((g) => g.group)).toContain('Tools');
    expect(groups.map((g) => g.group)).toContain('Keyboard access');
    expect(groups.reduce((n, g) => n + g.items.length, 0)).toBeGreaterThan(20);
  });
});

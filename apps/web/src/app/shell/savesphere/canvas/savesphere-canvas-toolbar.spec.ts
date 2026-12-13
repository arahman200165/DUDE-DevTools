import { describe, expect, it } from 'vitest';
import { DEFAULT_DRAW_STYLE, keyToAction } from '@dude-devtools/savesphere-canvas';
import { CONVERT_NO_ENGINE_HINT, INK_SUB_TOOLS, TOOL_DEFS, buildToolbar, convertHintFor, flatButtons, inkSwatchesFor, modeView, nextStop, resolveStop, shortcutGroups, type InkToolbarState, type ToolbarState } from './savesphere-canvas-toolbar';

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

const inkState = (over: Partial<InkToolbarState> = {}): InkToolbarState => ({
  tool: 'pen',
  widthIndex: 1,
  color: 'auto',
  shapeSnapping: true,
  hasInkSelection: false,
  convert: { enabled: false, hint: 'Select some ink first' },
  replace: false,
  ...over,
});

describe('the ink tool in the toolbar (Milestone 992)', () => {
  it('offers the Ink tool with its shortcut, and no ink controls while another tool is current', () => {
    expect(find(state(), 'tool:ink')!.label).toBe('Ink (pen, highlighter, erasers, lasso) (P)');
    const all = ids(state({ ink: inkState() }));
    expect(all.filter((id) => id.startsWith('ink'))).toEqual([]);
    expect(all).toContain('width:2');
  });

  it('shows the sub-tools, widths, colours, shape snapping and convert while Ink is current, in place of the shape style groups', () => {
    const s = state({ tool: 'ink', ink: inkState() });
    const all = ids(s);
    for (const t of INK_SUB_TOOLS) expect(all).toContain(`ink:${t.tool}`);
    for (const id of ['ink-width:0', 'ink-width:1', 'ink-width:2', 'ink-color:auto', 'ink:snap', 'ink:convert', 'ink:replace']) expect(all).toContain(id);
    for (const id of ['stroke:fg', 'fill:none', 'width:2']) expect(all).not.toContain(id);
    expect(find(s, 'tool:ink')!.pressed).toBe(true);
    expect(find(s, 'ink:pen')!.pressed).toBe(true);
    expect(find(s, 'ink-width:1')!.pressed).toBe(true);
    expect(find(s, 'ink-color:auto')!.pressed).toBe(true);
    expect(new Set(all).size).toBe(all.length);
  });

  it('the highlighter has its own colours, and the erasers and the lasso have no width or colour', () => {
    expect(ids(state({ tool: 'ink', ink: inkState({ tool: 'highlighter', color: '#ffe60066' }) }))).toContain('ink-color:#ffe60066');
    expect(find(state({ tool: 'ink', ink: inkState({ tool: 'highlighter', color: '#ffe60066' }) }), 'ink-color:#ffe60066')!.pressed).toBe(true);
    for (const tool of ['eraser', 'partial-eraser', 'lasso'] as const) {
      const all = ids(state({ tool: 'ink', ink: inkState({ tool }) }));
      expect(all.filter((id) => id.startsWith('ink-width') || id.startsWith('ink-color'))).toEqual([]);
      expect(all).toContain('ink:convert');
    }
    expect(inkSwatchesFor('pen')[0]!.color).toBe('auto');
  });

  it('ink colours are content data (inline), never a theme utility; auto is its own mark', () => {
    const buttons = flatButtons(buildToolbar(state({ tool: 'ink', ink: inkState() }))).filter((b) => b.id.startsWith('ink-color:'));
    expect(buttons.length).toBeGreaterThan(3);
    for (const b of buttons) {
      expect(b.swatch).toBeUndefined();
      expect(b.inkAuto === true || /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(b.inkColor ?? '')).toBe(true);
    }
    expect(buttons.find((b) => b.id === 'ink-color:auto')!.inkAuto).toBe(true);
  });

  it('buttons do what they say, and a view-only canvas offers no ink at all', () => {
    const s = state({ tool: 'ink', ink: inkState() });
    expect(find(s, 'ink:eraser')!.action).toEqual({ kind: 'ink-tool', tool: 'eraser' });
    expect(find(s, 'ink-width:2')!.action).toEqual({ kind: 'ink-width', index: 2 });
    expect(find(s, 'ink:snap')!.action).toEqual({ kind: 'ink-snap' });
    expect(find(s, 'ink:convert')!.action).toEqual({ kind: 'ink-convert' });
    expect(find(s, 'ink:replace')!.action).toEqual({ kind: 'ink-replace' });
    const ro = ids(state({ writable: false, tool: 'ink', ink: inkState() }));
    expect(ro.filter((id) => id.startsWith('ink') || id.startsWith('image'))).toEqual([]);
    expect(ro.filter((id) => id.startsWith('tool:'))).toEqual(['tool:select', 'tool:hand']);
  });

  it('Convert to text is disabled with its reason until there is ink and a ready engine, and Replace and Shapes show their state', () => {
    const off = find(state({ tool: 'ink', ink: inkState() }), 'ink:convert')!;
    expect(off.disabled).toBe(true);
    expect(off.label).toMatch(/Select some ink/);
    const on = find(state({ tool: 'ink', ink: inkState({ convert: { enabled: true, hint: 'go' } }) }), 'ink:convert')!;
    expect(on.disabled).toBe(false);
    expect(find(state({ tool: 'ink', ink: inkState({ replace: true, shapeSnapping: false }) }), 'ink:replace')!.pressed).toBe(true);
    expect(find(state({ tool: 'ink', ink: inkState({ replace: true, shapeSnapping: false }) }), 'ink:snap')!.pressed).toBe(false);
  });

  it('Add image is offered with the input controls, disabled when this copy cannot upload, and absent when the host does not say', () => {
    expect(ids(state())).not.toContain('image:add');
    expect(find(state({ canAddImage: true }), 'image:add')!.disabled).toBe(false);
    expect(find(state({ canAddImage: false }), 'image:add')!.disabled).toBe(true);
    expect(find(state({ canAddImage: true }), 'image:add')!.action).toEqual({ kind: 'add-image' });
  });

  it('Add item card is offered on a writable canvas, disabled or hidden as the host says, and opens the picker (Milestone 993)', () => {
    expect(ids(state())).not.toContain('card:add');
    expect(find(state({ canAddCard: true }), 'card:add')!.disabled).toBe(false);
    expect(find(state({ canAddCard: false }), 'card:add')!.disabled).toBe(true);
    expect(find(state({ canAddCard: true }), 'card:add')!.action).toEqual({ kind: 'add-card' });
    expect(find(state({ canAddCard: true }), 'card:add')!.label).toMatch(/drag an item/);
  });

  it('the finger toggle now says it covers the mouse and that Ink needs a pen without it', () => {
    expect(find(state(), 'finger')!.label).toMatch(/finger or mouse/);
    expect(find(state(), 'finger')!.label).toMatch(/Ink then needs a pen|the Ink tool then needs a pen/);
  });
});

describe('the convert-to-text hint', () => {
  const base = { writable: true, inkSelected: 2, converting: false, engine: 'ready' as const };
  it('is enabled only for selected ink and a ready engine', () => {
    expect(convertHintFor(base).enabled).toBe(true);
    expect(convertHintFor({ ...base, inkSelected: 0 }).enabled).toBe(false);
    expect(convertHintFor({ ...base, writable: false }).enabled).toBe(false);
    expect(convertHintFor({ ...base, converting: true }).enabled).toBe(false);
    expect(convertHintFor({ ...base, engine: 'checking' }).enabled).toBe(false);
    expect(convertHintFor({ ...base, engine: 'not-ready' }).enabled).toBe(false);
  });
  it('says why when there is no engine here (Hub web and PWA): recognition never starts silently and is not offered as a dead promise', () => {
    const none = convertHintFor({ ...base, engine: 'none' });
    expect(none.enabled).toBe(false);
    expect(none.hint).toBe(CONVERT_NO_ENGINE_HINT);
  });
});

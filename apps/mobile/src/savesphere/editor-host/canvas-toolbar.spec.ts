import { describe, expect, it } from 'vitest';
import { BRIDGE_CANVAS_COMMANDS, BRIDGE_CANVAS_TOOLS } from '@dude-devtools/savesphere/bridge/index';
import { READ_ONLY_CANVASES, READ_ONLY_NOTES, editorAccess, fallbackNote } from './access';
import { CANVAS_ACTION_BUTTONS, CANVAS_TOOL_BUTTONS, canvasReadOnlyNote, canvasToolbarView, inkPaletteShouldStop } from './canvas-toolbar';
import type { CanvasToolbarState } from './controller';

const state = (over: Partial<CanvasToolbarState> = {}): CanvasToolbarState => ({ tool: 'select', canUndo: false, canRedo: false, selection: 0, zoom: 1, ...over });

describe('the canvas tool bar (Milestone 994 part B)', () => {
  it('offers exactly the bridge tools and commands, in a fixed order, and nothing the page would refuse', () => {
    expect(CANVAS_TOOL_BUTTONS.map(b => b.tool)).toEqual([...BRIDGE_CANVAS_TOOLS]);
    const known = new Set<string>(BRIDGE_CANVAS_COMMANDS);
    for (const b of CANVAS_TOOL_BUTTONS) expect(known.has(`tool-${b.tool}`), b.tool).toBe(true);
    for (const b of CANVAS_ACTION_BUTTONS) expect(known.has(b.command), b.command).toBe(true);
    expect(CANVAS_TOOL_BUTTONS.filter(b => !b.writes).map(b => b.tool)).toEqual(['select', 'hand']);
  });

  it('is all disabled before the page has reported, and selects the reported tool afterwards', () => {
    const idle = canvasToolbarView(null, true);
    expect(idle.tools.every(t => t.disabled && !t.selected)).toBe(true);
    expect(idle.actions.every(a => a.disabled)).toBe(true);
    const ink = canvasToolbarView(state({ tool: 'ink' }), true);
    expect(ink.tools.filter(t => t.selected).map(t => t.tool)).toEqual(['ink']);
    expect(ink.tools.some(t => t.disabled)).toBe(false);
  });

  it('enables undo, redo, delete and duplicate only when they can do something, and fit and zoom always', () => {
    const none = canvasToolbarView(state(), true);
    expect(Object.fromEntries(none.actions.map(a => [a.command, a.disabled]))).toEqual({ undo: true, redo: true, delete: true, duplicate: true, 'zoom-out': false, 'zoom-in': false, fit: false, 'convert-to-text': true });
    const some = canvasToolbarView(state({ canUndo: true, canRedo: true, selection: 3 }), true);
    expect(some.actions.every(a => !a.disabled)).toBe(true);
    expect(some.selectionLabel).toBe('3 elements selected');
    expect(canvasToolbarView(state({ selection: 1 }), true).selectionLabel).toBe('1 element selected');
    expect(none.selectionLabel).toBe('Nothing selected');
  });

  it('a read-only canvas keeps select, hand, fit and zoom and disables every writing tool and action', () => {
    const ro = canvasToolbarView(state({ canUndo: true, canRedo: true, selection: 2, zoom: 1.5 }), false);
    expect(ro.tools.filter(t => !t.disabled).map(t => t.tool)).toEqual(['select', 'hand']);
    expect(ro.actions.filter(a => !a.disabled).map(a => a.command)).toEqual(['zoom-out', 'zoom-in', 'fit']);
    expect(ro.zoomLabel).toBe('150%');
  });

  it('the ink palette follows the page: any other tool, chosen here or by the page, turns it off', () => {
    expect(inkPaletteShouldStop(true, 'select')).toBe(true);
    expect(inkPaletteShouldStop(true, 'rectangle')).toBe(true);
    expect(inkPaletteShouldStop(true, 'ink')).toBe(false);
    expect(inkPaletteShouldStop(false, 'select')).toBe(false);
    expect(inkPaletteShouldStop(true, null)).toBe(false); // nothing reported yet: leave the palette alone
  });

  it('says why a canvas cannot be written in plain words', () => {
    expect(canvasReadOnlyNote(null)).toBeNull();
    expect(canvasReadOnlyNote('trashed')).toMatch(/trash/);
    expect(canvasReadOnlyNote('update-required')).toMatch(/Update DUDE/);
    expect(canvasReadOnlyNote('anything else')).toBe('This canvas is read-only.');
  });
});

describe('editor access for a canvas', () => {
  const canvas = { type: 'canvas' as const, trashedAt: null, syncState: 'synced' as const };
  it('lets a live canvas with a document be edited, and a new local one without a document row', () => {
    expect(editorAccess(canvas, { snapshot: null }, 'canvas')).toEqual({ editable: true, reason: null });
    expect(editorAccess({ ...canvas, syncState: 'pending' }, null, 'canvas')).toEqual({ editable: true, reason: null });
  });
  it('is read-only for trash, a missing item, another type and a Hub canvas whose document has not been pulled', () => {
    expect(editorAccess({ ...canvas, trashedAt: '2026-12-12T10:00:00.000Z' }, { snapshot: null }, 'canvas')).toEqual({ editable: false, reason: 'trashed' });
    expect(editorAccess(null, null, 'canvas')).toEqual({ editable: false, reason: 'not-on-device' });
    expect(editorAccess({ ...canvas, type: 'note' }, null, 'canvas')).toEqual({ editable: false, reason: 'not-a-canvas' });
    expect(editorAccess(canvas, null, 'canvas')).toEqual({ editable: false, reason: 'text-not-downloaded' });
    // a note is still judged as a note, a canvas is not a note
    expect(editorAccess(canvas, { snapshot: null })).toEqual({ editable: false, reason: 'not-a-note' });
  });
  it('has words for every reason, for a note and for a canvas', () => {
    for (const reason of Object.keys(READ_ONLY_NOTES)) expect(Object.keys(READ_ONLY_CANVASES), reason).toContain(reason);
    expect(fallbackNote('trashed', 'x', 'canvas')).toBe(READ_ONLY_CANVASES.trashed);
    expect(fallbackNote('trashed', 'x')).toBe(READ_ONLY_NOTES.trashed);
    expect(fallbackNote('render-process-gone', 'Canvas unavailable.', 'canvas')).toBe('Canvas unavailable.');
  });
});

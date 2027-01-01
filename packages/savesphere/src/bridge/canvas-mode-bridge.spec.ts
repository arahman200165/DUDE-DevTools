import { describe, expect, it } from 'vitest';
import {
  BRIDGE_CANVAS_COMMANDS,
  BRIDGE_CANVAS_MAX_SELECTION,
  BRIDGE_CANVAS_TOOLS,
  BRIDGE_INIT_MODES,
  BRIDGE_PROTOCOL_VERSION,
  encodeToEditor,
  encodeToNative,
  parseToEditor,
  parseToNative,
  type ToEditorMessage,
  type ToNativeMessage,
} from './bridge.js';

/** Milestone 994 part B: `init.mode`, `canvas-command` and `canvas-state`. All additive: protocol 2 stays. */
const frame = (message: Record<string, unknown>): string => JSON.stringify({ v: BRIDGE_PROTOCOL_VERSION, ...message });
const init = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ type: 'init', itemId: 'item-1', readOnly: false, stateBase64: '', ...over });
const state = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ type: 'canvas-state', tool: 'select', canUndo: false, canRedo: true, selection: 2, zoom: 1.5, ...over });

describe('init mode (Milestone 994 part B)', () => {
  it('keeps protocol 2: an init with no mode is a note, exactly as before', () => {
    expect(BRIDGE_PROTOCOL_VERSION).toBe(2);
    expect(BRIDGE_INIT_MODES).toEqual(['note', 'canvas']);
    expect(parseToEditor(frame(init()))).toEqual({ ok: true, message: init() });
  });

  it('accepts note and canvas and refuses every other mode', () => {
    for (const mode of BRIDGE_INIT_MODES) expect(parseToEditor(frame(init({ mode }))).ok, mode).toBe(true);
    for (const mode of ['pdf', 'Canvas', '', 'canvas ', null, 1, true, [], {}, '__proto__']) expect(parseToEditor(frame(init({ mode }))).ok, JSON.stringify(mode)).toBe(false);
  });

  it('round-trips through the encoder', () => {
    const message = init({ mode: 'canvas', stateBase64: 'AAAA' }) as unknown as ToEditorMessage;
    const encoded = encodeToEditor(message);
    expect(encoded.ok).toBe(true);
    if (encoded.ok) expect(parseToEditor(encoded.frame)).toEqual({ ok: true, message });
  });
});

describe('canvas-command (to the page)', () => {
  it('lists every tool as a command, plus the actions, and nothing else', () => {
    expect(BRIDGE_CANVAS_COMMANDS).toEqual([...BRIDGE_CANVAS_TOOLS.map(tool => `tool-${tool}`), 'undo', 'redo', 'delete', 'duplicate', 'fit', 'zoom-in', 'zoom-out', 'convert-to-text']);
    for (const command of BRIDGE_CANVAS_COMMANDS) {
      const encoded = encodeToEditor({ type: 'canvas-command', command } as ToEditorMessage);
      expect(encoded.ok, command).toBe(true);
    }
  });

  it('refuses an unknown command, a missing or mistyped one, and extra fields', () => {
    for (const bad of [{ command: 'tool-laser' }, { command: 'paste' }, { command: '' }, { command: 3 }, { command: null }, {}, { command: 'undo', extra: 1 }, { command: 'tool-select', tool: 'select' }]) {
      expect(parseToEditor(frame({ type: 'canvas-command', ...bad })).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it('goes one way: native cannot receive it', () => {
    expect(parseToNative(frame({ type: 'canvas-command', command: 'undo' })).ok).toBe(false);
  });
});

describe('canvas-state (to native)', () => {
  it('round-trips and goes one way', () => {
    const encoded = encodeToNative(state() as unknown as ToNativeMessage);
    expect(encoded.ok).toBe(true);
    if (encoded.ok) expect(parseToNative(encoded.frame)).toEqual({ ok: true, message: state() });
    expect(parseToEditor(frame(state())).ok).toBe(false);
  });

  it('accepts every tool and the selection and zoom ranges at their ends', () => {
    for (const tool of BRIDGE_CANVAS_TOOLS) expect(parseToNative(frame(state({ tool }))).ok, tool).toBe(true);
    for (const selection of [0, 1, BRIDGE_CANVAS_MAX_SELECTION]) expect(parseToNative(frame(state({ selection }))).ok, String(selection)).toBe(true);
    for (const zoom of [0.1, 1, 8]) expect(parseToNative(frame(state({ zoom }))).ok, String(zoom)).toBe(true);
  });

  it('refuses a hostile report field by field', () => {
    const bad: Array<Record<string, unknown>> = [
      { tool: 'laser' }, { tool: 'ink ' }, { tool: 1 }, { tool: undefined }, { canUndo: 'yes' }, { canRedo: 1 }, { canUndo: undefined },
      { selection: -1 }, { selection: BRIDGE_CANVAS_MAX_SELECTION + 1 }, { selection: 1.5 }, { selection: Number.NaN }, { selection: '3' },
      { zoom: 0.0999 }, { zoom: 8.0001 }, { zoom: 0 }, { zoom: -1 }, { zoom: Number.POSITIVE_INFINITY }, { zoom: null }, { extra: true }, { selected: [] },
    ];
    for (const over of bad) expect(parseToNative(frame(state(over))).ok, JSON.stringify(over)).toBe(false);
  });
});

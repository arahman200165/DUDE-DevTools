/**
 * The keyboard path of a canvas (PD-233, Milestone 991 part B), as pure functions: the shortcut map (`keyToAction`), the shortcut help list, the navigation through elements in z order that makes
 * every element reachable without a pointer (`stepFocus`), the text announced for the focused element (`describeElement`) and the window of elements the offscreen accessible list renders (a canvas
 * may hold 10,000 elements; the list shows the focused one and its neighbours, with `aria-setsize` and `aria-posinset` carrying the whole).
 */
import type { CanvasStore } from '../store.js';
import type { ReorderMove } from '../order.js';
import type { CanvasElement } from '../types.js';

export type ToolId = 'select' | 'hand' | 'rectangle' | 'ellipse' | 'diamond' | 'triangle' | 'line' | 'connector' | 'frame' | 'text' | (string & {});

export type CanvasAction =
  | { type: 'nudge'; dx: number; dy: number }
  | { type: 'delete' }
  | { type: 'duplicate' }
  | { type: 'copy' }
  | { type: 'cut' }
  | { type: 'paste' }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'select-all' }
  | { type: 'select-within-frame' }
  | { type: 'deselect' }
  | { type: 'edit' }
  | { type: 'zoom-in' }
  | { type: 'zoom-out' }
  | { type: 'zoom-fit' }
  | { type: 'zoom-actual' }
  | { type: 'focus-next' }
  | { type: 'focus-previous' }
  | { type: 'reorder'; move: ReorderMove }
  | { type: 'tool'; tool: ToolId }
  | { type: 'help' };

export interface KeyInput {
  key: string;
  /** `KeyboardEvent.code`, for keys whose `key` changes with the layout. */
  code?: string;
  /** Control, or Command on a Mac. */
  mod: boolean;
  shift: boolean;
  alt: boolean;
}

export interface KeyContext {
  hasSelection: boolean;
  /** A text element is open for editing: every key belongs to the editor except Escape. */
  editing: boolean;
  /** The platform's text field has focus (a toolbar input): the canvas keeps its hands off. */
  inTextField?: boolean;
}

/** The nudge in world units: one, or ten with Shift. */
export const NUDGE_STEP = 1;
export const NUDGE_STEP_LARGE = 10;

const TOOL_KEYS: Readonly<Record<string, ToolId>> = { v: 'select', h: 'hand', r: 'rectangle', o: 'ellipse', d: 'diamond', g: 'triangle', l: 'line', c: 'connector', f: 'frame', t: 'text', p: 'ink' };

/**
 * The canvas action for a key press, or `undefined` when the key is not the canvas's. While a text element is edited only Escape is the canvas's; in a toolbar text field nothing is. A key that is
 * a canvas shortcut but needs a selection (delete, nudge, duplicate) answers `undefined` without one, so the browser keeps its default.
 */
export function keyToAction(k: KeyInput, ctx: KeyContext): CanvasAction | undefined {
  if (ctx.inTextField) return undefined;
  if (ctx.editing) return k.key === 'Escape' ? { type: 'deselect' } : undefined;
  const key = k.key.length === 1 ? k.key.toLowerCase() : k.key;
  if (k.mod && !k.alt) {
    switch (key) {
      case 'z':
        return k.shift ? { type: 'redo' } : { type: 'undo' };
      case 'y':
        return { type: 'redo' };
      case 'a':
        return k.shift ? { type: 'select-within-frame' } : { type: 'select-all' };
      case 'd':
        return ctx.hasSelection ? { type: 'duplicate' } : undefined;
      case 'c':
        return ctx.hasSelection ? { type: 'copy' } : undefined;
      case 'x':
        return ctx.hasSelection ? { type: 'cut' } : undefined;
      case 'v':
        return { type: 'paste' };
      case ']':
        return ctx.hasSelection ? { type: 'reorder', move: 'front' } : undefined;
      case '[':
        return ctx.hasSelection ? { type: 'reorder', move: 'back' } : undefined;
      case '0':
        return { type: 'zoom-actual' };
      case '=':
      case '+':
        return { type: 'zoom-in' };
      case '-':
        return { type: 'zoom-out' };
      default:
        return undefined;
    }
  }
  if (k.mod || k.alt) return undefined;
  switch (key) {
    case 'Escape':
      return { type: 'deselect' };
    case 'Delete':
    case 'Backspace':
      return ctx.hasSelection ? { type: 'delete' } : undefined;
    case 'Enter':
    case 'F2':
      return ctx.hasSelection ? { type: 'edit' } : undefined;
    case 'Tab':
      return k.shift ? { type: 'focus-previous' } : { type: 'focus-next' };
    case 'ArrowLeft':
    case 'ArrowRight':
    case 'ArrowUp':
    case 'ArrowDown': {
      if (!ctx.hasSelection) return undefined;
      const step = k.shift ? NUDGE_STEP_LARGE : NUDGE_STEP;
      return { type: 'nudge', dx: key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0, dy: key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0 };
    }
    case '+':
    case '=':
      return { type: 'zoom-in' };
    case '-':
    case '_':
      return { type: 'zoom-out' };
    case '0':
      return { type: 'zoom-fit' };
    case '1':
      return { type: 'zoom-actual' };
    case ']':
      return ctx.hasSelection ? { type: 'reorder', move: 'forward' } : undefined;
    case '[':
      return ctx.hasSelection ? { type: 'reorder', move: 'backward' } : undefined;
    case '?':
      return { type: 'help' };
    default: {
      const tool = TOOL_KEYS[key];
      return tool && !k.shift ? { type: 'tool', tool } : undefined;
    }
  }
}

export interface ShortcutHelp {
  keys: string;
  does: string;
  group: 'Tools' | 'Selection' | 'Edit' | 'Arrange' | 'View' | 'Keyboard access';
}

/** The shortcuts, for the help list on the page. Kept beside `keyToAction`; a spec checks that every entry here is something `keyToAction` answers. */
export const CANVAS_SHORTCUTS: readonly ShortcutHelp[] = [
  { keys: 'V', does: 'Select tool', group: 'Tools' },
  { keys: 'H', does: 'Hand tool (drag to pan)', group: 'Tools' },
  { keys: 'R', does: 'Rectangle', group: 'Tools' },
  { keys: 'O', does: 'Ellipse', group: 'Tools' },
  { keys: 'D', does: 'Diamond', group: 'Tools' },
  { keys: 'G', does: 'Triangle', group: 'Tools' },
  { keys: 'L', does: 'Line', group: 'Tools' },
  { keys: 'C', does: 'Connector', group: 'Tools' },
  { keys: 'F', does: 'Frame', group: 'Tools' },
  { keys: 'T', does: 'Text', group: 'Tools' },
  { keys: 'P', does: 'Ink (pen, highlighter, erasers, lasso)', group: 'Tools' },
  { keys: 'Ctrl+A', does: 'Select all', group: 'Selection' },
  { keys: 'Ctrl+Shift+A', does: 'Select everything inside the selected frame', group: 'Selection' },
  { keys: 'Escape', does: 'Deselect, or leave text editing', group: 'Selection' },
  { keys: 'Shift+click', does: 'Add to or remove from the selection', group: 'Selection' },
  { keys: 'Ctrl+Z', does: 'Undo', group: 'Edit' },
  { keys: 'Ctrl+Shift+Z or Ctrl+Y', does: 'Redo', group: 'Edit' },
  { keys: 'Ctrl+C, Ctrl+X, Ctrl+V', does: 'Copy, cut and paste (also between canvases)', group: 'Edit' },
  { keys: 'Ctrl+D', does: 'Duplicate', group: 'Edit' },
  { keys: 'Delete', does: 'Delete the selection', group: 'Edit' },
  { keys: 'Enter', does: 'Edit the selected text', group: 'Edit' },
  { keys: 'Arrow keys', does: 'Move the selection by 1 (Shift: 10)', group: 'Arrange' },
  { keys: ']  [', does: 'Bring forward, send backward', group: 'Arrange' },
  { keys: 'Ctrl+]  Ctrl+[', does: 'Bring to front, send to back', group: 'Arrange' },
  { keys: 'Alt while dragging', does: 'Do not snap', group: 'Arrange' },
  { keys: 'Shift while dragging', does: 'Move along one axis, keep proportions, rotate in steps of 15 degrees', group: 'Arrange' },
  { keys: '+  -', does: 'Zoom in and out', group: 'View' },
  { keys: '0', does: 'Fit everything', group: 'View' },
  { keys: '1 or Ctrl+0', does: 'Actual size', group: 'View' },
  { keys: 'Space + drag, middle button, two fingers', does: 'Pan', group: 'View' },
  { keys: 'Tab, Shift+Tab', does: 'Move to the next or previous element in stacking order', group: 'Keyboard access' },
  { keys: '?', does: 'Show this list', group: 'Keyboard access' },
];

// ---------------------------------------------------------------------------------------------------- navigation

/**
 * The element focus moves to when Tab (`dir` 1) or Shift+Tab (-1) is pressed. `order` is the elements in z order. With no current element Tab goes to the first and Shift+Tab to the last. Past
 * either end the answer is `'leave'`: the page lets the browser move focus out of the canvas, so the canvas is never a keyboard trap.
 */
export function stepFocus(order: readonly string[], current: string | undefined, dir: 1 | -1): string | 'leave' {
  if (order.length === 0) return 'leave';
  const i = current === undefined ? -1 : order.indexOf(current);
  if (i < 0) return dir === 1 ? order[0]! : order[order.length - 1]!;
  const next = i + dir;
  return next < 0 || next >= order.length ? 'leave' : order[next]!;
}

const KIND_NAME: Record<string, string> = { ink: 'Drawing', text: 'Text', shape: 'Shape', connector: 'Connector', image: 'Image', card: 'Card', frame: 'Frame' };
const SHAPE_NAME: Record<string, string> = { rectangle: 'Rectangle', ellipse: 'Ellipse', diamond: 'Diamond', triangle: 'Triangle', line: 'Line' };

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The short name of an element for a screen reader: "Rectangle", "Text: hello", "Frame: Plan", "Drawing", "Connector from A to B". */
export function elementLabel(store: Pick<CanvasStore, 'get' | 'text'>, el: CanvasElement): string {
  switch (el.kind) {
    case 'shape':
      return SHAPE_NAME[(el.data as Record<string, unknown> | undefined)?.shape as string] ?? 'Shape';
    case 'text': {
      const t = store.text(el.id).replace(/\s+/g, ' ').trim();
      return t ? `Text: ${clip(t, 60)}` : 'Empty text';
    }
    case 'frame': {
      const title = typeof el.style?.title === 'string' ? el.style.title.trim() : '';
      return title ? `Frame: ${clip(title, 60)}` : 'Frame';
    }
    case 'card': {
      const title = typeof (el.data as Record<string, unknown> | undefined)?.title === 'string' ? ((el.data as Record<string, unknown>).title as string).trim() : '';
      return title ? `Card: ${clip(title, 60)}` : 'Card';
    }
    case 'image': {
      const alt = typeof (el.data as Record<string, unknown> | undefined)?.alt === 'string' ? ((el.data as Record<string, unknown>).alt as string).trim() : '';
      return alt ? `Image: ${clip(alt, 60)}` : 'Image';
    }
    case 'connector': {
      const end = (b: { id: string } | null | undefined): string => {
        const target = b ? store.get(b.id) : undefined;
        return target ? elementLabel(store, target) : 'a free end';
      };
      return `Connector from ${end(el.bindA)} to ${end(el.bindB)}`;
    }
    default:
      return KIND_NAME[el.kind] ?? 'Element';
  }
}

/** What the live region announces when focus lands on an element: label, position in the stacking order, selection and (for a frame) its children. */
export function describeElement(store: Pick<CanvasStore, 'get' | 'text' | 'childrenOf'>, el: CanvasElement, position: number, total: number): string {
  const parts = [elementLabel(store, el), `${position} of ${total}`];
  if (el.kind === 'frame') {
    const n = store.childrenOf(el.id).length;
    parts.push(n === 1 ? '1 item inside' : `${n} items inside`);
  }
  return parts.join(', ');
}

export interface AccessibleItem {
  id: string;
  label: string;
  /** 1-based position among all elements (`aria-posinset`). */
  position: number;
}

/**
 * The window of the accessible list: at most `size` elements around the focused one (or the start), each with its label and its 1-based position, plus the total for `aria-setsize`. The list is a
 * `listbox` of `option`s moved with `aria-activedescendant`, so a window is a faithful and cheap rendering of 10,000 elements.
 */
export function accessibleWindow(
  store: Pick<CanvasStore, 'get' | 'text'>,
  order: readonly string[],
  focusId: string | undefined,
  size = 60,
): { items: AccessibleItem[]; total: number } {
  const total = order.length;
  const focusIndex = focusId === undefined ? 0 : Math.max(0, order.indexOf(focusId));
  const start = Math.max(0, Math.min(focusIndex - Math.floor(size / 2), total - size));
  const items: AccessibleItem[] = [];
  for (let i = start; i < Math.min(total, start + size); i++) {
    const el = store.get(order[i]!);
    if (el) items.push({ id: el.id, label: elementLabel(store, el), position: i + 1 });
  }
  return { items, total };
}

import type { BridgeCanvasCommand, BridgeCanvasTool } from '@dude-devtools/savesphere/bridge/index';
import type { CanvasToolbarState } from './controller';

/**
 * The native tool bar of the Android canvas (32-SS4, Milestone 994 part B), as data: the buttons, which one is selected, and which are enabled. The page draws no tool bar; each button sends a `canvas-command` and the
 * page's `canvas-state` report says what is selected. Pure, so a node spec pins it. A read-only canvas (trash, a refused change, a canvas not on the device yet) can still be panned, zoomed and selected, but
 * no button that would write is enabled.
 */
export interface CanvasToolButton {
  readonly tool: BridgeCanvasTool;
  readonly label: string;
  /** The tool changes the document (everything but select and hand). */
  readonly writes: boolean;
}

export const CANVAS_TOOL_BUTTONS: readonly CanvasToolButton[] = [
  { tool: 'select', label: 'Select', writes: false },
  { tool: 'hand', label: 'Hand', writes: false },
  { tool: 'rectangle', label: 'Rectangle', writes: true },
  { tool: 'ellipse', label: 'Ellipse', writes: true },
  { tool: 'diamond', label: 'Diamond', writes: true },
  { tool: 'triangle', label: 'Triangle', writes: true },
  { tool: 'line', label: 'Line', writes: true },
  { tool: 'connector', label: 'Connector', writes: true },
  { tool: 'frame', label: 'Frame', writes: true },
  { tool: 'text', label: 'Text', writes: true },
  { tool: 'ink', label: 'Ink', writes: true },
];

export interface CanvasActionButton {
  readonly command: BridgeCanvasCommand;
  readonly label: string;
}

export const CANVAS_ACTION_BUTTONS: readonly CanvasActionButton[] = [
  { command: 'undo', label: 'Undo' },
  { command: 'redo', label: 'Redo' },
  { command: 'delete', label: 'Delete' },
  { command: 'duplicate', label: 'Duplicate' },
  { command: 'zoom-out', label: 'Zoom out' },
  { command: 'zoom-in', label: 'Zoom in' },
  { command: 'fit', label: 'Fit' },
  { command: 'convert-to-text', label: 'Convert to text' },
];

export interface CanvasToolbarView {
  readonly tools: ReadonlyArray<CanvasToolButton & { readonly selected: boolean; readonly disabled: boolean }>;
  readonly actions: ReadonlyArray<CanvasActionButton & { readonly disabled: boolean }>;
  /** `150%`, for the zoom label and screen readers. */
  readonly zoomLabel: string;
  /** `Nothing selected`, `1 element selected`, `3 elements selected`. */
  readonly selectionLabel: string;
}

export function canvasToolbarView(state: CanvasToolbarState | null, editable: boolean): CanvasToolbarView {
  const open = state !== null;
  const tool = state?.tool ?? 'select';
  const selected = state?.selection ?? 0;
  const disabled = (command: BridgeCanvasCommand): boolean => {
    if (!open) return true;
    switch (command) {
      case 'undo': return !editable || !state.canUndo;
      case 'redo': return !editable || !state.canRedo;
      case 'delete':
      case 'duplicate':
      case 'convert-to-text': return !editable || selected === 0;
      default: return false;
    }
  };
  return {
    tools: CANVAS_TOOL_BUTTONS.map(button => ({ ...button, selected: open && tool === button.tool, disabled: !open || (button.writes && !editable) })),
    actions: CANVAS_ACTION_BUTTONS.map(button => ({ ...button, disabled: disabled(button.command) })),
    zoomLabel: `${Math.round((state?.zoom ?? 1) * 100)}%`,
    selectionLabel: selected === 0 ? 'Nothing selected' : selected === 1 ? '1 element selected' : `${selected} elements selected`,
  };
}

/** The ink palette follows the page's tool: it is on while the ink tool is, and any other tool (chosen here, or by the page after Escape or a finished gesture) turns it off. */
export const inkPaletteShouldStop = (paletteActive: boolean, pageTool: BridgeCanvasTool | null): boolean => paletteActive && pageTool !== null && pageTool !== 'ink';

/** The sentence above the canvas when it cannot be written (never a banner for the view-only tools). */
export function canvasReadOnlyNote(reason: string | null): string | null {
  switch (reason) {
    case null: return null;
    case 'trashed': return 'This canvas is in the trash. Restore it to edit.';
    case 'update-required': return 'Update DUDE to edit this canvas.';
    default: return 'This canvas is read-only.';
  }
}

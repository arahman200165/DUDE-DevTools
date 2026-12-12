import { CANVAS_SHORTCUTS, type ShortcutHelp, type CanvasAction, type DrawStyle, type SnapSettings, type ToolId } from '@dude-devtools/savesphere-canvas';

/**
 * The pure half of the canvas toolbar (32-SS4, Milestone 991 part B; PD-233, PD-221). No Angular and no DOM, so a spec pins it: which buttons exist for a state (a view-only canvas offers Select, Hand,
 * zoom and the shortcut list, never a control that would write), their labels, tooltips and pressed state, and what each button does. Colours are theme tokens only: a swatch carries the Tailwind
 * utility of its token (`bg-text`, `bg-accent`, ...) and the style value the controller stores is the token NAME, which the canvas resolves against the active theme, so every colour follows every
 * theme, contrast mode and palette set.
 */

export type ButtonAction =
  | { readonly kind: 'tool'; readonly tool: ToolId }
  | { readonly kind: 'stroke'; readonly value: string }
  | { readonly kind: 'fill'; readonly value: string | null }
  | { readonly kind: 'width'; readonly sw: number }
  | { readonly kind: 'action'; readonly action: CanvasAction }
  | { readonly kind: 'snap-elements' }
  | { readonly kind: 'snap-grid' }
  | { readonly kind: 'finger' };

export interface ToolbarButton {
  readonly id: string;
  readonly label: string;
  /** Visible text; a swatch has none. */
  readonly text?: string;
  /** The Tailwind background utility of a colour swatch (a token). */
  readonly swatch?: string;
  /** A hollow swatch (no fill). */
  readonly none?: boolean;
  readonly pressed?: boolean;
  readonly disabled?: boolean;
  readonly action: ButtonAction;
}

export interface ToolbarGroup {
  readonly id: string;
  readonly label: string;
  readonly buttons: readonly ToolbarButton[];
}

export interface ToolbarState {
  readonly writable: boolean;
  readonly started: boolean;
  readonly tool: ToolId;
  readonly style: DrawStyle;
  readonly snap: SnapSettings;
  readonly hasSelection: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** "Edit with a finger" (the device's Draw with finger or mouse choice, PD-221). */
  readonly finger: boolean;
  readonly zoomPercent: number;
}

/** The grid size the Grid toggle uses, in world units. */
export const GRID_SIZE = 20;

interface ToolDef {
  readonly tool: ToolId;
  readonly label: string;
  readonly text: string;
  readonly key: string;
  readonly writes: boolean;
}

export const TOOL_DEFS: readonly ToolDef[] = [
  { tool: 'select', label: 'Select', text: 'Select', key: 'V', writes: false },
  { tool: 'hand', label: 'Hand (pan)', text: 'Hand', key: 'H', writes: false },
  { tool: 'rectangle', label: 'Rectangle', text: 'Rect', key: 'R', writes: true },
  { tool: 'ellipse', label: 'Ellipse', text: 'Ellipse', key: 'O', writes: true },
  { tool: 'diamond', label: 'Diamond', text: 'Diamond', key: 'D', writes: true },
  { tool: 'triangle', label: 'Triangle', text: 'Triangle', key: 'G', writes: true },
  { tool: 'line', label: 'Line', text: 'Line', key: 'L', writes: true },
  { tool: 'connector', label: 'Connector (joins two elements)', text: 'Connect', key: 'C', writes: true },
  { tool: 'frame', label: 'Frame (groups what is inside it)', text: 'Frame', key: 'F', writes: true },
  { tool: 'text', label: 'Text', text: 'Text', key: 'T', writes: true },
];

/** Stroke colours: theme tokens, drawn by the swatch's own token class and stored by name. */
export const STROKE_SWATCHES: readonly { readonly value: string; readonly label: string; readonly swatch: string }[] = [
  { value: 'fg', label: 'Text colour', swatch: 'bg-text' },
  { value: 'muted', label: 'Muted', swatch: 'bg-text-muted' },
  { value: 'accent', label: 'Accent', swatch: 'bg-accent' },
  { value: 'border', label: 'Border colour', swatch: 'bg-border' },
];

/** Fill colours: none, or a theme token. */
export const FILL_SWATCHES: readonly { readonly value: string | null; readonly label: string; readonly swatch?: string }[] = [
  { value: null, label: 'No fill' },
  { value: 'surface', label: 'Surface', swatch: 'bg-panel-elevated' },
  { value: 'muted', label: 'Muted', swatch: 'bg-text-muted' },
  { value: 'accent', label: 'Accent', swatch: 'bg-accent' },
  { value: 'bg', label: 'Background', swatch: 'bg-bg' },
];

export const WIDTH_OPTIONS: readonly { readonly sw: number; readonly label: string; readonly dot: number }[] = [
  { sw: 1, label: 'Thin', dot: 2 },
  { sw: 2, label: 'Medium', dot: 4 },
  { sw: 4, label: 'Thick', dot: 6 },
  { sw: 8, label: 'Heavy', dot: 9 },
];

const shortcutOf = (action: CanvasAction): string | undefined => {
  switch (action.type) {
    case 'undo':
      return 'Ctrl+Z';
    case 'redo':
      return 'Ctrl+Shift+Z';
    case 'delete':
      return 'Delete';
    case 'duplicate':
      return 'Ctrl+D';
    case 'zoom-in':
      return '+';
    case 'zoom-out':
      return '-';
    case 'zoom-fit':
      return '0';
    case 'zoom-actual':
      return '1';
    case 'help':
      return '?';
    default:
      return undefined;
  }
};

const withKey = (label: string, key: string | undefined): string => (key ? `${label} (${key})` : label);

const act = (id: string, label: string, action: CanvasAction, extra: Partial<ToolbarButton> = {}): ToolbarButton => ({ id, label: withKey(label, shortcutOf(action)), action: { kind: 'action', action }, ...extra });

/**
 * The toolbar for a state, in groups. A view-only canvas (no write access, or the Hub link is down) has the Select and Hand tools, the zoom group and Help, so nothing offered is a dead control and
 * nothing in it can write.
 */
export function buildToolbar(state: ToolbarState): ToolbarGroup[] {
  const groups: ToolbarGroup[] = [];
  const tools = TOOL_DEFS.filter((t) => state.writable || !t.writes).map<ToolbarButton>((t) => ({
    id: `tool:${t.tool}`,
    label: withKey(t.label, t.key),
    text: t.text,
    pressed: state.tool === t.tool,
    disabled: !state.started,
    action: { kind: 'tool', tool: t.tool },
  }));
  groups.push({ id: 'tools', label: 'Tools', buttons: tools });

  if (state.writable) {
    groups.push({
      id: 'stroke',
      label: 'Stroke colour',
      buttons: STROKE_SWATCHES.map((s) => ({ id: `stroke:${s.value}`, label: `${s.label} (stroke)`, swatch: s.swatch, pressed: state.style.stroke === s.value, action: { kind: 'stroke', value: s.value } })),
    });
    groups.push({
      id: 'fill',
      label: 'Fill colour',
      buttons: FILL_SWATCHES.map((s) => ({
        id: `fill:${s.value ?? 'none'}`,
        label: `${s.label} (fill)`,
        ...(s.swatch ? { swatch: s.swatch } : { none: true }),
        pressed: state.style.fill === s.value,
        action: { kind: 'fill', value: s.value },
      })),
    });
    groups.push({
      id: 'width',
      label: 'Line width',
      buttons: WIDTH_OPTIONS.map((w) => ({ id: `width:${w.sw}`, label: `${w.label} line`, text: String(w.sw), pressed: state.style.sw === w.sw, action: { kind: 'width', sw: w.sw } })),
    });
    groups.push({
      id: 'edit',
      label: 'Edit',
      buttons: [
        act('undo', 'Undo', { type: 'undo' }, { text: 'Undo', disabled: !state.canUndo }),
        act('redo', 'Redo', { type: 'redo' }, { text: 'Redo', disabled: !state.canRedo }),
        act('duplicate', 'Duplicate', { type: 'duplicate' }, { text: 'Duplicate', disabled: !state.hasSelection }),
        act('delete', 'Delete', { type: 'delete' }, { text: 'Delete', disabled: !state.hasSelection }),
      ],
    });
    groups.push({
      id: 'order',
      label: 'Stacking order',
      buttons: [
        act('z:front', 'Bring to front (Ctrl+])', { type: 'reorder', move: 'front' }, { text: 'Front', disabled: !state.hasSelection }),
        act('z:forward', 'Bring forward (])', { type: 'reorder', move: 'forward' }, { text: 'Forward', disabled: !state.hasSelection }),
        act('z:backward', 'Send backward ([)', { type: 'reorder', move: 'backward' }, { text: 'Backward', disabled: !state.hasSelection }),
        act('z:back', 'Send to back (Ctrl+[)', { type: 'reorder', move: 'back' }, { text: 'Back', disabled: !state.hasSelection }),
      ],
    });
    groups.push({
      id: 'snap',
      label: 'Snapping and input',
      buttons: [
        { id: 'snap:elements', label: 'Snap to other elements (hold Alt to skip)', text: 'Snap', pressed: state.snap.elements, action: { kind: 'snap-elements' } },
        { id: 'snap:grid', label: `Snap to a ${GRID_SIZE} unit grid`, text: 'Grid', pressed: state.snap.grid > 0, action: { kind: 'snap-grid' } },
        { id: 'finger', label: 'Edit with a finger (this device). Off, one finger pans and the pen edits', text: 'Finger edits', pressed: state.finger, action: { kind: 'finger' } },
      ],
    });
  }
  groups.push({
    id: 'zoom',
    label: 'Zoom',
    buttons: [
      act('zoom:out', 'Zoom out', { type: 'zoom-out' }, { text: '−', disabled: !state.started }),
      { id: 'zoom:actual', label: 'Actual size (1)', text: `${state.zoomPercent}%`, disabled: !state.started, action: { kind: 'action', action: { type: 'zoom-actual' } } },
      act('zoom:in', 'Zoom in', { type: 'zoom-in' }, { text: '+', disabled: !state.started }),
      act('zoom:fit', 'Show everything', { type: 'zoom-fit' }, { text: 'Fit', disabled: !state.started }),
      act('help', 'Keyboard shortcuts', { type: 'help' }, { text: '?' }),
    ],
  });
  return groups;
}

/** Every button of every group in order (the roving focus order). */
export const flatButtons = (groups: readonly ToolbarGroup[]): ToolbarButton[] => groups.flatMap((g) => g.buttons);

/** The state a button click produces the next step for: the roving stop after a state change must still exist. */
export function resolveStop(groups: readonly ToolbarGroup[], stop: string | null): string {
  const all = flatButtons(groups);
  if (stop !== null && all.some((b) => b.id === stop)) return stop;
  return all[0]?.id ?? '';
}

/** The next button id for an arrow key, Home or End in the roving toolbar; undefined for any other key. Disabled buttons are skipped. */
export function nextStop(groups: readonly ToolbarGroup[], current: string, key: string): string | undefined {
  const all = flatButtons(groups).filter((b) => !b.disabled || b.id === current);
  if (all.length === 0) return undefined;
  const i = Math.max(0, all.findIndex((b) => b.id === current));
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return all[(i + 1) % all.length]!.id;
    case 'ArrowLeft':
    case 'ArrowUp':
      return all[(i - 1 + all.length) % all.length]!.id;
    case 'Home':
      return all[0]!.id;
    case 'End':
      return all[all.length - 1]!.id;
    default:
      return undefined;
  }
}

export interface ModeView {
  readonly writable: boolean;
  /** The sentence beside the toolbar. */
  readonly hint: string;
  /** The accessible name of the canvas region. */
  readonly label: string;
}

const READ_ONLY_REASON: Record<string, string> = {
  trashed: 'This canvas is in the trash.',
  offline: 'The Hub link is down.',
  blocked: 'A change the Hub refused is waiting.',
  access: 'You can view this canvas but not change it.',
};

/** The view-only or editable mode and what to say about it. `reason` is why it is view-only; absent while editable. */
export function modeView(writable: boolean, reason: keyof typeof READ_ONLY_REASON | null = null): ModeView {
  if (writable) {
    return {
      writable: true,
      hint: 'Click to select, drag to move, double-click text to edit. Scroll to pan, Ctrl and scroll to zoom. Tab walks the elements. Press ? for every shortcut.',
      label: 'Canvas, editable',
    };
  }
  const why = reason === null ? '' : `${READ_ONLY_REASON[reason] ?? ''} `;
  return { writable: false, hint: `View only. ${why}Scroll to pan, Ctrl and scroll to zoom, two fingers to pan and pinch.`.replace('  ', ' '), label: 'Canvas, view only' };
}

/** The shortcut list grouped for the help panel (order of first appearance). */
export function shortcutGroups(list: readonly ShortcutHelp[] = CANVAS_SHORTCUTS): { readonly group: string; readonly items: readonly ShortcutHelp[] }[] {
  const out: { group: string; items: ShortcutHelp[] }[] = [];
  for (const s of list) {
    let g = out.find((x) => x.group === s.group);
    if (!g) out.push((g = { group: s.group, items: [] }));
    g.items.push(s);
  }
  return out;
}

/** How long a notice stays before it is cleared (a full canvas is shown until the next action instead). */
export const NOTICE_MS = 8000;

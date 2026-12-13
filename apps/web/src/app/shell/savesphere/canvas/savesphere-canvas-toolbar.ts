import { CANVAS_CONVERT_MESSAGES, CANVAS_SHORTCUTS, type ShortcutHelp, type CanvasAction, type DrawStyle, type SnapSettings, type ToolId } from '@dude-devtools/savesphere-canvas';
import { AUTO_SWATCH, HIGHLIGHTER_SWATCHES, PEN_SWATCHES, WIDTH_LABELS, type InkSwatch } from '../../../core/savesphere/savesphere-ink-palette';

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
  | { readonly kind: 'finger' }
  /** The ink tool's sub-tools, widths and colours (Milestone 992); the state is the shared `InkToolState`. */
  | { readonly kind: 'ink-tool'; readonly tool: InkSubTool }
  | { readonly kind: 'ink-width'; readonly index: 0 | 1 | 2 }
  | { readonly kind: 'ink-color'; readonly color: string }
  | { readonly kind: 'ink-snap' }
  | { readonly kind: 'ink-convert' }
  | { readonly kind: 'ink-replace' }
  | { readonly kind: 'add-image' }
  | { readonly kind: 'add-card' };

/** The ink tool's sub-tools, the same names the note editor's ink toolbar uses. */
export type InkSubTool = 'pen' | 'highlighter' | 'eraser' | 'partial-eraser' | 'lasso';

export const INK_SUB_TOOLS: readonly { readonly tool: InkSubTool; readonly label: string; readonly text: string }[] = [
  { tool: 'pen', label: 'Pen', text: 'Pen' },
  { tool: 'highlighter', label: 'Highlighter', text: 'Highlight' },
  { tool: 'eraser', label: 'Stroke eraser (removes whole strokes)', text: 'Erase' },
  { tool: 'partial-eraser', label: 'Partial eraser (cuts strokes where it passes)', text: 'Cut' },
  { tool: 'lasso', label: 'Lasso (selects ink; then move, resize, recolour or delete it)', text: 'Lasso' },
];

export interface ToolbarButton {
  readonly id: string;
  readonly label: string;
  /** Visible text; a swatch has none. */
  readonly text?: string;
  /** The Tailwind background utility of a colour swatch (a token). */
  readonly swatch?: string;
  /** An ink colour (`#rrggbb[aa]`): ink content data drawn as the swatch's own background, not a theme colour. `auto` has no colour: it is drawn with the surface token. */
  readonly inkColor?: string;
  /** The ink colour is `auto` (the theme foreground): drawn as a hollow swatch with a mark. */
  readonly inkAuto?: boolean;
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

/** What the ink part of the toolbar shows (present always; it is only built while the Ink tool is current). */
export interface InkToolbarState {
  readonly tool: InkSubTool;
  /** The width of the current brush: 0 thin, 1 medium, 2 thick, -1 a free size. */
  readonly widthIndex: number;
  readonly color: string;
  readonly shapeSnapping: boolean;
  /** The selection holds ink the user could convert. */
  readonly hasInkSelection: boolean;
  /** "Convert to text" can act now, and why not when it cannot. */
  readonly convert: { readonly enabled: boolean; readonly hint: string };
  /** "Replace the ink with the text" is chosen (the ink is kept otherwise). */
  readonly replace: boolean;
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
  readonly ink?: InkToolbarState;
  /** An image can be added: a Hub canvas that can upload (Milestone 992). Undefined hides the button. */
  readonly canAddImage?: boolean;
  /** An item card can be added (Milestone 993): any writable canvas. Undefined hides the button. */
  readonly canAddCard?: boolean;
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
  { tool: 'ink', label: 'Ink (pen, highlighter, erasers, lasso)', text: 'Ink', key: 'P', writes: true },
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

/** The stroke colour, fill colour and line width groups of the shape tools (hidden while the Ink tool is current: ink has its own colours and widths). */
function buildShapeStyleGroups(state: ToolbarState): ToolbarGroup[] {
  return [
    {
      id: 'stroke',
      label: 'Stroke colour',
      buttons: STROKE_SWATCHES.map((s) => ({ id: `stroke:${s.value}`, label: `${s.label} (stroke)`, swatch: s.swatch, pressed: state.style.stroke === s.value, action: { kind: 'stroke', value: s.value } })),
    },
    {
      id: 'fill',
      label: 'Fill colour',
      buttons: FILL_SWATCHES.map((s) => ({
        id: `fill:${s.value ?? 'none'}`,
        label: `${s.label} (fill)`,
        ...(s.swatch ? { swatch: s.swatch } : { none: true }),
        pressed: state.style.fill === s.value,
        action: { kind: 'fill', value: s.value },
      })),
    },
    {
      id: 'width',
      label: 'Line width',
      buttons: WIDTH_OPTIONS.map((w) => ({ id: `width:${w.sw}`, label: `${w.label} line`, text: String(w.sw), pressed: state.style.sw === w.sw, action: { kind: 'width', sw: w.sw } })),
    },
  ];
}

export interface ConvertHintInput {
  readonly writable: boolean;
  /** How many ink elements the selection holds. */
  readonly inkSelected: number;
  readonly converting: boolean;
  /** This device's handwriting engine: none (Hub web and PWA), still being checked, ready, or not ready. */
  readonly engine: 'none' | 'checking' | 'ready' | 'not-ready';
}

export const CONVERT_NO_ENGINE_HINT = 'This device has no handwriting recognizer, so ink on a canvas cannot be converted here yet (the Hub will read it in a later update).';

/** The "Convert to text" button: enabled only when there is ink selected and a ready engine, otherwise disabled with the sentence that says why (never a dead button). Pressing it is the only thing that starts recognition. */
export function convertHintFor(i: ConvertHintInput): { readonly enabled: boolean; readonly hint: string } {
  if (!i.writable) return { enabled: false, hint: 'The canvas cannot be edited right now.' };
  if (i.converting) return { enabled: false, hint: 'Reading the handwriting. The text element appears when it is ready.' };
  if (i.inkSelected === 0) return { enabled: false, hint: CANVAS_CONVERT_MESSAGES['no-selection'] };
  if (i.engine === 'none') return { enabled: false, hint: CONVERT_NO_ENGINE_HINT };
  if (i.engine === 'not-ready') return { enabled: false, hint: 'The handwriting recognizer is not ready on this device.' };
  if (i.engine === 'checking') return { enabled: false, hint: 'Checking the handwriting recognizer.' };
  return { enabled: true, hint: CANVAS_CONVERT_MESSAGES.available };
}

const isBrushed = (tool: InkSubTool): tool is 'pen' | 'highlighter' => tool === 'pen' || tool === 'highlighter';

/** The swatches of the current brush (ink colours: content data, PD-219). */
export const inkSwatchesFor = (tool: InkSubTool): readonly InkSwatch[] => (tool === 'highlighter' ? HIGHLIGHTER_SWATCHES : PEN_SWATCHES);

/**
 * The ink groups, built only while the Ink tool is current: the sub-tools, then (for a brush) its three widths and colours, then shape snapping and Convert to text. The lasso and the erasers have no width or
 * colour here: the lasso hands the selection to the Select tool, whose controls move, resize, recolour and delete it.
 */
export function buildInkGroups(ink: InkToolbarState): ToolbarGroup[] {
  const groups: ToolbarGroup[] = [
    {
      id: 'ink',
      label: 'Ink tools',
      buttons: INK_SUB_TOOLS.map((t) => ({ id: `ink:${t.tool}`, label: t.label, text: t.text, pressed: ink.tool === t.tool, action: { kind: 'ink-tool', tool: t.tool } })),
    },
  ];
  if (isBrushed(ink.tool)) {
    groups.push({
      id: 'ink-width',
      label: 'Ink width',
      buttons: WIDTH_LABELS.map((label, i) => ({ id: `ink-width:${i}`, label: `${label} stroke`, text: label, pressed: ink.widthIndex === i, action: { kind: 'ink-width', index: i as 0 | 1 | 2 } })),
    });
    groups.push({
      id: 'ink-colour',
      label: 'Ink colour',
      buttons: inkSwatchesFor(ink.tool).map<ToolbarButton>((sw) => ({
        id: `ink-color:${sw.color}`,
        label: `${sw.label} (ink)`,
        ...(sw.color === AUTO_SWATCH.color ? { inkAuto: true } : { inkColor: sw.color }),
        pressed: ink.color === sw.color,
        action: { kind: 'ink-color', color: sw.color },
      })),
    });
  }
  groups.push({
    id: 'ink-actions',
    label: 'Ink actions',
    buttons: [
      { id: 'ink:snap', label: 'Snap a stroke to a shape when you hold the pen still', text: 'Shapes', pressed: ink.shapeSnapping, action: { kind: 'ink-snap' } },
      { id: 'ink:convert', label: ink.convert.hint, text: 'Convert to text', disabled: !ink.convert.enabled, action: { kind: 'ink-convert' } },
      { id: 'ink:replace', label: 'Replace the ink with the text when converting (off: the ink stays)', text: 'Replace ink', pressed: ink.replace, action: { kind: 'ink-replace' } },
    ],
  });
  return groups;
}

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

  const inking = state.writable && state.tool === 'ink' && state.ink !== undefined;
  if (inking) groups.push(...buildInkGroups(state.ink!));
  if (state.writable) {
    if (!inking) groups.push(...buildShapeStyleGroups(state));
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
        { id: 'finger', label: 'Edit with a finger or mouse (this device). Off, one finger pans and the pen edits; the Ink tool then needs a pen', text: 'Finger edits', pressed: state.finger, action: { kind: 'finger' } },
        ...(state.canAddImage === undefined ? [] : [{ id: 'image:add', label: 'Add an image (or paste or drop one onto the canvas)', text: 'Add image', disabled: !state.canAddImage, action: { kind: 'add-image' } } satisfies ToolbarButton]),
        ...(state.canAddCard === undefined ? [] : [{ id: 'card:add', label: 'Add an item card: a live card for a note or file (or drag an item from the list onto the canvas)', text: 'Add item card', disabled: !state.canAddCard, action: { kind: 'add-card' } } satisfies ToolbarButton]),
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

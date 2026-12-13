import type { BridgeInkBrush, BridgeInkPaper, BridgeInkTool } from '@dude-devtools/savesphere/bridge/index';

/**
 * The state and rules of the Android ink tool palette (32-SS4, Milestone 971, PD-221, PD-222). Pure: no React Native import, so a node spec pins it. The palette owns the CHOICES (tool,
 * width, colour, paper, ink mode); the editor WebView owns everything that acts on the document. `paletteToolMessage` is what goes to the WebView as `ink-tool`, `wetStyle` is what the native
 * wet layer draws with while the stroke is still wet. A swatch colour is ink content data (an explicit colour renders as stored), not a theme colour; `auto` follows the theme and is the default.
 */
export type PaletteTool = BridgeInkTool;
export type WidthIndex = 0 | 1 | 2;

export interface PaletteState {
  /** Ink mode: off, the pen is plain input, the note scrolls and edits as text and native gets no rect. */
  readonly active: boolean;
  readonly tool: PaletteTool;
  readonly widthIndex: WidthIndex;
  /** `auto` or `#rrggbb`. */
  readonly penColour: string;
  /** `#rrggbbaa` (translucent). */
  readonly highlighterColour: string;
  readonly paper: BridgeInkPaper;
}

/** The three stock widths per brush (container CSS px, `BRUSH_DEFINITIONS` of the ink package: the portable brushes use the same numbers everywhere). */
export const PEN_WIDTHS = [1.6, 2.4, 4] as const;
export const HIGHLIGHTER_WIDTHS = [10, 16, 24] as const;
export const WIDTH_LABELS = ['Thin', 'Medium', 'Thick'] as const;

export interface Swatch {
  readonly colour: string;
  readonly label: string;
}
export const AUTO_COLOUR = 'auto';
/** `auto` first, then fixed colours (the same swatches as the web toolbar: Settings and the toolbar agree on what a colour is). */
export const PEN_SWATCHES: readonly Swatch[] = [
  { colour: AUTO_COLOUR, label: 'Auto (follows the theme)' },
  { colour: '#d32f2f', label: 'Red' },
  { colour: '#388e3c', label: 'Green' },
  { colour: '#1976d2', label: 'Blue' },
  { colour: '#7b1fa2', label: 'Purple' },
];
export const HIGHLIGHTER_SWATCHES: readonly Swatch[] = [
  { colour: '#ffe60066', label: 'Yellow' },
  { colour: '#76ff0366', label: 'Green' },
  { colour: '#ff408166', label: 'Pink' },
];
export const PAPERS: ReadonlyArray<{ readonly paper: BridgeInkPaper; readonly label: string }> = [
  { paper: 'none', label: 'Plain' },
  { paper: 'ruled', label: 'Ruled' },
  { paper: 'grid', label: 'Grid' },
  { paper: 'dotted', label: 'Dotted' },
];
export const PALETTE_TOOLS: ReadonlyArray<{ readonly tool: PaletteTool; readonly label: string }> = [
  { tool: 'pen', label: 'Pen' },
  { tool: 'highlighter', label: 'Highlighter' },
  { tool: 'eraser', label: 'Eraser' },
  { tool: 'lasso', label: 'Lasso' },
];

export const INITIAL_PALETTE: PaletteState = Object.freeze({ active: false, tool: 'pen', widthIndex: 1, penColour: AUTO_COLOUR, highlighterColour: HIGHLIGHTER_SWATCHES[0]!.colour, paper: 'none' });

/** Choosing a tool switches ink mode on. */
export const selectTool = (state: PaletteState, tool: PaletteTool): PaletteState => (state.active && state.tool === tool ? state : { ...state, tool, active: true });
/** Back to typing: the pen is plain input again. */
export const stopInking = (state: PaletteState): PaletteState => (state.active ? { ...state, active: false } : state);
export const selectWidth = (state: PaletteState, widthIndex: WidthIndex): PaletteState => (state.widthIndex === widthIndex ? state : { ...state, widthIndex });
/** Sets the colour of the tool in use (the eraser and the lasso have none: the swatches are hidden for them). Unknown colours are ignored. */
export function selectColour(state: PaletteState, colour: string): PaletteState {
  if (state.tool === 'pen' && PEN_SWATCHES.some(s => s.colour === colour) && state.penColour !== colour) return { ...state, penColour: colour };
  if (state.tool === 'highlighter' && HIGHLIGHTER_SWATCHES.some(s => s.colour === colour) && state.highlighterColour !== colour) return { ...state, highlighterColour: colour };
  return state;
}
export const selectPaper = (state: PaletteState, paper: BridgeInkPaper): PaletteState => (state.paper === paper ? state : { ...state, paper });

export const drawsInk = (tool: PaletteTool): boolean => tool === 'pen' || tool === 'highlighter';
export const swatchesFor = (tool: PaletteTool): readonly Swatch[] => (tool === 'highlighter' ? HIGHLIGHTER_SWATCHES : tool === 'pen' ? PEN_SWATCHES : []);

export interface InkToolSettings {
  readonly active: boolean;
  readonly tool: PaletteTool;
  readonly brush: BridgeInkBrush;
  readonly size: number;
  readonly color: string;
}

/** The `ink-tool` message body: the width and colour of the tool in use (the eraser and lasso carry the pen's, which the editor ignores for them). */
export function paletteToolSettings(state: PaletteState): InkToolSettings {
  const highlighter = state.tool === 'highlighter';
  return {
    active: state.active,
    tool: state.tool,
    brush: highlighter ? 'highlighter' : 'pressure-pen',
    size: (highlighter ? HIGHLIGHTER_WIDTHS : PEN_WIDTHS)[state.widthIndex],
    color: highlighter ? state.highlighterColour : state.penColour,
  };
}

// ---- the wet layer's colour ----------------------------------------------------------------------------------------------------------------------------------------------------------

const HEX6 = /^#[0-9a-fA-F]{6}$/;
const HEX8 = /^#[0-9a-fA-F]{8}$/;

/** `#rrggbb` or `#rrggbbaa` as the unsigned ARGB number the native module takes (it reads a JavaScript number, so no sign bit). Null when it is neither. */
export function argbOfHex(hex: string): number | null {
  if (HEX6.test(hex)) return (0xff * 2 ** 24) + Number.parseInt(hex.slice(1), 16);
  if (HEX8.test(hex)) return Number.parseInt(hex.slice(7, 9), 16) * 2 ** 24 + Number.parseInt(hex.slice(1, 7), 16);
  return null;
}

/** The inverse, for the colour a finished stroke reports: opaque colours come back as `#rrggbb`, translucent ones as `#rrggbbaa`. */
export function hexOfArgb(argb: number): string | null {
  if (!Number.isInteger(argb) || argb < 0 || argb > 0xffffffff) return null;
  const alpha = Math.floor(argb / 2 ** 24);
  const rgb = (argb % 2 ** 24).toString(16).padStart(6, '0');
  return alpha === 0xff ? `#${rgb}` : `#${rgb}${alpha.toString(16).padStart(2, '0')}`;
}

export interface WetStyle {
  /** The native `tool` prop. */
  readonly tool: 'pen' | 'marker' | 'highlighter';
  readonly size: number;
  /** ARGB for the native `colour` prop. */
  readonly argb: number;
}

/**
 * What the wet layer draws with for the current tool settings. `auto` becomes the theme foreground as an opaque colour (`foregroundHex`): the wet layer is the only place `auto` is resolved, the
 * stored stroke stays `auto` and follows the theme afterwards. A foreground that is not a colour falls back to opaque black.
 */
export function wetStyle(settings: Pick<InkToolSettings, 'brush' | 'size' | 'color'>, foregroundHex: string): WetStyle {
  const tool = settings.brush === 'highlighter' ? 'highlighter' : settings.brush === 'marker' ? 'marker' : 'pen';
  const argb = settings.color === AUTO_COLOUR ? argbOfHex(foregroundHex.length === 9 ? foregroundHex.slice(0, 7) : foregroundHex) : argbOfHex(settings.color);
  return { tool, size: settings.size, argb: argb ?? 0xff000000 };
}

// ---- the native container's props ----------------------------------------------------------------------------------------------------------------------------------------------------

/** The props of the native container that come from the controller's ink state (events and children are the component's). */
export interface NativeInkProps {
  readonly enabled: boolean;
  readonly tool: 'pen' | 'marker' | 'highlighter';
  readonly brushSize: number;
  readonly colour: number;
  readonly pixelRatio: number;
  readonly inkRect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null;
  /** Canvas mode (Milestone 992 part B): the infinite canvas's camera. `brushSize` is then in canvas units and native draws the wet brush `brushSize * zoom`. Absent for a note or a PDF container. */
  readonly canvasView?: { readonly tx: number; readonly ty: number; readonly zoom: number };
}

/**
 * `pixelRatio` is the scale the WebView reported (device pixel ratio times the page zoom: view pixels per CSS pixel); before the first report it is the device's own ratio
 * (`PixelRatio.get()`, passed by the component). Without a wet style (no tool chosen yet) the container is disabled and draws the pen defaults.
 */
export function nativeInkProps(ink: { enabled: boolean; rect: NativeInkProps['inkRect']; scale: number | null; wet: WetStyle | null; canvas?: NativeInkProps['canvasView'] | null }, devicePixelRatio: number): NativeInkProps {
  return {
    enabled: ink.enabled && ink.wet !== null && ink.rect !== null,
    tool: ink.wet?.tool ?? 'pen',
    brushSize: ink.wet?.size ?? PEN_WIDTHS[1],
    colour: ink.wet?.argb ?? 0xff000000,
    pixelRatio: ink.scale !== null && ink.scale > 0 ? ink.scale : devicePixelRatio,
    inkRect: ink.rect,
    ...(ink.canvas ? { canvasView: ink.canvas } : {}),
  };
}

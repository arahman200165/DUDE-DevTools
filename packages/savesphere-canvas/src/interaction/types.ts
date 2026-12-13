/** Shared types of the interaction layer (PD-233, Milestone 991 part B): pointer samples with modifiers, the host a controller drives, the tool extension point and the events it raises. */
import type { CanvasIndex } from '../spatial-index.js';
import type { CanvasStore } from '../store.js';
import type { Bounds, CanvasShape, Matrix, Vec } from '../types.js';
import type { OrientedBox, HandleSpot, PointerKind } from './box.js';
import type { SnapGuide } from './snap.js';
import type { SelectionModel } from './selection.js';
import type { ToolId } from './keyboard.js';

export type { PointerKind };

/** One pointer event for the controller: screen pixels inside the view, the modifier keys and the pointer kind. */
export interface InteractionPointer {
  type: 'down' | 'move' | 'up' | 'cancel';
  id: number;
  kind: PointerKind;
  x: number;
  y: number;
  /** `PointerEvent.button`: 0 primary, 2 secondary. */
  button: number;
  /** `PointerEvent.buttons`: 0 while hovering. */
  buttons: number;
  time: number;
  shift: boolean;
  /** Control, or Command on a Mac. */
  mod: boolean;
  alt: boolean;
  /** What a pen tool needs beyond the position: pressure, tilt and the events the browser folded into this one. Absent for samples that did not come from a DOM pointer event. */
  detail?: PointerDetail;
}

/** One pointer sample in screen pixels of the view, as the ink tool reads it. */
export interface PointerFrame {
  x: number;
  y: number;
  pressure: number;
  tiltX: number;
  tiltY: number;
  twist: number;
  time: number;
}

/**
 * The raw pointer data of one event (PD-221): `coalesced()` is every event Chromium folded into this move (read on every move, always: it coalesces only when the main thread is behind the input) or
 * the event itself, `predicted()` the browser's predicted tail (for the wet stroke only, never stored). Lazy, so a tool that needs neither pays nothing.
 */
export interface PointerDetail {
  readonly isPrimary: boolean;
  readonly pressure: number;
  readonly tiltX: number;
  readonly tiltY: number;
  readonly twist: number;
  coalesced(): readonly PointerFrame[];
  predicted(): readonly PointerFrame[];
}

/** What the controller needs from the renderer. `CanvasView` provides all of it (through `createInteractionHost` in the engine). */
export interface InteractionHost {
  readonly store: CanvasStore;
  readonly index: CanvasIndex;
  zoom(): number;
  screenToWorld(x: number, y: number): Vec;
  visibleBounds(): Bounds;
  /** Pan by screen pixels. */
  panBy(dx: number, dy: number): void;
  /** Scroll the camera just enough to show these bounds (keyboard focus moved to an element out of view). */
  reveal(bounds: Bounds): void;
  zoomStep(factor: number): void;
  zoomActual(): void;
  fit(): void;
  beginTransient(ids: Iterable<string>): void;
  setTransientTransform(matrix: Readonly<Matrix>): void;
  endTransient(): void;
  invalidateOverlay(): void;
  setCursor(cursor: string): void;
}

/** The style new shapes get, and what the toolbar's style controls edit. `stroke` and `fill` are token names or `#rrggbb[aa]`. */
export interface DrawStyle {
  stroke: string;
  fill: string | null;
  sw: number;
}

export const DEFAULT_DRAW_STYLE: Readonly<DrawStyle> = { stroke: 'fg', fill: null, sw: 2 };

export interface SnapSettings {
  /** Snap to the edges and centres of other elements. */
  elements: boolean;
  /** A grid in world units, or 0 for none. */
  grid: number;
}

/** What a tool in progress shows on the overlay (the rubber band of a shape, a connector being drawn, its target). */
export interface Draft {
  kind: 'box' | 'line' | 'connector';
  shape?: CanvasShape | 'frame';
  from: Vec;
  to: Vec;
  /** Connector only: the element the start and the end would bind to. */
  fromTarget?: Bounds;
  toTarget?: Bounds;
}

/** Everything the overlay painter needs, computed from the live state (call `overlayModel` each paint; it is cheap). */
export interface OverlayModel {
  /** An outline for each selected element (capped). */
  outlines: ({ box: OrientedBox } | { bounds: Bounds } | { line: [Vec, Vec] })[];
  /** The selection's handle box, with its handles, when handles apply. */
  frame?: { box: OrientedBox; handles: HandleSpot[]; resizable: boolean; rotatable: boolean; kind: PointerKind };
  guides: SnapGuide[];
  marquee?: Bounds;
  draft?: Draft;
  /** The element the keyboard focus is on (drawn with a stronger ring). */
  focusId?: string;
}

export type ControllerEvent =
  | { type: 'selection'; ids: readonly string[] }
  | { type: 'tool'; tool: ToolId }
  | { type: 'style'; style: DrawStyle }
  | { type: 'edit'; id: string; created: boolean }
  /** The owner opened a card's item (a double click or tap, or Enter on a selected card): the host navigates to the item (Milestone 993). Never a write, so a read-only canvas emits it too. */
  | { type: 'open-card'; id: string }
  | { type: 'announce'; text: string }
  | { type: 'notice'; text: string; limit: boolean }
  | { type: 'help' }
  | { type: 'gesture'; active: boolean };

/** The part of the controller a tool may use. */
export interface ToolHost {
  readonly host: InteractionHost;
  readonly style: Readonly<DrawStyle>;
  readonly snap: Readonly<SnapSettings>;
  /** The selection (a tool that annotates the selected image, or selects what it draws around, reads and sets it). */
  readonly selection: SelectionModel;
  /** The screen to world conversion, and the tolerance in world units for a pointer kind. */
  world(p: { x: number; y: number }): Vec;
  tolerance(kind: PointerKind): number;
  /** The frame (innermost, topmost) whose box holds the world point, never one of `exclude`. */
  frameAt(point: Vec, exclude?: ReadonlySet<string>): string | undefined;
  /** The element a connector end would attach to at a world point. */
  connectorTargetAt(point: Vec, exclude?: string): string | undefined;
  /** Snap a world point to other elements' edges and the grid (alt disables). Returns the point and the guides. */
  snapPoint(point: Vec, disabled: boolean): { point: Vec; guides: SnapGuide[] };
  setDraft(draft: Draft | null): void;
  setGuides(guides: SnapGuide[]): void;
  /** Run `fn` as one undo step and report a store refusal (a full canvas) as a notice. Returns undefined when it was refused. */
  commit<T>(fn: () => T): T | undefined;
  newId(): string;
  select(ids: readonly string[]): void;
  setTool(tool: ToolId): void;
  requestEdit(id: string, created: boolean): void;
  canWrite(): boolean;
}

/** A tool: the extension point for the ink tool of Milestone 992. A tool owns one gesture from `pointerDown` (return true to take it) to `pointerUp` or `cancel`. */
export interface CanvasTool {
  readonly id: ToolId;
  readonly cursor: string;
  /** A tool that needs write access (all but hand) is not offered on a read-only canvas. */
  readonly writes: boolean;
  /** The tool takes a press of the secondary button (a pen's barrel button is the ink tool's temporary eraser). Default false: the controller leaves it to the browser. */
  readonly acceptsSecondary?: boolean;
  pointerDown(host: ToolHost, p: InteractionPointer): boolean;
  pointerMove(host: ToolHost, p: InteractionPointer): void;
  pointerUp(host: ToolHost, p: InteractionPointer): void;
  cancel(host: ToolHost): void;
  /** A pointer moved over the canvas with no button down while this tool is current (a pen hovering: the ink tool keeps its frame loop warm). */
  hover?(host: ToolHost, p: InteractionPointer): void;
}

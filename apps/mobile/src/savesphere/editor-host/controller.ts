import {
  BRIDGE_INK_MAX_POINTER_SAMPLES, BRIDGE_INK_MAX_POINTS, BRIDGE_LINK_TITLE_MAX_CHARS, BRIDGE_MAX_BATCH_UPDATES, BRIDGE_PROTOCOL_VERSION, BRIDGE_STATE_CEILING_BYTES, BRIDGE_UPDATE_CEILING_BYTES, base64ToBytes, bytesToBase64, encodeToEditor, parseToNative,
  type BridgeCanvasCommand, type BridgeCanvasTool, type BridgeErrorCode, type BridgeInkBrush, type BridgeInkCommand, type BridgeInkPaper, type BridgeInkPointerPhase, type BridgeSaveState, type ToEditorMessage, type ToNativeMessage,
} from '@dude-devtools/savesphere/bridge/index';
import { canvasDocId, noteBodyDocId } from '@dude-devtools/savesphere/doc-kinds';
import { isNoteLikeItemType } from '@dude-devtools/savesphere/item';
import type { MobileReplica } from '../replica';
import { ReplicaError } from '../types';
import type { DocTarget, MaterializedDoc, ReplicaItem } from '../types';
import { editorAccess, type ReadOnlyReason } from './access';
import { AUTO_COLOUR, hexOfArgb, drawsInk, wetStyle, type InkToolSettings, type WetStyle } from './ink-palette';
import { changedItemIds, loadCardPreview, type CardPreviewDeps } from './card-previews';
import { imageDataMessages, loadNoteImage, type ImageSourceDeps } from './image-source';
import type { HandwritingService, HandwritingStatus } from './handwriting';
import { canvasInkViewOf, canvasStrokeMessage, canvasBrushSizeForZoom, type CanvasCamera, type CanvasInkView } from './canvas-ink';

/**
 * The native half of the Android editor bridge (Milestone 881, PD-173, PD-164, PD-161). The editor runs in the bundled WebView; Hermes never runs Yjs, so this controller is
 * the WebView's storage: it speaks the versioned frames of `@dude-devtools/savesphere/bridge`, keeps every Yjs byte opaque and talks only to the replica. It is pure (no React Native
 * import): the component supplies `post` (the WebView `postMessage`) and the callbacks, a node spec supplies fakes.
 *
 * - `ready` -> `init` with the Hub snapshot, then the numbered log and the unsent local updates, in order, as `remote-updates` batches (native cannot merge them into one state).
 * - `update` -> `appendLocalUpdate` (with the derived passages and links), then `ack` and `save-state`. An update over 256 KiB, or one the editor refuses, is NOT stored: the note
 *   goes read-only with the save state `failed` and a banner until the owner discards the change and reloads (`discard`), as on the web (31J).
 * - Sync changes the document (`onChange` doc event): updates the editor has not seen go out as `remote-updates` (or `remote-state` after a rebase beyond what it holds). Its own
 *   updates are never echoed back, including the numbered copies that return after the Hub accepted them.
 * - `derived` and `snapshot` frames feed `replaceDerived`, which clears the replica's stale-derived mark after remote content arrived.
 * - `update-required` (protocol 2, PD-223): the note was written by a newer editor schema than this app's bundle reads. The editor stays read-only and the note is left exactly as stored; the
 *   screen falls back to the read-only text with "Update DUDE to edit this note.".
 * - Ink (Milestone 971, PD-222): the native wet layer and the WebView meet here. `ink-rect` (the active ink container's rect in the WebView's CSS pixels) becomes the native container's `inkRect`;
 *   a stroke native finished (`onNativeStroke`, raw columns) goes to the WebView once as `ink-stroke-columns` (the WebView packs it with the portable codec, Hermes cannot import the ink package) and
 *   is remembered; the WebView's `ink-ack` (after the dry stroke painted) becomes the native `ack`, its `ink-cancel` the native `cancel`, and an acknowledgement for a stroke this controller never
 *   forwarded is ignored. The side-button eraser samples go to the WebView as `ink-pointer`. The wet layer is enabled only while the note is open and writable, ink mode is on with a drawing tool
 *   and the WebView reported a visible rect; everything else leaves the pen as plain input.
 * - The canvas (Milestone 994 part B): with `containerKind: 'canvas'` this controller opens the item's `canvas:<itemId>` document (`init.mode: 'canvas'`) in the canvas page instead of the note body: the same update,
 *   acknowledge, sync and save-state flow, addressed to that document (`{ itemId, docId }`), with no derived passages (the Hub derives a canvas's, PD-232, and the feed brings them). The toolbar is native: `canvasCommand`
 *   sends a tool or an action and `canvasState()` is what the page last reported (`canvas-state`). A tapped card is `open-link`, as a wikilink is.
 * - Images (Milestone 972, PD-223): the WebView keeps `connect-src 'none'`, so an `image` node asks for its picture with `image-request` (a SHA-256). `loadNoteImage` (`image-source.ts`) answers only
 *   from the attachments of THIS controller's item and re-types the bytes; the frames go back as `image-data` chunks or one `image-error`. `insertImage` tells the editor to put an `image` node for an
 *   attachment the owner just added (`insert-image`).
 */

export const EDITOR_UNAVAILABLE_NOTICE = 'Editor unavailable, showing read-only text.';

export type EditorBannerCode = 'update-too-large' | 'doc-too-large' | 'apply-failed' | 'save-failed' | 'read-only' | 'malformed-frame';
export interface EditorBanner {
  readonly code: EditorBannerCode;
  readonly message: string;
  /** The owner must discard the change (and reload the note) before editing again. */
  readonly blocking: boolean;
}

export const BANNER_TEXT: Readonly<Record<EditorBannerCode, string>> = {
  'update-too-large': 'That change is too large to save (one change is at most 256 KiB). It was not saved and editing is paused. Discard it to reload the note as it was last saved.',
  'doc-too-large': 'This note has reached its size limit (4 MiB). The last change was not saved and editing is paused. Discard it to reload the note as it was last saved.',
  'apply-failed': 'A change could not be applied to the open note. Editing is paused. Discard to reload the note from this device.',
  'save-failed': 'The last change could not be saved on this device. Editing is paused. Discard to reload the note as it was last saved.',
  'read-only': 'This note is read-only, so the change was not saved.',
  'malformed-frame': 'The editor sent something this app could not read. If editing misbehaves, reopen the note.',
};

export interface EditorHostStatus {
  /** `waiting`: the page has not said `ready`. `open`: the editor holds the note. `unavailable`: use the read-only text instead (`unavailable` says why). */
  readonly phase: 'waiting' | 'open' | 'unavailable';
  readonly editable: boolean;
  readonly readOnlyReason: ReadOnlyReason | null;
  readonly saveState: BridgeSaveState;
  readonly banner: EditorBanner | null;
  /** When the last local update was stored (ISO), from the controller clock. */
  readonly lastSavedAt: string | null;
  readonly unavailable: string | null;
  /** The outcome of the owner's last "Convert to text", as the page worded it; cleared by the next palette or tool bar action. */
  readonly notice: string | null;
}

/** What the canvas page last reported for the native tool bar (`canvas-state`). */
export interface CanvasToolbarState {
  readonly tool: BridgeCanvasTool;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** How many elements are selected. */
  readonly selection: number;
  readonly zoom: number;
}

/** The commands that change the canvas: a read-only canvas is sent none of them (choosing the hand or select tool, fitting and zooming are only the view). */
export const CANVAS_VIEW_COMMANDS: ReadonlySet<BridgeCanvasCommand> = new Set(['tool-select', 'tool-hand', 'fit', 'zoom-in', 'zoom-out']);

export type EditorHostReplica = Pick<MobileReplica, 'getItem' | 'materializeDoc' | 'appendLocalUpdate' | 'replaceDerived' | 'itemSaveStates' | 'onChange'>;

export type OpenAttachmentResult = { readonly ok: true; readonly url: string } | { readonly ok: false; readonly reason: string };

/** The native module's side of the stroke handoff (`ack` removes the wet copy once the dry stroke painted, `cancel` removes it now). Failures are the adapter's to swallow. */
export interface InkNativeHandoff {
  ack(strokeId: string): void;
  cancel(strokeId: string): void;
}

/** What `onStrokeFinished` of the native container carries (raw portable columns). Arrays arrive as JavaScript arrays; anything unexpected is dropped, never trusted. */
export interface NativeStrokeEvent {
  readonly strokeId?: unknown; readonly tool?: unknown; readonly brush?: unknown; readonly size?: unknown; readonly colour?: unknown; readonly startTime?: unknown;
  readonly count?: unknown; readonly truncated?: unknown;
  readonly x?: unknown; readonly y?: unknown; readonly t?: unknown; readonly pressure?: unknown; readonly tilt?: unknown; readonly orientation?: unknown;
}
export interface NativeEraserEvent { readonly phase?: unknown; readonly x?: unknown; readonly y?: unknown }

export interface InkRect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
/** What the screen gives the native container. */
export interface EditorInkState {
  /** The native `enabled` prop: the wet layer may take a stylus stroke. */
  readonly enabled: boolean;
  /** The native `inkRect` (null while no container is under the pen's reach). */
  readonly rect: InkRect | null;
  /** The native `pixelRatio`: device pixel ratio times the page zoom, as the WebView reported it (null before the first rect). */
  readonly scale: number | null;
  readonly blockId: string | null;
  /** The brush the wet layer draws with (null while no tool was chosen). */
  readonly wet: WetStyle | null;
  /** Ink mode is on (a palette tool is chosen), whether or not the wet layer is enabled. */
  readonly inking: boolean;
  /** The native `canvasView` prop: the canvas camera while this is a canvas container (Milestone 992 part B), else null. `rect`, `scale` and `wet.size` (canvas units there) then come from the canvas report. */
  readonly canvas: CanvasCamera | null;
}

export interface EditorHostControllerOptions {
  readonly replica: EditorHostReplica;
  readonly itemId: string;
  readonly now?: () => Date;
  /** Delivers one frame to the WebView. */
  readonly post: (frame: string) => void;
  /** A wikilink to another item was tapped (the controller has asked the editor to flush first). */
  readonly openItem?: (itemId: string, blockId?: string) => void;
  /** The block a search result jumped to: once the note is open the editor scrolls to it and marks it (`scroll-to-block`). A block the note does not have leaves the note at the top. */
  readonly focusBlockId?: string;
  /** The editor asked to view or download one of this note's attachments. */
  readonly openAttachment?: (attachmentId: string) => Promise<OpenAttachmentResult>;
  readonly onStatus?: (status: EditorHostStatus) => void;
  /** How long `requestSnapshot` waits for the editor to answer. */
  readonly snapshotTimeoutMs?: number;
  /** The native ink module (absent where there is none: the pen is then plain input and no ink message is handled). */
  readonly ink?: InkNativeHandoff;
  /** The theme foreground as `#rrggbb` (the wet layer resolves `auto` to it). */
  readonly foregroundHex?: () => string;
  /** Where an `image` node's bytes come from (absent: every `image-request` is answered `unavailable`). The open item is bound by the controller, never taken from the WebView. */
  readonly images?: ImageSourceDeps;
  /** Handwriting recognition (Milestone 973, PD-224): answers `recognizer-status-request` and `recognize-request` through the native ML Kit module, behind the owner's consent. Absent: status is `unavailable` and the Hub recognizes the ink. */
  readonly handwriting?: Pick<HandwritingService, 'status' | 'recognize' | 'subscribe'>;
  /** Pause between bursts of image chunks, so a 50 MiB picture does not hold the JavaScript thread (a spec passes 0). */
  readonly imageYieldMs?: number;
  /** What the editor page shows: a note (ink blocks, `ink-rect`) or the infinite canvas (`canvas-ink-rect`, `canvas-ink-stroke`). Messages of the other kind are ignored. Default `note`. */
  readonly containerKind?: 'note' | 'canvas';
  /** Where a canvas card's preview comes from (Milestone 993): answers `card-preview-request` from the replica, and pushes an unasked answer when a shown item changes. Canvas container only; absent: every request is answered `unavailable`. */
  readonly cards?: CardPreviewDeps;
  /** How long a forwarded stroke waits for the WebView's acknowledgement before its wet copy is dropped (the stroke is lost visually only if the page never commits it). */
  readonly inkAckTimeoutMs?: number;
}

export interface EditorHostController {
  /** Feed one raw frame from the WebView (`event.nativeEvent.data`). Never throws; resolves once the frame has been handled. */
  receive(raw: unknown): Promise<void>;
  status(): EditorHostStatus;
  subscribe(listener: (status: EditorHostStatus) => void): () => void;
  /** Asks the editor to flush and answer with its state (before the app backgrounds or the screen closes); true when it answered in time. */
  requestSnapshot(): Promise<boolean>;
  /** Drops a refused change and reloads the note from the replica (the web client's `discard`). */
  discard(): Promise<void>;
  /** The WebView failed to load or its process died: fall back to the read-only text. */
  webViewFailed(reason: string): void;
  dispose(): void;
  /** The native container's state; the same object while nothing changed. */
  ink(): EditorInkState;
  subscribeInk(listener: (state: EditorInkState) => void): () => void;
  /** The palette's tool choice: tells the editor (resent whenever it reopens the note) and updates the wet style. */
  setInkTool(settings: InkToolSettings): void;
  /** A palette action (undo, redo, insert an ink block, set the paper, delete the lasso selection). Nothing is sent while the note cannot be edited. */
  inkCommand(command: BridgeInkCommand, paper?: BridgeInkPaper): void;
  /** `onStrokeFinished` of the native container. */
  nativeStrokeFinished(event: NativeStrokeEvent): void;
  /** `onStrokeCancelled` of the native container: the wet stroke is already gone, there is nothing to send. */
  nativeStrokeCancelled(strokeId: unknown): void;
  /** `onEraserGesture` of the native container. */
  nativeEraserGesture(event: NativeEraserEvent): void;
  /** Asks the editor to insert an `image` node for an attachment of this note, at its caret. False (nothing sent) while the note is not open and editable. */
  insertImage(sha256: string, alt?: string): boolean;
  /** A tool bar action for the canvas page (canvas container only). Nothing is sent while the canvas is not open, and a writing command is not sent while it is read-only. */
  canvasCommand(command: BridgeCanvasCommand): boolean;
  /** The tool, history, selection and zoom the canvas page last reported (null before the first report, and for a note). */
  canvasState(): CanvasToolbarState | null;
  subscribeCanvas(listener: (state: CanvasToolbarState | null) => void): () => void;
}

const BATCH_BYTES = 1024 * 1024;
/** How many items' previews a canvas controller keeps watching for a pushed refresh. */
const CARD_WATCH_LIMIT = 500;
const OWN_FINGERPRINTS = 4000;

/** Length plus two 32-bit hashes: enough to recognise the numbered copy of an update this device wrote, without keeping its bytes. */
function fingerprint(bytes: Uint8Array): string {
  let a = 0x811c9dc5;
  let b = 5381;
  for (let i = 0; i < bytes.length; i++) {
    a = Math.imul(a ^ bytes[i]!, 0x01000193) >>> 0;
    b = (Math.imul(b, 33) + bytes[i]!) >>> 0;
  }
  return `${bytes.length}:${a.toString(16)}:${b.toString(16)}`;
}

const shallowEqual = (a: object | null, b: object | null): boolean => {
  if (a === b) return true;
  if (a === null || b === null) return false;
  const ka = Object.keys(a) as string[];
  return ka.length === Object.keys(b).length && ka.every(key => (a as Record<string, unknown>)[key] === (b as Record<string, unknown>)[key]);
};

const BRUSHES: readonly BridgeInkBrush[] = ['pressure-pen', 'marker', 'highlighter'];
const round = (value: number, digits: number): number => { const k = 10 ** digits; return Math.round(value * k) / k; };
const numbers = (value: unknown, limit: number): number[] | null => {
  if (value === null || typeof value !== 'object' || typeof (value as { length?: unknown }).length !== 'number') return null;
  const list = Array.from(value as ArrayLike<unknown>);
  if (list.length > limit) return null;
  return list.every(item => typeof item === 'number' && Number.isFinite(item)) ? list as number[] : null;
};

/**
 * The bridge message for a stroke native finished, or null when the event is not a well-formed stroke. Columns are rounded to what the codec keeps (positions to 1/1000 px, the rest to 1e-4),
 * which also keeps the frame small; times are whole milliseconds that never decrease. A colour that equals the wet `auto` colour is `auto` (the stored stroke follows the theme), any other is stored
 * as the colour it is.
 */
export function strokeColumnsMessage(blockId: string, strokeId: string, event: NativeStrokeEvent, foregroundHex: (() => string) | undefined, tool: InkToolSettings | null): ToEditorMessage | null {
  const count = event.count;
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > BRIDGE_INK_MAX_POINTS) return null;
  const x = numbers(event.x, count), y = numbers(event.y, count), t = numbers(event.t, count), pressure = numbers(event.pressure, count), tilt = numbers(event.tilt, count), orientation = numbers(event.orientation, count);
  if (x === null || y === null || t === null || pressure === null || tilt === null || orientation === null) return null;
  if ([x, y, t, pressure, tilt, orientation].some(column => column.length !== count)) return null;
  if ((event.tool !== 'pen' && event.tool !== 'highlighter') || !BRUSHES.includes(event.brush as BridgeInkBrush)) return null;
  if (typeof event.size !== 'number' || typeof event.startTime !== 'number') return null;
  let color: string | undefined;
  if (typeof event.colour === 'number') {
    const autoArgb = tool === null ? null : wetStyle({ brush: 'pressure-pen', size: 1, color: AUTO_COLOUR }, foregroundHex?.() ?? '#000000').argb;
    const hex = hexOfArgb(event.colour);
    if (hex === null) return null;
    // `auto` only while the palette says auto: a fixed colour that happens to equal the foreground stays that colour.
    if (!(tool?.color === AUTO_COLOUR && event.colour === autoArgb)) color = hex;
  }
  let last = 0;
  const times = t.map(value => { last = Math.max(last, Math.round(value)); return last; });
  return {
    type: 'ink-stroke-columns', blockId, strokeId, tool: event.tool, brush: event.brush as BridgeInkBrush, size: event.size, startTime: Math.max(0, Math.round(event.startTime)), count,
    ...(color === undefined ? {} : { color }), ...(event.truncated === true ? { truncated: true } : {}),
    x: x.map(v => round(v, 3)), y: y.map(v => round(v, 3)), t: times,
    pressure: pressure.map(v => round(Math.min(1, Math.max(0, v)), 4)), tilt: tilt.map(v => round(Math.min(1.5708, Math.max(0, v)), 4)), orientation: orientation.map(v => round(Math.min(6.2832, Math.max(0, v)), 4)),
  };
}

const PHASES: readonly BridgeInkPointerPhase[] = ['down', 'move', 'up', 'cancel'];
/** The eraser gesture's samples as bridge messages of at most the sample cap each: a `down` starts with `down` and continues as `move`, an `up` ends with `up`. */
export function eraserMessages(blockId: string, event: NativeEraserEvent): ToEditorMessage[] {
  const phase = event.phase as BridgeInkPointerPhase;
  if (!PHASES.includes(phase)) return [];
  const x = numbers(event.x, 100_000), y = numbers(event.y, 100_000);
  if (x === null || y === null || x.length !== y.length) return [];
  if (phase === 'cancel') return [{ type: 'ink-pointer', blockId, phase, x: [], y: [] }];
  const out: ToEditorMessage[] = [];
  const chunks = Math.max(1, Math.ceil(x.length / BRIDGE_INK_MAX_POINTER_SAMPLES));
  for (let i = 0; i < chunks; i++) {
    const from = i * BRIDGE_INK_MAX_POINTER_SAMPLES;
    const to = from + BRIDGE_INK_MAX_POINTER_SAMPLES;
    const first = i === 0, lastChunk = i === chunks - 1;
    const chunkPhase: BridgeInkPointerPhase = phase === 'down' ? (first ? 'down' : 'move') : phase === 'up' ? (lastChunk ? 'up' : 'move') : 'move';
    out.push({ type: 'ink-pointer', blockId, phase: chunkPhase, x: x.slice(from, to).map(v => round(v, 2)), y: y.slice(from, to).map(v => round(v, 2)) });
  }
  return out;
}

export function createEditorHostController(options: EditorHostControllerOptions): EditorHostController {
  const { replica, itemId } = options;
  const now = options.now ?? (() => new Date());
  const listeners = new Set<(status: EditorHostStatus) => void>();
  let current: EditorHostStatus = { phase: 'waiting', editable: false, readOnlyReason: null, saveState: 'saved-to-hub', banner: null, lastSavedAt: null, unavailable: null, notice: null };
  let disposed = false;
  /** The jump to `focusBlockId` happens once, when the note first opens; a later reload or discard keeps the reader where they are. */
  let focusPending = true;
  /** The newest numbered update the editor holds. */
  let appliedSeq = 0;
  /** Unsent local updates the editor holds, by op id. */
  let known = new Set<string>();
  /** Fingerprints of the bytes this editor produced. */
  const own = new Set<string>();
  let lastSentSaveState: BridgeSaveState | null = null;
  let waiters: Array<(answered: boolean) => void> = [];
  let queue: Promise<void> = Promise.resolve();
  let syncQueued = false;
  let stateQueued = false;
  let accessQueued = false;
  // Ink (Milestone 971).
  const inkListeners = new Set<(state: EditorInkState) => void>();
  let inkRect: { readonly blockId: string; readonly rect: InkRect; readonly scale: number } | null = null;
  const containerKind = options.containerKind ?? 'note';
  const isCanvas = containerKind === 'canvas';
  /** What this controller opens: a note (its body document) or a canvas (its `canvas:<itemId>` document). */
  const itemType = isCanvas ? 'canvas' : 'note';
  /** A note body is held by a `note` and by the five note-like kinds (Milestone 1006); a canvas by a `canvas`. */
  const isContainerItem = (type: ReplicaItem['type']): boolean => (isCanvas ? type === 'canvas' : isNoteLikeItemType(type));
  const target: DocTarget = isCanvas ? { itemId, docId: canvasDocId(itemId) } : itemId;
  const docId = isCanvas ? canvasDocId(itemId) : noteBodyDocId(itemId);
  let canvasView: CanvasInkView | null = null;
  let canvasToolbar: CanvasToolbarState | null = null;
  const canvasListeners = new Set<(state: CanvasToolbarState | null) => void>();
  const setCanvasToolbar = (next: CanvasToolbarState | null): void => {
    if (shallowEqual(next, canvasToolbar)) return;
    canvasToolbar = next;
    for (const listener of canvasListeners) { try { listener(next); } catch { /* a listener never breaks the controller */ } }
  };
  let inkTool: InkToolSettings | null = null;
  /** Strokes forwarded to the editor and not yet acknowledged or cancelled, by stroke ID. */
  const forwarded = new Map<string, { readonly blockId: string; readonly timer: ReturnType<typeof setTimeout> | null; readonly kind: 'note' | 'canvas' }>();
  const NO_INK: EditorInkState = { enabled: false, rect: null, scale: null, blockId: null, wet: null, inking: false, canvas: null };
  let inkState: EditorInkState = NO_INK;

  const computeInk = (): EditorInkState => {
    const inking = inkTool?.active === true;
    const writable = options.ink !== undefined && current.phase === 'open' && current.editable && current.banner?.blocking !== true;
    const baseWet = inkTool === null ? null : wetStyle(inkTool, options.foregroundHex?.() ?? '#000000');
    // On the canvas the palette width is a SCREEN width; the native brush is in canvas units (it draws `size * zoom`), so the stroke looks the width it was chosen at on the screen it is drawn on.
    const wet = baseWet !== null && canvasView !== null ? { ...baseWet, size: canvasBrushSizeForZoom(baseWet.size, canvasView.camera.zoom) } : baseWet;
    const visible = canvasView !== null || inkRect !== null;
    const next: EditorInkState = {
      enabled: writable && inking && inkTool !== null && drawsInk(inkTool.tool) && visible,
      rect: canvasView?.rect ?? inkRect?.rect ?? null, scale: canvasView?.scale ?? inkRect?.scale ?? null, blockId: canvasView !== null ? null : inkRect?.blockId ?? null, wet, inking: writable && inking,
      canvas: canvasView?.camera ?? null,
    };
    const same = (Object.keys(next) as Array<keyof EditorInkState>).every(key => (key === 'rect' || key === 'wet' || key === 'canvas') ? shallowEqual(next[key], inkState[key]) : next[key] === inkState[key]);
    return same ? inkState : next;
  };
  const refreshInk = (): void => {
    if (disposed) return;
    const next = computeInk();
    if (next === inkState) return;
    inkState = next;
    for (const listener of inkListeners) { try { listener(next); } catch { /* a listener never breaks the controller */ } }
  };
  /** Drops every stroke still waiting for the editor and removes its wet copy (the page was reloaded, closed or failed). */
  const dropForwarded = (): void => {
    for (const [id, entry] of forwarded) {
      if (entry.timer !== null) clearTimeout(entry.timer);
      try { options.ink?.cancel(id); } catch { /* the native side already forgot it */ }
    }
    forwarded.clear();
  };

  const setStatus = (patch: Partial<EditorHostStatus>): void => {
    const next = { ...current, ...patch };
    if ((Object.keys(next) as Array<keyof EditorHostStatus>).every(key => next[key] === current[key])) return;
    current = next;
    if (current.phase !== 'open' || !current.editable) { inkRect = null; canvasView = null; dropForwarded(); }
    if (current.phase !== 'open') setCanvasToolbar(null);
    refreshInk();
    for (const listener of listeners) { try { listener(current); } catch { /* a listener never breaks the controller */ } }
    options.onStatus?.(current);
  };
  const enqueue = (work: () => Promise<void>): Promise<void> => {
    const run = queue.then(() => (disposed ? undefined : work()));
    queue = run.catch(() => undefined);
    return run.catch(() => undefined);
  };

  const send = (message: ToEditorMessage): boolean => {
    if (disposed) return false;
    const encoded = encodeToEditor(message);
    if (!encoded.ok) {
      if (message.type !== 'save-state') setBanner('malformed-frame');
      return false;
    }
    try { options.post(encoded.frame); } catch { return false; }
    return true;
  };

  const setBanner = (code: EditorBannerCode, blocking = false): void => {
    setStatus({ banner: { code, message: BANNER_TEXT[code], blocking } });
  };

  /** A refused change: the editor and the stored note differ, so editing stops and the save state reads `failed` until `discard`. */
  const block = (code: EditorBannerCode): void => {
    setBanner(code, true);
    setStatus({ editable: false });
    send({ type: 'set-read-only', readOnly: true });
    lastSentSaveState = 'failed';
    setStatus({ saveState: 'failed' });
    send({ type: 'save-state', state: 'failed' });
  };

  const pushSaveState = async (force = false): Promise<void> => {
    if (current.phase !== 'open') return;
    const state: BridgeSaveState = current.banner?.blocking === true ? 'failed' : (await replica.itemSaveStates([itemId]))[0]?.state ?? 'saved-to-hub';
    if (!force && state === lastSentSaveState) return;
    lastSentSaveState = state;
    setStatus({ saveState: state });
    send({ type: 'save-state', state });
  };

  /** Sends updates in order, in batches that fit one frame and the batch ceilings. */
  const sendUpdates = (parts: readonly Uint8Array[]): boolean => {
    let batch: Uint8Array[] = [];
    let size = 0;
    const flush = (): boolean => {
      if (batch.length === 0) return true;
      const ok = send({ type: 'remote-updates', updates: batch.map(bytesToBase64) });
      batch = [];
      size = 0;
      return ok;
    };
    for (const part of parts) {
      if (part.byteLength === 0) continue;
      if (part.byteLength > BRIDGE_UPDATE_CEILING_BYTES) { setBanner('apply-failed'); return false; }
      if (batch.length >= BRIDGE_MAX_BATCH_UPDATES || size + part.byteLength > BATCH_BYTES) { if (!flush()) return false; }
      batch.push(part);
      size += part.byteLength;
    }
    return flush();
  };

  const sendInkTool = (): void => {
    if (inkTool === null || current.phase !== 'open') return;
    send({ type: 'ink-tool', active: inkTool.active, tool: inkTool.tool, brush: inkTool.brush, size: inkTool.size, color: inkTool.color });
  };

  const onInkRect = (message: Extract<ToNativeMessage, { type: 'ink-rect' }>): void => {
    if (containerKind !== 'note' || options.ink === undefined || current.phase !== 'open' || !current.editable) return;
    inkRect = message.visible && message.width > 0 && message.height > 0 ? { blockId: message.blockId, rect: { x: message.x, y: message.y, width: message.width, height: message.height }, scale: message.scale } : null;
    refreshInk();
  };

  /** The canvas view and camera (Milestone 992 part B). A canvas report on a note, or a report with an unusable number, is ignored (a hidden report clears the view). */
  const onCanvasInkRect = (message: Extract<ToNativeMessage, { type: 'canvas-ink-rect' }>): void => {
    if (containerKind !== 'canvas' || options.ink === undefined || current.phase !== 'open' || !current.editable) return;
    canvasView = canvasInkViewOf(message);
    refreshInk();
  };

  /** The WebView painted a stroke it committed: native may remove the wet copy. A stroke this controller did not forward is ignored. */
  const onInkAck = (message: Extract<ToNativeMessage, { type: 'ink-ack' }>): void => {
    const entry = forwarded.get(message.strokeId);
    if (entry === undefined || entry.kind !== 'note' || entry.blockId !== message.blockId) return;
    if (entry.timer !== null) clearTimeout(entry.timer);
    forwarded.delete(message.strokeId);
    try { options.ink?.ack(message.strokeId); } catch { /* the wet copy is already gone */ }
  };

  /** The WebView refused a stroke (a limit, a deleted block, a read-only note): the wet copy goes now. */
  const onInkCancel = (message: Extract<ToNativeMessage, { type: 'ink-cancel' }>): void => {
    const entry = forwarded.get(message.strokeId);
    if (entry === undefined || entry.kind !== 'note' || entry.blockId !== message.blockId) return;
    if (entry.timer !== null) clearTimeout(entry.timer);
    forwarded.delete(message.strokeId);
    try { options.ink?.cancel(message.strokeId); } catch { /* the wet copy is already gone */ }
  };

  /** `canvas-ink-ack` and `canvas-ink-cancel`: only for a canvas stroke this controller forwarded (a note stroke's ID, or an unknown one, is ignored). */
  const onCanvasInkDone = (message: Extract<ToNativeMessage, { type: 'canvas-ink-ack' | 'canvas-ink-cancel' }>): void => {
    const entry = forwarded.get(message.strokeId);
    if (entry === undefined || entry.kind !== 'canvas') return;
    if (entry.timer !== null) clearTimeout(entry.timer);
    forwarded.delete(message.strokeId);
    try { if (message.type === 'canvas-ink-ack') options.ink?.ack(message.strokeId); else options.ink?.cancel(message.strokeId); } catch { /* the wet copy is already gone */ }
  };

  const unavailable = (reason: string): void => {
    setStatus({ phase: 'unavailable', editable: false, unavailable: reason });
  };

  /** (Re)opens the note in the editor from the replica. Runs on every `ready` (a reloaded page asks again) and on `discard`. */
  const open = async (): Promise<void> => {
    const item = await replica.getItem(itemId);
    const doc: MaterializedDoc | null = item !== null && isContainerItem(item.type) ? await replica.materializeDoc(target) : null;
    let access = editorAccess(item, doc, itemType);
    if (doc?.snapshot && doc.snapshot.byteLength > BRIDGE_STATE_CEILING_BYTES) access = { editable: false, reason: 'too-large' };
    if (item === null || !isContainerItem(item.type) || access.reason === 'text-not-downloaded' || access.reason === 'too-large') {
      setStatus({ readOnlyReason: access.reason });
      return unavailable(access.reason ?? 'not-on-device');
    }
    const parts = [...(doc?.updates.map(u => u.bytes) ?? []), ...(doc?.pending.map(p => p.bytes) ?? [])];
    appliedSeq = doc?.lastSeq ?? 0;
    known = new Set(doc?.pending.map(p => p.opId) ?? []);
    lastSentSaveState = null;
    setStatus({ phase: 'open', editable: access.editable, readOnlyReason: access.reason, banner: null, unavailable: null });
    setCanvasToolbar(null);
    const sent = send({ type: 'init', itemId, readOnly: !access.editable, stateBase64: doc?.snapshot ? bytesToBase64(doc.snapshot) : '', ...(isCanvas ? { mode: 'canvas' as const } : {}) }) && sendUpdates(parts);
    if (!sent) return unavailable('init-failed');
    if (focusPending && options.focusBlockId) { focusPending = false; send({ type: 'scroll-to-block', blockId: options.focusBlockId }); }
    // A reloaded page has forgotten the tool and where its blocks are.
    inkRect = null;
    canvasView = null;
    dropForwarded();
    refreshInk();
    if (inkTool !== null) sendInkTool();
    await pushSaveState(true);
  };

  /** Hands the editor what sync stored since it last looked. */
  const syncRemote = async (): Promise<void> => {
    syncQueued = false;
    if (current.phase !== 'open') return;
    const doc = await replica.materializeDoc(target);
    if (doc === null) return;
    // A rebase beyond what the editor holds replaced the log it never saw with a snapshot: merge the snapshot first.
    if (doc.snapshot !== null && doc.baseSeq > appliedSeq) {
      if (doc.snapshot.byteLength > BRIDGE_STATE_CEILING_BYTES) return block('doc-too-large');
      if (!send({ type: 'remote-state', stateBase64: bytesToBase64(doc.snapshot) })) return;
      appliedSeq = doc.baseSeq;
    }
    const fresh = doc.updates.filter(u => u.seq > appliedSeq);
    // The numbered copy of an update this device wrote is already in the editor.
    const foreign = fresh.filter(u => !own.has(fingerprint(u.bytes)));
    const unseenPending = doc.pending.filter(p => !known.has(p.opId));
    if (fresh.length > 0) appliedSeq = fresh[fresh.length - 1]!.seq;
    for (const p of unseenPending) known.add(p.opId);
    if (foreign.length > 0 || unseenPending.length > 0) sendUpdates([...foreign.map(u => u.bytes), ...unseenPending.map(p => p.bytes)]);
  };

  const refreshAccess = async (): Promise<void> => {
    accessQueued = false;
    if (current.phase !== 'open') return;
    const item = await replica.getItem(itemId);
    if (item === null) return unavailable('not-on-device');
    const access = editorAccess(item, { snapshot: null }, itemType);
    const editable = access.editable && current.banner?.blocking !== true;
    if (editable !== current.editable || access.reason !== current.readOnlyReason) {
      setStatus({ editable, readOnlyReason: access.reason });
      send({ type: 'set-read-only', readOnly: !editable });
    }
  };

  const onUpdate = async (message: Extract<ToNativeMessage, { type: 'update' }>): Promise<void> => {
    if (current.phase !== 'open') return;
    if (current.banner?.blocking === true) return;
    if (!current.editable) {
      send({ type: 'set-read-only', readOnly: true });
      return setBanner('read-only');
    }
    let bytes: Uint8Array;
    try { bytes = base64ToBytes(message.updateBase64); } catch { return block('apply-failed'); }
    try {
      // A canvas stores no derived data here: the Hub derives its passages and the feed brings them (PD-232)
      const result = await replica.appendLocalUpdate(target, bytes, isCanvas ? {} : {
        derived: { passages: message.passages.map(p => ({ blockId: p.blockId, kind: p.fieldKind, text: p.text })), links: message.links },
      });
      known.add(result.opId);
      own.add(fingerprint(bytes));
      if (own.size > OWN_FINGERPRINTS) own.delete(own.values().next().value as string);
    } catch (error) {
      if (error instanceof ReplicaError && error.code === 'update-too-large') return block('update-too-large');
      return block('save-failed');
    }
    setStatus({ lastSavedAt: now().toISOString() });
    send({ type: 'ack', seq: message.seq });
    await pushSaveState(true);
  };

  const onDerived = async (message: Extract<ToNativeMessage, { type: 'derived' | 'snapshot' }>): Promise<void> => {
    if (isCanvas) return;
    try {
      await replica.replaceDerived(itemId, { passages: message.passages.map(p => ({ blockId: p.blockId, kind: p.fieldKind, text: p.text })), links: message.links });
    } catch { /* the note left the replica: nothing to derive for */ }
  };

  const onEditorError = (code: BridgeErrorCode): void => {
    switch (code) {
      case 'update-too-large': return block('update-too-large');
      case 'doc-too-large': return block('doc-too-large');
      case 'apply-failed': return block('apply-failed');
      case 'init-failed':
      case 'unsupported-version': return unavailable(code);
      case 'malformed-frame': return setBanner('malformed-frame');
    }
  };

  /** The editor opened the note read-only because its schema is newer than this bundle's: stop editing, tell the editor to stay read-only, and show the read-only text. */
  const onUpdateRequired = (): void => {
    if (current.phase === 'waiting') return;
    send({ type: 'set-read-only', readOnly: true });
    setStatus({ readOnlyReason: 'update-required' });
    unavailable('update-required');
  };

  const navigate = async (message: Extract<ToNativeMessage, { type: 'open-link' }>): Promise<void> => {
    if (!options.openItem) return;
    // Let the editor flush its last keystrokes into storage before the screen changes.
    await controller.requestSnapshot();
    options.openItem(message.targetItemId, message.targetBlockId);
  };

  const attach = async (message: Extract<ToNativeMessage, { type: 'request-attachment' }>): Promise<void> => {
    let result: OpenAttachmentResult;
    try { result = options.openAttachment ? await options.openAttachment(message.attachmentId) : { ok: false, reason: 'Attachments cannot be opened here.' }; } catch { result = { ok: false, reason: 'The file could not be opened.' }; }
    send(result.ok ? { type: 'attachment-result', requestId: message.requestId, ok: true, url: result.url.slice(0, 2048) } : { type: 'attachment-result', requestId: message.requestId, ok: false, reason: result.reason.slice(0, 512) });
  };

  /** `title-request`: the owner's title of a linked item, from the replica (a link stores only the ID, PD-273). An item this phone does not hold is answered without a title. */
  const serveTitle = async (message: Extract<ToNativeMessage, { type: 'title-request' }>): Promise<void> => {
    const { requestId, itemId: target } = message;
    let title: string | undefined;
    try { title = (await replica.getItem(target))?.title.slice(0, BRIDGE_LINK_TITLE_MAX_CHARS); } catch { title = undefined; }
    if (disposed || current.phase !== 'open') return;
    send({ type: 'title-response', requestId, itemId: target, ...(title === undefined ? {} : { title }) });
  };

  /** `image-request`: answers from this item's own attachments only. Runs beside the queue (a download can take minutes, and an update behind it must still be stored). */
  const serveImage = async (message: Extract<ToNativeMessage, { type: 'image-request' }>): Promise<void> => {
    const { requestId, sha256 } = message;
    const answer = options.images === undefined || current.phase !== 'open' ? { ok: false as const, reason: 'unavailable' as const } : await loadNoteImage(options.images, itemId, sha256);
    if (disposed) return;
    if (!answer.ok) { send({ type: 'image-error', requestId, reason: answer.reason }); return; }
    const frames = imageDataMessages(requestId, sha256, answer.mime, answer.bytes);
    const pause = options.imageYieldMs ?? 4;
    for (let i = 0; i < frames.length; i++) {
      if (disposed || current.phase !== 'open') return;
      if (!send(frames[i]!)) { send({ type: 'image-error', requestId, reason: 'unavailable' }); return; }
      if (frames.length > 8 && i % 8 === 7 && i < frames.length - 1) await new Promise<void>(resolve => { setTimeout(resolve, pause); });
    }
  };

  /**
   * `card-preview-request` (a canvas container only): the bounded preview of ONE item, by id. The ids asked are remembered (at most `CARD_WATCH_LIMIT`, oldest first) so a replica change to one of them pushes a fresh
   * answer unasked. A vault card is never asked (the page does not send one), and the replica holds no vault item, so no answer can reveal one. Runs beside the queue (a read, not a write), and it does not wait for the canvas document to open: it reads the replica, not the open item.
   */
  const watched = new Set<string>();
  const cardAnswer = (requestId: string, answer: Awaited<ReturnType<typeof loadCardPreview>>): void => { send({ type: 'card-preview-response', requestId, ...answer }); };
  const serveCardPreview = async (message: Extract<ToNativeMessage, { type: 'card-preview-request' }>): Promise<void> => {
    const { requestId, itemId: wanted } = message;
    if (containerKind !== 'canvas' || options.cards === undefined) { send({ type: 'card-preview-response', requestId, itemId: wanted, state: 'unavailable' }); return; }
    watched.delete(wanted);
    watched.add(wanted);
    if (watched.size > CARD_WATCH_LIMIT) watched.delete(watched.values().next().value as string);
    const answer = await loadCardPreview(options.cards, wanted);
    if (!disposed) cardAnswer(requestId, answer);
  };
  let pushes = 0;
  const stopCards = options.cards?.replica.onChange(change => {
    if (containerKind !== 'canvas' || options.cards === undefined) return;
    const ids = changedItemIds(change);
    for (const changed of ids === null ? [...watched] : ids.filter(id => watched.has(id))) {
      void loadCardPreview(options.cards, changed).then(answer => { if (!disposed) cardAnswer(`push-${++pushes}`, answer); });
    }
  });

  /** Recognition frames never raise the editor's malformed-frame banner: one the bridge cannot encode (a result over its bounds) is answered `failed` instead. */
  const sendRecognition = (message: Extract<ToEditorMessage, { type: 'recognize-result' | 'recognizer-status' }>): void => {
    if (disposed) return;
    const encoded = encodeToEditor(message);
    try {
      if (encoded.ok) options.post(encoded.frame);
      else if (message.type === 'recognize-result' && message.lines !== undefined) sendRecognition({ type: 'recognize-result', requestId: message.requestId, error: 'failed' });
    } catch { /* the WebView is gone */ }
  };
  /** `recognizer-status-request`: what native can do now. Runs beside the queue (it may check the model). */
  const serveRecognizerStatus = async (): Promise<void> => {
    const unavailable: HandwritingStatus = { state: 'unavailable' };
    const status = options.handwriting === undefined || current.phase !== 'open' ? unavailable : await options.handwriting.status().catch(() => unavailable);
    sendRecognition({ type: 'recognizer-status', state: status.state, ...(status.modelBytes === undefined ? {} : { modelBytes: status.modelBytes }) });
  };
  /** `recognize-request`: the strokes were validated by `parseToNative`; they go to the native module and are never logged or kept. */
  const serveRecognize = async (message: Extract<ToNativeMessage, { type: 'recognize-request' }>): Promise<void> => {
    const { requestId } = message;
    const answer = options.handwriting === undefined || current.phase !== 'open'
      ? { error: 'unavailable' as const }
      : await options.handwriting.recognize({ strokes: message.strokes, width: message.width, height: message.height }).catch(() => ({ error: 'failed' as const }));
    sendRecognition('lines' in answer ? { type: 'recognize-result', requestId, lines: [...answer.lines] } : { type: 'recognize-result', requestId, error: answer.error });
  };
  // Status changes the owner or the model download cause are pushed unasked, so the editor re-checks its ink containers.
  const stopHandwriting = options.handwriting?.subscribe(status => {
    if (current.phase !== 'open') return;
    sendRecognition({ type: 'recognizer-status', state: status.state, ...(status.modelBytes === undefined ? {} : { modelBytes: status.modelBytes }) });
  });

  const unsubscribe = replica.onChange(change => {
    if (disposed || current.phase !== 'open') return;
    // Only the note body is this editor's document: a canvas or an annotation layer of the same item (PD-218) changes without touching it. An absent `docId` is the body.
    const mine = change.kind === 'doc' && change.itemId === itemId && (change.docId === undefined ? !isCanvas : change.docId === docId);
    if (mine && !syncQueued) { syncQueued = true; void enqueue(syncRemote); }
    if (change.kind === 'items' && (change.itemIds.length === 0 || change.itemIds.includes(itemId)) && !accessQueued) { accessQueued = true; void enqueue(refreshAccess); }
    if ((mine || change.kind === 'outbox' || change.kind === 'items' || change.kind === 'state') && !stateQueued) { stateQueued = true; void enqueue(async () => { stateQueued = false; await pushSaveState(); }); }
  });

  /** A canvas stroke native finished: forwarded once as `canvas-ink-stroke` while its snapshot is the view the page last reported; anything else (a camera that moved, a hidden view, a read-only canvas, a malformed event) drops the wet copy at once. */
  const forwardCanvasStroke = (strokeId: string, event: NativeStrokeEvent): void => {
    const view = canvasView;
    const message = view !== null && current.phase === 'open' && current.editable
      ? canvasStrokeMessage(event, view, e => strokeColumnsMessage('canvas', strokeId, e, options.foregroundHex, inkTool)) : null;
    const withId = message !== null && message.type === 'canvas-ink-stroke' ? { ...message, strokeId } : null;
    if (withId === null || !send(withId)) {
      try { options.ink?.cancel(strokeId); } catch { /* the wet copy is already gone */ }
      return;
    }
    const timeout = options.inkAckTimeoutMs ?? 5000;
    const timer = timeout > 0 ? setTimeout(() => {
      if (!forwarded.delete(strokeId)) return;
      try { options.ink?.cancel(strokeId); } catch { /* already gone */ }
    }, timeout) : null;
    forwarded.set(strokeId, { blockId: 'canvas', timer, kind: 'canvas' });
  };

  const controller: EditorHostController = {
    receive(raw) {
      if (disposed) return Promise.resolve();
      const parsed = parseToNative(raw);
      if (!parsed.ok) {
        // `detail` starts with the frame type for a payload or frame size refusal, so the banner says which ceiling it was.
        if (parsed.reason === 'unsupported-version') { unavailable('unsupported-version'); return Promise.resolve(); }
        if (parsed.reason === 'payload-too-large' || parsed.reason === 'frame-too-large') {
          if (current.phase === 'open') block(/^update\b/.test(parsed.detail) ? 'update-too-large' : 'doc-too-large');
        } else if (current.phase === 'open') setBanner('malformed-frame');
        return Promise.resolve();
      }
      const message = parsed.message;
      switch (message.type) {
        case 'ready':
          if (message.protocol !== BRIDGE_PROTOCOL_VERSION) { unavailable('unsupported-version'); return Promise.resolve(); }
          return enqueue(open);
        case 'update': return enqueue(() => onUpdate(message));
        case 'derived': return enqueue(() => onDerived(message));
        case 'snapshot':
          return enqueue(async () => {
            await onDerived(message);
            const answered = waiters;
            waiters = [];
            for (const resolve of answered) resolve(true);
          });
        case 'error': return enqueue(async () => onEditorError(message.code));
        case 'update-required': return enqueue(async () => onUpdateRequired());
        case 'notice': if (current.phase === 'open') setStatus({ notice: message.message }); return Promise.resolve();
        case 'ink-rect': onInkRect(message); return Promise.resolve();
        case 'ink-ack': onInkAck(message); return Promise.resolve();
        case 'ink-cancel': onInkCancel(message); return Promise.resolve();
        case 'canvas-ink-rect': onCanvasInkRect(message); return Promise.resolve();
        case 'canvas-state':
          // only a canvas page reports it, and only an open canvas shows it
          if (isCanvas && current.phase === 'open') setCanvasToolbar({ tool: message.tool, canUndo: message.canUndo, canRedo: message.canRedo, selection: message.selection, zoom: message.zoom });
          return Promise.resolve();
        case 'canvas-ink-ack':
        case 'canvas-ink-cancel': onCanvasInkDone(message); return Promise.resolve();
        // These two wait on the editor or the network, so they run beside the queue (an update behind them must still be stored).
        case 'open-link': return navigate(message);
        case 'request-attachment': return attach(message);
        case 'image-request': return serveImage(message);
        case 'recognizer-status-request': return serveRecognizerStatus();
        case 'recognize-request': return serveRecognize(message);
        case 'card-preview-request': return serveCardPreview(message);
        case 'title-request': return serveTitle(message);
      }
    },
    status: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    requestSnapshot() {
      if (disposed || current.phase !== 'open') return Promise.resolve(false);
      return new Promise<boolean>(resolve => {
        const timer = setTimeout(() => { waiters = waiters.filter(w => w !== done); resolve(false); }, options.snapshotTimeoutMs ?? 3000);
        const done = (answered: boolean): void => { clearTimeout(timer); resolve(answered); };
        waiters.push(done);
        if (!send({ type: 'request-snapshot' })) done(false);
      });
    },
    discard() {
      return enqueue(async () => {
        if (current.phase === 'waiting') return;
        await open();
      });
    },
    webViewFailed(reason) {
      if (!disposed) unavailable(reason);
    },
    ink: () => inkState,
    subscribeInk(listener) {
      inkListeners.add(listener);
      return () => { inkListeners.delete(listener); };
    },
    setInkTool(settings) {
      if (disposed) return;
      inkTool = settings;
      sendInkTool();
      refreshInk();
    },
    inkCommand(command, paper) {
      if (disposed || current.phase !== 'open' || !current.editable || options.ink === undefined) return;
      setStatus({ notice: null });
      // The canvas page takes its deletion as the toolbar's Delete (one undo step); it has no `ink-command`.
      if (isCanvas) { if (command === 'delete-selection') send({ type: 'canvas-command', command: 'delete' }); return; }
      send(command === 'set-paper' ? (paper === undefined ? { type: 'ink-command', command } as ToEditorMessage : { type: 'ink-command', command, paper }) : { type: 'ink-command', command });
    },
    nativeStrokeFinished(event) {
      if (disposed) return;
      const strokeId = typeof event.strokeId === 'string' && event.strokeId.length > 0 && event.strokeId.length <= 128 ? event.strokeId : null;
      if (strokeId === null || forwarded.has(strokeId)) return;
      if (containerKind === 'canvas') return forwardCanvasStroke(strokeId, event);
      const target = inkRect;
      const message = target !== null && current.phase === 'open' && current.editable ? strokeColumnsMessage(target.blockId, strokeId, event, options.foregroundHex, inkTool) : null;
      if (message === null || !send(message)) {
        // Nothing can take the stroke (no container under it, a read-only note, a malformed event): the wet copy goes at once.
        try { options.ink?.cancel(strokeId); } catch { /* the wet copy is already gone */ }
        return;
      }
      const timeout = options.inkAckTimeoutMs ?? 5000;
      const timer = timeout > 0 ? setTimeout(() => {
        if (!forwarded.delete(strokeId)) return;
        try { options.ink?.cancel(strokeId); } catch { /* already gone */ }
      }, timeout) : null;
      forwarded.set(strokeId, { blockId: target!.blockId, timer, kind: 'note' });
    },
    nativeStrokeCancelled(strokeId) {
      if (typeof strokeId !== 'string') return;
      const entry = forwarded.get(strokeId);
      if (entry === undefined) return;
      if (entry.timer !== null) clearTimeout(entry.timer);
      forwarded.delete(strokeId);
    },
    nativeEraserGesture(event) {
      if (containerKind !== 'note' || disposed || current.phase !== 'open' || !current.editable || inkRect === null) return;
      for (const message of eraserMessages(inkRect.blockId, event)) send(message);
    },
    insertImage(sha256, alt) {
      if (disposed || current.phase !== 'open' || !current.editable) return false;
      return send(alt === undefined || alt === '' ? { type: 'insert-image', sha256 } : { type: 'insert-image', sha256, alt: alt.slice(0, 1000) });
    },
    canvasCommand(command) {
      if (!isCanvas || disposed || current.phase !== 'open') return false;
      if (!current.editable && !CANVAS_VIEW_COMMANDS.has(command)) return false;
      setStatus({ notice: null });
      return send({ type: 'canvas-command', command });
    },
    canvasState: () => canvasToolbar,
    subscribeCanvas(listener) {
      canvasListeners.add(listener);
      return () => { canvasListeners.delete(listener); };
    },
    dispose() {
      disposed = true;
      canvasListeners.clear();
      dropForwarded();
      inkListeners.clear();
      stopHandwriting?.();
      stopCards?.();
      unsubscribe();
      for (const resolve of waiters) resolve(false);
      waiters = [];
      listeners.clear();
    },
  };
  return controller;
}

/**
 * The canvas side of the Android bridge (32-SS4, Milestone 994 part B; PD-222, PD-233, PD-234). The canvas is a MODE of the editor protocol: the same versioned frames (`bridge.ts`), the same update,
 * acknowledge, snapshot and derived flow as `editor-host.ts`, with `init.mode: 'canvas'` and a `canvas:<itemId>` document instead of a note body. It lives in its own WebView bundle
 * (`apps/mobile/assets/savesphere-canvas`, `build-canvas-webview.mjs`) because the canvas engine and its text editor together would put the note bundle over its size budget.
 *
 * What it assembles, all from parts built and specified in earlier milestones: the `CanvasStore` over a `Y.Doc`, the `CanvasHistory` and `InteractionController`, the framework-free `CanvasView`, the canvas
 * ink tool and the page half of the native wet layer (`canvas-ink-rect` out, `canvas-ink-stroke` in, `canvas-ink-ack` or `canvas-ink-cancel` back), the minimal Tiptap text edit, card previews that are asked of native
 * over the bridge (the page keeps `connect-src 'none'`), and images fetched from native the way the note editor's are. The tool bar is native: it drives the page with `canvas-command` and reads `canvas-state`.
 *
 * It never touches storage or the network: native owns durability and acknowledges each update. A hostile frame is refused by the strict parser; a frame that is not for the canvas mode is ignored.
 */
import * as Y from 'yjs';
import {
  CANVAS_LIMITS,
  CanvasHistory,
  CanvasStore,
  CardPreviewCache,
  InteractionController,
  RemoteUpdateHold,
  cardItemId,
  convertSelectedInk,
  type CanvasRecognizer,
  type CanvasAction,
  type ControllerEvent,
  type HoldClock,
} from '@dude-devtools/savesphere-canvas';
import {
  CanvasView,
  DEFAULT_RENDERERS,
  attachInteraction,
  bindCardCache,
  createCardRenderer,
  createInteractionHost,
  createTextRenderer,
  type CanvasViewOptions,
  type ThemeColors,
} from '@dude-devtools/savesphere-canvas/engine';
import {
  BRIDGE_CANVAS_ZOOM_MAX,
  BRIDGE_CANVAS_ZOOM_MIN,
  BRIDGE_CANVAS_MAX_SELECTION,
  BRIDGE_NOTICE_MAX_CHARS,
  BRIDGE_PROTOCOL_VERSION,
  BRIDGE_STATE_CEILING_BYTES,
  BRIDGE_UPDATE_CEILING_BYTES,
  bytesOf,
  encodeToNative,
  parseToEditor,
  snapshotMessage,
  updateMessage,
  type BridgeCanvasCommand,
  type BridgeCanvasTool,
  type BridgeDerived,
  type BridgeErrorCode,
  type BridgeSaveState,
  type ToEditorMessage,
  type ToNativeMessage,
} from './bridge.js';
import { CanvasBitmapCache, checkDecodedSize, type DecodedBitmap } from './canvas-bitmap-cache.js';
import { createBridgeInkRecognizer } from './bridge-recognizer.js';
import { createBridgeCardPreviewSource, type BridgeCardPreviewSource } from './canvas-card-preview.js';
import { CanvasInkTool } from './canvas-ink/canvas-ink-tool.js';
import { CanvasInkRectReporter, NativeCanvasInkReceiver, type CanvasViewSnapshot, type FrameRequester } from './canvas-ink/native-wet.js';
import { CanvasTextEditing, type TextEditorFactory } from './canvas-text-editing.js';
import { createCanvasTextEditor } from './canvas-text-editor.js';
import { createImageLoader, type ImageLoader } from './image-loader.js';
import { InkToolState } from './ink-authoring/tool-state.js';

const NATIVE_ORIGIN = 'native';

/**
 * What travels beside an update or a snapshot where a note carries its passages and links: nothing. A canvas's passages (its text and its recognized handwriting, PD-232) are derived by the Hub from the
 * document and reach the replica through the feed (Milestone 988), so a second, local derivation would index every word twice and cost a phone one pass over the whole canvas per change. The bridge
 * frames still carry the two arrays (they are required fields of `update` and `snapshot`); they are empty.
 */
export const canvasNoDerived = (): BridgeDerived => ({ passages: [], links: [] });

export interface CanvasHostOptions {
  /** The positioned element the canvas fills (the page's `#canvas`). */
  element: HTMLElement;
  /** Deliver one frame to native (`ReactNativeWebView.postMessage` in the WebView). */
  post: (frame: string) => void;
  /** Delay before local edits are flushed as one merged update. Default 120 ms. */
  flushDelayMs?: number;
  onSaveState?: (state: BridgeSaveState) => void;
  /** The theme colours; read at open and again on `refreshColors()` (default: the page's CSS custom properties). */
  colors?: () => ThemeColors;
  /** The frame callbacks (default: the window's `requestAnimationFrame`). */
  frames?: FrameRequester;
  /** Timers for the remote hold (default: the global ones). */
  holdClock?: HoldClock;
  /** Decode an image URL to a bitmap (default: an `Image` and `createImageBitmap`). A spec injects one. */
  decodeImage?: (url: string) => Promise<DecodedBitmap>;
  /** The Tiptap editor factory (default: the bundled one). A spec injects a fake. */
  textEditor?: TextEditorFactory;
  /** Seams of the image loader (specs). */
  nativeImages?: { createObjectURL?: (blob: Blob) => string; revokeObjectURL?: (url: string) => void; timeoutMs?: number; retryDelaysMs?: readonly number[] };
  /** Renderer seams of the canvas view (a spec in jsdom injects fake surfaces and paths). */
  viewOptions?: Partial<Pick<CanvasViewOptions, 'surfaces' | 'paths' | 'ports'>>;
  /** Timeout of a card preview read, ms (default 8 s). */
  cardTimeoutMs?: number;
  newId?: () => string;
}

/** The last `ink-tool` message native sent (PD-222). */
export type CanvasNativeInkTool = Extract<ToEditorMessage, { type: 'ink-tool' }>;

export interface CanvasHost {
  /** Feed one frame received from native. Never throws. */
  receive(frame: unknown): void;
  /** The open canvas's parts, for the page's diagnostics and the specs; null before `init`. */
  parts(): CanvasHostParts | null;
  /** Flush pending local edits now. */
  flush(): void;
  /** The theme changed: re-read the colours and redraw. */
  refreshColors(): void;
  destroy(): void;
}

export interface CanvasHostParts {
  readonly doc: Y.Doc;
  readonly store: CanvasStore;
  readonly view: CanvasView;
  readonly controller: InteractionController;
  readonly history: CanvasHistory;
  readonly cache: CardPreviewCache;
  readonly editing: CanvasTextEditing;
}

interface OpenCanvas extends CanvasHostParts {
  readonly cards: BridgeCardPreviewSource;
  readonly hold: RemoteUpdateHold;
  readonly bitmaps: CanvasBitmapCache;
  readonly inkTool: CanvasInkTool;
  readonly rect: CanvasInkRectReporter;
  readonly wet: NativeCanvasInkReceiver;
  readonly teardowns: Array<() => void>;
}

/** The theme colours of the page: the CSS custom properties `canvas-webview.css` defines (light, and dark by the system setting). */
export function readPageColors(root: HTMLElement = document.documentElement): ThemeColors {
  const styles = getComputedStyle(root);
  const read = (name: string): string => styles.getPropertyValue(name).trim() || 'CanvasText';
  return { fg: read('--canvas-fg'), muted: read('--canvas-muted'), accent: read('--canvas-accent'), bg: read('--canvas-bg'), surface: read('--canvas-surface'), border: read('--canvas-border') };
}

/** The theme foreground as `#rrggbb`, for an `auto` ink colour (a 2D context needs a parseable colour). */
export function autoInkColor(fg: string, doc: Document = document): string {
  try {
    const ctx = doc.createElement('canvas').getContext('2d');
    if (ctx === null) return '#000000';
    ctx.fillStyle = '#000000';
    ctx.fillStyle = fg;
    const v = String(ctx.fillStyle);
    if (/^#[0-9a-f]{6}$/i.test(v)) return v;
    const m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(v);
    return m ? '#' + [m[1], m[2], m[3]].map(n => Number(n).toString(16).padStart(2, '0')).join('') : '#000000';
  } catch {
    return '#000000';
  }
}

async function decodeImageUrl(url: string): Promise<DecodedBitmap> {
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  await img.decode();
  const verdict = checkDecodedSize(img.naturalWidth, img.naturalHeight);
  if (!verdict.ok) throw new Error(verdict.reason);
  const bitmap = await createImageBitmap(img);
  return { bitmap, width: bitmap.width, height: bitmap.height };
}

const COMMAND_ACTIONS: Readonly<Record<string, CanvasAction>> = {
  undo: { type: 'undo' },
  redo: { type: 'redo' },
  delete: { type: 'delete' },
  duplicate: { type: 'duplicate' },
  fit: { type: 'zoom-fit' },
  'zoom-in': { type: 'zoom-in' },
  'zoom-out': { type: 'zoom-out' },
};
/** The commands that change the document (a read-only canvas refuses them; fit and zoom are only the view). */
const WRITING_COMMANDS: ReadonlySet<BridgeCanvasCommand> = new Set(['undo', 'redo', 'delete', 'duplicate', 'convert-to-text']);

const clamp = (value: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, value));

export function createCanvasHost(options: CanvasHostOptions): CanvasHost {
  const flushDelay = options.flushDelayMs ?? 120;
  const win = options.element.ownerDocument.defaultView as (Window & typeof globalThis) | null;
  const frames: FrameRequester = options.frames ?? {
    request: cb => (win ? win.requestAnimationFrame(() => cb()) : setTimeout(cb, 16)),
    cancel: handle => (win ? win.cancelAnimationFrame(handle as number) : clearTimeout(handle as ReturnType<typeof setTimeout>)),
  };
  const holdClock: HoldClock = options.holdClock ?? { setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms), clearTimeout: handle => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>) };
  const colors = options.colors ?? ((): ThemeColors => readPageColors(options.element.ownerDocument.documentElement));
  const textEditor: TextEditorFactory = options.textEditor ?? (createCanvasTextEditor as unknown as TextEditorFactory);

  let open: OpenCanvas | null = null;
  let seq = 0;
  let pending: Uint8Array[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let readOnly = true;
  /** Set when the merged state went over the ceiling: the canvas stays read-only until it is reopened. */
  let locked = false;
  let lastState = '';
  let stateQueued = false;
  let jumped: string | null = null;
  /** The editor's settings: the tool state outlives one open canvas (the palette sets it before the canvas opens, and a reopened canvas keeps it). */
  const inkToolState = new InkToolState();
  /** ML Kit lives in native code; nothing is asked of it until the owner presses "Convert to text". */
  const recognizer = createBridgeInkRecognizer({ post: options.post });
  let converting: AbortController | null = null;

  const send = (message: ToNativeMessage): void => {
    const encoded = encodeToNative(message);
    if (encoded.ok) options.post(encoded.frame);
    else if (message.type !== 'error') fail('malformed-frame', `could not encode ${message.type}: ${encoded.detail}`);
  };
  const fail = (code: BridgeErrorCode, message: string): void => {
    const encoded = encodeToNative({ type: 'error', code, message: message.slice(0, 512) });
    if (encoded.ok) options.post(encoded.frame);
  };
  /** Images (`image` elements) come from native: one request per SHA-256, two at a time. */
  const imageLoader: ImageLoader = createImageLoader({ request: message => send(message), ...(options.nativeImages ?? {}) });
  const writable = (): boolean => !readOnly && !locked;

  // ------------------------------------------------------------------------------------------------ the update flow (as the note host's)

  const emit = (update: Uint8Array): void => {
    if (update.byteLength > BRIDGE_UPDATE_CEILING_BYTES) return fail('update-too-large', `an update of ${update.byteLength} bytes is over the ${BRIDGE_UPDATE_CEILING_BYTES}-byte ceiling`);
    if (!open) return;
    send(updateMessage(++seq, update, canvasNoDerived()));
  };

  const flush = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    const batch = pending;
    pending = [];
    if (!batch.length) return;
    const merged = batch.length === 1 ? batch[0]! : Y.mergeUpdates(batch);
    // A merged batch over the frame ceiling falls back to the transactions it was made of.
    if (merged.byteLength <= BRIDGE_UPDATE_CEILING_BYTES) emit(merged);
    else for (const update of batch) emit(update);
  };

  // ------------------------------------------------------------------------------------------------ the state native shows

  const stateMessage = (): Extract<ToNativeMessage, { type: 'canvas-state' }> | null => {
    if (!open) return null;
    const tool = open.controller.tool;
    const known: readonly string[] = ['select', 'hand', 'rectangle', 'ellipse', 'diamond', 'triangle', 'line', 'connector', 'frame', 'text', 'ink'];
    return {
      type: 'canvas-state',
      tool: (known.includes(tool) ? tool : 'select') as BridgeCanvasTool,
      canUndo: open.history.canUndo,
      canRedo: open.history.canRedo,
      selection: Math.min(BRIDGE_CANVAS_MAX_SELECTION, open.controller.selection.size),
      zoom: Math.round(clamp(open.view.camera.zoom, BRIDGE_CANVAS_ZOOM_MIN, BRIDGE_CANVAS_ZOOM_MAX) * 1000) / 1000,
    };
  };
  /** Report the tool, history, selection and zoom when any changed; at most once a microtask. */
  const queueState = (): void => {
    if (stateQueued) return;
    stateQueued = true;
    queueMicrotask(() => {
      stateQueued = false;
      const message = stateMessage();
      if (!message) return;
      const key = JSON.stringify(message);
      if (key === lastState) return;
      lastState = key;
      send(message);
    });
  };

  // ------------------------------------------------------------------------------------------------ the open canvas

  /** The canvas view as the page knows it, for the wet layer: its rect in CSS pixels relative to the visual viewport, the camera, and the pixel ratio (device ratio times page zoom). */
  const viewSnapshot = (): CanvasViewSnapshot | null => {
    if (!open || !win) return null;
    const el = open.view.element;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    const vv = win.visualViewport;
    const dpr = win.devicePixelRatio > 0 ? win.devicePixelRatio : 1;
    const zoom = vv && vv.scale > 0 ? vv.scale : 1;
    const cam = open.view.camera;
    return { left: r.left - (vv?.offsetLeft ?? 0), top: r.top - (vv?.offsetTop ?? 0), width: r.width, height: r.height, pixelRatio: dpr * zoom, tx: cam.tx, ty: cam.ty, zoom: cam.zoom };
  };

  const teardown = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    pending = [];
    converting?.abort();
    converting = null;
    const was = open;
    open = null;
    if (was) {
      was.editing.dispose();
      for (const t of was.teardowns.splice(0)) t();
      was.rect.destroy();
      was.inkTool.destroy();
      was.hold.dispose();
      was.cards.dispose();
      was.cache.dispose();
      was.bitmaps.destroy();
      was.view.destroy();
      was.controller.dispose();
      was.history.dispose();
      was.store.dispose();
      was.doc.destroy();
    }
    imageLoader.reset();
    seq = 0;
    locked = false;
    lastState = '';
    jumped = null;
    options.element.removeAttribute('data-item-id');
  };

  const openCanvas = (itemId: string, isReadOnly: boolean, stateBase64: string): void => {
    teardown();
    const doc = new Y.Doc();
    try {
      if (stateBase64) Y.applyUpdate(doc, bytesOf(stateBase64), NATIVE_ORIGIN);
    } catch (error) {
      doc.destroy();
      return fail('init-failed', error instanceof Error ? error.message : 'the state could not be applied');
    }
    const size = Y.encodeStateAsUpdate(doc).byteLength;
    if (size > Math.min(BRIDGE_STATE_CEILING_BYTES, CANVAS_LIMITS.maxDocBytes)) {
      doc.destroy();
      return fail('doc-too-large', `a state of ${size} bytes is over the ${CANVAS_LIMITS.maxDocBytes}-byte ceiling`);
    }
    readOnly = isReadOnly;
    const store = new CanvasStore(doc);
    const teardowns: Array<() => void> = [];
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === NATIVE_ORIGIN) return;
      pending.push(update);
      if (!timer) timer = setTimeout(flush, flushDelay);
    });

    // Item cards: previews are asked of native by item ID and answered from the replica; nothing is read from the canvas document.
    const cards = createBridgeCardPreviewSource({ send: message => (send(message), true), ...(options.cardTimeoutMs === undefined ? {} : { timeoutMs: options.cardTimeoutMs }) });
    const cache = new CardPreviewCache(cards);
    // Images: bytes from native by SHA-256, decoded to bitmaps for the painter.
    const bitmaps = new CanvasBitmapCache({
      resolveUrl: sha => imageLoader.resolve(sha),
      decode: options.decodeImage ?? decodeImageUrl,
      onChange: sha => current?.view.invalidateImages(sha),
    });
    const hold = new RemoteUpdateHold({
      clock: holdClock,
      apply: (update, origin) => {
        Y.applyUpdate(doc, update, origin);
      },
    });

    let current: OpenCanvas | null = null;
    const view = new CanvasView({
      store,
      colors,
      images: sha => bitmaps.resolve(sha),
      // One finger pans unless the ink or a drawing tool is in use (the controller sees the touch first for those)
      oneFingerPan: () => true,
      domRenderers: {
        ...DEFAULT_RENDERERS,
        text: createTextRenderer({ isEditing: id => current?.editing.isEditing(id) ?? false, onUnmount: id => queueMicrotask(() => current?.editing.nodeGone(id)) }),
        card: createCardRenderer({
          cache,
          open: targetItemId => send({ type: 'open-link', targetItemId }),
        }),
      },
      ...(options.viewOptions ?? {}),
    });
    teardowns.push(bindCardCache(store, cache, ids => view.markDomDirty(ids)));
    view.mount(options.element);
    const history = new CanvasHistory(store);
    const controller = new InteractionController({
      host: createInteractionHost(view),
      history,
      newId: options.newId ?? (() => globalThis.crypto.randomUUID()),
      canWrite: writable,
    });
    teardowns.push(attachInteraction(view, controller));

    const editing = new CanvasTextEditing({
      store,
      controller,
      hold,
      canWrite: writable,
      view: {
        acquireNode: id => {
          let node = view.domNode(id);
          const b = view.index.boundsOf(id);
          if (!b) return undefined;
          if (!node) {
            const zoom = Math.min(4, Math.max(view.camera.zoom, 120 / Math.max(1, b.x1 - b.x0)));
            const [cx, cy] = view.worldToScreen((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2);
            view.zoomTo(zoom, cx, cy);
          }
          view.reveal(b);
          view.renderFrame();
          node = view.domNode(id);
          return node;
        },
        markDomDirty: ids => view.markDomDirty(ids),
        focusCanvas: () => view.element?.focus({ preventScroll: true }),
        invalidateOverlay: () => view.invalidateOverlay(),
      },
      loadEditor: async () => textEditor,
    });

    const inkTool = new CanvasInkTool({
      container: view.element!,
      toolState: inkToolState,
      history,
      camera: () => view.camera,
      autoColor: () => autoInkColor(colors().fg, options.element.ownerDocument),
      accentColor: () => colors().accent,
      isPainted: () => !view.hasPendingTiles,
      requestDraw: () => view.requestRender(),
      onNotice: notice => send({ type: 'error', code: 'apply-failed', message: notice.text }),
      pixelRatio: () => view.pixelRatio,
      zIndex: '4',
    });
    controller.registerTool(inkTool);

    // The wet layer is native: the page reports where the canvas is and takes the finished strokes.
    const rect = new CanvasInkRectReporter({
      view: viewSnapshot,
      isActive: () => writable() && controller.tool === inkTool.id,
      report: message => send(message),
      frames,
    });
    const wet = new NativeCanvasInkReceiver({ tool: inkTool, host: () => controller, view: viewSnapshot, send, frames, isPainted: () => !view.hasPendingTiles });

    current = { doc, store, view, controller, history, cache, editing, cards, hold, bitmaps, inkTool, rect, wet, teardowns };
    open = current;

    const onController = (e: ControllerEvent): void => {
      switch (e.type) {
        case 'tool':
        case 'selection':
          rect.notify();
          queueState();
          return;
        case 'edit':
          void editing.start(e.id, e.created);
          return;
        case 'open-card': {
          // only a card whose item is there opens: a deleted, trashed, locked or unreachable one has nothing to open
          const el = store.get(e.id);
          const itemIdOfCard = el === undefined ? undefined : cardItemId(el);
          if (el !== undefined && itemIdOfCard !== undefined && cache.peekCard(el).state === 'ready') send({ type: 'open-link', targetItemId: itemIdOfCard });
          return;
        }
        case 'notice':
          // a limit or a refusal: native shows it as its own notice
          send({ type: 'error', code: 'apply-failed', message: e.text });
          return;
        default:
          return;
      }
    };
    teardowns.push(
      controller.onEvent(onController),
      history.onChange(() => queueState()),
      view.onCameraChange(() => {
        rect.notify();
        queueState();
      }),
      store.onChange(change => {
        const editingId = editing.editingId;
        if (editingId && change.removed.includes(editingId)) editing.elementRemoved(editingId);
      }),
    );
    // The wet layer's rect follows the page's own layout and zoom
    if (win) {
      const listen = (target: EventTarget | null | undefined, type: string): void => {
        if (!target) return;
        const handler = (): void => rect.notify();
        target.addEventListener(type, handler, { passive: true });
        teardowns.push(() => target.removeEventListener(type, handler));
      };
      listen(win, 'resize');
      listen(win, 'orientationchange');
      listen(win.visualViewport, 'resize');
      listen(win.visualViewport, 'scroll');
    }
    options.element.dataset.itemId = itemId;
    // The first time the document has been applied, show all of it; the palette's ink state may have arrived first
    // (a view with no size yet is fitted at the first frame that has one, for up to 60 frames)
    let waited = 0;
    const fitWhenSized = (): void => {
      if (open !== current) return;
      if (view.viewSize.width <= 0 || view.viewSize.height <= 0) {
        if (++waited < 60) frames.request(fitWhenSized);
        return;
      }
      view.fit();
      rect.notify();
      queueState();
    };
    frames.request(fitWhenSized);
    queueState();
  };

  const jumpTo = (elementId: string): void => {
    if (!open || jumped === elementId) return;
    const bounds = open.store.bounds(elementId);
    if (bounds === undefined) return; // the element is gone: the canvas stays where it is
    jumped = elementId;
    open.view.fitBounds(bounds, { padding: 96, maxZoom: 1.5 });
    open.controller.select([elementId]);
  };

  /** Applies bytes native sent (no echo, unless the hold keeps them for a composing text edit). Returns false, after reporting it, when one could not be applied. */
  const applyRemote = (updates: readonly string[]): boolean => {
    if (!open) {
      fail('apply-failed', 'a remote update arrived before init');
      return false;
    }
    for (const text of updates) {
      try {
        const bytes = bytesOf(text);
        if (open.hold.offer(bytes, NATIVE_ORIGIN)) continue;
        Y.applyUpdate(open.doc, bytes, NATIVE_ORIGIN);
      } catch (error) {
        fail('apply-failed', error instanceof Error ? error.message : 'the update could not be applied');
        return false;
      }
    }
    return true;
  };

  const setReadOnly = (value: boolean): void => {
    readOnly = value;
    if (!open) return;
    if (!writable()) {
      converting?.abort();
      open.editing.end({ focusCanvas: false });
      if (open.controller.tool !== 'select' && open.controller.tool !== 'hand') open.controller.setTool('select');
    }
    open.rect.notify();
    open.view.invalidateOverlay();
    queueState();
  };

  const applyInkTool = (message: CanvasNativeInkTool): void => {
    inkToolState.setTool(message.tool);
    // The palette is the proof that a pen is in play
    if (message.active) inkToolState.setPenDetected(true);
    if (message.tool === 'pen' || message.tool === 'highlighter') {
      if (message.tool === 'pen') inkToolState.setBrush('pen', message.brush);
      inkToolState.setSize(message.tool, message.size);
      inkToolState.setColor(message.tool, message.color);
    }
    open?.rect.notify();
  };

  /** "Convert to text" for the selected ink: a text element beside it in one undo step; the ink stays. A full canvas (10,000 elements) refuses and nothing changes. */
  const convertInk = async (): Promise<void> => {
    const current = open;
    if (!current || converting || !writable()) return;
    const abort = new AbortController();
    converting = abort;
    try {
      const result = await convertSelectedInk(current.store, current.history, {
        ids: [...current.controller.selection.list()], recognizer: recognizer as CanvasRecognizer, newId: options.newId ?? (() => globalThis.crypto.randomUUID()), signal: abort.signal,
      });
      if (open !== current) return;
      if (result.ok) current.controller.select([result.textId]);
      send({ type: 'notice', message: (result.ok ? 'Converted the ink to text. The ink was kept.' : result.message).slice(0, BRIDGE_NOTICE_MAX_CHARS) });
    } finally {
      if (converting === abort) converting = null;
    }
  };

  const runCommand = (command: BridgeCanvasCommand): void => {
    if (!open) return;
    if (WRITING_COMMANDS.has(command) && !writable()) return;
    if (command === 'convert-to-text') return void convertInk();
    if (command.startsWith('tool-')) {
      open.controller.setTool(command.slice('tool-'.length));
      return;
    }
    const action = COMMAND_ACTIONS[command];
    if (action) open.controller.run(action);
    queueState();
  };

  return {
    receive(frame) {
      const parsed = parseToEditor(frame);
      if (!parsed.ok) return fail(parsed.reason === 'unsupported-version' ? 'unsupported-version' : 'malformed-frame', parsed.detail);
      const message = parsed.message;
      switch (message.type) {
        case 'init':
          // This page edits canvases only: a note's `init` (no mode, or `note`) belongs to the note editor's page
          if (message.mode !== 'canvas') return fail('init-failed', 'this page opens canvases; the note editor has its own page');
          return openCanvas(message.itemId, message.readOnly, message.stateBase64);
        case 'remote-update':
          applyRemote([message.updateBase64]);
          return;
        case 'remote-updates':
        case 'remote-state': {
          if (!applyRemote(message.type === 'remote-updates' ? message.updates : [message.stateBase64])) return;
          // A batch or a rebase can push the merged state over the ceiling: refuse further edits and say why.
          const size = Y.encodeStateAsUpdate(open!.doc).byteLength;
          if (size > Math.min(BRIDGE_STATE_CEILING_BYTES, CANVAS_LIMITS.maxDocBytes)) {
            locked = true;
            setReadOnly(true);
            fail('doc-too-large', `a state of ${size} bytes is over the ${CANVAS_LIMITS.maxDocBytes}-byte ceiling`);
          }
          return;
        }
        case 'set-read-only':
          return setReadOnly(message.readOnly);
        case 'canvas-command':
          return runCommand(message.command);
        case 'ink-tool':
          return applyInkTool(message);
        case 'canvas-ink-stroke':
          if (!open) return send({ type: 'canvas-ink-cancel', strokeId: message.strokeId, reason: 'missing-block' });
          open.wet.receive(message);
          return;
        case 'card-preview-response':
          open?.cards.receive(message);
          return;
        case 'image-data':
        case 'image-error':
          imageLoader.receive(message);
          return;
        case 'scroll-to-block':
          return jumpTo(message.blockId);
        case 'request-snapshot':
          if (!open) return;
          flush();
          return send(snapshotMessage(Y.encodeStateAsUpdate(open.doc), canvasNoDerived()));
        case 'save-state':
          options.onSaveState?.(message.state);
          return;
        case 'recognize-result':
        case 'recognizer-status':
          recognizer.receive(message);
          return;
        default:
          // Everything else is the note editor's (ink blocks, images in a note) or an acknowledgement: nothing to do here
          return;
      }
    },
    parts: () => open,
    flush,
    refreshColors() {
      open?.view.refreshColors();
    },
    destroy() {
      teardown();
      recognizer.dispose();
      imageLoader.destroy();
    },
  };
}

/** The first frame a freshly loaded canvas page posts, so native knows it may send `init`. */
export function canvasReadyFrame(): string {
  const encoded = encodeToNative({ type: 'ready', protocol: BRIDGE_PROTOCOL_VERSION });
  if (!encoded.ok) throw new Error(encoded.detail);
  return encoded.frame;
}

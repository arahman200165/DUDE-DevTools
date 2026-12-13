import { Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import {
  CLIPBOARD_MIME,
  CanvasError,
  CanvasHistory,
  addCards,
  cardItemId,
  InteractionController,
  canvasErrorMessage,
  canvasSnapshot,
  convertSelectedInk,
  type CanvasRecognizer,
  type ControllerEvent,
  type DrawStyle,
  type SnapSettings,
  type ToolId,
} from '@dude-devtools/savesphere-canvas';
import { CanvasView, DEFAULT_RENDERERS, attachInteraction, bindCardCache, createCardRenderer, createInteractionHost, createTextRenderer, type ThemeColors } from '@dude-devtools/savesphere-canvas/engine';
import type { CanvasInkTool, InkToolSettings, InkToolState } from '@dude-devtools/savesphere-editor/canvas-ink';
import { IMAGE_FILE_ACCEPT, IMAGE_HEADER_BYTES, sniffImageHeader } from '@dude-devtools/savesphere/image-file';
import { saveStateLabel } from '@dude-devtools/savesphere/save-state';
import { AppearanceService } from '../../../core/appearance/appearance.service';
import { CanvasCardAdderRegistry } from '../../../core/savesphere/canvas/canvas-card-adder';
import { ITEM_DRAG_MIME, decodeItemDrag, isItemDrag } from '../../../core/savesphere/canvas/card-drag';
import { SaveSphereCanvasCards, type CardPreviewSession } from '../../../core/savesphere/canvas/savesphere-canvas-cards.service';
import {
  EXPORT_IMAGE_LIMITS,
  buildCanvasPngRequest,
  buildCanvasSvg,
  bytesToBase64,
  canvasExportFileName,
  collectImageDataUris,
  exportImageShas,
  exportTargetOf,
  rasterizeCanvasPng,
  type CanvasExportFormat,
  type CanvasExportInputs,
  type CanvasExportTarget,
} from '../../../core/savesphere/canvas/canvas-export';
import { SaveSphereCanvasSession, canvasConnectionNotice } from '../../../core/savesphere/canvas/savesphere-canvas-session';
import { downloadFile } from '../../../shared/utils/download-file';
import { SaveSphereNavigator } from '../../../core/savesphere/savesphere-navigator';
import { SAVESPHERE } from '../../../core/savesphere/savesphere.token';
import { SaveSphereItemPicker } from '../savesphere-item-picker/savesphere-item-picker';
import { SAVESPHERE_INK_RECOGNIZER } from '../../../core/savesphere/savesphere-ink-recognizer.token';
import { SaveSphereImages } from '../../../core/savesphere/savesphere-images.service';
import type { ImageUrlCache } from '../../../core/savesphere/savesphere-image-cache';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import type { SaveSphereDocConnection } from '../../../core/savesphere/doc-session';
import { SAVESPHERE_DOC_TRANSPORT } from '../../../core/savesphere/savesphere-doc.token';
import { SaveSphereInkSettings } from '../../../core/savesphere/savesphere-ink-settings.service';
import { createInkToolState } from '../editor/ink-tool-state.factory';
import { CanvasBitmapCache, checkDecodedSize, imageFilesFrom, placedSizeFor, placementFor, transferHasText, type DecodedBitmap } from './canvas-image-intake';
import { CanvasTextEditing, type TextEditorFactory } from '@dude-devtools/savesphere-editor/canvas-text-editing';
import { GRID_SIZE, NOTICE_MS, buildToolbar, convertHintFor, flatButtons, modeView, nextStop, resolveStop, shortcutGroups, type InkSubTool, type ToolbarButton } from './savesphere-canvas-toolbar';

/** The design tokens the canvas draws with, read from the document root (each is a CSS custom property of the active theme). A missing token falls back to the system text colour, never a literal. */
const TOKENS = { fg: '--color-text', muted: '--color-text-muted', accent: '--color-accent', bg: '--color-bg', surface: '--color-panel-elevated', border: '--color-border' } as const;

export function readCanvasColors(root: HTMLElement = document.documentElement): ThemeColors {
  const styles = getComputedStyle(root);
  const read = (name: string): string => styles.getPropertyValue(name).trim() || 'CanvasText';
  return { fg: read(TOKENS.fg), muted: read(TOKENS.muted), accent: read(TOKENS.accent), bg: read(TOKENS.bg), surface: read(TOKENS.surface), border: read(TOKENS.border) };
}

let nextInstance = 0;

/** The theme foreground as `#rrggbb`, for the wet stroke (an `auto` ink colour follows the theme, and the 2D context needs a parseable colour: a token may be `oklch()`). */
export function inkAutoColor(fg: string, doc: Document = document): string {
  try {
    const ctx = doc.createElement('canvas').getContext('2d');
    if (ctx === null) return '#000000';
    ctx.fillStyle = '#000000';
    ctx.fillStyle = fg;
    const v = String(ctx.fillStyle);
    if (/^#[0-9a-f]{6}$/i.test(v)) return v;
    const m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(v);
    return m ? '#' + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('') : '#000000';
  } catch {
    return '#000000';
  }
}

/** Decode an image URL to a bitmap with its EXIF orientation applied, checking the decoded size before the bitmap is made. */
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

/** The oriented pixel size of an image file (a rotated photo reports its upright size), from a decode, else from the header. */
async function naturalSizeOf(file: File): Promise<{ width: number; height: number } | null> {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    const header = sniffImageHeader(new Uint8Array(await file.slice(0, IMAGE_HEADER_BYTES).arrayBuffer()));
    return header ? { width: header.width, height: header.height } : null;
  }
}

const isEditableTarget = (t: EventTarget | null): boolean => !!(t as Element | null)?.closest?.('[contenteditable=""], [contenteditable="true"], input, textarea, select');

/**
 * The canvas of a SaveSphere canvas item (32-SS4, Milestone 991, PD-233): a toolbar over the framework-free `CanvasView` of `@dude-devtools/savesphere-canvas/engine`, with the interaction controller of part B. It
 * opens the item's `canvas:<id>` document over the Hub document socket, renders what arrives, and, while the Hub link is live and the item is not in the trash, lets the owner select, move, resize and rotate
 * elements, draw shapes, connectors and frames, write text (a minimal Tiptap editor is loaded and mounted ONLY while one text element is edited), undo and redo, copy and paste between canvases, and do all of it
 * from the keyboard (Tab walks the elements in stacking order, an offscreen listbox and a live region say where focus is). Otherwise the canvas is view only: pan, zoom and select, no control that writes.
 * The engine loads lazily with this component, so it is its own chunk; Tiptap is a further lazy chunk. The canvas redraws in the active theme when `AppearanceService.revision()` ticks; nothing is animated,
 * and a fling after a pan is off when the app's motion setting is Reduce.
 */
@Component({
  selector: 'app-savesphere-canvas-view',
  imports: [SaveSphereItemPicker],
  templateUrl: './savesphere-canvas-view.html',
})
export class SaveSphereCanvasViewComponent {
  readonly itemId = input.required<string>();
  /** The item is in the trash: the canvas is view only. */
  readonly trashed = input(false);
  /** The item's title: the name of an exported file is made from it (sanitised). */
  readonly title = input('');
  /** A search result's jump (Milestone 994): the element to centre and select once the canvas has its state. Already read strictly by the page (`canvasJumpFromQuery`); never text. */
  readonly jumpTo = input<string | null>(null);

  private readonly transport = inject(SAVESPHERE_DOC_TRANSPORT);
  private readonly appearance = inject(AppearanceService);
  private readonly inkSettings = inject(SaveSphereInkSettings);
  private readonly images = inject(SaveSphereImages);
  private readonly inkRecognizer = inject(SAVESPHERE_INK_RECOGNIZER);
  private readonly injector = inject(Injector);
  private readonly cards = inject(SaveSphereCanvasCards);
  private readonly adders = inject(CanvasCardAdderRegistry);
  private readonly navigator = inject(SaveSphereNavigator);
  private readonly port = inject(SAVESPHERE);
  private readonly host = viewChild<ElementRef<HTMLElement>>('host');
  private readonly toolbar = viewChild<ElementRef<HTMLElement>>('toolbar');
  private readonly fileInput = viewChild<ElementRef<HTMLInputElement>>('fileInput');
  private readonly picker = viewChild<ElementRef<HTMLElement>>('picker');
  protected readonly imageAccept = IMAGE_FILE_ACCEPT;

  private readonly instance = nextInstance++;
  protected readonly listId = `savesphere-canvas-a11y-${this.instance}`;
  protected readonly hintId = `savesphere-canvas-hint-${this.instance}`;
  protected readonly optionId = (id: string): string => `savesphere-canvas-el-${this.instance}-${id}`;

  private session: SaveSphereCanvasSession | null = null;
  private view: CanvasView | null = null;
  private controller: InteractionController | null = null;
  private history: CanvasHistory | null = null;
  private editing: CanvasTextEditing | null = null;
  private inkTool: CanvasInkTool | null = null;
  private inkState: InkToolState | null = null;
  private urlCache: ImageUrlCache | null = null;
  private cardSession: CardPreviewSession | null = null;
  private bitmaps: CanvasBitmapCache | null = null;
  private convertAbort: AbortController | null = null;
  private teardowns: (() => void)[] = [];
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPointer: { x: number; y: number } | null = null;
  private a11yQueued = false;

  protected readonly zoomPercent = signal(100);
  protected readonly started = signal(false);
  protected readonly elementCount = signal(0);
  private readonly connectionState = signal<SaveSphereDocConnection | null>(null);
  private readonly writableState = signal(false);
  private readonly blockedState = signal(false);
  protected readonly tool = signal<ToolId>('select');
  protected readonly style = signal<DrawStyle>({ stroke: 'fg', fill: null, sw: 2 });
  protected readonly snap = signal<SnapSettings>({ elements: true, grid: 0 });
  protected readonly selectionCount = signal(0);
  protected readonly canUndo = signal(false);
  protected readonly canRedo = signal(false);
  protected readonly helpOpen = signal(false);
  protected readonly announcement = signal('');
  protected readonly noticeText = signal<string | null>(null);
  protected readonly editingId = signal<string | null>(null);
  protected readonly remoteHeld = signal(0);
  protected readonly saveText = signal('');
  /** The ink tool state of this canvas (the shared `InkToolState`), as a snapshot signal the toolbar reads. */
  protected readonly inkSnapshot = signal<InkToolSettings | null>(null);
  /** How many ink elements the selection holds (Convert to text needs at least one). */
  protected readonly selectionInk = signal(0);
  protected readonly replaceInk = signal(false);
  protected readonly converting = signal(false);
  /** The handwriting engine's state on this device: none (the Hub web and the PWA have no engine), or what `available()` last said. */
  protected readonly engineState = signal<'none' | 'checking' | 'ready' | 'not-ready'>(this.inkRecognizer === null ? 'none' : 'checking');
  protected readonly imagesBusy = signal(0);
  /** The "Add item card" picker is open (Milestone 993). */
  protected readonly pickerOpen = signal(false);
  protected readonly a11yItems = signal<readonly { id: string; label: string; position: number }[]>([]);
  protected readonly a11yTotal = signal(0);
  protected readonly activeDescendant = signal<string | null>(null);
  protected readonly activeStop = signal<string | null>(null);
  protected readonly shortcuts = shortcutGroups();
  /** What the export buttons act on: the one selected frame, else the whole canvas (Milestone 994). */
  protected readonly exportTarget = signal<CanvasExportTarget>({ frameId: null, frameTitle: null });
  protected readonly exporting = signal<CanvasExportFormat | null>(null);
  private jumpedTo: string | null = null;

  /** The canvas may be changed: the Hub link is live, nothing the Hub refused is waiting, and the item is not in the trash. */
  protected readonly writable = computed(() => this.writableState() && !this.trashed());
  protected readonly mode = computed(() => modeView(this.writable(), this.writable() ? null : this.trashed() ? 'trashed' : this.blockedState() ? 'blocked' : this.connectionState() === 'live' ? 'access' : 'offline'));
  protected readonly toolbarGroups = computed(() =>
    buildToolbar({
      writable: this.writable(),
      started: this.started(),
      tool: this.tool(),
      style: this.style(),
      snap: this.snap(),
      hasSelection: this.selectionCount() > 0,
      canUndo: this.canUndo(),
      canRedo: this.canRedo(),
      finger: this.inkSettings.drawWithFingerOrMouse(),
      zoomPercent: this.zoomPercent(),
      canAddImage: this.images.canAdd && this.imagesBusy() === 0,
      canAddCard: this.writable(),
      ...this.inkToolbarState(),
    }),
  );
  protected readonly stop = computed(() => resolveStop(this.toolbarGroups(), this.activeStop()));
  protected readonly notice = computed(() => {
    const c = this.connectionState();
    return c === null || c === 'live' ? null : canvasConnectionNotice(c);
  });
  protected readonly empty = computed(() => this.started() && this.elementCount() === 0 && this.connectionState() === 'live');

  constructor() {
    afterNextRender(() => this.start(), { injector: this.injector });
    // A theme change re-reads the tokens: the tiles are redrawn and the DOM nodes restyled.
    effect(() => {
      this.appearance.revision();
      untracked(() => this.view?.refreshColors());
    });
    // Losing write access (the Hub link dropped, the item was trashed) ends whatever write was in flight; one finger pans unless the device edits with a finger.
    effect(() => {
      const writable = this.writable();
      const finger = this.inkSettings.drawWithFingerOrMouse();
      untracked(() => {
        void writable;
        void finger;
        if (this.view) this.view.setOneFingerPan(this.oneFingerPan);
        if (!writable) {
          this.controller?.cancelGesture();
          this.editing?.end({ focusCanvas: false });
          if (this.controller && this.controller.tool !== 'select' && this.controller.tool !== 'hand') this.controller.setTool('select');
        }
        this.view?.invalidateOverlay();
      });
    });
    // A new jump (the same canvas opened from another search result) is applied once the canvas has its state
    effect(() => {
      this.jumpTo();
      untracked(() => {
        if (this.session?.synced()) this.applyJump();
      });
    });
    inject(DestroyRef).onDestroy(() => this.teardown());
  }

  /**
   * One finger pans unless this device edits with a finger or mouse (PD-221) -- and never while the Ink tool is current and a pen is down or hovering: a touch then is a palm, which neither pans nor
   * draws (the ink tool drops it). Two fingers always pan and pinch, whatever this says.
   */
  private readonly oneFingerPan = (): boolean => {
    if (!this.writable()) return true;
    if (this.inkSettings.drawWithFingerOrMouse()) return false;
    return !(this.tool() === 'ink' && (this.inkState?.penTracker.isActive() ?? false));
  };

  private inkToolbarState(): { ink?: NonNullable<Parameters<typeof buildToolbar>[0]['ink']> } {
    const snap = this.inkSnapshot();
    if (snap === null) return {};
    const sub = snap.tool as InkSubTool;
    const brush = sub === 'pen' || sub === 'highlighter' ? snap[sub] : null;
    const widthIndex = brush === null ? -1 : (this.inkState?.widthIndex(sub as 'pen' | 'highlighter') ?? -1);
    return {
      ink: {
        tool: sub,
        widthIndex,
        color: brush?.color ?? 'auto',
        shapeSnapping: snap.shapeSnapping,
        hasInkSelection: this.selectionInk() > 0,
        convert: convertHintFor({ writable: this.writable(), inkSelected: this.selectionInk(), converting: this.converting(), engine: this.engineState() }),
        replace: this.replaceInk(),
      },
    };
  }

  private start(): void {
    const host = this.host()?.nativeElement;
    if (host === undefined) return;
    const session = new SaveSphereCanvasSession({ itemId: this.itemId(), transport: this.transport });
    this.session = session;
    // Images: attachments of this canvas item by SHA-256, as object URLs for this session, decoded to bitmaps for the painter (Milestone 992)
    const urlCache = this.images.createUrlCache(this.itemId());
    this.urlCache = urlCache;
    const bitmaps = new CanvasBitmapCache({
      resolveUrl: (sha) => urlCache.resolve(sha),
      decode: decodeImageUrl,
      onChange: (sha) => this.view?.invalidateImages(sha),
    });
    this.bitmaps = bitmaps;
    // Item cards (Milestone 993): previews from a per-session bounded cache, never from the canvas document
    const cardSession = this.cards.createSession();
    this.cardSession = cardSession;
    const view = new CanvasView({
      store: session.store,
      colors: () => readCanvasColors(),
      images: (sha) => bitmaps.resolve(sha),
      oneFingerPan: this.oneFingerPan,
      domRenderers: {
        ...DEFAULT_RENDERERS,
        text: createTextRenderer({ isEditing: (id) => this.editing?.isEditing(id) ?? false, onUnmount: (id) => queueMicrotask(() => this.editing?.nodeGone(id)) }),
        card: createCardRenderer({
          cache: cardSession.cache,
          open: (itemId) => void this.navigator.openItem(itemId),
          restore: (itemId) => this.restoreCardItem(itemId),
          thumbnail: (ref) => cardSession.thumbnail(ref),
        }),
      },
      ports: { prefersReducedMotion: () => document.documentElement.getAttribute('data-motion') === 'reduce' },
    });
    this.view = view;
    this.teardowns.push(bindCardCache(session.store, cardSession.cache, (ids) => view.markDomDirty(ids)));
    // The palette offers "Add item card to canvas" only while this canvas is on screen and can be written
    let unregister: (() => void) | null = null;
    const registration = effect(
      () => {
        const writable = this.writable();
        untracked(() => {
          unregister?.();
          unregister = writable ? this.adders.register({ openPicker: () => this.openPicker() }) : null;
        });
      },
      { injector: this.injector },
    );
    this.teardowns.push(() => {
      registration.destroy();
      unregister?.();
    });
    view.mount(host);
    const history = new CanvasHistory(session.store);
    this.history = history;
    const controller = new InteractionController({
      host: createInteractionHost(view),
      history,
      newId: () => globalThis.crypto.randomUUID(),
      canWrite: () => this.writable(),
    });
    this.controller = controller;
    this.teardowns.push(attachInteraction(view, controller));
    void this.startInk(view, controller, history);
    this.editing = new CanvasTextEditing({
      store: session.store,
      controller,
      hold: session.hold,
      canWrite: () => this.writable(),
      view: {
        acquireNode: (id) => this.acquireNode(id),
        markDomDirty: (ids) => view.markDomDirty(ids),
        focusCanvas: () => view.element?.focus({ preventScroll: true }),
        invalidateOverlay: () => view.invalidateOverlay(),
      },
      loadEditor: async (): Promise<TextEditorFactory> => (await import('@dude-devtools/savesphere-editor/canvas-text-editor')).createCanvasTextEditor,
      onChange: (id) => this.editingId.set(id),
      onError: () => this.showNotice('The text editor could not be loaded. Check your connection, then try again.', false),
    });

    // Accessibility: the canvas is one focus stop; an offscreen listbox names the elements and `aria-activedescendant` follows the focused one.
    const root = view.element!;
    root.setAttribute('role', 'application');
    root.setAttribute('aria-roledescription', 'canvas');
    root.setAttribute('aria-describedby', this.hintId);
    root.setAttribute('aria-owns', this.listId);
    effect(() => root.setAttribute('aria-label', this.mode().label), { injector: this.injector });

    this.teardowns.push(
      view.onCameraChange((cam) => this.zoomPercent.set(Math.round(cam.zoom * 100))),
      history.onChange((c) => {
        this.canUndo.set(c.canUndo);
        this.canRedo.set(c.canRedo);
      }),
      controller.onEvent((e) => this.onControllerEvent(e)),
      session.store.onChange((c) => {
        this.elementCount.set(session.store.size);
        const editingId = this.editing?.editingId;
        if (editingId && c.removed.includes(editingId)) this.editing?.elementRemoved(editingId);
        this.queueA11y();
      }),
      this.listen(root, 'copy', (e) => this.onCopy(e as ClipboardEvent, false)),
      this.listen(root, 'cut', (e) => this.onCopy(e as ClipboardEvent, true)),
      this.listen(root, 'paste', (e) => this.onPaste(e as ClipboardEvent)),
      this.listen(host, 'pointermove', (e) => {
        const r = host.getBoundingClientRect();
        this.lastPointer = { x: (e as PointerEvent).clientX - r.left, y: (e as PointerEvent).clientY - r.top };
      }),
      this.listen(host, 'pointerleave', () => (this.lastPointer = null)),
      this.listen(host, 'dragover', (e) => this.onDragOver(e as DragEvent)),
      this.listen(host, 'drop', (e) => this.onDrop(e as DragEvent)),
    );
    this.started.set(true);
    this.queueA11y();

    // The Hub's state arrives after the socket opens: show the connection, and fit the first time the document has been applied.
    let fitted = false;
    const watch = effect(
      () => {
        const connection = session.connection();
        const synced = session.synced();
        const writable = session.writable();
        const blocked = session.issue()?.blocking ?? false;
        const status = session.saveStatus();
        const held = session.remoteHeld();
        untracked(() => {
          this.connectionState.set(connection);
          this.writableState.set(writable);
          this.blockedState.set(blocked);
          this.saveText.set(saveStateLabel(status.state));
          this.remoteHeld.set(held);
          this.elementCount.set(session.store.size);
          if (synced && !fitted) {
            fitted = true;
            view.fit();
          }
          if (synced) this.applyJump();
        });
      },
      { injector: this.injector },
    );
    this.teardowns.push(() => watch.destroy());
  }

  /** Centres and selects the element a search result named, once (again when the jump changes). A missing element says so and leaves the canvas fitted. */
  private applyJump(): void {
    const id = this.jumpTo();
    const view = this.view;
    const session = this.session;
    const controller = this.controller;
    if (id === null || id === this.jumpedTo || view === null || session === null || controller === null) return;
    this.jumpedTo = id;
    const bounds = session.store.bounds(id);
    if (bounds === undefined) {
      this.showNotice('That element is no longer on this canvas.', false);
      return;
    }
    view.fitBounds(bounds, { padding: 96, maxZoom: 1.5 });
    controller.select([id]);
    this.announcement.set('Showing the matching element.');
  }

  // ---------------------------------------------------------------------------------------------------- export

  private exportInputs(): CanvasExportInputs | null {
    const session = this.session;
    if (session === null) return null;
    const cache = this.cardSession?.cache;
    return { snapshot: canvasSnapshot(session.store), target: this.exportTarget(), ...(cache === undefined ? {} : { cardPreview: (_id: string, el: Parameters<typeof cache.peekCard>[0]) => cache.peekCard(el) }) };
  }

  /** Saves the canvas (or the selected frame) as an SVG or a PNG through the shared download. Nothing leaves the browser; the file is built from this canvas's own document. */
  protected async exportAs(format: CanvasExportFormat): Promise<void> {
    if (this.exporting() !== null) return;
    const base = this.exportInputs();
    if (base === null) return;
    this.exporting.set(format);
    try {
      const shas = exportImageShas(base.snapshot, base.target);
      const urls = this.urlCache;
      const images = urls === null || shas.length === 0
        ? undefined
        : await collectImageDataUris(shas, async (sha) => (await fetch(await urls.resolve(sha))).blob(), bytesToBase64);
      const inputs: CanvasExportInputs = images === undefined ? base : { ...base, images };
      const name = canvasExportFileName(this.title(), format, inputs.target.frameTitle);
      if (format === 'svg') downloadFile(new TextEncoder().encode(buildCanvasSvg(inputs)), name, 'image/svg+xml');
      else {
        const request = buildCanvasPngRequest(inputs);
        downloadFile(await rasterizeCanvasPng(request), name, 'image/png');
        if (request.reduced) this.showNotice('The PNG was made smaller than asked to stay within the size limit. The SVG has no limit.', false);
      }
    } catch (error) {
      this.showNotice(error instanceof CanvasError ? canvasErrorMessage(error).text : format === 'png' ? 'The PNG could not be made here. Try Export SVG.' : 'The file could not be made.', false);
    } finally {
      this.exporting.set(null);
    }
  }

  protected readonly exportLimitsNote = `Images over ${Math.round(EXPORT_IMAGE_LIMITS.perImageBytes / (1024 * 1024))} MiB stay placeholders in an export.`;

  /** The ink tool: loaded with its own small chunk (the shared ink tool state, the wet layer and the pen tracker), registered on the controller like any tool. */
  private async startInk(view: CanvasView, controller: InteractionController, history: CanvasHistory): Promise<void> {
    const { CanvasInkTool } = await import('@dude-devtools/savesphere-editor/canvas-ink');
    if (this.view !== view || this.controller !== controller) return;
    const { toolState, dispose } = createInkToolState(this.inkSettings);
    this.teardowns.push(dispose);
    this.inkState = toolState;
    this.inkSnapshot.set(toolState.get());
    this.teardowns.push(toolState.subscribe((next) => this.inkSnapshot.set(next)));
    const root = view.element!;
    const tool = new CanvasInkTool({
      container: root,
      toolState,
      history,
      camera: () => view.camera,
      autoColor: () => inkAutoColor(readCanvasColors().fg),
      accentColor: () => readCanvasColors().accent,
      isPainted: () => !view.hasPendingTiles,
      requestDraw: () => view.requestRender(),
      onNotice: (n) => this.showNotice(n.text, n.continueInNewCanvas),
      pixelRatio: () => view.pixelRatio,
      zIndex: '4',
    });
    this.inkTool = tool;
    controller.registerTool(tool);
    this.teardowns.push(() => tool.destroy());
    void this.probeEngine();
  }

  /** Ask this device's handwriting engine whether it is ready (a check, never a recognition). */
  private async probeEngine(): Promise<void> {
    const engine = this.inkRecognizer;
    if (engine === null) return;
    try {
      this.engineState.set((await engine.available()) === 'ready' ? 'ready' : 'not-ready');
    } catch {
      this.engineState.set('not-ready');
    }
  }

  // ---------------------------------------------------------------------------------------------------- controller events

  private onControllerEvent(e: ControllerEvent): void {
    switch (e.type) {
      case 'selection':
        this.selectionCount.set(e.ids.length);
        this.exportTarget.set(this.session === null ? { frameId: null, frameTitle: null } : exportTargetOf(e.ids, (id) => this.session!.store.get(id), (el) => (typeof el.style?.title === 'string' && el.style.title !== '' ? el.style.title : null)));
        this.selectionInk.set(this.session ? e.ids.filter((id) => this.session!.store.get(id)?.kind === 'ink').length : 0);
        this.queueA11y();
        return;
      case 'tool':
        this.tool.set(e.tool);
        return;
      case 'style':
        this.style.set(e.style);
        return;
      case 'announce':
        this.announcement.set(e.text);
        this.queueA11y();
        return;
      case 'notice':
        this.showNotice(e.text, e.limit);
        return;
      case 'help':
        this.helpOpen.update((open) => !open);
        return;
      case 'edit':
        void this.editing?.start(e.id, e.created);
        return;
      case 'open-card': {
        // only a card whose item is there opens: a deleted, trashed, locked or unreachable one has nothing to open
        const el = this.session?.store.get(e.id);
        const itemId = el === undefined ? undefined : cardItemId(el);
        if (el !== undefined && itemId !== undefined && this.cardSession?.cache.peekCard(el).state === 'ready') void this.navigator.openItem(itemId);
        return;
      }
      case 'gesture':
        return;
    }
  }

  private showNotice(text: string, sticky: boolean): void {
    if (this.noticeTimer !== null) clearTimeout(this.noticeTimer);
    this.noticeText.set(text);
    this.announcement.set(text);
    this.noticeTimer = sticky ? null : setTimeout(() => this.noticeText.set(null), NOTICE_MS);
  }

  protected dismissNotice(): void {
    if (this.noticeTimer !== null) clearTimeout(this.noticeTimer);
    this.noticeTimer = null;
    this.noticeText.set(null);
  }

  /** The offscreen listbox: a window of at most 60 elements around the focus, in stacking order, so a canvas of thousands is not thousands of nodes. */
  private queueA11y(): void {
    if (this.a11yQueued) return;
    this.a11yQueued = true;
    queueMicrotask(() => {
      this.a11yQueued = false;
      const c = this.controller;
      const root = this.view?.element;
      if (!c || !root) return;
      const w = c.accessibleList(60);
      this.a11yItems.set(w.items);
      this.a11yTotal.set(w.total);
      const focus = c.selection.size === 1 ? c.selection.primary : undefined;
      const active = focus !== undefined && w.items.some((i) => i.id === focus) ? this.optionId(focus) : null;
      this.activeDescendant.set(active);
      if (active) root.setAttribute('aria-activedescendant', active);
      else root.removeAttribute('aria-activedescendant');
    });
  }

  protected focusOption(id: string): void {
    this.controller?.focusElement(id);
    this.view?.element?.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------------------------------------------- text editing

  /** The DOM node of a text element, mounted for editing: scrolled into view and, if it is too small on screen to be a node, zoomed in on first. */
  private acquireNode(id: string): HTMLElement | undefined {
    const view = this.view;
    if (!view) return undefined;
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
  }

  // ---------------------------------------------------------------------------------------------------- clipboard

  private listen(target: EventTarget, type: string, handler: (e: Event) => void): () => void {
    target.addEventListener(type, handler);
    return () => target.removeEventListener(type, handler);
  }

  private onCopy(e: ClipboardEvent, cut: boolean): void {
    const c = this.controller;
    if (!c || isEditableTarget(e.target) || !e.clipboardData) return;
    const text = cut ? c.cutSelection() : c.copySelection();
    if (text === undefined) return;
    e.clipboardData.setData(CLIPBOARD_MIME, text);
    e.clipboardData.setData('text/plain', text);
    e.preventDefault();
  }

  private onPaste(e: ClipboardEvent): void {
    const c = this.controller;
    const view = this.view;
    if (!c || !view || isEditableTarget(e.target) || !e.clipboardData || !this.writable()) return;
    // a picture on the clipboard (a screenshot) is an image element, unless real text came with it: then the text paste wins, as it does in a note
    const pictures = imageFilesFrom(e.clipboardData);
    if (pictures.length > 0 && !transferHasText(e.clipboardData)) {
      e.preventDefault();
      void this.addImages(pictures, this.pointerWorld());
      return;
    }
    const text = e.clipboardData.getData(CLIPBOARD_MIME) || e.clipboardData.getData('text/plain');
    const size = view.viewSize;
    const p = this.lastPointer;
    const at = p && p.x >= 0 && p.y >= 0 && p.x <= size.width && p.y <= size.height ? view.screenToWorld(p.x, p.y) : undefined;
    if (c.paste(text, at)) e.preventDefault();
  }

  // ---------------------------------------------------------------------------------------------------- images (Milestone 992)

  /** The world point of the pointer when it is over the canvas, else the centre of what is shown. */
  private pointerWorld(): [number, number] {
    const view = this.view!;
    const size = view.viewSize;
    const p = this.lastPointer;
    const screen: [number, number] = p && p.x >= 0 && p.y >= 0 && p.x <= size.width && p.y <= size.height ? [p.x, p.y] : [size.width / 2, size.height / 2];
    const w = view.screenToWorld(screen[0], screen[1]);
    return [w[0], w[1]];
  }

  private onDragOver(e: DragEvent): void {
    const types = e.dataTransfer?.types ?? [];
    if (!this.writable() || !(types.includes('Files') || isItemDrag(types))) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  }

  private onDrop(e: DragEvent): void {
    if (isItemDrag(e.dataTransfer?.types) && this.writable() && this.view) {
      // items dragged from the list or a search hit: the payload is validated (a closed shape, well-formed ids, at most 300) and carries ids only
      e.preventDefault();
      const ids = decodeItemDrag(e.dataTransfer?.getData(ITEM_DRAG_MIME));
      const r = this.host()?.nativeElement.getBoundingClientRect();
      const at = r ? this.view.screenToWorld(e.clientX - r.left, e.clientY - r.top) : this.pointerWorld();
      this.addItemCards(ids, [at[0], at[1]]);
      return;
    }
    const files = imageFilesFrom(e.dataTransfer);
    if (files.length === 0 || !this.writable() || !this.view) return;
    e.preventDefault();
    const host = this.host()?.nativeElement;
    const r = host?.getBoundingClientRect();
    const at = r ? this.view.screenToWorld(e.clientX - r.left, e.clientY - r.top) : this.pointerWorld();
    void this.addImages(files, [at[0], at[1]]);
  }

  protected onFilesPicked(e: Event): void {
    const input = e.target as HTMLInputElement;
    const files = imageFilesFrom({ files: input.files });
    input.value = '';
    if (files.length > 0 && this.view) void this.addImages(files, this.pointerWorld());
  }

  /**
   * Add images as `image` elements by attachment SHA-256: each file goes through the note pipeline (`SaveSphereImages.addImage`: type, 50 MiB, 10,000 px a side, 40 megapixels from its own header, resumable upload,
   * attach to THIS canvas item), then one element is added in one undo step at the point, in the frame under it. A refusal or a failed upload leaves no element (an uploaded file nobody uses stays an ordinary attachment).
   */
  private async addImages(files: readonly File[], at: readonly [number, number]): Promise<void> {
    const session = this.session;
    const history = this.history;
    const controller = this.controller;
    if (!session || !history || !controller || !this.writable()) return;
    if (!this.images.canAdd) {
      this.showNotice('Adding an image needs your Hub. This copy of the canvas can show images but not add them.', false);
      return;
    }
    this.imagesBusy.update((n) => n + 1);
    try {
      let index = 0;
      for (const file of files) {
        this.showNotice(files.length > 1 ? `Adding image ${index + 1} of ${files.length}...` : 'Adding the image...', false);
        let sha: string;
        try {
          sha = (await this.images.addImage(this.itemId(), file)).attachment.sha256;
        } catch (error) {
          this.showNotice(error instanceof SaveSphereError ? error.message : 'The image could not be added.', false);
          return;
        }
        if (this.session !== session) return; // the canvas was closed while the file went up
        const natural = await naturalSizeOf(file);
        const size = natural === null ? null : placedSizeFor(natural.width, natural.height);
        if (size === null) {
          this.showNotice('That image could not be read.', false);
          return;
        }
        const [x, y] = placementFor(size, at, index++);
        const id = globalThis.crypto.randomUUID();
        const parent = this.frameAt([x + size.w / 2, y + size.h / 2]);
        try {
          history.group(() => session.store.add({ id, kind: 'image', transform: [x, y], w: size.w, h: size.h, data: { sha }, ...(parent ? { parent } : {}) }));
        } catch (error) {
          const n = canvasErrorMessage(error);
          this.showNotice(n.text, n.limit);
          return;
        }
        controller.selection.set([id]);
        this.view?.requestRender();
        this.announcement.set('Image added.');
        this.dismissNotice();
      }
    } finally {
      this.imagesBusy.update((n) => n - 1);
    }
  }

  // ---------------------------------------------------------------------------------------------------- item cards (Milestone 993)

  /**
   * Add live cards for items, one undo step, in a grid from `at` (the pointer or the middle of what is shown) and in the frame under it. A card holds the item's id only; the Hub links this canvas to each item
   * from the document (nothing here writes a link). Refused whole past 10,000 elements, with the "Continue in a new canvas" notice.
   */
  private addItemCards(ids: readonly string[], at: readonly [number, number]): void {
    const session = this.session;
    const history = this.history;
    const controller = this.controller;
    if (!session || !history || !controller || !this.writable() || ids.length === 0) return;
    try {
      const parent = this.frameAt([at[0], at[1]]);
      const added = addCards(session.store, history, { itemIds: ids, at: [at[0], at[1]], newId: () => globalThis.crypto.randomUUID(), ...(parent === undefined ? {} : { parent }) });
      if (added.length === 0) return;
      controller.selection.set(added);
      this.view?.requestRender();
      this.announcement.set(added.length === 1 ? 'Item card added.' : `${added.length} item cards added.`);
      this.dismissNotice();
    } catch (error) {
      const n = error instanceof CanvasError || error instanceof Error ? canvasErrorMessage(error) : { text: 'The cards could not be added.', limit: false };
      this.showNotice(n.text, n.limit);
    }
  }

  private openPicker(): void {
    if (!this.writable()) return;
    this.pickerOpen.set(true);
    afterNextRender(() => this.picker()?.nativeElement.querySelector<HTMLInputElement>('input')?.focus(), { injector: this.injector });
  }

  protected closePicker(): void {
    this.pickerOpen.set(false);
    this.view?.element?.focus({ preventScroll: true });
  }

  protected onPickerKeydown(e: KeyboardEvent): void {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    this.closePicker();
  }

  protected onItemPicked(candidate: { readonly id: string }): void {
    this.addItemCards([candidate.id], this.pointerWorld());
    this.closePicker();
  }

  /** The Restore button of a card whose item is in the trash: the existing restore call (not destructive, so no confirmation), then the card reads the item again. */
  private async restoreCardItem(itemId: string): Promise<void> {
    try {
      await this.port.restoreItem(itemId);
      this.announcement.set('Item restored from the trash.');
    } catch (error) {
      this.showNotice(error instanceof SaveSphereError ? error.message : 'The item could not be restored.', false);
    } finally {
      this.cardSession?.cache.invalidate(itemId);
    }
  }

  private frameAt(point: [number, number]): string | undefined {
    return this.controller?.frameAt(point);
  }

  // ---------------------------------------------------------------------------------------------------- convert to text (Milestone 992)

  /**
   * "Convert to text" for the selected ink: runs only because the user pressed the button (never on a selection, a timer or a change). It reads this device's engine (on the Hub web and the PWA there is none: the Hub
   * reads canvas ink with Milestone 994), reuses the record of this exact ink when there is one, and creates a text element at the selection in one undo step; the ink stays unless Replace is on.
   */
  protected async convertInk(): Promise<void> {
    const session = this.session;
    const history = this.history;
    const controller = this.controller;
    if (!session || !history || !controller || this.converting() || !this.writable()) return;
    const ids = [...controller.selection.list()];
    this.converting.set(true);
    const abort = new AbortController();
    this.convertAbort = abort;
    try {
      const result = await convertSelectedInk(session.store, history, {
        ids,
        recognizer: this.inkRecognizer as CanvasRecognizer | null,
        replace: this.replaceInk(),
        newId: () => globalThis.crypto.randomUUID(),
        signal: abort.signal,
      });
      if (this.session !== session) return;
      if (result.ok) {
        controller.selection.set([result.textId]);
        this.view?.requestRender();
        this.announcement.set(result.replaced > 0 ? 'Converted the ink to text and removed the ink.' : 'Converted the ink to text. The ink was kept.');
        this.dismissNotice();
      } else {
        this.showNotice(result.message, false);
        if (result.reason === 'engine-unavailable') void this.probeEngine();
      }
    } finally {
      this.converting.set(false);
      if (this.convertAbort === abort) this.convertAbort = null;
    }
  }

  // ---------------------------------------------------------------------------------------------------- toolbar

  protected tabindex(b: ToolbarButton): number {
    return this.stop() === b.id ? 0 : -1;
  }

  protected onButton(b: ToolbarButton): void {
    const c = this.controller;
    if (!c || b.disabled) return;
    this.activeStop.set(b.id);
    const a = b.action;
    switch (a.kind) {
      case 'tool':
        c.setTool(a.tool);
        return;
      case 'stroke':
        c.setStyle({ stroke: a.value });
        return;
      case 'fill':
        c.setStyle({ fill: a.value });
        return;
      case 'width':
        c.setStyle({ sw: a.sw });
        return;
      case 'action':
        c.run(a.action);
        return;
      case 'snap-elements':
        c.setSnap({ elements: !c.snap.elements });
        this.snap.set({ ...c.snap });
        return;
      case 'snap-grid':
        c.setSnap({ grid: c.snap.grid > 0 ? 0 : GRID_SIZE });
        this.snap.set({ ...c.snap });
        return;
      case 'finger':
        this.inkSettings.drawWithFingerOrMouse.set(!this.inkSettings.drawWithFingerOrMouse());
        return;
      case 'ink-tool':
        this.inkState?.setTool(a.tool);
        return;
      case 'ink-width': {
        const sub = this.inkState?.get().tool;
        if (sub === 'pen' || sub === 'highlighter') this.inkState?.setWidthIndex(sub, a.index);
        return;
      }
      case 'ink-color': {
        const sub = this.inkState?.get().tool;
        if (sub === 'pen' || sub === 'highlighter') this.inkState?.setColor(sub, a.color);
        return;
      }
      case 'ink-snap':
        this.inkState?.setShapeSnapping(!(this.inkState?.get().shapeSnapping ?? true));
        return;
      case 'ink-convert':
        void this.convertInk();
        return;
      case 'ink-replace':
        this.replaceInk.update((on) => !on);
        return;
      case 'add-image':
        this.fileInput()?.nativeElement.click();
        return;
      case 'add-card':
        this.openPicker();
        return;
    }
  }

  protected onToolbarKeydown(e: KeyboardEvent): void {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const next = nextStop(this.toolbarGroups(), this.stop(), e.key);
    if (next === undefined) return;
    e.preventDefault();
    this.activeStop.set(next);
    queueMicrotask(() => this.toolbar()?.nativeElement.querySelector<HTMLElement>(`[data-stop="${next}"]`)?.focus());
  }

  protected buttonCount(): number {
    return flatButtons(this.toolbarGroups()).length;
  }

  protected closeHelp(): void {
    this.helpOpen.set(false);
    this.view?.element?.focus({ preventScroll: true });
  }

  private teardown(): void {
    if (this.noticeTimer !== null) clearTimeout(this.noticeTimer);
    this.convertAbort?.abort();
    this.convertAbort = null;
    this.editing?.dispose();
    this.editing = null;
    for (const off of this.teardowns.splice(0).reverse()) off();
    this.controller?.dispose();
    this.controller = null;
    this.history?.dispose();
    this.history = null;
    this.view?.destroy();
    this.view = null;
    this.inkTool = null;
    this.inkState = null;
    // the bitmaps and then the object URLs (every URL this canvas made is revoked)
    this.cardSession?.destroy();
    this.cardSession = null;
    this.bitmaps?.destroy();
    this.bitmaps = null;
    this.urlCache?.destroy();
    this.urlCache = null;
    this.session?.destroy();
    this.session = null;
  }
}

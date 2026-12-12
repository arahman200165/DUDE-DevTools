import { Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { CLIPBOARD_MIME, CanvasHistory, InteractionController, type ControllerEvent, type DrawStyle, type SnapSettings, type ToolId } from '@dude-devtools/savesphere-canvas';
import { CanvasView, DEFAULT_RENDERERS, attachInteraction, createInteractionHost, createTextRenderer, type ThemeColors } from '@dude-devtools/savesphere-canvas/engine';
import { saveStateLabel } from '@dude-devtools/savesphere/save-state';
import { AppearanceService } from '../../../core/appearance/appearance.service';
import { SaveSphereCanvasSession, canvasConnectionNotice } from '../../../core/savesphere/canvas/savesphere-canvas-session';
import type { SaveSphereDocConnection } from '../../../core/savesphere/doc-session';
import { SAVESPHERE_DOC_TRANSPORT } from '../../../core/savesphere/savesphere-doc.token';
import { SaveSphereInkSettings } from '../../../core/savesphere/savesphere-ink-settings.service';
import { CanvasTextEditing, type TextEditorFactory } from './canvas-text-editing';
import { GRID_SIZE, NOTICE_MS, buildToolbar, flatButtons, modeView, nextStop, resolveStop, shortcutGroups, type ToolbarButton } from './savesphere-canvas-toolbar';

/** The design tokens the canvas draws with, read from the document root (each is a CSS custom property of the active theme). A missing token falls back to the system text colour, never a literal. */
const TOKENS = { fg: '--color-text', muted: '--color-text-muted', accent: '--color-accent', bg: '--color-bg', surface: '--color-panel-elevated', border: '--color-border' } as const;

export function readCanvasColors(root: HTMLElement = document.documentElement): ThemeColors {
  const styles = getComputedStyle(root);
  const read = (name: string): string => styles.getPropertyValue(name).trim() || 'CanvasText';
  return { fg: read(TOKENS.fg), muted: read(TOKENS.muted), accent: read(TOKENS.accent), bg: read(TOKENS.bg), surface: read(TOKENS.surface), border: read(TOKENS.border) };
}

let nextInstance = 0;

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
  templateUrl: './savesphere-canvas-view.html',
})
export class SaveSphereCanvasViewComponent {
  readonly itemId = input.required<string>();
  /** The item is in the trash: the canvas is view only. */
  readonly trashed = input(false);

  private readonly transport = inject(SAVESPHERE_DOC_TRANSPORT);
  private readonly appearance = inject(AppearanceService);
  private readonly inkSettings = inject(SaveSphereInkSettings);
  private readonly injector = inject(Injector);
  private readonly host = viewChild<ElementRef<HTMLElement>>('host');
  private readonly toolbar = viewChild<ElementRef<HTMLElement>>('toolbar');

  private readonly instance = nextInstance++;
  protected readonly listId = `savesphere-canvas-a11y-${this.instance}`;
  protected readonly hintId = `savesphere-canvas-hint-${this.instance}`;
  protected readonly optionId = (id: string): string => `savesphere-canvas-el-${this.instance}-${id}`;

  private session: SaveSphereCanvasSession | null = null;
  private view: CanvasView | null = null;
  private controller: InteractionController | null = null;
  private history: CanvasHistory | null = null;
  private editing: CanvasTextEditing | null = null;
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
  protected readonly a11yItems = signal<readonly { id: string; label: string; position: number }[]>([]);
  protected readonly a11yTotal = signal(0);
  protected readonly activeDescendant = signal<string | null>(null);
  protected readonly activeStop = signal<string | null>(null);
  protected readonly shortcuts = shortcutGroups();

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
        this.view?.setOneFingerPan(!writable || !finger);
        if (!writable) {
          this.controller?.cancelGesture();
          this.editing?.end({ focusCanvas: false });
          if (this.controller && this.controller.tool !== 'select' && this.controller.tool !== 'hand') this.controller.setTool('select');
        }
        this.view?.invalidateOverlay();
      });
    });
    inject(DestroyRef).onDestroy(() => this.teardown());
  }

  private start(): void {
    const host = this.host()?.nativeElement;
    if (host === undefined) return;
    const session = new SaveSphereCanvasSession({ itemId: this.itemId(), transport: this.transport });
    this.session = session;
    const view = new CanvasView({
      store: session.store,
      colors: () => readCanvasColors(),
      oneFingerPan: true,
      domRenderers: {
        ...DEFAULT_RENDERERS,
        text: createTextRenderer({ isEditing: (id) => this.editing?.isEditing(id) ?? false, onUnmount: (id) => queueMicrotask(() => this.editing?.nodeGone(id)) }),
      },
      ports: { prefersReducedMotion: () => document.documentElement.getAttribute('data-motion') === 'reduce' },
    });
    this.view = view;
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
        });
      },
      { injector: this.injector },
    );
    this.teardowns.push(() => watch.destroy());
  }

  // ---------------------------------------------------------------------------------------------------- controller events

  private onControllerEvent(e: ControllerEvent): void {
    switch (e.type) {
      case 'selection':
        this.selectionCount.set(e.ids.length);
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
    const text = e.clipboardData.getData(CLIPBOARD_MIME) || e.clipboardData.getData('text/plain');
    const size = view.viewSize;
    const p = this.lastPointer;
    const at = p && p.x >= 0 && p.y >= 0 && p.x <= size.width && p.y <= size.height ? view.screenToWorld(p.x, p.y) : undefined;
    if (c.paste(text, at)) e.preventDefault();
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
    this.editing?.dispose();
    this.editing = null;
    for (const off of this.teardowns.splice(0).reverse()) off();
    this.controller?.dispose();
    this.controller = null;
    this.history?.dispose();
    this.history = null;
    this.view?.destroy();
    this.view = null;
    this.session?.destroy();
    this.session = null;
  }
}

import { ChangeDetectionStrategy, Component, DOCUMENT, DestroyRef, ElementRef, afterNextRender, Injector, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import * as Y from 'yjs';
import { canvasDocId } from '@dude-devtools/savesphere';
import {
  CLIPBOARD_MIME, CanvasHistory, CanvasStore, CardPreviewCache, InteractionController, RemoteUpdateHold, addCards, canvasErrorMessage, parseClipboard,
  type ControllerEvent, type DrawStyle, type SnapSettings, type ToolId,
} from '@dude-devtools/savesphere-canvas';
import { CanvasView, DEFAULT_RENDERERS, attachInteraction, bindCardCache, createInteractionHost, createTextRenderer } from '@dude-devtools/savesphere-canvas/engine';
import { CanvasBitmapCache, checkDecodedSize, type DecodedBitmap } from '@dude-devtools/savesphere-editor/canvas-bitmap-cache';
import { CanvasInkTool, InkToolState, type InkToolSettings } from '@dude-devtools/savesphere-editor/canvas-ink';
import { CanvasTextEditing, type TextEditorFactory } from '@dude-devtools/savesphere-editor/canvas-text-editing';
import type { SaveSphereGuestSearchHit } from '@dude-devtools/contracts/hub/savesphere-guest-content.schema';
import { inkAutoColor, readCanvasColors } from '../../core/savesphere/canvas/canvas-colors';
import { browserHoldClock } from '../../core/savesphere/canvas/savesphere-canvas-session';
import {
  GRID_SIZE, NOTICE_MS, buildToolbar, modeView, nextStop, resolveStop, shortcutGroups, type InkSubTool, type ToolbarButton,
} from '../../shell/savesphere/canvas/savesphere-canvas-toolbar';
import { GUEST_BYTES, GuestApi } from '../guest-api';
import { GUEST_CONTENT } from '../guest-content';
import { ITEM_TYPE_LABELS } from '../guest-labels';
import { guestCardRenderer, guestCardSource } from '../readers/guest-canvas-cards';
import { GuestDocBinding, GuestDocStatus } from './guest-doc-binding';
import { CanvasCommentTools } from '../../shared/components/item-comments/canvas-comment-tools';
import type { ItemCommentsState } from '../../shared/components/item-comments/item-comments.state';

let nextInstance = 0;

async function decode(url: string): Promise<DecodedBitmap> {
  const image = new Image();
  image.src = url;
  await image.decode();
  const verdict = checkDecodedSize(image.naturalWidth, image.naturalHeight);
  if (!verdict.ok) throw new Error(verdict.reason);
  const bitmap = await createImageBitmap(image);
  return { bitmap, width: bitmap.width, height: bitmap.height };
}

const isEditableTarget = (t: EventTarget | null): boolean => !!(t as Element | null)?.closest?.('[contenteditable=""], [contenteditable="true"], input, textarea, select');

/**
 * A shared canvas a guest may edit (32-SS6, Milestone 1071, PD-274): the canvas package's renderer and interaction controller over the owner's document socket protocol, spoken through the guest socket.
 * Opening writes nothing. A guest adds no images (files are attached to the item, not placed) and runs no handwriting recognition; a card holds an item id only, and only of an item this guest can read
 * (the Hub refuses anything else, so a paste is checked first).
 */
@Component({
  selector: 'guest-canvas-editor',
  imports: [GuestDocStatus, CanvasCommentTools],
  template: `
    <section aria-label="Canvas editor">
      <guest-doc-status [binding]="link" reloadLabel="Reload canvas" (reload)="reload()" />
      @if (started()) {
        <div #toolbar role="toolbar" aria-label="Canvas tools" class="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-sm border border-border bg-panel px-2 py-1 text-xs" (keydown)="onToolbarKey($event)">
          @for (group of toolbarGroups(); track group.id) {
            <span role="group" class="flex flex-wrap items-center gap-1" [attr.aria-label]="group.label">
              @for (b of group.buttons; track b.id) {
                <button
                  type="button"
                  class="dude-chip inline-flex items-center justify-center gap-1"
                  [class]="b.pressed === true ? 'dude-chip-on' : 'dude-chip-off'"
                  [class.opacity-50]="b.disabled"
                  [attr.aria-pressed]="b.pressed === undefined ? null : b.pressed"
                  [attr.aria-disabled]="b.disabled ? 'true' : null"
                  [attr.aria-label]="b.label"
                  [attr.title]="b.label"
                  [attr.tabindex]="focusStop() === b.id ? 0 : -1"
                  [attr.data-stop]="b.id"
                  (mousedown)="$event.preventDefault()"
                  (focus)="activeStop.set(b.id)"
                  (click)="onButton(b)"
                >
                  @if (b.swatch) {
                    <span class="inline-block h-3 w-3 rounded-full border border-border" [class]="b.swatch" aria-hidden="true"></span>
                  } @else if (b.inkColor) {
                    <span class="inline-block h-3 w-3 rounded-full border border-border" [style.background-color]="b.inkColor" aria-hidden="true"></span>
                  } @else if (b.inkAuto) {
                    <span aria-hidden="true">A</span>
                  } @else if (b.none) {
                    <span aria-hidden="true">&times;</span>
                  }
                  @if (b.text) {
                    <span>{{ b.text }}</span>
                  }
                </button>
              }
            </span>
          }
        </div>
        <p class="mt-1 text-xs text-text-muted" [id]="hintId">{{ mode().hint }}</p>
      }
      @if (notice(); as text) {
        <p class="mt-1 text-xs text-text" role="alert">{{ text }}</p>
      }
      @if (pickerOpen()) {
        <form #picker role="search" aria-label="Add item card" class="mt-2 rounded-sm border border-border bg-panel p-3 text-sm" (submit)="search($event, query.value)" (keydown.escape)="closePicker()">
          <div class="flex flex-wrap gap-2">
            <input #query type="search" class="dude-input min-w-0 flex-1" maxlength="512" aria-label="Find a shared item to add as a card" />
            <button type="submit" class="dude-chip dude-chip-off">Find</button>
            <button type="button" class="dude-chip dude-chip-off" (click)="closePicker()">Cancel</button>
          </div>
          @if (hits(); as list) {
            <ul class="mt-2">
              @for (hit of list; track hit.item.id) {
                <li><button type="button" class="text-accent underline" (click)="pick(hit.item.id)">{{ hit.item.title || 'Untitled' }}</button> <span class="text-xs text-text-muted">{{ typeLabels[hit.item.type] }}</span></li>
              } @empty {
                <li class="text-text-muted">No matches among the items you can search.</li>
              }
            </ul>
          }
        </form>
      }
      @if (helpOpen()) {
        <div role="region" aria-label="Keyboard shortcuts" class="mt-2 max-h-48 overflow-auto rounded-sm border border-border bg-panel p-3 text-xs">
          <button type="button" class="dude-chip dude-chip-off" (click)="helpOpen.set(false)">Close</button>
          @for (g of shortcuts; track g.group) {
            <h3 class="mt-2 font-semibold text-text-muted">{{ g.group }}</h3>
            <dl class="grid grid-cols-[auto_1fr] gap-x-3">
              @for (s of g.items; track s.keys + s.does) {
                <dt class="font-mono">{{ s.keys }}</dt>
                <dd class="text-text-muted">{{ s.does }}</dd>
              }
            </dl>
          }
        </div>
      }
      @if (comments(); as state) {
        @if (surface(); as shown) {
          @defer (on immediate) {
            <app-canvas-comment-tools class="block" [view]="shown.view" [store]="shown.store" [comments]="state" [canComment]="canComment()" [selectedId]="selectedId()" [focusThread]="focusThread()" />
          }
        }
      }
      <div #host class="mt-2 overflow-hidden rounded-sm border border-border focus-within:ring-2 focus-within:ring-accent" style="height: 70vh" [hidden]="!started()"></div>
      <ul [id]="listId" role="listbox" aria-label="Canvas elements in stacking order" class="sr-only">
        @for (item of elements(); track item.id) {
          <li role="option" [id]="optionId(item.id)" [attr.aria-selected]="activeDescendant() === optionId(item.id)" [attr.aria-posinset]="item.position" [attr.aria-setsize]="elementTotal()" (click)="focusOption(item.id)">{{ item.label }}</li>
        }
      </ul>
      <div role="status" aria-live="polite" class="sr-only">{{ announcement() }}</div>
      @if (started()) {
        <p class="mt-1 text-xs text-text-muted">Changes are sent as you make them. Nothing is kept on this device: changes not yet saved are lost if you leave or reload this page.</p>
      }
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(window:beforeunload)': 'link.warnUnload($event)' },
})
export class GuestCanvasEditor {
  private readonly content = inject(GUEST_CONTENT);
  private readonly api = inject(GuestApi);
  private readonly bytes = inject(GUEST_BYTES);
  private readonly router = inject(Router);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly host = viewChild.required<ElementRef<HTMLElement>>('host');
  private readonly toolbar = viewChild<ElementRef<HTMLElement>>('toolbar');
  private readonly picker = viewChild<ElementRef<HTMLElement>>('picker');

  readonly itemId = input.required<string>();
  /** The item's viewable images: attachment id by SHA-256. */
  readonly images = input<ReadonlyMap<string, string>>(new Map());
  readonly accessChanged = output<void>();
  /** The item's comments, to mark on the canvas. */
  readonly comments = input<ItemCommentsState | null>(null);
  readonly canComment = input(false);
  readonly focusThread = input<string | undefined>(undefined);
  protected readonly surface = signal<{ readonly view: CanvasView; readonly store: CanvasStore } | null>(null);
  protected readonly selectedId = signal<string | null>(null);

  private readonly instance = nextInstance++;
  protected readonly listId = `guest-canvas-list-${this.instance}`;
  protected readonly hintId = `guest-canvas-hint-${this.instance}`;
  protected readonly optionId = (id: string): string => `guest-canvas-el-${this.instance}-${id}`;
  protected readonly shortcuts = shortcutGroups();
  protected readonly typeLabels = ITEM_TYPE_LABELS;

  protected readonly link = new GuestDocBinding({ noun: 'canvas', torndown: () => this.stopEditing(), accessChanged: () => this.accessChanged.emit() });
  private readonly generation = signal(0);
  protected readonly started = signal(false);
  private readonly tool = signal<ToolId>('select');
  private readonly style = signal<DrawStyle>({ stroke: 'fg', fill: null, sw: 2 });
  private readonly snap = signal<SnapSettings>({ elements: true, grid: 0 });
  private readonly selectionCount = signal(0);
  private readonly canUndo = signal(false);
  private readonly canRedo = signal(false);
  private readonly zoomPercent = signal(100);
  private readonly inkSettings = signal<InkToolSettings | null>(null);
  protected readonly activeStop = signal<string | null>(null);
  protected readonly helpOpen = signal(false);
  protected readonly pickerOpen = signal(false);
  protected readonly hits = signal<readonly SaveSphereGuestSearchHit[] | null>(null);
  protected readonly notice = signal<string | null>(null);
  protected readonly announcement = signal('');
  protected readonly elements = signal<readonly { id: string; label: string; position: number }[]>([]);
  protected readonly elementTotal = signal(0);
  protected readonly activeDescendant = signal<string | null>(null);

  private view: CanvasView | null = null;
  private store: CanvasStore | null = null;
  private history: CanvasHistory | null = null;
  private controller: InteractionController | null = null;
  private editing: CanvasTextEditing | null = null;
  private inkState: InkToolState | null = null;
  private teardowns: (() => void)[] = [];
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;
  private listQueued = false;

  private readonly writable = this.link.writable;
  protected readonly mode = computed(() => modeView(this.writable(), this.writable() ? null : this.link.docSession()?.blocked() ? 'blocked' : 'offline'));
  protected readonly toolbarGroups = computed(() => {
    const ink = this.inkSettings();
    const sub = ink?.tool as InkSubTool | undefined;
    const brush = ink && (sub === 'pen' || sub === 'highlighter') ? ink[sub] : null;
    return buildToolbar({
      writable: this.writable(),
      started: this.started(),
      tool: this.tool(),
      style: this.style(),
      snap: this.snap(),
      hasSelection: this.selectionCount() > 0,
      canUndo: this.canUndo(),
      canRedo: this.canRedo(),
      finger: ink?.drawWithFingerOrMouse ?? false,
      zoomPercent: this.zoomPercent(),
      canAddCard: this.writable(),
      ...(ink && sub
        ? { ink: { tool: sub, widthIndex: brush === null ? -1 : (this.inkState?.widthIndex(sub as 'pen' | 'highlighter') ?? -1), color: brush?.color ?? 'auto', shapeSnapping: ink.shapeSnapping, hasInkSelection: false, convert: { enabled: false, hint: '' }, replace: false } }
        : {}),
    })
      // A guest writes no recognition records, so there is nothing to convert.
      .map((group) => ({ ...group, buttons: group.buttons.filter((b) => b.action.kind !== 'ink-convert' && b.action.kind !== 'ink-replace') }))
      .filter((group) => group.buttons.length > 0);
  });
  protected readonly focusStop = computed(() => resolveStop(this.toolbarGroups(), this.activeStop()));

  constructor() {
    effect((onCleanup) => {
      const itemId = this.itemId();
      this.generation();
      this.host();
      untracked(() => this.start(itemId));
      onCleanup(() => untracked(() => this.stopEditing()));
    });
    // Losing write access ends whatever write was in flight.
    effect(() => {
      const writable = this.writable();
      untracked(() => {
        if (!writable) {
          this.controller?.cancelGesture();
          this.editing?.end({ focusCanvas: false });
          if (this.controller && this.controller.tool !== 'select' && this.controller.tool !== 'hand') this.controller.setTool('select');
        }
        this.view?.invalidateOverlay();
        this.view?.element?.setAttribute('aria-label', this.mode().label);
      });
    });
    // A change of the system appearance rewrites the root's data attributes: read the tokens again.
    const Observer = this.document.defaultView?.MutationObserver;
    const observer = Observer ? new Observer(() => this.view?.refreshColors()) : null;
    observer?.observe(this.document.documentElement, { attributes: true });
    inject(DestroyRef).onDestroy(() => {
      observer?.disconnect();
      this.stopEditing();
    });
  }

  protected reload(): void {
    this.link.end.set(null);
    this.generation.update((value) => value + 1);
  }

  private start(itemId: string): void {
    const doc = new Y.Doc();
    const store = new CanvasStore(doc);
    this.store = store;
    const hold = new RemoteUpdateHold({ clock: browserHoldClock, apply: (update, origin) => Y.applyUpdate(doc, update, origin), onChange: () => undefined });
    const session = this.link.open({ itemId, docId: canvasDocId(itemId), doc, remoteHold: hold });
    const urls: string[] = [];
    let closed = false;
    const bitmaps = new CanvasBitmapCache({
      resolveUrl: async (sha) => {
        const attachmentId = this.images().get(sha);
        if (attachmentId === undefined) throw new Error('not shared');
        const url = URL.createObjectURL(await this.bytes(this.content.viewUrl(itemId, attachmentId)));
        if (closed) URL.revokeObjectURL(url);
        else urls.push(url);
        return url;
      },
      decode,
      onChange: (sha) => this.view?.invalidateImages(sha),
    });
    const cards = new CardPreviewCache(guestCardSource(this.content, (error) => void this.content.failed(error)));
    const element = this.host().nativeElement;
    // Shown before the view measures it.
    element.hidden = false;
    const inkState = new InkToolState();
    this.inkState = inkState;
    const view = new CanvasView({
      store,
      colors: () => readCanvasColors(this.document.documentElement),
      images: (sha) => bitmaps.resolve(sha),
      oneFingerPan: () => !this.writable() || (!inkState.get().drawWithFingerOrMouse && !(this.tool() === 'ink' && inkState.penTracker.isActive())),
      domRenderers: {
        ...DEFAULT_RENDERERS,
        text: createTextRenderer({ isEditing: (id) => this.editing?.isEditing(id) ?? false, onUnmount: (id) => queueMicrotask(() => this.editing?.nodeGone(id)) }),
        card: guestCardRenderer(cards, (id) => void this.router.navigate(this.content.itemLink(id))),
      },
      ports: { prefersReducedMotion: () => this.document.documentElement.getAttribute('data-motion') === 'reduce' },
    });
    this.view = view;
    view.mount(element);
    const history = new CanvasHistory(store);
    this.history = history;
    const controller = new InteractionController({ host: createInteractionHost(view), history, newId: () => globalThis.crypto.randomUUID(), canWrite: () => this.writable() });
    this.controller = controller;
    const detach = attachInteraction(view, controller);
    const ink = new CanvasInkTool({
      container: view.element!,
      toolState: inkState,
      history,
      camera: () => view.camera,
      autoColor: () => inkAutoColor(readCanvasColors(this.document.documentElement).fg, this.document),
      accentColor: () => readCanvasColors(this.document.documentElement).accent,
      isPainted: () => !view.hasPendingTiles,
      requestDraw: () => view.requestRender(),
      onNotice: (n) => this.showNotice(n.text),
      pixelRatio: () => view.pixelRatio,
      zIndex: '4',
    });
    controller.registerTool(ink);
    this.editing = new CanvasTextEditing({
      store,
      controller,
      hold,
      canWrite: () => this.writable(),
      view: {
        acquireNode: (id) => this.acquireNode(id),
        markDomDirty: (ids) => view.markDomDirty(ids),
        focusCanvas: () => view.element?.focus({ preventScroll: true }),
        invalidateOverlay: () => view.invalidateOverlay(),
      },
      loadEditor: async (): Promise<TextEditorFactory> => (await import('@dude-devtools/savesphere-editor/canvas-text-editor')).createCanvasTextEditor,
      onChange: () => undefined,
      onError: () => this.showNotice('The text editor could not be loaded. Check your connection, then try again.'),
    });

    const root = view.element!;
    root.setAttribute('role', 'application');
    root.setAttribute('aria-roledescription', 'canvas');
    root.setAttribute('aria-describedby', this.hintId);
    root.setAttribute('aria-owns', this.listId);
    root.setAttribute('aria-label', this.mode().label);

    const listen = (type: string, handler: (event: Event) => void): (() => void) => {
      root.addEventListener(type, handler);
      return () => root.removeEventListener(type, handler);
    };
    this.inkSettings.set(inkState.get());
    // The Hub's state arrives after the socket opens: fit the first time it has been applied.
    let fitted = false;
    const watch = effect(() => {
      if (!session.synced()) return;
      untracked(() => {
        if (!fitted) view.fit();
        fitted = true;
        this.queueList();
      });
    }, { injector: this.injector });
    this.teardowns = [
      () => watch.destroy(),
      () => this.editing?.dispose(),
      detach,
      () => ink.destroy(),
      inkState.subscribe((next) => this.inkSettings.set(next)),
      bindCardCache(store, cards, (ids) => view.markDomDirty(ids)),
      view.onCameraChange((camera) => this.zoomPercent.set(Math.round(camera.zoom * 100))),
      history.onChange((c) => {
        this.canUndo.set(c.canUndo);
        this.canRedo.set(c.canRedo);
      }),
      controller.onEvent((event) => this.onControllerEvent(event)),
      store.onChange((change) => {
        const editingId = this.editing?.editingId;
        if (editingId && change.removed.includes(editingId)) this.editing?.elementRemoved(editingId);
        this.queueList();
      }),
      listen('copy', (e) => this.onCopy(e as ClipboardEvent, false)),
      listen('cut', (e) => this.onCopy(e as ClipboardEvent, true)),
      listen('paste', (e) => void this.onPaste(e as ClipboardEvent)),
      () => {
        closed = true;
        controller.dispose();
        history.dispose();
        view.destroy();
        cards.dispose();
        bitmaps.destroy();
        for (const url of urls) URL.revokeObjectURL(url);
        hold.dispose();
        store.dispose();
        doc.destroy();
      },
    ];
    this.started.set(true);
    this.surface.set({ view, store });
  }

  private stopEditing(): void {
    clearTimeout(this.noticeTimer);
    // The text editing and the tools first, then the session (which sends what is waiting), then the view and the document.
    const teardowns = this.teardowns.splice(0);
    const last = teardowns.pop();
    for (const teardown of teardowns) teardown();
    this.link.close();
    last?.();
    this.editing = null;
    this.controller = null;
    this.history = null;
    this.view = null;
    this.store = null;
    this.inkState = null;
    this.started.set(false);
    this.surface.set(null);
    this.selectedId.set(null);
    this.pickerOpen.set(false);
    this.notice.set(null);
    this.elements.set([]);
  }

  private onControllerEvent(event: ControllerEvent): void {
    switch (event.type) {
      case 'selection':
        this.selectionCount.set(event.ids.length);
        this.selectedId.set(event.ids.length === 1 ? event.ids[0]! : null);
        this.queueList();
        return;
      case 'tool':
        this.tool.set(event.tool);
        return;
      case 'style':
        this.style.set(event.style);
        return;
      case 'announce':
        this.announcement.set(event.text);
        this.queueList();
        return;
      case 'notice':
        this.showNotice(event.text);
        return;
      case 'help':
        this.helpOpen.update((open) => !open);
        return;
      case 'edit':
        void this.editing?.start(event.id, event.created);
        return;
      case 'open-card': {
        const element = this.store?.get(event.id);
        const data = element?.data as { item?: string } | undefined;
        if (data?.item) void this.content.item(data.item).then(() => this.router.navigate(this.content.itemLink(data.item!)), () => undefined);
        return;
      }
    }
  }

  private showNotice(text: string): void {
    clearTimeout(this.noticeTimer);
    this.notice.set(text);
    this.noticeTimer = setTimeout(() => this.notice.set(null), NOTICE_MS);
  }

  /** The offscreen listbox: a window of the elements around the focus, in stacking order. */
  private queueList(): void {
    if (this.listQueued) return;
    this.listQueued = true;
    queueMicrotask(() => {
      this.listQueued = false;
      const controller = this.controller;
      const root = this.view?.element;
      if (!controller || !root) return;
      const window = controller.accessibleList(60);
      this.elements.set(window.items);
      this.elementTotal.set(window.total);
      const focus = controller.selection.size === 1 ? controller.selection.primary : undefined;
      const active = focus !== undefined && window.items.some((i) => i.id === focus) ? this.optionId(focus) : null;
      this.activeDescendant.set(active);
      if (active) root.setAttribute('aria-activedescendant', active);
      else root.removeAttribute('aria-activedescendant');
    });
  }

  protected focusOption(id: string): void {
    this.controller?.focusElement(id);
    this.view?.element?.focus({ preventScroll: true });
  }

  private acquireNode(id: string): HTMLElement | undefined {
    const view = this.view;
    const bounds = view?.index.boundsOf(id);
    if (!view || !bounds) return undefined;
    if (!view.domNode(id)) {
      const zoom = Math.min(4, Math.max(view.camera.zoom, 120 / Math.max(1, bounds.x1 - bounds.x0)));
      const [x, y] = view.worldToScreen((bounds.x0 + bounds.x1) / 2, (bounds.y0 + bounds.y1) / 2);
      view.zoomTo(zoom, x, y);
    }
    view.reveal(bounds);
    view.renderFrame();
    return view.domNode(id);
  }

  private onCopy(event: ClipboardEvent, cut: boolean): void {
    const controller = this.controller;
    if (!controller || isEditableTarget(event.target) || !event.clipboardData) return;
    const text = cut ? controller.cutSelection() : controller.copySelection();
    if (text === undefined) return;
    event.clipboardData.setData(CLIPBOARD_MIME, text);
    event.clipboardData.setData('text/plain', text);
    event.preventDefault();
  }

  /** The clipboard can come from anywhere. The Hub refuses a card or image the guest cannot read and drops the whole connection with it, so those are checked here first. */
  private async onPaste(event: ClipboardEvent): Promise<void> {
    const controller = this.controller;
    if (!controller || isEditableTarget(event.target) || !event.clipboardData || !this.writable()) return;
    const text = event.clipboardData.getData(CLIPBOARD_MIME) || event.clipboardData.getData('text/plain');
    const parsed = parseClipboard(text);
    if (!parsed.ok) {
      if (controller.paste(text)) event.preventDefault();
      return;
    }
    event.preventDefault();
    const here = new Set((this.store?.list() ?? []).map((element) => (element.data as { item?: string } | undefined)?.item));
    for (const element of parsed.payload.elements) {
      const data = element.data as { item?: string; vault?: boolean; sha?: string } | undefined;
      let readable = true;
      if (element.kind === 'card') {
        readable = data?.item !== undefined && data.vault !== true && (here.has(data.item) || (await this.content.item(data.item).then(() => true, () => false)));
      } else if (element.kind === 'image') readable = data?.sha !== undefined && this.images().has(data.sha);
      if (!readable) return this.showNotice('That paste holds a card or an image that is not shared with you here.');
    }
    if (this.controller === controller) controller.paste(text);
  }

  protected onButton(button: ToolbarButton): void {
    const controller = this.controller;
    if (!controller || button.disabled) return;
    this.activeStop.set(button.id);
    const action = button.action;
    const ink = this.inkState;
    const sub = ink?.get().tool;
    switch (action.kind) {
      case 'tool':
        controller.setTool(action.tool);
        return;
      case 'stroke':
        controller.setStyle({ stroke: action.value });
        return;
      case 'fill':
        controller.setStyle({ fill: action.value });
        return;
      case 'width':
        controller.setStyle({ sw: action.sw });
        return;
      case 'action':
        controller.run(action.action);
        return;
      case 'snap-elements':
        controller.setSnap({ elements: !controller.snap.elements });
        this.snap.set({ ...controller.snap });
        return;
      case 'snap-grid':
        controller.setSnap({ grid: controller.snap.grid > 0 ? 0 : GRID_SIZE });
        this.snap.set({ ...controller.snap });
        return;
      case 'finger':
        ink?.setDrawWithFingerOrMouse(!ink.get().drawWithFingerOrMouse);
        return;
      case 'ink-tool':
        ink?.setTool(action.tool);
        return;
      case 'ink-width':
        if (sub === 'pen' || sub === 'highlighter') ink?.setWidthIndex(sub, action.index);
        return;
      case 'ink-color':
        if (sub === 'pen' || sub === 'highlighter') ink?.setColor(sub, action.color);
        return;
      case 'ink-snap':
        ink?.setShapeSnapping(!ink.get().shapeSnapping);
        return;
      case 'add-card':
        this.hits.set(null);
        this.pickerOpen.set(true);
        afterNextRender(() => this.picker()?.nativeElement.querySelector('input')?.focus(), { injector: this.injector });
        return;
    }
  }

  protected onToolbarKey(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const next = nextStop(this.toolbarGroups(), this.focusStop(), event.key);
    if (next === undefined) return;
    event.preventDefault();
    this.activeStop.set(next);
    queueMicrotask(() => this.toolbar()?.nativeElement.querySelector<HTMLElement>(`[data-stop="${next}"]`)?.focus());
  }

  protected async search(event: Event, value: string): Promise<void> {
    event.preventDefault();
    const q = value.trim();
    if (q === '') return;
    try {
      const page = await this.api.search(q, {});
      this.hits.set(page.results.filter((hit) => hit.item.id !== this.itemId()));
    } catch (error) {
      const message = this.content.failed(error);
      if (message !== null) this.showNotice(message);
    }
  }

  protected closePicker(): void {
    this.pickerOpen.set(false);
    this.view?.element?.focus({ preventScroll: true });
  }

  /** A card holds the item's id alone: the title shown is asked of the Hub each time. */
  protected pick(itemId: string): void {
    const view = this.view;
    const controller = this.controller;
    if (!view || !this.store || !this.history || !controller || !this.writable()) return;
    const at = view.screenToWorld(view.viewSize.width / 2, view.viewSize.height / 2);
    const parent = controller.frameAt([at[0], at[1]]);
    try {
      const added = addCards(this.store, this.history, { itemIds: [itemId], at: [at[0], at[1]], newId: () => globalThis.crypto.randomUUID(), ...(parent === undefined ? {} : { parent }) });
      controller.selection.set(added);
      view.requestRender();
      this.announcement.set('Item card added.');
    } catch (error) {
      this.showNotice(canvasErrorMessage(error).text);
    }
    this.closePicker();
  }
}

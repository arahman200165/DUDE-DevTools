import { Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { INK_LOCAL_ORIGIN, type InkToolState } from '@dude-devtools/savesphere-editor';
import {
  AnnotationTools, AnnotationToolState, flattenOutline, groupMarkersByPage,
  type AnnotationMarker, type OutlineNode, type PdfViewer, type PdfViewerError, type ThumbnailStrip,
} from '@dude-devtools/savesphere-pdf/viewer';
import type { PreviewBackground } from '@dude-devtools/tool-engine/shared/components/preview-background/preview-background-style';
import { PDF_RUNTIME_LOADER, type PdfRuntime } from '../../../core/savesphere/pdf/savesphere-pdf-runtime';
import type { PdfJump } from '../../../core/savesphere/pdf/savesphere-pdf-open';
import { createPdfInkSurfaceFactory } from '../../../core/savesphere/pdf/pdf-ink-surface';
import { SaveSphereAnnotationSession, type AnnotationAvailability } from '../../../core/savesphere/pdf/savesphere-pdf-annotation-session';
import { SAVESPHERE_DOC_TRANSPORT } from '../../../core/savesphere/savesphere-doc.token';
import { SaveSphereInkSettings } from '../../../core/savesphere/savesphere-ink-settings.service';
import { SAVESPHERE } from '../../../core/savesphere/savesphere.token';
import { PreviewBackgroundChips, PreviewBackgroundTarget } from '../../../shared/components/preview-background/preview-background';
import { PdfCommentTools } from '../../../shared/components/item-comments/pdf-comment-tools';
import type { ItemCommentsState } from '../../../shared/components/item-comments/item-comments.state';
import { createInkToolState } from '../editor/ink-tool-state.factory';
import { SaveSphereAnnotationBar, inkToolFor } from './savesphere-pdf-annotation-bar';

type PanelTab = 'pages' | 'outline' | 'annotations';

/** Debounce of the find box, so a search starts when the reader pauses. */
const FIND_DEBOUNCE_MS = 200;

/**
 * The PDF reader of the SaveSphere viewer (32-SS4, Milestone 977, PD-225): a toolbar (page n of N, zoom, fit width and page, rotate, find with next, previous and a live count, the outline panel
 * toggle, the preview background) over the framework-free `PdfViewer` of `@dude-devtools/savesphere-pdf/viewer`, and the outline panel (page thumbnails, the PDF's own outline, the owner's
 * annotations, each of which jumps to its place). It renders only what the viewer reports and never touches the PDF; the bytes arrive as an input, already fetched with the owner's credentials. pdf.js,
 * the viewer and the worker load lazily (`PDF_RUNTIME_LOADER`) when this component starts, so they are separate chunks. The document is framed with the shared preview-background primitive, so it
 * keeps its own colors in every theme.
 */
@Component({
  selector: 'app-savesphere-pdf-reader',
  imports: [PreviewBackgroundChips, PreviewBackgroundTarget, SaveSphereAnnotationBar, PdfCommentTools],
  templateUrl: './savesphere-pdf-reader.html',
})
export class SaveSpherePdfReader {
  readonly bytes = input.required<Uint8Array>();
  readonly fileName = input('document.pdf');
  /** The item and attachment the PDF is, so its annotation layer can be opened (Milestone 978). Without them (or without a Hub) the PDF is read-only. */
  readonly itemId = input<string | null>(null);
  readonly attachmentId = input<string | null>(null);
  /** Where a search result opened the viewer (Milestone 988, PD-232): the page to show and, for an annotation hit, the annotation to select once its layer is open. Absent: the PDF opens at its start. */
  readonly jump = input<PdfJump | null>(null);

  /** The item's comments (PD-276): marks on the pages and the ways to choose a place for one. */
  readonly comments = input<ItemCommentsState | null>(null);
  readonly canComment = input(false);
  readonly focusThread = input<string | null>(null);

  private readonly loader = inject(PDF_RUNTIME_LOADER);
  private readonly injector = inject(Injector);
  private readonly frame = viewChild<ElementRef<HTMLElement>>('frame');
  private readonly thumbHost = viewChild<ElementRef<HTMLElement>>('thumbHost');
  private readonly findInput = viewChild<ElementRef<HTMLInputElement>>('findInput');
  private readonly port = inject(SAVESPHERE);
  private readonly docTransport = inject(SAVESPHERE_DOC_TRANSPORT);
  private readonly inkSettings = inject(SaveSphereInkSettings);

  protected readonly runtimeState = signal<'loading' | 'ready' | 'failed'>('loading');
  protected readonly phase = signal<'loading' | 'ready' | 'error'>('loading');
  protected readonly error = signal<PdfViewerError | null>(null);
  protected readonly page = signal(0);
  protected readonly pages = signal(0);
  protected readonly zoomPercent = signal(100);
  protected readonly zoomMode = signal<'custom' | 'fit-width' | 'fit-page'>('fit-width');
  protected readonly rotation = signal(0);
  protected readonly find = signal({ query: '', count: 0, current: -1, searching: false, truncated: false });
  protected readonly panelOpen = signal(false);
  protected readonly tab = signal<PanelTab>('pages');
  protected readonly outline = signal<readonly OutlineNode[]>([]);
  protected readonly collapsed = signal<ReadonlySet<string>>(new Set());
  protected readonly markers = signal<readonly AnnotationMarker[]>([]);
  protected readonly background = signal<PreviewBackground>('theme');
  /** A web link the reader clicked: shown with its address and opened only on a second, explicit click. */
  protected readonly pendingLink = signal<string | null>(null);

  // ---- Annotations (Milestone 978) -----------------------------------------------------------------------------------------------------------------
  protected readonly annotationSession = signal<SaveSphereAnnotationSession | null>(null);
  protected readonly tools = signal<AnnotationTools | null>(null);
  protected readonly inkToolState = signal<InkToolState | null>(null);
  protected readonly annotationNotice = signal<string | null>(null);
  protected readonly availability = computed<AnnotationAvailability>(() => this.annotationSession()?.availability() ?? { kind: 'checking' });
  protected readonly syncChip = computed(() => this.annotationSession()?.chip() ?? null);
  protected readonly layerNotice = computed(() => (this.availability().kind === 'ready' ? (this.annotationSession()?.notice ?? '') : ''));

  protected readonly outlineRows = computed(() => flattenOutline(this.outline(), this.collapsed()));
  protected readonly markerGroups = computed(() => groupMarkersByPage(this.markers()));
  protected readonly ready = computed(() => this.runtimeState() === 'ready' && this.phase() === 'ready');
  protected readonly findText = computed(() => {
    const f = this.find();
    if (f.query === '') return '';
    if (f.count === 0) return f.searching ? 'Searching…' : 'No matches';
    return `${f.current + 1} of ${f.count}${f.truncated ? '+' : ''}${f.searching ? ' …' : ''}`;
  });
  protected readonly failedMessage = 'The PDF viewer could not be loaded. Check your connection, then reload the page. The file is untouched and can still be downloaded.';

  private runtime: PdfRuntime | null = null;
  protected viewer: PdfViewer | null = null;
  private strip: ThumbnailStrip | null = null;
  private disposeViewer: (() => void) | null = null;
  private findTimer: ReturnType<typeof setTimeout> | undefined;
  private destroyed = false;
  private stopTools: (() => void) | null = null;
  private jumpRevealed = false;

  constructor() {
    afterNextRender(() => void this.start(), { injector: this.injector });
    // The tools exist once the viewer has loaded the document and the layer is open for exactly these bytes.
    effect(() => {
      const ready = this.ready();
      const availability = this.availability();
      const session = untracked(() => this.annotationSession());
      untracked(() => {
        if (ready && availability.kind === 'ready' && session !== null && this.tools() === null) this.startTools(session);
      });
    });
    // A search result's annotation is selected (outlined) once the tools exist; a layer that does not hold it just shows the page.
    effect(() => {
      const tools = this.tools();
      const jump = untracked(() => this.jump());
      if (tools !== null && jump !== null && jump.annotationId !== null && !this.jumpRevealed) {
        this.jumpRevealed = true;
        tools.reveal(jump.page - 1, jump.annotationId);
      }
    });
    // The layer is writable only while the Hub link is live.
    effect(() => {
      const writable = this.annotationSession()?.writable() ?? false;
      this.tools()?.state.dispatch({ type: 'writable', writable });
    });
    effect(() => {
      const host = this.thumbHost()?.nativeElement;
      const wanted = this.panelOpen() && this.tab() === 'pages' && this.ready();
      untracked(() => {
        this.strip?.destroy();
        this.strip = null;
        const runtime = this.runtime;
        if (wanted && host !== undefined && runtime !== null && this.viewer !== null) {
          this.strip = new runtime.ThumbnailStrip({ container: host, viewer: this.viewer, label: (i) => `Go to page ${i + 1}` });
          this.strip.revealCurrent();
        }
      });
    });
    inject(DestroyRef).onDestroy(() => this.teardown());
  }

  private async start(): Promise<void> {
    const container = this.frame()?.nativeElement;
    if (container === undefined) return;
    let runtime: PdfRuntime;
    try {
      runtime = await this.loader();
    } catch {
      if (!this.destroyed) this.runtimeState.set('failed');
      return;
    }
    if (this.destroyed) return;
    this.runtime = runtime;
    const { viewer, dispose } = runtime.createViewer({ container, label: `PDF: ${this.fileName()}`, onLinkClick: (url) => this.pendingLink.set(url) });
    this.viewer = viewer;
    this.disposeViewer = dispose;
    this.runtimeState.set('ready');
    this.openAnnotations();
    viewer.on('documentloaded', ({ numPages }) => {
      this.pages.set(numPages);
      this.phase.set('ready');
      // Opened from a search result: show the page the text was found on (the page is clamped to the document; a number that is out of range is the last page).
      const jump = this.jump();
      if (jump !== null && numPages > 0) viewer.scrollToPage(Math.min(jump.page, numPages) - 1);
      void viewer.getOutline().then((nodes) => { if (!this.destroyed) this.outline.set(nodes); });
    });
    viewer.on('pagechange', ({ pageIndex }) => this.page.set(pageIndex));
    viewer.on('zoomchange', (z) => {
      this.zoomPercent.set(Math.round(z.factor * 100));
      this.zoomMode.set(z.mode);
    });
    viewer.on('rotationchange', ({ rotation }) => this.rotation.set(rotation));
    viewer.on('error', (e) => {
      this.error.set(e);
      this.phase.set('error');
    });
    viewer.on('find', (s) => this.find.set({ query: s.query, count: s.count, current: s.current, searching: s.searching, truncated: s.truncated }));
    viewer.on('findrequest', () => this.focusFind());
    viewer.on('markerschange', ({ markers }) => this.markers.set(markers));
    // The bytes are handed to pdf.js, which transfers them to its worker: this reader opens them once.
    await viewer.load({ bytes: this.bytes() });
  }

  /** Starts the layer registration and the document session beside the viewer's load. The digest of the bytes begins before the buffer is handed to pdf.js (which transfers it). */
  private openAnnotations(): void {
    const itemId = this.itemId();
    const attachmentId = this.attachmentId();
    const session = new SaveSphereAnnotationSession({
      port: this.port,
      transport: this.docTransport,
      digest: globalThis.crypto?.subtle === undefined ? undefined : (algorithm, data) => globalThis.crypto.subtle.digest(algorithm, data as BufferSource),
      inkOrigin: INK_LOCAL_ORIGIN,
    });
    this.annotationSession.set(session);
    if (itemId === null || attachmentId === null) return;
    void session.open({ itemId, attachmentId, bytes: this.bytes() });
  }

  private startTools(session: SaveSphereAnnotationSession): void {
    const viewer = this.viewer;
    const layer = session.layer;
    const inkLayer = session.inkLayer;
    if (viewer === null || layer === null || inkLayer === null || this.destroyed) return;
    const { toolState, dispose } = createInkToolState(this.inkSettings);
    const detachPen = toolState.penTracker.attach(document);
    const state = new AnnotationToolState({ penSeen: toolState.get().penDetected, fingerOrMouse: toolState.get().drawWithFingerOrMouse, writable: session.writable() });
    const tools = new AnnotationTools({
      viewer,
      layer,
      inkLayer,
      inkFactory: createPdfInkSurfaceFactory({ toolState, onError: () => this.annotationNotice.set('That ink change could not be saved.'), onLimit: () => this.annotationNotice.set('This page reached its ink limit.') }),
      inkOrigins: [INK_LOCAL_ORIGIN],
      state,
      onNotice: (message) => this.annotationNotice.set(message),
    });
    // The ink tool state owns pen detection and the finger toggle (it is the note editor's, and persists the toggle); the tool state follows it and chooses its ink tool.
    const unsubscribeInk = toolState.subscribe((next, previous) => {
      if (next.penDetected && !previous.penDetected) state.dispatch({ type: 'pen-seen' });
      if (next.drawWithFingerOrMouse !== previous.drawWithFingerOrMouse) state.dispatch({ type: 'finger-or-mouse', on: next.drawWithFingerOrMouse });
      tools.refreshInk();
    });
    const unsubscribeTool = state.subscribe((next, previous) => {
      if (next.tool === previous.tool) return;
      const ink = inkToolFor(next.tool);
      if (ink !== null) toolState.setTool(ink);
      this.annotationNotice.set(null);
    });
    this.inkToolState.set(toolState);
    this.tools.set(tools);
    this.stopTools = () => {
      unsubscribeInk();
      unsubscribeTool();
      detachPen();
      dispose();
      tools.destroy();
    };
  }

  private teardown(): void {
    this.destroyed = true;
    clearTimeout(this.findTimer);
    this.stopTools?.();
    this.stopTools = null;
    this.annotationSession()?.destroy();
    this.strip?.destroy();
    this.strip = null;
    this.viewer?.destroy();
    this.viewer = null;
    this.disposeViewer?.();
    this.disposeViewer = null;
  }

  // ---- Toolbar -------------------------------------------------------------------------------------------------------------------------------------

  protected zoomIn(): void { this.viewer?.zoomIn(); }
  protected zoomOut(): void { this.viewer?.zoomOut(); }
  protected fitWidth(): void { this.viewer?.fitWidth(); }
  protected fitPage(): void { this.viewer?.fitPage(); }
  protected rotate(): void { this.viewer?.rotateBy(90); }

  protected goToPage(event: Event): void {
    const input = event.target as HTMLInputElement;
    const wanted = Math.trunc(Number(input.value));
    if (Number.isFinite(wanted) && wanted >= 1 && wanted <= this.pages()) this.viewer?.scrollToPage(wanted - 1);
    input.value = String(this.page() + 1);
  }

  protected togglePanel(): void {
    this.panelOpen.update((open) => !open);
  }

  protected selectTab(tab: PanelTab): void {
    this.tab.set(tab);
  }

  // ---- Find ----------------------------------------------------------------------------------------------------------------------------------------

  protected onFindInput(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    clearTimeout(this.findTimer);
    this.findTimer = setTimeout(() => (value.trim() === '' ? this.viewer?.findClear() : this.viewer?.find(value)), FIND_DEBOUNCE_MS);
  }

  protected onFindKey(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      clearTimeout(this.findTimer);
      const value = (event.target as HTMLInputElement).value;
      if (value.trim() !== '' && this.find().query === '') this.viewer?.find(value);
      else if (event.shiftKey) this.viewer?.findPrevious();
      else this.viewer?.findNext();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      (event.target as HTMLInputElement).value = '';
      this.viewer?.findClear();
      this.viewer?.scrollElement.focus();
    }
  }

  protected findNext(): void { this.viewer?.findNext(); }
  protected findPrevious(): void { this.viewer?.findPrevious(); }

  private focusFind(): void {
    const input = this.findInput()?.nativeElement;
    input?.focus();
    input?.select();
  }

  // ---- Outline panel ---------------------------------------------------------------------------------------------------------------------------------

  protected openOutline(node: { id: string }): void {
    const found = this.findNode(this.outline(), node.id);
    if (found === null) return;
    if (found.target !== null) this.viewer?.scrollToDestination(found.target);
    else if (found.url !== null) this.pendingLink.set(found.url);
  }

  protected toggleNode(id: string, event: Event): void {
    event.stopPropagation();
    this.collapsed.update((set) => {
      const next = new Set(set);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  protected jumpToMarker(marker: AnnotationMarker): void {
    const tools = this.tools();
    if (tools !== null && marker.kind !== 'ink') tools.reveal(marker.pageIndex, marker.id);
    else this.viewer?.scrollToPage(marker.pageIndex);
  }

  /** A short badge for the kind of an annotation in the panel (the word follows it, so the badge is decoration). */
  protected markerBadge(kind: AnnotationMarker['kind']): string {
    switch (kind) {
      case 'highlight': return 'Hl';
      case 'underline': return 'Ul';
      case 'strikeout': return 'St';
      case 'comment': return 'Cm';
      case 'textbox': return 'Tx';
      case 'ink': return 'Ink';
    }
  }

  protected markerKind(kind: AnnotationMarker['kind']): string {
    return kind === 'strikeout' ? 'strike-out' : kind === 'textbox' ? 'text box' : kind;
  }

  protected jumpToPage(pageIndex: number): void {
    this.viewer?.scrollToPage(pageIndex);
  }

  private findNode(nodes: readonly OutlineNode[], id: string): OutlineNode | null {
    for (const node of nodes) {
      if (node.id === id) return node;
      const inner = this.findNode(node.children, id);
      if (inner !== null) return inner;
    }
    return null;
  }

  // ---- Links -----------------------------------------------------------------------------------------------------------------------------------------

  /** The reader's second, explicit click: opens the address the PDF named, in a new tab with no opener. */
  protected openLink(): void {
    const url = this.pendingLink();
    this.pendingLink.set(null);
    if (url !== null && /^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener,noreferrer');
  }

  protected dismissLink(): void {
    this.pendingLink.set(null);
  }
}

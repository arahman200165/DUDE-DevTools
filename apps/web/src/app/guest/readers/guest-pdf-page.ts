import { ChangeDetectionStrategy, Component, DOCUMENT, DestroyRef, ElementRef, ViewEncapsulation, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import * as Y from 'yjs';
import { HubApiError } from '@dude-devtools/api-client/errors';
import { InkRenderer, outlinesToPathData } from '@dude-devtools/savesphere-ink';
import { AnnotationLayer } from '@dude-devtools/savesphere-pdf/annotations';
import {
  AnnotationTools, flattenOutline, groupMarkersByPage,
  type AnnotationMarker, type InkSurfaceFactory, type OutlineNode, type PdfViewer, type PdfViewerError, type ThumbnailStrip,
} from '@dude-devtools/savesphere-pdf/viewer';
import type { PreviewBackground } from '@dude-devtools/tool-engine/shared/components/preview-background/preview-background-style';
import { PDF_RUNTIME_LOADER, type PdfRuntime } from '../../core/savesphere/pdf/savesphere-pdf-runtime';
import { PreviewBackgroundChips, PreviewBackgroundTarget } from '../../shared/components/preview-background/preview-background';
import { GuestPdfAnnotator } from '../edit/guest-pdf-annotator';
import { GUEST_BYTES } from '../guest-api';
import { GUEST_CONTENT } from '../guest-content';
import { fromBase64 } from '../guest-labels';
import { GuestPresence } from '../guest-presence';
import { guestItemComments, GuestComments } from '../guest-comments';
import { ItemCommentsPanel } from '../../shared/components/item-comments/item-comments-panel';
import type { ItemCommentsState } from '../../shared/components/item-comments/item-comments.state';
import { PdfCommentTools } from '../../shared/components/item-comments/pdf-comment-tools';

type PanelTab = 'pages' | 'outline' | 'notes';

const FIND_DEBOUNCE_MS = 200;
const SVG_NS = 'http://www.w3.org/2000/svg';

/** The strokes of one page, drawn and nothing else: no ink controller, so no pointer can change them. */
const viewInk: InkSurfaceFactory = ({ container, store }) => {
  const doc = container.ownerDocument;
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '100%');
  svg.setAttribute('height', '100%');
  svg.setAttribute('aria-hidden', 'true');
  const strokes = store.strokes();
  const auto = new Set(strokes.filter((stroke) => stroke.color === 'auto').map((stroke) => stroke.id));
  for (const path of new InkRenderer().paths(strokes)) {
    const element = doc.createElementNS(SVG_NS, 'path');
    element.setAttribute('d', outlinesToPathData(path.outlines));
    element.setAttribute('fill', auto.has(path.id) ? 'currentColor' : path.color);
    element.setAttribute('fill-opacity', String(path.opacity));
    if (path.transform) element.setAttribute('transform', `matrix(${path.transform.join(' ')})`);
    svg.appendChild(element);
  }
  container.appendChild(svg);
  return {
    destroy: () => svg.remove(),
    refresh: () => undefined,
    selection: () => [],
    selectionBounds: () => undefined,
    clearSelection: () => undefined,
    deleteSelection: () => false,
    moveSelection: () => false,
    subscribe: () => () => undefined,
  };
};

/**
 * A shared PDF (32-SS6, Milestone 1064, PD-278): the PDF package's viewer over bytes from the guest attachments route. View only, its annotation layer is built from the guest document route, the tools stay
 * in their read-only state and there is no document session, so nothing can be written or sent. A signed-in guest who may `edit` gets the annotator instead (1071), a lazy chunk of its own. No `wasmUrl` is
 * given and pdf.js evaluates nothing (the guest CSP).
 */
@Component({
  selector: 'guest-pdf-page',
  imports: [RouterLink, PreviewBackgroundChips, PreviewBackgroundTarget, GuestPdfAnnotator, GuestPresence, ItemCommentsPanel, PdfCommentTools],
  templateUrl: './guest-pdf-page.html',
  // The viewer builds its page layers itself; a comment or text box of a read-only layer offers no handle.
  styles: ['guest-pdf-page { display: block; } guest-pdf-page:not([data-annotate]) .pdfa-grip, guest-pdf-page:not([data-annotate]) .pdfa-handle { display: none !important; }'],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[attr.data-annotate]': "annotating() ? '' : null" },
})
export class GuestPdfPage {
  protected readonly content = inject(GUEST_CONTENT);
  private readonly bytes = inject(GUEST_BYTES);
  private readonly loader = inject(PDF_RUNTIME_LOADER);
  private readonly document = inject(DOCUMENT);
  private readonly frame = viewChild.required<ElementRef<HTMLElement>>('frame');
  private readonly thumbHost = viewChild<ElementRef<HTMLElement>>('thumbHost');
  private readonly findInput = viewChild<ElementRef<HTMLInputElement>>('findInput');

  readonly itemId = input.required<string>();
  readonly attachmentId = input.required<string>();
  /** A comment thread to go to (a link from the item page). */
  readonly comment = input<string | undefined>(undefined);

  private readonly commentsGateway = inject(GuestComments);
  /** The item's comments; null on a public link's page. */
  protected readonly comments = signal<ItemCommentsState | null>(null);
  protected readonly canComment = signal(false);

  protected readonly tabs: readonly { id: PanelTab; label: string }[] = [{ id: 'pages', label: 'Pages' }, { id: 'outline', label: 'Contents' }, { id: 'notes', label: 'Notes' }];
  protected readonly fileName = signal<string | null>(null);
  protected readonly canDownload = signal(false);
  /** The guest may change the notes on this PDF. */
  protected readonly annotating = signal(false);
  protected readonly annotationDocId = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly notesError = signal(false);
  protected readonly ready = signal(false);
  protected readonly page = signal(0);
  protected readonly pages = signal(0);
  protected readonly zoomPercent = signal(100);
  protected readonly find = signal({ query: '', count: 0, current: -1, searching: false, truncated: false });
  protected readonly panelOpen = signal(false);
  protected readonly tab = signal<PanelTab>('pages');
  protected readonly outline = signal<readonly OutlineNode[]>([]);
  protected readonly collapsed = signal<ReadonlySet<string>>(new Set());
  protected readonly markers = signal<readonly AnnotationMarker[]>([]);
  protected readonly background = signal<PreviewBackground>('theme');
  /** A web link the reader clicked: opened only on a second, explicit click. */
  protected readonly pendingLink = signal<string | null>(null);
  protected readonly outlineRows = computed(() => flattenOutline(this.outline(), this.collapsed()));
  protected readonly markerGroups = computed(() => groupMarkersByPage(this.markers()));
  protected readonly findText = computed(() => {
    const found = this.find();
    if (found.query === '') return '';
    if (found.count === 0) return found.searching ? 'Searching…' : 'No matches';
    return `${found.current + 1} of ${found.count}${found.truncated ? '+' : ''}`;
  });

  protected viewer: PdfViewer | null = null;
  private runtime: PdfRuntime | null = null;
  private tools: AnnotationTools | null = null;
  /** The annotator's tools, which it owns and destroys. */
  protected editTools: AnnotationTools | null = null;
  private strip: ThumbnailStrip | null = null;
  private findTimer: ReturnType<typeof setTimeout> | undefined;
  private generation = 0;
  private teardowns: (() => void)[] = [];

  constructor() {
    effect(() => {
      this.itemId();
      this.attachmentId();
      this.frame();
      untracked(() => void this.load());
    });
    effect(() => {
      const host = this.thumbHost()?.nativeElement;
      const wanted = this.ready();
      untracked(() => {
        this.strip?.destroy();
        this.strip = null;
        if (wanted && host && this.runtime && this.viewer) {
          this.strip = new this.runtime.ThumbnailStrip({ container: host, viewer: this.viewer, label: (i) => `Go to page ${i + 1}` });
          this.strip.revealCurrent();
        }
      });
    });
    inject(DestroyRef).onDestroy(() => this.close());
  }

  protected async load(): Promise<void> {
    this.close();
    const generation = this.generation;
    const itemId = this.itemId();
    const attachmentId = this.attachmentId();
    this.error.set(null);
    this.notesError.set(false);
    this.fileName.set(null);
    this.canDownload.set(false);
    this.annotating.set(false);
    this.annotationDocId.set(null);
    this.comments.set(null);
    this.canComment.set(false);
    try {
      const [item, attachments] = await Promise.all([this.content.item(itemId), this.content.attachments(itemId)]);
      if (generation !== this.generation) return;
      const file = attachments.find((entry) => entry.id === attachmentId && entry.mediaType.toLowerCase() === 'application/pdf');
      if (!file) {
        this.error.set('This PDF is not shared with you.');
        return;
      }
      this.fileName.set(file.name);
      this.canDownload.set(item.capabilities.includes('download'));
      if (!this.content.isPublic) {
        this.canComment.set(item.capabilities.includes('comment'));
        this.comments.set(guestItemComments(itemId, this.commentsGateway, this.content));
      }
      const annotating = !this.content.isPublic && item.capabilities.includes('edit');
      this.annotationDocId.set(file.annotationDocId);
      this.annotating.set(annotating);
      // The annotator reads the layer over its own socket.
      const [runtime, blob, notes] = await Promise.all([this.loader(), this.bytes(this.content.viewUrl(itemId, attachmentId)), this.loadNotes(itemId, annotating ? null : file.annotationDocId)]);
      const data = new Uint8Array(await blob.arrayBuffer());
      if (generation !== this.generation) {
        notes?.destroy();
        return;
      }
      await this.open(runtime, data, file.name, notes);
    } catch (error) {
      if (generation !== this.generation) return;
      this.error.set(error instanceof HubApiError ? this.content.failed(error) : 'The PDF could not be opened. Check your connection, then try again.');
    }
  }

  /** The annotation layer as a local document, or null when there is none (or it cannot be read: the PDF still opens). */
  private async loadNotes(itemId: string, docId: string | null): Promise<Y.Doc | null> {
    if (docId === null) return null;
    try {
      const { stateBase64 } = await this.content.document(itemId, docId);
      const doc = new Y.Doc();
      Y.applyUpdate(doc, fromBase64(stateBase64));
      return doc;
    } catch (error) {
      if (!(error instanceof HubApiError && error.status === 404)) {
        this.content.failed(error);
        this.notesError.set(true);
      }
      return null;
    }
  }

  private async open(runtime: PdfRuntime, data: Uint8Array, name: string, notes: Y.Doc | null): Promise<void> {
    this.runtime = runtime;
    const { viewer, dispose } = runtime.createViewer({ container: this.frame().nativeElement, label: `PDF: ${name}`, onLinkClick: (url) => this.pendingLink.set(url) });
    this.viewer = viewer;
    const offs = [
      viewer.on('documentloaded', ({ numPages }) => {
        this.pages.set(numPages);
        this.ready.set(true);
        void viewer.getOutline().then((nodes) => {
          if (this.viewer === viewer) this.outline.set(nodes);
        });
      }),
      viewer.on('pagechange', ({ pageIndex }) => this.page.set(pageIndex)),
      viewer.on('zoomchange', (zoom) => this.zoomPercent.set(Math.round(zoom.factor * 100))),
      viewer.on('error', (error: PdfViewerError) => this.error.set(error.message)),
      viewer.on('find', (state) => this.find.set(state)),
      viewer.on('findrequest', () => this.findInput()?.nativeElement.focus()),
      viewer.on('markerschange', ({ markers }) => this.markers.set(markers)),
    ];
    // The tools' default state is read only (no `writable` is ever dispatched).
    if (notes) this.tools = new AnnotationTools({ viewer, layer: new AnnotationLayer(notes), inkFactory: viewInk });
    this.teardowns = [
      () => this.tools?.destroy(),
      () => offs.forEach((off) => off()),
      () => viewer.destroy(),
      dispose,
      () => notes?.destroy(),
    ];
    await viewer.load({ bytes: data });
  }

  private close(): void {
    this.generation++;
    clearTimeout(this.findTimer);
    this.strip?.destroy();
    this.strip = null;
    for (const teardown of this.teardowns.splice(0)) teardown();
    this.tools = null;
    this.editTools = null;
    this.viewer = null;
    this.ready.set(false);
    this.page.set(0);
    this.pages.set(0);
    this.outline.set([]);
    this.markers.set([]);
    this.pendingLink.set(null);
  }

  protected goToPage(event: Event): void {
    const field = event.target as HTMLInputElement;
    const wanted = Math.trunc(Number(field.value));
    if (wanted >= 1 && wanted <= this.pages()) this.viewer?.scrollToPage(wanted - 1);
    field.value = String(this.page() + 1);
  }

  protected onFindInput(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    clearTimeout(this.findTimer);
    this.findTimer = setTimeout(() => (value.trim() === '' ? this.viewer?.findClear() : this.viewer?.find(value)), FIND_DEBOUNCE_MS);
  }

  protected onFindKey(event: KeyboardEvent): void {
    const field = event.target as HTMLInputElement;
    if (event.key === 'Enter') {
      event.preventDefault();
      clearTimeout(this.findTimer);
      if (field.value.trim() !== '' && this.find().query !== field.value) this.viewer?.find(field.value);
      else if (event.shiftKey) this.viewer?.findPrevious();
      else this.viewer?.findNext();
    } else if (event.key === 'Escape') {
      field.value = '';
      this.viewer?.findClear();
      this.viewer?.scrollElement.focus();
    }
  }

  protected toggleNode(id: string): void {
    this.collapsed.update((set) => {
      const next = new Set(set);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  protected openOutline(id: string): void {
    const node = findNode(this.outline(), id);
    if (node?.target) this.viewer?.scrollToDestination(node.target);
    else if (node?.url) this.pendingLink.set(node.url);
  }

  protected jumpToMarker(marker: AnnotationMarker): void {
    const tools = this.editTools ?? this.tools;
    if (tools && marker.kind !== 'ink') tools.reveal(marker.pageIndex, marker.id);
    else this.viewer?.scrollToPage(marker.pageIndex);
  }

  protected markerKind(marker: AnnotationMarker): string {
    const words: Partial<Record<AnnotationMarker['kind'], string>> = { highlight: 'Highlight', underline: 'Underline', strikeout: 'Strike-out', comment: 'Comment', textbox: 'Text box', ink: 'Drawing' };
    return words[marker.kind] ?? marker.kind;
  }

  protected openLink(): void {
    const url = this.pendingLink();
    this.pendingLink.set(null);
    if (url !== null && /^https?:\/\//i.test(url)) this.document.defaultView?.open(url, '_blank', 'noopener,noreferrer');
  }
}

function findNode(nodes: readonly OutlineNode[], id: string): OutlineNode | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    const inner = findNode(node.children, id);
    if (inner !== null) return inner;
  }
  return null;
}

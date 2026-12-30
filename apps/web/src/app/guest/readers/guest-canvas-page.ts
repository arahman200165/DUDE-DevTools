import { ChangeDetectionStrategy, Component, DOCUMENT, DestroyRef, ElementRef, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import * as Y from 'yjs';
import { CanvasStore, CardPreviewCache, cardItemId, fragmentRuns } from '@dude-devtools/savesphere-canvas';
import { CanvasView, DEFAULT_RENDERERS, bindCardCache, createTextRenderer, type ViewInteraction } from '@dude-devtools/savesphere-canvas/engine';
import { CanvasBitmapCache, checkDecodedSize, type DecodedBitmap } from '@dude-devtools/savesphere-editor/canvas-bitmap-cache';
import { readCanvasColors } from '../../core/savesphere/canvas/canvas-colors';
import { GuestCanvasEditor } from '../edit/guest-canvas-editor';
import { GUEST_BYTES } from '../guest-api';
import { GUEST_CONTENT } from '../guest-content';
import { fromBase64 } from '../guest-labels';
import { guestCardLabel, guestCardRenderer, guestCardSource } from './guest-canvas-cards';
import { GuestPresence } from '../guest-presence';
import { guestItemComments, GuestComments } from '../guest-comments';
import { ItemCommentsPanel } from '../../shared/components/item-comments/item-comments-panel';
import type { ItemCommentsState } from '../../shared/components/item-comments/item-comments.state';
import { CanvasCommentTools } from '../../shared/components/item-comments/canvas-comment-tools';

const PAN_STEP = 64;
const ZOOM_STEP = 1.2;

interface ContentRow {
  readonly id: string;
  readonly text: string;
  /** A shared item the card opens. */
  readonly itemId?: string;
}

async function decode(url: string): Promise<DecodedBitmap> {
  const image = new Image();
  image.src = url;
  await image.decode();
  const verdict = checkDecodedSize(image.naturalWidth, image.naturalHeight);
  if (!verdict.ok) throw new Error(verdict.reason);
  const bitmap = await createImageBitmap(image);
  return { bitmap, width: bitmap.width, height: bitmap.height };
}

/**
 * A shared canvas (32-SS6, Milestone 1064, PD-278). View only, the canvas package's renderer over a local document built from the Hub's answer, with pan and zoom by pointer, wheel and keyboard: no
 * interaction controller and no document session, so nothing can be changed or sent, and the list under the canvas says the same content in text for a screen reader. A signed-in guest who may `edit`
 * gets the editor instead (1071), a lazy chunk of its own.
 */
@Component({
  selector: 'guest-canvas-page',
  imports: [RouterLink, GuestCanvasEditor, GuestPresence, ItemCommentsPanel, CanvasCommentTools],
  template: `
    <nav aria-label="Back" class="text-xs"><a class="text-accent" [routerLink]="content.itemLink(itemId())">← Back to the item</a></nav>
    <h1 class="mt-2 text-lg font-semibold break-words">{{ title() ?? 'Canvas' }}</h1>
    @if (!content.isPublic && title() !== null) {
      @defer (on immediate) {
        <guest-presence class="block" [itemId]="itemId()" (commentsChanged)="comments()?.refresh()" />
      }
    }
    @if (error(); as message) {
      <div role="alert" class="mt-3 rounded-sm border border-border bg-panel p-3 text-sm">
        <p class="text-error">{{ message }}</p>
        <button type="button" class="mt-2 dude-chip dude-chip-off" (click)="load()">Try again</button>
      </div>
    } @else if (!ready() && !editable()) {
      <p role="status" class="mt-3 text-sm text-text-muted">Loading…</p>
    }
    @if (editable()) {
      @defer (on immediate) {
        <guest-canvas-editor class="mt-2 block" [itemId]="itemId()" [images]="images()" [comments]="comments()" [canComment]="canComment()" [focusThread]="comment()" (accessChanged)="load()" />
      } @placeholder {
        <p class="mt-3 text-sm text-text-muted">Loading…</p>
      } @error {
        <p role="alert" class="mt-3 text-sm text-error">The editor could not be loaded. Reload the page to try again.</p>
      }
    }
    <div role="toolbar" aria-label="Canvas view" class="mt-2 flex flex-wrap items-center gap-1 text-xs" [hidden]="!ready()">
      <button type="button" class="dude-chip dude-chip-off" aria-label="Zoom out" (click)="zoom(false)">&minus;</button>
      <span class="min-w-10 text-center" aria-live="polite">{{ zoomPercent() }}%</span>
      <button type="button" class="dude-chip dude-chip-off" aria-label="Zoom in" (click)="zoom(true)">+</button>
      <button type="button" class="dude-chip dude-chip-off" (click)="fit()">Fit</button>
    </div>
    @if (comments(); as state) {
      @if (surface(); as shown) {
        @defer (on immediate) {
          <app-canvas-comment-tools class="block" [view]="shown.view" [store]="shown.store" [comments]="state" [canComment]="canComment()" [focusThread]="comment()" />
        }
      }
    }
    <div #host class="mt-2 overflow-hidden rounded-sm border border-border focus-within:ring-2 focus-within:ring-accent" style="height: 70vh" [hidden]="!ready()"></div>
    @if (ready()) {
      <details class="mt-3 text-sm">
        <summary>Canvas contents</summary>
        <ul class="mt-1" aria-label="Canvas contents">
          @for (row of contents(); track row.id) {
            <li class="whitespace-pre-wrap break-words">
              @if (row.itemId) {
                <a class="text-accent underline" [routerLink]="content.itemLink(row.itemId)">{{ row.text }}</a>
              } @else {
                {{ row.text }}
              }
            </li>
          } @empty {
            <li class="text-text-muted">This canvas is empty.</li>
          }
        </ul>
      </details>
    }
    @if (comments(); as state) {
      @defer (on immediate) {
        <app-item-comments class="mt-4 block" [state]="state" [canComment]="canComment()" />
      } @error {
        <p role="alert" class="mt-4 text-sm text-error">The comments could not be loaded. Reload the page to try again.</p>
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GuestCanvasPage {
  protected readonly content = inject(GUEST_CONTENT);
  private readonly bytes = inject(GUEST_BYTES);
  private readonly router = inject(Router);
  private readonly document = inject(DOCUMENT);
  private readonly host = viewChild.required<ElementRef<HTMLElement>>('host');

  readonly itemId = input.required<string>();
  /** A comment thread to go to (a link from the item page). */
  readonly comment = input<string | undefined>(undefined);

  private readonly commentsGateway = inject(GuestComments);
  /** The item's comments; null on a public link's page. */
  protected readonly comments = signal<ItemCommentsState | null>(null);
  protected readonly canComment = signal(false);
  /** The read-only view on screen, for the comment marks. */
  protected readonly surface = signal<{ readonly view: CanvasView; readonly store: CanvasStore } | null>(null);

  protected readonly title = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly ready = signal(false);
  protected readonly zoomPercent = signal(100);
  protected readonly contents = signal<readonly ContentRow[]>([]);
  protected readonly editable = signal(false);
  protected readonly images = signal<ReadonlyMap<string, string>>(new Map());

  private view: CanvasView | null = null;
  private generation = 0;
  private teardowns: (() => void)[] = [];

  constructor() {
    effect(() => {
      this.itemId();
      this.host();
      untracked(() => void this.load());
    });
    // A change of the system appearance rewrites the root's data attributes: read the tokens again.
    const Observer = this.document.defaultView?.MutationObserver;
    const observer = Observer ? new Observer(() => this.view?.refreshColors()) : null;
    observer?.observe(this.document.documentElement, { attributes: true });
    inject(DestroyRef).onDestroy(() => {
      observer?.disconnect();
      this.close();
    });
  }

  protected async load(): Promise<void> {
    this.close();
    const generation = this.generation;
    const itemId = this.itemId();
    this.error.set(null);
    this.ready.set(false);
    this.title.set(null);
    this.editable.set(false);
    this.comments.set(null);
    this.canComment.set(false);
    try {
      const [item, attachments] = await Promise.all([this.content.item(itemId), this.content.attachments(itemId)]);
      if (generation !== this.generation) return;
      this.title.set(item.title || 'Untitled');
      if (!this.content.isPublic) {
        this.canComment.set(item.capabilities.includes('comment'));
        this.comments.set(guestItemComments(itemId, this.commentsGateway, this.content));
      }
      this.images.set(new Map(attachments.flatMap((file) => (file.sha256 === undefined ? [] : [[file.sha256, file.id] as const]))));
      // The editor reads the canvas over its own socket.
      if (!this.content.isPublic && item.capabilities.includes('edit')) {
        this.editable.set(true);
        return;
      }
      const document = await this.content.document(itemId);
      if (generation !== this.generation) return;
      this.open(itemId, fromBase64(document.stateBase64), this.images());
    } catch (error) {
      if (generation === this.generation) this.error.set(this.content.failed(error));
    }
  }

  private open(itemId: string, state: Uint8Array, images: ReadonlyMap<string, string>): void {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, state);
    const store = new CanvasStore(doc);
    const urls: string[] = [];
    let closed = false;
    const bitmaps = new CanvasBitmapCache({
      resolveUrl: async (sha) => {
        const attachmentId = images.get(sha);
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
    const view = new CanvasView({
      store,
      colors: () => readCanvasColors(this.document.documentElement),
      images: (sha) => bitmaps.resolve(sha),
      oneFingerPan: true,
      domRenderers: { ...DEFAULT_RENDERERS, text: createTextRenderer(), card: guestCardRenderer(cards, (id) => void this.router.navigate(this.content.itemLink(id))) },
      ports: { prefersReducedMotion: () => this.document.documentElement.getAttribute('data-motion') === 'reduce' },
    });
    this.view = view;
    view.mount(element);
    view.setInteraction(this.panning(view));
    const root = view.element!;
    root.setAttribute('role', 'application');
    root.setAttribute('aria-roledescription', 'canvas');
    root.setAttribute('aria-label', 'Canvas, view only. Arrow keys pan, plus and minus zoom, 0 shows everything.');
    const list = (): void => this.contents.set(describe(store, cards));
    this.teardowns = [
      view.onCameraChange((camera) => this.zoomPercent.set(Math.round(camera.zoom * 100))),
      bindCardCache(store, cards, (ids) => view.markDomDirty(ids)),
      cards.onChange(list),
      () => {
        closed = true;
        view.destroy();
        cards.dispose();
        bitmaps.destroy();
        for (const url of urls) URL.revokeObjectURL(url);
        store.dispose();
        doc.destroy();
      },
    ];
    list();
    view.fit();
    this.ready.set(true);
    this.surface.set({ view, store });
  }

  /** Dragging with a mouse or pen pans (touch already does); the keyboard pans and zooms. */
  private panning(view: CanvasView): ViewInteraction {
    let last: { id: number; x: number; y: number } | null = null;
    return {
      pointer: (sample) => {
        if (sample.type === 'down') {
          if (sample.button !== 0 || sample.kind === 'touch') return false;
          last = { id: sample.id, x: sample.x, y: sample.y };
          return true;
        }
        if (last === null || last.id !== sample.id) return false;
        if (sample.type === 'move') {
          view.panBy(sample.x - last.x, sample.y - last.y);
          last = { id: sample.id, x: sample.x, y: sample.y };
        } else last = null;
        return true;
      },
      cancel: () => (last = null),
      key: (event) => {
        if (event.ctrlKey || event.metaKey || event.altKey) return false;
        const step = event.shiftKey ? PAN_STEP * 4 : PAN_STEP;
        switch (event.key) {
          case 'ArrowLeft': view.panBy(step, 0); return true;
          case 'ArrowRight': view.panBy(-step, 0); return true;
          case 'ArrowUp': view.panBy(0, step); return true;
          case 'ArrowDown': view.panBy(0, -step); return true;
          case '+': case '=': this.zoom(true); return true;
          case '-': this.zoom(false); return true;
          case '0': this.fit(); return true;
          default: return false;
        }
      },
    };
  }

  protected zoom(closer: boolean): void {
    this.view?.zoomStep(closer ? ZOOM_STEP : 1 / ZOOM_STEP);
  }

  protected fit(): void {
    this.view?.fit();
  }

  private close(): void {
    this.generation++;
    for (const teardown of this.teardowns.splice(0)) teardown();
    this.view = null;
    this.surface.set(null);
    this.contents.set([]);
  }
}

/** The canvas in words: its text, frames and cards in drawing order, then how many images, shapes and drawings it holds. */
function describe(store: CanvasStore, cards: CardPreviewCache): ContentRow[] {
  const rows: ContentRow[] = [];
  const counts = new Map<string, number>();
  for (const element of store.list()) {
    if (element.kind === 'text') {
      const fragment = store.fragment(element.id);
      const text = fragment ? fragmentRuns(fragment).map((runs) => runs.map((run) => run.t).join('')).join('\n').trim() : '';
      if (text !== '') rows.push({ id: element.id, text });
    } else if (element.kind === 'frame') {
      const title = element.style?.title;
      rows.push({ id: element.id, text: typeof title === 'string' && title !== '' ? `Frame: ${title}` : 'Frame' });
    } else if (element.kind === 'card') {
      const preview = cards.peekCard(element);
      const itemId = preview.state === 'ready' ? cardItemId(element) : undefined;
      rows.push({ id: element.id, text: guestCardLabel(preview), ...(itemId === undefined ? {} : { itemId }) });
    } else counts.set(element.kind, (counts.get(element.kind) ?? 0) + 1);
  }
  const words: Record<string, string> = { image: 'image', shape: 'shape', connector: 'connector', ink: 'pen stroke' };
  for (const [kind, count] of counts) rows.push({ id: `count:${kind}`, text: `${count} ${words[kind] ?? kind}${count === 1 ? '' : 's'}` });
  return rows;
}

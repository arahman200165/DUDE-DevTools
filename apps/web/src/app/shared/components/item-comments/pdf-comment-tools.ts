import { ChangeDetectionStrategy, Component, DOCUMENT, effect, inject, input, signal, untracked } from '@angular/core';
import type { SaveSphereCommentThread } from '@dude-devtools/contracts/hub/savesphere-comments.schema';
import { quadViewportRect, rectToQuad, type PdfViewer } from '@dude-devtools/savesphere-pdf/viewer';
import type { ItemCommentsState } from './item-comments.state';

const MIN_AREA = 4;
const MAX_QUADS = 64;
const QUOTE_MAX = 2_000;
const DETAIL_MAX = 80;

type PdfThread = SaveSphereCommentThread & { anchor: { kind: 'pdf' } };

/**
 * Comments on a PDF's pages (32-SS6, Milestone 1075, PD-276), for the guest and the owner reader: choosing selected text, a dragged area or the whole page (the keyboard's way to a place) and drawing the
 * threads' marks over the rendered pages. A mark is an element of the viewer's page, never a PDF annotation: nothing is written to the file or its annotation layer.
 */
@Component({
  selector: 'app-pdf-comment-tools',
  template: `
    @if (canComment()) {
      <div role="group" aria-label="Comment on the PDF" class="flex flex-wrap items-center gap-1 text-xs">
        <button type="button" class="dude-chip dude-chip-off" (mousedown)="$event.preventDefault()" (click)="useSelection()">Comment on selected text</button>
        <button type="button" class="dude-chip" [class]="area() ? 'dude-chip-on' : 'dude-chip-off'" [attr.aria-pressed]="area()" (click)="area.set(!area())">Comment on an area</button>
        <button type="button" class="dude-chip dude-chip-off" (click)="usePage()">Comment on this page</button>
        <span role="status" class="text-text-muted">{{ area() ? 'Drag a rectangle on a page. Escape cancels.' : notice() }}</span>
      </div>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown.escape)': 'area.set(false)' },
})
export class PdfCommentTools {
  private readonly document = inject(DOCUMENT);

  readonly viewer = input.required<PdfViewer>();
  readonly comments = input.required<ItemCommentsState>();
  readonly attachmentId = input.required<string>();
  /** The page on screen, from 0. */
  readonly page = input(0);
  readonly canComment = input(false);
  /** A thread to go to once it is read (a link from the item page). */
  readonly focusThread = input<string | null | undefined>(null);

  protected readonly area = signal(false);
  protected readonly notice = signal('');
  private readonly layers = new Map<number, HTMLElement>();
  private focusWanted: string | null = null;
  private arrived = false;

  constructor() {
    effect((onCleanup) => {
      const viewer = this.viewer();
      const offs = [
        viewer.on('pagerender', ({ pageIndex }) => this.draw(pageIndex)),
        viewer.on('pageunrender', ({ pageIndex }) => this.erase(pageIndex)),
      ];
      onCleanup(() => {
        offs.forEach((off) => off());
        for (const index of [...this.layers.keys()]) this.erase(index);
        untracked(() => this.comments().setLocated('pdf', new Set()));
      });
    });
    effect(() => {
      this.viewer();
      const comments = this.comments();
      const threads = this.threads();
      comments.active();
      this.area();
      untracked(() => {
        comments.setLocated('pdf', new Set(threads.map((thread) => thread.id)));
        for (const rendered of this.viewer().getRenderedPages()) this.draw(rendered.pageIndex);
      });
    });
    let seen: object | null | undefined;
    effect(() => {
      const comments = this.comments();
      const request = comments.reveal();
      if (seen === undefined) seen = request;
      if (request === null || request === seen) return;
      seen = request;
      untracked(() => this.jump(request.threadId));
    });
    effect(() => {
      const wanted = this.focusThread();
      if (!wanted || this.arrived || !this.threads().some((thread) => thread.id === wanted)) return;
      this.arrived = true;
      untracked(() => this.comments().show(wanted));
    });
  }

  private threads(): PdfThread[] {
    const attachmentId = this.attachmentId();
    return (this.comments().threads() ?? []).filter((thread): thread is PdfThread => thread.anchor.kind === 'pdf' && thread.anchor.attachmentId === attachmentId && !thread.orphaned);
  }

  protected useSelection(): void {
    const found = this.viewer().selectionToAnchors()[0];
    if (!found) return this.notice.set('Select text on a page first.');
    this.notice.set('');
    const text = found.quote.exact;
    this.comments().propose({
      anchor: { kind: 'pdf', attachmentId: this.attachmentId(), page: found.pageIndex, quads: found.quads.slice(0, MAX_QUADS), quote: text.slice(0, QUOTE_MAX) },
      about: `the selected text on page ${found.pageIndex + 1}`,
      detail: text.length > DETAIL_MAX ? `${text.slice(0, DETAIL_MAX)}…` : text,
    });
  }

  protected usePage(): void {
    const index = this.page();
    const transform = this.viewer().getPageTransform(index);
    if (!transform) return;
    this.area.set(false);
    this.choose(index, rectToQuad(transform, { left: 0, top: 0, right: transform.width, bottom: transform.height }), `page ${index + 1}`);
  }

  private choose(page: number, quad: ReturnType<typeof rectToQuad>, about: string): void {
    this.notice.set('');
    this.comments().propose({ anchor: { kind: 'pdf', attachmentId: this.attachmentId(), page, quads: [quad] }, about });
  }

  private erase(index: number): void {
    this.layers.get(index)?.remove();
    this.layers.delete(index);
  }

  private draw(index: number): void {
    this.erase(index);
    const rendered = this.viewer().getRenderedPages().find((entry) => entry.pageIndex === index);
    if (!rendered) return;
    const doc = this.document;
    const area = this.area();
    const active = this.comments().active();
    const layer = doc.createElement('div');
    layer.setAttribute('data-comment-layer', '');
    layer.style.cssText = 'position:absolute;inset:0;z-index:5;';
    layer.style.pointerEvents = area ? 'auto' : 'none';
    if (area) {
      layer.style.cursor = 'crosshair';
      layer.style.touchAction = 'none';
      layer.addEventListener('pointerdown', (event) => this.drag(layer, index, event));
    }
    let focus: HTMLElement | null = null;
    for (const thread of this.threads()) {
      if (thread.anchor.page !== index || (thread.resolved !== null && thread.id !== active)) continue;
      const rects = thread.anchor.quads.map((quad) => quadViewportRect(rendered.transform, quad));
      for (const rect of rects) {
        const box = doc.createElement('div');
        box.className = `rounded-sm border-2 ${thread.id === active ? 'border-accent' : 'border-warning'}`;
        box.style.cssText = `position:absolute;left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;pointer-events:none;`;
        layer.appendChild(box);
      }
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'dude-chip dude-chip-on';
      button.textContent = String(thread.comments.length);
      button.setAttribute('aria-label', `Comment on page ${index + 1} by ${thread.comments[0]?.author.name ?? 'someone'}`);
      button.setAttribute('data-comment-marker', thread.id);
      button.style.cssText = `position:absolute;left:${rects[0]!.left + rects[0]!.width}px;top:${rects[0]!.top}px;pointer-events:auto;`;
      button.addEventListener('click', () => this.comments().activate(thread.id));
      layer.appendChild(button);
      if (thread.id === this.focusWanted) focus = button;
    }
    rendered.element.appendChild(layer);
    this.layers.set(index, layer);
    if (focus) {
      this.focusWanted = null;
      focus.focus({ preventScroll: true });
    }
  }

  private jump(threadId: string): void {
    const thread = this.threads().find((entry) => entry.id === threadId);
    if (!thread) return;
    const [x, y] = thread.anchor.quads[0]!;
    this.focusWanted = threadId;
    this.viewer().scrollToDestination({ pageIndex: thread.anchor.page, x: x!, y: y! });
    this.viewer().scrollElement.scrollIntoView?.({ block: 'nearest' });
    if (this.layers.has(thread.anchor.page)) this.draw(thread.anchor.page);
  }

  private drag(layer: HTMLElement, index: number, down: PointerEvent): void {
    if (down.button !== 0 || (down.target as Element).closest('button')) return;
    down.preventDefault();
    down.stopPropagation();
    const origin = layer.getBoundingClientRect();
    const [startX, startY] = [down.clientX - origin.left, down.clientY - origin.top];
    const band = this.document.createElement('div');
    band.className = 'border-2 border-accent';
    band.style.position = 'absolute';
    layer.appendChild(band);
    layer.setPointerCapture?.(down.pointerId);
    const rect = (event: PointerEvent): { left: number; top: number; right: number; bottom: number } => {
      const x = Math.min(Math.max(event.clientX - origin.left, 0), origin.width || Number.MAX_SAFE_INTEGER);
      const y = Math.min(Math.max(event.clientY - origin.top, 0), origin.height || Number.MAX_SAFE_INTEGER);
      return { left: Math.min(startX, x), top: Math.min(startY, y), right: Math.max(startX, x), bottom: Math.max(startY, y) };
    };
    const move = (event: PointerEvent): void => {
      const box = rect(event);
      Object.assign(band.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.right - box.left}px`, height: `${box.bottom - box.top}px` });
    };
    const finish = (event: PointerEvent): void => {
      layer.removeEventListener('pointermove', move);
      layer.removeEventListener('pointerup', finish);
      layer.removeEventListener('pointercancel', finish);
      band.remove();
      const box = rect(event);
      const transform = this.viewer().getPageTransform(index);
      if (event.type !== 'pointerup' || !transform || box.right - box.left < MIN_AREA || box.bottom - box.top < MIN_AREA) return;
      this.area.set(false);
      this.choose(index, rectToQuad(transform, box), `the marked area on page ${index + 1}`);
    };
    layer.addEventListener('pointermove', move);
    layer.addEventListener('pointerup', finish);
    layer.addEventListener('pointercancel', finish);
  }
}

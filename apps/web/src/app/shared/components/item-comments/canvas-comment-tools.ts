import { ChangeDetectionStrategy, Component, DOCUMENT, computed, effect, inject, input, signal, untracked } from '@angular/core';
import type { SaveSphereCommentThread } from '@dude-devtools/contracts/hub/savesphere-comments.schema';
import type { CanvasStore } from '@dude-devtools/savesphere-canvas';
import type { CanvasView } from '@dude-devtools/savesphere-canvas/engine';
import type { ItemCommentsState } from './item-comments.state';

/** How near (CSS pixels) a pick counts as on an element. */
const PICK_TOLERANCE = 8;

type CanvasThread = SaveSphereCommentThread & { anchor: { kind: 'canvas' } };

/**
 * Comments on a canvas (32-SS6, Milestone 1075, PD-276), for the guest reader and editor and the owner's view: choosing an element or a point by clicking, the selected element or the centre of the view
 * (the keyboard's ways), and drawing the threads' marks in a layer over the canvas. Nothing is added to the canvas document. The marks are elements styled by theme tokens, so a theme change needs no
 * redraw of their own.
 */
@Component({
  selector: 'app-canvas-comment-tools',
  template: `
    @if (canComment()) {
      <div role="group" aria-label="Comment on the canvas" class="mt-1 flex flex-wrap items-center gap-1 px-1 text-xs">
        <button type="button" class="dude-chip" [class]="picking() ? 'dude-chip-on' : 'dude-chip-off'" [attr.aria-pressed]="picking()" (click)="picking.set(!picking())">Comment on a picked place</button>
        @if (selectedId(); as id) {
          <button type="button" class="dude-chip dude-chip-off" (click)="chooseElement(id)">Comment on the selected element</button>
        }
        <button type="button" class="dude-chip dude-chip-off" (click)="chooseCentre()">Comment on the centre of the view</button>
        @if (picking()) {
          <span role="status" class="text-text-muted">Click an element or a point on the canvas. Escape cancels.</span>
        }
      </div>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown.escape)': 'picking.set(false)' },
})
export class CanvasCommentTools {
  private readonly document = inject(DOCUMENT);

  readonly view = input.required<CanvasView>();
  readonly store = input.required<CanvasStore>();
  readonly comments = input.required<ItemCommentsState>();
  readonly canComment = input(false);
  /** The one selected element, where the canvas has a selection. */
  readonly selectedId = input<string | null>(null);
  /** A thread to go to once it is read (a link from the item page). */
  readonly focusThread = input<string | null | undefined>(null);

  protected readonly picking = signal(false);
  private readonly changed = signal(0);
  private readonly layer = computed(() => {
    const layer = this.document.createElement('div');
    layer.setAttribute('data-comment-layer', '');
    layer.style.cssText = 'position:absolute;inset:0;z-index:5;pointer-events:none;overflow:hidden;';
    // The canvas has its own pointer and key handling: what happens on a mark stays on it.
    for (const type of ['pointerdown', 'pointerup', 'dblclick', 'keydown']) {
      layer.addEventListener(type, (event) => {
        if ((event as KeyboardEvent).key !== 'Escape') event.stopPropagation();
      });
    }
    return layer;
  });
  private arrived = false;

  constructor() {
    effect((onCleanup) => {
      const view = this.view();
      const layer = this.layer();
      const bump = (): void => this.changed.update((value) => value + 1);
      const offCamera = view.onCameraChange(bump);
      const offStore = this.store().onChange(() => queueMicrotask(bump));
      const Observer = this.document.defaultView?.ResizeObserver;
      const resize = Observer && view.element ? new Observer(bump) : null;
      if (view.element) resize?.observe(view.element);
      view.element?.appendChild(layer);
      const pick = (event: MouseEvent): void => this.pick(event);
      layer.addEventListener('click', pick);
      onCleanup(() => {
        offCamera();
        offStore();
        resize?.disconnect();
        layer.removeEventListener('click', pick);
        layer.remove();
        untracked(() => this.comments().setLocated('canvas', new Set()));
      });
    });
    effect(() => {
      this.changed();
      const comments = this.comments();
      const threads = this.threads();
      comments.active();
      const picking = this.picking();
      untracked(() => {
        comments.setLocated('canvas', new Set(threads.filter((thread) => this.place(thread) !== null).map((thread) => thread.id)));
        this.draw(threads, picking);
      });
    });
    let seen: object | null | undefined;
    effect(() => {
      const request = this.comments().reveal();
      if (seen === undefined) seen = request;
      if (request === null || request === seen) return;
      seen = request;
      untracked(() => this.jump(request.threadId));
    });
    effect(() => {
      const wanted = this.focusThread();
      this.changed();
      if (!wanted || this.arrived || !this.threads().some((thread) => thread.id === wanted && this.place(thread) !== null)) return;
      this.arrived = true;
      untracked(() => this.comments().show(wanted));
    });
  }

  private threads(): CanvasThread[] {
    return (this.comments().threads() ?? []).filter((thread): thread is CanvasThread => thread.anchor.kind === 'canvas' && !thread.orphaned);
  }

  /** The thread's place in world units, or null when its element is not there. */
  private place(thread: CanvasThread): { x0: number; y0: number; x1: number; y1: number } | null {
    if ('point' in thread.anchor) {
      const { x, y } = thread.anchor.point;
      return { x0: x, y0: y, x1: x, y1: y };
    }
    return this.view().index.boundsOf(thread.anchor.elementId) ?? null;
  }

  private draw(threads: readonly CanvasThread[], picking: boolean): void {
    const view = this.view();
    const layer = this.layer();
    const doc = this.document;
    const active = this.comments().active();
    const focused = layer.contains(doc.activeElement) ? doc.activeElement?.getAttribute('data-comment-marker') : null;
    layer.style.pointerEvents = picking ? 'auto' : 'none';
    layer.style.cursor = picking ? 'crosshair' : '';
    layer.replaceChildren();
    for (const thread of threads) {
      const bounds = this.place(thread);
      if (bounds === null || (thread.resolved !== null && thread.id !== active)) continue;
      const [left, top] = view.worldToScreen(bounds.x0, bounds.y0);
      const [right, bottom] = view.worldToScreen(bounds.x1, bounds.y1);
      const tone = thread.id === active ? 'border-accent' : 'border-warning';
      if (right > left) {
        const box = doc.createElement('div');
        box.className = `rounded-sm border-2 ${tone}`;
        box.style.cssText = `position:absolute;left:${left}px;top:${top}px;width:${right - left}px;height:${bottom - top}px;pointer-events:none;`;
        layer.appendChild(box);
      }
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'dude-chip dude-chip-on';
      button.textContent = String(thread.comments.length);
      button.setAttribute('aria-label', `Comment on the canvas by ${thread.comments[0]?.author.name ?? 'someone'}`);
      button.setAttribute('data-comment-marker', thread.id);
      button.style.cssText = `position:absolute;left:${right}px;top:${top}px;pointer-events:auto;`;
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        this.comments().activate(thread.id);
      });
      layer.appendChild(button);
      if (thread.id === focused) button.focus({ preventScroll: true });
    }
  }

  private jump(threadId: string): void {
    const thread = this.threads().find((entry) => entry.id === threadId);
    const bounds = thread ? this.place(thread) : null;
    if (!bounds) return;
    const view = this.view();
    view.reveal(bounds);
    view.element?.scrollIntoView?.({ block: 'nearest' });
    queueMicrotask(() => [...this.layer().querySelectorAll<HTMLElement>('[data-comment-marker]')].find((node) => node.getAttribute('data-comment-marker') === threadId)?.focus({ preventScroll: true }));
  }

  private pick(event: MouseEvent): void {
    if (!this.picking()) return;
    event.stopPropagation();
    const origin = this.layer().getBoundingClientRect();
    this.chooseAt(event.clientX - origin.left, event.clientY - origin.top);
  }

  protected chooseCentre(): void {
    const { width, height } = this.view().viewSize;
    this.chooseAt(width / 2, height / 2);
  }

  private chooseAt(screenX: number, screenY: number): void {
    const view = this.view();
    const [x, y] = view.screenToWorld(screenX, screenY);
    const hit = view.index.hitTest(x, y, { tolerance: PICK_TOLERANCE / view.camera.zoom });
    if (hit) return this.chooseElement(hit.id);
    this.picking.set(false);
    const round = (value: number): number => Math.round(value * 100) / 100;
    this.comments().propose({ anchor: { kind: 'canvas', point: { x: round(x), y: round(y) } }, about: 'a point on the canvas' });
  }

  protected chooseElement(elementId: string): void {
    this.picking.set(false);
    this.comments().propose({ anchor: { kind: 'canvas', elementId }, about: 'an element of the canvas' });
  }
}

import { effect, untracked, type Injector } from '@angular/core';
import type { Editor } from '@tiptap/core';
import type { SaveSphereCommentThread } from '@dude-devtools/contracts/hub/savesphere-comments.schema';
import type { ItemCommentsState } from './item-comments.state';

/** Smaller than this (CSS pixels) is a click, not a marked area. */
const MIN_AREA = 4;

interface Drawing {
  readonly blockId: string;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  /** CSS pixels per anchor unit: an ink block's strokes are in CSS pixels, a picture's in its own pixels. */
  readonly scale: number;
}

const place = (element: HTMLElement, left: number, top: number, width?: number, height?: number): void => {
  element.style.position = 'absolute';
  element.style.left = `${left}px`;
  element.style.top = `${top}px`;
  if (width !== undefined) element.style.width = `${width}px`;
  if (height !== undefined) element.style.height = `${height}px`;
};

/**
 * Comments on the drawings of a note body (32-SS6, Milestone 1075, PD-276): an ink block or an inked picture. Everything is drawn in a layer beside the editor's own element, never in the document. While
 * `marking`, a drag over a drawing chooses a rectangle; its button chooses the whole drawing, so the keyboard can too. Returns the unbind.
 */
export function bindInkComments(editor: Editor, comments: ItemCommentsState, injector: Injector): () => void {
  const body = editor.view.dom as HTMLElement;
  const host = body.parentElement;
  if (host === null) return () => undefined;
  const doc = body.ownerDocument;
  const layer = doc.createElement('div');
  place(layer, 0, 0);
  layer.style.zIndex = '5';
  host.style.position = 'relative';
  host.appendChild(layer);
  let queued = false;
  let stopped = false;
  let dragging = false;
  let focusWanted: string | null = null;

  const drawings = (): Drawing[] => {
    const found: Drawing[] = [];
    if (editor.isDestroyed) return found;
    const origin = host.getBoundingClientRect();
    editor.view.state.doc.descendants((node, position) => {
      const blockId: unknown = node.attrs['blockId'];
      if ((node.type.name !== 'inkBlock' && node.type.name !== 'image') || typeof blockId !== 'string' || blockId === '') return true;
      const dom = editor.view.nodeDOM(position) as HTMLElement | null;
      const picture = node.type.name === 'image' ? (dom?.querySelector('img') ?? null) : null;
      const surface = node.type.name === 'image' ? picture : (dom?.querySelector('svg') ?? dom);
      if (!surface) return true;
      const box = surface.getBoundingClientRect();
      const scale = picture && picture.naturalWidth > 0 && box.width > 0 ? box.width / picture.naturalWidth : 1;
      found.push({ blockId, left: box.left - origin.left, top: box.top - origin.top, width: box.width, height: box.height, scale });
      return true;
    });
    return found;
  };

  const anchored = (): (SaveSphereCommentThread & { anchor: { kind: 'ink' } })[] =>
    (comments.threads() ?? []).filter((thread): thread is SaveSphereCommentThread & { anchor: { kind: 'ink' } } => thread.anchor.kind === 'ink' && !thread.orphaned);

  const marker = (label: string, text: string): HTMLButtonElement => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'dude-chip dude-chip-on pointer-events-auto';
    button.textContent = text;
    button.setAttribute('aria-label', label);
    return button;
  };

  const startDrag = (surface: HTMLElement, drawing: Drawing, down: PointerEvent): void => {
    if (down.button !== 0 || (down.target as Element).closest('button')) return;
    down.preventDefault();
    dragging = true;
    const origin = surface.getBoundingClientRect();
    const at = (event: PointerEvent): [number, number] => [
      Math.min(Math.max(event.clientX - origin.left, 0), drawing.width),
      Math.min(Math.max(event.clientY - origin.top, 0), drawing.height),
    ];
    const start = at(down);
    const band = doc.createElement('div');
    band.className = 'border-2 border-accent';
    surface.appendChild(band);
    surface.setPointerCapture?.(down.pointerId);
    const rect = (event: PointerEvent): [number, number, number, number] => {
      const [x, y] = at(event);
      return [Math.min(start[0], x), Math.min(start[1], y), Math.abs(x - start[0]), Math.abs(y - start[1])];
    };
    const move = (event: PointerEvent): void => place(band, ...rect(event));
    const finish = (event: PointerEvent): void => {
      surface.removeEventListener('pointermove', move);
      surface.removeEventListener('pointerup', finish);
      surface.removeEventListener('pointercancel', finish);
      band.remove();
      dragging = false;
      const [x, y, width, height] = rect(event);
      if (event.type === 'pointerup' && width >= MIN_AREA && height >= MIN_AREA) choose(drawing, x, y, width, height, 'the marked area of a drawing');
    };
    surface.addEventListener('pointermove', move);
    surface.addEventListener('pointerup', finish);
    surface.addEventListener('pointercancel', finish);
  };

  const choose = (drawing: Drawing, x: number, y: number, width: number, height: number, about: string): void => {
    const unit = (value: number): number => Math.round((value / drawing.scale) * 100) / 100;
    comments.propose({ anchor: { kind: 'ink', blockId: drawing.blockId, rect: { x: unit(x), y: unit(y), width: unit(width), height: unit(height) } }, about });
  };

  const draw = (): void => {
    queued = false;
    if (stopped || dragging) return;
    const list = drawings();
    const threads = anchored();
    const active = comments.active();
    const marking = comments.marking();
    const focused = doc.activeElement instanceof HTMLElement && layer.contains(doc.activeElement) ? doc.activeElement.getAttribute('data-comment-marker') : null;
    layer.replaceChildren();
    list.forEach((drawing, index) => {
      if (marking) {
        const surface = doc.createElement('div');
        place(surface, drawing.left, drawing.top, drawing.width, drawing.height);
        surface.className = 'border border-dashed border-accent cursor-crosshair';
        surface.style.touchAction = 'none';
        surface.setAttribute('data-mark-surface', drawing.blockId);
        const whole = marker(`Comment on the whole of drawing ${index + 1}`, 'Whole drawing');
        whole.addEventListener('click', () => choose(drawing, 0, 0, drawing.width, drawing.height, 'a drawing'));
        surface.appendChild(whole);
        surface.addEventListener('pointerdown', (event) => startDrag(surface, drawing, event));
        layer.appendChild(surface);
        return;
      }
      for (const thread of threads) {
        if (thread.anchor.blockId !== drawing.blockId || (thread.resolved !== null && thread.id !== active)) continue;
        const { x, y, width, height } = thread.anchor.rect;
        const box = doc.createElement('div');
        place(box, drawing.left + x * drawing.scale, drawing.top + y * drawing.scale, width * drawing.scale, height * drawing.scale);
        box.className = `pointer-events-none rounded-sm border-2 ${thread.id === active ? 'border-accent' : 'border-warning'}`;
        const button = marker(`Comment on drawing ${index + 1} by ${thread.comments[0]?.author.name ?? 'someone'}`, String(thread.comments.length));
        button.setAttribute('data-comment-marker', thread.id);
        button.addEventListener('click', () => comments.activate(thread.id));
        place(button, drawing.left + (x + width) * drawing.scale, drawing.top + y * drawing.scale);
        layer.append(box, button);
      }
    });
    const ids = new Set(list.map((drawing) => drawing.blockId));
    untracked(() => {
      comments.drawings.set(list.length);
      comments.setLocated('ink', new Set(threads.filter((thread) => ids.has(thread.anchor.blockId)).map((thread) => thread.id)));
    });
    const wanted = focusWanted ?? focused;
    if (wanted !== null) {
      const button = [...layer.querySelectorAll<HTMLElement>('[data-comment-marker]')].find((node) => node.getAttribute('data-comment-marker') === wanted);
      if (button) {
        if (focusWanted !== null) button.scrollIntoView?.({ block: 'center' });
        button.focus();
        focusWanted = null;
      }
    }
  };
  const schedule = (): void => {
    if (queued || stopped) return;
    queued = true;
    queueMicrotask(draw);
  };

  const redraw = effect(() => {
    comments.threads();
    comments.active();
    comments.marking();
    untracked(schedule);
  }, { injector });
  let seen = untracked(comments.reveal);
  const jump = effect(() => {
    const request = comments.reveal();
    if (request === null || request === seen) return;
    seen = request;
    if (!untracked(anchored).some((thread) => thread.id === request.threadId)) return;
    focusWanted = request.threadId;
    untracked(schedule);
  }, { injector });
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && comments.marking()) comments.marking.set(false);
  };
  editor.on('transaction', schedule);
  // Pictures arrive after the body is drawn.
  body.addEventListener('load', schedule, true);
  layer.addEventListener('keydown', onKey);
  const Observer = doc.defaultView?.ResizeObserver;
  const resize = Observer ? new Observer(() => schedule()) : null;
  resize?.observe(body);
  schedule();

  return () => {
    stopped = true;
    redraw.destroy();
    jump.destroy();
    resize?.disconnect();
    editor.off('transaction', schedule);
    body.removeEventListener('load', schedule, true);
    layer.remove();
    comments.drawings.set(0);
    comments.marking.set(false);
    comments.setLocated('ink', new Set());
  };
}

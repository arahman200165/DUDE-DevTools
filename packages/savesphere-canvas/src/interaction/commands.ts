/**
 * The writes of an interaction (PD-233, Milestone 991 part B): the commit of a move, a resize or a rotation (ONE Yjs transaction per gesture, in chunks of at most 300 elements when a selection
 * is larger, merged into one undo step), frame membership on drop, delete, duplicate, paste, z order and restyle. Each function takes the store and the history and writes through them only.
 * Nothing here touches the DOM or the renderer: the controller commits first and then tells the view `endTransient()`.
 */
import { CANVAS_LIMITS } from '../constants.js';
import { elementBounds, hitElement } from '../element-geometry.js';
import { boundsCenter } from '../geometry.js';
import type { ReorderMove } from '../order.js';
import type { CanvasStore } from '../store.js';
import type { CanvasElement, ElementInit, ElementStyle, Matrix, Vec } from '../types.js';
import { resizedBoxElement } from './box.js';
import type { CanvasHistory } from './history.js';
import { movingSet } from './selection.js';

/**
 * The innermost, topmost frame whose box holds `point`, other than the `exclude`d ones (and their descendants are never offered: pass the moving set). Frames are tested by their interior, so
 * dropping anywhere inside a frame counts.
 */
export function frameAtPoint(store: CanvasStore, point: Vec, exclude: ReadonlySet<string> = new Set()): string | undefined {
  const frames = store.list().filter((e) => e.kind === 'frame' && !exclude.has(e.id));
  for (let i = frames.length - 1; i >= 0; i--) {
    const f = frames[i]!;
    if (hitElement(f, point[0], point[1], store.lookup, { frameInterior: true })) return f.id;
  }
  return undefined;
}

/**
 * Which of the moved elements change frame after a drag. `moved` are the elements the user dragged (the selection); anything inside a dragged frame moves with it and keeps its parent. For each
 * dragged element the new parent is the frame under its centre (never one that is itself being dragged), or none when it is dropped outside every frame. A connector keeps its parent.
 */
export function planReparent(store: CanvasStore, moved: readonly string[]): { id: string; parent: string | null }[] {
  const moving = new Set(movingSet(store, moved));
  const out: { id: string; parent: string | null }[] = [];
  for (const id of moved) {
    const el = store.get(id);
    if (!el || el.kind === 'connector') continue;
    // an element inside a dragged frame travels with it
    const current = store.parentOf(id);
    if (current !== undefined && moving.has(current)) continue;
    const b = elementBounds(el, store.lookup);
    if (!b) continue;
    const target = frameAtPoint(store, boundsCenter(b), moving);
    if (target !== current) out.push({ id, parent: target ?? null });
  }
  return out;
}

/** The IDs a transform of `ids` writes: the selection and the descendants of its frames, once each. */
export const transformTargets = (store: CanvasStore, ids: readonly string[]): string[] => movingSet(store, ids);

/**
 * Commit a world matrix to `ids` (a move, a scale of several elements, a rotation): one undo step; frames carry their children; a selection larger than 300 elements is written in chunks inside
 * the one step. With `reparent` (a plain move) the dragged elements join or leave frames in the same step.
 */
export function commitMatrix(store: CanvasStore, history: CanvasHistory, ids: readonly string[], matrix: Readonly<Matrix>, opt: { reparent?: boolean } = {}): void {
  const targets = transformTargets(store, ids);
  if (targets.length === 0) return;
  history.step(() => {
    history.groupChunked(targets, (chunk) => store.transform(chunk, matrix as Matrix, { withChildren: false }), CANVAS_LIMITS.maxElementsPerTransaction);
    if (opt.reparent) {
      const plan = planReparent(store, ids);
      if (plan.length > 0)
        history.group(() => {
          for (const p of plan) store.reparent([p.id], p.parent);
        });
    }
  });
}

/** Commit a resize of ONE box element: its new size and a transform with no scale, so the size lives in `w` and `h`. Returns false when the element cannot be resized this way. */
export function commitBoxResize(store: CanvasStore, history: CanvasHistory, id: string, matrix: Readonly<Matrix>): boolean {
  const el = store.get(id);
  if (!el) return false;
  const next = resizedBoxElement(el, matrix);
  if (!next) return false;
  history.group(() => store.resize(id, next.w, next.h, next.transform));
  return true;
}

/** Delete elements as one step (a selection over 300 is written in chunks of one step). Frames release their children. Returns the IDs that existed. */
export function commitDelete(store: CanvasStore, history: CanvasHistory, ids: readonly string[]): string[] {
  const removed: string[] = [];
  history.groupChunked([...ids], (chunk) => removed.push(...store.remove(chunk)));
  return removed;
}

/** Add elements (a paste or a duplicate) as one transaction. Refused whole by the store over a limit (the caller shows the notice). Returns the new IDs. */
export function commitAdd(store: CanvasStore, history: CanvasHistory, inits: readonly ElementInit[]): string[] {
  return history.group(() => store.addMany(inits));
}

export function commitReorder(store: CanvasStore, history: CanvasHistory, ids: readonly string[], move: ReorderMove): void {
  history.group(() => store.reorder(ids, move));
}

/** Merge a style patch into the elements as one step. Only keys a shape, frame, text or connector understands are written. */
export function commitRestyle(store: CanvasStore, history: CanvasHistory, ids: readonly string[], patch: Partial<ElementStyle>): void {
  const targets = ids.filter((id) => {
    const k = store.get(id)?.kind;
    return k === 'shape' || k === 'frame' || k === 'connector' || k === 'text' || k === 'card';
  });
  const ink = ids.filter((id) => store.get(id)?.kind === 'ink');
  history.group(() => {
    if (targets.length > 0) store.restyle(targets, patch);
    if (ink.length > 0 && typeof patch.stroke === 'string' && /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(patch.stroke)) store.recolor(ink, patch.stroke);
  });
}

/** The top-level element of a selection that is a lone text element, for Enter and double click. */
export function editableText(store: CanvasStore, ids: readonly string[]): CanvasElement | undefined {
  if (ids.length !== 1) return undefined;
  const el = store.get(ids[0]!);
  return el?.kind === 'text' ? el : undefined;
}

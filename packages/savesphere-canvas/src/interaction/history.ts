/**
 * Undo and redo for a canvas (PD-233, Milestone 991 part B): a `Y.UndoManager` over the elements map that tracks ONE origin, the history's own. Only the local edits made through
 * `group` and `groupChunked` are tracked, so a remote update (any other origin) never enters the local stack and an undo never reverts another person's work.
 *
 * One gesture is one undo step: `group` runs its writes in a single Yjs transaction, and `groupChunked` (for a selection too large for the 300-per-transaction rule) runs several
 * transactions that the manager merges into one stack item (it is told not to merge on time, and every group starts by closing the previous item).
 */
import * as Y from 'yjs';
import { CANVAS_LIMITS } from '../constants.js';
import type { CanvasStore } from '../store.js';

/** Far longer than any session: items merge only inside a group, never by the clock. */
const NEVER_MERGE_MS = 1e10;

export interface HistoryChange {
  canUndo: boolean;
  canRedo: boolean;
  undoDepth: number;
  redoDepth: number;
}

export class CanvasHistory {
  readonly origin: object = { canvasHistory: true };
  private readonly manager: Y.UndoManager;
  private readonly listeners = new Set<(c: HistoryChange) => void>();
  private stepDepth = 0;
  private txDepth = 0;

  constructor(readonly store: CanvasStore) {
    this.manager = new Y.UndoManager(store.map, { trackedOrigins: new Set([this.origin]), captureTimeout: NEVER_MERGE_MS });
    const notify = (): void => this.emit();
    this.manager.on('stack-item-added', notify);
    this.manager.on('stack-item-popped', notify);
    this.manager.on('stack-cleared', notify);
  }

  get canUndo(): boolean {
    return this.manager.undoStack.length > 0;
  }
  get canRedo(): boolean {
    return this.manager.redoStack.length > 0;
  }
  get undoDepth(): number {
    return this.manager.undoStack.length;
  }
  get redoDepth(): number {
    return this.manager.redoStack.length;
  }

  onChange(listener: (c: HistoryChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    const change: HistoryChange = { canUndo: this.canUndo, canRedo: this.canRedo, undoDepth: this.undoDepth, redoDepth: this.redoDepth };
    for (const l of [...this.listeners]) l(change);
  }

  /**
   * Open a step that stays open across calls: every `group` and `groupChunked` until the returned closer runs lands in ONE undo step. For a gesture that writes as the pointer moves (the erasers of
   * the ink tool, Milestone 992), where `step` (synchronous) cannot span the pointer events. Closing twice is harmless; a nested open joins the outer step.
   */
  openStep(): () => void {
    if (this.stepDepth === 0) this.manager.stopCapturing();
    this.stepDepth++;
    let closed = false;
    return () => {
      if (closed) return;
      closed = true;
      this.stepDepth--;
      if (this.stepDepth === 0) this.manager.stopCapturing();
    };
  }

  /**
   * Run `fn` as ONE undo step without opening a transaction itself: every `group` and `groupChunked` inside it (each its own Yjs transaction, or several for a large selection) lands in the same
   * stack item. For a gesture whose writes are several transactions (the chunks of a big move, then frame membership). A nested step joins the outer one.
   */
  step<T>(fn: () => T): T {
    if (this.stepDepth > 0) return fn();
    this.manager.stopCapturing();
    this.stepDepth++;
    try {
      return fn();
    } finally {
      this.stepDepth--;
      this.manager.stopCapturing();
    }
  }

  /** Run `fn` as one undoable step: every write it makes (through the store or the document) is one Yjs transaction and one stack item. Inside a transaction it simply runs. */
  group<T>(fn: () => T): T {
    if (this.txDepth > 0) return fn();
    return this.step(() => {
      this.txDepth++;
      try {
        return this.store.doc.transact(fn, this.origin) as T;
      } finally {
        this.txDepth--;
      }
    });
  }

  /**
   * Run `fn` once per chunk of at most `size` items (default 300), each chunk in its own Yjs transaction, as ONE undo step. For a transform, restyle or delete of more elements than a
   * transaction may carry; a failure part-way leaves the chunks already written in the step (the step is still one unit to undo). Inside a transaction the chunks cannot be split.
   */
  groupChunked<I>(items: readonly I[], fn: (chunk: I[]) => void, size: number = CANVAS_LIMITS.maxElementsPerTransaction): void {
    if (this.txDepth > 0) {
      for (let i = 0; i < items.length; i += size) fn(items.slice(i, i + size));
      return;
    }
    this.step(() => {
      for (let i = 0; i < items.length; i += size) {
        const chunk = items.slice(i, i + size);
        this.txDepth++;
        try {
          this.store.doc.transact(() => fn(chunk), this.origin);
        } finally {
          this.txDepth--;
        }
      }
    });
  }

  undo(): boolean {
    this.manager.stopCapturing();
    return this.manager.undo() !== null;
  }

  redo(): boolean {
    this.manager.stopCapturing();
    return this.manager.redo() !== null;
  }

  /** Undo the newest step and forget it (it cannot be redone): for an action that was abandoned straight away, like an empty text element. */
  undoAndForget(): boolean {
    const did = this.undo();
    if (did) this.manager.clear(false, true);
    return did;
  }

  /** Forget every step. */
  clear(): void {
    this.manager.clear();
    this.emit();
  }

  dispose(): void {
    this.listeners.clear();
    this.manager.destroy();
  }
}

/**
 * `RemoteUpdateHold` (PD-233, amended by the Milestone 966 spike, built in Milestone 991 part B): remote updates to the document are HELD while a text element is composing, and applied as ONE
 * batch after `compositionend` plus a settle delay (about 120 ms, for ProseMirror to settle).
 *
 * Why: a remote insert exactly at the composing caret makes y-tiptap rebuild the view, which commits the preedit text as real text, and the IME then commits it again (the spike saw
 * `hello world!!!ni你` in 8 of 14 raw runs; holding passed 9 of 9). The fix is in the sync layer, not the editor: the transport asks `offer(update, origin)` for every remote update; while the hold is
 * active it keeps the update and answers true (the transport must not apply it), otherwise it answers false and the transport applies it as always. When the hold ends the held updates are merged
 * (`Y.mergeUpdates`, per run of one origin, in arrival order) and applied through the injected `apply`, so nothing is lost or applied twice.
 *
 * Active means: between `compositionstart` and the settle delay after `compositionend` (a new `compositionstart` inside the delay keeps it going; Japanese and Chinese IMEs end and start
 * a composition back to back). A composition that never ends (a lost event) cannot hold the document forever: `maxHoldMs` (default 10 s) releases it. `cancel()` releases at once (the editor
 * unmounted, Escape) and flushes. The class is DOM-free: composition events arrive through `compositionStart`/`compositionEnd`, or `bindComposition` for any event target.
 */
import * as Y from 'yjs';

/** The timer functions the hold uses, replaceable by a fake clock. */
export interface HoldClock {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface RemoteUpdateHoldOptions {
  /** Apply a batch to the document (`Y.applyUpdate(doc, update, origin)`): the sync layer's own apply, so the origin keeps its meaning. */
  apply(update: Uint8Array, origin: unknown): void;
  /** The timers (the host's `setTimeout` and `clearTimeout`, or a fake clock in a spec). A portable package names no host global, so the host passes them in. */
  clock: HoldClock;
  /** Wait this long after `compositionend` before releasing (default 120). */
  settleMs?: number;
  /** Never hold longer than this from the first held update or the composition start (default 10,000). */
  maxHoldMs?: number;
  /** Called when the hold starts or ends (the page can show "remote edits paused"). */
  onChange?: (holding: boolean, pending: number) => void;
}

/** The slice of an `EventTarget` the hold listens on (a text editor's DOM element). */
export interface CompositionTarget {
  addEventListener(type: 'compositionstart' | 'compositionend', listener: () => void): void;
  removeEventListener(type: 'compositionstart' | 'compositionend', listener: () => void): void;
}

interface Held {
  update: Uint8Array;
  origin: unknown;
}

export const DEFAULT_SETTLE_MS = 120;
export const DEFAULT_MAX_HOLD_MS = 10_000;

export class RemoteUpdateHold {
  private readonly clock: HoldClock;
  private readonly settleMs: number;
  private readonly maxHoldMs: number;
  private composing = false;
  private settling = false;
  private queue: Held[] = [];
  private settleTimer: unknown = null;
  private maxTimer: unknown = null;
  private disposed = false;
  /** How many times a batch was applied (a spec and the page's diagnostics read it). */
  flushes = 0;

  constructor(private readonly options: RemoteUpdateHoldOptions) {
    this.clock = options.clock;
    this.settleMs = options.settleMs ?? DEFAULT_SETTLE_MS;
    this.maxHoldMs = options.maxHoldMs ?? DEFAULT_MAX_HOLD_MS;
  }

  /** True while remote updates are being kept: composing, or inside the settle delay after the composition ended. */
  get holding(): boolean {
    return !this.disposed && (this.composing || this.settling);
  }

  get composingNow(): boolean {
    return this.composing;
  }

  /** The number of held updates. */
  get pending(): number {
    return this.queue.length;
  }

  /**
   * The transport calls this for each remote update before applying it. True: the hold keeps the update (the transport must NOT apply it; it is applied after the hold ends). False: apply it as usual.
   */
  offer(update: Uint8Array, origin: unknown): boolean {
    if (!this.holding) return false;
    this.queue.push({ update, origin });
    this.options.onChange?.(true, this.queue.length);
    return true;
  }

  compositionStart(): void {
    if (this.disposed) return;
    this.cancelSettle();
    const wasHolding = this.holding;
    this.composing = true;
    this.settling = false;
    this.armMax();
    if (!wasHolding) this.options.onChange?.(true, this.queue.length);
  }

  compositionEnd(): void {
    if (this.disposed || !this.composing) return;
    this.composing = false;
    this.settling = true;
    this.cancelSettle();
    this.settleTimer = this.clock.setTimeout(() => {
      this.settleTimer = null;
      this.release();
    }, this.settleMs);
  }

  /** Listen for `compositionstart` and `compositionend` on an element. Returns the function that stops listening (it does not release the hold: call `cancel()` if the editor is going away). */
  bindComposition(target: CompositionTarget): () => void {
    const start = (): void => this.compositionStart();
    const end = (): void => this.compositionEnd();
    target.addEventListener('compositionstart', start);
    target.addEventListener('compositionend', end);
    return () => {
      target.removeEventListener('compositionstart', start);
      target.removeEventListener('compositionend', end);
    };
  }

  /** End the hold now (the editor was unmounted, or the user pressed Escape mid-composition) and apply what was held. */
  cancel(): void {
    if (this.disposed) return;
    this.release();
  }

  /** Release for good: apply anything held, and offer no more holds. */
  dispose(): void {
    if (this.disposed) return;
    this.release();
    this.disposed = true;
  }

  private armMax(): void {
    if (this.maxTimer !== null) this.clock.clearTimeout(this.maxTimer);
    this.maxTimer = this.clock.setTimeout(() => {
      this.maxTimer = null;
      this.release();
    }, this.maxHoldMs);
  }

  private cancelSettle(): void {
    if (this.settleTimer !== null) this.clock.clearTimeout(this.settleTimer);
    this.settleTimer = null;
  }

  private release(): void {
    this.cancelSettle();
    if (this.maxTimer !== null) this.clock.clearTimeout(this.maxTimer);
    this.maxTimer = null;
    const wasHolding = this.composing || this.settling || this.queue.length > 0;
    this.composing = false;
    this.settling = false;
    const batch = this.queue;
    this.queue = [];
    try {
      if (batch.length > 0) this.flush(batch);
    } finally {
      if (wasHolding) this.options.onChange?.(false, 0);
    }
  }

  /** Merge each run of updates from one origin into one update and apply the runs in arrival order. */
  private flush(batch: Held[]): void {
    this.flushes++;
    let failure: unknown;
    let i = 0;
    while (i < batch.length) {
      let j = i + 1;
      while (j < batch.length && batch[j]!.origin === batch[i]!.origin) j++;
      const run = batch.slice(i, j);
      const merged = run.length === 1 ? run[0]!.update : Y.mergeUpdates(run.map((h) => h.update));
      try {
        this.options.apply(merged, run[0]!.origin);
      } catch (e) {
        failure ??= e; // one bad run must not lose the others
      }
      i = j;
    }
    if (failure !== undefined) throw failure;
  }
}

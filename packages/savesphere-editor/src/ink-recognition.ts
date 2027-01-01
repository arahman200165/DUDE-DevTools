/**
 * The write-time handwriting recognition scheduler (32-SS4, Milestone 973, PD-224). Framework-free: it needs a `Y.Doc`, an `InkRecognizer` and two small host callbacks.
 *
 * What it does:
 *  - watches the `ink:<blockId>` stroke maps of the document. Every local stroke commit, erase, transform, paste and undo of a container resets that container's idle timer
 *    (`idleMs`, 2 s by default); a change that arrives while the container is being recognized aborts the run;
 *  - when the pen has been idle in a container for `idleMs` and its record is missing or stale (`isRecordStale`), it asks the recognizer (`available()` first, `recognize()` second) and
 *    writes the result with `writeRecord`, which refuses with `stale-input` if the strokes changed meanwhile (the container is then re-armed);
 *  - a container whose strokes were all erased gets its record cleared, so deleted handwriting stops being searchable;
 *  - writes use `INK_RECOGNITION_ORIGIN` (or `options.origin`), which no `Y.UndoManager` tracks: recognition never adds an undo step and Undo never removes recognized text;
 *  - runs are sequential per scheduler (one editor); a failing container backs off (`backoffMs`, default 5 s, 30 s, 2 min, 10 min, then it waits for the next stroke);
 *  - it never runs while `isEditable()` is false (a read-only editor) or the document needs a newer editor (`editorCompatibility(doc).writable` is false), and it never recognizes anything
 *    when `available()` is not `ready` (it reports the state through `onEvent` and waits for the next trigger or `rescan()`).
 *
 * Triggers are LOCAL transactions only unless `observeRemote` is set: the device that wrote the strokes recognizes them, and the Hub's `ink.recognize` job covers containers nobody recognized
 * (PD-224). The first pass, at `start()`, arms every stale container (a note opened with never-recognized ink is recognized after the same idle time).
 *
 * Vault notes need no special case: the record goes into the vault note's own document, so recognition stays on the device and follows the vault's encryption and sync rules.
 */
import * as Y from 'yjs';
import {
  INK_MAP_PREFIX,
  INK_RECOGNITION_ORIGIN,
  clearRecord,
  readRecord,
  recognitionInputOf,
  staleContainers,
  writeRecord,
} from '@dude-devtools/savesphere-doc';
import { RECOGNITION_LANGUAGE, sanitizeRecognizedInk, type InkRecognizer, type InkRecognizerAvailability } from '@dude-devtools/savesphere';
import { editorCompatibility } from './compatibility.js';

/** The pen-idle time before a container is recognized. */
export const INK_RECOGNITION_IDLE_MS = 2000;
/** Waits after the 1st, 2nd, 3rd and 4th consecutive failure of one container; after the last, it waits for the next stroke. */
export const INK_RECOGNITION_BACKOFF_MS: readonly number[] = [5_000, 30_000, 120_000, 600_000];

export interface InkRecognitionTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** What the scheduler reports (for status UI, the Part C bridge and the specs). */
export type InkRecognitionEvent =
  | { type: 'armed'; blockId: string; delayMs: number }
  | { type: 'started'; blockId: string; strokes: number }
  | { type: 'written'; blockId: string; lines: number }
  | { type: 'cleared'; blockId: string }
  | { type: 'unavailable'; blockId: string; availability: InkRecognizerAvailability }
  | { type: 'skipped'; blockId: string; reason: 'read-only' | 'update-required' }
  | { type: 'aborted'; blockId: string }
  | { type: 'stale-input'; blockId: string }
  | { type: 'failed'; blockId: string; attempt: number; retryInMs: number | null; error: unknown };

export interface InkRecognitionOptions {
  /** The engine. A host with no engine (Hub web in a browser, an Android build whose model is not consented to) simply passes no `inkRecognition` option. */
  recognizer: InkRecognizer;
  /** Pen-idle time per container (default `INK_RECOGNITION_IDLE_MS`). Injectable for tests. */
  idleMs?: number;
  backoffMs?: readonly number[];
  /** Timer functions (default: the global ones). */
  timers?: InkRecognitionTimers;
  /** Wall clock for `recognizedAt` (default `Date.now`). */
  now?: () => number;
  /** Also arm on changes that arrived from other replicas (default false). */
  observeRemote?: boolean;
  /** The transaction origin of the writes (default `INK_RECOGNITION_ORIGIN`). Must not be tracked by an undo manager. */
  origin?: unknown;
  /** The rendered width of an `inkBlock`, when the host knows it; otherwise the document's own estimate is used (writing-area width for the engine). */
  containerWidth?: (blockId: string) => number | undefined;
  onEvent?: (event: InkRecognitionEvent) => void;
}

export interface InkRecognitionSchedulerOptions extends InkRecognitionOptions {
  doc: Y.Doc;
  /** False for a read-only editor: nothing is recognized or written. */
  isEditable: () => boolean;
}

export class InkRecognitionScheduler {
  private readonly doc: Y.Doc;
  private readonly o: InkRecognitionSchedulerOptions;
  private readonly idleMs: number;
  private readonly backoff: readonly number[];
  private readonly timers: InkRecognitionTimers;
  private readonly origin: unknown;
  private readonly armed = new Map<string, unknown>();
  private readonly failures = new Map<string, number>();
  private readonly queue: string[] = [];
  private running: { blockId: string; controller: AbortController } | null = null;
  private waiters: Array<{ blockId: string; resolve: () => void }> = [];
  private started = false;
  private disposed = false;

  constructor(options: InkRecognitionSchedulerOptions) {
    this.o = options;
    this.doc = options.doc;
    this.idleMs = options.idleMs ?? INK_RECOGNITION_IDLE_MS;
    this.backoff = options.backoffMs ?? INK_RECOGNITION_BACKOFF_MS;
    this.timers = options.timers ?? { setTimeout: (cb, ms) => setTimeout(cb, ms), clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };
    this.origin = options.origin ?? INK_RECOGNITION_ORIGIN;
  }

  /** Start watching the document and arm every container that already needs a record. Idempotent. */
  start(): void {
    if (this.started || this.disposed) return;
    this.started = true;
    this.doc.on('afterTransaction', this.onTransaction);
    this.rescan();
  }

  /** Arm every container whose record is missing or stale (after consent was given, the model finished downloading, or the editor became editable). */
  rescan(): void {
    if (this.disposed) return;
    for (const container of staleContainers(this.doc)) if (!this.armed.has(container.blockId) && !this.isQueuedOrRunning(container.blockId)) this.arm(container.blockId, this.idleMs);
  }

  /** The pen did something in this container: restart its idle time and abort a run that is reading older strokes. Called by the document observer; a host may call it directly. */
  notifyChange(blockId: string): void {
    if (this.disposed) return;
    this.failures.delete(blockId);
    if (this.running?.blockId === blockId) this.running.controller.abort();
    const queued = this.queue.indexOf(blockId);
    if (queued >= 0) this.queue.splice(queued, 1);
    this.arm(blockId, this.idleMs);
  }

  /** The owner asked (Convert to text): read this container now. Resolves when no run of it is queued or in progress; a failure resolves too, and wrote nothing. */
  recognizeNow(blockId: string): Promise<void> {
    if (this.disposed) return Promise.resolve();
    const handle = this.armed.get(blockId);
    if (handle !== undefined) this.timers.clearTimeout(handle);
    this.armed.delete(blockId);
    if (!this.isQueuedOrRunning(blockId)) this.queue.push(blockId);
    return new Promise((resolve) => {
      this.waiters.push({ blockId, resolve });
      this.pump();
    });
  }

  private settle(): void {
    const waiting = this.waiters;
    this.waiters = waiting.filter((w) => !this.disposed && this.isQueuedOrRunning(w.blockId));
    for (const w of waiting) if (!this.waiters.includes(w)) w.resolve();
  }

  /** True when nothing is armed, queued or running (specs and shutdown). */
  get idle(): boolean {
    return this.armed.size === 0 && this.queue.length === 0 && this.running === null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.started) this.doc.off('afterTransaction', this.onTransaction);
    for (const handle of this.armed.values()) this.timers.clearTimeout(handle);
    this.armed.clear();
    this.queue.length = 0;
    this.running?.controller.abort();
    this.settle();
  }

  private emit(event: InkRecognitionEvent): void {
    try {
      this.o.onEvent?.(event);
    } catch {
      // a status listener must never break recognition
    }
  }

  private isQueuedOrRunning(blockId: string): boolean {
    return this.queue.includes(blockId) || this.running?.blockId === blockId;
  }

  private readonly onTransaction = (transaction: Y.Transaction): void => {
    if (this.disposed || transaction.origin === this.origin || transaction.origin === INK_RECOGNITION_ORIGIN) return;
    if (!transaction.local && !this.o.observeRemote) return;
    for (const [name, type] of this.doc.share) {
      if (name.startsWith(INK_MAP_PREFIX) && transaction.changedParentTypes.has(type)) this.notifyChange(name.slice(INK_MAP_PREFIX.length));
    }
  };

  private arm(blockId: string, delayMs: number): void {
    const previous = this.armed.get(blockId);
    if (previous !== undefined) this.timers.clearTimeout(previous);
    this.armed.set(
      blockId,
      this.timers.setTimeout(() => {
        this.armed.delete(blockId);
        if (this.disposed) return;
        if (!this.queue.includes(blockId)) this.queue.push(blockId);
        this.pump();
      }, delayMs),
    );
    this.emit({ type: 'armed', blockId, delayMs });
  }

  private pump(): void {
    if (this.running || this.disposed) return;
    const blockId = this.queue.shift();
    if (blockId === undefined) return;
    const controller = new AbortController();
    this.running = { blockId, controller };
    void this.run(blockId, controller)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) this.fail(blockId, error);
      })
      .finally(() => {
        this.running = null;
        this.settle();
        this.pump();
      });
  }

  private canWrite(blockId: string): boolean {
    if (!this.o.isEditable()) {
      this.emit({ type: 'skipped', blockId, reason: 'read-only' });
      return false;
    }
    if (!editorCompatibility(this.doc).writable) {
      this.emit({ type: 'skipped', blockId, reason: 'update-required' });
      return false;
    }
    return true;
  }

  private fail(blockId: string, error: unknown): void {
    if (this.disposed) return;
    const attempt = (this.failures.get(blockId) ?? 0) + 1;
    this.failures.set(blockId, attempt);
    const retryInMs = this.backoff[attempt - 1] ?? null;
    this.emit({ type: 'failed', blockId, attempt, retryInMs, error });
    if (retryInMs !== null) this.arm(blockId, retryInMs);
  }

  private async run(blockId: string, controller: AbortController): Promise<void> {
    const { signal } = controller;
    const { recognizer } = this.o;
    if (!this.canWrite(blockId)) return;
    const input = recognitionInputOf(this.doc, blockId, { width: this.o.containerWidth?.(blockId) });
    if (!input) return; // the block is gone
    const record = readRecord(this.doc, blockId);
    if (input.strokes.strokes.length === 0) {
      if (record && clearRecord(this.doc, blockId, this.origin)) this.emit({ type: 'cleared', blockId });
      return;
    }
    if (record && record.strokeHash === input.strokeHash) return; // fresh
    let availability: InkRecognizerAvailability;
    try {
      availability = await recognizer.available();
    } catch {
      availability = 'unavailable';
    }
    if (signal.aborted || this.disposed) return this.emit({ type: 'aborted', blockId });
    if (availability !== 'ready') return this.emit({ type: 'unavailable', blockId, availability });
    this.emit({ type: 'started', blockId, strokes: input.strokes.strokes.length });
    const result = await recognizer.recognize(input.strokes, signal);
    if (signal.aborted || this.disposed) return this.emit({ type: 'aborted', blockId });
    if (!this.canWrite(blockId)) return;
    const clean = sanitizeRecognizedInk(result, new Set(input.strokes.strokes.map((s) => s.id)));
    const outcome = writeRecord(
      this.doc,
      blockId,
      {
        lines: clean.lines,
        engine: recognizer.id,
        engineVersion: recognizer.version,
        language: recognizer.language || RECOGNITION_LANGUAGE,
        strokeHash: input.strokeHash,
        recognizedAt: (this.o.now ?? Date.now)(),
        ...(clean.confidence === undefined ? {} : { confidence: clean.confidence }),
        source: recognizer.source ?? 'device',
      },
      this.origin,
    );
    if (outcome === 'written') {
      this.failures.delete(blockId);
      this.emit({ type: 'written', blockId, lines: clean.lines.length });
    } else if (outcome === 'stale-input') {
      this.emit({ type: 'stale-input', blockId });
      this.arm(blockId, this.idleMs);
    } else if (outcome === 'invalid') {
      throw new Error('the recognition record was rejected as invalid');
    }
  }
}

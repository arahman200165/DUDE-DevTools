/**
 * The per-session preview cache of live item cards (Milestone 993, PD-234): at most 500 previews (a least-recently-used cache), each bounded by `sanitizeCardPreview`, each kept fresh by the source's change
 * notifications. `peek` never waits: it answers what the cache holds (a `loading` preview while the first answer is on its way) and starts the read; the renderer asks again when `onChange` says an item moved.
 *
 * Rules the cache keeps:
 *  - A vault card (`vault: true` on the element) is never asked of the source: `peekCard` answers `vault-locked` itself, and a source's answer for such an item would be stripped to nothing anyway.
 *  - At most `concurrency` reads are in flight (default 4); the others wait their turn, newest request first (the card the user is looking at is the one asked for last).
 *  - A change notification, `invalidate`, or `clear` makes the next read start over; an answer to a read that was overtaken is dropped (a stale preview never replaces a newer one).
 *  - A source that throws or answers something malformed is `unavailable`; the cache never throws and never keeps content past eviction (an evicted item's subscription is closed).
 *  - The cache holds previews for THIS session only: nothing is written anywhere, and `dispose` drops them all.
 */
import { CARD_WORDS, cardIsVault, cardItemId, emptyPreview, sanitizeCardPreview, type CardPreview, type CardPreviewSource } from './card-model.js';
import type { CanvasElement } from '../types.js';

export const CARD_CACHE_DEFAULT_SIZE = 500;
export const CARD_CACHE_DEFAULT_CONCURRENCY = 4;

export interface CardPreviewCacheOptions {
  /** Entries kept (default 500, at least 1). */
  size?: number;
  /** Reads in flight at once (default 4, at least 1). */
  concurrency?: number;
}

interface Entry {
  preview: CardPreview;
  /** Bumped by every read or invalidation; an answer for an older number is dropped. */
  generation: number;
  loading: boolean;
  unsubscribe: (() => void) | null;
  abort: AbortController | null;
  /** True once a read was asked for and has not been satisfied: the queue holds it. */
  queued: boolean;
}

export class CardPreviewCache {
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<(itemId: string) => void>();
  private readonly queue: string[] = [];
  private inFlight = 0;
  private disposed = false;
  private readonly size: number;
  private readonly concurrency: number;

  constructor(private readonly source: CardPreviewSource, options: CardPreviewCacheOptions = {}) {
    this.size = Math.max(1, Math.floor(options.size ?? CARD_CACHE_DEFAULT_SIZE));
    this.concurrency = Math.max(1, Math.floor(options.concurrency ?? CARD_CACHE_DEFAULT_CONCURRENCY));
  }

  /** How many previews are held. */
  get count(): number {
    return this.entries.size;
  }

  has(itemId: string): boolean {
    return this.entries.has(itemId);
  }

  /** The item IDs held, least recently used first. */
  keys(): string[] {
    return Array.from(this.entries.keys());
  }

  onChange(listener: (itemId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The preview of an item now: what the cache holds, or `loading` (and a read is started). Never throws. */
  peek(itemId: string): CardPreview {
    if (this.disposed) return emptyPreview(itemId, 'unavailable');
    const hit = this.entries.get(itemId);
    if (hit !== undefined) {
      // most recently used goes last
      this.entries.delete(itemId);
      this.entries.set(itemId, hit);
      if (hit.preview.state === 'loading' && !hit.loading && !hit.queued) this.enqueue(itemId, hit);
      return hit.preview;
    }
    const entry: Entry = { preview: emptyPreview(itemId, 'loading'), generation: 0, loading: false, unsubscribe: null, abort: null, queued: false };
    this.entries.set(itemId, entry);
    try {
      entry.unsubscribe = this.source.subscribe(itemId, () => this.invalidate(itemId));
    } catch {
      entry.unsubscribe = null;
    }
    this.evict();
    this.enqueue(itemId, entry);
    return entry.preview;
  }

  /** The preview a card element shows: a vault card never reaches the source, a card with no item reads as `unavailable`. */
  peekCard(el: Pick<CanvasElement, 'kind' | 'data'>): CardPreview {
    const itemId = cardItemId(el);
    if (itemId === undefined) return emptyPreview('', 'unavailable');
    if (cardIsVault(el)) return { ...emptyPreview(itemId, 'vault-locked'), title: CARD_WORDS.vault };
    return this.peek(itemId);
  }

  /** The item changed (or the owner asks): the next `peek` answers what is held while a fresh read runs, and the listeners hear when it lands. */
  invalidate(itemId: string): void {
    const entry = this.entries.get(itemId);
    if (entry === undefined || this.disposed) return;
    entry.generation += 1;
    entry.abort?.abort();
    entry.abort = null;
    // keep showing the held preview while the new one is read; a `loading` one stays `loading`
    entry.loading = false;
    this.enqueue(itemId, entry);
  }

  invalidateAll(): void {
    for (const id of Array.from(this.entries.keys())) this.invalidate(id);
  }

  /** Drop one item's preview (and its subscription). */
  forget(itemId: string): void {
    const entry = this.entries.get(itemId);
    if (entry === undefined) return;
    this.release(itemId, entry);
  }

  clear(): void {
    for (const [id, entry] of Array.from(this.entries)) this.release(id, entry);
    this.queue.length = 0;
  }

  dispose(): void {
    this.clear();
    this.listeners.clear();
    this.disposed = true;
  }

  private release(itemId: string, entry: Entry): void {
    entry.generation += 1;
    entry.abort?.abort();
    entry.unsubscribe?.();
    this.entries.delete(itemId);
    const q = this.queue.indexOf(itemId);
    if (q >= 0) this.queue.splice(q, 1);
  }

  private evict(): void {
    while (this.entries.size > this.size) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      const entry = this.entries.get(oldest)!;
      this.release(oldest, entry);
    }
  }

  private enqueue(itemId: string, entry: Entry): void {
    if (entry.queued) return;
    entry.queued = true;
    this.queue.push(itemId);
    this.pump();
  }

  private pump(): void {
    while (this.inFlight < this.concurrency && this.queue.length > 0) {
      // newest request first: the card the user just scrolled to
      const itemId = this.queue.pop()!;
      const entry = this.entries.get(itemId);
      if (entry === undefined) continue;
      entry.queued = false;
      void this.read(itemId, entry);
    }
  }

  private async read(itemId: string, entry: Entry): Promise<void> {
    const generation = entry.generation;
    const abort = new AbortController();
    entry.abort = abort;
    entry.loading = true;
    this.inFlight += 1;
    let preview: CardPreview;
    try {
      preview = sanitizeCardPreview(itemId, await this.source.get(itemId, abort.signal));
    } catch {
      preview = emptyPreview(itemId, 'unavailable');
    } finally {
      this.inFlight -= 1;
    }
    const current = this.entries.get(itemId);
    if (current === entry && entry.generation === generation && !this.disposed) {
      entry.loading = false;
      entry.abort = null;
      entry.preview = preview;
      for (const l of [...this.listeners]) l(itemId);
    }
    this.pump();
  }
}

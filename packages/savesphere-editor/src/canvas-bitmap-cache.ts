/**
 * The decoded-bitmap cache of the canvas (Milestone 992), shared by the web page and the Android canvas page (Milestone 994 part B): a synchronous `ImageResolver` over asynchronous loading, with the PD-236
 * decoded-size guard and count and byte budgets. It lives in the editor package because the Android WebView bundle cannot import application sources; `apps/web`'s `canvas-image-intake.ts` re-exports it.
 */
import { IMAGE_FILE_MAX_PIXELS, IMAGE_FILE_MAX_SIDE } from '@dude-devtools/savesphere/image-file';

/** Decoded bitmaps kept alive at once; the least recently drawn is closed beyond this. 64 bitmaps of 40 MP would be 10 GB, so the byte budget below applies too. */
export const CANVAS_BITMAP_LIMIT = 48;
/** The most decoded pixels (width times height times 4 bytes) the page keeps at once: 256 MiB. */
export const CANVAS_BITMAP_BYTE_BUDGET = 256 * 1024 * 1024;

export type BitmapVerdict = { ok: true } | { ok: false; reason: 'empty' | 'too-wide' | 'too-many-pixels' };

/** Whether a decoded image is acceptable to keep as a bitmap: the same side and pixel limits the intake applies to a file (a hostile header can lie about the size; the decoded size cannot). */
export function checkDecodedSize(width: number, height: number): BitmapVerdict {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return { ok: false, reason: 'empty' };
  if (width > IMAGE_FILE_MAX_SIDE || height > IMAGE_FILE_MAX_SIDE) return { ok: false, reason: 'too-wide' };
  if (width * height > IMAGE_FILE_MAX_PIXELS) return { ok: false, reason: 'too-many-pixels' };
  return { ok: true };
}

export interface DecodedBitmap {
  readonly bitmap: ImageBitmap;
  readonly width: number;
  readonly height: number;
}

export interface BitmapCacheOptions {
  /** The object URL (or any URL) of the attachment's bytes: `ImageUrlCache.resolve`. */
  readonly resolveUrl: (sha256: string) => Promise<string>;
  /** Decode a URL into a bitmap with EXIF orientation applied (the width and height are the oriented ones). */
  readonly decode: (url: string) => Promise<DecodedBitmap>;
  /** A bitmap arrived (or failed): ask the view to redraw the elements that show it. */
  readonly onChange: (sha256: string) => void;
  readonly maxBitmaps?: number;
  readonly byteBudget?: number;
}

/**
 * The `ImageResolver` of the canvas view (Milestone 992): a synchronous lookup the painter calls each frame, backed by asynchronous loading. An unknown SHA-256 starts one load (shared by every element that
 * shows it) and answers `undefined` until the bitmap is ready, so the painter shows its placeholder; then `onChange` redraws. A decode that is too big, or that fails, is remembered as failed (no retry loop
 * every frame). The least recently drawn bitmaps are closed beyond the count and byte budgets, and `destroy()` closes them all and refuses further loads.
 */
export class CanvasBitmapCache {
  private readonly entries = new Map<string, { state: 'loading' } | { state: 'failed'; reason: string } | { state: 'ready'; value: DecodedBitmap; bytes: number }>();
  private readonly maxBitmaps: number;
  private readonly byteBudget: number;
  private destroyed = false;

  constructor(private readonly options: BitmapCacheOptions) {
    this.maxBitmaps = options.maxBitmaps ?? CANVAS_BITMAP_LIMIT;
    this.byteBudget = options.byteBudget ?? CANVAS_BITMAP_BYTE_BUDGET;
  }

  /** The painter's resolver. */
  readonly resolve = (sha256: string): ImageBitmap | undefined => {
    if (this.destroyed) return undefined;
    const e = this.entries.get(sha256);
    if (e === undefined) {
      this.load(sha256);
      return undefined;
    }
    if (e.state !== 'ready') return undefined;
    // most recently drawn last: re-insert
    this.entries.delete(sha256);
    this.entries.set(sha256, e);
    return e.value.bitmap;
  };

  /** Why an image could not be shown, or undefined (still loading, or fine). */
  failure(sha256: string): string | undefined {
    const e = this.entries.get(sha256);
    return e?.state === 'failed' ? e.reason : undefined;
  }

  get size(): number {
    return [...this.entries.values()].filter((e) => e.state === 'ready').length;
  }

  /** Forget a failure so the next draw tries again (after the user reconnects). */
  retryFailed(): void {
    for (const [k, v] of [...this.entries]) if (v.state === 'failed') this.entries.delete(k);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const e of this.entries.values()) if (e.state === 'ready') e.value.bitmap.close();
    this.entries.clear();
  }

  private load(sha256: string): void {
    this.entries.set(sha256, { state: 'loading' });
    void (async () => {
      try {
        const url = await this.options.resolveUrl(sha256);
        const decoded = await this.options.decode(url);
        if (this.destroyed) {
          decoded.bitmap.close();
          return;
        }
        const verdict = checkDecodedSize(decoded.width, decoded.height);
        if (!verdict.ok) {
          decoded.bitmap.close();
          this.entries.set(sha256, { state: 'failed', reason: verdict.reason });
        } else {
          this.entries.set(sha256, { state: 'ready', value: decoded, bytes: decoded.width * decoded.height * 4 });
          this.evict(sha256);
        }
      } catch (e) {
        if (!this.destroyed) this.entries.set(sha256, { state: 'failed', reason: e instanceof Error ? e.message : 'load-failed' });
      }
      if (!this.destroyed) this.options.onChange(sha256);
    })();
  }

  private evict(keep: string): void {
    let ready = [...this.entries].filter(([, e]) => e.state === 'ready') as [string, { state: 'ready'; value: DecodedBitmap; bytes: number }][];
    let bytes = ready.reduce((n, [, e]) => n + e.bytes, 0);
    while ((ready.length > this.maxBitmaps || bytes > this.byteBudget) && ready.length > 1) {
      const [oldKey, old] = ready[0]!;
      if (oldKey === keep) break;
      old.value.bitmap.close();
      this.entries.delete(oldKey); // an evicted image reloads (from the URL cache) the next time it is drawn
      bytes -= old.bytes;
      ready = ready.slice(1);
    }
  }
}

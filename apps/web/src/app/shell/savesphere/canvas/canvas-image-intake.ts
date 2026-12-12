/**
 * Images on the canvas, the pure half (32-SS4, Milestone 992; PD-223, PD-236). The web page adds an `image` element by the attachment's SHA-256 through the note pipeline (`SaveSphereImages.addImage`: type,
 * 50 MiB, 10,000 px a side, 40 megapixels from the file's own header, upload, attach); this module holds what is decided without a DOM, so a spec pins it: which files of a paste or drop count, how large the
 * element is, where it goes, whether a decoded bitmap is acceptable, and how many bitmaps are kept.
 */
import { IMAGE_FILE_MAX_PIXELS, IMAGE_FILE_MAX_SIDE } from '@dude-devtools/savesphere/image-file';

/** How many image files one paste or drop adds (a screenshot tool or a folder drag can carry hundreds). */
export const CANVAS_IMAGES_PER_GESTURE = 10;
/** The longest side of a newly placed image in canvas units (an image is never enlarged past its pixel size, and a big one is scaled down to this). */
export const CANVAS_IMAGE_MAX_PLACED_SIDE = 480;
export const CANVAS_IMAGE_MIN_PLACED_SIDE = 16;
/** Decoded bitmaps kept alive at once; the least recently drawn is closed beyond this. 64 bitmaps of 40 MP would be 10 GB, so the byte budget below applies too. */
export const CANVAS_BITMAP_LIMIT = 48;
/** The most decoded pixels (width times height times 4 bytes) the page keeps at once: 256 MiB. */
export const CANVAS_BITMAP_BYTE_BUDGET = 256 * 1024 * 1024;

/** The image files a clipboard or drag payload carries, in order, capped. Only `image/*` files: a text file or a PDF is left to its own handling. */
export function imageFilesFrom(transfer: { readonly files?: ArrayLike<File> | null } | null | undefined): readonly File[] {
  const files = transfer?.files ? Array.from(transfer.files) : [];
  return files.filter((file) => file.type.toLowerCase().startsWith('image/')).slice(0, CANVAS_IMAGES_PER_GESTURE);
}

/** True when the clipboard carries real text next to the picture (a copied table cell): then the canvas's own paste wins. */
export const transferHasText = (transfer: { getData: (type: string) => string } | null | undefined): boolean => (transfer?.getData('text/plain') ?? '').trim() !== '';

export interface PlacedSize {
  readonly w: number;
  readonly h: number;
}

/** The size in canvas units of a new image of `width` by `height` pixels: its pixel size, scaled down (never up) so the longest side is at most the placement cap, and never below a visible minimum. */
export function placedSizeFor(width: number, height: number): PlacedSize | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const k = Math.min(1, CANVAS_IMAGE_MAX_PLACED_SIDE / Math.max(width, height));
  const scaled = { w: width * k, h: height * k };
  const grow = Math.max(1, CANVAS_IMAGE_MIN_PLACED_SIDE / Math.min(scaled.w, scaled.h));
  return { w: Math.round(scaled.w * grow * 100) / 100, h: Math.round(scaled.h * grow * 100) / 100 };
}

/** Where the `index`th image of a gesture goes: centred on `at` for the first, each next one stepped down and right by 24 units so a batch does not stack exactly. Top-left corner of the box. */
export function placementFor(size: PlacedSize, at: readonly [number, number], index: number): [number, number] {
  const step = 24 * index;
  return [Math.round((at[0] - size.w / 2 + step) * 100) / 100, Math.round((at[1] - size.h / 2 + step) * 100) / 100];
}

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

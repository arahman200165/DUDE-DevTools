/**
 * Images on the canvas, the pure half (32-SS4, Milestone 992; PD-223, PD-236). The web page adds an `image` element by the attachment's SHA-256 through the note pipeline (`SaveSphereImages.addImage`: type,
 * 50 MiB, 10,000 px a side, 40 megapixels from the file's own header, upload, attach); this module holds what is decided without a DOM, so a spec pins it: which files of a paste or drop count, how large the
 * element is, where it goes, whether a decoded bitmap is acceptable, and how many bitmaps are kept.
 */
export { CANVAS_BITMAP_BYTE_BUDGET, CANVAS_BITMAP_LIMIT, CanvasBitmapCache, checkDecodedSize, type BitmapCacheOptions, type BitmapVerdict, type DecodedBitmap } from '@dude-devtools/savesphere-editor/canvas-bitmap-cache';

/** How many image files one paste or drop adds (a screenshot tool or a folder drag can carry hundreds). */
export const CANVAS_IMAGES_PER_GESTURE = 10;
/** The longest side of a newly placed image in canvas units (an image is never enlarged past its pixel size, and a big one is scaled down to this). */
export const CANVAS_IMAGE_MAX_PLACED_SIDE = 480;
export const CANVAS_IMAGE_MIN_PLACED_SIDE = 16;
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

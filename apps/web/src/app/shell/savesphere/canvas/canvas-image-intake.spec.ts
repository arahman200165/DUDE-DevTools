import { describe, expect, it, vi } from 'vitest';
import { CANVAS_IMAGES_PER_GESTURE, CANVAS_IMAGE_MAX_PLACED_SIDE, CanvasBitmapCache, checkDecodedSize, imageFilesFrom, placedSizeFor, placementFor, transferHasText, type DecodedBitmap } from './canvas-image-intake';

const file = (name: string, type: string): File => new File(['x'], name, { type });
const bitmap = (w: number, h: number): DecodedBitmap & { closed: () => boolean } => {
  let closed = false;
  return { bitmap: { width: w, height: h, close: () => (closed = true) } as unknown as ImageBitmap, width: w, height: h, closed: () => closed };
};
const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

describe('which files of a paste or drop count', () => {
  it('keeps only image files, in order, capped at ten', () => {
    const files = [file('a.txt', 'text/plain'), file('b.png', 'image/PNG'), file('c.pdf', 'application/pdf'), ...Array.from({ length: 14 }, (_, i) => file(`i${i}.jpg`, 'image/jpeg'))];
    const picked = imageFilesFrom({ files });
    expect(picked).toHaveLength(CANVAS_IMAGES_PER_GESTURE);
    expect(picked[0]!.name).toBe('b.png');
    expect(imageFilesFrom(null)).toEqual([]);
    expect(imageFilesFrom({ files: null })).toEqual([]);
  });

  it('a clipboard with real text next to the picture is the text paste', () => {
    expect(transferHasText({ getData: () => ' a cell ' })).toBe(true);
    expect(transferHasText({ getData: () => '  ' })).toBe(false);
    expect(transferHasText(null)).toBe(false);
  });
});

describe('placing an image', () => {
  it('uses the pixel size, scales a big image down to the cap, never up, and keeps the aspect ratio', () => {
    expect(placedSizeFor(200, 100)).toEqual({ w: 200, h: 100 });
    expect(placedSizeFor(4800, 2400)).toEqual({ w: CANVAS_IMAGE_MAX_PLACED_SIDE, h: CANVAS_IMAGE_MAX_PLACED_SIDE / 2 });
    expect(placedSizeFor(3000, 4000)!.h).toBe(CANVAS_IMAGE_MAX_PLACED_SIDE);
  });
  it('keeps a sliver visible and refuses nonsense', () => {
    const s = placedSizeFor(2, 1000)!;
    expect(Math.min(s.w, s.h)).toBeGreaterThanOrEqual(16);
    for (const [w, h] of [[0, 10], [10, 0], [NaN, 1], [-5, 5], [Infinity, 1]] as const) expect(placedSizeFor(w, h)).toBeNull();
  });
  it('centres the first image on the point and steps a batch', () => {
    expect(placementFor({ w: 100, h: 60 }, [500, 300], 0)).toEqual([450, 270]);
    expect(placementFor({ w: 100, h: 60 }, [500, 300], 2)).toEqual([498, 318]);
  });
});

describe('decoded size guard', () => {
  it('refuses empty, over-wide and over-large decodes', () => {
    expect(checkDecodedSize(100, 100)).toEqual({ ok: true });
    expect(checkDecodedSize(0, 100)).toEqual({ ok: false, reason: 'empty' });
    expect(checkDecodedSize(NaN, 100)).toEqual({ ok: false, reason: 'empty' });
    expect(checkDecodedSize(10_001, 10)).toEqual({ ok: false, reason: 'too-wide' });
    expect(checkDecodedSize(9000, 9000)).toEqual({ ok: false, reason: 'too-many-pixels' });
    expect(checkDecodedSize(8000, 5000)).toEqual({ ok: true }); // exactly 40 MP
  });
});

describe('the bitmap cache behind the image resolver', () => {
  it('answers undefined while loading, shares one load per SHA, redraws when it arrives, then answers the bitmap', async () => {
    const b = bitmap(10, 10);
    const decode = vi.fn(async () => b);
    const resolveUrl = vi.fn(async (sha: string) => `blob:${sha}`);
    const changed: string[] = [];
    const cache = new CanvasBitmapCache({ resolveUrl, decode, onChange: (s) => changed.push(s) });
    expect(cache.resolve('a')).toBeUndefined();
    expect(cache.resolve('a')).toBeUndefined();
    await settle();
    expect(resolveUrl).toHaveBeenCalledTimes(1);
    expect(decode).toHaveBeenCalledWith('blob:a');
    expect(changed).toEqual(['a']);
    expect(cache.resolve('a')).toBe(b.bitmap);
    expect(cache.size).toBe(1);
  });

  it('a decode over the limits is closed and remembered as failed, not retried every frame', async () => {
    const big = bitmap(9000, 9000);
    const decode = vi.fn(async () => big);
    const cache = new CanvasBitmapCache({ resolveUrl: async (s) => s, decode, onChange: () => undefined });
    cache.resolve('big');
    await settle();
    expect(big.closed()).toBe(true);
    expect(cache.failure('big')).toBe('too-many-pixels');
    expect(cache.resolve('big')).toBeUndefined();
    expect(decode).toHaveBeenCalledTimes(1);
    cache.retryFailed();
    cache.resolve('big');
    await settle();
    expect(decode).toHaveBeenCalledTimes(2);
  });

  it('a failing load is remembered with a reason and still redraws', async () => {
    const changed: string[] = [];
    const cache = new CanvasBitmapCache({
      resolveUrl: async () => {
        throw new Error('not found');
      },
      decode: async () => bitmap(1, 1),
      onChange: (s) => changed.push(s),
    });
    cache.resolve('x');
    await settle();
    expect(cache.failure('x')).toBe('not found');
    expect(changed).toEqual(['x']);
  });

  it('closes the least recently drawn bitmaps beyond its limit', async () => {
    const made: Record<string, ReturnType<typeof bitmap>> = {};
    const cache = new CanvasBitmapCache({
      resolveUrl: async (s) => s,
      decode: async (u) => (made[u] = bitmap(10, 10)),
      onChange: () => undefined,
      maxBitmaps: 2,
    });
    for (const s of ['a', 'b']) {
      cache.resolve(s);
      await settle();
    }
    cache.resolve('a'); // a is now the most recently drawn
    cache.resolve('c');
    await settle();
    expect(made['b']!.closed()).toBe(true);
    expect(made['a']!.closed()).toBe(false);
    expect(cache.size).toBe(2);
  });

  it('a byte budget closes old bitmaps too', async () => {
    const made: Record<string, ReturnType<typeof bitmap>> = {};
    const cache = new CanvasBitmapCache({ resolveUrl: async (s) => s, decode: async (u) => (made[u] = bitmap(100, 100)), onChange: () => undefined, byteBudget: 100 * 100 * 4 * 1.5 });
    for (const s of ['a', 'b']) {
      cache.resolve(s);
      await settle();
    }
    expect(made['a']!.closed()).toBe(true);
    expect(made['b']!.closed()).toBe(false);
  });

  it('destroy closes everything, and a load that finishes afterwards closes its bitmap and never redraws', async () => {
    const early = bitmap(5, 5);
    const late = bitmap(5, 5);
    let release: (() => void) | undefined;
    const changed: string[] = [];
    const cache = new CanvasBitmapCache({
      resolveUrl: async (s) => s,
      decode: async (u) => {
        if (u === 'late') await new Promise<void>((r) => (release = r));
        return u === 'late' ? late : early;
      },
      onChange: (s) => changed.push(s),
    });
    cache.resolve('early');
    await settle();
    cache.resolve('late');
    await settle();
    cache.destroy();
    expect(early.closed()).toBe(true);
    release?.();
    await settle();
    expect(late.closed()).toBe(true);
    expect(changed).toEqual(['early']);
    expect(cache.resolve('early')).toBeUndefined();
  });
});

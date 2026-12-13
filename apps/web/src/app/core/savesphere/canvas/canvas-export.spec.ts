import { describe, expect, it, vi } from 'vitest';
import { CanvasStore, canvasSnapshot, type CanvasElement } from '@dude-devtools/savesphere-canvas';
import {
  CANVAS_EXPORT_PALETTE,
  EXPORT_IMAGE_LIMITS,
  EXPORT_NAME_MAX_CHARS,
  buildCanvasPngRequest,
  buildCanvasSvg,
  bytesToBase64,
  canvasExportFileName,
  collectImageDataUris,
  exportImageShas,
  exportTargetOf,
  rasterizeCanvasPng,
  safeNamePart,
  type RasterPorts,
} from './canvas-export';

const WHOLE = { frameId: null, frameTitle: null } as const;

function sampleStore(): CanvasStore {
  const s = new CanvasStore();
  s.add({ id: 'f1', kind: 'frame', transform: [0, 0], w: 200, h: 100, style: { title: 'Plan <b>one</b>' } });
  s.add({ id: 't1', kind: 'text', transform: [10, 10], w: 100, h: 30, text: 'inside </text><script>alert(1)</script>', parent: 'f1' });
  s.add({ id: 't2', kind: 'text', transform: [400, 10], w: 100, h: 30, text: 'outside' });
  return s;
}

describe('canvasExportFileName', () => {
  it('uses the title, adds the frame title, and ends in the format', () => {
    expect(canvasExportFileName('Roadmap', 'svg')).toBe('Roadmap.svg');
    expect(canvasExportFileName('Roadmap', 'png', 'Q1')).toBe('Roadmap - Q1.png');
  });

  it('falls back for an empty, blank or all-unsafe title', () => {
    expect(canvasExportFileName('', 'svg')).toBe('Canvas.svg');
    expect(canvasExportFileName('   ', 'png')).toBe('Canvas.png');
    expect(canvasExportFileName('///***', 'png', '???')).toBe('Canvas - Frame.png');
  });

  it('removes path separators, reserved characters, controls and bidi controls', () => {
    const name = canvasExportFileName('..\\..\\evil/<name>:"x"|y?*\u0000\u0007‮txt.exe', 'svg');
    expect(name).not.toMatch(/[\\/:*?"<>|\u0000-\u001f‮]/);
    expect(name.endsWith('.svg')).toBe(true);
    expect(name.startsWith('.')).toBe(false);
  });

  it('never yields a Windows device name, dots or a trailing space', () => {
    for (const reserved of ['CON', 'nul', 'COM1', 'lpt9', 'aux.txt', 'PRN']) expect(canvasExportFileName(reserved, 'svg'), reserved).toBe('Canvas.svg');
    expect(safeNamePart('name. . .', 'x')).toBe('name');
    expect(safeNamePart('..', 'x')).toBe('x');
  });

  it('is bounded and never cuts a surrogate pair or keeps a lone one', () => {
    const long = safeNamePart('😀'.repeat(200), 'x');
    expect([...long].length).toBe(EXPORT_NAME_MAX_CHARS);
    expect(long).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
    expect(safeNamePart('a\ud800b', 'x')).toBe('a b');
    expect(safeNamePart('x'.repeat(5000), 'y').length).toBe(EXPORT_NAME_MAX_CHARS);
  });
});

describe('exportTargetOf', () => {
  const elements = new Map<string, CanvasElement>([
    ['f1', { id: 'f1', kind: 'frame', z: 'a', style: { title: 'Plan' } }],
    ['t1', { id: 't1', kind: 'text', z: 'b' }],
  ]);
  const title = (el: CanvasElement): string | null => (typeof el.style?.title === 'string' ? el.style.title : null);
  it('is the frame only when exactly one frame is selected', () => {
    expect(exportTargetOf(['f1'], (id) => elements.get(id), title)).toEqual({ frameId: 'f1', frameTitle: 'Plan' });
    expect(exportTargetOf([], (id) => elements.get(id), title)).toEqual(WHOLE);
    expect(exportTargetOf(['f1', 't1'], (id) => elements.get(id), title)).toEqual(WHOLE);
    expect(exportTargetOf(['t1'], (id) => elements.get(id), title)).toEqual(WHOLE);
    expect(exportTargetOf(['gone'], (id) => elements.get(id), title)).toEqual(WHOLE);
  });
});

describe('buildCanvasSvg and buildCanvasPngRequest', () => {
  it('exports on a white page with the print palette, and escapes hostile text', () => {
    const svg = buildCanvasSvg({ snapshot: canvasSnapshot(sampleStore()), target: WHOLE });
    expect(svg).toContain('#ffffff');
    expect(svg).not.toContain('<script');
    expect(svg).not.toContain('</text><script>');
    expect(svg).toContain('&lt;');
    expect(Object.values(CANVAS_EXPORT_PALETTE).every((c) => /^#[0-9a-f]{6}$/.test(c))).toBe(true);
  });

  it('exports one frame: the frame and what is inside it, not the rest', () => {
    const snapshot = canvasSnapshot(sampleStore());
    const svg = buildCanvasSvg({ snapshot, target: { frameId: 'f1', frameTitle: 'Plan' } });
    expect(svg).toContain('inside');
    expect(svg).not.toContain('outside');
    expect(() => buildCanvasSvg({ snapshot, target: { frameId: 'missing', frameTitle: null } })).toThrow();
  });

  it('asks for a PNG of a bounded size', () => {
    const request = buildCanvasPngRequest({ snapshot: canvasSnapshot(sampleStore()), target: WHOLE }, 2);
    expect(request.mediaType).toBe('image/png');
    expect(request.width).toBeGreaterThan(0);
    expect(request.width).toBeLessThanOrEqual(8192);
    expect(request.height).toBeLessThanOrEqual(8192);
    const huge = new CanvasStore();
    huge.add({ id: 'far', kind: 'text', transform: [0, 0], w: 10, h: 10, text: 'a' });
    huge.add({ id: 'far2', kind: 'text', transform: [500000, 500000], w: 10, h: 10, text: 'b' });
    const clamped = buildCanvasPngRequest({ snapshot: canvasSnapshot(huge), target: WHOLE }, 16);
    expect(clamped.reduced).toBe(true);
    expect(clamped.width * clamped.height).toBeLessThanOrEqual(32 * 1024 * 1024);
  });
});

describe('images in an export', () => {
  const sha = (n: number): string => n.toString(16).padStart(64, '0');
  it('lists the SHA-256s of the exported image elements, once each, and only the frame\'s own for a frame export', () => {
    const s = new CanvasStore();
    s.add({ id: 'f', kind: 'frame', transform: [0, 0], w: 100, h: 100 });
    s.add({ id: 'i1', kind: 'image', transform: [0, 0], w: 10, h: 10, data: { sha: sha(1) }, parent: 'f' });
    s.add({ id: 'i2', kind: 'image', transform: [200, 0], w: 10, h: 10, data: { sha: sha(2) } });
    s.add({ id: 'i3', kind: 'image', transform: [300, 0], w: 10, h: 10, data: { sha: sha(2) } });
    s.add({ id: 'bad', kind: 'image', transform: [400, 0], w: 10, h: 10, data: { sha: 'not-a-sha' } });
    const snapshot = canvasSnapshot(s);
    expect(exportImageShas(snapshot, WHOLE).sort()).toEqual([sha(1), sha(2)]);
    expect(exportImageShas(snapshot, { frameId: 'f', frameTitle: null })).toEqual([sha(1)]);
  });

  it('reads each image once as a bounded raster data URI and leaves out the rest', async () => {
    const png = (size: number): Blob => new Blob([new Uint8Array(size).fill(7)], { type: 'image/png' });
    const blobs: Record<string, Blob> = {
      ok: png(10),
      svg: new Blob(['<svg/>'], { type: 'image/svg+xml' }),
      big: png(EXPORT_IMAGE_LIMITS.perImageBytes + 1),
      empty: png(0),
    };
    const read = vi.fn(async (name: string) => {
      if (name === 'fail') throw new Error('network');
      return blobs[name]!;
    });
    const out = await collectImageDataUris(['ok', 'svg', 'big', 'empty', 'fail'], read, bytesToBase64);
    expect([...out.keys()]).toEqual(['ok']);
    expect(out.get('ok')).toMatch(/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/);
    expect(read).toHaveBeenCalledTimes(5);
  });

  it('stops at the total budget', async () => {
    const each = EXPORT_IMAGE_LIMITS.perImageBytes;
    const read = async (): Promise<Blob> => new Blob([new Uint8Array(each)], { type: 'image/jpeg' });
    const out = await collectImageDataUris(['a', 'b', 'c', 'd', 'e', 'f'], read, () => 'AA==');
    expect(out.size).toBe(Math.floor(EXPORT_IMAGE_LIMITS.totalBytes / each));
  });

  it('a data URI reaches the SVG and a placeholder stands in for an image with none', () => {
    const s = new CanvasStore();
    s.add({ id: 'i1', kind: 'image', transform: [0, 0], w: 10, h: 10, data: { sha: sha(1) } });
    s.add({ id: 'i2', kind: 'image', transform: [20, 0], w: 10, h: 10, data: { sha: sha(2) } });
    const svg = buildCanvasSvg({ snapshot: canvasSnapshot(s), target: WHOLE, images: new Map([[sha(1), 'data:image/png;base64,AAAA']]) });
    expect(svg).toContain('data:image/png;base64,AAAA');
    expect(svg).toContain(`sha256:${sha(2)}`);
  });
});

describe('rasterizeCanvasPng', () => {
  it('draws the SVG at the request size and answers the canvas blob', async () => {
    const drawn: number[][] = [];
    const loaded: string[] = [];
    const ports: RasterPorts = {
      loadImage: async (url) => {
        loaded.push(url);
        return {} as CanvasImageSource;
      },
      createCanvas: () => ({
        getContext: () => ({ drawImage: (_image, x, y, w, h) => void drawn.push([x, y, w, h]) }),
        toBlob: (cb) => cb(new Blob(['png'], { type: 'image/png' })),
      }),
    };
    const blob = await rasterizeCanvasPng({ svg: '<svg a="b"/>', width: 40, height: 30, scale: 1, reduced: false, mediaType: 'image/png' }, ports);
    expect(blob.type).toBe('image/png');
    expect(drawn).toEqual([[0, 0, 40, 30]]);
    expect(loaded[0]).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
    expect(loaded[0]).not.toContain('<svg');
  });

  it('rejects when there is no 2D context or no blob', async () => {
    const request = { svg: '<svg/>', width: 1, height: 1, scale: 1, reduced: false, mediaType: 'image/png' as const };
    const base = { loadImage: async () => ({}) as CanvasImageSource };
    await expect(rasterizeCanvasPng(request, { ...base, createCanvas: () => ({ getContext: () => null, toBlob: () => undefined }) })).rejects.toThrow();
    await expect(rasterizeCanvasPng(request, { ...base, createCanvas: () => ({ getContext: () => ({ drawImage: () => undefined }), toBlob: (cb) => cb(null) }) })).rejects.toThrow();
  });
});

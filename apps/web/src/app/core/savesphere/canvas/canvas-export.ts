import {
  canvasToPngRequest,
  canvasToSvg,
  type CanvasElement,
  type CanvasPngRequest,
  type CanvasSnapshot,
  type CanvasSvgOptions,
} from '@dude-devtools/savesphere-canvas';

/**
 * Exporting a canvas as a file (32-SS4, Milestone 994, PD-233). The pure half of the "Export SVG" and "Export PNG" buttons: which part is exported (the whole canvas, or the one frame that is selected), the file
 * name (sanitised: a canvas title is user text and becomes a file name on someone's disk), the options handed to the portable exporter, how an image element's bytes become a bounded `data:` URI, and the raster
 * step that turns the exporter's SVG into a PNG with a `<canvas>`. The portable exporter (`canvasToSvg`, `canvasToPngRequest`) escapes everything that reaches the file; nothing here adds markup. Saving goes
 * through the shared `downloadFile` (a browser download; the Electron app's download handler shows its save dialog, as for every other export).
 */

/**
 * Exports are for use outside the app, which has no theme: the colour names an element's style may use map to fixed print colours on a white page (like the mirror's `.canvas.svg`), never to the current theme, so
 * a canvas drawn in a dark theme is not exported as pale ink on nothing.
 */
export const CANVAS_EXPORT_PALETTE: Readonly<Record<string, string>> = {
  fg: '#000000', muted: '#5b6470', accent: '#1d4ed8', bg: '#ffffff', surface: '#f3f4f6', border: '#9ca3af',
};

export const CANVAS_EXPORT_BACKGROUND = '#ffffff';

/** The most one embedded image and all embedded images may weigh in the file (bytes before base64). A larger image stays the placeholder, so one huge photo cannot make a giant file. */
export const EXPORT_IMAGE_LIMITS = { perImageBytes: 4 * 1024 * 1024, totalBytes: 16 * 1024 * 1024, maxImages: 64 } as const;

export type CanvasExportFormat = 'svg' | 'png';

/** What gets exported: the whole canvas, or one frame (the selection is exactly one frame element). */
export interface CanvasExportTarget {
  readonly frameId: string | null;
  readonly frameTitle: string | null;
}

/** The export target of a selection: the one selected frame, else the whole canvas. A frame whose element is gone is the whole canvas. */
export function exportTargetOf(selection: readonly string[], elementOf: (id: string) => CanvasElement | undefined, frameTitleOf: (el: CanvasElement) => string | null): CanvasExportTarget {
  if (selection.length !== 1) return { frameId: null, frameTitle: null };
  const el = elementOf(selection[0]!);
  if (el === undefined || el.kind !== 'frame') return { frameId: null, frameTitle: null };
  return { frameId: el.id, frameTitle: frameTitleOf(el) };
}

// ---- file names ---------------------------------------------------------------------------------------------------------------------------------

const RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
// path separators and the characters Windows refuses, C0/C1 controls, zero-width and bidirectional controls (they reorder a name's display), the BOM and lone surrogates
const UNSAFE = /[\\/:*?"<>|\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁩﻿]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

export const EXPORT_NAME_MAX_CHARS = 80;

/** One name part made safe: no separators, controls or reserved characters, no dots or spaces at the ends, at most `EXPORT_NAME_MAX_CHARS` characters (never cutting a surrogate pair), never empty. */
export function safeNamePart(raw: string, fallback: string): string {
  let name = raw.normalize('NFC').replace(UNSAFE, ' ').replace(/\s+/g, ' ').trim();
  name = [...name].slice(0, EXPORT_NAME_MAX_CHARS).join('').replace(/^[.\s]+|[.\s]+$/g, '');
  if (name === '' || RESERVED_NAME.test(name)) return fallback;
  return name;
}

/** The file name of an export: `<canvas title>[ - <frame title>].svg|png`. An empty title is `Canvas`; a frame with no title is `Frame`. */
export function canvasExportFileName(canvasTitle: string, format: CanvasExportFormat, frameTitle: string | null = null): string {
  const base = safeNamePart(canvasTitle, 'Canvas');
  const frame = frameTitle === null ? '' : ` - ${safeNamePart(frameTitle, 'Frame')}`;
  return `${base}${frame}.${format}`;
}

// ---- what the exporter is given -----------------------------------------------------------------------------------------------------------------

export interface CanvasExportInputs {
  readonly snapshot: CanvasSnapshot;
  readonly target: CanvasExportTarget;
  /** A card's cached preview (the session's cache, `peekCard`): the vault rules live there, a vault card never reaches an item lookup. */
  readonly cardPreview?: CanvasSvgOptions['cardPreview'];
  /** `data:` URIs of the images that could be read, by SHA-256. */
  readonly images?: ReadonlyMap<string, string>;
}

function svgOptions(inputs: CanvasExportInputs): CanvasSvgOptions {
  const images = inputs.images;
  return {
    background: CANVAS_EXPORT_BACKGROUND,
    autoColor: '#000000',
    palette: CANVAS_EXPORT_PALETTE,
    ...(inputs.target.frameId === null ? {} : { frameId: inputs.target.frameId }),
    ...(inputs.cardPreview === undefined ? {} : { cardPreview: inputs.cardPreview }),
    ...(images === undefined ? {} : { imageHref: (sha: string) => images.get(sha) }),
  };
}

/** The SVG text of the export. Throws a `CanvasError` (`unknown-element`) when the frame is gone: the caller words it. */
export function buildCanvasSvg(inputs: CanvasExportInputs): string {
  return canvasToSvg(inputs.snapshot, svgOptions(inputs));
}

/** What the browser rasterises into a PNG: the SVG and the clamped pixel size (`scale` 2 for a sharper file, reduced to stay inside the limits). */
export function buildCanvasPngRequest(inputs: CanvasExportInputs, scale = 2): CanvasPngRequest {
  return canvasToPngRequest(inputs.snapshot, { ...svgOptions(inputs), scale });
}

/** The SHA-256s of the image elements an export will show (the whole canvas, or the frame and what is inside it). Capped, in element order. */
export function exportImageShas(snapshot: CanvasSnapshot, target: CanvasExportTarget): string[] {
  const inFrame = target.frameId === null ? null : descendantIds(snapshot.elements, target.frameId);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const el of snapshot.elements) {
    if (el.kind !== 'image' || (inFrame !== null && !inFrame.has(el.id))) continue;
    const sha = el.data !== undefined && !(el.data instanceof Uint8Array) ? el.data['sha'] : undefined;
    if (typeof sha !== 'string' || !/^[0-9a-f]{64}$/.test(sha) || seen.has(sha)) continue;
    seen.add(sha);
    out.push(sha);
    if (out.length >= EXPORT_IMAGE_LIMITS.maxImages) break;
  }
  return out;
}

function descendantIds(elements: readonly CanvasElement[], frameId: string): Set<string> {
  const children = new Map<string, string[]>();
  for (const el of elements) if (el.parent !== undefined) (children.get(el.parent) ?? children.set(el.parent, []).get(el.parent)!).push(el.id);
  const out = new Set<string>([frameId]);
  const queue = [frameId];
  while (queue.length > 0) for (const child of children.get(queue.pop()!) ?? []) if (!out.has(child)) { out.add(child); queue.push(child); }
  return out;
}

const RASTER_MEDIA = /^image\/(?:png|jpeg|gif|webp|avif)$/;

/**
 * The images of an export as `data:` URIs: each blob is read once, only a raster type within `perImageBytes`, and the sum stays within `totalBytes`; anything else, or a read that fails, is left out (the exporter
 * then draws its placeholder). The reads are the caller's (`read` resolves a SHA-256 to a Blob), so this stays testable and never names a network.
 */
export async function collectImageDataUris(shas: readonly string[], read: (sha: string) => Promise<Blob>, toBase64: (bytes: Uint8Array) => string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  let total = 0;
  for (const sha of shas) {
    if (total >= EXPORT_IMAGE_LIMITS.totalBytes) break;
    try {
      const blob = await read(sha);
      if (!RASTER_MEDIA.test(blob.type) || blob.size === 0 || blob.size > EXPORT_IMAGE_LIMITS.perImageBytes || total + blob.size > EXPORT_IMAGE_LIMITS.totalBytes) continue;
      total += blob.size;
      out.set(sha, `data:${blob.type};base64,${toBase64(new Uint8Array(await blob.arrayBuffer()))}`);
    } catch {
      // an unreadable image is a placeholder in the file
    }
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

// ---- the raster step (browser) ------------------------------------------------------------------------------------------------------------------

/** The browser surfaces the raster step needs, injectable so the flow is specced without a real canvas. */
export interface RasterPorts {
  loadImage(svgDataUrl: string): Promise<CanvasImageSource>;
  createCanvas(width: number, height: number): { getContext(kind: '2d'): { drawImage(image: CanvasImageSource, x: number, y: number, w: number, h: number): void } | null; toBlob(callback: (blob: Blob | null) => void, type: string): void };
}

export const browserRasterPorts: RasterPorts = {
  async loadImage(url) {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  },
  createCanvas(width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas as unknown as ReturnType<RasterPorts['createCanvas']>;
  },
};

/** Rasterises the export's SVG into a PNG at the request's size. Rejects when the browser cannot draw it; the caller words that. */
export async function rasterizeCanvasPng(request: CanvasPngRequest, ports: RasterPorts = browserRasterPorts): Promise<Blob> {
  const image = await ports.loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(request.svg)}`);
  const canvas = ports.createCanvas(request.width, request.height);
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('A 2D canvas is not available.');
  ctx.drawImage(image, 0, 0, request.width, request.height);
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => (blob === null ? reject(new Error('The PNG could not be made.')) : resolve(blob)), 'image/png'));
}

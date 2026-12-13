/**
 * Portable exports of a canvas (32-SS4, Milestone 990, PD-233): the deterministic SVG of the whole canvas or of one frame, the PNG request a renderer rasterises, and the JSON sidecar of the read-only mirror.
 *
 * Pure: no DOM, no Node built-ins, no clock and no randomness, so the same snapshot and options give the same bytes on the Hub, in the web app and on Android. Every piece of text and every attribute value is
 * escaped, colours are accepted only as `#rrggbb[aa]` (or a name the caller maps through `palette`), and an image is an `<image href>` only when the href is a `sha256:<hex>` reference or a base64 raster
 * data URI the caller's resolver returned (never an SVG, never a URL). Text is plain text lines from the element's fragment; no HTML ever reaches the output.
 *
 * PNG: this package draws no pixels. `canvasToPngRequest` gives the SVG and the pixel size a renderer rasterises (the web app and the desktop renderer through an `Image` and a canvas; Android through the editor
 * WebView). The Hub has no PNG export route in this milestone: its `@napi-rs/canvas` side folder (`recognition/pdf-page-renderer.ts`) exists to render PDF pages for recognition, an optional component that may
 * be absent, so a server-side canvas rasteriser is not made a requirement of an export.
 */
import { inkPaths, outlinesToPathData, type InkPath } from '@dude-devtools/savesphere-ink';
import { CARD_TYPE_LABELS, CARD_WORDS, cardIsVault, cardItemId, cardStateWords, type CardPreview } from './cards/card-model.js';
import { CanvasError } from './errors.js';
import { resolveConnector } from './connectors.js';
import { FRAME_TITLE_HEIGHT, elementBounds, shapeOf, shapeOutline } from './element-geometry.js';
import { IDENTITY, boxBounds, boundsOfPoints, isFiniteBounds, multiply, padBounds, translation, unionBounds } from './geometry.js';
import { decodeInkElement } from './ink-element.js';
import { sortByZ } from './order.js';
import type { CanvasStore } from './store.js';
import type { Bounds, CanvasElement, Vec } from './types.js';

/** The ceilings an export keeps so a hostile or huge canvas cannot make a huge file. */
export const CANVAS_EXPORT_LIMITS = {
  /** Characters of one text element, a card title or a frame title that reach the output (longer text ends in an ellipsis). */
  textChars: 4000,
  /** Lines of one text element. */
  textLines: 200,
  /** Characters of one line. */
  lineChars: 500,
  /** Characters of a title (a card or a frame). */
  titleChars: 200,
  /** The padding around the whole canvas, in world units. */
  padding: 16,
  /** Longest side and total pixels of a PNG request. */
  pngMaxSide: 8192,
  pngMaxPixels: 32 * 1024 * 1024,
} as const;

/** What an export reads: the elements (any order) and the plain text of each text element. Build one with `canvasSnapshot(store)`; a Hub or a test may build it by hand. */
export interface CanvasSnapshot {
  elements: readonly CanvasElement[];
  /** Plain text by text element ID. */
  texts: Readonly<Record<string, string>>;
}

/** The snapshot of a live store: its elements in the total order and the text of its text elements. */
export function canvasSnapshot(store: CanvasStore): CanvasSnapshot {
  const elements = store.list();
  const texts: Record<string, string> = {};
  for (const el of elements) if (el.kind === 'text') texts[el.id] = store.text(el.id);
  return { elements, texts };
}

export interface CanvasSvgOptions {
  /** Export one frame: its box and title strip are the view box, only the frame and its descendants are drawn, and everything is clipped to the box. An unknown ID or a non-frame is `unknown-element`. */
  frameId?: string;
  /** A background fill, `#rrggbb` or `#rrggbbaa`; none by default, so the export is transparent. */
  background?: string;
  /** What `auto` ink and a missing stroke resolve to (default `#000000`). */
  autoColor?: string;
  /** Maps a colour name (a theme token) found in a style to `#rrggbb[aa]`; a name it does not map falls back to the default. */
  palette?: Readonly<Record<string, string>>;
  /**
   * An image's href by SHA-256: a base64 raster data URI (`data:image/png|jpeg|gif|webp|avif;base64,...`). Anything else, or `undefined`, gives the placeholder `href="sha256:<hex>"` and a dashed outline, so the SVG
   * stays small and the bytes stay where they are (the original is the attachment).
   */
  imageHref?: (sha256: string, element: CanvasElement) => string | undefined;
  /** The title a card shows, by the item it points at (a live title, or `undefined` for a missing or private item); the title stored on the card is the fallback. */
  cardTitle?: (itemId: string, element: CanvasElement) => string | undefined;
  /**
   * The cached preview of a card's item (Milestone 993, PD-234): its state, title and type, read from the session's preview cache (`CardPreviewCache.peek`), never fetched here. Wins over `cardTitle`. A vault
   * card (`vault: true`) is NEVER resolved: it always reads "Vault item", and so does any answer in the `vault-locked` state; a tombstone reads "Item deleted" and an item still loading or not known reads
   * "Item unavailable". The words stand in for the title only: no tags, text or thumbnail ever reach the SVG.
   */
  cardPreview?: (itemId: string, element: CanvasElement) => Pick<CardPreview, 'state' | 'title' | 'type'> | undefined;
  /** World units around the content of a whole-canvas export (default 16). A frame export has none. */
  padding?: number;
}

export interface CanvasSvg {
  svg: string;
  /** The SVG's width and height in pixels at scale 1, whole numbers of at least 1. */
  width: number;
  height: number;
}

// ---- escaping and numbers ---------------------------------------------------------------------------------------------------------------------------

// XML 1.0 forbids most control characters, and a lone surrogate or U+FFFE/U+FFFF is not a character at all: they are dropped, tab and newline become a space.
const INVALID_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g;
const LONE_HIGH = /[\ud800-\udbff](?![\udc00-\udfff])/g;
const LONE_LOW = /(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** Text safe for an XML text node or an attribute value: invalid characters removed, `& < > " '` escaped (so `]]>` and `<script>` are inert). */
export function escapeSvgText(text: string): string {
  return text
    .replace(/[\t\r\n]+/g, ' ')
    .replace(INVALID_XML, '')
    .replace(LONE_HIGH, '')
    .replace(LONE_LOW, '')
    .replace(/[&<>"']/g, (ch) => (ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '"' ? '&quot;' : '&#39;'));
}

/** At most `max` code points, with an ellipsis when cut. */
function clip(text: string, max: number): string {
  const points = Array.from(text);
  return points.length <= max ? text : `${points.slice(0, Math.max(0, max - 1)).join('')}…`;
}

const r2 = (v: number): number => {
  if (!Number.isFinite(v)) return 0;
  const n = Math.round(v * 100) / 100;
  return n === 0 ? 0 : n;
};
const r4 = (v: number): number => {
  if (!Number.isFinite(v)) return 0;
  const n = Math.round(v * 1e4) / 1e4;
  return n === 0 ? 0 : n;
};

const HEX_COLOR = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/;
const SHA256 = /^[0-9a-f]{64}$/;
const DATA_IMAGE = /^data:image\/(?:png|jpeg|gif|webp|avif);base64,[A-Za-z0-9+/]*={0,2}$/;

interface Paint { color: string; opacity?: number }

function paintOf(value: unknown, options: CanvasSvgOptions, fallback: string | null): Paint | null {
  const raw = typeof value === 'string' ? (HEX_COLOR.test(value) ? value : options.palette?.[value]) : undefined;
  const hex = raw !== undefined && HEX_COLOR.test(raw) ? raw : fallback;
  if (hex === null) return null;
  const rgb = hex.slice(0, 7).toLowerCase();
  if (hex.length === 9) return { color: rgb, opacity: r2(parseInt(hex.slice(7), 16) / 255) };
  return { color: rgb };
}

const fillAttrs = (paint: Paint | null): string => (paint === null ? ' fill="none"' : ` fill="${paint.color}"${paint.opacity === undefined || paint.opacity >= 1 ? '' : ` fill-opacity="${paint.opacity}"`}`);
const strokeAttrs = (paint: Paint | null, width: number, dash?: string): string =>
  paint === null
    ? ' stroke="none"'
    : ` stroke="${paint.color}" stroke-width="${r2(width)}"${paint.opacity === undefined || paint.opacity >= 1 ? '' : ` stroke-opacity="${paint.opacity}"`}${dash === undefined ? '' : ` stroke-dasharray="${dash}"`} stroke-linejoin="round" stroke-linecap="round"`;

const strokeWidthOf = (el: CanvasElement, fallback: number): number => (typeof el.style?.sw === 'number' && Number.isFinite(el.style.sw) && el.style.sw >= 0 && el.style.sw <= 200 ? el.style.sw : fallback);

const transformAttr = (el: CanvasElement): string => {
  const m = el.transform;
  if (m === undefined) return '';
  if (m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 && m[4] === 0 && m[5] === 0) return '';
  return ` transform="matrix(${m.map(r4).join(' ')})"`;
};

const sizeOf = (el: CanvasElement): { w: number; h: number } | undefined =>
  typeof el.w === 'number' && typeof el.h === 'number' && Number.isFinite(el.w) && Number.isFinite(el.h) && el.w >= 0 && el.h >= 0 ? { w: el.w, h: el.h } : undefined;

// ---- drawing one element ------------------------------------------------------------------------------------------------------------------------------

const FONT = 'font-family="sans-serif"';
const TEXT_SIZE = 16;
const TEXT_LINE = 20;

interface Context {
  options: CanvasSvgOptions;
  auto: string;
  lookup: (id: string) => CanvasElement | undefined;
  texts: Readonly<Record<string, string>>;
  /** Clip paths, numbered in the order they are used (so the ids are deterministic). */
  defs: string[];
}

function clipTo(ctx: Context, w: number, h: number): string {
  const id = `c${ctx.defs.length}`;
  ctx.defs.push(`<clipPath id="${id}"><rect x="0" y="0" width="${r2(w)}" height="${r2(h)}"/></clipPath>`);
  return id;
}

/** The plain text lines of a text element, cut to the export limits. */
function textLines(text: string): string[] {
  let budget = CANVAS_EXPORT_LIMITS.textChars;
  const lines: string[] = [];
  for (const line of text.split(/\r\n|\r|\n/)) {
    if (lines.length >= CANVAS_EXPORT_LIMITS.textLines || budget <= 0) { lines.push('…'); break; }
    const cut = clip(line, Math.min(CANVAS_EXPORT_LIMITS.lineChars, budget));
    budget -= Array.from(line).length;
    lines.push(cut);
  }
  return lines;
}

function drawInk(ctx: Context, el: CanvasElement): string {
  const stroke = decodeInkElement(el);
  if (stroke === undefined) return '';
  const paths: InkPath[] = inkPaths([stroke], { autoColor: paintOf(ctx.auto, ctx.options, '#000000')?.color ?? '#000000' });
  let out = '';
  for (const p of paths) {
    const d = outlinesToPathData(p.outlines);
    if (d === '') continue;
    const opacity = p.opacity < 1 ? ` fill-opacity="${r2(p.opacity)}"` : '';
    const tf = p.transform === undefined ? '' : ` transform="matrix(${p.transform.map(r4).join(' ')})"`;
    out += `<path d="${d}" fill="${p.color}"${opacity} fill-rule="nonzero"${tf}/>`;
  }
  return out;
}

function drawShape(ctx: Context, el: CanvasElement): string {
  const size = sizeOf(el);
  if (size === undefined) return '';
  const { w, h } = size;
  const shape = shapeOf(el);
  const stroke = strokeAttrs(paintOf(el.style?.stroke, ctx.options, ctx.auto), strokeWidthOf(el, 2));
  const fill = shape === 'line' ? ' fill="none"' : fillAttrs(el.style?.fill === undefined || el.style.fill === null ? null : paintOf(el.style.fill, ctx.options, null));
  let body: string;
  if (shape === 'rectangle') body = `<rect x="0" y="0" width="${r2(w)}" height="${r2(h)}"${fill}${stroke}/>`;
  else if (shape === 'ellipse') body = `<ellipse cx="${r2(w / 2)}" cy="${r2(h / 2)}" rx="${r2(w / 2)}" ry="${r2(h / 2)}"${fill}${stroke}/>`;
  else if (shape === 'line') body = `<line x1="0" y1="0" x2="${r2(w)}" y2="${r2(h)}"${fill}${stroke}/>`;
  else body = `<polygon points="${shapeOutline(shape, w, h).map(([x, y]) => `${r2(x)},${r2(y)}`).join(' ')}"${fill}${stroke}/>`;
  return `<g${transformAttr(el)}>${body}</g>`;
}

function drawConnector(ctx: Context, el: CanvasElement): string {
  const { a, b } = resolveConnector(el, ctx.lookup);
  const width = strokeWidthOf(el, 2);
  const paint = paintOf(el.style?.stroke, ctx.options, ctx.auto);
  const stroke = strokeAttrs(paint, width);
  let out = `<line x1="${r2(a[0])}" y1="${r2(a[1])}" x2="${r2(b[0])}" y2="${r2(b[1])}"${stroke}/>`;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length = Math.hypot(dx, dy);
  if (length > 0 && Number.isFinite(length)) {
    const ux = dx / length;
    const uy = dy / length;
    const head = Math.min(10 + width * 2, length);
    const tip: Vec = [b[0], b[1]];
    const base: Vec = [b[0] - ux * head, b[1] - uy * head];
    const half = head * 0.4;
    const left: Vec = [base[0] - uy * half, base[1] + ux * half];
    const right: Vec = [base[0] + uy * half, base[1] - ux * half];
    out += `<polygon points="${[tip, left, right].map(([x, y]) => `${r2(x)},${r2(y)}`).join(' ')}"${fillAttrs(paint)}${strokeAttrs(null, 0)}/>`;
  }
  return out;
}

function drawText(ctx: Context, el: CanvasElement): string {
  const size = sizeOf(el);
  const text = ctx.texts[el.id] ?? '';
  if (text === '') return '';
  const lines = textLines(text);
  const paint = paintOf(el.style?.stroke, ctx.options, ctx.auto);
  const tspans = lines.map((line, i) => `<tspan x="0" y="${TEXT_LINE * (i + 1) - 5}">${escapeSvgText(line)}</tspan>`).join('');
  const body = `<text ${FONT} font-size="${TEXT_SIZE}"${fillAttrs(paint)} xml:space="preserve">${tspans}</text>`;
  if (size === undefined) return `<g${transformAttr(el)}>${body}</g>`;
  return `<g${transformAttr(el)} clip-path="url(#${clipTo(ctx, size.w, size.h)})">${body}</g>`;
}

function drawImage(ctx: Context, el: CanvasElement): string {
  const size = sizeOf(el);
  if (size === undefined) return '';
  const raw = (el.data as Record<string, unknown> | undefined)?.sha;
  const sha = typeof raw === 'string' && SHA256.test(raw) ? raw : undefined;
  const resolved = sha === undefined ? undefined : ctx.options.imageHref?.(sha, el);
  const dims = `x="0" y="0" width="${r2(size.w)}" height="${r2(size.h)}"`;
  let body: string;
  if (resolved !== undefined && DATA_IMAGE.test(resolved)) body = `<image ${dims} href="${resolved}" preserveAspectRatio="none"/>`;
  else {
    const reference = sha === undefined ? '' : `<image ${dims} href="sha256:${sha}" preserveAspectRatio="none"/>`;
    body = `${reference}<rect ${dims} fill="none"${strokeAttrs(paintOf(ctx.auto, ctx.options, '#000000'), 1, '4 3')}/>`;
  }
  return `<g${transformAttr(el)}>${body}</g>`;
}

/** What a card's title says in an export: a vault card ALWAYS "Vault item" (the resolver is never asked), else the cached preview's words, else the older callback, else the stored title of an older card. */
function cardExportTitle(ctx: Context, el: CanvasElement, item: string, data: Record<string, unknown>): string {
  if (cardIsVault(el)) return CARD_WORDS.vault;
  const preview = item === '' ? undefined : ctx.options.cardPreview?.(item, el);
  if (preview !== undefined) {
    if (preview.state === 'vault-locked') return CARD_WORDS.vault;
    if (preview.state === 'ready') return `${preview.type === null ? '' : `${CARD_TYPE_LABELS[preview.type]}: `}${preview.title === '' ? CARD_WORDS.untitled : preview.title}`;
    return cardStateWords(preview.state);
  }
  const live = item === '' ? undefined : ctx.options.cardTitle?.(item, el);
  return live ?? (typeof data.title === 'string' ? data.title : '');
}

function drawCard(ctx: Context, el: CanvasElement): string {
  const size = sizeOf(el);
  if (size === undefined) return '';
  const data = (el.data as Record<string, unknown> | undefined) ?? {};
  const item = cardItemId(el) ?? '';
  const title = clip(cardExportTitle(ctx, el, item, data).replace(/\s+/g, ' ').trim(), CANVAS_EXPORT_LIMITS.titleChars);
  const stroke = strokeAttrs(paintOf(el.style?.stroke, ctx.options, ctx.auto), strokeWidthOf(el, 1));
  const fill = fillAttrs(el.style?.fill === undefined || el.style.fill === null ? null : paintOf(el.style.fill, ctx.options, null));
  const label = title === '' ? '' : `<text ${FONT} font-size="14"${fillAttrs(paintOf(ctx.auto, ctx.options, '#000000'))} x="12" y="26">${escapeSvgText(title)}</text>`;
  const clipId = clipTo(ctx, size.w, size.h);
  return `<g${transformAttr(el)}><rect x="0" y="0" width="${r2(size.w)}" height="${r2(size.h)}" rx="8" ry="8"${fill}${stroke}/><g clip-path="url(#${clipId})">${label}</g></g>`;
}

function drawFrame(ctx: Context, el: CanvasElement): string {
  const size = sizeOf(el);
  if (size === undefined) return '';
  const title = clip(typeof el.style?.title === 'string' ? el.style.title.replace(/\s+/g, ' ').trim() : '', CANVAS_EXPORT_LIMITS.titleChars);
  const stroke = strokeAttrs(paintOf(el.style?.stroke, ctx.options, ctx.auto), strokeWidthOf(el, 1), '6 4');
  const label = title === '' ? '' : `<text ${FONT} font-size="14"${fillAttrs(paintOf(ctx.auto, ctx.options, '#000000'))} x="0" y="-8">${escapeSvgText(title)}</text>`;
  return `<g${transformAttr(el)}><rect x="0" y="0" width="${r2(size.w)}" height="${r2(size.h)}" fill="none"${stroke}/>${label}</g>`;
}

function drawElement(ctx: Context, el: CanvasElement): string {
  switch (el.kind) {
    case 'ink': return drawInk(ctx, el);
    case 'shape': return drawShape(ctx, el);
    case 'connector': return drawConnector(ctx, el);
    case 'text': return drawText(ctx, el);
    case 'image': return drawImage(ctx, el);
    case 'card': return drawCard(ctx, el);
    case 'frame': return drawFrame(ctx, el);
    default: return '';
  }
}

// ---- the whole export ---------------------------------------------------------------------------------------------------------------------------------

/** The IDs of a frame's descendants (its children, theirs, ...), cycle safe. */
function descendantIds(elements: readonly CanvasElement[], frameId: string): Set<string> {
  const children = new Map<string, string[]>();
  for (const el of elements) {
    if (el.parent === undefined) continue;
    const list = children.get(el.parent);
    if (list === undefined) children.set(el.parent, [el.id]); else list.push(el.id);
  }
  const out = new Set<string>();
  const queue = [frameId];
  while (queue.length > 0) {
    const next = queue.pop()!;
    for (const id of children.get(next) ?? []) if (!out.has(id) && id !== frameId) { out.add(id); queue.push(id); }
  }
  return out;
}

/** The SVG of a canvas (or one frame), deterministic, with the width and height it declares. */
export function canvasSvg(snapshot: CanvasSnapshot, options: CanvasSvgOptions = {}): CanvasSvg {
  const sorted = sortByZ(snapshot.elements);
  const byId = new Map(sorted.map((el) => [el.id, el] as const));
  const lookup = (id: string): CanvasElement | undefined => byId.get(id);

  let included = sorted;
  let view: Bounds | undefined;
  let framed = false;
  const ctx: Context = { options, auto: options.autoColor ?? '#000000', lookup, texts: snapshot.texts, defs: [] };

  if (options.frameId !== undefined) {
    const frame = byId.get(options.frameId);
    if (frame === undefined || frame.kind !== 'frame') throw new CanvasError('unknown-element', 'canvas: the frame to export does not exist');
    const size = sizeOf(frame);
    const keep = descendantIds(sorted, frame.id);
    included = sorted.filter((el) => el.id === frame.id || keep.has(el.id));
    if (size === undefined) view = boundsOfPoints([[0, 0], [1, 1]]);
    else {
      // the box and the title strip above it, placed exactly as `elementBounds` places a frame (without the stroke padding)
      view = boxBounds(multiply(translation(0, -FRAME_TITLE_HEIGHT), frame.transform ?? IDENTITY), size.w, size.h + FRAME_TITLE_HEIGHT);
      framed = true;
    }
  } else {
    const list: Bounds[] = [];
    for (const el of included) {
      const b = elementBounds(el, lookup);
      if (b !== undefined) list.push(b);
    }
    const union = unionBounds(list);
    const pad = options.padding === undefined || !Number.isFinite(options.padding) || options.padding < 0 ? CANVAS_EXPORT_LIMITS.padding : options.padding;
    view = union === undefined ? undefined : padBounds(union, pad);
  }

  const x0 = view !== undefined && isFiniteBounds(view) ? Math.floor(view.x0) : 0;
  const y0 = view !== undefined && isFiniteBounds(view) ? Math.floor(view.y0) : 0;
  const width = view !== undefined && isFiniteBounds(view) ? Math.max(1, Math.ceil(view.x1 - x0)) : 1;
  const height = view !== undefined && isFiniteBounds(view) ? Math.max(1, Math.ceil(view.y1 - y0)) : 1;

  let body = '';
  for (const el of included) body += drawElement(ctx, el);

  // a frame export clips everything to the frame's box and its title strip (the box is in world space, so the clip sits on an untransformed group)
  let clipOpen = '';
  let clipClose = '';
  if (framed) {
    ctx.defs.push(`<clipPath id="frame"><rect x="${x0}" y="${y0}" width="${width}" height="${height}"/></clipPath>`);
    clipOpen = '<g clip-path="url(#frame)">';
    clipClose = '</g>';
  }

  const parts: string[] = [`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${x0} ${y0} ${width} ${height}">`];
  if (ctx.defs.length > 0) parts.push(`<defs>${ctx.defs.join('')}</defs>`);
  const background = options.background !== undefined && HEX_COLOR.test(options.background) ? paintOf(options.background, {}, null) : null;
  if (background !== null) parts.push(`<rect x="${x0}" y="${y0}" width="${width}" height="${height}"${fillAttrs(background)}/>`);
  parts.push(`${clipOpen}${body}${clipClose}`);
  parts.push('</svg>');
  return { svg: parts.join('\n'), width, height };
}

/** The SVG text of a canvas or one frame (see `canvasSvg` for the size). */
export const canvasToSvg = (snapshot: CanvasSnapshot, options: CanvasSvgOptions = {}): string => canvasSvg(snapshot, options).svg;

// ---- PNG --------------------------------------------------------------------------------------------------------------------------------------------

export interface CanvasPngOptions extends CanvasSvgOptions {
  /** Pixels per world unit (default 1). Reduced when the result would pass `maxSide` or `maxPixels`. */
  scale?: number;
  maxSide?: number;
  maxPixels?: number;
}

/** What a renderer needs to rasterise the export: draw `svg` into a `width` by `height` bitmap (an `Image` into a canvas, `convertToBlob`). */
export interface CanvasPngRequest {
  svg: string;
  /** The bitmap size in pixels, whole numbers of at least 1. */
  width: number;
  height: number;
  /** The scale actually used (at most the one asked for). */
  scale: number;
  /** True when the asked-for scale was reduced to fit the limits. */
  reduced: boolean;
  mediaType: 'image/png';
}

export function canvasToPngRequest(snapshot: CanvasSnapshot, options: CanvasPngOptions = {}): CanvasPngRequest {
  const { svg, width, height } = canvasSvg(snapshot, options);
  const asked = options.scale !== undefined && Number.isFinite(options.scale) && options.scale > 0 ? Math.min(options.scale, 16) : 1;
  const maxSide = Math.max(1, Math.floor(options.maxSide ?? CANVAS_EXPORT_LIMITS.pngMaxSide));
  const maxPixels = Math.max(1, Math.floor(options.maxPixels ?? CANVAS_EXPORT_LIMITS.pngMaxPixels));
  let scale = asked;
  scale = Math.min(scale, maxSide / Math.max(width, height));
  scale = Math.min(scale, Math.sqrt(maxPixels / (width * height)));
  const reduced = scale < asked;
  const w = Math.max(1, Math.min(maxSide, Math.floor(width * scale)));
  const h = Math.max(1, Math.min(maxSide, Math.floor(height * scale)));
  return { svg, width: w, height: h, scale: r4(scale), reduced, mediaType: 'image/png' };
}

// ---- the mirror sidecar ------------------------------------------------------------------------------------------------------------------------------

export const CANVAS_MIRROR_FORMAT = 'dude-savesphere-canvas-mirror';
export const CANVAS_MIRROR_VERSION = 1;

export interface CanvasMirrorElement {
  id: string;
  kind: string;
  z: string;
  /** The six matrix numbers, absent for identity. */
  transform?: number[];
  w?: number;
  h?: number;
  parent?: string;
  /** Only the keys the model knows: `stroke`, `fill`, `sw`, and a frame's `title`. */
  style?: { stroke?: string; fill?: string | null; sw?: number; title?: string };
  /** A shape's name. */
  shape?: string;
  /** Ink: the point count and the encoded size, never the bytes. */
  ink?: { points: number; bytes: number };
  /** A text element's plain text, cut to the export limits. */
  text?: string;
  /** An image's SHA-256 (the attachment it shows). */
  sha256?: string;
  /** A card's item ID, never its title. Absent for a vault card. */
  item?: string;
  /** A card made for a vault item: no ID is recorded (Milestone 993). */
  vault?: true;
  /** A connector's resolved ends and what it is bound to. */
  connector?: { a: Vec; b: Vec; bindA?: string; bindB?: string };
}

/** The JSON beside the mirror's `<title>.canvas.svg`: a versioned, read-only description of the elements. No ink bytes, no card titles, no links and no secrets. */
export interface CanvasMirrorSidecar {
  format: typeof CANVAS_MIRROR_FORMAT;
  version: typeof CANVAS_MIRROR_VERSION;
  /** The file is a read-only copy: a change made to it is not read back. */
  readOnly: true;
  bounds: { x0: number; y0: number; x1: number; y1: number } | null;
  counts: Record<string, number>;
  elements: CanvasMirrorElement[];
}

export function canvasMirrorSidecar(snapshot: CanvasSnapshot): CanvasMirrorSidecar {
  const sorted = sortByZ(snapshot.elements);
  const byId = new Map(sorted.map((el) => [el.id, el] as const));
  const lookup = (id: string): CanvasElement | undefined => byId.get(id);
  const counts: Record<string, number> = {};
  const boundsList: Bounds[] = [];
  const elements: CanvasMirrorElement[] = [];
  for (const el of sorted) {
    counts[el.kind] = (counts[el.kind] ?? 0) + 1;
    const b = elementBounds(el, lookup);
    if (b !== undefined) boundsList.push(b);
    const out: CanvasMirrorElement = { id: el.id, kind: el.kind, z: el.z };
    if (el.transform !== undefined) out.transform = el.transform.map(r4);
    if (typeof el.w === 'number') out.w = r2(el.w);
    if (typeof el.h === 'number') out.h = r2(el.h);
    if (el.parent !== undefined) out.parent = el.parent;
    const style: NonNullable<CanvasMirrorElement['style']> = {};
    if (typeof el.style?.stroke === 'string') style.stroke = clip(el.style.stroke, 32);
    if (typeof el.style?.fill === 'string' || el.style?.fill === null) style.fill = el.style.fill === null ? null : clip(el.style.fill, 32);
    if (typeof el.style?.sw === 'number' && Number.isFinite(el.style.sw)) style.sw = r2(el.style.sw);
    if (el.kind === 'frame' && typeof el.style?.title === 'string') style.title = clip(el.style.title, CANVAS_EXPORT_LIMITS.titleChars);
    if (Object.keys(style).length > 0) out.style = style;
    const data = el.data instanceof Uint8Array ? undefined : (el.data as Record<string, unknown> | undefined);
    if (el.kind === 'shape') out.shape = shapeOf(el);
    if (el.kind === 'ink' && el.data instanceof Uint8Array) out.ink = { points: decodeInkElement(el)?.points.length ?? 0, bytes: el.data.byteLength };
    if (el.kind === 'text') out.text = textLines(snapshot.texts[el.id] ?? '').join('\n');
    if (el.kind === 'image' && typeof data?.sha === 'string' && SHA256.test(data.sha)) out.sha256 = data.sha;
    // A vault card's item ID is not written to a mirror (a plaintext file on disk): the flag says a vault item was here and nothing else (Milestone 993).
    if (el.kind === 'card' && cardIsVault(el)) out.vault = true;
    else if (el.kind === 'card' && cardItemId(el) !== undefined) out.item = clip(cardItemId(el)!, 128);
    if (el.kind === 'connector') {
      const r = resolveConnector(el, lookup);
      out.connector = { a: [r2(r.a[0]), r2(r.a[1])], b: [r2(r.b[0]), r2(r.b[1])] };
      if (el.bindA) out.connector.bindA = el.bindA.id;
      if (el.bindB) out.connector.bindB = el.bindB.id;
    }
    elements.push(out);
  }
  const union = unionBounds(boundsList);
  const bounds = union !== undefined && isFiniteBounds(union) ? { x0: r2(union.x0), y0: r2(union.y0), x1: r2(union.x1), y1: r2(union.y1) } : null;
  return { format: CANVAS_MIRROR_FORMAT, version: CANVAS_MIRROR_VERSION, readOnly: true, bounds, counts: Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1))), elements };
}

export interface CanvasMirrorFiles {
  /** The text of `<title> [<id>].canvas.svg`. */
  svg: string;
  /** The text of `<title> [<id>].canvas.json`. */
  json: string;
}

/**
 * The two read-only files of a canvas in the mirror (Milestone 990). The SVG gets an opaque white background and black `auto` ink unless `options` say otherwise, so it reads in any viewer or external editor
 * (the in-app export is transparent by default; a mirror file is opened outside the app's theme).
 */
export function canvasMirrorFiles(snapshot: CanvasSnapshot, options: CanvasSvgOptions = {}): CanvasMirrorFiles {
  return { svg: canvasToSvg(snapshot, { background: '#ffffff', autoColor: '#000000', ...options }), json: canvasMirrorSidecarJson(snapshot) };
}

/** The sidecar as the exact text the mirror writes: two-space indented JSON and a final newline. */
export const canvasMirrorSidecarJson = (snapshot: CanvasSnapshot): string => `${JSON.stringify(canvasMirrorSidecar(snapshot), null, 2)}\n`;

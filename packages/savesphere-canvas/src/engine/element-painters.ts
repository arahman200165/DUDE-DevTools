/**
 * The 2D painters of the canvas engine (PD-233): one function per element kind that draws it onto a 2D context, with ink tessellated once into a cached `Path2D`.
 *
 * Everything is written against the small `PaintContext` and `PathLike` interfaces, so a tile (an `OffscreenCanvas` or an `HTMLCanvasElement`), the overlay and the specs' recording fake context
 * all take the same code. Colours never come from this package: a `ThemeColors` provider is injected (the web app reads its design tokens), an element's own colour is used only when it is
 * `#rrggbb[aa]`, a name in the provider's `palette` or one of the token names `fg`, `muted`, `accent`, `bg`, `surface` and `border`.
 *
 * Level of detail (`CullDetail`): under 2 px on screen an element is one filled rectangle and is never tessellated; a text or card element narrower than 36 px is a placeholder rectangle (the DOM
 * layer draws it above that); a text or card element that is large enough is not drawn here at all, the DOM layer draws it.
 */
import { InkRenderer, parseInkColor, toHex6, type InkPoint, type PlacedStroke } from '@dude-devtools/savesphere-ink';
import type { ElementLookup } from '../connectors.js';
import { resolveConnector } from '../connectors.js';
import { shapeOf } from '../element-geometry.js';
import { IDENTITY, multiply } from '../geometry.js';
import { decodeInkElement } from '../ink-element.js';
import type { CullDetail } from '../spatial-index.js';
import type { Bounds, CanvasElement, Matrix } from '../types.js';

/** The slice of `CanvasRenderingContext2D` the painters draw with. */
export interface PaintContext {
  save(): void;
  restore(): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  fill(path?: unknown, rule?: unknown): void;
  stroke(path?: unknown): void;
  fillText(text: string, x: number, y: number): void;
  setLineDash(segments: number[]): void;
  drawImage(source: unknown, ...args: number[]): void;
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  globalAlpha: number;
  font: string;
  lineJoin: string;
  lineCap: string;
}

/** The slice of `Path2D` the painters build. */
export interface PathLike {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  rect(x: number, y: number, w: number, h: number): void;
  ellipse(cx: number, cy: number, rx: number, ry: number, rotation: number, start: number, end: number): void;
}

export type PathFactory = () => PathLike;

/** The browser's `Path2D`. Looked up when called, so importing this module on a host without it is harmless. */
export const defaultPathFactory: PathFactory = () => new (globalThis as unknown as { Path2D: new () => PathLike }).Path2D();

/** The colours the canvas takes from the host's theme. Any CSS colour string is fine. */
export interface ThemeColors {
  /** Text and `auto` ink. */
  fg: string;
  muted: string;
  accent: string;
  /** The canvas background. */
  bg: string;
  /** A card's face. */
  surface: string;
  border: string;
  /** Names an element's style may use besides `#rrggbb[aa]`. */
  palette?: Readonly<Record<string, string>>;
}

const HEX_COLOR = /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const TOKEN_NAMES = ['fg', 'muted', 'accent', 'bg', 'surface', 'border'] as const;

/** An element's colour value as a canvas colour: a token name, a palette name or `#rrggbb[aa]`; anything else is `fallback`. */
export function resolveColor(value: unknown, colors: ThemeColors, fallback: string): string {
  if (typeof value !== 'string' || value === '') return fallback;
  if (HEX_COLOR.test(value)) return value;
  const named = colors.palette?.[value];
  if (named !== undefined) return named;
  return (TOKEN_NAMES as readonly string[]).includes(value) ? colors[value as (typeof TOKEN_NAMES)[number]] : fallback;
}

/** The fill and opacity of an ink element: `auto` and anything unparseable are the theme foreground, `#rrggbbaa` is a colour plus an opacity. */
export function inkPaint(color: string | undefined, colors: ThemeColors): { color: string; alpha: number } {
  if (color === undefined || color === 'auto' || !HEX_COLOR.test(color)) return { color: colors.fg, alpha: 1 };
  const c = parseInkColor(color);
  return { color: toHex6(c), alpha: c.a };
}

/** Returns a bitmap the context can draw, or `undefined` while it loads. The element reaches the resolver so a host can size the request. */
export type ImageResolver = (sha: string, el: CanvasElement) => unknown;

/** The cached geometry of elements: ink outlines (once per stroke blob) and shape outlines (by shape and size). */
export class PathCache {
  private readonly renderer = new InkRenderer();
  private readonly ink = new WeakMap<InkPoint[], PathLike | null>();
  private shapes = new Map<string, PathLike>();
  readonly stats = { inkBuilt: 0, inkHits: 0, shapesBuilt: 0 };

  constructor(private readonly factory: PathFactory = defaultPathFactory) {}

  /** The path of a stroke in stroke space (apply its transform when drawing), or `undefined` when it has nothing to draw. Built on first use and kept until the stroke's blob changes. */
  inkPath(stroke: PlacedStroke): PathLike | undefined {
    const cached = this.ink.get(stroke.points);
    if (cached !== undefined) {
      this.stats.inkHits++;
      return cached ?? undefined;
    }
    this.stats.inkBuilt++;
    const { outlines } = this.renderer.tessellate(stroke);
    let path: PathLike | null = null;
    for (const poly of outlines) {
      if (poly.length < 3) continue;
      path ??= this.factory();
      path.moveTo(poly[0]![0], poly[0]![1]);
      for (let i = 1; i < poly.length; i++) path.lineTo(poly[i]![0], poly[i]![1]);
      path.closePath();
    }
    this.ink.set(stroke.points, path);
    return path ?? undefined;
  }

  /** The outline of a shape in its local `w` by `h` box. */
  shapePath(el: CanvasElement): PathLike | undefined {
    const w = el.w;
    const h = el.h;
    if (typeof w !== 'number' || typeof h !== 'number' || !Number.isFinite(w) || !Number.isFinite(h)) return undefined;
    const shape = shapeOf(el);
    const key = `${shape}:${w}:${h}`;
    let p = this.shapes.get(key);
    if (p) return p;
    p = this.factory();
    switch (shape) {
      case 'ellipse':
        p.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
        break;
      case 'diamond':
        p.moveTo(w / 2, 0);
        p.lineTo(w, h / 2);
        p.lineTo(w / 2, h);
        p.lineTo(0, h / 2);
        p.closePath();
        break;
      case 'triangle':
        p.moveTo(w / 2, 0);
        p.lineTo(w, h);
        p.lineTo(0, h);
        p.closePath();
        break;
      case 'line':
        p.moveTo(0, 0);
        p.lineTo(w, h);
        break;
      default:
        p.rect(0, 0, w, h);
    }
    if (this.shapes.size >= 4096) this.shapes = new Map();
    this.shapes.set(key, p);
    this.stats.shapesBuilt++;
    return p;
  }
}

/** What a painter needs besides the element. */
export interface PaintEnv {
  colors: ThemeColors;
  lookup: ElementLookup;
  paths: PathCache;
  images?: ImageResolver;
}

/** Where a painter draws: the context, the matrix from world units to the surface's pixels, and the surface pixels per world unit. */
export interface PaintTarget {
  ctx: PaintContext;
  base: Readonly<Matrix>;
  scale: number;
}

const strokeWidthOf = (el: CanvasElement, fallback: number): number => (typeof el.style?.sw === 'number' && Number.isFinite(el.style.sw) && el.style.sw >= 0 && el.style.sw <= 200 ? el.style.sw : fallback);

const setMatrix = (ctx: PaintContext, m: Readonly<Matrix>): void => ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);

const placed = (t: PaintTarget, el: CanvasElement): void => setMatrix(t.ctx, multiply(el.transform ?? IDENTITY, t.base));

/** Pixels of a box: sub-2 px elements are a rectangle at least this big. */
const DOT_MIN_PX = 1.2;

function paintDot(t: PaintTarget, el: CanvasElement, b: Bounds, env: PaintEnv): void {
  const { ctx } = t;
  setMatrix(ctx, t.base);
  const paint = el.kind === 'ink' ? inkPaint(el.color, env.colors) : { color: env.colors.muted, alpha: 1 };
  ctx.fillStyle = paint.color;
  ctx.globalAlpha = paint.alpha;
  const min = DOT_MIN_PX / t.scale;
  ctx.fillRect(b.x0, b.y0, Math.max(b.x1 - b.x0, min), Math.max(b.y1 - b.y0, min));
  ctx.globalAlpha = 1;
}

function paintPlaceholder(t: PaintTarget, el: CanvasElement, b: Bounds, env: PaintEnv): void {
  const { ctx } = t;
  setMatrix(ctx, t.base);
  ctx.fillStyle = el.kind === 'card' ? env.colors.accent : env.colors.muted;
  ctx.globalAlpha = el.kind === 'card' ? 0.55 : 0.35;
  const min = 1 / t.scale;
  ctx.fillRect(b.x0, b.y0, Math.max(b.x1 - b.x0, min), Math.max(b.y1 - b.y0, min));
  ctx.globalAlpha = 1;
}

function paintInk(t: PaintTarget, el: CanvasElement, env: PaintEnv): boolean {
  const stroke = decodeInkElement(el);
  if (!stroke) return false;
  const path = env.paths.inkPath(stroke);
  if (!path) return false;
  const { ctx } = t;
  placed(t, el);
  const paint = inkPaint(el.color, env.colors);
  ctx.fillStyle = paint.color;
  ctx.globalAlpha = paint.alpha;
  ctx.fill(path, 'nonzero');
  ctx.globalAlpha = 1;
  return true;
}

function paintShape(t: PaintTarget, el: CanvasElement, env: PaintEnv): boolean {
  const path = env.paths.shapePath(el);
  if (!path) return false;
  const { ctx } = t;
  placed(t, el);
  const shape = shapeOf(el);
  const fill = shape === 'line' || el.style?.fill === undefined || el.style.fill === null ? undefined : resolveColor(el.style.fill, env.colors, '');
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill(path);
  }
  ctx.strokeStyle = resolveColor(el.style?.stroke, env.colors, env.colors.fg);
  ctx.lineWidth = strokeWidthOf(el, 2);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke(path);
  return true;
}

function paintConnector(t: PaintTarget, el: CanvasElement, env: PaintEnv): boolean {
  const { a, b } = resolveConnector(el, env.lookup);
  const { ctx } = t;
  setMatrix(ctx, t.base);
  const width = strokeWidthOf(el, 2);
  const color = resolveColor(el.style?.stroke, env.colors, env.colors.fg);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(a[0], a[1]);
  ctx.lineTo(b[0], b[1]);
  ctx.stroke();
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length = Math.hypot(dx, dy);
  if (length > 0 && Number.isFinite(length)) {
    // The arrowhead is the export's: 10 + 2 * width long (never longer than the line), 80 % as wide as it is long.
    const ux = dx / length;
    const uy = dy / length;
    const head = Math.min(10 + width * 2, length);
    const bx = b[0] - ux * head;
    const by = b[1] - uy * head;
    const half = head * 0.4;
    ctx.beginPath();
    ctx.moveTo(b[0], b[1]);
    ctx.lineTo(bx - uy * half, by + ux * half);
    ctx.lineTo(bx + uy * half, by - ux * half);
    ctx.closePath();
    ctx.fill();
  }
  return true;
}

function paintFrame(t: PaintTarget, el: CanvasElement, env: PaintEnv): boolean {
  if (typeof el.w !== 'number' || typeof el.h !== 'number') return false;
  const { ctx } = t;
  placed(t, el);
  ctx.strokeStyle = resolveColor(el.style?.stroke, env.colors, env.colors.muted);
  ctx.lineWidth = strokeWidthOf(el, 1);
  ctx.setLineDash([6, 4]);
  ctx.strokeRect(0, 0, el.w, el.h);
  ctx.setLineDash([]);
  const title = typeof el.style?.title === 'string' ? el.style.title.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
  if (title !== '') {
    ctx.fillStyle = env.colors.fg;
    ctx.font = '14px sans-serif';
    ctx.fillText(title, 0, -8);
  }
  return true;
}

function paintImage(t: PaintTarget, el: CanvasElement, env: PaintEnv): boolean {
  if (typeof el.w !== 'number' || typeof el.h !== 'number') return false;
  const { ctx } = t;
  placed(t, el);
  const sha = (el.data as Record<string, unknown> | undefined)?.sha;
  const bitmap = typeof sha === 'string' && env.images ? env.images(sha, el) : undefined;
  if (bitmap !== undefined && bitmap !== null) {
    ctx.drawImage(bitmap, 0, 0, el.w, el.h);
    return true;
  }
  // Loading (or never resolvable): a quiet dashed box, so the layout is right and the picture drops in when the host reports it ready.
  ctx.fillStyle = env.colors.muted;
  ctx.globalAlpha = 0.12;
  ctx.fillRect(0, 0, el.w, el.h);
  ctx.globalAlpha = 1;
  ctx.strokeStyle = env.colors.muted;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 3]);
  ctx.strokeRect(0, 0, el.w, el.h);
  ctx.setLineDash([]);
  return true;
}

/**
 * Draw one element at its level of detail. `bounds` are its world bounds (the index's), used for a dot or a placeholder. Returns true when something was drawn; a text or card element at full
 * detail is the DOM layer's, so it draws nothing here.
 */
export function paintElement(t: PaintTarget, el: CanvasElement, bounds: Bounds, detail: CullDetail, env: PaintEnv): boolean {
  if (detail === 'dot') {
    paintDot(t, el, bounds, env);
    return true;
  }
  if (el.kind === 'text' || el.kind === 'card') {
    if (detail !== 'placeholder') return false;
    paintPlaceholder(t, el, bounds, env);
    return true;
  }
  switch (el.kind) {
    case 'ink':
      return paintInk(t, el, env);
    case 'shape':
      return paintShape(t, el, env);
    case 'connector':
      return paintConnector(t, el, env);
    case 'frame':
      return paintFrame(t, el, env);
    case 'image':
      return paintImage(t, el, env);
    default:
      return false;
  }
}

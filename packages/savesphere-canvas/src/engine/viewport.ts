/**
 * The camera of a canvas (PD-233): pan, zoom (10 % to 800 %), zoom about a point, fit to content, the maths of a wheel, a trackpad pinch and a two-finger pinch, and fling inertia.
 *
 * Everything here is a pure function of numbers (no DOM, no clock), so it is unit-tested directly and shared by the view and the benchmark scenarios. A camera is `tx` and `ty`, the
 * CSS pixels of the world origin inside the view, and `zoom`, CSS pixels per world unit: a world point `(x, y)` is at `(x * zoom + tx, y * zoom + ty)`.
 */
import { ZOOM_RANGE } from '../constants.js';
import type { Bounds, Vec } from '../types.js';

export interface Camera {
  tx: number;
  ty: number;
  zoom: number;
}

export interface Size {
  width: number;
  height: number;
}

export const IDENTITY_CAMERA: Readonly<Camera> = Object.freeze({ tx: 0, ty: 0, zoom: 1 });

/** Keep a zoom inside 10 % to 800 %. A value that is not a finite positive number becomes 100 %. */
export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom) || zoom <= 0) return 1;
  return Math.min(ZOOM_RANGE.max, Math.max(ZOOM_RANGE.min, zoom));
}

export const worldToScreen = (cam: Camera, x: number, y: number): Vec => [x * cam.zoom + cam.tx, y * cam.zoom + cam.ty];
export const screenToWorld = (cam: Camera, sx: number, sy: number): Vec => [(sx - cam.tx) / cam.zoom, (sy - cam.ty) / cam.zoom];

/** The world rectangle a view of `size` CSS pixels shows. */
export function visibleBounds(cam: Camera, size: Size): Bounds {
  return { x0: -cam.tx / cam.zoom, y0: -cam.ty / cam.zoom, x1: (size.width - cam.tx) / cam.zoom, y1: (size.height - cam.ty) / cam.zoom };
}

/** Move the content by a screen offset (a drag to the right moves the world right). */
export const panBy = (cam: Camera, dx: number, dy: number): Camera => ({ tx: cam.tx + dx, ty: cam.ty + dy, zoom: cam.zoom });

/** Zoom to `zoom` (clamped) keeping the world point under the screen point `(cx, cy)` where it is. */
export function zoomTo(cam: Camera, cx: number, cy: number, zoom: number): Camera {
  const next = clampZoom(zoom);
  const k = next / cam.zoom;
  return { tx: cx - (cx - cam.tx) * k, ty: cy - (cy - cam.ty) * k, zoom: next };
}

/** Multiply the zoom by `factor` about the screen point `(cx, cy)`. */
export const zoomAbout = (cam: Camera, cx: number, cy: number, factor: number): Camera => zoomTo(cam, cx, cy, cam.zoom * (Number.isFinite(factor) && factor > 0 ? factor : 1));

export interface FitOptions {
  /** CSS pixels kept clear around the content (default 48). */
  padding?: number;
  /** The most the fit may zoom in (default 1: a single small element does not fill the view at 800 %). */
  maxZoom?: number;
}

/** The camera that shows `bounds` whole and centred. Nothing to show (or a view too small to show it) gives the origin at the centre of the view at 100 %. */
export function fitToContent(bounds: Bounds | undefined, size: Size, opt: FitOptions = {}): Camera {
  const centre: Camera = { tx: size.width / 2, ty: size.height / 2, zoom: 1 };
  if (!bounds || !(size.width > 0) || !(size.height > 0)) return centre;
  const pad = opt.padding ?? 48;
  const bw = Math.max(bounds.x1 - bounds.x0, 1e-6);
  const bh = Math.max(bounds.y1 - bounds.y0, 1e-6);
  const availW = Math.max(size.width - 2 * pad, 1);
  const availH = Math.max(size.height - 2 * pad, 1);
  const zoom = clampZoom(Math.min(availW / bw, availH / bh, opt.maxZoom ?? 1));
  const cx = (bounds.x0 + bounds.x1) / 2;
  const cy = (bounds.y0 + bounds.y1) / 2;
  return { tx: size.width / 2 - cx * zoom, ty: size.height / 2 - cy * zoom, zoom };
}

// ---- wheel and trackpad ---------------------------------------------------------------------------------------------------------------------------------

/** What a wheel event needs: the fields of a `WheelEvent`. */
export interface WheelLike {
  deltaX: number;
  deltaY: number;
  /** 0 pixels, 1 lines, 2 pages. */
  deltaMode: number;
  /** A trackpad pinch arrives as a wheel with `ctrlKey` set, and so does ctrl plus the mouse wheel. */
  ctrlKey: boolean;
  shiftKey?: boolean;
}

export type WheelGesture = { kind: 'pan'; dx: number; dy: number } | { kind: 'zoom'; factor: number };

/** Pixels in one wheel line. */
export const WHEEL_LINE_PX = 16;
/** The zoom exponent per delta pixel of a ctrl-wheel (a trackpad pinch delivers small deltas, a mouse notch 100). */
export const WHEEL_ZOOM_SENSITIVITY = 0.01;
/** A single event may change the zoom by at most `exp(30 * 0.01)`, about 35 %, so a mouse notch is a step and not a jump. */
export const WHEEL_ZOOM_MAX_DELTA = 30;

const clampDelta = (v: number, limit: number): number => Math.max(-limit, Math.min(limit, Number.isFinite(v) ? v : 0));

/** The gesture a wheel event means: ctrl is a zoom, anything else a pan (shift turns a vertical mouse wheel into a horizontal pan). `pageHeight` sizes a page-mode delta. */
export function wheelGesture(ev: WheelLike, pageHeight = 800): WheelGesture {
  const unit = ev.deltaMode === 1 ? WHEEL_LINE_PX : ev.deltaMode === 2 ? Math.max(pageHeight, 1) : 1;
  const dx = (Number.isFinite(ev.deltaX) ? ev.deltaX : 0) * unit;
  const dy = (Number.isFinite(ev.deltaY) ? ev.deltaY : 0) * unit;
  if (ev.ctrlKey) return { kind: 'zoom', factor: Math.exp(-clampDelta(dy, WHEEL_ZOOM_MAX_DELTA) * WHEEL_ZOOM_SENSITIVITY) };
  if (ev.shiftKey && dx === 0) return { kind: 'pan', dx: -dy, dy: 0 };
  return { kind: 'pan', dx: -dx, dy: -dy };
}

/** Apply a wheel gesture at the screen point `(cx, cy)`. */
export function applyWheel(cam: Camera, g: WheelGesture, cx: number, cy: number): Camera {
  return g.kind === 'zoom' ? zoomAbout(cam, cx, cy, g.factor) : panBy(cam, g.dx, g.dy);
}

// ---- two-finger pinch -----------------------------------------------------------------------------------------------------------------------------------

export interface PinchState {
  distance: number;
  cx: number;
  cy: number;
}

export const pinchState = (a: Vec, b: Vec): PinchState => ({ distance: Math.hypot(a[0] - b[0], a[1] - b[1]), cx: (a[0] + b[0]) / 2, cy: (a[1] + b[1]) / 2 });

/** Follow the two fingers: the world point under their midpoint stays under it (the pan) while the distance between them scales the zoom. */
export function applyPinch(cam: Camera, prev: PinchState, next: PinchState): Camera {
  const panned = panBy(cam, next.cx - prev.cx, next.cy - prev.cy);
  if (!(prev.distance > 0) || !(next.distance > 0)) return panned;
  return zoomAbout(panned, next.cx, next.cy, next.distance / prev.distance);
}

// ---- fling ----------------------------------------------------------------------------------------------------------------------------------------------

export const FLING = {
  /** The time constant of the exponential friction, in ms (the spike's 500 ms). */
  tauMs: 500,
  /** Slower than this (px per second) at release is not a fling. */
  minSpeed: 120,
  /** A fling never starts faster than this (px per second). */
  maxSpeed: 8000,
  /** A running fling stops below this speed (px per second). */
  stopSpeed: 20,
  /** Only the samples this recent (ms) count towards the release velocity. */
  windowMs: 100,
} as const;

/** A fling in flight: velocity in pixels per second. */
export interface Fling {
  vx: number;
  vy: number;
}

/** Estimates the release velocity of a drag from its last few samples. */
export class VelocityTracker {
  private samples: { t: number; x: number; y: number }[] = [];

  reset(): void {
    this.samples = [];
  }

  push(t: number, x: number, y: number): void {
    this.samples.push({ t, x, y });
    if (this.samples.length > 32) this.samples.shift();
  }

  /** Pixels per second over the last `windowMs`, or zero with fewer than two samples in the window. A pause before release (the newest sample older than the window) is zero. */
  velocity(now: number, windowMs: number = FLING.windowMs): Fling {
    const recent = this.samples.filter((s) => now - s.t <= windowMs);
    if (recent.length < 2) return { vx: 0, vy: 0 };
    const first = recent[0]!;
    const last = recent[recent.length - 1]!;
    const dt = last.t - first.t;
    if (!(dt > 0)) return { vx: 0, vy: 0 };
    return { vx: ((last.x - first.x) / dt) * 1000, vy: ((last.y - first.y) / dt) * 1000 };
  }
}

/** The fling a release at this velocity starts, or `null` when it is too slow (or inertia is off). The speed is capped at `FLING.maxSpeed`. */
export function startFling(v: Fling, opt: { disabled?: boolean } = {}): Fling | null {
  if (opt.disabled) return null;
  const speed = Math.hypot(v.vx, v.vy);
  if (!Number.isFinite(speed) || speed < FLING.minSpeed) return null;
  const k = speed > FLING.maxSpeed ? FLING.maxSpeed / speed : 1;
  return { vx: v.vx * k, vy: v.vy * k };
}

/**
 * Advance a fling by `dtMs`: the pixels to pan this step (the exact integral of an exponentially decaying velocity, so the distance does not depend on the frame rate) and the fling that remains,
 * or `null` once it is below `FLING.stopSpeed`.
 */
export function stepFling(f: Fling, dtMs: number): { dx: number; dy: number; fling: Fling | null } {
  const dt = Math.max(0, Number.isFinite(dtMs) ? dtMs : 0);
  const decay = Math.exp(-dt / FLING.tauMs);
  const travel = (FLING.tauMs / 1000) * (1 - decay);
  const next: Fling = { vx: f.vx * decay, vy: f.vy * decay };
  return { dx: f.vx * travel, dy: f.vy * travel, fling: Math.hypot(next.vx, next.vy) < FLING.stopSpeed ? null : next };
}

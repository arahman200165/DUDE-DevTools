/** Ink elements are stroke entries exactly as in the ink store: `d` is the PD-219 blob, `c` the colour, `x` the transform. */
import {
  packStrokeData,
  splitStroke,
  unpackStrokeData,
  type Matrix,
  type PlacedStroke,
  type Stroke,
  type StrokeDataInput,
} from '@dude-devtools/savesphere-ink';
import { CANVAS_LIMITS } from './constants.js';
import { CanvasError } from './errors.js';
import { keysAfter } from './order.js';
import type { CanvasElement, ElementInit } from './types.js';

const decodedCache = new WeakMap<Uint8Array, PlacedStroke | null>();

/**
 * The stroke an ink element holds, with its colour and transform, or `undefined` when the element is not ink or its blob is
 * corrupt. The result is cached per blob, so an unchanged element returns the same `points` array every time.
 */
export function decodeInkElement(el: Pick<CanvasElement, 'id' | 'kind' | 'data' | 'color' | 'transform' | 'hint'>): PlacedStroke | undefined {
  if (el.kind !== 'ink' || !(el.data instanceof Uint8Array)) return undefined;
  let base = decodedCache.get(el.data);
  if (base === undefined) {
    try {
      const u = unpackStrokeData(el.data);
      base = { id: '', tool: u.tool, brush: u.brush, size: u.size, color: 'auto', startTime: u.startTime, points: u.points };
    } catch {
      base = null;
    }
    decodedCache.set(el.data, base);
  }
  if (base === null) return undefined;
  const out: PlacedStroke = { ...base, id: el.id, color: el.color ?? 'auto' };
  if (el.transform) out.transform = el.transform as Matrix;
  if (el.hint) out.shape = el.hint;
  return out;
}

export interface InkElementOptions {
  /** The z key of the (first) element; the store assigns one above the top when absent. */
  z?: string;
  parent?: string;
  /** The `image` element this stroke annotates (an overlay). */
  overlayOf?: string;
  transform?: Matrix;
  /** Names the extra pieces of a stroke over the point limit. Without it such a stroke is refused (`stroke-too-long`). */
  newId?: () => string;
}

/**
 * Turn a stroke into one ink element, or several when it has more than 12,000 points (the pieces join end to end and keep
 * the stroke's z order). Throws `stroke-too-long` when it must be split and no `newId` was given.
 */
export function inkElements(stroke: Stroke | PlacedStroke, opt: InkElementOptions = {}): ElementInit[] {
  const placed = stroke as PlacedStroke;
  const pieces: Stroke[] = [];
  if (stroke.points.length > CANVAS_LIMITS.maxPointsPerStroke) {
    const newId = opt.newId;
    if (!newId) throw new CanvasError('stroke-too-long', `canvas: a stroke is limited to ${CANVAS_LIMITS.maxPointsPerStroke} points; split it or give a newId`);
    pieces.push(...splitStroke(stroke, () => newId(), CANVAS_LIMITS.maxPointsPerStroke));
  } else pieces.push(stroke);
  const transform = opt.transform ?? placed.transform;
  // an explicit z names the first piece; later pieces sit directly above it, so a split stroke stays one run in the stack
  const later = opt.z !== undefined && pieces.length > 1 ? keysAfter(opt.z, pieces.length - 1) : [];
  return pieces.map((p, i) => {
    const input: StrokeDataInput = { tool: p.tool, brush: p.brush, size: p.size, startTime: p.startTime, points: p.points };
    const init: ElementInit = { id: p.id, kind: 'ink', data: packStrokeData(input) };
    if (p.color && p.color !== 'auto') init.color = p.color;
    if (transform) init.transform = transform;
    if (opt.parent) init.parent = opt.parent;
    if (opt.overlayOf) init.overlayOf = opt.overlayOf;
    // a snapped stroke keeps its shape hint on the first piece only (as the ink store does); a cut piece is no longer that shape
    if (i === 0 && placed.shape) init.hint = placed.shape;
    if (opt.z !== undefined) init.z = i === 0 ? opt.z : later[i - 1];
    return init;
  });
}

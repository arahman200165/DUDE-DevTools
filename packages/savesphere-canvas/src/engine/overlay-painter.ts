/**
 * Paints the interaction overlay (PD-233, Milestone 991 part B): the selection outlines, the handle box with its eight resize handles and the rotation handle, snapping guides, the marquee and the
 * rubber band of a tool. Everything is drawn in screen space from the controller's `OverlayModel` with token colours only (`ThemeColors`); handle sizes are in screen pixels, so a phone gets
 * bigger handles than a mouse at any zoom. `PaintContext` has no `arc`, so the rotation handle is a polygon.
 */
import { boxCornerPoints, boxPoint, HANDLE_PX } from '../interaction/box.js';
import type { OrientedBox } from '../interaction/box.js';
import type { Draft, OverlayModel } from '../interaction/types.js';
import type { Bounds, Vec } from '../types.js';
import type { PaintContext, ThemeColors } from './element-painters.js';
import type { Camera, Size } from './viewport.js';

const OUTLINE_PX = 1.5;
const FOCUS_PX = 2.5;
const DASH: number[] = [5, 4];
const CIRCLE_STEPS = 20;

type Screen = (p: Vec) => Vec;

function polygon(ctx: PaintContext, pts: readonly Vec[]): void {
  ctx.beginPath();
  pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1])));
  ctx.closePath();
}

function circle(ctx: PaintContext, c: Vec, r: number): void {
  const pts: Vec[] = [];
  for (let i = 0; i < CIRCLE_STEPS; i++) pts.push([c[0] + r * Math.cos((i / CIRCLE_STEPS) * Math.PI * 2), c[1] + r * Math.sin((i / CIRCLE_STEPS) * Math.PI * 2)]);
  polygon(ctx, pts);
}

const boundsCorners = (b: Bounds): Vec[] => [
  [b.x0, b.y0],
  [b.x1, b.y0],
  [b.x1, b.y1],
  [b.x0, b.y1],
];

/** The polygon of a draft's shape inside the box it was dragged out as, in world units. */
function draftOutline(d: Draft): Vec[][] {
  const x0 = Math.min(d.from[0], d.to[0]);
  const y0 = Math.min(d.from[1], d.to[1]);
  const x1 = Math.max(d.from[0], d.to[0]);
  const y1 = Math.max(d.from[1], d.to[1]);
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  if (d.shape === 'ellipse') {
    const pts: Vec[] = [];
    for (let i = 0; i < 48; i++) pts.push([cx + ((x1 - x0) / 2) * Math.cos((i / 48) * Math.PI * 2), cy + ((y1 - y0) / 2) * Math.sin((i / 48) * Math.PI * 2)]);
    return [pts];
  }
  if (d.shape === 'diamond')
    return [
      [
        [cx, y0],
        [x1, cy],
        [cx, y1],
        [x0, cy],
      ],
    ];
  if (d.shape === 'triangle')
    return [
      [
        [cx, y0],
        [x1, y1],
        [x0, y1],
      ],
    ];
  return [boundsCorners({ x0, y0, x1, y1 })];
}

export function paintInteractionOverlay(ctx: PaintContext, cam: Camera, dpr: number, _size: Size, model: OverlayModel, colors: ThemeColors): void {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.lineJoin = 'miter';
  ctx.lineCap = 'butt';
  const s: Screen = (p) => [p[0] * cam.zoom + cam.tx, p[1] * cam.zoom + cam.ty];
  const stroke = (width: number, dash: number[] = []): void => {
    ctx.strokeStyle = colors.accent;
    ctx.lineWidth = width;
    ctx.setLineDash(dash);
  };

  // selection outlines
  const focused = model.focusId !== undefined;
  for (const o of model.outlines) {
    stroke(focused ? FOCUS_PX : OUTLINE_PX);
    if ('box' in o) polygon(ctx, boxCornerPoints(o.box).map(s));
    else if ('bounds' in o) polygon(ctx, boundsCorners(o.bounds).map(s));
    else {
      ctx.beginPath();
      const [a, b] = [s(o.line[0]), s(o.line[1])];
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
    }
    ctx.stroke();
  }

  // the handle box of a group
  const frame = model.frame;
  if (frame && model.outlines.length > 1) {
    stroke(1, DASH);
    polygon(ctx, boxCornerPoints(frame.box).map(s));
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // snapping guides
  if (model.guides.length > 0) {
    stroke(1, DASH);
    for (const g of model.guides) {
      const a = s(g.axis === 'x' ? [g.at, g.from] : [g.from, g.at]);
      const b = s(g.axis === 'x' ? [g.at, g.to] : [g.to, g.at]);
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  // marquee
  if (model.marquee) {
    const pts = boundsCorners(model.marquee).map(s);
    ctx.fillStyle = colors.accent;
    ctx.globalAlpha = 0.12;
    polygon(ctx, pts);
    ctx.fill();
    ctx.globalAlpha = 1;
    stroke(1, DASH);
    polygon(ctx, pts);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // a tool's rubber band
  const d = model.draft;
  if (d) {
    if (d.kind === 'connector') {
      for (const t of [d.fromTarget, d.toTarget]) {
        if (!t) continue;
        stroke(2);
        polygon(ctx, boundsCorners(t).map(s));
        ctx.stroke();
      }
      stroke(OUTLINE_PX, DASH);
      const [a, b] = [s(d.from), s(d.to)];
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
    } else if (d.kind === 'line') {
      stroke(OUTLINE_PX, DASH);
      const [a, b] = [s(d.from), s(d.to)];
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
    } else {
      stroke(OUTLINE_PX, DASH);
      for (const poly of draftOutline(d)) {
        polygon(ctx, poly.map(s));
        ctx.stroke();
      }
    }
    ctx.setLineDash([]);
  }

  // handles last, on top of everything
  if (frame && frame.handles.length > 0) {
    const px = HANDLE_PX[frame.kind];
    const half = px.draw / 2;
    for (const h of frame.handles) {
      const [x, y] = s(h.at);
      ctx.fillStyle = colors.bg;
      stroke(OUTLINE_PX);
      if (h.id === 'rotate') {
        const top = s(boxPoint(frame.box as OrientedBox, 0, -frame.box.h / 2));
        ctx.beginPath();
        ctx.moveTo(top[0], top[1]);
        ctx.lineTo(x, y);
        ctx.stroke();
        circle(ctx, [x, y], half + 1);
      } else {
        polygon(ctx, [
          [x - half, y - half],
          [x + half, y - half],
          [x + half, y + half],
          [x - half, y + half],
        ]);
      }
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
}

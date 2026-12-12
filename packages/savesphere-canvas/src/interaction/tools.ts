/**
 * The built-in tools of a canvas (PD-233, Milestone 991 part B): the shape tools (rectangle, ellipse, diamond, triangle, line), the frame tool, the connector tool, the text tool and the hand tool.
 * The select tool is the controller's own (it owns selection, handles and the transient drag). A tool is a `CanvasTool`: the ink tool of Milestone 992 plugs in the same way
 * (`InteractionController.registerTool`).
 *
 * The pure parts (`boxFromDrag`, `lineFromDrag`, `defaultBox`) are unit-tested without a store.
 */
import type { CanvasShape, ElementInit, Matrix, Vec } from '../types.js';
import { boundsCenter } from '../geometry.js';
import type { ToolId } from './keyboard.js';
import type { CanvasTool, Draft, InteractionPointer, ToolHost } from './types.js';

/** Screen pixels a drag must travel before it counts as a drag (a shorter press is a click and places the default size). */
export const DRAW_DRAG_PX: Readonly<Record<'mouse' | 'pen' | 'touch', number>> = { mouse: 4, pen: 5, touch: 8 };

export const DEFAULT_SIZES = { box: [120, 80], frame: [400, 300], line: [120, 0], text: [220, 36] } as const;

export interface BoxPlacement {
  transform: Matrix;
  w: number;
  h: number;
}

/** A box from a drag between two world points. With `square` (Shift) the box is the larger side on both axes, growing towards the pointer. */
export function boxFromDrag(from: Vec, to: Vec, square = false): BoxPlacement {
  let dx = to[0] - from[0];
  let dy = to[1] - from[1];
  if (square) {
    const s = Math.max(Math.abs(dx), Math.abs(dy));
    dx = (dx < 0 ? -1 : 1) * s;
    dy = (dy < 0 ? -1 : 1) * s;
  }
  const x = Math.min(from[0], from[0] + dx);
  const y = Math.min(from[1], from[1] + dy);
  return { transform: [1, 0, 0, 1, x, y], w: Math.abs(dx), h: Math.abs(dy) };
}

/**
 * A line from `from` to `to`: its own box is `[0, 0]` to `[w, h]`, so a line that runs up or to the left is a mirrored box (a transform with a negative scale on that axis). With `snapAngle`
 * (Shift) the direction is rounded to a multiple of 15 degrees.
 */
export function lineFromDrag(from: Vec, to: Vec, snapAngle = false): BoxPlacement {
  let dx = to[0] - from[0];
  let dy = to[1] - from[1];
  if (snapAngle && (dx !== 0 || dy !== 0)) {
    const len = Math.hypot(dx, dy);
    const step = Math.PI / 12;
    const a = Math.round(Math.atan2(dy, dx) / step) * step;
    dx = Math.cos(a) * len;
    dy = Math.sin(a) * len;
  }
  const sx = dx < 0 ? -1 : 1;
  const sy = dy < 0 ? -1 : 1;
  return { transform: [sx, 0, 0, sy, from[0], from[1]], w: Math.abs(dx), h: Math.abs(dy) };
}

/** The default placement of a click: a box (or a line) of the default size centred on the point. */
export function defaultBox(kind: 'box' | 'frame' | 'line' | 'text', at: Vec): BoxPlacement {
  const [w, h] = DEFAULT_SIZES[kind];
  const x = kind === 'text' ? at[0] : at[0] - w / 2;
  const y = kind === 'text' ? at[1] : at[1] - h / 2;
  return { transform: [1, 0, 0, 1, x, y], w, h };
}

const dragged = (p: InteractionPointer, start: { x: number; y: number }): number => Math.hypot(p.x - start.x, p.y - start.y);

// ---------------------------------------------------------------------------------------------------- shape and frame tools

class DrawTool implements CanvasTool {
  readonly cursor = 'crosshair';
  readonly writes = true;
  private start: { screen: { x: number; y: number }; world: Vec; id: number } | null = null;
  private end: Vec = [0, 0];

  constructor(
    readonly id: ToolId,
    private readonly shape: CanvasShape | 'frame',
  ) {}

  pointerDown(t: ToolHost, p: InteractionPointer): boolean {
    if (p.button !== 0 || !t.canWrite()) return false;
    const world = t.snapPoint(t.world(p), p.alt).point;
    this.start = { screen: { x: p.x, y: p.y }, world, id: p.id };
    this.end = world;
    return true;
  }

  private draft(): Draft | null {
    return this.start ? { kind: this.shape === 'line' ? 'line' : 'box', shape: this.shape, from: this.start.world, to: this.end } : null;
  }

  pointerMove(t: ToolHost, p: InteractionPointer): void {
    if (!this.start || p.id !== this.start.id) return;
    const snapped = t.snapPoint(t.world(p), p.alt);
    this.end = snapped.point;
    t.setGuides(snapped.guides);
    t.setDraft(dragged(p, this.start.screen) >= DRAW_DRAG_PX[p.kind] ? this.draft() : null);
  }

  pointerUp(t: ToolHost, p: InteractionPointer): void {
    const s = this.start;
    this.start = null;
    t.setDraft(null);
    t.setGuides([]);
    if (!s || p.id !== s.id) return;
    const isDrag = dragged(p, s.screen) >= DRAW_DRAG_PX[p.kind];
    const place: BoxPlacement = !isDrag
      ? defaultBox(this.shape === 'line' ? 'line' : this.shape === 'frame' ? 'frame' : 'box', s.world)
      : this.shape === 'line'
        ? lineFromDrag(s.world, this.end, p.shift)
        : boxFromDrag(s.world, this.end, p.shift && this.shape !== 'frame');
    const centre = boundsCenter({ x0: place.transform[4], y0: place.transform[5], x1: place.transform[4] + place.transform[0] * place.w, y1: place.transform[5] + place.transform[3] * place.h });
    const parent = t.frameAt(centre);
    const style = t.style;
    const init: ElementInit =
      this.shape === 'frame'
        ? { id: t.newId(), kind: 'frame', transform: place.transform, w: place.w, h: place.h, style: { title: 'Frame', stroke: style.stroke, sw: 1 } }
        : {
            id: t.newId(),
            kind: 'shape',
            transform: place.transform,
            w: place.w,
            h: place.h,
            data: { shape: this.shape },
            style: { stroke: style.stroke, ...(style.fill !== null && this.shape !== 'line' ? { fill: style.fill } : {}), sw: style.sw },
          };
    if (parent) init.parent = parent;
    const id = t.commit(() => t.host.store.add(init));
    if (id !== undefined) {
      t.select([id]);
      t.setTool('select');
    }
  }

  cancel(t: ToolHost): void {
    this.start = null;
    t.setDraft(null);
    t.setGuides([]);
  }
}

// ---------------------------------------------------------------------------------------------------- connector tool

class ConnectorTool implements CanvasTool {
  readonly id: ToolId = 'connector';
  readonly cursor = 'crosshair';
  readonly writes = true;
  private start: { screen: { x: number; y: number }; world: Vec; id: number; target?: string } | null = null;

  pointerDown(t: ToolHost, p: InteractionPointer): boolean {
    if (p.button !== 0 || !t.canWrite()) return false;
    const world = t.world(p);
    this.start = { screen: { x: p.x, y: p.y }, world, id: p.id, target: t.connectorTargetAt(world) };
    return true;
  }

  pointerMove(t: ToolHost, p: InteractionPointer): void {
    const s = this.start;
    if (!s || p.id !== s.id) return;
    const world = t.world(p);
    const end = t.connectorTargetAt(world, s.target);
    const bounds = (id: string | undefined): ReturnType<ToolHost['host']['index']['boundsOf']> => (id ? t.host.index.boundsOf(id) : undefined);
    const draft: Draft = { kind: 'connector', from: s.world, to: world };
    const fromTarget = bounds(s.target);
    const toTarget = bounds(end);
    if (fromTarget) draft.fromTarget = fromTarget;
    if (toTarget) draft.toTarget = toTarget;
    t.setDraft(dragged(p, s.screen) >= DRAW_DRAG_PX[p.kind] ? draft : null);
  }

  pointerUp(t: ToolHost, p: InteractionPointer): void {
    const s = this.start;
    this.start = null;
    t.setDraft(null);
    if (!s || p.id !== s.id) return;
    if (dragged(p, s.screen) < DRAW_DRAG_PX[p.kind]) return; // a click makes no connector
    const world = t.world(p);
    const target = t.connectorTargetAt(world, s.target);
    const init: ElementInit = {
      id: t.newId(),
      kind: 'connector',
      pointA: s.world,
      pointB: world,
      style: { stroke: t.style.stroke, sw: t.style.sw },
      ...(s.target ? { bindA: { id: s.target } } : {}),
      ...(target ? { bindB: { id: target } } : {}),
    };
    const id = t.commit(() => t.host.store.add(init));
    if (id !== undefined) {
      t.select([id]);
      t.setTool('select');
    }
  }

  cancel(t: ToolHost): void {
    this.start = null;
    t.setDraft(null);
  }
}

// ---------------------------------------------------------------------------------------------------- text tool

class TextTool implements CanvasTool {
  readonly id: ToolId = 'text';
  readonly cursor = 'text';
  readonly writes = true;
  private pressed: number | null = null;

  pointerDown(t: ToolHost, p: InteractionPointer): boolean {
    if (p.button !== 0 || !t.canWrite()) return false;
    this.pressed = p.id;
    return true;
  }

  pointerMove(): void {
    /* a text element is placed where the pointer is released */
  }

  pointerUp(t: ToolHost, p: InteractionPointer): void {
    if (this.pressed !== p.id) return;
    this.pressed = null;
    const at = t.world(p);
    const place = defaultBox('text', at);
    const parent = t.frameAt(at);
    const id = t.commit(() =>
      t.host.store.add({ id: t.newId(), kind: 'text', transform: place.transform, w: place.w, h: place.h, style: { stroke: t.style.stroke }, ...(parent ? { parent } : {}) }),
    );
    if (id !== undefined) {
      t.select([id]);
      t.setTool('select');
      t.requestEdit(id, true);
    }
  }

  cancel(): void {
    this.pressed = null;
  }
}

// ---------------------------------------------------------------------------------------------------- hand tool

class HandTool implements CanvasTool {
  readonly id: ToolId = 'hand';
  readonly cursor = 'grab';
  readonly writes = false;
  private last: { x: number; y: number; id: number } | null = null;

  pointerDown(t: ToolHost, p: InteractionPointer): boolean {
    if (p.button !== 0 && p.button !== 1) return false;
    this.last = { x: p.x, y: p.y, id: p.id };
    t.host.setCursor('grabbing');
    return true;
  }

  pointerMove(t: ToolHost, p: InteractionPointer): void {
    if (!this.last || this.last.id !== p.id) return;
    t.host.panBy(p.x - this.last.x, p.y - this.last.y);
    this.last = { x: p.x, y: p.y, id: p.id };
  }

  pointerUp(t: ToolHost): void {
    this.last = null;
    t.host.setCursor('grab');
  }

  cancel(t: ToolHost): void {
    this.last = null;
    t.host.setCursor('grab');
  }
}

/** The built-in drawing tools by ID (the select tool is the controller's). */
export function builtInTools(): CanvasTool[] {
  return [
    new DrawTool('rectangle', 'rectangle'),
    new DrawTool('ellipse', 'ellipse'),
    new DrawTool('diamond', 'diamond'),
    new DrawTool('triangle', 'triangle'),
    new DrawTool('line', 'line'),
    new DrawTool('frame', 'frame'),
    new ConnectorTool(),
    new TextTool(),
    new HandTool(),
  ];
}

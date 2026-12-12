/** Fakes for the engine specs (jsdom has no 2D context): a context that records every call with the state it was made under, a path that records its segments, and a surface made of them. */
import type { PaintContext, PathLike } from '../element-painters.js';
import type { TileSurface } from '../tile-cache.js';

export interface Call {
  op: string;
  args: unknown[];
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  alpha: number;
  matrix: number[];
}

export class FakePath implements PathLike {
  static created = 0;
  readonly id = ++FakePath.created;
  readonly ops: [string, ...number[]][] = [];
  moveTo(x: number, y: number): void {
    this.ops.push(['moveTo', x, y]);
  }
  lineTo(x: number, y: number): void {
    this.ops.push(['lineTo', x, y]);
  }
  closePath(): void {
    this.ops.push(['closePath']);
  }
  rect(x: number, y: number, w: number, h: number): void {
    this.ops.push(['rect', x, y, w, h]);
  }
  ellipse(cx: number, cy: number, rx: number, ry: number, rot: number, a: number, b: number): void {
    this.ops.push(['ellipse', cx, cy, rx, ry, rot, a, b]);
  }
}

export const fakePathFactory = (): PathLike => new FakePath();

export class RecordingContext implements PaintContext {
  calls: Call[] = [];
  fillStyle: unknown = '#000000';
  strokeStyle: unknown = '#000000';
  lineWidth = 1;
  globalAlpha = 1;
  font = '';
  lineJoin = 'miter';
  lineCap = 'butt';
  private matrix = [1, 0, 0, 1, 0, 0];
  private stack: number[][] = [];

  private rec(op: string, ...args: unknown[]): void {
    this.calls.push({ op, args, fillStyle: this.fillStyle, strokeStyle: this.strokeStyle, lineWidth: this.lineWidth, alpha: this.globalAlpha, matrix: [...this.matrix] });
  }
  /** The calls of one kind. */
  of(op: string): Call[] {
    return this.calls.filter((c) => c.op === op);
  }
  reset(): void {
    this.calls = [];
  }
  save(): void {
    this.stack.push([...this.matrix]);
  }
  restore(): void {
    this.matrix = this.stack.pop() ?? this.matrix;
  }
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.matrix = [a, b, c, d, e, f];
    this.rec('setTransform', a, b, c, d, e, f);
  }
  clearRect(x: number, y: number, w: number, h: number): void {
    this.rec('clearRect', x, y, w, h);
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    this.rec('fillRect', x, y, w, h);
  }
  strokeRect(x: number, y: number, w: number, h: number): void {
    this.rec('strokeRect', x, y, w, h);
  }
  beginPath(): void {
    this.rec('beginPath');
  }
  moveTo(x: number, y: number): void {
    this.rec('moveTo', x, y);
  }
  lineTo(x: number, y: number): void {
    this.rec('lineTo', x, y);
  }
  closePath(): void {
    this.rec('closePath');
  }
  fill(path?: unknown, rule?: unknown): void {
    this.rec('fill', path, rule);
  }
  stroke(path?: unknown): void {
    this.rec('stroke', path);
  }
  fillText(text: string, x: number, y: number): void {
    this.rec('fillText', text, x, y);
  }
  setLineDash(segments: number[]): void {
    this.rec('setLineDash', segments);
  }
  drawImage(source: unknown, ...args: number[]): void {
    this.rec('drawImage', source, ...args);
  }
}

export class FakeSurface implements TileSurface {
  static created = 0;
  readonly id = ++FakeSurface.created;
  readonly ctx = new RecordingContext();
  readonly source: object = { surface: this.id };
  constructor(
    readonly width: number,
    readonly height: number,
  ) {}
  context(): PaintContext {
    return this.ctx;
  }
}

export const fakeSurfaceFactory = (w: number, h: number): FakeSurface => new FakeSurface(w, h);

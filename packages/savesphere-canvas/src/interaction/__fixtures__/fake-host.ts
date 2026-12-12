/** A fake renderer host for the controller specs: a camera with a zoom and an offset, and a log of the calls the controller makes (the transient drag layer in particular). */
import { CanvasIndex } from '../../spatial-index.js';
import { CanvasStore } from '../../store.js';
import type { Bounds, Matrix, Vec } from '../../types.js';
import { CanvasHistory } from '../history.js';
import { InteractionController, type InteractionControllerOptions } from '../controller.js';
import type { ControllerEvent, InteractionHost, InteractionPointer } from '../types.js';

export class FakeHost implements InteractionHost {
  readonly store: CanvasStore;
  readonly index: CanvasIndex;
  zoomValue = 1;
  tx = 0;
  ty = 0;
  size = { width: 1000, height: 800 };
  readonly log: string[] = [];
  readonly cursors: string[] = [];
  overlayInvalidations = 0;
  transientActive = false;
  transientMatrices: Matrix[] = [];
  /** What the store held when `endTransient` was called (the commit must come first). */
  atEnd: { revision: number; positions: Record<string, number[]> }[] = [];
  revealed: Bounds[] = [];
  pans: Vec[] = [];

  constructor(store: CanvasStore = new CanvasStore()) {
    this.store = store;
    this.index = new CanvasIndex(store);
  }

  zoom(): number {
    return this.zoomValue;
  }
  screenToWorld(x: number, y: number): Vec {
    return [(x - this.tx) / this.zoomValue, (y - this.ty) / this.zoomValue];
  }
  visibleBounds(): Bounds {
    const [x0, y0] = this.screenToWorld(0, 0);
    const [x1, y1] = this.screenToWorld(this.size.width, this.size.height);
    return { x0, y0, x1, y1 };
  }
  panBy(dx: number, dy: number): void {
    this.pans.push([dx, dy]);
    this.tx += dx;
    this.ty += dy;
  }
  reveal(b: Bounds): void {
    this.revealed.push(b);
  }
  zoomStep(factor: number): void {
    this.log.push(`zoomStep:${factor.toFixed(2)}`);
    this.zoomValue *= factor;
  }
  zoomActual(): void {
    this.log.push('zoomActual');
    this.zoomValue = 1;
  }
  fit(): void {
    this.log.push('fit');
  }
  beginTransient(ids: Iterable<string>): void {
    this.transientActive = true;
    this.transientMatrices = [];
    this.log.push(`begin:${[...ids].sort().join(',')}`);
  }
  setTransientTransform(m: Readonly<Matrix>): void {
    this.transientMatrices.push([...m] as Matrix);
  }
  endTransient(): void {
    this.transientActive = false;
    this.log.push('end');
    this.atEnd.push({ revision: this.store.revision, positions: Object.fromEntries(this.store.list().map((e) => [e.id, [e.transform?.[4] ?? 0, e.transform?.[5] ?? 0]])) });
  }
  invalidateOverlay(): void {
    this.overlayInvalidations++;
  }
  setCursor(c: string): void {
    this.cursors.push(c);
  }
}

export interface Rig {
  host: FakeHost;
  store: CanvasStore;
  history: CanvasHistory;
  ctl: InteractionController;
  events: ControllerEvent[];
  /** Dispatch a pointer event at screen coordinates. */
  at(type: InteractionPointer['type'], x: number, y: number, over?: Partial<InteractionPointer>): boolean;
  /** Press, move through `path`, release. Returns the pointer results. */
  drag(from: Vec, to: Vec, over?: Partial<InteractionPointer>): void;
  click(x: number, y: number, over?: Partial<InteractionPointer>): void;
}

export function rig(init: (store: CanvasStore) => void = () => undefined, options: Partial<InteractionControllerOptions> = {}): Rig {
  const store = new CanvasStore();
  init(store);
  const host = new FakeHost(store);
  const history = new CanvasHistory(store);
  history.clear();
  let n = 0;
  const ctl = new InteractionController({ host, history, newId: () => `new${++n}`, ...options });
  const events: ControllerEvent[] = [];
  ctl.onEvent((e) => events.push(e));
  let clock = 1000;
  const at: Rig['at'] = (type, x, y, over = {}) => {
    clock += 16;
    return ctl.pointer({ type, id: 1, kind: 'mouse', x, y, button: 0, buttons: type === 'up' || type === 'cancel' ? 0 : 1, time: clock, shift: false, mod: false, alt: false, ...over });
  };
  const drag: Rig['drag'] = (from, to, over = {}) => {
    at('down', from[0], from[1], over);
    const steps = 5;
    for (let i = 1; i <= steps; i++) at('move', from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps, over);
    at('up', to[0], to[1], over);
  };
  const click: Rig['click'] = (x, y, over = {}) => {
    at('down', x, y, over);
    at('up', x, y, over);
  };
  return { host, store, history, ctl, events, at, drag, click };
}

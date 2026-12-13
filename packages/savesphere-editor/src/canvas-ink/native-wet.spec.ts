// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { CanvasHistory, CanvasIndex, CanvasStore, SelectionModel, decodeInkElement, type ToolHost } from '@dude-devtools/savesphere-canvas';
import { BRIDGE_CANVAS_BRUSH_MAX, BRIDGE_CANVAS_BRUSH_MIN, BRIDGE_CANVAS_MAX_PIXEL_RATIO, BRIDGE_CANVAS_ZOOM_MAX, BRIDGE_CANVAS_ZOOM_MIN, parseToEditor, parseToNative, encodeToNative, type ToNativeMessage } from '../bridge.js';
import { InkToolState } from '../ink-authoring/tool-state.js';
import { CanvasInkTool } from './canvas-ink-tool.js';
import {
  CanvasInkRectReporter, NATIVE_ACK_FRAMES, NATIVE_ACK_MAX_FRAMES, NativeCanvasInkReceiver, canvasInkRectMessage, nativeCanvasStrokeToPlaced, reportedView, sameCanvasView,
  type CanvasViewSnapshot, type FrameRequester, type NativeCanvasStrokeMessage,
} from './native-wet.js';
import { MAX_CANVAS_BRUSH, MAX_WET_PIXEL_RATIO, MIN_CANVAS_BRUSH, ZOOM_RANGE } from '@dude-devtools/savesphere-canvas';

vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => null);

const view = (over: Partial<CanvasViewSnapshot> = {}): CanvasViewSnapshot => ({ left: 0, top: 56, width: 400, height: 700, pixelRatio: 2, tx: -100, ty: 40, zoom: 1.5, ...over });

const stroke = (v: CanvasViewSnapshot, over: Partial<NativeCanvasStrokeMessage> = {}): NativeCanvasStrokeMessage => ({
  type: 'canvas-ink-stroke', strokeId: 's1', tool: 'pen', brush: 'pressure-pen', size: 2.4, startTime: 1_765_000_000_000, count: 3,
  x: [100, 130, 160], y: [200, 210, 220], t: [0, 8, 16], pressure: [0.2, 0.5, 0.4], tilt: [0, 0.1, 0.2], orientation: [0, 1, 2],
  viewLeft: v.left, viewTop: v.top, viewWidth: v.width, viewHeight: v.height, pixelRatio: v.pixelRatio, tx: v.tx, ty: v.ty, zoom: v.zoom, ...over,
});

class Frames implements FrameRequester {
  private seq = 0;
  private readonly pending = new Map<number, () => void>();
  request(cb: () => void): number { const id = ++this.seq; this.pending.set(id, cb); return id; }
  cancel(h: unknown): void { this.pending.delete(h as number); }
  get count(): number { return this.pending.size; }
  flush(): void { const run = [...this.pending.values()]; this.pending.clear(); for (const cb of run) cb(); }
}

describe('constants shared with the bridge', () => {
  it('pins the bridge zoom, ratio and brush ranges to the canvas package', () => {
    expect([BRIDGE_CANVAS_ZOOM_MIN, BRIDGE_CANVAS_ZOOM_MAX]).toEqual([ZOOM_RANGE.min, ZOOM_RANGE.max]);
    expect(BRIDGE_CANVAS_MAX_PIXEL_RATIO).toBe(MAX_WET_PIXEL_RATIO);
    expect([BRIDGE_CANVAS_BRUSH_MIN, BRIDGE_CANVAS_BRUSH_MAX]).toEqual([MIN_CANVAS_BRUSH, MAX_CANVAS_BRUSH]);
  });
});

describe('nativeCanvasStrokeToPlaced', () => {
  it('converts screen columns to canvas units with the pen-down snapshot (zoom 1.5, pan -100, 40)', () => {
    const placed = nativeCanvasStrokeToPlaced(stroke(view()))!;
    // rect left 0, top 56 at ratio 2: integer device edges, so no residual; canvas = (screen - t) / zoom, rounded to 1/32
    const q = (v: number): number => Math.round(v * 32) / 32;
    expect(placed.points.map(p => p.x)).toEqual([100, 130, 160].map(x => q((x + 100) / 1.5)));
    expect(placed.points.map(p => p.y)).toEqual([200, 210, 220].map(y => q((y - 40) / 1.5)));
    expect(placed.points.map(p => p.t)).toEqual([0, 8, 16]);
    expect(placed.size).toBe(Math.round(2.4 * 1024) / 1024);
    expect(placed.color).toBe('auto');
    expect(placed.id).toBe('s1');
  });

  it('applies the sub-pixel residual of a rect that is not on a device pixel', () => {
    const v = view({ left: 10.3, top: 56.7, pixelRatio: 2.625, tx: -20.5, ty: 12.25, zoom: 2 });
    const placed = nativeCanvasStrokeToPlaced(stroke(v, { x: [50], y: [60], count: 1, t: [0], pressure: [0.5], tilt: [0], orientation: [0] }))!;
    // the point is at page x = left + 50: canvas = (left + 50 - tx - left) / zoom when tx is relative to the rect, i.e. (50 - tx) / zoom
    expect(placed.points[0]!.x).toBeCloseTo((50 + 20.5) / 2, 1);
    expect(placed.points[0]!.y).toBeCloseTo((60 - 12.25) / 2, 1);
    expect(Math.abs(placed.points[0]!.x * 32 - Math.round(placed.points[0]!.x * 32))).toBeLessThan(1e-9);
  });

  it('rounds at the 1/32 quantisation boundary exactly (ratio 1, whole rect, zoom 1)', () => {
    const v = view({ left: 0, top: 0, pixelRatio: 1, tx: 0, ty: 0, zoom: 1 });
    const placed = nativeCanvasStrokeToPlaced(stroke(v, { x: [1 / 64, 3 / 64, 0.01, -1 / 64], y: [0, 0, 0, 0], count: 4, t: [0, 1, 2, 3], pressure: [0.5, 0.5, 0.5, 0.5], tilt: [0, 0, 0, 0], orientation: [0, 0, 0, 0] }))!;
    expect(placed.points.map(p => p.x)).toEqual([1 / 32, 2 / 32, 0, 0]);
    expect(Object.is(placed.points[3]!.x, -0)).toBe(false);
  });

  it('converts at the ends of the zoom range', () => {
    for (const zoom of [0.1, 8]) {
      const v = view({ zoom, tx: 5, ty: 6, pixelRatio: 1, left: 0, top: 0 });
      const placed = nativeCanvasStrokeToPlaced(stroke(v, { x: [100], y: [100], count: 1, t: [0], pressure: [0.5], tilt: [0], orientation: [0] }))!;
      expect(placed.points[0]!.x).toBeCloseTo((100 - 5) / zoom, 1);
    }
  });

  it('keeps the size in canvas units (rounded to 1/1024) and the colour as sent', () => {
    const placed = nativeCanvasStrokeToPlaced(stroke(view(), { size: 2.40001, color: '#ff000066', tool: 'highlighter', brush: 'highlighter' }))!;
    expect(placed.size).toBe(Math.round(2.40001 * 1024) / 1024);
    expect(placed.color).toBe('#ff000066');
    expect(placed.tool).toBe('highlighter');
  });

  it('refuses a snapshot with no usable mapping and a short column', () => {
    expect(nativeCanvasStrokeToPlaced(stroke(view({ width: 0 })))).toBeNull();
    expect(nativeCanvasStrokeToPlaced(stroke(view({ pixelRatio: 9 })))).toBeNull();
    expect(nativeCanvasStrokeToPlaced(stroke(view({ zoom: Number.NaN })))).toBeNull();
    expect(nativeCanvasStrokeToPlaced(stroke(view(), { x: [1] }))).toBeNull();
  });
});

describe('the reported view', () => {
  it('sends the same numbers native echoes, and the same view compares equal', () => {
    const v = view({ left: 1 / 3, tx: -100.0004, zoom: 1.2345678 });
    const m = canvasInkRectMessage(v);
    expect(m).toMatchObject({ visible: true, x: 0.333, tx: -100, zoom: 1.234568, scale: 2 });
    expect(sameCanvasView(v, { left: m.x, top: m.y, width: m.width, height: m.height, pixelRatio: m.scale, tx: m.tx, ty: m.ty, zoom: m.zoom })).toBe(true);
    expect(sameCanvasView(view(), view({ tx: -99 }))).toBe(false);
    expect(sameCanvasView(view(), view({ zoom: 1.5001 }))).toBe(false);
    expect(sameCanvasView(view(), view({ width: 0 }))).toBe(false);
  });

  it('hides the wet layer for no view or an unusable one', () => {
    expect(canvasInkRectMessage(null).visible).toBe(false);
    expect(canvasInkRectMessage(view({ pixelRatio: 0 })).visible).toBe(false);
    expect(reportedView(view({ tx: -0.0001 })).tx).toBe(0);
  });

  it('produces messages the bridge accepts', () => {
    expect(encodeToNative(canvasInkRectMessage(view())).ok).toBe(true);
    expect(encodeToNative(canvasInkRectMessage(null)).ok).toBe(true);
  });
});

describe('CanvasInkRectReporter', () => {
  it('reports once per frame, only when the mapping changed, and hides when ink is off', () => {
    const frames = new Frames();
    let current: CanvasViewSnapshot | null = view();
    let active = true;
    const sent: ToNativeMessage[] = [];
    const reporter = new CanvasInkRectReporter({ view: () => current, isActive: () => active, report: m => sent.push(m), frames });
    reporter.notify(); reporter.notify();
    expect(frames.count).toBe(1);
    frames.flush();
    expect(sent).toHaveLength(1);
    reporter.notify(); frames.flush();
    expect(sent).toHaveLength(1);
    current = view({ tx: -101 });
    reporter.notify(); frames.flush();
    expect(sent).toHaveLength(2);
    active = false;
    reporter.notify(); frames.flush();
    expect(sent[2]).toMatchObject({ type: 'canvas-ink-rect', visible: false });
    reporter.notify(); frames.flush();
    expect(sent).toHaveLength(3);
    reporter.resend(); frames.flush();
    expect(sent).toHaveLength(4);
    reporter.destroy();
    reporter.notify();
    expect(frames.count).toBe(0);
  });
});

interface Rig { store: CanvasStore; history: CanvasHistory; receiver: NativeCanvasInkReceiver; frames: Frames; sent: ToNativeMessage[]; camera: { value: CanvasViewSnapshot | null }; selection: SelectionModel; writable: { value: boolean }; painted: { value: boolean }; notices: string[]; tool: CanvasInkTool }

let ids = 0;
const rig = (): Rig => {
  const store = new CanvasStore(new Y.Doc(), { newId: () => `e${++ids}` });
  const history = new CanvasHistory(store);
  const index = new CanvasIndex(store);
  const selection = new SelectionModel();
  const frames = new Frames();
  const sent: ToNativeMessage[] = [];
  const notices: string[] = [];
  const camera = { value: view() as CanvasViewSnapshot | null };
  const writable = { value: true };
  const painted = { value: true };
  const container = document.createElement('div');
  const tool = new CanvasInkTool({ container, toolState: new InkToolState({}), history, camera: () => ({ tx: 0, ty: 0, zoom: 1 }), autoColor: () => '#000000', accentColor: () => '#0066cc', onNotice: n => notices.push(n.text) });
  const host = {
    host: { store, index, zoom: () => 1 }, selection, canWrite: () => writable.value, newId: () => `n${++ids}`,
    commit: <T>(fn: () => T): T | undefined => { try { return history.group(fn); } catch { notices.push('refused'); return undefined; } },
  } as unknown as ToolHost;
  const receiver = new NativeCanvasInkReceiver({ tool, host: () => host, view: () => camera.value, send: m => sent.push(m), frames, isPainted: () => painted.value });
  return { store, history, receiver, frames, sent, camera, selection, writable, painted, notices, tool };
};

describe('NativeCanvasInkReceiver', () => {
  let r: Rig;
  beforeEach(() => { r = rig(); });

  it('commits ONE ink element in canvas units, as one undo step, and acknowledges after two frames', () => {
    expect(r.receiver.receive(stroke(view()))).toEqual({ ok: true });
    const ids = r.store.ids();
    expect(ids).toHaveLength(1);
    const el = decodeInkElement(r.store.get(ids[0]!)!);
    expect(el?.points.length ?? 0).toBeGreaterThan(0);
    expect(r.sent).toHaveLength(0);
    r.frames.flush();
    expect(r.sent).toHaveLength(0);
    r.frames.flush();
    expect(r.sent).toEqual([{ type: 'canvas-ink-ack', strokeId: 's1' }]);
    r.history.undo();
    expect(r.store.ids()).toHaveLength(0);
  });

  it('waits for the dry layer, but not forever', () => {
    r.painted.value = false;
    r.receiver.receive(stroke(view()));
    for (let i = 0; i < NATIVE_ACK_MAX_FRAMES - 1; i++) r.frames.flush();
    expect(r.sent).toHaveLength(0);
    r.frames.flush();
    expect(r.sent).toEqual([{ type: 'canvas-ink-ack', strokeId: 's1' }]);
    expect(NATIVE_ACK_FRAMES).toBe(2);
  });

  it('cancels a stroke drawn under another camera (a pan or zoom during the stroke) and writes nothing', () => {
    r.camera.value = view({ tx: -140 });
    expect(r.receiver.receive(stroke(view()))).toEqual({ ok: false, reason: 'gesture' });
    expect(r.store.ids()).toHaveLength(0);
    expect(r.sent).toEqual([{ type: 'canvas-ink-cancel', strokeId: 's1', reason: 'gesture' }]);
    r.camera.value = null;
    r.receiver.receive(stroke(view(), { strokeId: 's2' }));
    expect(r.sent[1]).toEqual({ type: 'canvas-ink-cancel', strokeId: 's2', reason: 'gesture' });
  });

  it('cancels read-only, a damaged snapshot and a resent stroke', () => {
    r.writable.value = false;
    expect(r.receiver.receive(stroke(view()))).toEqual({ ok: false, reason: 'read-only' });
    r.writable.value = true;
    const bad = stroke(view(), { strokeId: 'b', x: [1] });
    expect(r.receiver.receive(bad)).toEqual({ ok: false, reason: 'invalid' });
    expect(r.receiver.receive(stroke(view(), { strokeId: 'c' }))).toEqual({ ok: true });
    expect(r.receiver.receive(stroke(view(), { strokeId: 'c' }))).toEqual({ ok: false, reason: 'invalid' });
    expect(r.store.ids()).toHaveLength(1);
    expect(r.sent.filter(m => m.type === 'canvas-ink-cancel').map(m => (m as { reason: string }).reason)).toEqual(['read-only', 'invalid', 'invalid']);
  });

  it('refuses at the element limit with the "Continue in a new canvas" notice', () => {
    vi.spyOn(r.store, 'status').mockReturnValue({ elementsRemaining: 0, inkBytesRemaining: 1e6 } as ReturnType<CanvasStore['status']>);
    expect(r.receiver.receive(stroke(view()))).toEqual({ ok: false, reason: 'limit' });
    expect(r.notices[0]).toMatch(/new canvas/i);
    expect(r.store.ids()).toHaveLength(0);
  });

  it('splits a stroke over 12,000 points into several elements in ONE undo step', () => {
    const n = 12_500;
    const col = (f: (i: number) => number): number[] => Array.from({ length: n }, (_v, i) => f(i));
    const big = stroke(view(), { count: n, x: col(i => 50 + (i % 300) / 4), y: col(i => 100 + Math.floor(i / 300)), t: col(i => i), pressure: col(() => 0.5), tilt: col(() => 0), orientation: col(() => 0) });
    expect(r.receiver.receive(big)).toEqual({ ok: true });
    expect(r.store.ids().length).toBeGreaterThan(1);
    r.history.undo();
    expect(r.store.ids()).toHaveLength(0);
  });

  it('survives a throwing tool and never throws itself', () => {
    const throwing = new NativeCanvasInkReceiver({ tool: { commitNativeStroke: () => { throw new Error('boom'); } }, host: () => ({}) as ToolHost, view: () => view(), send: m => r.sent.push(m), frames: r.frames });
    expect(throwing.receive(stroke(view()))).toEqual({ ok: false, reason: 'invalid' });
  });

  it('only parses what the bridge accepts (a hostile frame never reaches the receiver)', () => {
    const frame = JSON.stringify({ v: 2, ...stroke(view(), { zoom: 80 }) });
    expect(parseToEditor(frame).ok).toBe(false);
    expect(parseToNative(JSON.stringify({ v: 2, type: 'canvas-ink-rect', visible: true, x: 0, y: 0, width: -3, height: 5, scale: 2, tx: 0, ty: 0, zoom: 1 })).ok).toBe(false);
  });
});

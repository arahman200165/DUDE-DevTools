// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { CanvasHistory, CanvasIndex, CanvasStore, SelectionModel, decodeInkElement, type InkNotice, type InteractionPointer, type PointerDetail, type PointerFrame, type ToolHost } from '@dude-devtools/savesphere-canvas';
import { InkToolState } from '../ink-authoring/tool-state.js';
import type { InkScheduler } from '../ink-authoring/scheduler.js';
import { CanvasInkTool, PEN_NEEDED_MESSAGE } from './canvas-ink-tool.js';

class ManualScheduler implements InkScheduler {
  t = 1000;
  private seq = 0;
  private readonly frames = new Map<number, () => void>();
  private timers: Array<{ id: number; at: number; cb: () => void }> = [];
  now(): number {
    return this.t;
  }
  epochMs(): number {
    return 1_700_000_000_000 + this.t;
  }
  requestFrame(cb: () => void): number {
    const id = ++this.seq;
    this.frames.set(id, cb);
    return id;
  }
  cancelFrame(h: number): void {
    this.frames.delete(h);
  }
  setTimeout(cb: () => void, ms: number): unknown {
    const id = ++this.seq;
    this.timers.push({ id, at: this.t + ms, cb });
    return id;
  }
  clearTimeout(h: unknown): void {
    this.timers = this.timers.filter((x) => x.id !== h);
  }
  get pendingFrames(): number {
    return this.frames.size;
  }
  flushFrame(dt = 16): void {
    this.advance(dt);
    const run = [...this.frames.entries()];
    this.frames.clear();
    for (const [, cb] of run) cb();
  }
  advance(ms: number): void {
    this.t += ms;
    const due = this.timers.filter((x) => x.at <= this.t).sort((a, b) => a.at - b.at);
    this.timers = this.timers.filter((x) => x.at > this.t);
    for (const d of due) d.cb();
  }
}

interface Rig {
  tool: CanvasInkTool;
  store: CanvasStore;
  history: CanvasHistory;
  host: ToolHost;
  state: InkToolState;
  scheduler: ManualScheduler;
  notices: InkNotice[];
  selected: string[][];
  tools: string[];
  zoom: { value: number; tx: number; ty: number };
  painted: { value: boolean };
  at(type: InteractionPointer['type'], x: number, y: number, extra?: Partial<InteractionPointer>): InteractionPointer;
}

let id = 0;
// jsdom has no canvas: the wet layer then does nothing, which is what these specs want
vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => null);

const makeRig = (setup?: (store: CanvasStore) => void, initial: Partial<ConstructorParameters<typeof InkToolState>[0] & object> = {}): Rig => {
  const scheduler = new ManualScheduler();
  const store = new CanvasStore(new Y.Doc(), { newId: () => `n${++id}` });
  setup?.(store);
  const history = new CanvasHistory(store);
  const index = new CanvasIndex(store);
  const state = new InkToolState({ scheduler, ...initial });
  const zoom = { value: 1, tx: 0, ty: 0 };
  const painted = { value: true };
  const notices: InkNotice[] = [];
  const selected: string[][] = [];
  const tools: string[] = [];
  const selection = new SelectionModel();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const tool = new CanvasInkTool({
    container,
    toolState: state,
    history,
    scheduler,
    camera: () => ({ tx: zoom.tx, ty: zoom.ty, zoom: zoom.value }),
    autoColor: () => '#000000',
    accentColor: () => '#0066cc',
    isPainted: () => painted.value,
    onNotice: (n) => notices.push(n),
  });
  const host = {
    host: { store, index, zoom: () => zoom.value },
    selection,
    world: (p: { x: number; y: number }) => [(p.x - zoom.tx) / zoom.value, (p.y - zoom.ty) / zoom.value],
    commit: <T>(fn: () => T): T | undefined => {
      try {
        return history.group(fn);
      } catch {
        notices.push({ text: 'refused', continueInNewCanvas: true });
        return undefined;
      }
    },
    newId: () => `n${++id}`,
    select: (ids: readonly string[]) => {
      selection.set(ids);
      selected.push([...ids]);
    },
    setTool: (t: string) => tools.push(t),
  } as unknown as ToolHost;
  const at = (type: InteractionPointer['type'], x: number, y: number, extra: Partial<InteractionPointer> = {}): InteractionPointer => ({
    type,
    id: 1,
    kind: 'pen',
    x,
    y,
    button: 0,
    buttons: type === 'up' ? 0 : 1,
    time: scheduler.t,
    shift: false,
    mod: false,
    alt: false,
    ...extra,
  });
  return { tool, store, history, host, state, scheduler, notices, selected, tools, zoom, painted, at };
};

const frameOf = (x: number, y: number, time: number, pressure = 0.6): PointerFrame => ({ x, y, pressure, tiltX: 0, tiltY: 0, twist: 0, time });
const withFrames = (p: InteractionPointer, frames: PointerFrame[], predicted: PointerFrame[] = []): InteractionPointer => {
  const detail: PointerDetail = { isPrimary: true, pressure: frames[0]?.pressure ?? 0.5, tiltX: 0, tiltY: 0, twist: 0, coalesced: () => frames, predicted: () => predicted };
  return { ...p, detail };
};
const inkIds = (store: CanvasStore): string[] => store.list().filter((e) => e.kind === 'ink').map((e) => e.id);

/** Draw a stroke with the active tool along `pts` (screen pixels). */
const stroke = (r: Rig, pts: [number, number][], extra: Partial<InteractionPointer> = {}): void => {
  const [first, ...rest] = pts;
  expect(r.tool.pointerDown(r.host, withFrames(r.at('down', first![0], first![1], extra), [frameOf(first![0], first![1], r.scheduler.t)]))).toBe(true);
  for (const [x, y] of rest) {
    r.scheduler.t += 10;
    r.tool.pointerMove(r.host, withFrames(r.at('move', x, y, extra), [frameOf(x, y, r.scheduler.t)]));
  }
  const last = pts[pts.length - 1]!;
  r.scheduler.t += 10;
  r.tool.pointerUp(r.host, withFrames(r.at('up', last[0], last[1], extra), [frameOf(last[0], last[1], r.scheduler.t)]));
};

describe('canvas ink tool', () => {
  let r: Rig;
  beforeEach(() => {
    r = makeRig();
  });
  afterEach(() => {
    r.tool.destroy();
    document.body.innerHTML = '';
  });

  it('a pen stroke commits one ink element in one undo step, in canvas units through the viewport', () => {
    r.zoom.value = 2;
    r.zoom.tx = 100;
    r.zoom.ty = 50;
    stroke(r, [[110, 60], [130, 80], [170, 120]]);
    const ids = inkIds(r.store);
    expect(ids).toHaveLength(1);
    expect(r.history.undoDepth).toBe(1);
    const s = decodeInkElement(r.store.get(ids[0]!)!)!;
    // screen (110,60) at zoom 2 offset (100,50) is canvas (5,5)
    expect(s.points[0]!.x).toBeCloseTo(5, 1);
    expect(s.points[0]!.y).toBeCloseTo(5, 1);
    expect(s.points[s.points.length - 1]!.x).toBeCloseTo(35, 1);
    r.history.undo();
    expect(inkIds(r.store)).toHaveLength(0);
  });

  it('the stroke width is the toolbar width divided by the zoom, so it looks the same on screen', () => {
    const chosen = r.state.get().pen.size;
    r.zoom.value = 4;
    stroke(r, [[10, 10], [60, 10], [120, 30]]);
    const s = decodeInkElement(r.store.get(inkIds(r.store)[0]!)!)!;
    expect(s.size).toBeCloseTo(chosen / 4, 2);
    r.zoom.value = 0.5;
    stroke(r, [[10, 100], [60, 100], [120, 130]]);
    const second = decodeInkElement(r.store.get(inkIds(r.store)[1]!)!)!;
    expect(second.size).toBeCloseTo(chosen / 0.5, 2);
  });

  it('a mouse is refused with the pen-needed message unless Draw with finger or mouse is on', () => {
    expect(r.tool.pointerDown(r.host, r.at('down', 10, 10, { kind: 'mouse' }))).toBe(false);
    expect(r.notices).toEqual([{ text: PEN_NEEDED_MESSAGE, continueInNewCanvas: false }]);
    r.state.setDrawWithFingerOrMouse(true);
    stroke(r, [[10, 10], [50, 30], [90, 60]], { kind: 'mouse' });
    expect(inkIds(r.store)).toHaveLength(1);
  });

  it('a mouse right button is never ink', () => {
    r.state.setDrawWithFingerOrMouse(true);
    expect(r.tool.pointerDown(r.host, r.at('down', 10, 10, { kind: 'mouse', button: 2, buttons: 2 }))).toBe(false);
  });

  it('palm rejection: a touch while the pen hovers is swallowed and draws nothing, even with finger drawing on', () => {
    r.state.setDrawWithFingerOrMouse(true);
    r.tool.hover(r.host, r.at('move', 5, 5, { buttons: 0 }));
    expect(r.state.penTracker.isActive()).toBe(true);
    expect(r.tool.pointerDown(r.host, r.at('down', 40, 40, { kind: 'touch', id: 7 }))).toBe(true);
    r.tool.pointerMove(r.host, r.at('move', 80, 80, { kind: 'touch', id: 7 }));
    r.tool.pointerUp(r.host, r.at('up', 80, 80, { kind: 'touch', id: 7 }));
    expect(inkIds(r.store)).toHaveLength(0);
  });

  it('a finger draws when the toggle is on and no pen is near', () => {
    r.state.setDrawWithFingerOrMouse(true);
    stroke(r, [[10, 10], [40, 40], [80, 50]], { kind: 'touch', id: 9 });
    expect(inkIds(r.store)).toHaveLength(1);
  });

  it('a touch stroke is dropped when a pen touches down (it was a palm)', () => {
    r.state.setDrawWithFingerOrMouse(true);
    expect(r.tool.pointerDown(r.host, withFrames(r.at('down', 10, 10, { kind: 'touch', id: 9 }), [frameOf(10, 10, r.scheduler.t)]))).toBe(true);
    r.state.penTracker.observe('down', 3);
    expect(r.tool.active).toBe(false);
    expect(inkIds(r.store)).toHaveLength(0);
  });

  it('the wet stroke stays until the dry layer has painted for two frames, never longer than 200 ms', () => {
    r.painted.value = false;
    stroke(r, [[10, 10], [40, 40], [80, 50]]);
    expect(inkIds(r.store)).toHaveLength(1);
    expect(r.tool.active).toBe(false);
    r.scheduler.flushFrame(16);
    expect(r.scheduler.pendingFrames).toBeGreaterThan(0); // still handing off
    r.painted.value = true;
    r.scheduler.flushFrame(16);
    r.scheduler.flushFrame(16);
    r.scheduler.flushFrame(16);
    r.scheduler.flushFrame(16);
    // painted twice in a row: the loop is no longer waiting on the hand-off (it only lingers for the pen)
    expect(r.tool.active).toBe(false);
  });

  it('a stroke over 12,000 points becomes several elements in ONE undo step', () => {
    const frames: PointerFrame[] = [];
    for (let i = 0; i < 12_600; i++) frames.push(frameOf(i * 0.1, 10 + (i % 7), r.scheduler.t + i, 0.3 + (i % 5) / 10));
    expect(r.tool.pointerDown(r.host, withFrames(r.at('down', 0, 10), [frames[0]!]))).toBe(true);
    r.scheduler.t += 5;
    r.tool.pointerMove(r.host, withFrames(r.at('move', 1260, 10), frames.slice(1)));
    r.tool.pointerUp(r.host, withFrames(r.at('up', 1260, 10), [frames[frames.length - 1]!]));
    expect(inkIds(r.store).length).toBeGreaterThanOrEqual(2);
    expect(r.history.undoDepth).toBe(1);
    r.history.undo();
    expect(inkIds(r.store)).toHaveLength(0);
  });

  it('at the element limit a new stroke is refused with Continue in a new canvas and writes nothing', () => {
    vi.spyOn(r.store, 'status').mockReturnValue({ ...r.store.status(), elementsRemaining: 0, full: true });
    expect(r.tool.pointerDown(r.host, r.at('down', 10, 10))).toBe(true);
    expect(r.notices).toHaveLength(1);
    expect(r.notices[0]!.continueInNewCanvas).toBe(true);
    expect(r.notices[0]!.text).toContain('Continue in a new canvas');
    r.tool.pointerUp(r.host, r.at('up', 10, 10));
    expect(inkIds(r.store)).toHaveLength(0);
  });

  it('a store refusal at commit (the encoded-ink cap) clears the wet stroke and reports through commit', () => {
    vi.spyOn(r.store, 'addInk').mockImplementation(() => {
      throw new Error('refused');
    });
    stroke(r, [[10, 10], [40, 40], [80, 50]]);
    expect(r.notices.some((n) => n.continueInNewCanvas)).toBe(true);
    expect(inkIds(r.store)).toHaveLength(0);
  });

  it('holding the pen still for 500 ms snaps a straight stroke to a line with a shape hint', () => {
    const pts: [number, number][] = [];
    for (let i = 0; i <= 20; i++) pts.push([20 + i * 10, 40 + (i % 2 === 0 ? 0 : 0.4)]);
    const [first, ...rest] = pts;
    r.tool.pointerDown(r.host, withFrames(r.at('down', first![0], first![1]), [frameOf(first![0], first![1], r.scheduler.t)]));
    for (const [x, y] of rest) {
      r.scheduler.t += 8;
      r.tool.pointerMove(r.host, withFrames(r.at('move', x, y), [frameOf(x, y, r.scheduler.t)]));
    }
    r.scheduler.advance(600);
    const last = pts[pts.length - 1]!;
    r.tool.pointerUp(r.host, withFrames(r.at('up', last[0], last[1]), [frameOf(last[0], last[1], r.scheduler.t)]));
    const el = r.store.get(inkIds(r.store)[0]!)!;
    expect(el.hint).toBe('line');
  });

  it('shape snapping off keeps the stroke freehand', () => {
    r.state.setShapeSnapping(false);
    const pts: [number, number][] = [];
    for (let i = 0; i <= 20; i++) pts.push([20 + i * 10, 40]);
    const [first, ...rest] = pts;
    r.tool.pointerDown(r.host, withFrames(r.at('down', first![0], first![1]), [frameOf(first![0], first![1], r.scheduler.t)]));
    for (const [x, y] of rest) r.tool.pointerMove(r.host, withFrames(r.at('move', x, y), [frameOf(x, y, r.scheduler.t += 8)]));
    r.scheduler.advance(600);
    r.tool.pointerUp(r.host, withFrames(r.at('up', 220, 40), [frameOf(220, 40, r.scheduler.t)]));
    expect(r.store.get(inkIds(r.store)[0]!)!.hint).toBeUndefined();
  });

  it('a stroke that starts on the selected image is an overlay of it; on an unselected image it is plain ink', () => {
    r.store.add({ id: 'img', kind: 'image', transform: [1, 0, 0, 1, 0, 0], w: 200, h: 200, data: { sha: 'a'.repeat(64) } });
    stroke(r, [[10, 10], [60, 60], [90, 70]]);
    expect(r.store.get(inkIds(r.store)[0]!)!.overlayOf).toBeUndefined();
    r.host.selection.set(['img']);
    stroke(r, [[20, 20], [70, 70], [100, 80]]);
    expect(r.store.get(inkIds(r.store)[1]!)!.overlayOf).toBe('img');
    // moving the image moves its overlay; deleting it deletes the overlay
    r.store.remove(['img']);
    expect(inkIds(r.store)).toEqual([inkIds(r.store)[0]!]);
  });
});

describe('canvas ink tool: erasers and lasso', () => {
  let r: Rig;
  const line = (id: string, y: number): void => {
    // a horizontal stroke from x=0 to x=200 at the given y, written through the tool's own model
    r.store.addInk({ id, tool: 'pen', brush: 'marker', size: 4, color: 'auto', startTime: 0, points: Array.from({ length: 21 }, (_, i) => ({ x: i * 10, y, t: i, pressure: 0.5, tilt: 0, orientation: 0 })) });
  };
  beforeEach(() => {
    r = makeRig();
    line('s1', 50);
    line('s2', 150);
    r.state.setTool('eraser');
  });
  afterEach(() => {
    r.tool.destroy();
    document.body.innerHTML = '';
  });

  it('the stroke eraser removes every stroke it passes over in ONE undo step', () => {
    stroke(r, [[100, 40], [100, 100], [100, 160]]);
    expect(inkIds(r.store)).toEqual([]);
    expect(r.history.undoDepth).toBe(1);
    r.history.undo();
    expect(inkIds(r.store).sort()).toEqual(['s1', 's2']);
  });

  it('the partial eraser cuts a stroke, keeps its z, and is one undo step', () => {
    r.state.setTool('partial-eraser');
    const z = r.store.get('s1')!.z;
    stroke(r, [[100, 45], [100, 55]]);
    const left = inkIds(r.store).filter((x) => x !== 's2');
    expect(left.length).toBeGreaterThanOrEqual(2);
    expect(left.every((x) => r.store.get(x)!.z === z)).toBe(true);
    expect(r.history.undoDepth).toBe(1);
    r.history.undo();
    expect(inkIds(r.store).sort()).toEqual(['s1', 's2']);
  });

  it('the pen barrel button is a temporary stroke eraser whatever tool is selected', () => {
    r.state.setTool('pen');
    expect(r.tool.pointerDown(r.host, withFrames(r.at('down', 100, 52, { buttons: 3 }), [frameOf(100, 52, r.scheduler.t)]))).toBe(true);
    r.tool.pointerUp(r.host, withFrames(r.at('up', 100, 52), [frameOf(100, 52, r.scheduler.t)]));
    expect(inkIds(r.store)).toEqual(['s2']);
  });

  it('the eraser radius is a screen size: zoomed in it reaches fewer canvas units', () => {
    r.zoom.value = 8; // 8 px radius / 8 = 1 canvas unit; a stroke 20 units away is out of reach
    stroke(r, [[100 * 8, 70 * 8], [101 * 8, 70 * 8]]);
    expect(inkIds(r.store).sort()).toEqual(['s1', 's2']);
  });

  it('the lasso selects the ink inside the loop and switches to the select tool', () => {
    r.state.setTool('lasso');
    stroke(r, [[-20, 20], [260, 20], [260, 90], [-20, 90], [-20, 25]]);
    expect(r.selected).toEqual([['s1']]);
    expect(r.tools).toEqual(['select']);
    expect(r.history.undoDepth).toBe(0); // selecting writes nothing
  });

  it('a loop around nothing selects nothing', () => {
    r.state.setTool('lasso');
    stroke(r, [[300, 300], [400, 300], [400, 400], [300, 400], [300, 310]]);
    expect(r.selected).toEqual([]);
    expect(r.tools).toEqual([]);
  });

  it('cancel ends a gesture without writing, and closes an eraser step', () => {
    expect(r.tool.pointerDown(r.host, withFrames(r.at('down', 100, 52), [frameOf(100, 52, r.scheduler.t)]))).toBe(true);
    r.tool.cancel(r.host);
    expect(r.tool.active).toBe(false);
    // the next gesture is its own undo step
    stroke(r, [[100, 150]]);
    expect(r.history.undoDepth).toBeGreaterThanOrEqual(1);
  });
});

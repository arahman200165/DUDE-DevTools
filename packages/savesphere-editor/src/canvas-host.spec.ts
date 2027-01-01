// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { CanvasStore, cardData } from '@dude-devtools/savesphere-canvas';
import { BRIDGE_PROTOCOL_VERSION, bytesToBase64, encodeToEditor, parseToNative, type ToEditorMessage, type ToNativeMessage } from './bridge.js';
import { canvasNoDerived, createCanvasHost, canvasReadyFrame, type CanvasHost } from './canvas-host.js';
import type { FrameRequester } from './canvas-ink/native-wet.js';

/** A 2D context that does nothing (jsdom has none). */
const ctx = new Proxy({} as Record<string, unknown>, { get: (target, key: string) => (key in target ? target[key] : () => undefined), set: (target, key: string, value) => ((target[key] = value), true) });
vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ctx as never);

class Frames implements FrameRequester {
  private seq = 0;
  private readonly pending = new Map<number, () => void>();
  request(cb: () => void): number {
    const id = ++this.seq;
    this.pending.set(id, cb);
    return id;
  }
  cancel(handle: unknown): void {
    this.pending.delete(handle as number);
  }
  /** Run the callbacks waiting now (callbacks they queue wait for the next flush). */
  flush(times = 1): void {
    for (let i = 0; i < times; i++) {
      const run = [...this.pending.values()];
      this.pending.clear();
      for (const cb of run) cb();
    }
  }
}

interface Rig {
  host: CanvasHost;
  element: HTMLElement;
  frames: Frames;
  posted: ToNativeMessage[];
  /** Everything the page posted that was not parseable (must stay empty). */
  invalid: string[];
  send(message: ToEditorMessage): void;
  raw(frame: unknown): void;
  of<T extends ToNativeMessage['type']>(type: T): Array<Extract<ToNativeMessage, { type: T }>>;
}

const rigs: Rig[] = [];
const tick = (ms = 0): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

function rig(over: { cardTimeoutMs?: number; textEditor?: never } = {}): Rig {
  const element = document.createElement('div');
  document.body.append(element);
  const frames = new Frames();
  const posted: ToNativeMessage[] = [];
  const invalid: string[] = [];
  const host = createCanvasHost({
    element,
    frames,
    flushDelayMs: 5,
    post: frame => {
      const parsed = parseToNative(frame);
      if (parsed.ok) posted.push(parsed.message);
      else invalid.push(parsed.detail);
    },
    viewOptions: {
      surfaces: (width, height) => ({ width, height, source: {}, context: () => ctx as never }),
      paths: () => ({ moveTo() {}, lineTo() {}, closePath() {}, rect() {}, ellipse() {} }) as never,
    },
    ...over,
  });
  const r: Rig = {
    host,
    element,
    frames,
    posted,
    invalid,
    send(message) {
      const encoded = encodeToEditor(message);
      if (!encoded.ok) throw new Error(encoded.detail);
      host.receive(encoded.frame);
    },
    raw: frame => host.receive(frame),
    of: type => posted.filter((m): m is never => m.type === type),
  };
  rigs.push(r);
  return r;
}

/** An empty canvas state, or one with what `fill` adds. */
const stateOf = (fill?: (store: CanvasStore) => void): string => {
  const doc = new Y.Doc();
  const store = new CanvasStore(doc);
  fill?.(store);
  return bytesToBase64(Y.encodeStateAsUpdate(doc));
};

const openCanvas = (r: Rig, over: { readOnly?: boolean; state?: string } = {}): void => {
  r.send({ type: 'init', itemId: 'canvas-1', readOnly: over.readOnly ?? false, stateBase64: over.state ?? '', mode: 'canvas' });
  const parts = r.host.parts()!;
  // jsdom has no layout: give the view a size and a rect the way the WebView would
  const el = parts.view.element!;
  Object.defineProperty(el, 'getBoundingClientRect', { value: () => ({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300, x: 0, y: 0, toJSON() {} }) });
  parts.view.resize(400, 300, 1);
};

afterEach(() => {
  while (rigs.length) {
    const r = rigs.pop()!;
    r.host.destroy();
    r.element.remove();
  }
});

beforeEach(() => {
  vi.useRealTimers();
});

describe('canvas mode (Milestone 994 part B)', () => {
  it('posts the protocol-2 ready frame', () => {
    expect(parseToNative(canvasReadyFrame())).toEqual({ ok: true, message: { type: 'ready', protocol: BRIDGE_PROTOCOL_VERSION } });
  });

  it('opens only an init that says mode canvas: a note init is refused with init-failed and nothing is mounted', () => {
    const r = rig();
    r.send({ type: 'init', itemId: 'n1', readOnly: false, stateBase64: '' });
    r.send({ type: 'init', itemId: 'n1', readOnly: false, stateBase64: '', mode: 'note' });
    expect(r.of('error').map(e => e.code)).toEqual(['init-failed', 'init-failed']);
    expect(r.host.parts()).toBeNull();
    expect(r.element.childElementCount).toBe(0);
  });

  it('opens a canvas, mounts the view and reports the tool state once', async () => {
    const r = rig();
    openCanvas(r);
    await tick();
    expect(r.host.parts()).not.toBeNull();
    expect(r.element.dataset.itemId).toBe('canvas-1');
    expect(r.of('canvas-state')).toEqual([{ type: 'canvas-state', tool: 'select', canUndo: false, canRedo: false, selection: 0, zoom: 1 }]);
    expect(r.invalid).toEqual([]);
  });

  it('refuses a state that cannot be applied, and a hostile frame, without opening or throwing', () => {
    const r = rig();
    r.send({ type: 'init', itemId: 'c', readOnly: false, stateBase64: bytesToBase64(new Uint8Array([255, 255, 255, 255])), mode: 'canvas' });
    r.raw('garbage');
    r.raw('{"v":9,"type":"init"}');
    r.raw({ not: 'a string' });
    r.raw(JSON.stringify({ v: BRIDGE_PROTOCOL_VERSION, type: 'canvas-command', command: 'tool-laser' }));
    r.raw(JSON.stringify({ v: BRIDGE_PROTOCOL_VERSION, type: 'canvas-command', command: 'undo', extra: 1 }));
    r.raw(JSON.stringify({ v: BRIDGE_PROTOCOL_VERSION, type: 'init', itemId: 'c', readOnly: false, stateBase64: '', mode: 'pdf' }));
    expect(r.of('error').map(e => e.code)).toEqual(['init-failed', 'malformed-frame', 'unsupported-version', 'malformed-frame', 'malformed-frame', 'malformed-frame', 'malformed-frame']);
    expect(r.host.parts()).toBeNull();
  });

  it('a remote update before init is an apply-failed error, not a crash', () => {
    const r = rig();
    r.send({ type: 'remote-update', updateBase64: stateOf() });
    expect(r.of('error').map(e => e.code)).toEqual(['apply-failed']);
  });

  it('the toolbar commands drive the controller and the state report follows', async () => {
    const r = rig();
    openCanvas(r);
    r.send({ type: 'canvas-command', command: 'tool-rectangle' });
    await tick();
    expect(r.host.parts()!.controller.tool).toBe('rectangle');
    expect(r.of('canvas-state').at(-1)).toMatchObject({ tool: 'rectangle' });
    r.send({ type: 'canvas-command', command: 'tool-select' });
    r.send({ type: 'canvas-command', command: 'zoom-in' });
    await tick();
    expect(r.of('canvas-state').at(-1)!.zoom).toBeGreaterThan(1);
  });

  it('a read-only canvas refuses every writing command and every writing tool', async () => {
    const r = rig();
    openCanvas(r, { readOnly: true, state: stateOf(s => void s.add({ id: 'a', kind: 'shape', data: { shape: 'rectangle' }, transform: [10, 10], w: 40, h: 30 } as never)) });
    const { controller, store } = r.host.parts()!;
    for (const command of ['tool-ink', 'tool-rectangle', 'tool-text'] as const) r.send({ type: 'canvas-command', command });
    expect(controller.tool).toBe('select');
    controller.select(['a']);
    for (const command of ['delete', 'duplicate', 'undo', 'redo'] as const) r.send({ type: 'canvas-command', command });
    expect(store.size).toBe(1);
    r.send({ type: 'canvas-command', command: 'tool-hand' });
    expect(controller.tool).toBe('hand');
  });
});

describe('the update flow', () => {
  it('a local change is one merged update with the passages, acknowledged state aside; a remote update is never echoed', async () => {
    const a = rig();
    const b = rig();
    openCanvas(a);
    openCanvas(b);
    const { store } = a.host.parts()!;
    store.add({ id: 't1', kind: 'shape', data: { shape: 'rectangle' }, transform: [0, 0], w: 50, h: 50 } as never);
    store.add({ id: 't2', kind: 'shape', data: { shape: 'rectangle' }, transform: [60, 0], w: 50, h: 50 } as never);
    await tick(20);
    const updates = a.of('update');
    expect(updates).toHaveLength(1);
    expect(updates[0]!.seq).toBe(1);
    expect(updates[0]!.passages).toEqual([]);
    expect(updates[0]!.links).toEqual([]);
    const before = b.posted.length;
    b.send({ type: 'remote-update', updateBase64: updates[0]!.updateBase64 });
    await tick(20);
    expect(b.host.parts()!.store.size).toBe(2);
    expect(b.posted.filter(m => m.type === 'update')).toEqual([]);
    expect(b.posted.length).toBeGreaterThanOrEqual(before);
    // the Hub derives a canvas's passages (feed, Milestone 988): the page never reports any, however the canvas changed
    expect(b.of('derived')).toEqual([]);
  });

  it('answers a snapshot request with the whole state and no passages (the Hub derives a canvas\'s)', () => {
    const r = rig();
    openCanvas(r);
    const { store } = r.host.parts()!;
    const id = store.add({ id: 'tx', kind: 'text', transform: [0, 0], w: 120, h: 24 } as never) as unknown as string;
    const paragraph = new Y.XmlElement('paragraph');
    paragraph.insert(0, [new Y.XmlText('Buy milk')]);
    store.fragment(id)!.insert(0, [paragraph]);
    r.send({ type: 'request-snapshot' });
    const snapshot = r.of('snapshot')[0]!;
    expect(snapshot.passages).toEqual([]);
    expect(snapshot.links).toEqual([]);
    expect(canvasNoDerived()).toEqual({ passages: [], links: [] });
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Uint8Array.from(atob(snapshot.stateBase64), c => c.charCodeAt(0)));
    expect(new CanvasStore(doc).size).toBe(1);
  });

  it('set-read-only turns writing off and back on', () => {
    const r = rig();
    openCanvas(r);
    r.send({ type: 'set-read-only', readOnly: true });
    r.send({ type: 'canvas-command', command: 'tool-ink' });
    expect(r.host.parts()!.controller.tool).toBe('select');
    r.send({ type: 'set-read-only', readOnly: false });
    r.send({ type: 'canvas-command', command: 'tool-ink' });
    expect(r.host.parts()!.controller.tool).toBe('ink');
  });
});

describe('the wet layer on the canvas', () => {
  const strokeFor = (camera: { tx: number; ty: number; zoom: number }, over: Partial<Extract<ToEditorMessage, { type: 'canvas-ink-stroke' }>> = {}): Extract<ToEditorMessage, { type: 'canvas-ink-stroke' }> => ({
    type: 'canvas-ink-stroke', strokeId: 'w1', tool: 'pen', brush: 'pressure-pen', size: 2.4, startTime: 1_765_000_000_000, count: 3,
    x: [100, 130, 160], y: [100, 110, 120], t: [0, 8, 16], pressure: [0.2, 0.5, 0.4], tilt: [0, 0.1, 0.2], orientation: [0, 1, 2],
    viewLeft: 0, viewTop: 0, viewWidth: 400, viewHeight: 300, pixelRatio: 1, tx: camera.tx, ty: camera.ty, zoom: camera.zoom, ...over,
  });

  it('reports the rect while the ink tool is on and hides it when the tool changes', () => {
    const r = rig();
    openCanvas(r);
    r.frames.flush();
    expect(r.of('canvas-ink-rect')).toEqual([]); // not in ink mode: native has no wet layer, and nothing is sent until there is one to place
    r.send({ type: 'canvas-command', command: 'tool-ink' });
    r.frames.flush();
    const rect = r.of('canvas-ink-rect');
    expect(rect).toHaveLength(1);
    expect(rect[0]).toMatchObject({ visible: true, x: 0, y: 0, width: 400, height: 300, scale: 1 });
    r.send({ type: 'canvas-command', command: 'tool-select' });
    r.frames.flush();
    expect(r.of('canvas-ink-rect').at(-1)).toMatchObject({ visible: false });
  });

  it('commits one finished stroke as one ink element and one undo step, and acknowledges after the frames', async () => {
    const r = rig();
    openCanvas(r);
    r.frames.flush();
    r.send({ type: 'canvas-command', command: 'tool-ink' });
    r.frames.flush();
    const { view, store } = r.host.parts()!;
    r.send(strokeFor(view.camera));
    expect(store.list().map(e => e.kind)).toEqual(['ink']);
    expect(r.of('canvas-ink-ack')).toEqual([]); // not before the dry layer had its frames
    r.frames.flush(12);
    expect(r.of('canvas-ink-ack')).toEqual([{ type: 'canvas-ink-ack', strokeId: 'w1' }]);
    expect(r.of('canvas-ink-cancel')).toEqual([]);
    await tick(20);
    expect(r.of('update')).toHaveLength(1);
    r.send({ type: 'canvas-command', command: 'undo' });
    expect(store.size).toBe(0);
    await tick();
    expect(r.of('canvas-state').at(-1)).toMatchObject({ canUndo: false, canRedo: true });
    r.send({ type: 'canvas-command', command: 'redo' });
    expect(store.list().map(e => e.kind)).toEqual(['ink']);
  });

  it('cancels a stroke drawn against another camera (gesture), a read-only canvas, and a stroke before init', () => {
    const r = rig();
    r.send(strokeFor({ tx: 0, ty: 0, zoom: 1 }));
    expect(r.of('canvas-ink-cancel')).toEqual([{ type: 'canvas-ink-cancel', strokeId: 'w1', reason: 'missing-block' }]);
    openCanvas(r);
    r.frames.flush();
    r.send({ type: 'canvas-command', command: 'tool-ink' });
    const { view, store } = r.host.parts()!;
    r.send(strokeFor({ ...view.camera, zoom: view.camera.zoom * 2 }, { strokeId: 'w2' }));
    expect(r.of('canvas-ink-cancel').at(-1)).toEqual({ type: 'canvas-ink-cancel', strokeId: 'w2', reason: 'gesture' });
    expect(store.size).toBe(0);
    r.send({ type: 'set-read-only', readOnly: true });
    r.send(strokeFor(view.camera, { strokeId: 'w3' }));
    expect(r.of('canvas-ink-cancel').at(-1)).toMatchObject({ strokeId: 'w3', reason: 'read-only' });
    expect(store.size).toBe(0);
  });

  it('never commits the same stroke twice', () => {
    const r = rig();
    openCanvas(r);
    r.frames.flush();
    r.send({ type: 'canvas-command', command: 'tool-ink' });
    const { view, store } = r.host.parts()!;
    r.send(strokeFor(view.camera));
    r.send(strokeFor(view.camera));
    expect(store.size).toBe(1);
    expect(r.of('canvas-ink-cancel').at(-1)).toMatchObject({ strokeId: 'w1', reason: 'invalid' });
  });
});

describe('item cards', () => {
  const withCard = (): string => stateOf(s => void s.add({ id: 'c1', kind: 'card', transform: [0, 0], w: 280, h: 160, data: cardData('note-1') } as never));

  it('asks native for the preview by item id and shows the answer; a card tap opens the item', async () => {
    const r = rig();
    openCanvas(r, { state: withCard() });
    const { view, controller, cache } = r.host.parts()!;
    view.renderFrame();
    view.renderFrame();
    await tick(30);
    const request = r.of('card-preview-request');
    expect(request).toHaveLength(1);
    expect(request[0]!.itemId).toBe('note-1');
    r.send({ type: 'card-preview-response', requestId: request[0]!.requestId, itemId: 'note-1', state: 'ready', title: 'Plan', itemType: 'note', tags: ['a'], text: 'Hello' });
    await tick(10);
    expect(cache.peek('note-1')).toMatchObject({ state: 'ready', title: 'Plan', text: 'Hello' });
    controller.select(['c1']);
    controller.keyDown({ key: 'Enter', code: 'Enter', mod: false, shift: false, alt: false });
    expect(r.of('open-link')).toEqual([{ type: 'open-link', targetItemId: 'note-1' }]);
  });

  it('a card whose preview is not ready opens nothing, and an answer for another item is not taken', async () => {
    const r = rig();
    openCanvas(r, { state: withCard() });
    const { view, controller, cache } = r.host.parts()!;
    view.renderFrame();
    await tick(30);
    const request = r.of('card-preview-request')[0]!;
    controller.select(['c1']);
    controller.keyDown({ key: 'Enter', code: 'Enter', mod: false, shift: false, alt: false });
    expect(r.of('open-link')).toEqual([]);
    r.send({ type: 'card-preview-response', requestId: request.requestId, itemId: 'someone-else', state: 'ready', title: 'Secret', itemType: 'note', tags: [], text: 'nope' });
    await tick(10);
    expect(cache.peek('note-1').state).toBe('unavailable');
    expect(cache.peek('note-1').title).toBe('');
  });
});

describe('jump to an element', () => {
  it('scroll-to-block selects and reveals the element of a search hit; an unknown one is ignored', () => {
    const r = rig();
    openCanvas(r, { state: stateOf(s => void s.add({ id: 'el_1', kind: 'shape', data: { shape: 'rectangle' }, transform: [2000, 2000], w: 60, h: 40 } as never)) });
    const { controller, view } = r.host.parts()!;
    r.send({ type: 'scroll-to-block', blockId: 'missing' });
    expect(controller.selection.size).toBe(0);
    r.send({ type: 'scroll-to-block', blockId: 'el_1' });
    expect([...controller.selection.list()]).toEqual(['el_1']);
    const [sx, sy] = view.worldToScreen(2030, 2020);
    expect(sx).toBeGreaterThan(0);
    expect(sx).toBeLessThan(400);
    expect(sy).toBeGreaterThan(0);
    expect(sy).toBeLessThan(300);
  });
});

describe('convert to text on the canvas (Milestone 1110)', () => {
  const state = (): string => stateOf(store => {
    store.addInk({ id: 'ink-a', tool: 'pen', brush: 'marker', size: 3, color: 'auto', startTime: 1, points: Array.from({ length: 12 }, (_, i) => ({ x: 20 + i * 4, y: 40, t: i * 6, pressure: 0.5, tilt: 0, orientation: 0 })) });
  });

  it('asks native to read the selected ink, adds a text element in one step, keeps the ink and says so', async () => {
    const r = rig();
    openCanvas(r, { state: state() });
    const parts = r.host.parts()!;
    parts.controller.select(['ink-a']);
    r.send({ type: 'canvas-command', command: 'convert-to-text' });
    await tick();
    expect(r.of('recognizer-status-request')).toHaveLength(1);
    r.send({ type: 'recognizer-status', state: 'ready' });
    await tick();
    const request = r.of('recognize-request')[0]!;
    r.send({ type: 'recognize-result', requestId: request.requestId, lines: [{ text: 'hello', strokeIds: ['ink-a'] }] });
    await tick();
    expect(r.of('notice').map(n => n.message)).toEqual(['Converted the ink to text. The ink was kept.']);
    expect(parts.store.ids().map(id => parts.store.get(id)!.kind).sort()).toEqual(['ink', 'text']);
    parts.history.undo();
    expect(parts.store.ids()).toEqual(['ink-a']);
  });

  it('does nothing on a read-only canvas', async () => {
    const r = rig();
    openCanvas(r, { state: state(), readOnly: true });
    r.host.parts()!.controller.select(['ink-a']);
    r.send({ type: 'canvas-command', command: 'convert-to-text' });
    await tick();
    expect(r.of('recognizer-status-request')).toHaveLength(0);
  });
});

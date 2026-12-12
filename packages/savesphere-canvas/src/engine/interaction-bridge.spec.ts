// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CanvasHistory } from '../interaction/history.js';
import { InteractionController } from '../interaction/controller.js';
import { shape } from '../__fixtures__/scene.js';
import { CanvasStore } from '../store.js';
import { FakeSurface, RecordingContext, fakePathFactory } from './__fixtures__/recording-context.js';
import { CanvasView } from './canvas-view.js';
import { attachInteraction, createInteractionHost, toInteractionPointer } from './interaction-bridge.js';

let contexts: Map<HTMLCanvasElement, RecordingContext>;
beforeEach(() => {
  contexts = new Map();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    let c = contexts.get(this);
    if (!c) contexts.set(this, (c = new RecordingContext()));
    return c as unknown as CanvasRenderingContext2D;
  } as never);
});
afterEach(() => vi.restoreAllMocks());

function rig(opt: { writable?: boolean } = {}) {
  const store = new CanvasStore();
  store.addMany([shape('a', 100, 100, { style: { stroke: 'fg', fill: 'surface', sw: 0 } }), shape('b', 300, 100, { style: { stroke: 'fg', fill: 'surface', sw: 0 } })]);
  const frames: ((t: number) => void)[] = [];
  const view = new CanvasView({
    store,
    colors: () => ({ fg: 'red', muted: 'gray', accent: 'blue', bg: 'black', surface: 'green', border: 'orange' }),
    surfaces: (w, h) => new FakeSurface(w, h),
    paths: fakePathFactory,
    ports: { requestFrame: (cb) => frames.push(cb), cancelFrame: () => undefined, now: () => 0, devicePixelRatio: () => 1, prefersReducedMotion: () => false, observeResize: () => () => undefined },
  });
  const host = document.createElement('div');
  document.body.appendChild(host);
  view.mount(host);
  view.resize(800, 600, 1);
  const history = new CanvasHistory(store);
  const controller = new InteractionController({ host: createInteractionHost(view), history, newId: () => 'new', canWrite: () => opt.writable !== false });
  const detach = attachInteraction(view, controller);
  const root = view.element!;
  const pointer = (type: string, x: number, y: number, init: Record<string, unknown> = {}, id = 1, pointerType = 'mouse'): Event => {
    const e = new MouseEvent(type, { clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1, bubbles: true, cancelable: true, ...init });
    Object.defineProperties(e, { pointerId: { value: id }, pointerType: { value: pointerType } });
    root.dispatchEvent(e);
    return e;
  };
  const key = (k: string, init: KeyboardEventInit = {}, target: HTMLElement = root): KeyboardEvent => {
    const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(e);
    return e;
  };
  const render = (): void => {
    for (let i = 0; i < 3; i++) for (const cb of frames.splice(0)) cb(16);
    view.renderFrame();
  };
  return { store, view, history, controller, detach, root, pointer, key, render, contexts: () => Array.from(root.querySelectorAll('canvas')).map((c) => contexts.get(c)!) };
}

describe('the interaction host', () => {
  it('maps the camera, the transient layer and the cursor onto the view', () => {
    const r = rig();
    const host = createInteractionHost(r.view);
    host.panBy(10, 5);
    expect(r.view.camera).toMatchObject({ tx: 10, ty: 5 });
    expect(host.screenToWorld(110, 105)).toEqual([100, 100]);
    expect(host.zoom()).toBe(1);
    host.zoomStep(2);
    expect(r.view.camera.zoom).toBe(2);
    host.zoomActual();
    expect(r.view.camera.zoom).toBe(1);
    host.beginTransient(['a']);
    expect(r.view.transientActive).toBe(true);
    host.endTransient();
    host.setCursor('crosshair');
    expect(r.root.style.cursor).toBe('crosshair');
    host.setCursor('default');
    expect(r.root.style.cursor).toBe('');
  });

  it('converts a sample, defaulting the modifiers to off', () => {
    expect(toInteractionPointer({ type: 'down', id: 3, kind: 'pen', x: 1, y: 2, button: 0, buttons: 1, time: 5 })).toMatchObject({ shift: false, mod: false, alt: false, id: 3, kind: 'pen' });
    const detail = { isPrimary: true, pressure: 0.7, tiltX: 1, tiltY: 2, twist: 0, coalesced: () => [], predicted: () => [] };
    expect(toInteractionPointer({ type: 'move', id: 3, kind: 'pen', x: 1, y: 2, button: 0, buttons: 1, time: 5, detail }).detail).toBe(detail);
    expect('detail' in toInteractionPointer({ type: 'move', id: 3, kind: 'mouse', x: 1, y: 2, button: 0, buttons: 1, time: 5 })).toBe(false);
  });
});

describe('input routed to the controller', () => {
  it('a click selects, a drag moves in one step, and the overlay shows the selection', () => {
    const r = rig();
    r.pointer('pointerdown', 130, 120);
    r.pointer('pointerup', 130, 120);
    expect(r.controller.selection.list()).toEqual(['a']);
    r.render();
    expect(r.contexts()[1]!.of('stroke').length).toBeGreaterThan(0);
    r.pointer('pointerdown', 130, 120);
    r.pointer('pointermove', 160, 150);
    r.pointer('pointermove', 230, 220);
    r.pointer('pointerup', 230, 220);
    expect(r.store.get('a')!.transform![4]).toBe(200);
    expect(r.history.undoDepth).toBe(1);
  });

  it('takes shift from the event', () => {
    const r = rig();
    r.pointer('pointerdown', 130, 120);
    r.pointer('pointerup', 130, 120);
    r.pointer('pointerdown', 330, 120, { shiftKey: true });
    r.pointer('pointerup', 330, 120, { shiftKey: true });
    expect(r.controller.selection.list()).toEqual(['a', 'b']);
  });

  it('space plus drag pans and the controller never sees it', () => {
    const r = rig();
    r.key(' ', { code: 'Space' });
    r.pointer('pointerdown', 130, 120);
    r.pointer('pointermove', 180, 150);
    r.pointer('pointerup', 180, 150);
    expect(r.view.camera).toMatchObject({ tx: 50, ty: 30 });
    expect(r.controller.selection.size).toBe(0);
    expect(r.history.undoDepth).toBe(0);
  });

  it('a second finger turns a one-finger gesture into a pinch and abandons it', () => {
    const r = rig();
    r.pointer('pointerdown', 130, 120, {}, 1, 'touch');
    r.pointer('pointermove', 160, 150, {}, 1, 'touch');
    r.pointer('pointermove', 190, 180, {}, 1, 'touch');
    expect(r.controller.gestureActive).toBe(true);
    expect(r.view.transientActive).toBe(true);
    r.pointer('pointerdown', 500, 400, {}, 2, 'touch');
    expect(r.controller.gestureActive).toBe(false);
    r.render(); // the dragged element settles back into the tiles
    expect(r.view.transientActive).toBe(false);
    r.pointer('pointerup', 500, 400, {}, 2, 'touch');
    r.pointer('pointerup', 190, 180, {}, 1, 'touch');
    expect(r.store.get('a')!.transform![4]).toBe(100); // nothing was written
    expect(r.history.undoDepth).toBe(0);
  });

  it('a pen draws and selects like a mouse and does not pan the view', () => {
    const r = rig();
    r.pointer('pointerdown', 130, 120, {}, 1, 'pen');
    r.pointer('pointermove', 200, 200, {}, 1, 'pen');
    r.pointer('pointerup', 200, 200, {}, 1, 'pen');
    expect(r.view.camera).toMatchObject({ tx: 0, ty: 0 });
    expect(r.store.get('a')!.transform![4]).toBe(170);
  });

  it('keys reach the controller and are prevented when taken', () => {
    const r = rig();
    r.controller.selection.set(['a']);
    const e = r.key('Delete');
    expect(e.defaultPrevented).toBe(true);
    expect(r.store.has('a')).toBe(false);
    const z = r.key('z', { ctrlKey: true });
    expect(z.defaultPrevented).toBe(true);
    expect(r.store.has('a')).toBe(true);
    expect(r.key('q').defaultPrevented).toBe(false);
  });

  it('keys typed into a field or an editor inside the view are not the canvas\'s', () => {
    const r = rig();
    r.controller.selection.set(['a']);
    const input = document.createElement('input');
    r.root.appendChild(input);
    const editor = document.createElement('div');
    editor.setAttribute('contenteditable', 'true');
    r.root.appendChild(editor);
    for (const target of [input, editor]) {
      expect(r.key('Delete', {}, target).defaultPrevented).toBe(false);
      expect(r.key(' ', { code: 'Space' }, target).defaultPrevented).toBe(false);
    }
    expect(r.store.has('a')).toBe(true);
    // and a pointer press inside the editor does not start a canvas gesture
    const down = new MouseEvent('pointerdown', { clientX: 130, clientY: 120, bubbles: true, cancelable: true, buttons: 1 });
    Object.defineProperties(down, { pointerId: { value: 1 }, pointerType: { value: 'mouse' } });
    editor.dispatchEvent(down);
    expect(r.controller.gestureActive).toBe(false);
  });

  it('detaching hands the view back to pan and zoom', () => {
    const r = rig();
    r.detach();
    r.pointer('pointerdown', 130, 120);
    r.pointer('pointerup', 130, 120);
    expect(r.controller.selection.size).toBe(0);
    expect(r.key('Delete').defaultPrevented).toBe(false);
  });

  it('a read-only canvas lets one finger pan once the toggle says so', () => {
    const r = rig({ writable: false });
    r.view.setOneFingerPan(true);
    r.pointer('pointerdown', 600, 500, {}, 1, 'touch');
    r.pointer('pointermove', 650, 530, {}, 1, 'touch');
    r.pointer('pointerup', 650, 530, {}, 1, 'touch');
    expect(r.view.camera).toMatchObject({ tx: 50, ty: 30 });
    r.view.setOneFingerPan(false);
    r.pointer('pointerdown', 600, 500, {}, 1, 'touch');
    r.pointer('pointermove', 650, 530, {}, 1, 'touch');
    expect(r.view.camera).toMatchObject({ tx: 50, ty: 30 });
  });
});

describe('reveal', () => {
  it('leaves a visible element alone, and scrolls one out of view just into it', () => {
    const r = rig();
    r.view.reveal({ x0: 100, y0: 100, x1: 180, y1: 160 });
    expect(r.view.camera).toMatchObject({ tx: 0, ty: 0 });
    r.view.reveal({ x0: 1000, y0: 100, x1: 1080, y1: 160 });
    const [x] = r.view.worldToScreen(1080, 0);
    expect(x).toBe(800 - 48);
    r.view.reveal({ x0: -500, y0: 100, x1: -420, y1: 160 });
    expect(r.view.worldToScreen(-500, 0)[0]).toBe(48);
    r.view.reveal({ x0: 0, y0: 2000, x1: 80, y1: 2060 });
    expect(r.view.worldToScreen(0, 2060)[1]).toBe(600 - 48);
  });

  it('shows the start of an element larger than the view', () => {
    const r = rig();
    r.view.reveal({ x0: 3000, y0: 0, x1: 9000, y1: 40 });
    expect(r.view.worldToScreen(3000, 0)[0]).toBe(48);
  });
});

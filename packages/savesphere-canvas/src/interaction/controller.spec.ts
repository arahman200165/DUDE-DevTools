import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import { CANVAS_LIMITS } from '../constants.js';
import { CanvasStore } from '../store.js';
import type { ElementInit } from '../types.js';
import { connector, frame, ink, shape } from '../__fixtures__/scene.js';
import { rig, type Rig } from './__fixtures__/fake-host.js';
import { decompose } from '../geometry.js';
import type { CanvasTool, ToolHost } from './types.js';

/** A shape with a fill, so a click inside it hits. 80 by 60 at (x, y). */
const box = (id: string, x: number, y: number, extra: Partial<ElementInit> = {}): ElementInit => shape(id, x, y, { style: { stroke: 'fg', fill: 'surface', sw: 0 }, ...extra });
const pos = (r: Rig, id: string): number[] => {
  const t = r.store.get(id)!.transform;
  return t ? [t[4], t[5]] : [0, 0];
};
const scene = (store: CanvasStore): void => {
  store.addMany([box('a', 100, 100), box('b', 300, 100), box('c', 100, 300)]);
};

describe('selecting', () => {
  it('a click selects the element under it, a click on empty space clears, shift adds and removes', () => {
    const r = rig(scene);
    r.click(130, 120);
    expect(r.ctl.selection.list()).toEqual(['a']);
    r.click(330, 120, { shift: true });
    expect(r.ctl.selection.list()).toEqual(['a', 'b']);
    r.click(130, 120, { shift: true });
    expect(r.ctl.selection.list()).toEqual(['b']);
    r.click(700, 700);
    expect(r.ctl.selection.size).toBe(0);
    expect(r.history.undoDepth).toBe(0); // selecting writes nothing
    expect(r.events.filter((e) => e.type === 'selection')).toHaveLength(4);
  });

  it('a click on one element of a group keeps the group for a drag, and narrows it on release without a drag', () => {
    const r = rig(scene);
    r.ctl.selection.set(['a', 'b']);
    r.click(130, 120);
    expect(r.ctl.selection.list()).toEqual(['a']);
  });

  it('a marquee from left to right takes what it contains, from right to left what it touches', () => {
    const r = rig(scene);
    r.drag([50, 50], [200, 200]);
    expect(r.ctl.selection.list()).toEqual(['a']); // contains a (100..180 by 100..160)
    const r2 = rig(scene);
    r2.drag([50, 50], [150, 200]);
    expect(r2.ctl.selection.list()).toEqual([]); // only touches a, and a left-to-right marquee needs to contain
    const r3 = rig(scene);
    r3.drag([350, 250], [150, 50]); // right to left, touches a (100..180) and b (300..380)
    expect(r3.ctl.selection.list().sort()).toEqual(['a', 'b']);
  });

  it('shift keeps the selection and adds the marquee; the selection shows while dragging', () => {
    const r = rig(scene);
    r.ctl.selection.set(['c']);
    r.at('down', 50, 50, { shift: true });
    r.at('move', 120, 120, { shift: true });
    r.at('move', 260, 200, { shift: true });
    expect(r.ctl.overlayModel().marquee).toBeDefined();
    r.at('up', 260, 200, { shift: true });
    expect(r.ctl.selection.list().sort()).toEqual(['a', 'c']);
    expect(r.ctl.overlayModel().marquee).toBeUndefined();
  });

  it('select all, select within a frame, escape', () => {
    const r = rig((s) => {
      scene(s);
      s.addMany([frame('f', 500, 0, 300, 300), box('in', 520, 40, { parent: 'f' })]);
    });
    r.ctl.run({ type: 'select-all' });
    expect(r.ctl.selection.size).toBe(5);
    r.ctl.selection.set(['f']);
    r.ctl.run({ type: 'select-within-frame' });
    expect(r.ctl.selection.list()).toEqual(['in']);
    r.ctl.run({ type: 'deselect' });
    expect(r.ctl.selection.size).toBe(0);
  });
});

describe('dragging', () => {
  it('previews on the transient layer, writes nothing until the drop, then commits ONCE and ends the transient layer', () => {
    const r = rig(scene);
    r.at('down', 130, 120);
    r.at('move', 150, 130);
    expect(r.host.log).toEqual(['begin:a']);
    const before = r.store.revision;
    r.at('move', 200, 160);
    r.at('move', 230, 180);
    expect(r.store.revision).toBe(before); // nothing written during the drag
    expect(pos(r, 'a')).toEqual([100, 100]);
    expect(r.host.transientMatrices.length).toBeGreaterThanOrEqual(3);
    r.at('up', 230, 180);
    expect(pos(r, 'a')).toEqual([200, 160]);
    expect(r.host.log).toEqual(['begin:a', 'end']);
    // the commit came first: when the transient layer ended the store already held the new place
    expect(r.host.atEnd[0]!.positions.a).toEqual([200, 160]);
    expect(r.history.undoDepth).toBe(1);
  });

  it('writes the drop as one Yjs transaction for the whole selection', () => {
    const r = rig(scene);
    r.ctl.selection.set(['a', 'b', 'c']);
    const updates: Uint8Array[] = [];
    r.store.doc.on('update', (u: Uint8Array) => updates.push(u));
    r.drag([130, 120], [180, 150]);
    expect(updates).toHaveLength(1);
    expect(pos(r, 'b')).toEqual([350, 130]);
    expect(pos(r, 'c')).toEqual([150, 330]);
    r.history.undo();
    expect([pos(r, 'a'), pos(r, 'b'), pos(r, 'c')]).toEqual([
      [100, 100],
      [300, 100],
      [100, 300],
    ]);
  });

  it('is one undo step however long the drag, and a plain click writes nothing', () => {
    const r = rig(scene);
    r.drag([130, 120], [400, 400]);
    expect(r.history.undoDepth).toBe(1);
    const r2 = rig(scene);
    r2.click(130, 120);
    expect(r2.history.undoDepth).toBe(0);
    expect(r2.host.log).toEqual([]);
  });

  it('a press that moves less than the drag threshold is a click', () => {
    const r = rig(scene);
    r.at('down', 130, 120);
    r.at('move', 131, 121);
    r.at('up', 131, 121);
    expect(pos(r, 'a')).toEqual([100, 100]);
    expect(r.host.log).toEqual([]);
  });

  it('abandons a drag with nothing written on Escape', () => {
    const r = rig(scene);
    r.at('down', 130, 120);
    r.at('move', 200, 200);
    expect(r.host.transientActive).toBe(true);
    r.ctl.run({ type: 'deselect' });
    expect(r.host.transientActive).toBe(false);
    r.at('up', 200, 200);
    expect(pos(r, 'a')).toEqual([100, 100]);
    expect(r.history.undoDepth).toBe(0);
  });

  it('Shift keeps the move on one axis', () => {
    const r = rig(scene);
    r.drag([130, 120], [230, 150], { shift: true });
    expect(pos(r, 'a')).toEqual([200, 100]);
  });

  it('connectors follow the dragged element', () => {
    const r = rig((s) => {
      scene(s);
      s.add(connector('link', { bindA: { id: 'a' }, bindB: { id: 'b' } }));
    });
    const before = r.store.connector('link')!.a;
    r.drag([130, 120], [130, 220]);
    expect(r.store.connector('link')!.a[1]).toBeGreaterThan(before[1]);
    expect(r.store.get('link')!.bindA?.id).toBe('a'); // still bound
  });

  it('drags a frame together with its children, as one step', () => {
    const r = rig((s) => s.addMany([frame('f', 100, 100, 300, 200), box('in', 120, 140, { parent: 'f' })]));
    r.at('down', 200, 100 - 5); // the frame's border (its title strip)
    r.at('move', 230, 120);
    expect(r.host.log[0]).toBe('begin:f,in');
    r.at('move', 300, 200);
    r.at('up', 300, 200);
    expect(pos(r, 'f')).toEqual([200, 205]);
    expect(pos(r, 'in')).toEqual([220, 245]);
    expect(r.store.get('in')!.parent).toBe('f');
    expect(r.history.undoDepth).toBe(1);
  });

  it('dropping an element onto a frame reparents it, and dragging it out releases it, in the same step', () => {
    const r = rig((s) => s.addMany([frame('f', 400, 100, 300, 300), box('a', 100, 100)]));
    r.drag([130, 120], [530, 220]); // a's centre ends up inside f
    expect(r.store.get('a')!.parent).toBe('f');
    expect(r.history.undoDepth).toBe(1);
    r.drag([530, 220], [130, 120]);
    expect(r.store.get('a')!.parent).toBeUndefined();
    expect(r.history.undoDepth).toBe(2);
    r.history.undo();
    expect(r.store.get('a')!.parent).toBe('f');
  });

  it('a frame is never dropped into one of its own children', () => {
    const r = rig((s) => s.addMany([frame('outer', 0, 0, 600, 600), frame('inner', 50, 50, 200, 200, { parent: 'outer' })]));
    r.drag([100, 50 - 5], [150, 100]);
    expect(r.store.get('outer')!.parent).toBeUndefined();
    expect(r.store.get('inner')!.parent).toBe('outer');
  });

  it('snaps to another element\'s edge and shows the guide; Alt turns snapping off', () => {
    const r = rig(scene);
    // a is 100..180; drag it so its left edge lands 3 from b's left edge (300)
    r.at('down', 130, 120);
    r.at('move', 150, 120);
    r.at('move', 130 + 197, 120);
    expect(r.ctl.overlayModel().guides.length).toBeGreaterThan(0);
    r.at('up', 130 + 197, 120);
    expect(pos(r, 'a')[0]).toBe(300);
    const off = rig(scene);
    off.drag([130, 120], [130 + 197, 120], { alt: true });
    expect(pos(off, 'a')[0]).toBe(297);
  });

  it('snaps to a grid when one is set', () => {
    const r = rig(scene, { snap: { elements: false, grid: 20 } });
    r.drag([130, 120], [130 + 57, 120 + 43]);
    expect(pos(r, 'a')).toEqual([160, 140]);
  });

  it('survives a button released outside the window (a move with no button down ends the drag)', () => {
    const r = rig(scene);
    r.at('down', 130, 120);
    r.at('move', 200, 200);
    r.at('move', 210, 210, { buttons: 0 });
    expect(r.ctl.gestureActive).toBe(false);
    expect(pos(r, 'a')).toEqual([170, 180]); // dropped where the last move had it
  });

  it('a remote delete of a dragged element cancels the drag', () => {
    const r = rig(scene);
    r.at('down', 130, 120);
    r.at('move', 200, 200);
    r.store.remove(['a']);
    expect(r.ctl.gestureActive).toBe(false);
    expect(r.host.transientActive).toBe(false);
    r.at('up', 200, 200);
    expect(r.history.undoDepth).toBe(0);
  });
});

describe('handles', () => {
  it('resizes one box element by its corner: new w and h, no scale in the transform, one step', () => {
    const r = rig((s) => s.add(box('a', 100, 100)));
    r.ctl.selection.set(['a']);
    r.drag([180, 160], [280, 260]); // the south-east handle
    const el = r.store.get('a')!;
    expect(el.w).toBeCloseTo(180, 5);
    expect(el.h).toBeCloseTo(160, 5);
    expect(pos(r, 'a')).toEqual([100, 100]);
    expect(el.transform![0]).toBeCloseTo(1, 9);
    expect(r.history.undoDepth).toBe(1);
    expect(r.host.log).toEqual(['begin:a', 'end']);
    r.history.undo();
    expect(r.store.get('a')!.w).toBe(80);
  });

  it('resizing a lone frame previews the frame only and leaves its children', () => {
    const r = rig((s) => s.addMany([frame('f', 100, 100, 300, 200), box('in', 120, 140, { parent: 'f' })]));
    r.ctl.selection.set(['f']);
    r.drag([400, 300], [500, 400]);
    expect(r.host.log[0]).toBe('begin:f');
    expect(r.store.get('f')!.w).toBe(400);
    expect(pos(r, 'in')).toEqual([120, 140]);
  });

  it('scales a group by transform, about the opposite corner', () => {
    const r = rig(scene);
    r.ctl.selection.set(['a', 'b']);
    // the group spans x 100..380, y 100..160; its east handle is at (380, 130)
    r.drag([380, 130], [660, 130]);
    expect(pos(r, 'a')[0]).toBe(100);
    expect(pos(r, 'b')[0]).toBeCloseTo(100 + (300 - 100) * 2, 5);
    expect(decompose(r.store.get('b')!.transform!).scaleX).toBeCloseTo(2, 5);
    expect(r.history.undoDepth).toBe(1);
  });

  it('a finger reaches a handle a mouse would miss', () => {
    const touch = rig((s) => s.add(box('a', 100, 100)));
    touch.ctl.selection.set(['a']);
    touch.at('down', 180 + 16, 160 + 16, { kind: 'touch' });
    expect(touch.ctl.gestureActive).toBe(true);
    touch.at('move', 220, 220, { kind: 'touch' });
    touch.at('up', 220, 220, { kind: 'touch' });
    expect(touch.store.get('a')!.w).toBeGreaterThan(80);
    const mouse = rig((s) => s.add(box('a', 100, 100)));
    mouse.ctl.selection.set(['a']);
    mouse.at('down', 180 + 16, 160 + 16);
    mouse.at('move', 240, 240);
    mouse.at('up', 240, 240);
    expect(mouse.store.get('a')!.w).toBe(80); // missed the handle: it was a marquee on empty space
  });

  it('rotates with the rotation handle, and Shift snaps to 15 degrees', () => {
    const r = rig((s) => s.add(box('a', 100, 100)));
    r.ctl.selection.set(['a']);
    // the box centre is (140, 130); the rotation handle is 24 px above the top edge, at (140, 76)
    r.at('down', 140, 76);
    r.at('move', 200, 100);
    r.at('move', 230, 130, { shift: true });
    r.at('up', 230, 130, { shift: true });
    const angle = decompose(r.store.get('a')!.transform!).rotation;
    expect(angle).toBeCloseTo(Math.PI / 2, 5);
    expect(r.history.undoDepth).toBe(1);
    // the box keeps its size and its centre
    expect(r.store.get('a')!.w).toBe(80);
    const b = r.ctl.overlayModel().frame!.box;
    expect(b.cx).toBeCloseTo(140, 5);
    expect(b.cy).toBeCloseTo(130, 5);
    expect(b.angle).toBeCloseTo(Math.PI / 2, 5);
  });

  it('draws the handle box live while dragging, and none on a read-only canvas', () => {
    const r = rig((s) => s.add(box('a', 100, 100)));
    r.ctl.selection.set(['a']);
    expect(r.ctl.overlayModel().frame!.handles.map((h) => h.id)).toContain('rotate');
    r.at('down', 180, 160);
    r.at('move', 230, 200);
    expect(r.ctl.overlayModel().frame!.box.w).toBeGreaterThan(80);
    r.at('up', 230, 200);
    let writable = false;
    const ro = rig((s) => s.add(box('a', 100, 100)), { canWrite: () => writable });
    ro.ctl.selection.set(['a']);
    expect(ro.ctl.overlayModel().frame!.handles).toEqual([]);
    writable = true;
    expect(ro.ctl.overlayModel().frame!.handles.length).toBeGreaterThan(0);
  });
});

describe('the tools', () => {
  it('a shape tool draws a shape with the current style, selects it and goes back to Select', () => {
    const r = rig();
    r.ctl.setStyle({ stroke: 'accent', fill: 'surface', sw: 4 });
    r.ctl.setTool('ellipse');
    r.drag([100, 100], [300, 250]);
    const el = r.store.get('new1')!;
    expect(el.kind).toBe('shape');
    expect((el.data as { shape: string }).shape).toBe('ellipse');
    expect([el.w, el.h]).toEqual([200, 150]);
    expect(el.style).toEqual({ stroke: 'accent', fill: 'surface', sw: 4 });
    expect(r.ctl.selection.list()).toEqual(['new1']);
    expect(r.ctl.tool).toBe('select');
    expect(r.history.undoDepth).toBe(1);
  });

  it('shows the rubber band while dragging', () => {
    const r = rig();
    r.ctl.setTool('rectangle');
    r.at('down', 100, 100);
    r.at('move', 200, 180);
    expect(r.ctl.overlayModel().draft).toMatchObject({ kind: 'box', shape: 'rectangle', from: [100, 100], to: [200, 180] });
    r.at('up', 200, 180);
    expect(r.ctl.overlayModel().draft).toBeUndefined();
  });

  it('a click with a shape tool places the default size; every shape kind works', () => {
    for (const tool of ['rectangle', 'ellipse', 'diamond', 'triangle', 'line', 'frame'] as const) {
      const r = rig();
      r.ctl.setTool(tool);
      r.click(300, 300);
      const el = r.store.get('new1')!;
      expect(el.kind, tool).toBe(tool === 'frame' ? 'frame' : 'shape');
      expect(el.w).toBeGreaterThan(0);
    }
  });

  it('a line drawn up and to the left keeps its ends where they were drawn', () => {
    const r = rig();
    r.ctl.setTool('line');
    r.drag([300, 300], [100, 150]);
    const b = r.store.bounds('new1')!;
    expect(b.x0).toBeLessThan(110);
    expect(b.y1).toBeGreaterThan(290);
    expect(r.store.get('new1')!.style).toEqual({ stroke: 'fg', sw: 2 }); // a line has no fill
  });

  it('a shape drawn inside a frame becomes its child; a frame can nest', () => {
    const r = rig((s) => s.add(frame('f', 0, 0, 800, 800)));
    r.ctl.setTool('rectangle');
    r.drag([100, 100], [200, 200]);
    expect(r.store.get('new1')!.parent).toBe('f');
    r.ctl.setTool('frame');
    r.drag([300, 300], [500, 500]);
    expect(r.store.get('new2')!.parent).toBe('f');
  });

  it('the connector tool binds both ends when it starts and ends on elements', () => {
    const r = rig(scene);
    r.ctl.setTool('connector');
    r.drag([130, 120], [330, 120]);
    const c = r.store.get('new1')!;
    expect(c.kind).toBe('connector');
    expect(c.bindA?.id).toBe('a');
    expect(c.bindB?.id).toBe('b');
    expect(r.history.undoDepth).toBe(1);
  });

  it('shows the target the connector would attach to while dragging', () => {
    const r = rig(scene);
    r.ctl.setTool('connector');
    r.at('down', 130, 120);
    r.at('move', 330, 120);
    const d = r.ctl.overlayModel().draft!;
    expect(d.kind).toBe('connector');
    expect(d.fromTarget).toBeDefined();
    expect(d.toTarget).toBeDefined();
    r.at('up', 330, 120);
  });

  it('leaves the end free when it ends in empty space or starts in it, and a click makes none', () => {
    const r = rig(scene);
    r.ctl.setTool('connector');
    r.drag([130, 120], [600, 600]);
    const c = r.store.get('new1')!;
    expect(c.bindA?.id).toBe('a');
    expect(c.bindB).toBeUndefined();
    expect(c.pointB).toEqual([600, 600]);
    r.ctl.setTool('connector');
    r.drag([700, 700], [330, 120]);
    const c2 = r.store.get('new2')!;
    expect(c2.bindA).toBeUndefined();
    expect(c2.bindB?.id).toBe('b');
    r.ctl.setTool('connector');
    r.click(130, 120);
    expect(r.store.has('new3')).toBe(false);
  });

  it('the text tool creates a text element inside the frame under the click and asks to edit it', () => {
    const r = rig((s) => s.add(frame('f', 0, 0, 800, 800)));
    r.ctl.setTool('text');
    r.click(200, 200);
    const el = r.store.get('new1')!;
    expect(el.kind).toBe('text');
    expect(el.parent).toBe('f');
    expect(r.events).toContainEqual({ type: 'edit', id: 'new1', created: true });
    expect(r.ctl.tool).toBe('select');
  });

  it('an empty new text element is not kept: its creation is undone and forgotten', () => {
    const r = rig();
    r.ctl.setTool('text');
    r.click(200, 200);
    expect(r.history.undoDepth).toBe(1);
    expect(r.ctl.finishTextEdit('new1', true)).toBe(true);
    expect(r.store.has('new1')).toBe(false);
    expect(r.history.canUndo).toBe(false);
    expect(r.history.canRedo).toBe(false);
  });

  it('a text element with content is kept; an existing one that was emptied is deleted as an undoable step', () => {
    const r = rig();
    r.ctl.setTool('text');
    r.click(200, 200);
    r.store.setText('new1', 'hello');
    expect(r.ctl.finishTextEdit('new1', true)).toBe(false);
    expect(r.store.has('new1')).toBe(true);
    r.store.setText('new1', '');
    expect(r.ctl.finishTextEdit('new1', false)).toBe(true);
    expect(r.store.has('new1')).toBe(false);
    r.history.undo();
    expect(r.store.has('new1')).toBe(true);
  });

  it('double click on a text element edits it', () => {
    const r = rig((s) => s.add({ id: 't', kind: 'text', transform: [100, 100], w: 200, h: 40, text: 'hi' }));
    r.click(150, 120);
    r.click(150, 120);
    expect(r.events).toContainEqual({ type: 'edit', id: 't', created: false });
    expect(r.ctl.selection.list()).toEqual(['t']);
  });

  it('the hand tool pans and nothing else; Escape returns to Select', () => {
    const r = rig(scene);
    r.ctl.setTool('hand');
    r.drag([200, 200], [260, 230]);
    expect(r.host.pans.reduce((s, p) => s + p[0], 0)).toBe(60);
    expect(r.history.undoDepth).toBe(0);
    r.ctl.run({ type: 'deselect' });
    expect(r.ctl.tool).toBe('select');
  });

  it('a tool is an extension point: a registered tool owns its gesture', () => {
    const r = rig();
    const calls: string[] = [];
    const pen: CanvasTool = {
      id: 'ink',
      cursor: 'crosshair',
      writes: true,
      pointerDown: (_h: ToolHost, p) => (calls.push(`down:${p.x}`), true),
      pointerMove: (_h, p) => void calls.push(`move:${p.x}`),
      pointerUp: (_h, p) => void calls.push(`up:${p.x}`),
      cancel: () => void calls.push('cancel'),
    };
    r.ctl.registerTool(pen);
    r.ctl.setTool('ink');
    expect(r.ctl.tool).toBe('ink');
    r.at('down', 10, 10, { kind: 'pen' });
    r.at('move', 20, 10, { kind: 'pen' });
    r.at('up', 30, 10, { kind: 'pen' });
    expect(calls).toEqual(['down:10', 'move:20', 'up:30']);
    expect(r.ctl.toolIds()).toContain('ink');
    r.at('down', 10, 10, { kind: 'pen' });
    r.ctl.cancelGesture();
    expect(calls.at(-1)).toBe('cancel');
  });

  it('a pen drags and selects like a mouse and never pans (the hand tool is the only panner)', () => {
    const r = rig(scene);
    r.drag([130, 120], [230, 220], { kind: 'pen' });
    expect(pos(r, 'a')).toEqual([200, 200]);
    expect(r.host.pans).toEqual([]);
  });

  it('a finger on empty space pans; on an element it selects and drags', () => {
    const r = rig(scene);
    r.drag([600, 600], [650, 640], { kind: 'touch' });
    expect(r.host.pans.length).toBeGreaterThan(0);
    expect(r.ctl.selection.size).toBe(0);
    const r2 = rig(scene);
    r2.drag([130, 120], [230, 220], { kind: 'touch' });
    expect(pos(r2, 'a')).toEqual([200, 200]);
    expect(r2.host.pans).toEqual([]);
  });
});

describe('the keyboard', () => {
  const key = (r: Rig, k: string, over: { mod?: boolean; shift?: boolean } = {}): boolean => r.ctl.keyDown({ key: k, mod: false, shift: false, alt: false, ...over });

  it('arrows nudge the selection by 1 or 10, each press one undo step', () => {
    const r = rig(scene);
    r.ctl.selection.set(['a']);
    expect(key(r, 'ArrowRight')).toBe(true);
    expect(pos(r, 'a')).toEqual([101, 100]);
    key(r, 'ArrowDown', { shift: true });
    expect(pos(r, 'a')).toEqual([101, 110]);
    expect(r.history.undoDepth).toBe(2);
    expect(key(r, 'z', { mod: true })).toBe(true);
    expect(pos(r, 'a')).toEqual([101, 100]);
    expect(key(r, 'z', { mod: true, shift: true })).toBe(true);
    expect(pos(r, 'a')).toEqual([101, 110]);
    key(r, 'z', { mod: true });
    key(r, 'y', { mod: true });
    expect(pos(r, 'a')).toEqual([101, 110]);
  });

  it('delete removes the selection as one step and undo brings it back', () => {
    const r = rig(scene);
    r.ctl.selection.set(['a', 'b']);
    key(r, 'Delete');
    expect(r.store.has('a') || r.store.has('b')).toBe(false);
    expect(r.ctl.selection.size).toBe(0);
    expect(r.history.undoDepth).toBe(1);
    key(r, 'z', { mod: true });
    expect(r.store.has('a') && r.store.has('b')).toBe(true);
  });

  it('duplicate adds copies with new IDs, offset, and selects them', () => {
    const r = rig(scene);
    r.ctl.selection.set(['a']);
    key(r, 'd', { mod: true });
    expect(r.store.size).toBe(4);
    expect(r.ctl.selection.list()).toEqual(['new1']);
    expect(pos(r, 'new1')).toEqual([116, 116]);
    expect(r.history.undoDepth).toBe(1);
    // the copy is above the original
    expect(r.store.list().at(-1)!.id).toBe('new1');
  });

  it('z order keys and the toolbar action reorder as one step', () => {
    const r = rig(scene);
    r.ctl.selection.set(['a']);
    key(r, ']', { mod: true });
    expect(r.store.list().at(-1)!.id).toBe('a');
    key(r, '[', { mod: true });
    expect(r.store.list()[0]!.id).toBe('a');
    key(r, ']');
    expect(r.store.list()[1]!.id).toBe('a');
    expect(r.history.undoDepth).toBe(3);
  });

  it('Enter edits a lone text element; Tab moves through the elements in z order and announces each', () => {
    const r = rig((s) => s.addMany([box('a', 100, 100), { id: 't', kind: 'text', transform: [300, 300], w: 100, h: 30, text: 'note' }, box('c', 500, 500)]));
    expect(key(r, 'Tab')).toBe(true);
    expect(r.ctl.selection.list()).toEqual(['a']);
    expect(key(r, 'Tab')).toBe(true);
    expect(r.ctl.selection.list()).toEqual(['t']);
    expect(r.events).toContainEqual({ type: 'announce', text: 'Text: note, 2 of 3' });
    expect(r.host.revealed.length).toBe(2);
    expect(key(r, 'Enter')).toBe(true);
    expect(r.events).toContainEqual({ type: 'edit', id: 't', created: false });
    key(r, 'Tab');
    expect(key(r, 'Tab')).toBe(false); // past the last: Tab leaves the canvas
    expect(key(r, 'Tab', { shift: true })).toBe(true);
    expect(r.ctl.selection.list()).toEqual(['t']);
    r.ctl.selection.set(['a']);
    expect(key(r, 'Tab', { shift: true })).toBe(false);
  });

  it('every element is reachable by Tab alone', () => {
    const r = rig((s) => {
      const inits = Array.from({ length: 40 }, (_, i) => box(`e${i}`, i * 100, 0));
      s.addMany(inits);
    });
    const seen: string[] = [];
    for (let i = 0; i < 50 && key(r, 'Tab'); i++) seen.push(r.ctl.selection.primary!);
    expect(new Set(seen).size).toBe(40);
    expect(r.ctl.accessibleList(10).items.length).toBe(10);
  });

  it('zoom keys and tool keys', () => {
    const r = rig(scene);
    key(r, '+');
    key(r, '-');
    key(r, '0');
    key(r, '1');
    expect(r.host.log).toEqual(['zoomStep:1.25', 'zoomStep:0.80', 'fit', 'zoomActual']);
    key(r, 'r');
    expect(r.ctl.tool).toBe('rectangle');
    key(r, 'Escape');
    expect(r.ctl.tool).toBe('select');
    key(r, '?');
    expect(r.events).toContainEqual({ type: 'help' });
  });

  it('while a text element is edited the canvas takes no key but Escape', () => {
    const r = rig(scene);
    r.ctl.selection.set(['a']);
    r.ctl.setEditing('a');
    expect(key(r, 'Delete')).toBe(false);
    expect(key(r, 'z', { mod: true })).toBe(false);
    expect(key(r, 'Escape')).toBe(true);
  });

  it('a read-only canvas lets you look, select and move around, and nothing else', () => {
    const r = rig(scene, { canWrite: () => false });
    r.click(130, 120);
    expect(r.ctl.selection.list()).toEqual(['a']);
    r.drag([130, 120], [230, 220]);
    expect(pos(r, 'a')).toEqual([100, 100]);
    for (const k of ['Delete', 'ArrowRight']) expect(key(r, k)).toBe(false);
    expect(key(r, 'd', { mod: true })).toBe(false);
    expect(key(r, 'z', { mod: true })).toBe(false);
    expect(key(r, 'Tab')).toBe(true);
    expect(key(r, '+')).toBe(true);
    key(r, 'r');
    expect(r.ctl.tool).toBe('select');
    r.ctl.setTool('rectangle');
    expect(r.ctl.tool).toBe('select');
    // a finger on a read-only canvas is left to the view, which pans with one finger
    expect(r.at('down', 130, 120, { kind: 'touch' })).toBe(false);
    r.ctl.setTool('hand');
    expect(r.ctl.tool).toBe('hand');
    expect(r.ctl.paste('{}')).toBe(false);
    expect(r.ctl.deleteSelection()).toEqual([]);
    expect(r.history.undoDepth).toBe(0);
  });
});

describe('copy and paste', () => {
  it('copies the selection and pastes it centred on a point, selected, as one step', () => {
    const r = rig((s) => s.addMany([box('a', 100, 100), box('b', 300, 100), connector('c', { bindA: { id: 'a' }, bindB: { id: 'b' } })]));
    r.ctl.selection.set(['a', 'b']);
    const text = r.ctl.copySelection()!;
    expect(JSON.parse(text).elements.map((e: { id: string }) => e.id)).toEqual(['a', 'b', 'c']);
    expect(r.ctl.paste(text, [1000, 1000])).toBe(true);
    expect(r.store.size).toBe(6);
    expect(r.ctl.selection.size).toBe(3);
    expect(r.history.undoDepth).toBe(1);
    const pasted = r.ctl.selection.list();
    const c = r.store.get(pasted[2]!)!;
    expect(pasted.includes(c.bindA!.id)).toBe(true);
    const b = r.host.index.boundsOf(pasted[0]!)!;
    expect(b.x0).toBeGreaterThan(800);
  });

  it('pasting the same thing at the same place again steps it by 16', () => {
    const r = rig(scene);
    r.ctl.selection.set(['a']);
    const text = r.ctl.copySelection()!;
    r.ctl.paste(text, [500, 500]);
    r.ctl.paste(text, [500, 500]);
    const [first, second] = [r.store.list().at(-2)!, r.store.list().at(-1)!];
    expect(second.transform![4] - first.transform![4]).toBe(16);
  });

  it('cut copies then deletes, and the delete is one undo step', () => {
    const r = rig(scene);
    r.ctl.selection.set(['a']);
    const text = r.ctl.cutSelection()!;
    expect(text).toContain('dude-savesphere-canvas-clipboard');
    expect(r.store.has('a')).toBe(false);
    r.history.undo();
    expect(r.store.has('a')).toBe(true);
  });

  it('puts what it pastes into the frame under the paste point', () => {
    const r = rig((s) => s.addMany([box('a', 100, 100), frame('f', 400, 0, 600, 600)]));
    r.ctl.selection.set(['a']);
    const text = r.ctl.copySelection()!;
    r.ctl.paste(text, [600, 300]);
    expect(r.store.get(r.ctl.selection.primary!)!.parent).toBe('f');
  });

  it('ignores text that is not a canvas clipboard, and says so for a damaged one', () => {
    const r = rig(scene);
    expect(r.ctl.paste('just some words')).toBe(false);
    expect(r.ctl.paste('{"a":1}')).toBe(false);
    expect(r.events.filter((e) => e.type === 'notice')).toEqual([]);
    expect(r.ctl.paste(JSON.stringify({ format: 'dude-savesphere-canvas-clipboard', version: 1, elements: [{ id: 'x', kind: 'script' }] }))).toBe(false);
    expect(r.events.filter((e) => e.type === 'notice')).toHaveLength(1);
    expect(r.store.size).toBe(3);
  });

  it('refuses a selection of more than 300 elements with a notice', () => {
    const r = rig((s) => {
      for (let i = 0; i < 400; i += 200) s.addMany(Array.from({ length: 200 }, (_, j) => box(`s${i + j}`, i + j, 0)));
    });
    r.ctl.run({ type: 'select-all' });
    expect(r.ctl.copySelection()).toBeUndefined();
    expect(r.events).toContainEqual({ type: 'notice', text: 'That is too many elements to copy or paste at once (300 at most).', limit: false });
    r.ctl.duplicate();
    expect(r.store.size).toBe(400);
  });

  it('a full canvas refuses the paste whole with the "continue in a new canvas" notice', () => {
    const r = rig((s) => {
      s.addMany([box('keep', 0, 0)]);
      for (let i = 0; i < CANVAS_LIMITS.maxElements - 1; i += 300) s.addMany(Array.from({ length: Math.min(300, CANVAS_LIMITS.maxElements - 1 - i) }, (_, j) => box(`f${i + j}`, 0, 0)));
    });
    expect(r.store.size).toBe(CANVAS_LIMITS.maxElements);
    r.ctl.selection.set(['keep']);
    const text = r.ctl.copySelection()!;
    expect(r.ctl.paste(text, [0, 0])).toBe(false);
    expect(r.store.size).toBe(CANVAS_LIMITS.maxElements);
    expect(r.events).toContainEqual({ type: 'notice', text: 'This canvas is full. Continue in a new canvas.', limit: true });
    expect(r.history.undoDepth).toBe(0);
  });

  it('pastes into a second canvas', () => {
    const a = rig(scene);
    a.ctl.selection.set(['a', 'b']);
    const text = a.ctl.copySelection()!;
    const b = rig();
    expect(b.ctl.paste(text)).toBe(true);
    expect(b.store.size).toBe(2);
  });
});

describe('style and the overlay', () => {
  it('setStyle restyles the selection in one step and is the default for the next shape', () => {
    const r = rig(scene);
    r.ctl.selection.set(['a', 'b']);
    r.ctl.setStyle({ stroke: 'accent', sw: 5 });
    expect(r.store.get('a')!.style).toMatchObject({ stroke: 'accent', sw: 5 });
    expect(r.store.get('b')!.style).toMatchObject({ stroke: 'accent', sw: 5 });
    expect(r.history.undoDepth).toBe(1);
    r.ctl.setStyle({ fill: null });
    expect(r.store.get('a')!.style!.fill).toBeNull();
    expect(r.ctl.style).toEqual({ stroke: 'accent', fill: null, sw: 5 });
    r.ctl.selection.clear();
    r.ctl.setStyle({ sw: 1 });
    expect(r.history.undoDepth).toBe(2); // no selection: nothing written
  });

  it('recolours ink with a hex stroke', () => {
    const r = rig((s) => s.add(ink('i', 1)));
    r.ctl.selection.set(['i']);
    r.ctl.setStyle({ stroke: '#ff0000' });
    expect(r.store.get('i')!.color).toBe('#ff0000');
  });

  it('describes the selection for the overlay: outlines for each element, one handle box, the focused element', () => {
    const r = rig((s) => {
      scene(s);
      s.add(connector('link', { bindA: { id: 'a' }, bindB: { id: 'b' } }));
    });
    r.ctl.selection.set(['a']);
    let m = r.ctl.overlayModel();
    expect(m.outlines).toHaveLength(1);
    expect(m.focusId).toBe('a');
    expect(m.frame!.handles).toHaveLength(9);
    r.ctl.selection.set(['a', 'b']);
    m = r.ctl.overlayModel();
    expect(m.outlines).toHaveLength(2);
    expect(m.focusId).toBeUndefined();
    r.ctl.selection.set(['link']);
    m = r.ctl.overlayModel();
    expect(m.outlines[0]).toHaveProperty('line');
    expect(m.frame!.handles).toEqual([]); // a connector alone has no handles
  });

  it('asks the renderer to redraw the overlay when the selection or the document changes', () => {
    const r = rig(scene);
    const before = r.host.overlayInvalidations;
    r.ctl.selection.set(['a']);
    expect(r.host.overlayInvalidations).toBeGreaterThan(before);
    const mid = r.host.overlayInvalidations;
    r.store.move(['a'], 5, 5);
    expect(r.host.overlayInvalidations).toBeGreaterThan(mid);
  });

  it('drops a selected element another person deleted', () => {
    const r = rig(scene);
    r.ctl.selection.set(['a', 'b']);
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(r.store.doc));
    new CanvasStore(other).remove(['a']);
    Y.applyUpdate(r.store.doc, Y.encodeStateAsUpdate(other), 'remote');
    expect(r.ctl.selection.list()).toEqual(['b']);
  });

  it('disposing stops everything', () => {
    const r = rig(scene);
    r.ctl.dispose();
    expect(r.ctl.pointer({ type: 'down', id: 1, kind: 'mouse', x: 130, y: 120, button: 0, buttons: 1, time: 1, shift: false, mod: false, alt: false })).toBe(false);
  });
});

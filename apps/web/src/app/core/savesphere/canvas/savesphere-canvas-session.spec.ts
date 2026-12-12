import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeDocHub } from '../testing/fake-doc-hub';
import { SaveSphereCanvasSession, canvasConnectionNotice } from './savesphere-canvas-session';

const sessions: SaveSphereCanvasSession[] = [];
afterEach(() => {
  for (const session of sessions.splice(0)) session.destroy();
  vi.useRealTimers();
});

describe('the canvas session', () => {
  it('opens the canvas document of the item over the document socket, and none other', () => {
    vi.useFakeTimers();
    const hub = new FakeDocHub();
    const session = new SaveSphereCanvasSession({ itemId: 'item_9', transport: hub.transport });
    sessions.push(session);
    hub.pump();
    const open = hub.connections[0]!.sent.find((s) => s.control?.type === 'open')?.control;
    expect(open).toMatchObject({ type: 'open', item: 'item_9', doc: 'canvas:item_9' });
  });

  it('gives the renderer an empty store that keeps garbage collection on', () => {
    vi.useFakeTimers();
    const session = new SaveSphereCanvasSession({ itemId: 'item_9', transport: new FakeDocHub().transport });
    sessions.push(session);
    expect(session.store.size).toBe(0);
    expect(session.doc.gc).toBe(true);
  });
});

describe('writing and the remote hold', () => {
  it('is writable once live, and a local edit reaches the Hub', () => {
    vi.useFakeTimers();
    const hub = new FakeDocHub();
    const session = new SaveSphereCanvasSession({ itemId: 'item_9', transport: hub.transport });
    sessions.push(session);
    expect(session.writable()).toBe(false);
    hub.pump();
    expect(session.writable()).toBe(true);
    session.store.add({ id: 'a', kind: 'frame', w: 10, h: 10 });
    expect(session.saveStatus().state).toBe('pending-upload');
    vi.advanceTimersByTime(200);
    hub.pump();
    expect(session.saveStatus()).toEqual({ state: 'saved-to-hub', outstanding: 0 });
    expect(hub.seq).toBe(1);
  });

  it('keeps a text element\'s remote edits out of the document while composing and applies them once afterwards', () => {
    vi.useFakeTimers();
    const hub = new FakeDocHub();
    const a = new SaveSphereCanvasSession({ itemId: 'item_9', transport: hub.transport });
    const b = new SaveSphereCanvasSession({ itemId: 'item_9', transport: hub.transport });
    sessions.push(a, b);
    hub.pump();
    a.hold.compositionStart();
    b.store.add({ id: 'from-b', kind: 'frame', w: 10, h: 10 });
    vi.advanceTimersByTime(200);
    hub.pump();
    expect(a.store.has('from-b')).toBe(false);
    expect(a.hold.pending).toBe(1);
    a.hold.compositionEnd();
    vi.advanceTimersByTime(120);
    expect(a.store.has('from-b')).toBe(true);
    expect(a.saveStatus().outstanding).toBe(0); // applied with the Hub origin, so it is not an edit of ours
  });
});

describe('what the page says about the connection', () => {
  it('says nothing while the canvas is live and something for every other state', () => {
    expect(canvasConnectionNotice('live')).toBeNull();
    for (const state of ['connecting', 'syncing', 'reconnecting', 'offline', 'unavailable', 'refused'] as const) expect(canvasConnectionNotice(state)).toEqual(expect.any(String));
    expect(canvasConnectionNotice('reconnecting')).toMatch(/out of date/);
  });
});

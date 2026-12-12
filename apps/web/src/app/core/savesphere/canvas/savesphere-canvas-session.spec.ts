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

describe('what the page says about the connection', () => {
  it('says nothing while the canvas is live and something for every other state', () => {
    expect(canvasConnectionNotice('live')).toBeNull();
    for (const state of ['connecting', 'syncing', 'reconnecting', 'offline', 'unavailable', 'refused'] as const) expect(canvasConnectionNotice(state)).toEqual(expect.any(String));
    expect(canvasConnectionNotice('reconnecting')).toMatch(/out of date/);
  });
});

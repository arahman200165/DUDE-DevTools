import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { CONTENT_FIELD, createNoteDoc } from '@dude-devtools/savesphere-doc';
import { RemoteUpdateHold } from '@dude-devtools/savesphere-canvas';
import { browserHoldClock } from './canvas/savesphere-canvas-session';
import { DOC_FLUSH_DELAY_MS, SaveSphereDocSession } from './doc-session';
import { FakeDocHub } from './testing/fake-doc-hub';

const ITEM = 'item_1';

/** A paragraph with `text` appended to the note's content fragment: one local transaction. */
function type(doc: Y.Doc, text: string): void {
  const fragment = doc.getXmlFragment(CONTENT_FIELD);
  doc.transact(() => {
    const paragraph = new Y.XmlElement('paragraph');
    const run = new Y.XmlText();
    run.insert(0, text);
    paragraph.insert(0, [run]);
    fragment.insert(fragment.length, [paragraph]);
  });
}

const textOf = (doc: Y.Doc): string => doc.getXmlFragment(CONTENT_FIELD).toString();

interface Rig {
  readonly hub: FakeDocHub;
  readonly doc: Y.Doc;
  readonly session: SaveSphereDocSession;
}

const sessions: SaveSphereDocSession[] = [];

function open(hub: FakeDocHub, doc: Y.Doc = createNoteDoc()): Rig {
  const session = new SaveSphereDocSession({ itemId: ITEM, doc, transport: hub.transport });
  sessions.push(session);
  return { hub, doc, session };
}

/** Lets the idle window pass, then delivers everything in flight. */
function settle(hub: FakeDocHub): void {
  vi.advanceTimersByTime(DOC_FLUSH_DELAY_MS + 1);
  hub.pump();
}

describe('SaveSphereDocSession', () => {
  afterEach(() => {
    for (const session of sessions.splice(0)) session.destroy();
    vi.useRealTimers();
  });

  it('opens the channel, exchanges state and goes live with the Hub state applied', () => {
    vi.useFakeTimers();
    const hub = new FakeDocHub();
    type(hub.doc, 'from the hub');
    const a = open(hub);
    expect(a.session.connection()).toBe('syncing');
    expect(a.session.writable()).toBe(false);
    hub.pump();
    expect(a.session.connection()).toBe('live');
    expect(a.session.synced()).toBe(true);
    expect(a.session.writable()).toBe(true);
    expect(a.session.lastAckedSeq()).toBe(0);
    expect(textOf(a.doc)).toBe(textOf(hub.doc));
    expect(a.session.saveStatus()).toEqual({ state: 'saved-to-hub', outstanding: 0 });
    expect(a.session.issue()).toBeNull();
  });

  it('an edit is pending upload until the Hub acknowledges it, then saved to Hub with the Hub number', () => {
    vi.useFakeTimers();
    const hub = new FakeDocHub();
    const a = open(hub);
    hub.pump();
    type(a.doc, 'hello');
    expect(a.session.saveStatus()).toEqual({ state: 'pending-upload', outstanding: 1 });
    vi.advanceTimersByTime(DOC_FLUSH_DELAY_MS + 1);
    expect(a.session.saveStatus().state).toBe('pending-upload');
    hub.pump();
    expect(a.session.saveStatus()).toEqual({ state: 'saved-to-hub', outstanding: 0 });
    expect(a.session.lastAckedSeq()).toBe(1);
    expect(textOf(hub.doc)).toBe(textOf(a.doc));
  });

  it('merges changes within the idle window into one frame and one acknowledgement', () => {
    vi.useFakeTimers();
    const hub = new FakeDocHub();
    const a = open(hub);
    hub.pump();
    const framesBefore = hub.connections[0]!.sent.filter((entry) => entry.frameBytes !== undefined).length;
    type(a.doc, 'one');
    type(a.doc, 'two');
    type(a.doc, 'three');
    expect(a.session.outstanding()).toBe(3);
    settle(hub);
    const framesAfter = hub.connections[0]!.sent.filter((entry) => entry.frameBytes !== undefined).length;
    expect(framesAfter - framesBefore).toBe(1);
    expect(hub.seq).toBe(1);
    expect(a.session.saveStatus()).toEqual({ state: 'saved-to-hub', outstanding: 0 });
  });

  it('an edit made while an upload is in flight does not read as saved when the earlier upload is acknowledged', () => {
    vi.useFakeTimers();
    const hub = new FakeDocHub();
    const a = open(hub);
    hub.pump();
    type(a.doc, 'first');
    vi.advanceTimersByTime(DOC_FLUSH_DELAY_MS + 1); // frame sent, not yet delivered
    type(a.doc, 'second'); // written while the first upload is in flight
    hub.pump(); // the first frame is acknowledged
    expect(a.session.saveStatus()).toEqual({ state: 'pending-upload', outstanding: 1 });
    settle(hub);
    expect(a.session.saveStatus()).toEqual({ state: 'saved-to-hub', outstanding: 0 });
    expect(textOf(hub.doc)).toBe(textOf(a.doc));
  });

  it('two sessions converge through the Hub relay, and the receiving one never counts it as an edit', () => {
    vi.useFakeTimers();
    const hub = new FakeDocHub();
    const a = open(hub);
    const b = open(hub);
    hub.pump();
    type(a.doc, 'alpha');
    settle(hub);
    type(b.doc, 'beta');
    settle(hub);
    expect(textOf(a.doc)).toBe(textOf(b.doc));
    expect(textOf(a.doc)).toBe(textOf(hub.doc));
    expect(a.doc.getXmlFragment(CONTENT_FIELD).length).toBe(2);
    expect(a.session.saveStatus()).toEqual({ state: 'saved-to-hub', outstanding: 0 });
    expect(b.session.saveStatus()).toEqual({ state: 'saved-to-hub', outstanding: 0 });
  });

  it('a dropped link with unconfirmed edits is failed and read-only, and the reconnect re-sends them', () => {
    vi.useFakeTimers();
    const hub = new FakeDocHub();
    const a = open(hub);
    hub.pump();
    type(a.doc, 'unconfirmed');
    hub.drop(); // the frame never left the page
    expect(a.session.connection()).toBe('reconnecting');
    expect(a.session.writable()).toBe(false);
    expect(a.session.saveStatus()).toEqual({ state: 'failed', outstanding: 1 });
    expect(a.session.issue()?.error.kind).toBe('unreachable');
    vi.advanceTimersByTime(DOC_FLUSH_DELAY_MS + 1); // the idle timer must not send into a dead link
    expect(textOf(hub.doc)).not.toBe(textOf(a.doc));

    hub.restore();
    hub.pump();
    expect(a.session.connection()).toBe('live');
    expect(a.session.issue()).toBeNull();
    expect(textOf(hub.doc)).toBe(textOf(a.doc));
    expect(a.session.saveStatus()).toEqual({ state: 'saved-to-hub', outstanding: 0 });
  });

  it('a drop with nothing outstanding is only a connection state, and edits made elsewhere arrive on reconnect', () => {
    vi.useFakeTimers();
    const hub = new FakeDocHub();
    const a = open(hub);
    const b = open(hub);
    hub.pump();
    hub.connections[0]!.down({ kind: 'retry' });
    expect(a.session.saveStatus()).toEqual({ state: 'saved-to-hub', outstanding: 0 });
    type(b.doc, 'while a was away');
    settle(hub);
    hub.connect(hub.connections[0]!);
    hub.pump();
    expect(a.session.connection()).toBe('live');
    expect(textOf(a.doc)).toBe(textOf(b.doc));
    expect(a.session.writable()).toBe(true);
  });

  it('an update over the Hub ceiling is a typed error: the save fails, the editor locks, nothing is retried, and the owner can discard', () => {
    vi.useFakeTimers();
    const hub = new FakeDocHub();
    hub.limits = { update: 256, state: Number.POSITIVE_INFINITY };
    const a = open(hub);
    hub.pump();
    type(a.doc, 'x'.repeat(2000));
    settle(hub);
    expect(hub.refused).toEqual(['update-too-large']);
    expect(a.session.saveStatus()).toEqual({ state: 'failed', outstanding: 1 });
    expect(a.session.issue()?.error).toMatchObject({ kind: 'too-large', reason: 'update-too-large' });
    expect(a.session.blocked()).toBe(true);
    expect(a.session.writable()).toBe(false);
    expect(a.session.connection()).toBe('live');
    const frames = hub.connections[0]!.sent.length;
    a.session.retry();
    hub.pump();
    expect(hub.connections[0]!.sent.length).toBe(frames); // a blocked note is not retried
    expect(textOf(hub.doc)).toBe('');
  });

  it('a change that would push the note past the state ceiling is doc-too-large and leaves the saved note unchanged', () => {
    vi.useFakeTimers();
    const hub = new FakeDocHub();
    type(hub.doc, 'saved');
    const a = open(hub);
    hub.pump();
    hub.limits = { update: Number.POSITIVE_INFINITY, state: Y.encodeStateAsUpdate(hub.doc).byteLength + 10 };
    type(a.doc, 'y'.repeat(500));
    settle(hub);
    expect(hub.refused).toEqual(['doc-too-large']);
    expect(a.session.issue()?.error).toMatchObject({ kind: 'too-large', reason: 'doc-too-large' });
    expect(a.session.blocked()).toBe(true);
    expect(textOf(hub.doc)).toContain('saved');
    expect(textOf(hub.doc)).not.toContain('yyyy');
  });

  it('a single local transaction over the frame ceiling is refused before it is sent', () => {
    vi.useFakeTimers();
    const hub = new FakeDocHub();
    const a = open(hub);
    hub.pump();
    const frames = hub.connections[0]!.sent.filter((entry) => entry.frameBytes !== undefined).length;
    type(a.doc, 'z'.repeat(300 * 1024));
    settle(hub);
    expect(hub.connections[0]!.sent.filter((entry) => entry.frameBytes !== undefined).length).toBe(frames);
    expect(a.session.issue()?.error).toMatchObject({ kind: 'too-large', reason: 'update-too-large' });
    expect(a.session.saveStatus().state).toBe('failed');
    expect(a.session.writable()).toBe(false);
  });

  it('a refused open (the note is gone) is refused with a fixed sentence and a retry asks again', () => {
    vi.useFakeTimers();
    const hub = new FakeDocHub();
    hub.failOpenWith = 'not-found';
    const a = open(hub);
    hub.pump();
    expect(a.session.connection()).toBe('refused');
    expect(a.session.synced()).toBe(false);
    expect(a.session.issue()?.error).toMatchObject({ kind: 'not-found', message: 'This note no longer exists on the Hub.' });
    a.session.retry();
    hub.pump();
    expect(a.session.connection()).toBe('live');
    expect(a.session.issue()).toBeNull();
  });

  it('maps terminal link ends to fixed sentences, and an unavailable host to unavailable', () => {
    vi.useFakeTimers();
    const hub = new FakeDocHub();
    const a = open(hub);
    hub.pump();
    hub.connections[0]!.down({ kind: 'terminal', reason: 'session-expired' });
    expect(a.session.connection()).toBe('offline');
    expect(a.session.issue()?.error.kind).toBe('unauthorized');
    a.session.retry(); // nothing to retry: the owner signs in
    expect(a.session.connection()).toBe('offline');

    const none = new SaveSphereDocSession({
      itemId: ITEM,
      doc: createNoteDoc(),
      transport: { start: (events) => { events.down({ kind: 'terminal', reason: 'unavailable' }); return { sendControl: vi.fn(), sendFrame: vi.fn(), reconnectNow: vi.fn(), stop: vi.fn() }; } },
    });
    sessions.push(none);
    expect(none.connection()).toBe('unavailable');
    expect(none.issue()?.error.kind).toBe('unavailable');
  });

  it('retry on a dropped link reconnects at once; destroy flushes what is waiting and closes the channel', () => {
    vi.useFakeTimers();
    const hub = new FakeDocHub();
    const a = open(hub);
    hub.pump();
    hub.drop();
    a.session.retry();
    expect(hub.connections[0]!.reconnects).toBe(1);

    hub.restore();
    hub.pump();
    type(a.doc, 'last words');
    a.session.destroy();
    hub.pump();
    expect(textOf(hub.doc)).toBe(textOf(a.doc));
    expect(hub.connections[0]!.sent.some((entry) => entry.control?.type === 'close')).toBe(true);
    expect(hub.connections[0]!.stopped).toBe(true);
  });

  it('a remote hold keeps the Hub\'s updates from the document while an IME composes, then applies them once (PD-233)', () => {
    vi.useFakeTimers();
    const hub = new FakeDocHub();
    const doc = createNoteDoc();
    const hold = new RemoteUpdateHold({ clock: browserHoldClock, apply: (update, origin) => Y.applyUpdate(doc, update, origin) });
    const session = new SaveSphereDocSession({ itemId: ITEM, doc, transport: hub.transport, remoteHold: hold });
    sessions.push(session);
    hub.pump();
    expect(session.synced()).toBe(true);
    const other = open(hub);
    hub.pump();
    const applied: unknown[] = [];
    doc.on('update', (_u: Uint8Array, origin: unknown) => applied.push(origin));

    hold.compositionStart();
    type(other.doc, 'first');
    settle(hub);
    type(other.doc, 'second');
    settle(hub);
    expect(textOf(doc)).toBe('');
    expect(hold.pending).toBe(2);
    expect(session.saveStatus().outstanding).toBe(0); // a held update is not a local edit

    hold.compositionEnd();
    vi.advanceTimersByTime(120);
    expect(applied).toHaveLength(1); // one batch, not two
    expect(textOf(doc)).toBe(textOf(other.doc));
    expect(session.saveStatus()).toEqual({ state: 'saved-to-hub', outstanding: 0 }); // applied with the Hub origin: never echoed back

    // with the hold idle, updates are applied as they arrive
    type(other.doc, 'third');
    settle(hub);
    expect(textOf(doc)).toBe(textOf(other.doc));
    expect(applied).toHaveLength(2);
  });
});

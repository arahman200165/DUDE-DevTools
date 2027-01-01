import { describe, expect, it } from 'vitest';
import { BRIDGE_PROTOCOL_VERSION, base64ToBytes, bytesToBase64, encodeToNative, parseToEditor, type ToEditorMessage, type ToNativeMessage } from '@dude-devtools/savesphere/bridge/index';
import type { DocTarget, MaterializedDoc, ReplicaChange, ReplicaItem } from '../types';
import { createEditorHostController, type EditorHostReplica } from './controller';

/** Milestone 994 part B: the controller opening a `canvas` item (its `canvas:<itemId>` document) in the canvas page. */
const T0 = '2026-12-12T10:00:00.000Z';
const bytes = (...v: number[]): Uint8Array => Uint8Array.from(v);
const item = (over: Partial<ReplicaItem> = {}): ReplicaItem => ({
  id: 'cv-1', type: 'canvas', title: 'Board', pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1, createdAt: T0, updatedAt: T0,
  collectionIds: [], tags: [], deletedEdit: false, conflictOf: null, createdByDevice: null, syncState: 'synced', ...over,
});
const canvasDoc = (over: Partial<MaterializedDoc> = {}): MaterializedDoc => ({ itemId: 'cv-1', docId: 'canvas:cv-1', kind: 'canvas', snapshot: null, updates: [], pending: [], baseSeq: 0, lastSeq: 0, ...over });

function setup(initial: { item?: ReplicaItem | null; doc?: MaterializedDoc | null; kind?: 'note' | 'canvas'; focusBlockId?: string; openItem?: (id: string, block?: string) => void; ink?: boolean } = {}) {
  const state = { item: initial.item === undefined ? item() : initial.item, doc: initial.doc === undefined ? canvasDoc() : initial.doc };
  const listeners = new Set<(change: ReplicaChange) => void>();
  const materialized: DocTarget[] = [];
  const appended: Array<{ target: DocTarget; bytes: Uint8Array; options: unknown }> = [];
  const derivedCalls: unknown[] = [];
  let n = 0;
  const emit = (change: ReplicaChange): void => { for (const l of listeners) l(change); };
  const replica: EditorHostReplica = {
    getItem: async () => state.item,
    materializeDoc: async target => { materialized.push(target); return state.doc === null ? null : { ...state.doc, updates: [...state.doc.updates], pending: [...state.doc.pending] }; },
    async appendLocalUpdate(target, b, options) {
      const opId = `op-${++n}`;
      appended.push({ target, bytes: b, options });
      state.doc = { ...(state.doc ?? canvasDoc()), pending: [...(state.doc?.pending ?? []), { opId, bytes: b }] };
      emit({ kind: 'doc', itemId: 'cv-1', docId: 'canvas:cv-1' });
      return { opId, localId: n, duplicate: false };
    },
    async replaceDerived(_id, derived) { derivedCalls.push(derived); },
    async itemSaveStates() { return [{ itemId: 'cv-1', state: 'saved-to-hub' as const, outstanding: 0, conflict: false, error: null }]; },
    onChange(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  const posted: ToEditorMessage[] = [];
  const opened: Array<[string, string | undefined]> = [];
  const controller = createEditorHostController({
    replica, itemId: 'cv-1', containerKind: initial.kind ?? 'canvas', snapshotTimeoutMs: 5, now: () => new Date(T0),
    ...(initial.focusBlockId === undefined ? {} : { focusBlockId: initial.focusBlockId }),
    post: frame => {
      const parsed = parseToEditor(frame);
      if (!parsed.ok) throw new Error(`the controller posted an invalid frame: ${parsed.detail}`);
      posted.push(parsed.message);
    },
    openItem: (id, block) => { opened.push([id, block]); initial.openItem?.(id, block); },
    ...(initial.ink === true ? { ink: {} as never } : {}),
  });
  const toNative = async (message: ToNativeMessage): Promise<void> => {
    const encoded = encodeToNative(message);
    if (!encoded.ok) throw new Error(encoded.detail);
    await controller.receive(encoded.frame);
  };
  const types = (): string[] => posted.map(m => m.type);
  const ofType = <T extends ToEditorMessage['type']>(type: T): Array<Extract<ToEditorMessage, { type: T }>> => posted.filter((m): m is Extract<ToEditorMessage, { type: T }> => m.type === type);
  return { state, controller, posted, opened, materialized, appended, derivedCalls, emit, toNative, ready: () => toNative({ type: 'ready', protocol: BRIDGE_PROTOCOL_VERSION }), types, ofType };
}

const state = (over: Partial<Extract<ToNativeMessage, { type: 'canvas-state' }>> = {}): Extract<ToNativeMessage, { type: 'canvas-state' }> => ({ type: 'canvas-state', tool: 'select', canUndo: false, canRedo: false, selection: 0, zoom: 1, ...over });
const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise(resolve => setTimeout(resolve, 0)); };

describe('opening a canvas', () => {
  it('reads the canvas document by its own id and sends init with mode canvas, then the log and the unsent updates in order', async () => {
    const h = setup({ doc: canvasDoc({ snapshot: bytes(9, 9), updates: [{ seq: 4, bytes: bytes(1) }], pending: [{ opId: 'p1', bytes: bytes(2) }], baseSeq: 3, lastSeq: 4 }) });
    await h.ready();
    expect(h.materialized).toEqual([{ itemId: 'cv-1', docId: 'canvas:cv-1' }]);
    expect(h.posted[0]).toEqual({ type: 'init', itemId: 'cv-1', readOnly: false, stateBase64: bytesToBase64(bytes(9, 9)), mode: 'canvas' });
    expect(h.ofType('remote-updates')[0]!.updates.map(u => Array.from(base64ToBytes(u)))).toEqual([[1], [2]]);
    expect(h.controller.status()).toMatchObject({ phase: 'open', editable: true, readOnlyReason: null });
  });

  it('opens a brand new local canvas (no document row yet) as an empty, editable canvas', async () => {
    const h = setup({ doc: null, item: item({ syncState: 'pending' }) });
    await h.ready();
    expect(h.posted[0]).toEqual({ type: 'init', itemId: 'cv-1', readOnly: false, stateBase64: '', mode: 'canvas' });
  });

  it('is read-only in the trash, and unavailable when the canvas is not on the device, its text has not been pulled, or the item is not a canvas', async () => {
    const trashed = setup({ item: item({ trashedAt: T0 }) });
    await trashed.ready();
    expect(trashed.posted[0]).toMatchObject({ type: 'init', readOnly: true, mode: 'canvas' });
    expect(trashed.controller.status()).toMatchObject({ phase: 'open', editable: false, readOnlyReason: 'trashed' });
    const cases: Array<[Parameters<typeof setup>[0], string]> = [
      [{ doc: null }, 'text-not-downloaded'],
      [{ item: null }, 'not-on-device'],
      [{ item: item({ type: 'note' }) }, 'not-a-canvas'],
      [{ item: item({ type: 'file' }) }, 'not-a-canvas'],
    ];
    for (const [initial, reason] of cases) {
      const h = setup(initial);
      await h.ready();
      expect(h.controller.status(), reason).toMatchObject({ phase: 'unavailable', unavailable: reason });
      expect(h.types(), reason).toEqual([]);
    }
  });

  it('a note controller still refuses a canvas item, and still sends no mode', async () => {
    const h = setup({ kind: 'note' });
    await h.ready();
    expect(h.controller.status()).toMatchObject({ phase: 'unavailable', unavailable: 'not-a-note' });
    const note = setup({ kind: 'note', item: item({ id: 'cv-1', type: 'note' }), doc: { itemId: 'cv-1', docId: 'note-body:cv-1', kind: 'note-body', snapshot: null, updates: [], pending: [], baseSeq: 0, lastSeq: 0 } });
    await note.ready();
    expect(note.posted[0]).toEqual({ type: 'init', itemId: 'cv-1', readOnly: false, stateBase64: '' });
    expect(note.materialized).toEqual(['cv-1']);
  });

  it('a search hit names an element: the page is asked to jump to it once, right after init', async () => {
    const h = setup({ focusBlockId: 'el_7' });
    await h.ready();
    expect(h.types().slice(0, 2)).toEqual(['init', 'scroll-to-block']);
    expect(h.ofType('scroll-to-block')).toEqual([{ type: 'scroll-to-block', blockId: 'el_7' }]);
    await h.ready();
    expect(h.ofType('scroll-to-block')).toHaveLength(1);
  });
});

describe('the update flow', () => {
  it('stores a local update on the canvas document with NO derived data, then acknowledges it', async () => {
    const h = setup();
    await h.ready();
    await h.toNative({ type: 'update', seq: 1, updateBase64: bytesToBase64(bytes(7, 7)), passages: [{ blockId: 'b', fieldKind: 'paragraph', text: 'stray' }], links: [] });
    expect(h.appended).toHaveLength(1);
    expect(h.appended[0]!.target).toEqual({ itemId: 'cv-1', docId: 'canvas:cv-1' });
    expect(Array.from(h.appended[0]!.bytes)).toEqual([7, 7]);
    expect(h.appended[0]!.options).toEqual({});
    expect(h.ofType('ack')).toEqual([{ type: 'ack', seq: 1 }]);
  });

  it('a derived or snapshot frame never writes passages for a canvas (the Hub derives them)', async () => {
    const h = setup();
    await h.ready();
    await h.toNative({ type: 'derived', passages: [{ blockId: 'b', fieldKind: 'paragraph', text: 'x' }], links: [] });
    await h.toNative({ type: 'snapshot', stateBase64: bytesToBase64(bytes(1)), passages: [], links: [] });
    expect(h.derivedCalls).toEqual([]);
  });

  it('a read-only canvas does not store an update and says so', async () => {
    const h = setup({ item: item({ trashedAt: T0 }) });
    await h.ready();
    await h.toNative({ type: 'update', seq: 1, updateBase64: bytesToBase64(bytes(1)), passages: [], links: [] });
    expect(h.appended).toEqual([]);
    expect(h.controller.status().banner?.code).toBe('read-only');
  });

  it('hands the canvas document changes of sync to the page, never its own numbered copy, and ignores the note body of the same item', async () => {
    const h = setup();
    await h.ready();
    h.state.doc = canvasDoc({ updates: [{ seq: 1, bytes: bytes(5) }], lastSeq: 1 });
    h.emit({ kind: 'doc', itemId: 'cv-1', docId: 'note-body:cv-1' });
    await flush();
    expect(h.ofType('remote-updates')).toEqual([]);
    h.emit({ kind: 'doc', itemId: 'cv-1', docId: 'canvas:cv-1' });
    await flush();
    expect(h.ofType('remote-updates').flatMap(b => b.updates.map(u => Array.from(base64ToBytes(u))))).toEqual([[5]]);
    // an alias-less change is the note body: not a canvas's
    const before = h.ofType('remote-updates').length;
    h.state.doc = canvasDoc({ updates: [{ seq: 1, bytes: bytes(5) }, { seq: 2, bytes: bytes(6) }], lastSeq: 2 });
    h.emit({ kind: 'doc', itemId: 'cv-1' });
    await flush();
    expect(h.ofType('remote-updates')).toHaveLength(before);
  });
});

describe('the tool bar', () => {
  it('keeps the last canvas-state, tells subscribers, and clears it when the canvas is not open', async () => {
    const h = setup();
    const seen: Array<unknown> = [];
    h.controller.subscribeCanvas(value => seen.push(value));
    expect(h.controller.canvasState()).toBeNull();
    await h.ready();
    await h.toNative(state({ tool: 'ink', canUndo: true, selection: 2, zoom: 1.5 }));
    expect(h.controller.canvasState()).toEqual({ tool: 'ink', canUndo: true, canRedo: false, selection: 2, zoom: 1.5 });
    await h.toNative(state({ tool: 'ink', canUndo: true, selection: 2, zoom: 1.5 }));
    expect(seen).toHaveLength(1); // the one change: an identical report does not notify again
    h.controller.webViewFailed('error');
    expect(h.controller.canvasState()).toBeNull();
    expect(seen).toHaveLength(2);
  });

  it('a note controller ignores canvas-state, and sends no canvas command', async () => {
    const h = setup({ kind: 'note', item: item({ type: 'note' }), doc: { itemId: 'cv-1', docId: 'note-body:cv-1', kind: 'note-body', snapshot: null, updates: [], pending: [], baseSeq: 0, lastSeq: 0 } });
    await h.ready();
    await h.toNative(state());
    expect(h.controller.canvasState()).toBeNull();
    expect(h.controller.canvasCommand('undo')).toBe(false);
    expect(h.ofType('canvas-command')).toEqual([]);
  });

  it('sends a command only to an open canvas, and a writing command only while it is writable', async () => {
    const h = setup();
    expect(h.controller.canvasCommand('fit')).toBe(false);
    await h.ready();
    expect(h.controller.canvasCommand('tool-ink')).toBe(true);
    expect(h.controller.canvasCommand('undo')).toBe(true);
    expect(h.ofType('canvas-command').map(m => m.command)).toEqual(['tool-ink', 'undo']);

    const ro = setup({ item: item({ trashedAt: T0 }) });
    await ro.ready();
    for (const command of ['tool-ink', 'tool-rectangle', 'tool-text', 'undo', 'redo', 'delete', 'duplicate'] as const) expect(ro.controller.canvasCommand(command), command).toBe(false);
    for (const command of ['tool-select', 'tool-hand', 'fit', 'zoom-in', 'zoom-out'] as const) expect(ro.controller.canvasCommand(command), command).toBe(true);
    expect(ro.ofType('canvas-command').map(m => m.command)).toEqual(['tool-select', 'tool-hand', 'fit', 'zoom-in', 'zoom-out']);
  });
});

describe('the ink palette on a canvas', () => {
  it('deletes the selection with the canvas Delete command, and never while read-only', async () => {
    for (const [initial, expected] of [[{}, ['delete']], [{ item: item({ trashedAt: T0 }) }, []]] as const) {
      const h = setup({ ...initial, ink: true });
      await h.ready();
      h.controller.inkCommand('delete-selection');
      expect(h.ofType('canvas-command').map(m => m.command)).toEqual(expected);
      expect(h.ofType('ink-command')).toEqual([]);
    }
  });
});

describe('a card tap', () => {
  it('opens the item it names after the page has flushed, and keeps no block', async () => {
    const h = setup();
    await h.ready();
    const done = h.toNative({ type: 'open-link', targetItemId: 'note-9' });
    // the controller asks the page to flush its last edits first; the page's answer (or the timeout) lets the screen change
    await done;
    expect(h.ofType('request-snapshot')).toHaveLength(1);
    expect(h.opened).toEqual([['note-9', undefined]]);
  });
});

describe('the outcome of Convert to text (Milestone 1110)', () => {
  it('shows the page notice without pausing editing, and the next tool bar action clears it', async () => {
    const h = setup();
    const send = async (message: ToNativeMessage): Promise<void> => {
      const encoded = encodeToNative(message);
      if (!encoded.ok) throw new Error(encoded.detail);
      await h.controller.receive(encoded.frame);
    };
    await send({ type: 'ready', protocol: BRIDGE_PROTOCOL_VERSION });
    await send({ type: 'notice', message: 'Converted the ink to text. The ink was kept.' });
    expect(h.controller.status()).toMatchObject({ editable: true, banner: null, notice: 'Converted the ink to text. The ink was kept.' });
    expect(h.controller.canvasCommand('convert-to-text')).toBe(true);
    expect(h.controller.status().notice).toBeNull();
  });
});

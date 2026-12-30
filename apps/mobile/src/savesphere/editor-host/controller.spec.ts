import { describe, expect, it, vi } from 'vitest';
import {
  BRIDGE_IMAGE_CHUNK_BYTES, BRIDGE_PROTOCOL_VERSION, BRIDGE_STATE_CEILING_BYTES, BRIDGE_UPDATE_CEILING_BYTES, base64ToBytes, bytesToBase64, encodeToNative, parseToEditor, type ToEditorMessage, type ToNativeMessage,
} from '@dude-devtools/savesphere/bridge/index';
import type { ReplicaChange, ReplicaItem } from '../types';
import { ReplicaError } from '../types';
import type { MaterializedDoc } from '../types';
import { fallbackNote } from './access';
import { EDITOR_UNAVAILABLE_NOTICE, createEditorHostController, eraserMessages, type EditorHostControllerOptions, strokeColumnsMessage, type EditorHostReplica, type InkNativeHandoff, type NativeStrokeEvent } from './controller';
import { INITIAL_PALETTE, nativeInkProps, paletteToolSettings, selectColour, selectTool } from './ink-palette';
import type { AttachmentRow } from '../query';
import type { ImageSourceDeps } from './image-source';

const T0 = '2026-12-06T10:00:00.000Z';
const bytes = (...v: number[]): Uint8Array => Uint8Array.from(v);
const item = (overrides: Partial<ReplicaItem> = {}): ReplicaItem => ({
  id: 'note-1', type: 'note', title: 'Note', pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1, createdAt: T0, updatedAt: T0,
  collectionIds: [], tags: [], deletedEdit: false, conflictOf: null, createdByDevice: null, syncState: 'synced', ...overrides,
});

interface FakeState {
  item: ReplicaItem | null;
  doc: MaterializedDoc | null;
  saveState: 'locally-saved' | 'pending-upload' | 'saved-to-hub' | 'failed';
  appendError: Error | null;
}

/** A replica with just the document and save-state behaviour the controller depends on. */
function fakeReplica(initial: Partial<FakeState> = {}) {
  const state: FakeState = { item: item(), doc: { itemId: 'note-1', docId: 'note-body:note-1', kind: 'note-body', snapshot: null, updates: [], pending: [], baseSeq: 0, lastSeq: 0 }, saveState: 'saved-to-hub', appendError: null, ...initial };
  const listeners = new Set<(change: ReplicaChange) => void>();
  const appended: Array<{ bytes: Uint8Array; derived: unknown }> = [];
  const derivedCalls: unknown[] = [];
  let n = 0;
  const replica: EditorHostReplica = {
    getItem: async () => state.item,
    materializeDoc: async () => (state.doc === null ? null : { ...state.doc, updates: [...state.doc.updates], pending: [...state.doc.pending] }),
    async appendLocalUpdate(_itemId, b, options) {
      if (state.appendError !== null) throw state.appendError;
      const opId = `op-${++n}`;
      appended.push({ bytes: b, derived: options?.derived });
      state.doc = { ...state.doc!, pending: [...state.doc!.pending, { opId, bytes: b }] };
      state.saveState = 'locally-saved';
      emit({ kind: 'doc', itemId: 'note-1' });
      return { opId, localId: n, duplicate: false };
    },
    async replaceDerived(_itemId, derived) { derivedCalls.push(derived); },
    async itemSaveStates() { return [{ itemId: 'note-1', state: state.saveState, outstanding: 0, conflict: false, error: null }]; },
    onChange(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  const emit = (change: ReplicaChange): void => { for (const l of listeners) l(change); };
  return { replica, state, emit, appended, derivedCalls, listeners };
}

const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise(resolve => setTimeout(resolve, 0)); };

function harness(initial: Partial<FakeState> = {}, extra: { ink?: InkNativeHandoff; foregroundHex?: () => string; inkAckTimeoutMs?: number; focusBlockId?: string; openItem?: (id: string, block?: string) => void; openAttachment?: (id: string) => Promise<{ ok: true; url: string } | { ok: false; reason: string }>; snapshotTimeoutMs?: number; images?: ImageSourceDeps; imageYieldMs?: number; containerKind?: 'note' | 'canvas'; handwriting?: NonNullable<EditorHostControllerOptions['handwriting']> } = {}) {
  // a canvas controller opens a canvas item (Milestone 994 part B)
  const fake = fakeReplica(extra.containerKind === 'canvas' ? { item: item({ type: 'canvas' }), ...initial } : initial);
  const posted: ToEditorMessage[] = [];
  const controller = createEditorHostController({
    replica: fake.replica, itemId: 'note-1', now: () => new Date(T0), post: frame => {
      const parsed = parseToEditor(frame);
      if (!parsed.ok) throw new Error(`the controller posted an invalid frame: ${parsed.detail}`);
      posted.push(parsed.message);
    }, ...extra,
  });
  const toNative = async (message: ToNativeMessage): Promise<void> => {
    const encoded = encodeToNative(message);
    if (!encoded.ok) throw new Error(encoded.detail);
    await controller.receive(encoded.frame);
  };
  const ready = (): Promise<void> => toNative({ type: 'ready', protocol: BRIDGE_PROTOCOL_VERSION });
  const types = (): string[] => posted.map(m => m.type);
  const ofType = <T extends ToEditorMessage['type']>(type: T): Array<Extract<ToEditorMessage, { type: T }>> => posted.filter((m): m is Extract<ToEditorMessage, { type: T }> => m.type === type);
  return { ...fake, controller, posted, toNative, ready, types, ofType };
}

const passage = { blockId: 'b1', fieldKind: 'paragraph' as const, text: 'Hello' };

describe('focusBlockId (a search result jumps to its block)', () => {
  it('asks the editor to scroll to the block once, right after the note is open, and never again on a reload', async () => {
    const h = harness({}, { focusBlockId: 'ink-1' });
    await h.ready();
    expect(h.types().slice(0, 2)).toEqual(['init', 'scroll-to-block']);
    expect(h.ofType('scroll-to-block')).toEqual([{ type: 'scroll-to-block', blockId: 'ink-1' }]);
    await h.ready();
    expect(h.ofType('scroll-to-block')).toHaveLength(1);
  });

  it('sends nothing without a focus block, and not for a note that cannot open', async () => {
    const plain = harness();
    await plain.ready();
    expect(plain.ofType('scroll-to-block')).toEqual([]);
    const gone = harness({ item: null }, { focusBlockId: 'ink-1' });
    await gone.ready();
    expect(gone.ofType('scroll-to-block')).toEqual([]);
  });
});

describe('init', () => {
  it('sends the Hub snapshot as the state and the numbered log then the unsent local updates, in order, as batches', async () => {
    const h = harness({ doc: { itemId: 'note-1', snapshot: bytes(9, 9, 9), updates: [{ seq: 4, bytes: bytes(1) }, { seq: 5, bytes: bytes(2, 2) }], pending: [{ opId: 'p1', bytes: bytes(3) }, { opId: 'p2', bytes: bytes(4) }], baseSeq: 3, lastSeq: 5 } });
    await h.ready();
    expect(h.types()).toEqual(['init', 'remote-updates', 'save-state']);
    expect(h.posted[0]).toEqual({ type: 'init', itemId: 'note-1', readOnly: false, stateBase64: bytesToBase64(bytes(9, 9, 9)) });
    const batch = h.ofType('remote-updates')[0]!;
    expect(batch.updates.map(u => Array.from(base64ToBytes(u)))).toEqual([[1], [2, 2], [3], [4]]);
    expect(h.controller.status()).toMatchObject({ phase: 'open', editable: true, readOnlyReason: null, saveState: 'saved-to-hub' });
  });

  it('opens a brand new local note (no document row yet) as an empty editable editor', async () => {
    const h = harness({ doc: null, item: item({ syncState: 'pending' }) });
    await h.ready();
    expect(h.posted[0]).toEqual({ type: 'init', itemId: 'note-1', readOnly: false, stateBase64: '' });
    expect(h.types()).toEqual(['init', 'save-state']);
  });

  it('splits a long log into batches that fit one frame (1 MiB of updates each) and keeps their order', async () => {
    const big = (fill: number): Uint8Array => new Uint8Array(BRIDGE_UPDATE_CEILING_BYTES).fill(fill);
    const updates = [1, 2, 3, 4, 5, 6].map(fill => ({ seq: fill, bytes: big(fill) }));
    const h = harness({ doc: { itemId: 'note-1', snapshot: null, updates, pending: [], baseSeq: 0, lastSeq: 6 } });
    await h.ready();
    const batches = h.ofType('remote-updates');
    expect(batches.map(b => b.updates.length)).toEqual([4, 2]);
    expect(batches.flatMap(b => b.updates.map(u => base64ToBytes(u)[0]))).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('opens a trashed note read-only, and the editor is told so', async () => {
    const h = harness({ item: item({ trashedAt: T0 }) });
    await h.ready();
    expect(h.posted[0]).toMatchObject({ type: 'init', readOnly: true });
    expect(h.controller.status()).toMatchObject({ phase: 'open', editable: false, readOnlyReason: 'trashed' });
  });

  it('is unavailable (the read-only text is shown) for a note whose text has not reached the device, a file, a missing item and an over-ceiling snapshot', async () => {
    const cases: Array<[Partial<FakeState>, string]> = [
      [{ doc: null }, 'text-not-downloaded'],
      [{ item: item({ type: 'file' }) }, 'not-a-note'],
      [{ item: null }, 'not-on-device'],
      [{ doc: { itemId: 'note-1', snapshot: new Uint8Array(BRIDGE_STATE_CEILING_BYTES + 1), updates: [], pending: [], baseSeq: 1, lastSeq: 1 } }, 'too-large'],
    ];
    for (const [initial, reason] of cases) {
      const h = harness(initial);
      await h.ready();
      expect(h.posted).toEqual([]);
      expect(h.controller.status()).toMatchObject({ phase: 'unavailable', editable: false, unavailable: reason });
    }
  });

  it('reopens from the replica when the page reloads and says ready again', async () => {
    const h = harness();
    await h.ready();
    await h.ready();
    expect(h.types().filter(t => t === 'init')).toHaveLength(2);
  });

  it('refuses a page that speaks another protocol version', async () => {
    const h = harness();
    // A page built for protocol 3, a version-1 page (the bundle of an older build), and a version-2 frame that claims another protocol.
    await h.controller.receive(JSON.stringify({ v: 3, type: 'ready', protocol: 3 }));
    expect(h.controller.status()).toMatchObject({ phase: 'unavailable', unavailable: 'unsupported-version' });
    const g = harness();
    await g.controller.receive(JSON.stringify({ v: 1, type: 'ready', protocol: 1 }));
    expect(g.controller.status()).toMatchObject({ phase: 'unavailable', unavailable: 'unsupported-version' });
    const f = harness();
    await f.controller.receive(JSON.stringify({ v: BRIDGE_PROTOCOL_VERSION, type: 'ready', protocol: 7 }));
    expect(f.controller.status()).toMatchObject({ phase: 'unavailable', unavailable: 'unsupported-version' });
    expect(BRIDGE_PROTOCOL_VERSION).toBe(2);
  });
});

describe('local updates', () => {
  it('stores an update with its derived passages and links, then acks and reports locally saved', async () => {
    const h = harness();
    await h.ready();
    await h.toNative({ type: 'update', seq: 1, updateBase64: bytesToBase64(bytes(7, 7)), passages: [passage], links: [{ blockId: 'b1', targetItemId: 'note-2', label: 'Two' }] });
    expect(h.appended).toEqual([{ bytes: bytes(7, 7), derived: { passages: [{ blockId: 'b1', kind: 'paragraph', text: 'Hello' }], links: [{ blockId: 'b1', targetItemId: 'note-2', label: 'Two' }] } }]);
    expect(h.posted.slice(-2)).toEqual([{ type: 'ack', seq: 1 }, { type: 'save-state', state: 'locally-saved' }]);
    expect(h.controller.status()).toMatchObject({ saveState: 'locally-saved', lastSavedAt: T0, banner: null });
  });

  it('stores updates in the order the editor sent them, even when frames arrive back to back', async () => {
    const h = harness();
    await h.ready();
    await Promise.all([1, 2, 3].map(seq => h.toNative({ type: 'update', seq, updateBase64: bytesToBase64(bytes(seq)), passages: [], links: [] })));
    expect(h.appended.map(a => Array.from(a.bytes))).toEqual([[1], [2], [3]]);
    expect(h.ofType('ack').map(a => a.seq)).toEqual([1, 2, 3]);
  });

  it('follows the save state as sync progresses', async () => {
    const h = harness();
    await h.ready();
    await h.toNative({ type: 'update', seq: 1, updateBase64: bytesToBase64(bytes(1)), passages: [], links: [] });
    h.state.saveState = 'saved-to-hub';
    h.emit({ kind: 'outbox' });
    await flush();
    expect(h.ofType('save-state').map(s => s.state)).toEqual(['saved-to-hub', 'locally-saved', 'saved-to-hub']);
  });

  it('refuses an update from a read-only note: nothing is stored, the editor is told, a banner explains', async () => {
    const h = harness({ item: item({ trashedAt: T0 }) });
    await h.ready();
    await h.toNative({ type: 'update', seq: 1, updateBase64: bytesToBase64(bytes(1)), passages: [], links: [] });
    expect(h.appended).toEqual([]);
    expect(h.ofType('set-read-only')).toEqual([{ type: 'set-read-only', readOnly: true }]);
    expect(h.controller.status().banner).toMatchObject({ code: 'read-only', blocking: false });
  });

  it('turns the editor read-only when the note is trashed while open, and writable again when restored', async () => {
    const h = harness();
    await h.ready();
    h.state.item = item({ trashedAt: T0 });
    h.emit({ kind: 'items', itemIds: ['note-1'] });
    await flush();
    h.state.item = item();
    h.emit({ kind: 'items', itemIds: ['note-1'] });
    await flush();
    expect(h.ofType('set-read-only').map(m => m.readOnly)).toEqual([true, false]);
  });

  it('refuses a frame over the update ceiling: not stored, blocked with the update-too-large banner and a failed save state', async () => {
    const h = harness();
    await h.ready();
    const oversized = JSON.stringify({ v: BRIDGE_PROTOCOL_VERSION, type: 'update', seq: 1, updateBase64: bytesToBase64(new Uint8Array(BRIDGE_UPDATE_CEILING_BYTES + 1)), passages: [], links: [] });
    await h.controller.receive(oversized);
    expect(h.appended).toEqual([]);
    expect(h.controller.status()).toMatchObject({ editable: false, saveState: 'failed', banner: { code: 'update-too-large', blocking: true } });
    expect(h.posted.slice(-2)).toEqual([{ type: 'set-read-only', readOnly: true }, { type: 'save-state', state: 'failed' }]);
    // Later updates are ignored while blocked.
    await h.toNative({ type: 'update', seq: 2, updateBase64: bytesToBase64(bytes(1)), passages: [], links: [] });
    expect(h.appended).toEqual([]);
  });

  it('refuses a snapshot over the state ceiling with the doc-too-large banner', async () => {
    const h = harness();
    await h.ready();
    await h.controller.receive(JSON.stringify({ v: BRIDGE_PROTOCOL_VERSION, type: 'snapshot', stateBase64: bytesToBase64(new Uint8Array(BRIDGE_STATE_CEILING_BYTES + 1)), passages: [], links: [] }));
    expect(h.controller.status().banner).toMatchObject({ code: 'doc-too-large', blocking: true });
  });

  it('blocks on the editor\'s own refusals and on a replica that rejects the update, and a discard reloads the stored note', async () => {
    const h = harness();
    await h.ready();
    await h.toNative({ type: 'error', code: 'doc-too-large', message: 'x' });
    expect(h.controller.status()).toMatchObject({ editable: false, saveState: 'failed', banner: { code: 'doc-too-large', blocking: true } });
    await h.controller.discard();
    expect(h.controller.status()).toMatchObject({ editable: true, banner: null });
    expect(h.types().filter(t => t === 'init')).toHaveLength(2);
    expect(h.ofType('init').at(-1)).toMatchObject({ readOnly: false });

    h.state.appendError = new ReplicaError('update-too-large', 'too big');
    await h.toNative({ type: 'update', seq: 1, updateBase64: bytesToBase64(bytes(1)), passages: [], links: [] });
    expect(h.controller.status().banner).toMatchObject({ code: 'update-too-large', blocking: true });
    await h.controller.discard();
    h.state.appendError = new Error('disk full');
    await h.toNative({ type: 'update', seq: 2, updateBase64: bytesToBase64(bytes(1)), passages: [], links: [] });
    expect(h.controller.status().banner).toMatchObject({ code: 'save-failed', blocking: true });
  });

  it('falls back to the read-only text when the editor cannot open the note', async () => {
    const h = harness();
    await h.ready();
    await h.toNative({ type: 'error', code: 'init-failed', message: 'bad state' });
    expect(h.controller.status()).toMatchObject({ phase: 'unavailable', unavailable: 'init-failed' });
    const g = harness();
    await g.ready();
    g.controller.webViewFailed('render-process-gone');
    expect(g.controller.status()).toMatchObject({ phase: 'unavailable', unavailable: 'render-process-gone' });
  });
});

describe('remote changes', () => {
  const docWith = (updates: Array<{ seq: number; bytes: Uint8Array }>, extra: Partial<MaterializedDoc> = {}): MaterializedDoc => ({
    itemId: 'note-1', docId: 'note-body:note-1', kind: 'note-body', snapshot: null, updates, pending: [], baseSeq: 0, lastSeq: updates.at(-1)?.seq ?? 0, ...extra,
  });

  it('sends only the updates the editor has not seen, in order, once', async () => {
    const h = harness({ doc: docWith([{ seq: 1, bytes: bytes(1) }]) });
    await h.ready();
    h.state.doc = docWith([{ seq: 1, bytes: bytes(1) }, { seq: 2, bytes: bytes(2) }, { seq: 3, bytes: bytes(3) }]);
    h.emit({ kind: 'doc', itemId: 'note-1' });
    await flush();
    h.emit({ kind: 'doc', itemId: 'note-1' });
    await flush();
    const batches = h.ofType('remote-updates');
    expect(batches).toHaveLength(2);
    expect(batches[1]!.updates.map(u => Array.from(base64ToBytes(u)))).toEqual([[2], [3]]);
  });

  it('ignores the doc events of other notes', async () => {
    const h = harness();
    await h.ready();
    h.state.doc = docWith([{ seq: 1, bytes: bytes(1) }]);
    h.emit({ kind: 'doc', itemId: 'other' });
    await flush();
    expect(h.ofType('remote-updates')).toEqual([]);
  });

  it('ignores the doc events of the same item\'s other documents (a canvas or an annotation layer) and takes the note body\'s by its doc id', async () => {
    const h = harness();
    await h.ready();
    h.state.doc = docWith([{ seq: 1, bytes: bytes(1) }]);
    h.emit({ kind: 'doc', itemId: 'note-1', docId: 'canvas:note-1' });
    h.emit({ kind: 'doc', itemId: 'note-1', docId: `pdf-annotations:att1:${'a'.repeat(64)}` });
    await flush();
    expect(h.ofType('remote-updates')).toEqual([]);
    h.emit({ kind: 'doc', itemId: 'note-1', docId: 'note-body:note-1' });
    await flush();
    expect(h.ofType('remote-updates')).toHaveLength(1);
  });

  it('never echoes the editor\'s own update back, neither as unsent nor as the numbered copy the Hub returns', async () => {
    const h = harness();
    await h.ready();
    await h.toNative({ type: 'update', seq: 1, updateBase64: bytesToBase64(bytes(5, 5)), passages: [], links: [] });
    await flush();
    expect(h.ofType('remote-updates')).toEqual([]);
    // The Hub accepted it: it leaves the unsent list and returns numbered, with someone else's update after it.
    h.state.doc = { ...h.state.doc!, pending: [], updates: [{ seq: 1, bytes: bytes(5, 5) }, { seq: 2, bytes: bytes(6) }], lastSeq: 2 };
    h.emit({ kind: 'doc', itemId: 'note-1' });
    await flush();
    const batches = h.ofType('remote-updates');
    expect(batches).toHaveLength(1);
    expect(batches[0]!.updates.map(u => Array.from(base64ToBytes(u)))).toEqual([[6]]);
  });

  it('merges a rebase snapshot first when the editor was behind the new base, then the updates after it', async () => {
    const h = harness({ doc: docWith([{ seq: 1, bytes: bytes(1) }]) });
    await h.ready();
    h.state.doc = docWith([{ seq: 11, bytes: bytes(11) }], { snapshot: bytes(10, 10), baseSeq: 10, lastSeq: 11 });
    h.emit({ kind: 'doc', itemId: 'note-1' });
    await flush();
    const after = h.posted.filter(m => m.type === 'remote-state' || m.type === 'remote-updates').slice(1);
    expect(after.map(m => m.type)).toEqual(['remote-state', 'remote-updates']);
    expect(after[0]).toEqual({ type: 'remote-state', stateBase64: bytesToBase64(bytes(10, 10)) });
    // A rebase the editor already passed sends no snapshot.
    h.state.doc = docWith([{ seq: 12, bytes: bytes(12) }], { snapshot: bytes(11, 11), baseSeq: 11, lastSeq: 12 });
    h.emit({ kind: 'doc', itemId: 'note-1' });
    await flush();
    expect(h.ofType('remote-state')).toHaveLength(1);
  });

  it('sends unsent local updates that appeared from elsewhere (never ones the editor made)', async () => {
    const h = harness();
    await h.ready();
    h.state.doc = { ...h.state.doc!, pending: [{ opId: 'external', bytes: bytes(8) }] };
    h.emit({ kind: 'doc', itemId: 'note-1' });
    await flush();
    expect(h.ofType('remote-updates')[0]!.updates.map(u => Array.from(base64ToBytes(u)))).toEqual([[8]]);
  });
});

describe('derived data', () => {
  it('feeds replaceDerived from the derived and snapshot frames, so the stale mark clears after remote updates', async () => {
    const h = harness();
    await h.ready();
    await h.toNative({ type: 'derived', passages: [passage], links: [{ blockId: 'b1', targetItemId: 'note-2' }] });
    expect(h.derivedCalls).toEqual([{ passages: [{ blockId: 'b1', kind: 'paragraph', text: 'Hello' }], links: [{ blockId: 'b1', targetItemId: 'note-2' }] }]);
    await h.toNative({ type: 'snapshot', stateBase64: bytesToBase64(bytes(1)), passages: [], links: [] });
    expect(h.derivedCalls).toHaveLength(2);
  });

  it('requestSnapshot asks the editor and resolves when the snapshot arrives, or false after the timeout', async () => {
    const h = harness();
    await h.ready();
    const answered = h.controller.requestSnapshot();
    expect(h.types().at(-1)).toBe('request-snapshot');
    await h.toNative({ type: 'snapshot', stateBase64: bytesToBase64(bytes(1)), passages: [], links: [] });
    await expect(answered).resolves.toBe(true);

    const slow = harness({}, { snapshotTimeoutMs: 5 });
    await slow.ready();
    await expect(slow.controller.requestSnapshot()).resolves.toBe(false);
  });
});

describe('links and attachments', () => {
  it('opens a wikilink in native after the editor flushed, never inside the WebView', async () => {
    const openItem = vi.fn();
    const h = harness({}, { openItem });
    await h.ready();
    const navigated = h.toNative({ type: 'open-link', targetItemId: 'note-2', targetBlockId: 'b9' });
    await flush();
    expect(h.types().at(-1)).toBe('request-snapshot');
    expect(openItem).not.toHaveBeenCalled();
    await h.toNative({ type: 'snapshot', stateBase64: bytesToBase64(bytes(1)), passages: [], links: [] });
    await navigated;
    expect(openItem).toHaveBeenCalledWith('note-2', 'b9');
  });

  it('answers an attachment request through the opener: a url on success, a reason on refusal', async () => {
    const openAttachment = vi.fn(async (id: string) => (id === 'att-1' ? { ok: true as const, url: 'file:///data/blob' } : { ok: false as const, reason: 'Not downloaded.' }));
    const h = harness({}, { openAttachment });
    await h.ready();
    await h.toNative({ type: 'request-attachment', requestId: 'r1', attachmentId: 'att-1' });
    await h.toNative({ type: 'request-attachment', requestId: 'r2', attachmentId: 'att-2' });
    expect(h.ofType('attachment-result')).toEqual([
      { type: 'attachment-result', requestId: 'r1', ok: true, url: 'file:///data/blob' },
      { type: 'attachment-result', requestId: 'r2', ok: false, reason: 'Not downloaded.' },
    ]);
    const bare = harness();
    await bare.ready();
    await bare.toNative({ type: 'request-attachment', requestId: 'r3', attachmentId: 'att-1' });
    expect(bare.ofType('attachment-result')[0]).toMatchObject({ ok: false });
  });

  it('a slow attachment fetch does not hold back the next update', async () => {
    let release!: () => void;
    const openAttachment = (): Promise<{ ok: true; url: string }> => new Promise(resolve => { release = () => resolve({ ok: true, url: 'file:///x' }); });
    const h = harness({}, { openAttachment });
    await h.ready();
    const pending = h.toNative({ type: 'request-attachment', requestId: 'r1', attachmentId: 'a' });
    await h.toNative({ type: 'update', seq: 1, updateBase64: bytesToBase64(bytes(1)), passages: [], links: [] });
    expect(h.appended).toHaveLength(1);
    release();
    await pending;
    expect(h.ofType('attachment-result')).toHaveLength(1);
  });
});

describe('lifecycle', () => {
  it('does nothing after dispose and unsubscribes from the replica', async () => {
    const h = harness();
    await h.ready();
    const count = h.posted.length;
    h.controller.dispose();
    expect(h.listeners.size).toBe(0);
    await h.toNative({ type: 'update', seq: 1, updateBase64: bytesToBase64(bytes(1)), passages: [], links: [] });
    expect(h.appended).toEqual([]);
    expect(h.posted).toHaveLength(count);
  });

  it('notifies subscribers of status changes', async () => {
    const h = harness();
    const seen: string[] = [];
    h.controller.subscribe(status => seen.push(status.phase));
    await h.ready();
    expect(seen).toContain('open');
  });
});

describe('update-required (editor schema version 2, PD-223)', () => {
  it('falls back to the read-only text with "Update DUDE to edit this note." and tells the editor to stay read-only', async () => {
    const h = harness();
    await h.ready();
    expect(h.controller.status()).toMatchObject({ phase: 'open', editable: true });
    await h.toNative({ type: 'update-required', documentVersion: 3, supportedVersion: 2 });
    expect(h.controller.status()).toMatchObject({ phase: 'unavailable', editable: false, readOnlyReason: 'update-required', unavailable: 'update-required' });
    expect(h.posted.at(-1)).toEqual({ type: 'set-read-only', readOnly: true });
    expect(fallbackNote(h.controller.status().unavailable, EDITOR_UNAVAILABLE_NOTICE)).toBe('Update DUDE to edit this note.');
    // Nothing the editor says afterwards is stored, and sync does not hand it more.
    const before = h.appended.length;
    await h.toNative({ type: 'update', seq: 1, updateBase64: bytesToBase64(bytes(1)), passages: [], links: [] });
    expect(h.appended.length).toBe(before);
  });

  it('opens again (and asks again) when the page reloads', async () => {
    const h = harness();
    await h.ready();
    await h.toNative({ type: 'update-required', documentVersion: 3, supportedVersion: 2 });
    await h.ready();
    expect(h.controller.status()).toMatchObject({ phase: 'open', editable: true, unavailable: null });
  });

  it('ignores an update-required that arrives before the editor was opened, and accepts the ink messages without effect', async () => {
    const h = harness();
    await h.toNative({ type: 'update-required', documentVersion: 3, supportedVersion: 2 });
    expect(h.controller.status().phase).toBe('waiting');
    await h.ready();
    const posted = h.posted.length;
    await h.toNative({ type: 'ink-rect', blockId: 'b1', visible: true, x: 0, y: 0, width: 300, height: 200, scale: 2 });
    await h.toNative({ type: 'ink-ack', blockId: 'b1', strokeId: 's1' });
    await h.toNative({ type: 'ink-cancel', blockId: 'b1', strokeId: 's1', reason: 'limit' });
    expect(h.posted.length).toBe(posted);
    expect(h.controller.status()).toMatchObject({ phase: 'open', editable: true, banner: null });
  });
});


describe('ink (Milestone 971, PD-222)', () => {
  const FOREGROUND = '#e6e6e6';
  const AUTO_ARGB = 0xffe6e6e6;
  function inkHarness(initial: Partial<FakeState> = {}) {
    const calls: string[] = [];
    const ink: InkNativeHandoff = { ack: id => calls.push(`ack:${id}`), cancel: id => calls.push(`cancel:${id}`) };
    const h = harness(initial, { ink, foregroundHex: () => FOREGROUND, inkAckTimeoutMs: 0 });
    const rect = (blockId = 'blk1', visible = true) => h.toNative({ type: 'ink-rect', blockId, visible, x: 8, y: 120.5, width: 300, height: 240, scale: 2.625 });
    const stroke = (overrides: Partial<NativeStrokeEvent> = {}): NativeStrokeEvent => ({
      strokeId: 's1', tool: 'pen', brush: 'pressure-pen', size: 2.4, colour: AUTO_ARGB, startTime: 1_765_000_000_123, count: 3, truncated: false,
      x: [10.123456, 11, 12], y: [20, 21.5, 22], t: [0, 8, 17], pressure: [0.123456, 0.5, 0.2], tilt: [0.1, 0.1, 0.1], orientation: [1, 1, 1], ...overrides,
    });
    return { ...h, calls, rect, stroke };
  }

  it('enables the wet layer only while the note is writable, ink mode is on with a drawing tool and a visible rect was reported', async () => {
    const h = inkHarness();
    expect(h.controller.ink().enabled).toBe(false);
    await h.ready();
    h.controller.setInkTool(paletteToolSettings(selectTool(INITIAL_PALETTE, 'pen')));
    expect(h.controller.ink()).toMatchObject({ enabled: false, rect: null, inking: true });
    await h.rect();
    expect(h.controller.ink()).toMatchObject({ enabled: true, rect: { x: 8, y: 120.5, width: 300, height: 240 }, scale: 2.625, blockId: 'blk1', wet: { tool: 'pen', size: 2.4, argb: AUTO_ARGB } });
    // A hidden rect, a tool without wet drawing and ink mode off each disable it again.
    await h.rect('blk1', false);
    expect(h.controller.ink()).toMatchObject({ enabled: false, rect: null });
    await h.rect();
    h.controller.setInkTool(paletteToolSettings(selectTool(INITIAL_PALETTE, 'eraser')));
    expect(h.controller.ink()).toMatchObject({ enabled: false, inking: true });
    h.controller.setInkTool({ ...paletteToolSettings(INITIAL_PALETTE), active: false });
    expect(h.controller.ink()).toMatchObject({ enabled: false, inking: false });
  });

  it('is disabled in a read-only note, after update-required and when the editor failed, and drops what it forwarded', async () => {
    for (const setup of [
      async (h: ReturnType<typeof inkHarness>) => { h.state.item = item({ trashedAt: T0 }); await h.ready(); },
      async (h: ReturnType<typeof inkHarness>) => { await h.ready(); await h.toNative({ type: 'update-required', documentVersion: 3, supportedVersion: 2 }); },
    ]) {
      const h = inkHarness();
      await setup(h);
      h.controller.setInkTool(paletteToolSettings(selectTool(INITIAL_PALETTE, 'pen')));
      await h.rect();
      expect(h.controller.ink()).toMatchObject({ enabled: false, rect: null, inking: false });
      h.controller.nativeStrokeFinished(h.stroke());
      expect(h.calls).toEqual(['cancel:s1']);
      expect(h.ofType('ink-stroke-columns')).toEqual([]);
    }
    const failed = inkHarness();
    await failed.ready();
    failed.controller.setInkTool(paletteToolSettings(selectTool(INITIAL_PALETTE, 'pen')));
    await failed.rect();
    expect(failed.controller.ink().enabled).toBe(true);
    failed.controller.webViewFailed('render-process-gone');
    expect(failed.controller.ink()).toMatchObject({ enabled: false, rect: null });
  });

  it('is disabled without a native module (no ink option): the pen stays plain input and the ink messages are ignored', async () => {
    const h = harness();
    await h.ready();
    h.controller.setInkTool(paletteToolSettings(selectTool(INITIAL_PALETTE, 'pen')));
    await h.toNative({ type: 'ink-rect', blockId: 'b', visible: true, x: 0, y: 0, width: 10, height: 10, scale: 1 });
    expect(h.controller.ink()).toMatchObject({ enabled: false, rect: null });
    h.controller.inkCommand('undo');
    expect(h.ofType('ink-command')).toEqual([]);
  });

  it('forwards a finished stroke once as ink-stroke-columns, `auto` stays auto, rounded columns, and acks only after the editor acknowledges', async () => {
    const h = inkHarness();
    await h.ready();
    h.controller.setInkTool(paletteToolSettings(selectTool(INITIAL_PALETTE, 'pen')));
    await h.rect();
    h.controller.nativeStrokeFinished(h.stroke());
    h.controller.nativeStrokeFinished(h.stroke());
    expect(h.ofType('ink-stroke-columns')).toEqual([{
      type: 'ink-stroke-columns', blockId: 'blk1', strokeId: 's1', tool: 'pen', brush: 'pressure-pen', size: 2.4, startTime: 1_765_000_000_123, count: 3,
      x: [10.123, 11, 12], y: [20, 21.5, 22], t: [0, 8, 17], pressure: [0.1235, 0.5, 0.2], tilt: [0.1, 0.1, 0.1], orientation: [1, 1, 1],
    }]);
    expect(h.calls).toEqual([]);
    await h.toNative({ type: 'ink-ack', blockId: 'blk1', strokeId: 's1' });
    expect(h.calls).toEqual(['ack:s1']);
    // A second acknowledgement for the same stroke does nothing, and neither does one for a stroke that was never forwarded.
    await h.toNative({ type: 'ink-ack', blockId: 'blk1', strokeId: 's1' });
    await h.toNative({ type: 'ink-ack', blockId: 'blk1', strokeId: 'unknown' });
    await h.toNative({ type: 'ink-cancel', blockId: 'blk1', strokeId: 'unknown', reason: 'limit' });
    expect(h.calls).toEqual(['ack:s1']);
    // Once acknowledged, the same stroke ID may be forwarded again (it is a new stroke from the module's point of view only if the module reuses an ID; it never does).
  });

  it('stores a fixed colour as the colour it is, even when it equals the theme foreground, and a translucent one with its alpha', async () => {
    const h = inkHarness();
    await h.ready();
    const red = selectColour(selectTool(INITIAL_PALETTE, 'pen'), '#d32f2f');
    h.controller.setInkTool(paletteToolSettings(red));
    await h.rect();
    h.controller.nativeStrokeFinished(h.stroke({ strokeId: 'red', colour: 0xffd32f2f }));
    // The palette is auto again, but a stroke that came back with a fixed colour keeps it.
    h.controller.setInkTool(paletteToolSettings(INITIAL_PALETTE));
    h.controller.nativeStrokeFinished(h.stroke({ strokeId: 'fixed-equal', colour: AUTO_ARGB }));
    h.controller.setInkTool(paletteToolSettings(selectColour(selectTool(INITIAL_PALETTE, 'highlighter'), '#ff408166')));
    h.controller.nativeStrokeFinished(h.stroke({ strokeId: 'hl', tool: 'highlighter', brush: 'highlighter', size: 16, colour: 0x66ff4081, truncated: true }));
    const sent = h.ofType('ink-stroke-columns');
    expect(sent.map(m => [m.strokeId, m.color, m.tool, m.truncated])).toEqual([['red', '#d32f2f', 'pen', undefined], ['fixed-equal', undefined, 'pen', undefined], ['hl', '#ff408166', 'highlighter', true]]);
  });

  it('routes the editor cancel to the native cancel, and a native cancel of a stroke only cleans up', async () => {
    const h = inkHarness();
    await h.ready();
    h.controller.setInkTool(paletteToolSettings(selectTool(INITIAL_PALETTE, 'pen')));
    await h.rect();
    h.controller.nativeStrokeFinished(h.stroke({ strokeId: 'a' }));
    h.controller.nativeStrokeFinished(h.stroke({ strokeId: 'b' }));
    await h.toNative({ type: 'ink-cancel', blockId: 'blk1', strokeId: 'a', reason: 'limit' });
    expect(h.calls).toEqual(['cancel:a']);
    const sentBefore = h.posted.length;
    h.controller.nativeStrokeCancelled('b');
    expect(h.posted.length).toBe(sentBefore);
    // `b` was cleaned up, so a late acknowledgement is ignored.
    await h.toNative({ type: 'ink-ack', blockId: 'blk1', strokeId: 'b' });
    expect(h.calls).toEqual(['cancel:a']);
  });

  it('cancels a stroke at once when no container is under it or the event is malformed, and never forwards it', async () => {
    const h = inkHarness();
    await h.ready();
    h.controller.nativeStrokeFinished(h.stroke({ strokeId: 'norect' }));
    await h.rect();
    for (const bad of [
      h.stroke({ strokeId: 'short', x: [1, 2] }), h.stroke({ strokeId: 'nan', y: [1, Number.NaN, 3] }), h.stroke({ strokeId: 'tool', tool: 'eraser' }), h.stroke({ strokeId: 'count', count: 0 }),
      h.stroke({ strokeId: 'huge', count: 100_000 }), h.stroke({ strokeId: 'colour', colour: -5 }), { ...h.stroke(), strokeId: 7 as unknown as string },
    ]) h.controller.nativeStrokeFinished(bad);
    expect(h.ofType('ink-stroke-columns')).toEqual([]);
    expect(h.calls).toEqual(['cancel:norect', 'cancel:short', 'cancel:nan', 'cancel:tool', 'cancel:count', 'cancel:huge', 'cancel:colour']);
  });

  it('drops the wet copy of a stroke the editor never acknowledges, and of everything pending when the page reloads or closes', async () => {
    vi.useFakeTimers();
    try {
      const calls: string[] = [];
      const h = harness({}, { ink: { ack: id => calls.push(`ack:${id}`), cancel: id => calls.push(`cancel:${id}`) }, inkAckTimeoutMs: 5000 });
      await h.ready();
      h.controller.setInkTool(paletteToolSettings(selectTool(INITIAL_PALETTE, 'pen')));
      await h.toNative({ type: 'ink-rect', blockId: 'blk1', visible: true, x: 0, y: 0, width: 100, height: 100, scale: 2 });
      const event = (strokeId: string): NativeStrokeEvent => ({ strokeId, tool: 'pen', brush: 'pressure-pen', size: 2.4, colour: null, startTime: 1, count: 1, x: [1], y: [1], t: [0], pressure: [0.5], tilt: [0], orientation: [0] });
      h.controller.nativeStrokeFinished(event('slow'));
      vi.advanceTimersByTime(5001);
      expect(calls).toEqual(['cancel:slow']);
      h.controller.nativeStrokeFinished(event('reload'));
      await h.ready();
      expect(calls).toEqual(['cancel:slow', 'cancel:reload']);
      expect(h.controller.ink().rect).toBeNull();
      h.controller.nativeStrokeFinished(event('close'));
      h.controller.dispose();
      expect(calls).toEqual(['cancel:slow', 'cancel:reload', 'cancel:close']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends the tool to the editor, and again when the page reloads', async () => {
    const h = inkHarness();
    h.controller.setInkTool(paletteToolSettings(selectTool(INITIAL_PALETTE, 'highlighter')));
    expect(h.ofType('ink-tool')).toEqual([]);
    await h.ready();
    expect(h.ofType('ink-tool')).toEqual([{ type: 'ink-tool', active: true, tool: 'highlighter', brush: 'highlighter', size: 16, color: '#ffe60066' }]);
    h.controller.setInkTool(paletteToolSettings(selectTool(INITIAL_PALETTE, 'eraser')));
    expect(h.ofType('ink-tool').at(-1)).toMatchObject({ tool: 'eraser', active: true });
    await h.ready();
    expect(h.ofType('ink-tool')).toHaveLength(3);
  });

  it('sends palette commands only while the note can be edited, and set-paper carries its paper', async () => {
    const h = inkHarness();
    h.controller.inkCommand('undo');
    await h.ready();
    h.controller.inkCommand('undo');
    h.controller.inkCommand('insert-block');
    h.controller.inkCommand('set-paper', 'ruled');
    expect(h.ofType('ink-command')).toEqual([{ type: 'ink-command', command: 'undo' }, { type: 'ink-command', command: 'insert-block' }, { type: 'ink-command', command: 'set-paper', paper: 'ruled' }]);
    h.controller.inkCommand('set-paper');
    expect(h.ofType('ink-command')).toHaveLength(3);
    const readOnly = inkHarness({ item: item({ trashedAt: T0 }) });
    await readOnly.ready();
    readOnly.controller.inkCommand('undo');
    expect(readOnly.ofType('ink-command')).toEqual([]);
  });

  it('forwards the side-button eraser samples as ink-pointer to the block under the pen, in chunks, and nothing without a rect', async () => {
    const h = inkHarness();
    await h.ready();
    h.controller.nativeEraserGesture({ phase: 'down', x: [1], y: [2] });
    expect(h.ofType('ink-pointer')).toEqual([]);
    await h.rect();
    h.controller.nativeEraserGesture({ phase: 'down', x: [1.234, 2], y: [2, 3.456], t: [0, 1], pressure: [1, 1] } as never);
    h.controller.nativeEraserGesture({ phase: 'move', x: [3], y: [4] });
    h.controller.nativeEraserGesture({ phase: 'up', x: [5], y: [6] });
    h.controller.nativeEraserGesture({ phase: 'cancel', x: [], y: [] });
    h.controller.nativeEraserGesture({ phase: 'hover', x: [1], y: [1] });
    h.controller.nativeEraserGesture({ phase: 'move', x: [1, 2], y: [1] });
    expect(h.ofType('ink-pointer')).toEqual([
      { type: 'ink-pointer', blockId: 'blk1', phase: 'down', x: [1.23, 2], y: [2, 3.46] },
      { type: 'ink-pointer', blockId: 'blk1', phase: 'move', x: [3], y: [4] },
      { type: 'ink-pointer', blockId: 'blk1', phase: 'up', x: [5], y: [6] },
      { type: 'ink-pointer', blockId: 'blk1', phase: 'cancel', x: [], y: [] },
    ]);
    const big = Array.from({ length: 1100 }, (_, i) => i);
    expect(eraserMessages('b', { phase: 'down', x: big, y: big }).map(m => m.type === 'ink-pointer' && [m.phase, m.x.length])).toEqual([['down', 512], ['move', 512], ['move', 76]]);
    expect(eraserMessages('b', { phase: 'up', x: big, y: big }).map(m => m.type === 'ink-pointer' && m.phase)).toEqual(['move', 'move', 'up']);
  });

  it('notifies ink subscribers only when the state changed', async () => {
    const h = inkHarness();
    const seen: boolean[] = [];
    h.controller.subscribeInk(state => seen.push(state.enabled));
    await h.ready();
    h.controller.setInkTool(paletteToolSettings(selectTool(INITIAL_PALETTE, 'pen')));
    await h.rect();
    await h.rect();
    await h.rect('blk1', false);
    // Ink mode turning on (still no rect), the rect arriving, the rect hiding; a repeated rect changes nothing.
    expect(seen).toEqual([false, true, false]);
  });

  it('strokeColumnsMessage is null for a malformed event and clamps a float32 sliver past PI/2', () => {
    const good = { strokeId: 's', tool: 'pen', brush: 'marker', size: 3, colour: null, startTime: 5, count: 1, x: [1], y: [2], t: [0], pressure: [1.0000001], tilt: [1.5707964], orientation: [6.2831855] };
    expect(strokeColumnsMessage('b', 's', good, undefined, null)).toMatchObject({ pressure: [1], tilt: [1.5708], orientation: [6.2832] });
    expect(strokeColumnsMessage('b', 's', { ...good, brush: 'airbrush' }, undefined, null)).toBeNull();
    expect(strokeColumnsMessage('b', 's', { ...good, x: 'nope' }, undefined, null)).toBeNull();
    expect(strokeColumnsMessage('b', 's', { ...good, size: '3' }, undefined, null)).toBeNull();
  });
});

describe('ink on the canvas (Milestone 992 part B, PD-222, PD-233)', () => {
  const FOREGROUND = '#e6e6e6';
  const AUTO_ARGB = 0xffe6e6e6;
  const VIEW = { x: 0, y: 56, width: 400, height: 700, scale: 2.625, tx: -120.5, ty: 40, zoom: 1.5 };
  function canvasHarness(kind: 'note' | 'canvas' = 'canvas') {
    const calls: string[] = [];
    const ink: InkNativeHandoff = { ack: id => calls.push(`ack:${id}`), cancel: id => calls.push(`cancel:${id}`) };
    const h = harness({}, { ink, foregroundHex: () => FOREGROUND, inkAckTimeoutMs: 0, containerKind: kind });
    const rect = (over: Partial<typeof VIEW> & { visible?: boolean } = {}) => h.toNative({ type: 'canvas-ink-rect', visible: true, ...VIEW, ...over });
    const stroke = (over: Record<string, unknown> = {}): NativeStrokeEvent => ({
      strokeId: 's1', tool: 'pen', brush: 'pressure-pen', size: 1.6, colour: AUTO_ARGB, startTime: 1_765_000_000_123, count: 3, truncated: false,
      x: [10.123456, 11, 12], y: [20, 21.5, 22], t: [0, 8, 17], pressure: [0.5, 0.5, 0.2], tilt: [0.1, 0.1, 0.1], orientation: [1, 1, 1],
      viewLeft: VIEW.x, viewTop: VIEW.y, viewWidth: VIEW.width, viewHeight: VIEW.height, pixelRatio: VIEW.scale, tx: VIEW.tx, ty: VIEW.ty, zoom: VIEW.zoom, ...over,
    });
    return { ...h, calls, rect, stroke };
  }
  const pen = () => paletteToolSettings(selectTool(INITIAL_PALETTE, 'pen'));

  it('gives native the canvas rect, the camera and the brush in canvas units (the palette width divided by the zoom)', async () => {
    const h = canvasHarness();
    await h.ready();
    h.controller.setInkTool(pen());
    expect(h.controller.ink()).toMatchObject({ enabled: false, canvas: null });
    await h.rect();
    const state = h.controller.ink();
    expect(state).toMatchObject({ enabled: true, rect: { x: 0, y: 56, width: 400, height: 700 }, scale: 2.625, blockId: null, canvas: { tx: -120.5, ty: 40, zoom: 1.5 } });
    // the palette's medium pen is 2.4 screen px; at zoom 1.5 it is 1.6 canvas units, and native draws 1.6 * 1.5 = 2.4 px again
    expect(state.wet?.size).toBe(Math.round(2.4 / 1.5 * 1024) / 1024);
    expect(nativeInkProps(state, 3)).toMatchObject({ enabled: true, brushSize: Math.round(2.4 / 1.5 * 1024) / 1024, pixelRatio: 2.625, canvasView: { tx: -120.5, ty: 40, zoom: 1.5 } });
    await h.rect({ zoom: 3 });
    expect(h.controller.ink().wet?.size).toBe(Math.round(0.8 * 1024) / 1024);
    await h.rect({ visible: false });
    expect(h.controller.ink()).toMatchObject({ enabled: false, rect: null, canvas: null });
  });

  it('forwards a finished stroke once as canvas-ink-stroke with the pen-down snapshot, and acks only after the page does', async () => {
    const h = canvasHarness();
    await h.ready();
    h.controller.setInkTool(pen());
    await h.rect();
    h.controller.nativeStrokeFinished(h.stroke());
    h.controller.nativeStrokeFinished(h.stroke());
    expect(h.ofType('canvas-ink-stroke')).toEqual([{
      type: 'canvas-ink-stroke', strokeId: 's1', tool: 'pen', brush: 'pressure-pen', size: 1.6, startTime: 1_765_000_000_123, count: 3,
      x: [10.123, 11, 12], y: [20, 21.5, 22], t: [0, 8, 17], pressure: [0.5, 0.5, 0.2], tilt: [0.1, 0.1, 0.1], orientation: [1, 1, 1],
      viewLeft: 0, viewTop: 56, viewWidth: 400, viewHeight: 700, pixelRatio: 2.625, tx: -120.5, ty: 40, zoom: 1.5,
    }]);
    expect(h.ofType('ink-stroke-columns')).toEqual([]);
    expect(h.calls).toEqual([]);
    await h.toNative({ type: 'canvas-ink-ack', strokeId: 's1' });
    await h.toNative({ type: 'canvas-ink-ack', strokeId: 's1' });
    await h.toNative({ type: 'canvas-ink-ack', strokeId: 'unknown' });
    expect(h.calls).toEqual(['ack:s1']);
  });

  it('cancels a stroke whose snapshot is not the current camera (a pan or zoom during the stroke) and never sends it', async () => {
    const h = canvasHarness();
    await h.ready();
    h.controller.setInkTool(pen());
    await h.rect();
    const before = h.posted.length;
    for (const over of [{ tx: -100 }, { zoom: 2 }, { viewWidth: 399 }, { pixelRatio: 3 }, { viewTop: 57 }]) h.controller.nativeStrokeFinished(h.stroke({ strokeId: `x${JSON.stringify(over)}`, ...over }));
    expect(h.posted.length).toBe(before);
    expect(h.calls).toHaveLength(5);
    expect(h.calls.every(c => c.startsWith('cancel:'))).toBe(true);
    // a camera the page moved on to after the stroke started
    h.calls.length = 0;
    await h.rect({ tx: -130 });
    h.controller.nativeStrokeFinished(h.stroke({ strokeId: 'late' }));
    expect(h.calls).toEqual(['cancel:late']);
    expect(h.ofType('canvas-ink-stroke')).toEqual([]);
  });

  it('drops hostile strokes: a missing or damaged snapshot, a size outside the canvas range, bad columns, no view, a hidden view', async () => {
    const h = canvasHarness();
    await h.ready();
    h.controller.setInkTool(pen());
    const hostile: Array<Record<string, unknown>> = [
      { zoom: undefined }, { tx: Number.NaN }, { zoom: Number.POSITIVE_INFINITY }, { viewWidth: '400' }, { size: 0.01 }, { size: 641 }, { size: Number.NaN }, { count: 4 }, { count: 0 }, { x: [1, 2] }, { tool: 'eraser' }, { strokeId: '' }, { colour: -1 },
    ];
    // no view reported yet: every stroke is dropped
    h.controller.nativeStrokeFinished(h.stroke({ strokeId: 'no-view' }));
    await h.rect();
    for (const [i, over] of hostile.entries()) h.controller.nativeStrokeFinished(h.stroke({ strokeId: `h${i}`, ...over }));
    await h.rect({ visible: false });
    h.controller.nativeStrokeFinished(h.stroke({ strokeId: 'hidden' }));
    expect(h.ofType('canvas-ink-stroke')).toEqual([]);
    expect(h.calls.filter(c => c.startsWith('cancel:')).length).toBe(hostile.length - 1 + 2);
  });

  it('refuses a canvas report with an out-of-range zoom or camera even if it bypassed the parser, and keeps the previous view out of it', async () => {
    const h = canvasHarness();
    await h.ready();
    h.controller.setInkTool(pen());
    await h.rect();
    for (const over of [{ zoom: 0.05 }, { zoom: 9 }, { zoom: Number.NaN }, { width: -5 }, { scale: 0 }, { scale: 99 }, { tx: 1e9 }]) {
      // the parser refuses these frames, so the controller never sees them from the page; encode errors surface as thrown spec errors
      await expect(h.rect(over)).rejects.toThrow();
    }
    expect(h.controller.ink().canvas).toEqual({ tx: -120.5, ty: 40, zoom: 1.5 });
    // a report the parser lets through but that has no area hides the wet layer instead of handing native a view it cannot use
    await h.rect({ height: 0 });
    expect(h.controller.ink()).toMatchObject({ enabled: false, canvas: null, rect: null });
  });

  it('ignores the other container kind in both directions', async () => {
    const note = canvasHarness('note');
    await note.ready();
    note.controller.setInkTool(pen());
    await note.rect();
    expect(note.controller.ink()).toMatchObject({ enabled: false, canvas: null, rect: null });
    note.controller.nativeStrokeFinished(note.stroke());
    expect(note.ofType('canvas-ink-stroke')).toEqual([]);
    await note.toNative({ type: 'canvas-ink-ack', strokeId: 's1' });

    const canvas = canvasHarness('canvas');
    await canvas.ready();
    canvas.controller.setInkTool(pen());
    await canvas.toNative({ type: 'ink-rect', blockId: 'blk1', visible: true, x: 8, y: 120.5, width: 300, height: 240, scale: 2.625 });
    expect(canvas.controller.ink()).toMatchObject({ enabled: false, rect: null });
    await canvas.rect();
    canvas.controller.nativeStrokeFinished(canvas.stroke({ strokeId: 'c1' }));
    // a note acknowledgement or cancel for a canvas stroke does nothing, and the canvas one does
    await canvas.toNative({ type: 'ink-ack', blockId: 'canvas', strokeId: 'c1' });
    await canvas.toNative({ type: 'ink-cancel', blockId: 'canvas', strokeId: 'c1', reason: 'limit' });
    expect(canvas.calls).toEqual([]);
    await canvas.toNative({ type: 'canvas-ink-cancel', strokeId: 'c1', reason: 'gesture' });
    expect(canvas.calls).toEqual(['cancel:c1']);
  });

  it('removes the wet copy of every forwarded stroke when the note closes or reloads, and clears the camera', async () => {
    const h = canvasHarness();
    await h.ready();
    h.controller.setInkTool(pen());
    await h.rect();
    h.controller.nativeStrokeFinished(h.stroke({ strokeId: 'a' }));
    await h.ready();
    expect(h.calls).toEqual(['cancel:a']);
    expect(h.controller.ink().canvas).toBeNull();
    await h.rect();
    h.controller.webViewFailed('error');
    expect(h.controller.ink()).toMatchObject({ enabled: false, canvas: null });
  });
});

describe('images over the bridge (Milestone 972, PD-223, PD-236)', () => {
  const SHA = 'ab'.repeat(32);
  const OTHER = 'cd'.repeat(32);
  const ascii = (text: string): number[] => [...text].map(c => c.charCodeAt(0));
  const be32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const png = (total: number, width = 40, height = 30): Uint8Array => {
    const out = new Uint8Array(total);
    out.set([0x89, ...ascii('PNG'), 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, ...ascii('IHDR'), ...be32(width), ...be32(height), 8, 6, 0, 0, 0]);
    return out;
  };
  const attachment = (overrides: Partial<AttachmentRow> = {}): AttachmentRow => ({
    id: 'att-1', itemId: 'note-1', sha256: SHA, name: 'cat.png', mediaType: 'image/png', size: 100, role: 'attachment', trashedAt: null, createdAt: T0, blob: 'present', ...overrides,
  });

  function imageHarness(rows: AttachmentRow[], blobs: Record<string, Uint8Array>, options: { itemType?: string; online?: boolean } = {}) {
    const fetched: string[] = [];
    const store = new Map(Object.entries(blobs));
    const images: ImageSourceDeps = {
      replica: { getItem: async () => ({ type: (options.itemType ?? 'note') as 'note' }), listAttachments: async id => rows.filter(r => r.itemId === id) },
      files: { read: async (sha, offset, length) => store.get(sha)?.slice(offset, offset + length) ?? null },
      fetchAttachment: () => (options.online === false ? null : async (id: string) => { fetched.push(id); }),
    };
    const h = harness({}, { images, imageYieldMs: 0 });
    const request = async (sha: string, requestId = 'r1'): Promise<void> => { await h.toNative({ type: 'image-request', requestId, sha256: sha }); };
    return { ...h, request, fetched };
  }

  it('answers an attachment of the open note with image-data frames, typed from the bytes', async () => {
    const h = imageHarness([attachment()], { [SHA]: png(100) });
    await h.ready();
    await h.request(SHA);
    expect(h.ofType('image-data')).toEqual([{ type: 'image-data', requestId: 'r1', sha256: SHA, mime: 'image/png', index: 0, count: 1, totalBytes: 100, dataBase64: bytesToBase64(png(100)) }]);
    expect(h.ofType('image-error')).toEqual([]);
  });

  it('chunks a large picture in order, every chunk but the last at the chunk size', async () => {
    const size = BRIDGE_IMAGE_CHUNK_BYTES * 9 + 17;
    const h = imageHarness([attachment({ size })], { [SHA]: png(size) });
    await h.ready();
    await h.request(SHA);
    const frames = h.ofType('image-data');
    expect(frames.map(f => f.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(frames.every(f => f.count === 10 && f.totalBytes === size && f.requestId === 'r1')).toBe(true);
    expect(frames.slice(0, 9).every(f => base64ToBytes(f.dataBase64).byteLength === BRIDGE_IMAGE_CHUNK_BYTES)).toBe(true);
    expect(base64ToBytes(frames[9]!.dataBase64).byteLength).toBe(17);
  });

  it('refuses another item\'s picture, a vault or file item, an unknown hash and a trashed attachment: image-error not-attached, nothing served', async () => {
    const rows = [attachment(), attachment({ id: 'att-2', itemId: 'note-2', sha256: OTHER }), attachment({ id: 'att-3', sha256: 'ef'.repeat(32), trashedAt: T0 })];
    const blobs = { [SHA]: png(100), [OTHER]: png(100), ['ef'.repeat(32)]: png(100) };
    const h = imageHarness(rows, blobs);
    await h.ready();
    await h.request(OTHER, 'a');
    await h.request('01'.repeat(32), 'b');
    await h.request('ef'.repeat(32), 'c');
    expect(h.ofType('image-error')).toEqual([
      { type: 'image-error', requestId: 'a', reason: 'not-attached' },
      { type: 'image-error', requestId: 'b', reason: 'not-attached' },
      { type: 'image-error', requestId: 'c', reason: 'not-attached' },
    ]);
    expect(h.ofType('image-data')).toEqual([]);
    const vault = imageHarness([attachment()], { [SHA]: png(100) }, { itemType: 'vault' });
    await vault.ready();
    await vault.request(SHA);
    expect(vault.ofType('image-error')).toEqual([{ type: 'image-error', requestId: 'r1', reason: 'not-attached' }]);
    expect(vault.ofType('image-data')).toEqual([]);
  });

  it('downloads an uncached picture through the sync path before answering, and says not-cached when it cannot', async () => {
    const rows = [attachment({ blob: 'absent' })];
    const blobs: Record<string, Uint8Array> = {};
    const h = imageHarness(rows, blobs);
    await h.ready();
    await h.request(SHA);
    expect(h.ofType('image-error')).toEqual([{ type: 'image-error', requestId: 'r1', reason: 'not-cached' }]);
    expect(h.fetched).toEqual(['att-1']);
    const offline = imageHarness(rows, blobs, { online: false });
    await offline.ready();
    await offline.request(SHA);
    expect(offline.ofType('image-error')).toEqual([{ type: 'image-error', requestId: 'r1', reason: 'not-cached' }]);
  });

  it('answers too-large for a record over 50 MiB and type for SVG, whatever the stored media type says', async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
    const h = imageHarness([attachment({ size: 50 * 1024 * 1024 + 1 }), attachment({ id: 'att-2', sha256: OTHER, size: svg.byteLength, mediaType: 'image/png', name: 'x.png' })], { [SHA]: png(100), [OTHER]: svg });
    await h.ready();
    await h.request(SHA, 'big');
    await h.request(OTHER, 'svg');
    expect(h.ofType('image-error')).toEqual([{ type: 'image-error', requestId: 'big', reason: 'too-large' }, { type: 'image-error', requestId: 'svg', reason: 'type' }]);
  });

  it('answers unavailable with no image source, and before the note is open', async () => {
    const h = harness();
    await h.ready();
    await h.toNative({ type: 'image-request', requestId: 'x', sha256: SHA });
    expect(h.ofType('image-error')).toEqual([{ type: 'image-error', requestId: 'x', reason: 'unavailable' }]);
    const closed = imageHarness([attachment()], { [SHA]: png(100) });
    await closed.request(SHA, 'early');
    expect(closed.ofType('image-error')).toEqual([{ type: 'image-error', requestId: 'early', reason: 'unavailable' }]);
  });

  it('refuses a malformed request frame without answering it', async () => {
    const h = imageHarness([attachment()], { [SHA]: png(100) });
    await h.ready();
    await h.controller.receive(JSON.stringify({ v: BRIDGE_PROTOCOL_VERSION, type: 'image-request', requestId: 'r', sha256: '../../etc/passwd' }));
    await h.controller.receive(JSON.stringify({ v: BRIDGE_PROTOCOL_VERSION, type: 'image-request', requestId: 'r', sha256: SHA, itemId: 'note-2' }));
    expect(h.ofType('image-data')).toEqual([]);
    expect(h.ofType('image-error')).toEqual([]);
  });

  it('stops sending chunks when the controller is disposed mid-answer', async () => {
    const size = BRIDGE_IMAGE_CHUNK_BYTES * 20;
    const h = imageHarness([attachment({ size })], { [SHA]: png(size) });
    await h.ready();
    const pending = h.request(SHA);
    h.controller.dispose();
    await pending;
    expect(h.ofType('image-data').length).toBeLessThan(20);
  });

  it('insertImage sends insert-image to a writable open note only, with alt text capped', async () => {
    const h = harness();
    expect(h.controller.insertImage(SHA)).toBe(false);
    await h.ready();
    expect(h.controller.insertImage(SHA, 'A cat')).toBe(true);
    expect(h.controller.insertImage(SHA)).toBe(true);
    expect(h.ofType('insert-image')).toEqual([{ type: 'insert-image', sha256: SHA, alt: 'A cat' }, { type: 'insert-image', sha256: SHA }]);
    const readOnly = harness({ item: item({ trashedAt: T0 }) });
    await readOnly.ready();
    expect(readOnly.controller.insertImage(SHA)).toBe(false);
    expect(readOnly.ofType('insert-image')).toEqual([]);
  });
});

describe('handwriting recognition (Milestone 973, PD-224)', () => {
  const stroke = { id: 's1', x: [1, 2, 3], y: [4, 5, 6], t: [0, 8, 16], startTime: 1000 };
  const recognizeRequest = (requestId = 'rec-1'): ToNativeMessage => ({ type: 'recognize-request', requestId, blockId: 'ink', strokes: [stroke], width: 600, height: 200 });
  const service = (overrides: Partial<NonNullable<EditorHostControllerOptions['handwriting']>> = {}) => {
    const listeners = new Set<(status: { state: 'ready' | 'needs-consent' | 'downloading' | 'unavailable'; modelBytes?: number }) => void>();
    const fake = {
      status: vi.fn(async () => ({ state: 'ready' as const })),
      recognize: vi.fn(async () => ({ lines: [{ text: 'hello' }, { text: 'world' }] })),
      subscribe: (listener: (status: { state: 'ready' | 'needs-consent' | 'downloading' | 'unavailable'; modelBytes?: number }) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      push: (status: { state: 'ready' | 'needs-consent' | 'downloading' | 'unavailable'; modelBytes?: number }) => { for (const l of listeners) l(status); },
      listeners,
      ...overrides,
    };
    return fake;
  };

  it('answers recognizer-status-request from the service and recognize-request with the lines, handing native only the validated strokes', async () => {
    const hw = service();
    const h = harness({}, { handwriting: hw });
    await h.ready();
    await h.toNative({ type: 'recognizer-status-request' });
    expect(h.ofType('recognizer-status')).toEqual([{ type: 'recognizer-status', state: 'ready' }]);
    await h.toNative(recognizeRequest());
    expect(hw.recognize).toHaveBeenCalledWith({ strokes: [stroke], width: 600, height: 200 });
    expect(h.ofType('recognize-result')).toEqual([{ type: 'recognize-result', requestId: 'rec-1', lines: [{ text: 'hello' }, { text: 'world' }] }]);
  });

  it('reports the model size when the engine gave one and passes an error word through', async () => {
    const hw = service({ status: vi.fn(async () => ({ state: 'downloading' as const, modelBytes: 20_000_000 })), recognize: vi.fn(async () => ({ error: 'declined' as const })) });
    const h = harness({}, { handwriting: hw });
    await h.ready();
    await h.toNative({ type: 'recognizer-status-request' });
    await h.toNative(recognizeRequest());
    expect(h.ofType('recognizer-status')).toEqual([{ type: 'recognizer-status', state: 'downloading', modelBytes: 20_000_000 }]);
    expect(h.ofType('recognize-result')).toEqual([{ type: 'recognize-result', requestId: 'rec-1', error: 'declined' }]);
  });

  it('is unavailable without a service, before the note is open, and when the service throws', async () => {
    const none = harness();
    await none.ready();
    await none.toNative({ type: 'recognizer-status-request' });
    await none.toNative(recognizeRequest());
    expect(none.ofType('recognizer-status')).toEqual([{ type: 'recognizer-status', state: 'unavailable' }]);
    expect(none.ofType('recognize-result')).toEqual([{ type: 'recognize-result', requestId: 'rec-1', error: 'unavailable' }]);
    const hw = service({ status: vi.fn(async () => { throw new Error('boom'); }), recognize: vi.fn(async () => { throw new Error('boom with ink'); }) });
    const open = harness({}, { handwriting: hw });
    await open.ready();
    await open.toNative({ type: 'recognizer-status-request' });
    await open.toNative(recognizeRequest('rec-2'));
    expect(open.ofType('recognizer-status')).toEqual([{ type: 'recognizer-status', state: 'unavailable' }]);
    expect(open.ofType('recognize-result')).toEqual([{ type: 'recognize-result', requestId: 'rec-2', error: 'failed' }]);
    const notOpen = harness({}, { handwriting: service() });
    await notOpen.toNative(recognizeRequest('rec-3'));
    expect(notOpen.ofType('recognize-result')).toEqual([{ type: 'recognize-result', requestId: 'rec-3', error: 'unavailable' }]);
  });

  it('answers a result it cannot encode as failed without a banner, and refuses a malformed request before the service', async () => {
    const hw = service({ recognize: vi.fn(async () => ({ lines: Array.from({ length: 300 }, () => ({ text: 'x' })) })) });
    const h = harness({}, { handwriting: hw });
    await h.ready();
    await h.toNative(recognizeRequest('rec-4'));
    expect(h.ofType('recognize-result')).toEqual([{ type: 'recognize-result', requestId: 'rec-4', error: 'failed' }]);
    expect(h.controller.status().banner).toBeNull();
    // A request with a field the bridge does not know is refused by the strict parser and never reaches the service.
    await h.controller.receive(JSON.stringify({ v: BRIDGE_PROTOCOL_VERSION, type: 'recognize-request', requestId: 'r', blockId: 'ink', strokes: [{ ...stroke, pressure: [1, 1, 1] }], width: 600, height: 200 }));
    expect(hw.recognize).toHaveBeenCalledTimes(1);
  });

  it('pushes status changes unasked while the note is open, and stops after dispose', async () => {
    const hw = service();
    const h = harness({}, { handwriting: hw });
    hw.push({ state: 'ready' });
    expect(h.ofType('recognizer-status')).toEqual([]);
    await h.ready();
    hw.push({ state: 'ready' });
    expect(h.ofType('recognizer-status')).toEqual([{ type: 'recognizer-status', state: 'ready' }]);
    h.controller.dispose();
    expect(hw.listeners.size).toBe(0);
  });
});

describe('title-request (a link stores no title, PD-273)', () => {
  it('answers the replica title of the linked item, and no title for one this phone does not hold', async () => {
    const h = harness();
    await h.ready();
    await h.toNative({ type: 'title-request', requestId: 't1', itemId: 'note-2' });
    h.state.item = null;
    await h.toNative({ type: 'title-request', requestId: 't2', itemId: 'note-3' });
    expect(h.ofType('title-response')).toEqual([{ type: 'title-response', requestId: 't1', itemId: 'note-2', title: 'Note' }, { type: 'title-response', requestId: 't2', itemId: 'note-3' }]);
  });
});

import { describe, expect, it } from 'vitest';
import { BRIDGE_PROTOCOL_VERSION, encodeToNative, parseToEditor, type ToEditorMessage, type ToNativeMessage } from '@dude-devtools/savesphere/bridge/index';
import type { PassageRow } from '../query';
import type { ReplicaChange, ReplicaItem } from '../types';
import { changedItemIds, firstLines, loadCardPreview, type CardPreviewDeps } from './card-previews';
import { createEditorHostController, type EditorHostReplica } from './controller';

const T0 = '2026-12-12T10:00:00.000Z';
const item = (over: Partial<ReplicaItem> = {}): ReplicaItem => ({
  id: 'n1', type: 'note', title: 'Plan', pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1, createdAt: T0, updatedAt: T0,
  collectionIds: [], tags: ['a', 'b'], deletedEdit: false, conflictOf: null, createdByDevice: null, inboxAt: null, inboxReason: null, snoozedUntil: null, syncState: 'synced', ...over,
});
const passage = (text: string): PassageRow => ({ blockId: 'b', kind: 'paragraph', text });

function deps(items: Record<string, ReplicaItem | null>, passages: Record<string, PassageRow[]> = {}) {
  const listeners = new Set<(c: ReplicaChange) => void>();
  const asked: string[] = [];
  const d: CardPreviewDeps = {
    replica: {
      getItem: async (id) => { asked.push(id); if (!(id in items)) throw new Error('db'); return items[id] ?? null; },
      listPassages: async (id) => passages[id] ?? [],
      onChange: (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    },
  };
  return { d, asked, emit: (c: ReplicaChange) => listeners.forEach((l) => l(c)), listeners };
}

describe('card previews from the replica (Milestone 993, PD-234)', () => {
  it('a note is ready with its words and first lines, cut to 300 characters', async () => {
    const { d } = deps({ n1: item({ tags: ['a', 'b', 'c', 'd'] }) }, { n1: [passage('First   line'), passage(''), passage('Second')] });
    expect(await loadCardPreview(d, 'n1')).toEqual({ itemId: 'n1', state: 'ready', title: 'Plan', itemType: 'note', tags: ['a', 'b', 'c'], text: 'First line\nSecond' });
    expect(firstLines([passage('x'.repeat(1000))]).length).toBe(300);
    expect(firstLines([passage(`${'x'.repeat(299)}😀`)]).length).toBe(299);
  });

  it('a task, journal, flashcard, person or event card reads as its own kind (Milestone 1021)', async () => {
    for (const type of ['task', 'journal', 'flashcard', 'person', 'event'] as const) {
      const { d } = deps({ x1: item({ id: 'x1', type }) }, { x1: [passage('First line')] });
      expect(await loadCardPreview(d, 'x1')).toMatchObject({ state: 'ready', itemType: type, text: 'First line' });
    }
  });

  it('a file or bookmark card has its words but no body and no thumbnail', async () => {
    const { d } = deps({ f1: item({ id: 'f1', type: 'file' }) }, { f1: [passage('ocr text')] });
    const answer = await loadCardPreview(d, 'f1');
    expect(answer).toMatchObject({ state: 'ready', itemType: 'file' });
    expect(answer.text).toBeUndefined();
    expect(answer.thumbKind).toBeUndefined();
  });

  it('a trashed item is trashed with its title and no body; a missing one is a tombstone; a failed read is unavailable', async () => {
    const { d } = deps({ n1: item({ trashedAt: T0 }), gone: null }, { n1: [passage('secret')] });
    const trashed = await loadCardPreview(d, 'n1');
    expect(trashed).toMatchObject({ state: 'trashed', title: 'Plan' });
    expect(trashed.text).toBeUndefined();
    expect(await loadCardPreview(d, 'gone')).toEqual({ itemId: 'gone', state: 'tombstone' });
    expect(await loadCardPreview(d, 'boom')).toEqual({ itemId: 'boom', state: 'unavailable' });
  });

  it('every answer is accepted by the bridge, and a hostile title is bounded', async () => {
    const { d } = deps({ n1: item({ title: `\u202e${'t'.repeat(900)}`, tags: ['\u0000', 't'.repeat(300)] }) }, { n1: [passage('y'.repeat(900))] });
    const answer = await loadCardPreview(d, 'n1');
    expect(answer.title!.length).toBeLessThanOrEqual(200);
    expect(answer.tags!.every((t) => t.length >= 1 && t.length <= 64)).toBe(true);
    expect(parseToEditor(JSON.stringify({ v: BRIDGE_PROTOCOL_VERSION, type: 'card-preview-response', requestId: 'r', ...answer })).ok).toBe(true);
  });

  it('names the items a replica change touched', () => {
    expect(changedItemIds({ kind: 'items', itemIds: ['a'] })).toEqual(['a']);
    expect(changedItemIds({ kind: 'doc', itemId: 'b' })).toEqual(['b']);
    expect(changedItemIds({ kind: 'state' })).toBeNull();
    expect(changedItemIds({ kind: 'outbox' })).toEqual([]);
  });
});

function controllerFor(cards: CardPreviewDeps | undefined, containerKind: 'note' | 'canvas' = 'canvas') {
  const posted: ToEditorMessage[] = [];
  const replica = { getItem: async () => null, materializeDoc: async () => null, onChange: () => () => undefined } as unknown as EditorHostReplica;
  const controller = createEditorHostController({
    replica, itemId: 'canvas-1', containerKind, ...(cards === undefined ? {} : { cards }),
    post: (frame) => { const parsed = parseToEditor(frame); if (!parsed.ok) throw new Error(parsed.detail); posted.push(parsed.message); },
  });
  const ask = async (message: ToNativeMessage): Promise<void> => { const e = encodeToNative(message); if (!e.ok) throw new Error(e.detail); await controller.receive(e.frame); };
  const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  return { controller, posted, ask, flush };
}

describe('the controller answers card previews (canvas container only)', () => {
  it('answers a request with the same request id and item id, from the replica', async () => {
    const { d } = deps({ n1: item() }, { n1: [passage('Hello')] });
    const h = controllerFor(d);
    await h.ask({ type: 'card-preview-request', requestId: 'r1', itemId: 'n1' });
    expect(h.posted).toEqual([{ type: 'card-preview-response', requestId: 'r1', itemId: 'n1', state: 'ready', title: 'Plan', itemType: 'note', tags: ['a', 'b'], text: 'Hello' }]);
    h.controller.dispose();
  });

  it('answers unavailable without a source and in a note container, and never reads the replica then', async () => {
    const none = controllerFor(undefined);
    await none.ask({ type: 'card-preview-request', requestId: 'r1', itemId: 'n1' });
    expect(none.posted).toEqual([{ type: 'card-preview-response', requestId: 'r1', itemId: 'n1', state: 'unavailable' }]);
    const { d, asked } = deps({ n1: item() });
    const note = controllerFor(d, 'note');
    await note.ask({ type: 'card-preview-request', requestId: 'r2', itemId: 'n1' });
    expect(note.posted).toEqual([{ type: 'card-preview-response', requestId: 'r2', itemId: 'n1', state: 'unavailable' }]);
    expect(asked).toEqual([]);
  });

  it('a vault id is answered as a missing item: the replica holds none, so nothing about the vault is said', async () => {
    const { d } = deps({ v1: null });
    const h = controllerFor(d);
    await h.ask({ type: 'card-preview-request', requestId: 'r1', itemId: 'v1' });
    expect(h.posted).toEqual([{ type: 'card-preview-response', requestId: 'r1', itemId: 'v1', state: 'tombstone' }]);
  });

  it('pushes an unasked answer when an item it served changes, and only for items it served', async () => {
    const { d, emit } = deps({ n1: item(), n2: item({ id: 'n2' }) });
    const h = controllerFor(d);
    await h.ask({ type: 'card-preview-request', requestId: 'r1', itemId: 'n1' });
    h.posted.length = 0;
    emit({ kind: 'items', itemIds: ['n1', 'n2', 'never-asked'] });
    await h.flush();
    expect(h.posted).toHaveLength(1);
    expect(h.posted[0]).toMatchObject({ type: 'card-preview-response', itemId: 'n1', state: 'ready' });
    expect((h.posted[0] as { requestId: string }).requestId).toMatch(/^push-/);
    h.controller.dispose();
    h.posted.length = 0;
    emit({ kind: 'items', itemIds: ['n1'] });
    await h.flush();
    expect(h.posted).toEqual([]);
  });

  it('stops listening to the replica when disposed', () => {
    const { d, listeners } = deps({});
    const h = controllerFor(d);
    expect(listeners.size).toBe(1);
    h.controller.dispose();
    expect(listeners.size).toBe(0);
  });
});

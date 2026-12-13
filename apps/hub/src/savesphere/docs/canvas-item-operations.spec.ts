import { afterEach, describe, expect, it } from 'vitest';
import { canvasDocId } from '@dude-devtools/savesphere';
import type { ItemMeta } from '@dude-devtools/savesphere';
import { CanvasStore } from '@dude-devtools/savesphere-canvas';
import { captureUpdates } from '@dude-devtools/savesphere-doc';
import { openAttachmentsFixture } from '../attachments-fixture.js';
import { TRASH_RETENTION_MS } from '../items-service.js';
import { OWNER, DEVICE_A, DEVICE_B } from '../notes-fixture.js';
import { createPurgeService } from '../purge-service.js';
import { MATERIALIZE_QUIET_MS } from './materializer.js';
import { createDocServices } from './wire.js';
import type { DocStore } from './doc-store.js';

/**
 * The item operations of a canvas (32-SS4, Milestone 994): a canvas goes through the same item routes as a note, so rename, pin, archive, tags, notebooks, trash, restore, a conflict copy and the permanent purge are
 * checked here over a real `savesphere.db` and the real document store with the type `canvas`: none of them may assume note, file or bookmark.
 */
interface Fixture extends ReturnType<typeof openAttachmentsFixture> {
  docs: DocStore;
  purge: ReturnType<typeof createPurgeService>;
  /** Writes one text element into the canvas through the Hub's own update path (one writer). */
  write(itemId: string, text: string, id?: string): void;
}
const open: Fixture[] = [];
const fixture = (): Fixture => makeFixture();
afterEach(() => { for (const f of open.splice(0)) { f.docs.dispose(); f.close(); } });

function makeFixture(): Fixture {
  const base = openAttachmentsFixture('2026-12-12T00:00:00.000Z');
  const docs: DocStore = createDocServices({ ctx: base.ctx, links: base.links });
  base.bindDocs({
    ensureDoc: (id) => docs.ensureDoc(id),
    ensureCanvasDoc: (id) => docs.ensureDoc({ itemId: id, docId: canvasDocId(id) }),
    copyDoc: (from, to, kind) => { docs.copyDoc(from, to, kind); },
  });
  const purge = createPurgeService(base.ctx, { items: base.items, attachments: base.attachments, docs: { evict: (id) => docs.evict(id) }, blobs: base.blobs });
  const f: Fixture = {
    ...base, docs, purge,
    write(itemId: string, text: string, id = 'el1'): void {
      const store = new CanvasStore();
      for (const update of captureUpdates(store.doc, () => store.add({ id, kind: 'text', transform: [0, 0], w: 100, h: 30, text }))) docs.applyUpdate({ itemId, docId: canvasDocId(itemId) }, update, 'dev-1');
      base.advance(MATERIALIZE_QUIET_MS + 1);
      docs.canvasCards.run(itemId);
    },
  };
  open.push(f);
  return f;
}
const count = (f: Fixture, table: string, where: string, ...params: string[]): number => (f.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...params) as { n: number }).n;

describe('a canvas through the item operations', () => {
  it('is created with its metadata and its empty canvas document, listed and filtered by type', () => {
    const f = fixture();
    const col = f.collections.create({ name: 'Box' }, OWNER);
    const c = f.items.createCanvas({ title: 'Board', pinned: true, tags: ['plan'], collectionIds: [col.id] }, OWNER);
    const note = f.items.create({ type: 'note', title: 'Note' }, OWNER);
    expect(c).toMatchObject({ type: 'canvas', title: 'Board', pinned: true, tags: ['plan'], collectionIds: [col.id] });
    expect(count(f, 'doc_state', 'doc_id = ?', canvasDocId(c.id))).toBe(1);
    expect(f.items.list({ type: 'canvas' }).items.map((i) => i.id)).toEqual([c.id]);
    expect(f.items.list({}).items.map((i) => i.id).sort()).toEqual([c.id, note.id].sort());
  });

  it('rename, pin, archive, tags and notebook membership update it and keep the type', () => {
    const f = fixture();
    const c = f.items.createCanvas({ title: 'Board' }, OWNER);
    const col = f.collections.create({ name: 'Box' }, OWNER);
    f.advance();
    const renamed = f.items.update(c.id, { basedOnRevision: 1, patch: { title: 'Renamed', pinned: true, archived: true, tags: ['a', 'b'], collectionIds: [col.id] } }, OWNER);
    expect(renamed.status).toBe('applied');
    expect(renamed.item).toMatchObject({ type: 'canvas', title: 'Renamed', pinned: true, archived: true, tags: ['a', 'b'], collectionIds: [col.id], revision: 2 });
    f.collections.removeItem(col.id, c.id, OWNER);
    f.tags.removeFromItem(c.id, 'a', OWNER);
    expect(f.items.get(c.id)).toMatchObject({ type: 'canvas', collectionIds: [], tags: ['b'] });
    expect(f.items.list({ type: 'canvas', archived: true }).items.map((i) => i.id)).toEqual([c.id]);
  });

  it('the title is searchable as a canvas and a type change is refused', () => {
    const f = fixture();
    const c = f.items.createCanvas({ title: 'Zebra board' }, OWNER);
    expect(f.search.search({ q: 'zebra', type: 'canvas' }).results.map((r) => r.item.id)).toEqual([c.id]);
    expect(f.search.search({ q: 'zebra', type: 'note' }).results).toEqual([]);
    f.advance();
    f.items.update(c.id, { basedOnRevision: 1, patch: { pinned: true } }, DEVICE_A); // the item moves on, so the next edit below is a stale one that is compared
    let code = '';
    try { f.items.update(c.id, { basedOnRevision: 1, base: { type: 'note', title: 'Zebra board', pinned: false, archived: false, needsReview: false, trashedAt: null, collectionIds: [], tags: [] }, patch: { title: 'x' } }, DEVICE_B); } catch (e) { code = (e as { code?: string }).code ?? ''; }
    expect(code).toBe('type-immutable');
  });

  it('trash hides it and its text, restore brings both back with no re-index', () => {
    const f = fixture();
    const c = f.items.createCanvas({ title: 'Board' }, OWNER);
    f.write(c.id, 'quokka roadmap');
    expect(f.search.search({ q: 'quokka' }).results.map((r) => r.item.id)).toEqual([c.id]);
    f.items.trash(c.id, OWNER);
    expect(f.items.get(c.id)!.trashedAt).not.toBeNull();
    expect(f.search.search({ q: 'quokka' }).results).toEqual([]);
    expect(f.search.search({ q: 'quokka', trashed: true }).results.map((r) => r.item.id)).toEqual([c.id]);
    f.items.restore(c.id, OWNER);
    expect(f.items.get(c.id)).toMatchObject({ type: 'canvas', trashedAt: null });
    expect(f.search.search({ q: 'quokka' }).results[0]!.snippet).toMatchObject({ blockId: 'el1', kind: 'paragraph' });
  });

  it('a conflict copy of a canvas is a canvas with the original\'s document, searchable, and its replica feed row', () => {
    const f = fixture();
    const names = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
    const base = names('t', 30);
    const c = f.items.createCanvas({ title: 'Shared', tags: base }, OWNER);
    f.write(c.id, 'narwhal notes');
    const meta: ItemMeta = { type: 'canvas', title: 'Shared', pinned: false, archived: false, needsReview: false, trashedAt: null, collectionIds: [], tags: [...base].sort() };
    f.advance();
    f.items.update(c.id, { basedOnRevision: 1, patch: { tags: [...base, ...names('a', 15)] } }, DEVICE_A);
    f.advance();
    const result = f.items.update(c.id, { basedOnRevision: 1, base: meta, patch: { tags: [...base, ...names('b', 15)] }, at: new Date(f.now()).toISOString() }, DEVICE_B);
    expect(result.status).toBe('conflict-copied');
    const copyId = result.conflictCopyId!;
    expect(f.items.get(copyId)).toMatchObject({ type: 'canvas', conflictOf: c.id, needsReview: true });
    const original = f.docs.getState({ itemId: c.id, docId: canvasDocId(c.id) });
    const copy = f.docs.getState({ itemId: copyId, docId: canvasDocId(copyId) });
    expect(copy.kind).toBe('canvas');
    expect(copy.state).toEqual(original.state);
    expect(f.db.prepare("SELECT op FROM change_feed WHERE entity_kind = 'doc' AND entity_id = ?").get(canvasDocId(copyId))).toBeDefined();
    f.docs.canvasCards.run(copyId);
    expect(f.search.search({ q: 'narwhal' }).results.map((r) => r.item.id).sort()).toEqual([c.id, copyId].sort());
  });

  it('a purge removes the canvas with its document, its search rows and its feed entry', async () => {
    const f = fixture();
    const c = f.items.createCanvas({ title: 'Doomed' }, OWNER);
    f.write(c.id, 'axolotl words');
    const keeper = f.items.createCanvas({ title: 'Keeper' }, OWNER);
    f.items.trash(c.id, OWNER);
    f.advance(TRASH_RETENTION_MS + 1000);
    f.purge.markExpired();
    const result = await f.purge.apply(f.purge.plan({}), OWNER);
    expect(result).toMatchObject({ purged: 1 });
    expect(f.items.get(c.id)).toBeUndefined();
    expect(f.items.get(keeper.id)).toBeDefined();
    for (const table of ['doc_state', 'doc_updates', 'doc_blocks']) expect(count(f, table, 'item_id = ?', c.id), table).toBe(0);
    expect(f.search.search({ q: 'axolotl', trashed: 'any' }).results).toEqual([]);
    expect(() => f.search.checkIndex()).not.toThrow();
    expect(f.db.prepare("SELECT op FROM change_feed WHERE entity_kind = 'item' AND entity_id = ? ORDER BY seq DESC LIMIT 1").get(c.id)).toEqual({ op: 'delete' });
  });
});

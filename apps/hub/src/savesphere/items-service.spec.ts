import { afterEach, describe, expect, it } from 'vitest';
import { isHubAuditEvent } from '@dude-devtools/contracts/hub';
import type { ItemMeta } from '@dude-devtools/savesphere';
import { SaveSphereError, TRASH_RETENTION_MS } from './index.js';
import { DEVICE_A, DEVICE_B, OWNER, openNotesFixture } from './notes-fixture.js';

let fx: ReturnType<typeof openNotesFixture>;
afterEach(() => fx?.close());

const fail = (fn: () => unknown): SaveSphereError => {
  try { fn(); } catch (error) { if (error instanceof SaveSphereError) return error; throw error; }
  throw new Error('expected a SaveSphereError');
};

describe('items service: create and read', () => {
  it('creates a note and a file; the vault types and anything else are refused', () => {
    fx = openNotesFixture();
    const note = fx.items.create({ type: 'note', title: 'Plan', tags: ['#Work', 'work', 'Deep  Focus'] }, OWNER);
    expect(note).toMatchObject({ type: 'note', title: 'Plan', revision: 1, pinned: false, archived: false, trashedAt: null, tags: ['deep focus', 'work'] });
    expect(fx.items.create({ type: 'file' }, OWNER).type).toBe('file');
    for (const vault of ['secure-note', 'credential', 'id-record']) expect(fail(() => fx.items.create({ type: vault }, OWNER)).code).toBe('vault-type');
    expect(fail(() => fx.items.create({ type: 'bookmark' }, OWNER)).code).toBe('invalid');
    expect(fail(() => fx.items.create({ type: 'note', tags: ['a,b'] }, OWNER)).code).toBe('invalid');
    expect(fail(() => fx.items.create({ type: 'note', id: note.id }, OWNER)).code).toBe('exists');
    expect(fx.items.get(note.id)).toEqual(note);
    expect(fx.items.get('missing')).toBeUndefined();
  });

  it('accepts a replica-minted id and refuses a malformed one', () => {
    fx = openNotesFixture();
    const id = fx.ctx.newId();
    expect(fx.items.create({ id, type: 'note' }, DEVICE_A)).toMatchObject({ id, createdByDevice: 'device-a' });
    expect(fail(() => fx.items.create({ id: 'not-a-uuid', type: 'note' }, DEVICE_A)).code).toBe('invalid');
  });

  it('writes a feed row and one audit row that carry ids and counts, never the title or tags', () => {
    fx = openNotesFixture();
    const item = fx.items.create({ type: 'note', title: 'Secret plan title', tags: ['private-tag'] }, OWNER);
    const rows = fx.outbox();
    expect(rows).toHaveLength(1);
    expect(isHubAuditEvent(rows[0]!.event)).toBe(true);
    expect(rows[0]).toMatchObject({ event: 'savesphere.item-created', actor_kind: 'owner', actor_id: 'owner-1' });
    expect(JSON.parse(rows[0]!.payload_json)).toEqual({ itemId: item.id, type: 'note', tags: 1, collections: 0 });
    expect(JSON.stringify(rows)).not.toMatch(/Secret plan|private-tag/);
    expect(fx.db.prepare("SELECT COUNT(*) AS n FROM change_feed WHERE entity_kind = 'item' AND entity_id = ?").get(item.id)).toEqual({ n: 1 });
  });
});

describe('items service: list', () => {
  it('filters by collection, tag, pinned, archived, trashed and type, and hides archived and trashed by default', () => {
    fx = openNotesFixture();
    const nb = fx.collections.create({ name: 'Notebook' }, OWNER);
    const sub = fx.collections.create({ name: 'Sub', parentId: nb.id }, OWNER);
    const a = fx.items.create({ type: 'note', title: 'a', tags: ['x'], collectionIds: [nb.id] }, OWNER);
    fx.advance();
    const b = fx.items.create({ type: 'note', title: 'b', tags: ['y'], collectionIds: [sub.id], pinned: true }, OWNER);
    fx.advance();
    const c = fx.items.create({ type: 'file', title: 'c', archived: true }, OWNER);
    fx.advance();
    const d = fx.items.create({ type: 'note', title: 'd' }, OWNER);
    fx.items.trash(d.id, OWNER);

    const ids = (query = {}) => fx.items.list(query).items.map((item) => item.id);
    expect(ids()).toEqual([b.id, a.id]);
    expect(ids({ archived: true })).toEqual([c.id]);
    expect(ids({ archived: 'any' })).toEqual([c.id, b.id, a.id]);
    expect(ids({ trashed: true })).toEqual([d.id]);
    expect(ids({ pinned: true })).toEqual([b.id]);
    expect(ids({ tag: '#X' })).toEqual([a.id]);
    expect(ids({ type: 'file', archived: 'any' })).toEqual([c.id]);
    expect(ids({ collectionId: nb.id })).toEqual([a.id]);
    expect(ids({ collectionId: nb.id, includeDescendants: true })).toEqual([b.id, a.id]);
    expect(fx.collections.listItems(sub.id).items.map((item) => item.id)).toEqual([b.id]);
  });

  it('sorts and pages with a keyset cursor without repeating or skipping rows', () => {
    fx = openNotesFixture();
    const created = ['delta', 'Alpha', 'charlie', 'Bravo', 'echo'].map((title) => { fx.advance(); return fx.items.create({ type: 'note', title }, OWNER); });
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = fx.items.list({ sort: 'title', direction: 'asc', limit: 2, ...(cursor === undefined ? {} : { cursor }) });
      seen.push(...page.items.map((item) => item.title));
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    expect(seen).toEqual(['Alpha', 'Bravo', 'charlie', 'delta', 'echo']);
    expect(fx.items.list({ sort: 'created', direction: 'desc', limit: 1 }).items[0]!.id).toBe(created[4]!.id);
    expect(fail(() => fx.items.list({ cursor: 'garbage' })).code).toBe('invalid');
    expect(fail(() => fx.items.list({ sort: 'trashed' })).code).toBe('invalid');
  });
});

describe('items service: metadata edits and revisions', () => {
  it('applies an edit at the current revision, moves the revision once and treats a no-op as unchanged', () => {
    fx = openNotesFixture();
    const item = fx.items.create({ type: 'note', title: 'One' }, OWNER);
    fx.advance();
    const result = fx.items.update(item.id, { basedOnRevision: 1, patch: { title: 'Two', pinned: true, tags: ['a'] } }, OWNER);
    expect(result.status).toBe('applied');
    expect(result.item).toMatchObject({ title: 'Two', pinned: true, revision: 2, tags: ['a'] });
    expect(fx.items.update(item.id, { basedOnRevision: 2, patch: { title: 'Two' } }, OWNER)).toMatchObject({ status: 'unchanged', item: { revision: 2 } });
    expect(fail(() => fx.items.update(item.id, { basedOnRevision: 9, patch: { title: 'x' } }, OWNER)).code).toBe('invalid');
    expect(fail(() => fx.items.update('missing', { basedOnRevision: 1, patch: {} }, OWNER)).code).toBe('not-found');
    expect(fail(() => fx.items.update(item.id, { basedOnRevision: 2, patch: { title: 'x'.repeat(301) } }, OWNER)).code).toBe('invalid');
    const update = JSON.parse(fx.outbox().filter((row) => row.event === 'savesphere.item-updated')[0]!.payload_json);
    expect(update).toEqual({ itemId: item.id, revision: 2, changed: 3 });
  });

  it('pins and archives at the current revision', () => {
    fx = openNotesFixture();
    const item = fx.items.create({ type: 'note' }, OWNER);
    expect(fx.items.setPinned(item.id, true, OWNER).item).toMatchObject({ pinned: true, revision: 2 });
    expect(fx.items.setArchived(item.id, true, OWNER).item).toMatchObject({ archived: true, revision: 3 });
    expect(fx.items.setPinned(item.id, true, OWNER).status).toBe('unchanged');
  });

  it('merges a stale edit: last writer wins on the title, tags add-wins, a known base keeps removals', () => {
    fx = openNotesFixture();
    const item = fx.items.create({ type: 'note', title: 'Base', tags: ['keep', 'drop'] }, OWNER);
    const base: ItemMeta = { type: 'note', title: 'Base', pinned: false, archived: false, needsReview: false, trashedAt: null, collectionIds: [], tags: ['drop', 'keep'] };
    fx.advance();
    fx.items.update(item.id, { basedOnRevision: 1, patch: { title: 'Server title', tags: ['keep', 'drop', 'server'] } }, DEVICE_A);
    fx.advance();
    const merged = fx.items.update(item.id, { basedOnRevision: 1, base, patch: { title: 'Device title', tags: ['keep', 'device'] }, at: new Date(fx.now()).toISOString() }, DEVICE_B);
    expect(merged.status).toBe('merged');
    expect(merged.item.title).toBe('Device title');
    expect(merged.item.tags).toEqual(['device', 'keep', 'server']);
    expect(merged.item.revision).toBe(3);

    // The older edit loses the title to the newer server value.
    const older = fx.items.update(item.id, { basedOnRevision: 1, patch: { title: 'Stale title' }, at: '2026-10-30T00:00:00.000Z' }, DEVICE_B);
    expect(older.item.title).toBe('Device title');
  });

  it('settles a same-field conflict by when each edit was made, whichever reaches the Hub first (Milestone 879)', () => {
    const base: ItemMeta = { type: 'note', title: 'Base', pinned: false, archived: false, needsReview: false, trashedAt: null, collectionIds: [], tags: [] };
    for (const order of ['early-first', 'late-first'] as const) {
      fx = openNotesFixture();
      const item = fx.items.create({ type: 'note', title: 'Base' }, OWNER);
      const early = new Date(fx.now() + 1000).toISOString();
      const late = new Date(fx.now() + 2000).toISOString();
      fx.advance(60_000); // both devices were offline; the Hub's clock is well past both edits when they reconnect
      const send = (title: string, at: string, device: typeof DEVICE_A) => fx.items.update(item.id, { basedOnRevision: 1, base, patch: { title }, at }, device);
      if (order === 'early-first') {
        send('Early', early, DEVICE_A);
        send('Late', late, DEVICE_B);
      } else {
        send('Late', late, DEVICE_B);
        send('Early', early, DEVICE_A);
      }
      expect(fx.items.get(item.id)?.title, order).toBe('Late');
      // The stamp is the edit time, never in the Hub's future and never moving backwards.
      expect(fx.items.get(item.id)?.updatedAt, order).toBe(late);
      if (order === 'early-first') fx.close();
    }
  });

  it('dates a field by when it was set, not by the item\'s later body edit (Milestone 1089)', () => {
    fx = openNotesFixture();
    const item = fx.items.create({ type: 'note', title: 'Base' }, OWNER);
    fx.advance();
    const base: ItemMeta = { type: 'note', title: 'Base', pinned: false, archived: false, needsReview: false, trashedAt: null, collectionIds: [], tags: [] };
    fx.items.update(item.id, { basedOnRevision: 1, patch: { title: 'Server title' } }, DEVICE_A);
    fx.advance();
    const offline = new Date(fx.now()).toISOString();
    fx.advance();
    fx.items.touchContent(item.id, DEVICE_A, new Date(fx.now()).toISOString());
    expect(fx.items.update(item.id, { basedOnRevision: 1, base, patch: { title: 'Offline title' }, at: offline }, DEVICE_B).item.title).toBe('Offline title');
    // An edit older than the one that stands still loses, and a repeat of the standing value raises its date.
    expect(fx.items.update(item.id, { basedOnRevision: 1, base, patch: { title: 'Older' }, at: '2026-10-30T00:00:00.000Z' }, DEVICE_A).item.title).toBe('Offline title');
    fx.advance(10_000);
    fx.items.update(item.id, { basedOnRevision: 1, base, patch: { title: 'Offline title' }, at: new Date(fx.now()).toISOString() }, DEVICE_A);
    expect(fx.items.update(item.id, { basedOnRevision: 1, base, patch: { title: 'Between' }, at: new Date(fx.now() - 1000).toISOString() }, DEVICE_B).item.title).toBe('Offline title');
  });

  it('keeps additions from both sides when the base is unknown', () => {
    fx = openNotesFixture();
    const item = fx.items.create({ type: 'note', tags: ['a'] }, OWNER);
    fx.advance();
    fx.items.update(item.id, { basedOnRevision: 1, patch: { tags: ['a', 'b'] } }, DEVICE_A);
    fx.advance();
    const result = fx.items.update(item.id, { basedOnRevision: 1, patch: { tags: ['a', 'c'] }, at: new Date(fx.now()).toISOString() }, DEVICE_B);
    expect(result.item.tags).toEqual(['a', 'b', 'c']);
  });

  it('turns an unmergeable union into a linked conflict-of copy flagged needs_review', () => {
    fx = openNotesFixture();
    const names = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
    const base = names('t', 30);
    const item = fx.items.create({ type: 'note', title: 'Shared', tags: base }, OWNER);
    const baseMeta: ItemMeta = { type: 'note', title: 'Shared', pinned: false, archived: false, needsReview: false, trashedAt: null, collectionIds: [], tags: [...base].sort() };
    fx.advance();
    fx.items.update(item.id, { basedOnRevision: 1, patch: { tags: [...base, ...names('a', 15)] } }, DEVICE_A);
    fx.advance();
    const result = fx.items.update(item.id, { basedOnRevision: 1, base: baseMeta, patch: { tags: [...base, ...names('b', 15)] }, at: new Date(fx.now()).toISOString() }, DEVICE_B);
    expect(result.status).toBe('conflict-copied');
    expect(result.conflictCopyId).toBeDefined();
    const copy = fx.items.get(result.conflictCopyId!)!;
    expect(copy).toMatchObject({ conflictOf: item.id, needsReview: true, title: 'Shared', revision: 1, createdByDevice: 'device-b' });
    expect(copy.tags).toHaveLength(45);
    expect(result.item.tags).toHaveLength(45);
    expect(fx.links.listFrom(copy.id)).toMatchObject([{ kind: 'conflict-of', toItemId: item.id, source: 'manual' }]);
    expect(fx.items.needsReviewList().items.map((i) => i.id)).toEqual([copy.id]);
    expect(fx.outbox().map((row) => row.event)).toContain('savesphere.item-conflict-copied');
    // A stale type change is refused.
    expect(fail(() => fx.items.update(item.id, { basedOnRevision: 1, base: { ...baseMeta, type: 'file', tags: [] }, patch: { title: 'x' } }, DEVICE_B)).code).toBe('type-immutable');
  });
});

describe('items service: trash, restore and edit-to-deleted', () => {
  it('trashes and restores without deleting, and both are no-ops when repeated', () => {
    fx = openNotesFixture();
    const item = fx.items.create({ type: 'note', title: 'Gone' }, OWNER);
    fx.advance();
    const trashed = fx.items.trash(item.id, OWNER);
    expect(trashed).toMatchObject({ trashedAt: new Date(fx.now()).toISOString(), revision: 2, purgeEligible: false });
    expect(fx.items.trash(item.id, OWNER).revision).toBe(2);
    expect(fx.items.list().items).toEqual([]);
    expect(fx.items.list({ trashed: true }).items).toHaveLength(1);
    const restored = fx.items.restore(item.id, OWNER);
    expect(restored).toMatchObject({ trashedAt: null, revision: 3 });
    expect(fx.items.restore(item.id, OWNER).revision).toBe(3);
    expect(fx.outbox().map((row) => row.event)).toEqual(['savesphere.item-created', 'savesphere.item-trashed', 'savesphere.item-restored']);
    expect(JSON.stringify(fx.outbox())).not.toContain('Gone');
  });

  it('keeps an edited trashed item in the trash, applies the edit, resets the clock and flags it for review', () => {
    fx = openNotesFixture();
    const item = fx.items.create({ type: 'note', title: 'Old' }, OWNER);
    fx.advance();
    fx.items.trash(item.id, OWNER);
    const trashedAt = fx.items.get(item.id)!.trashedAt;
    fx.advance(60_000);
    const edited = fx.items.update(item.id, { basedOnRevision: 2, patch: { title: 'New' } }, DEVICE_A).item;
    expect(edited).toMatchObject({ title: 'New', needsReview: true, deletedEdit: true, revision: 3 });
    expect(edited.trashedAt).toBe(new Date(fx.now()).toISOString());
    expect(edited.trashedAt).not.toBe(trashedAt);
    expect(fx.items.needsReviewList().items.map((i) => i.id)).toEqual([item.id]);

    // A stale edit reaching the trashed item behaves the same.
    fx.advance();
    const stale = fx.items.update(item.id, { basedOnRevision: 1, patch: { pinned: true }, at: new Date(fx.now()).toISOString() }, DEVICE_B);
    expect(stale.item).toMatchObject({ pinned: true, deletedEdit: true });
    expect(stale.item.trashedAt).not.toBeNull();

    const restored = fx.items.restore(item.id, OWNER);
    expect(restored).toMatchObject({ trashedAt: null, deletedEdit: false, needsReview: true });
    expect(fx.items.resolveReview(item.id, OWNER)).toMatchObject({ needsReview: false });
    expect(fx.items.needsReviewList().items).toEqual([]);
  });

  it('a document edit reaching a trashed item applies the same rule; on a live item it only moves updated_at', () => {
    fx = openNotesFixture();
    const live = fx.items.create({ type: 'note' }, OWNER);
    fx.advance();
    expect(fx.items.touchContent(live.id, DEVICE_A)).toEqual({ trashEdited: false });
    expect(fx.items.get(live.id)).toMatchObject({ revision: 1, updatedAt: new Date(fx.now()).toISOString() });
    fx.advance();
    fx.items.trash(live.id, OWNER);
    fx.advance();
    expect(fx.items.touchContent(live.id, DEVICE_A)).toEqual({ trashEdited: true });
    expect(fx.items.get(live.id)).toMatchObject({ needsReview: true, deletedEdit: true, trashedAt: new Date(fx.now()).toISOString() });
  });
});

describe('items service: purge eligibility', () => {
  it('marks only expired trashed items, deletes nothing, and a restore or edit clears the mark', () => {
    fx = openNotesFixture();
    const old = fx.items.create({ type: 'note', title: 'old' }, OWNER);
    const fresh = fx.items.create({ type: 'note', title: 'fresh' }, OWNER);
    const live = fx.items.create({ type: 'note', title: 'live' }, OWNER);
    fx.items.trash(old.id, OWNER);
    fx.advance(TRASH_RETENTION_MS - 1000);
    fx.items.trash(fresh.id, OWNER);
    fx.advance(2000);
    expect(fx.items.markPurgeEligible().marked).toEqual([old.id]);
    expect(fx.items.markPurgeEligible().marked).toEqual([]);
    expect(fx.items.get(old.id)).toMatchObject({ purgeEligible: true, revision: 3 });
    expect(fx.items.get(fresh.id)!.purgeEligible).toBe(false);
    expect(fx.items.get(live.id)!.purgeEligible).toBe(false);
    expect(fx.db.prepare('SELECT COUNT(*) AS n FROM items').get()).toEqual({ n: 3 });
    expect(fx.items.restore(old.id, OWNER).purgeEligible).toBe(false);

    fx.items.trash(old.id, OWNER);
    fx.advance(TRASH_RETENTION_MS + 1);
    fx.items.markPurgeEligible();
    fx.items.update(old.id, { basedOnRevision: fx.items.get(old.id)!.revision, patch: { title: 'edited' } }, OWNER);
    expect(fx.items.get(old.id)).toMatchObject({ purgeEligible: false, deletedEdit: true });
  });
});

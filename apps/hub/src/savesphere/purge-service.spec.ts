import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SAVESPHERE_PURGE_MAX_ITEMS } from '@dude-devtools/contracts/hub';
import { addBlobRef, blobRefCount, getBlobRow, recordBlob } from '../blobs/registry.js';
import { tryAcquireBlobLease } from '../blobs/lease.js';
import { MIN_BLOB_GC_GRACE_MS, applyBlobGc, previewBlobGc } from '../blobs/blob-gc.js';
import { ConfirmationStore } from '../security/confirmation-store.js';
import { OWNER_PRINCIPAL, openAttachmentsFixture, sha256Of } from './attachments-fixture.js';
import { SaveSphereError } from './context.js';
import { TRASH_RETENTION_MS } from './items-service.js';
import { OWNER } from './notes-fixture.js';
import { addParagraph, replica } from './docs/doc-test-helpers.js';
import { MATERIALIZE_QUIET_MS } from './docs/materializer.js';
import { createDocServices } from './docs/wire.js';
import type { DocStore } from './docs/doc-store.js';
import { createPurgeService } from './purge-service.js';
import { CANVAS_CARD_LINK_BLOCK } from './docs/canvas-cards.js';
import type { PurgeService } from './purge-service.js';

/** The purge service over a real savesphere.db, a real blob store, the real document store and the real upload path, with a controllable clock. */
interface Fixture extends ReturnType<typeof openAttachmentsFixture> {
  docs: DocStore;
  purge: PurgeService;
  evicted: string[];
  /** A note with a body, trashed and aged past retention, marked purge-eligible. */
  expiredNote(title: string, text?: string): string;
  /** A note with one attachment of `content`. */
  withAttachment(title: string, content: string): Promise<{ itemId: string; attachmentId: string; sha: string }>;
  file(path: string): string;
}

const open: Fixture[] = [];
afterEach(() => { for (const fx of open.splice(0)) { fx.docs.dispose(); fx.close(); } });

function fixture(options: { blobs?: boolean } = {}): Fixture {
  const base = openAttachmentsFixture('2026-06-01T00:00:00.000Z');
  const docs = createDocServices({ ctx: base.ctx, links: base.links });
  base.bindDocs({ ensureDoc: (id) => docs.ensureDoc(id), copyDoc: (from, to) => { docs.copyDoc(from, to); } });
  const evicted: string[] = [];
  const purge = createPurgeService(base.ctx, {
    items: base.items, attachments: base.attachments,
    docs: { evict: (id) => { evicted.push(id); docs.evict(id); } },
    ...(options.blobs === false ? {} : { blobs: base.blobs }),
  });
  const fx: Fixture = {
    ...base, docs, purge, evicted,
    expiredNote(title, text) {
      const note = base.items.create({ type: 'note', title }, OWNER);
      if (text !== undefined) {
        const author = replica(docs.getState(note.id).state);
        for (const update of author.edit((f) => addParagraph(f, 'b1', text))) docs.applyUpdate(note.id, update, null);
        base.advance(MATERIALIZE_QUIET_MS + 1);
        docs.materializer.run(note.id);
      }
      base.items.trash(note.id, OWNER);
      return note.id;
    },
    async withAttachment(title, content) {
      const note = base.items.create({ type: 'note', title }, OWNER);
      const payload = new TextEncoder().encode(content);
      const attachment = base.attachments.add(note.id, { uploadId: await base.upload(payload, { name: `${title}.txt`, mime: 'text/plain' }) }, OWNER, OWNER_PRINCIPAL);
      return { itemId: note.id, attachmentId: attachment.id, sha: sha256Of(payload) };
    },
    file: (sha) => path.join(base.paths.blobsDir, sha.slice(0, 2), sha.slice(2, 4), sha),
  };
  open.push(fx);
  return fx;
}

/** Ages the clock past retention and lets the marker run. */
const expire = (fx: Fixture): void => { fx.advance(TRASH_RETENTION_MS + 1000); fx.purge.markExpired(); };
const audits = (fx: Fixture, name: string): Array<Record<string, unknown>> =>
  fx.outbox().filter((row) => row.event === `savesphere.${name}`).map((row) => JSON.parse(row.payload_json) as Record<string, unknown>);
const count = (fx: Fixture, table: string, where = '1 = 1'): number => (fx.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get() as { n: number }).n;
const refused = async (run: () => unknown): Promise<SaveSphereError | undefined> => {
  try { await run(); } catch (error) { return error instanceof SaveSphereError ? error : undefined; }
  return undefined;
};

describe('purge service: marking', () => {
  it('only marks trashed items past retention, audits the count, and deletes nothing', () => {
    const fx = fixture();
    const old = fx.expiredNote('old');
    const live = fx.items.create({ type: 'note', title: 'live' }, OWNER);
    fx.advance(TRASH_RETENTION_MS - 1000);
    const fresh = fx.expiredNote('fresh');
    fx.advance(2000);
    const before = count(fx, 'items');
    expect(fx.purge.markExpired()).toEqual({ marked: 1 });
    expect(fx.items.get(old)).toMatchObject({ purgeEligible: true });
    expect(fx.items.get(fresh)!.purgeEligible).toBe(false);
    expect(fx.items.get(live.id)!.purgeEligible).toBe(false);
    expect(count(fx, 'items')).toBe(before);
    expect(audits(fx, 'trash-expiry-marked')).toEqual([{ count: 1 }]);
    // A second run finds nothing and writes no second row.
    expect(fx.purge.markExpired()).toEqual({ marked: 0 });
    expect(audits(fx, 'trash-expiry-marked')).toHaveLength(1);
    expect(fx.purge.trashSummary()).toMatchObject({ trashed: 2, purgeEligible: 1, retentionDays: 30 });
  });
});

describe('purge service: the plan', () => {
  it('counts what a purge would remove and writes nothing', async () => {
    const fx = fixture();
    const a = await fx.withAttachment('a', 'only in a');
    fx.items.trash(a.itemId, OWNER);
    const note = fx.expiredNote('n', 'zebra body');
    expire(fx);
    const before = JSON.stringify([count(fx, 'items'), count(fx, 'attachments'), count(fx, 'change_feed'), count(fx, 'audit_outbox'), count(fx, 'blob_refs')]);
    const plan = fx.purge.plan({});
    expect(plan.mode).toBe('eligible');
    expect(plan.itemIds.sort()).toEqual([a.itemId, note].sort());
    expect(plan.summary).toMatchObject({ mode: 'eligible', items: 2, attachments: 1, blobCount: 1, blobBytes: 9, blobs: [{ sha256: a.sha, size: 9 }], linksDemoted: 0, linksRemoved: 0, eligibleTotal: 2, truncated: false });
    expect(plan.summary.docBytes).toBeGreaterThan(0);
    expect(JSON.stringify([count(fx, 'items'), count(fx, 'attachments'), count(fx, 'change_feed'), count(fx, 'audit_outbox'), count(fx, 'blob_refs')])).toBe(before);
    expect(plan.digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('selects an explicit list of trashed items, and refuses a live item, an unknown item and an oversized list', async () => {
    const fx = fixture();
    const trashed = fx.expiredNote('trashed');
    const live = fx.items.create({ type: 'note', title: 'live' }, OWNER);
    // A trashed item need not be purge-eligible when the owner names it.
    expect(fx.purge.plan({ itemIds: [trashed, trashed] })).toMatchObject({ mode: 'items', itemIds: [trashed] });
    expect((await refused(() => fx.purge.plan({ itemIds: [live.id] })))?.code).toBe('invalid');
    expect((await refused(() => fx.purge.plan({ itemIds: ['nope'] })))?.code).toBe('not-found');
    expect((await refused(() => fx.purge.plan({ itemIds: Array.from({ length: SAVESPHERE_PURGE_MAX_ITEMS + 1 }, (_, i) => `i${i}`) })))?.code).toBe('limit-exceeded');
  });

  it('takes the oldest purge-eligible items first and says when it was cut at the maximum', () => {
    const fx = fixture();
    for (let i = 0; i < SAVESPHERE_PURGE_MAX_ITEMS + 3; i += 1) fx.expiredNote(`n${i}`);
    expire(fx);
    const plan = fx.purge.plan({});
    expect(plan.itemIds).toHaveLength(SAVESPHERE_PURGE_MAX_ITEMS);
    expect(plan.summary).toMatchObject({ truncated: true, eligibleTotal: SAVESPHERE_PURGE_MAX_ITEMS + 3 });
  });

  it('a different selection, a restore or an edit that reached the item is a different digest', () => {
    const fx = fixture();
    const a = fx.expiredNote('a');
    const b = fx.expiredNote('b');
    expire(fx);
    const both = fx.purge.plan({}).digest;
    expect(fx.purge.plan({ itemIds: [a] }).digest).not.toBe(both);
    expect(fx.purge.plan({ itemIds: [a, b] }).digest).not.toBe(both); // another mode, the same items
    fx.items.update(a, { basedOnRevision: fx.items.get(a)!.revision, patch: { title: 'edited' } }, OWNER);
    expect(fx.purge.plan({}).digest).not.toBe(both);
  });
});

describe('purge service: apply', () => {
  it('removes the items with their bodies, history, passages, search entries and attachments, and writes the tombstones', async () => {
    const fx = fixture();
    const note = fx.expiredNote('Zebra plan', 'zebra paragraph');
    const keeper = fx.items.create({ type: 'note', title: 'keeper' }, OWNER);
    const col = fx.collections.create({ name: 'Box' }, OWNER);
    fx.collections.addItem(col.id, note, OWNER);
    fx.tags.addToItem(note, 'topic', OWNER);
    expect(fx.search.search({ q: 'zebra', trashed: 'any' }).results.map((r) => r.item.id)).toContain(note);
    expire(fx);
    const plan = fx.purge.plan({});

    const result = await fx.purge.apply(plan, OWNER);

    expect(result).toMatchObject({ purged: 1, attachments: 0, blobsDeleted: 0 });
    expect(fx.items.get(note)).toBeUndefined();
    expect(fx.items.get(keeper.id)).toBeDefined();
    for (const table of ['doc_state', 'doc_updates', 'doc_blocks', 'item_revisions', 'collection_members', 'item_tags']) expect(count(fx, table, 'item_id = ?'.replace('?', `'${note}'`)), table).toBe(0);
    expect(fx.search.search({ q: 'zebra', trashed: 'any' }).results).toEqual([]);
    expect(() => fx.search.checkIndex()).not.toThrow();
    expect(fx.evicted).toEqual([note]);
    // The feed tells a replica about the item and the memberships that went with it.
    const tombstones = fx.db.prepare('SELECT entity_kind, entity_id FROM tombstones ORDER BY entity_kind').all() as Array<{ entity_kind: string; entity_id: string }>;
    expect(tombstones.map((t) => t.entity_kind)).toEqual(['item', 'item-tag', 'member']);
    expect(tombstones.find((t) => t.entity_kind === 'item')!.entity_id).toBe(note);
    expect(fx.db.prepare("SELECT op FROM change_feed WHERE entity_kind = 'item' AND entity_id = ? ORDER BY seq DESC LIMIT 1").get(note)).toEqual({ op: 'delete' });
  });

  it('demotes wikilinks in surviving items to unresolved, removes manual links with the target, and tombstones the links', async () => {
    const fx = fixture();
    const target = fx.items.create({ type: 'note', title: 'Target' }, OWNER);
    const source = fx.items.create({ type: 'note', title: 'Source' }, OWNER);
    const other = fx.items.create({ type: 'note', title: 'Other' }, OWNER);
    fx.links.replaceDerivedLinks(source.id, [{ blockId: 'b1', targetItemId: target.id, label: 'Target' }]);
    fx.links.create({ fromItemId: other.id, toItemId: target.id, kind: 'related' });
    fx.links.create({ fromItemId: other.id, toItemId: source.id, kind: 'related' });
    const wikilink = fx.links.listFrom(source.id)[0]!;
    expect(wikilink).toMatchObject({ toItemId: target.id, source: 'wikilink' });
    fx.items.trash(target.id, OWNER);
    expire(fx);
    const plan = fx.purge.plan({});
    expect(plan.summary).toMatchObject({ linksDemoted: 1, linksRemoved: 1 });

    const result = await fx.purge.apply(plan, OWNER);

    expect(result).toMatchObject({ purged: 1, linksDemoted: 1, linksRemoved: 1 });
    // The wikilink survives as an unresolved link that keeps its text; the manual link to the target is gone, the one between survivors stays.
    expect(fx.db.prepare('SELECT to_item_id, to_block_id, target_text FROM links WHERE id = ?').get(wikilink.id)).toEqual({ to_item_id: null, to_block_id: null, target_text: 'Target' });
    expect(fx.links.listFrom(other.id).map((l) => l.toItemId)).toEqual([source.id]);
    expect(count(fx, 'links')).toBe(2);
    expect(fx.db.prepare("SELECT op FROM change_feed WHERE entity_kind = 'link' AND entity_id = ? ORDER BY seq DESC LIMIT 1").get(wikilink.id)).toEqual({ op: 'upsert' });
    expect(count(fx, 'tombstones', "entity_kind = 'link'")).toBe(1);
  });

  it('removes a canvas card link with its target instead of demoting it to a text link (Milestone 993)', async () => {
    const fx = fixture();
    const target = fx.items.create({ type: 'note', title: 'Target' }, OWNER);
    const canvas = fx.items.create({ type: 'note', title: 'Board' }, OWNER);
    const note = fx.items.create({ type: 'note', title: 'Writer' }, OWNER);
    fx.links.replaceDerivedLinks(canvas.id, [{ blockId: CANVAS_CARD_LINK_BLOCK, targetItemId: target.id }]);
    fx.links.replaceDerivedLinks(note.id, [{ blockId: 'b1', targetItemId: target.id, label: 'Target' }]);
    const cardLink = fx.links.listFrom(canvas.id)[0]!;
    fx.items.trash(target.id, OWNER);
    expire(fx);
    const plan = fx.purge.plan({});
    expect(plan.summary).toMatchObject({ linksDemoted: 1, linksRemoved: 1 });
    await fx.purge.apply(plan, OWNER);
    // the ordinary wikilink is demoted to text; the card link is gone, and a new item with the title "Target" resolves nothing on the canvas
    expect(fx.db.prepare('SELECT id FROM links WHERE id = ?').get(cardLink.id)).toBeUndefined();
    expect(fx.links.listFrom(canvas.id)).toEqual([]);
    expect(fx.db.prepare("SELECT op FROM change_feed WHERE entity_kind = 'link' AND entity_id = ? ORDER BY seq DESC LIMIT 1").get(cardLink.id)).toEqual({ op: 'delete' });
    fx.items.create({ type: 'note', title: 'Target' }, OWNER);
    expect(fx.links.listFrom(canvas.id)).toEqual([]);
  });

  it('deletes the blobs only it referenced at once (no grace), keeps one another item still references, and never a surviving original', async () => {
    const fx = fixture();
    const own = await fx.withAttachment('own', 'only mine');
    const shared = await fx.withAttachment('shared', 'shared bytes');
    const survivor = await fx.withAttachment('survivor', 'shared bytes');
    const fileItem = fx.attachments.createFileItem({ file: { uploadId: await fx.upload(new TextEncoder().encode('the original'), { name: 'doc.txt' }) } }, OWNER, OWNER_PRINCIPAL);
    const clone = await fx.withAttachment('clone', 'the original');
    expect(shared.sha).toBe(survivor.sha);
    expect(clone.sha).toBe(sha256Of(new TextEncoder().encode('the original')));
    for (const id of [own.itemId, shared.itemId, clone.itemId]) fx.items.trash(id, OWNER);
    expire(fx);
    const plan = fx.purge.plan({ itemIds: [own.itemId, shared.itemId, clone.itemId] });
    expect(plan.summary).toMatchObject({ items: 3, attachments: 3, blobCount: 1, blobBytes: 9, blobs: [{ sha256: own.sha, size: 9 }] });

    const result = await fx.purge.apply(plan, OWNER);

    // The release was seconds ago: only the bypass lets the file go now.
    expect(result).toMatchObject({ purged: 3, attachments: 3, blobsDeleted: 1, bytesFreed: 9, blobsDeferred: 0 });
    expect(getBlobRow(fx.db, own.sha)).toBeUndefined();
    expect(existsSync(fx.file(own.sha))).toBe(false);
    expect(getBlobRow(fx.db, shared.sha)).toMatchObject({ state: 'ok', unreferencedSince: null });
    expect(existsSync(fx.file(shared.sha))).toBe(true);
    expect(blobRefCount(fx.db, shared.sha)).toBe(1);
    const original = fx.attachments.list(fileItem.item.id)[0]!;
    expect(original).toMatchObject({ role: 'original', sha256: clone.sha });
    expect(getBlobRow(fx.db, clone.sha)).toMatchObject({ state: 'ok', unreferencedSince: null });
    expect(existsSync(fx.file(clone.sha))).toBe(true);
    // Attachments are gone, their tombstones are written.
    expect(count(fx, 'attachments', `item_id IN ('${own.itemId}', '${shared.itemId}', '${clone.itemId}')`)).toBe(0);
    expect(count(fx, 'tombstones', "entity_kind = 'attachment'")).toBe(3);
  });

  it('releases the bookmark and derived-artifact blob references too (Milestone 896): frees what only the purged items held, keeps what a surviving bookmark shares', async () => {
    const fx = fixture();
    const put = async (text: string): Promise<{ sha: string; size: number }> => {
      const bytes = new TextEncoder().encode(text);
      const stored = await fx.blobs.put(bytes);
      recordBlob(fx.db, { sha256: stored.sha256, size: stored.size, now: fx.now(), created: stored.created });
      return { sha: stored.sha256, size: stored.size };
    };
    const bookmark = (title: string, icon: string | null, image: string | null): string => {
      const item = fx.items.createCaptured({ type: 'bookmark', title, inboxReason: 'capture' }, OWNER);
      fx.db.prepare('INSERT INTO bookmarks(item_id, url, normalized_url, icon_sha256, image_sha256, fetch_state) VALUES(?, ?, ?, ?, ?, ?)')
        .run(item.id, `https://example.com/${title}`, `https://example.com/${title}`, icon, image, 'done');
      for (const sha of [icon, image]) if (sha !== null) addBlobRef(fx.db, { sha256: sha, ownerKind: 'bookmark', ownerId: item.id, now: fx.now() });
      return item.id;
    };
    const iconOwn = await put('icon only the purged bookmark has');
    const imageOwn = await put('image only the purged bookmark has');
    const iconShared = await put('icon both bookmarks share');
    const artifact = await put('readable text of the purged bookmark');
    const survivorOnly = await put('survivor image');
    const purged = bookmark('purged', iconOwn.sha, imageOwn.sha);
    const purgedShared = bookmark('purged-shared', iconShared.sha, null);
    const survivor = bookmark('survivor', iconShared.sha, survivorOnly.sha);
    fx.db.prepare(
      `INSERT INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, state, output_sha256, output_size, created_at) VALUES('art-1', ?, 'readable-text', ?, 'readable-text', '1', 'ok', ?, ?, ?)`,
    ).run(purged, 'a'.repeat(64), artifact.sha, artifact.size, new Date(fx.now()).toISOString());
    addBlobRef(fx.db, { sha256: artifact.sha, ownerKind: 'derived-artifact', ownerId: 'art-1', now: fx.now() });

    fx.items.trash(purged, OWNER);
    fx.items.trash(purgedShared, OWNER);
    expire(fx);
    const plan = fx.purge.plan({ itemIds: [purged, purgedShared] });
    // iconOwn, imageOwn and the artifact output are freed; iconShared is still held by the surviving bookmark.
    expect(plan.summary).toMatchObject({ items: 2, blobCount: 3, blobBytes: iconOwn.size + imageOwn.size + artifact.size });
    expect(plan.releasedHashes.sort()).toEqual([iconOwn.sha, imageOwn.sha, iconShared.sha, artifact.sha].sort());

    const result = await fx.purge.apply(plan, OWNER);

    expect(result).toMatchObject({ purged: 2, blobsDeleted: 3, bytesFreed: iconOwn.size + imageOwn.size + artifact.size, blobsDeferred: 0 });
    for (const gone of [iconOwn, imageOwn, artifact]) {
      expect(blobRefCount(fx.db, gone.sha)).toBe(0);
      expect(getBlobRow(fx.db, gone.sha)).toBeUndefined();
      expect(existsSync(fx.file(gone.sha))).toBe(false);
    }
    expect(count(fx, 'blob_refs', "owner_kind IN ('bookmark', 'derived-artifact') AND owner_id IN ('art-1', '" + purged + "', '" + purgedShared + "')")).toBe(0);
    expect(count(fx, 'derived_artifacts')).toBe(0);
    // The survivor keeps both of its blobs and its references.
    expect(blobRefCount(fx.db, iconShared.sha)).toBe(1);
    expect(getBlobRow(fx.db, iconShared.sha)).toMatchObject({ state: 'ok', unreferencedSince: null });
    expect(existsSync(fx.file(iconShared.sha))).toBe(true);
    expect(blobRefCount(fx.db, survivorOnly.sha)).toBe(1);
    expect(count(fx, 'bookmarks', `item_id = '${survivor}'`)).toBe(1);
  });

  it('audits counts only: item-purged and, for the sweep, blob-gc-applied by the owner with the purge as its trigger', async () => {
    const fx = fixture();
    const a = await fx.withAttachment('Secret title', 'secret content');
    fx.items.trash(a.itemId, OWNER);
    expire(fx);
    await fx.purge.apply(fx.purge.plan({}), OWNER);
    const purged = fx.outbox().filter((row) => row.event === 'savesphere.item-purged');
    expect(purged).toHaveLength(1);
    expect(JSON.parse(purged[0]!.payload_json)).toEqual({ items: 1, attachments: 1, linksDemoted: 0, linksRemoved: 0, blobsReleased: 1, mode: 'eligible' });
    expect(purged[0]!.payload_json).not.toMatch(/Secret|secret|\.txt/);
    expect(purged[0]).toMatchObject({ actor_kind: 'owner', actor_id: 'owner-1' });
    const gc = fx.db.prepare("SELECT actor_kind, actor_id, payload_json FROM audit_outbox WHERE event = 'blobs.gc-applied'").all() as Array<{ actor_kind: string; actor_id: string; payload_json: string }>;
    expect(gc).toHaveLength(1);
    expect(gc[0]).toMatchObject({ actor_kind: 'owner', actor_id: 'owner-1' });
    expect(JSON.parse(gc[0]!.payload_json)).toEqual({ deleted: 1, bytes: 14, skipped: 0, graceMs: 0, trigger: 'purge' });
  });

  it('refuses a plan that is stale (an item restored or edited since) and deletes nothing', async () => {
    const fx = fixture();
    const a = await fx.withAttachment('a', 'bytes a');
    const b = fx.expiredNote('b', 'text b');
    fx.items.trash(a.itemId, OWNER);
    expire(fx);
    const plan = fx.purge.plan({});
    fx.items.restore(b, OWNER);
    const before = [count(fx, 'items'), count(fx, 'attachments'), count(fx, 'blob_refs'), count(fx, 'change_feed')];
    expect((await refused(() => fx.purge.apply(plan, OWNER)))?.code).toBe('stale-revision');
    expect([count(fx, 'items'), count(fx, 'attachments'), count(fx, 'blob_refs'), count(fx, 'change_feed')]).toEqual(before);
    expect(existsSync(fx.file(a.sha))).toBe(true);
    expect(fx.evicted).toEqual([]);
    // An item purged in between is also stale rather than missing.
    const fresh = fx.purge.plan({ itemIds: [a.itemId] });
    await fx.purge.apply(fresh, OWNER);
    expect((await refused(() => fx.purge.apply(fresh, OWNER)))?.code).toBe('stale-revision');
  });

  it('an empty selection does nothing and writes nothing', async () => {
    const fx = fixture();
    fx.items.create({ type: 'note', title: 'live' }, OWNER);
    const before = [count(fx, 'items'), count(fx, 'audit_outbox')];
    expect(await fx.purge.apply(fx.purge.plan({}), OWNER)).toEqual({ purged: 0, attachments: 0, linksDemoted: 0, linksRemoved: 0, blobsDeleted: 0, bytesFreed: 0, blobsDeferred: 0 });
    expect([count(fx, 'items'), count(fx, 'audit_outbox')]).toEqual(before);
  });

  it('leaves the blobs to the ordinary collector when the blob store is leased by a backup, or when there is no blob store', async () => {
    const fx = fixture();
    const a = await fx.withAttachment('a', 'leased bytes');
    fx.items.trash(a.itemId, OWNER);
    expire(fx);
    expect(tryAcquireBlobLease(fx.db, 'backup', fx.now())).toEqual({ acquired: true });
    const result = await fx.purge.apply(fx.purge.plan({}), OWNER);
    expect(result).toMatchObject({ purged: 1, blobsDeleted: 0, blobsDeferred: 1 });
    expect(existsSync(fx.file(a.sha))).toBe(true);
    expect(blobRefCount(fx.db, a.sha)).toBe(0);
    expect(count(fx, 'audit_outbox', "event = 'blobs.gc-applied'")).toBe(0);

    // The ordinary collector still removes it once the grace period has passed (a tiny unreferenced blob is never forgotten).
    fx.db.prepare("DELETE FROM meta WHERE key LIKE 'blob_lease:%'").run();
    fx.advance(MIN_BLOB_GC_GRACE_MS + 1000);
    const confirmations = new ConfirmationStore();
    const preview = previewBlobGc({ db: fx.db, store: fx.blobs, confirmations, now: fx.now }, { graceMs: MIN_BLOB_GC_GRACE_MS });
    expect(preview.plan.blobs.map((b) => b.sha256)).toEqual([a.sha]);
    await applyBlobGc({ db: fx.db, store: fx.blobs, confirmations, now: fx.now }, { plan: preview.plan, confirmToken: preview.confirmToken });
    expect(existsSync(fx.file(a.sha))).toBe(false);

    const bare = fixture({ blobs: false });
    const b = await bare.withAttachment('b', 'no store');
    bare.items.trash(b.itemId, OWNER);
    expire(bare);
    expect(await bare.purge.apply(bare.purge.plan({}), OWNER)).toMatchObject({ purged: 1, blobsDeleted: 0, blobsDeferred: 1 });
    expect(existsSync(bare.file(b.sha))).toBe(true);
  });
});

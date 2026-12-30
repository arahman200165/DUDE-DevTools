import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PASSAGE_FIELD_KINDS as PORTABLE_PASSAGE_FIELD_KINDS } from '@dude-devtools/savesphere';
import { PASSAGE_FIELD_KINDS as DOC_PASSAGE_FIELD_KINDS, updateToBase64 } from '@dude-devtools/savesphere-doc';
import { FEED_ENTITY_KINDS, readFeed } from '../change-feed.js';
import { hubPaths } from '../../config/data-dir.js';
import { openSaveSphereDb } from '../../savesphere-db/open.js';
import type { SaveSphereDb } from '../../savesphere-db/open.js';
import { OWNER } from '../notes-fixture.js';
import { addParagraph, addTextWikilink, addWikilink, blocksOf, replica } from './doc-test-helpers.js';
import { createHubSaveSphere } from './wire.js';
import type { HubSaveSphere } from './wire.js';

/** The shared wiring of Milestone 867: one `NotesServices`, the document store on its context, and the lists that must not drift apart. */
let open: { sdb: SaveSphereDb; ss: HubSaveSphere } | undefined;
afterEach(() => {
  open?.ss.docs.dispose();
  open?.sdb.close();
  open = undefined;
});

function start(): { sdb: SaveSphereDb; ss: HubSaveSphere; clock: { t: number } } {
  const opened = openSaveSphereDb(hubPaths(mkdtempSync(path.join(os.tmpdir(), 'ss-wire-'))));
  if (opened.status !== 'ready') throw new Error('expected ready');
  const clock = { t: Date.parse('2026-10-31T12:00:00.000Z') };
  const ss = createHubSaveSphere({ db: opened.store.db, hubDb: () => { throw new Error('no hub db in this spec'); }, auditWriter: () => undefined, now: () => clock.t });
  open = { sdb: opened.store, ss };
  return { sdb: opened.store, ss, clock };
}

describe('the savesphere lists the portable packages duplicate', () => {
  it('has one passage field kind list in @dude-devtools/savesphere and in @dude-devtools/savesphere-doc', () => {
    expect([...PORTABLE_PASSAGE_FIELD_KINDS]).toEqual([...DOC_PASSAGE_FIELD_KINDS]);
  });
});

describe('createHubSaveSphere', () => {
  it('gives a new note its empty body in the creating transaction, and a file none', () => {
    const { sdb, ss } = start();
    const note = ss.notes.items.create({ type: 'note', title: 'N' }, OWNER);
    expect(sdb.db.prepare('SELECT last_seq FROM doc_state WHERE item_id = ?').get(note.id)).toEqual({ last_seq: 0 });
    const file = ss.notes.items.create({ type: 'file', title: 'F' }, OWNER);
    expect(sdb.db.prepare('SELECT COUNT(*) AS n FROM doc_state WHERE item_id = ?').get(file.id)).toEqual({ n: 0 });
  });

  it('writes the materializer\'s doc row through the one feed with the kind the services own', () => {
    const { ss, sdb } = start();
    expect(FEED_ENTITY_KINDS).toContain('doc');
    const note = ss.notes.items.create({ type: 'note' }, OWNER);
    const before = readFeed(sdb.db, 0).nextSeq;
    ss.docs.applyUpdate(note.id, replica().edit((f) => { addParagraph(f, 'b1', 'hello'); })[0]!, null);
    ss.docs.materializer.run(note.id);
    const entries = readFeed(sdb.db, before).entries;
    expect(entries).toMatchObject([{ entityKind: 'doc', entityId: note.id, op: 'upsert', revision: 1, deviceId: null }]);
    expect(sdb.db.prepare("SELECT COUNT(*) AS n FROM tombstones WHERE entity_kind = 'doc'").get()).toEqual({ n: 0 });
  });

  it('moves updated_at on a client body edit and leaves the revision, but not on the Hub\'s own repair', () => {
    const { ss, sdb, clock } = start();
    const note = ss.notes.items.create({ type: 'note' }, OWNER);
    clock.t += 60_000;
    ss.docs.applyUpdate(note.id, replica().edit((f) => { addParagraph(f, 'b1', 'hello'); })[0]!, 'device-a');
    const edited = ss.notes.items.get(note.id)!;
    expect(edited.updatedAt).toBe(new Date(clock.t).toISOString());
    expect(edited.revision).toBe(1);
    // duplicate block ids are repaired on the next open and stored as a Hub-authored update: not an edit of the owner's
    const forked = replica(ss.docs.getState(note.id).state).edit((f) => { addParagraph(f, 'b1', 'copy', 0); });
    clock.t += 60_000;
    ss.docs.applyUpdate(note.id, forked[0]!, 'device-b');
    const touched = ss.notes.items.get(note.id)!.updatedAt;
    expect(touched).toBe(new Date(clock.t).toISOString());
    clock.t += 60_000;
    ss.docs.evict(note.id);
    ss.docs.getState(note.id);
    expect(sdb.db.prepare("SELECT COUNT(*) AS n FROM doc_updates WHERE item_id = ? AND origin = 'hub-repair'").get(note.id)).toEqual({ n: 1 });
    expect(ss.notes.items.get(note.id)!.updatedAt).toBe(touched);
  });

  it('marks an item owner-edited on a client body edit, but not on a capture or restore write or the Hub\'s own repair (Milestone 1032)', () => {
    const { ss, sdb } = start();
    const owned = (id: string): number => (sdb.db.prepare('SELECT owner_edited AS e FROM items WHERE id = ?').get(id) as { e: number }).e;
    const captured = ss.notes.items.create({ type: 'note' }, OWNER);
    ss.docs.applyUpdate(captured.id, replica().edit((f) => { addParagraph(f, 'b1', 'captured'); })[0]!, null, { origin: 'restore' });
    expect(owned(captured.id)).toBe(0);
    const typed = ss.notes.items.create({ type: 'note' }, OWNER);
    ss.docs.applyUpdate(typed.id, replica().edit((f) => { addParagraph(f, 'b1', 'typed'); })[0]!, 'device-a');
    expect(owned(typed.id)).toBe(1);
  });

  it('derives wikilinks through the same links service the routes use, and copies a body into a conflict copy', () => {
    const { ss, sdb, clock } = start();
    const target = ss.notes.items.create({ type: 'note', title: 'Target' }, OWNER);
    const source = ss.notes.items.create({ type: 'note', title: 'Source', tags: Array.from({ length: 30 }, (_, i) => `t${i}`) }, OWNER);
    const author = replica();
    const updates = author.edit((f) => { addWikilink(addParagraph(f, 'blk', 'see '), target.id, 'Target'); });
    for (const update of updates) ss.docs.applyUpdate(source.id, update, null);
    ss.docs.materializer.run(source.id);
    expect(ss.notes.links.backlinks(target.id).links).toMatchObject([{ fromItemId: source.id, fromBlockId: 'blk', kind: 'wikilink' }]);

    const names = (prefix: string): string[] => Array.from({ length: 15 }, (_, i) => `${prefix}${i}`);
    const base = Array.from({ length: 30 }, (_, i) => `t${i}`);
    ss.notes.items.update(source.id, { basedOnRevision: 1, patch: { tags: [...base, ...names('a')] } }, { kind: 'device', id: 'device-a' });
    clock.t += 10_000;
    const result = ss.notes.items.update(source.id, { basedOnRevision: 1, patch: { tags: [...base, ...names('b')] }, at: new Date(clock.t).toISOString() }, { kind: 'device', id: 'device-b' });
    expect(result.status).toBe('conflict-copied');
    const copy = result.conflictCopyId!;
    expect(sdb.db.prepare('SELECT state, last_seq FROM doc_state WHERE item_id = ?').get(copy)).toMatchObject({ last_seq: 1 });
    expect(sdb.db.prepare('SELECT origin, device_id FROM doc_updates WHERE item_id = ?').all(copy)).toEqual([{ origin: 'restore', device_id: null }]);
    expect(updateToBase64(ss.docs.getState(copy).state)).toBe(updateToBase64(ss.docs.getState(source.id).state));
    ss.docs.materializer.run(copy);
    expect(blocksOf(sdb.db, copy)).toHaveLength(1);
    expect(blocksOf(sdb.db, copy)[0]!.text).toMatch(/^see/);
  });

  describe('typed (text-only) wikilinks', () => {
    const apply = (ss: HubSaveSphere, itemId: string, edit: (f: import('yjs').XmlFragment) => void): void => {
      for (const update of replica().edit(edit)) ss.docs.applyUpdate(itemId, update, null);
    };
    const feedCount = (sdb: SaveSphereDb, kind: string): number => (sdb.db.prepare('SELECT COUNT(*) AS n FROM change_feed WHERE entity_kind = ?').get(kind) as { n: number }).n;

    it('makes a typed link to an existing title a backlink once the note is materialized', () => {
      const { ss } = start();
      const target = ss.notes.items.create({ type: 'note', title: 'Target' }, OWNER);
      const source = ss.notes.items.create({ type: 'note', title: 'Source' }, OWNER);
      apply(ss, source.id, (f) => { addTextWikilink(addParagraph(f, 'blk', 'see '), 'target', { label: 'my label' }); }); // case-insensitive title match
      expect(ss.notes.links.backlinks(target.id).links).toEqual([]);
      ss.docs.materializer.run(source.id);
      expect(ss.notes.links.backlinks(target.id).links).toMatchObject([{ fromItemId: source.id, fromBlockId: 'blk', kind: 'wikilink', source: 'wikilink', label: 'my label' }]);
    });

    it('keeps a dangling typed link as text without error, and resolves it when the title is created, renamed to or restored', () => {
      const { ss } = start();
      const source = ss.notes.items.create({ type: 'note', title: 'Source' }, OWNER);
      apply(ss, source.id, (f) => {
        const p = addParagraph(f, 'blk', 'a ');
        addTextWikilink(p, 'Future');
        addTextWikilink(p, 'Renamed');
        addTextWikilink(p, 'Gone');
      });
      expect(() => ss.docs.materializer.run(source.id)).not.toThrow();
      const unresolved = (): Array<string | null> => ss.notes.links.listFrom(source.id).filter((l) => l.toItemId === null).map((l) => l.targetText).sort();
      expect(unresolved()).toEqual(['Future', 'Gone', 'Renamed']);
      const future = ss.notes.items.create({ type: 'note', title: 'Future' }, OWNER);
      expect(ss.notes.links.backlinks(future.id).links).toMatchObject([{ fromItemId: source.id, fromBlockId: 'blk' }]);
      const other = ss.notes.items.create({ type: 'note', title: 'Other' }, OWNER);
      ss.notes.items.update(other.id, { basedOnRevision: 1, patch: { title: 'Renamed' } }, OWNER);
      expect(ss.notes.links.backlinks(other.id).links).toHaveLength(1);
      const gone = ss.notes.items.create({ type: 'note', title: 'Gone' }, OWNER);
      expect(ss.notes.links.backlinks(gone.id).links).toHaveLength(1);
      ss.notes.items.trash(gone.id, OWNER);
      ss.docs.materializer.run(source.id); // re-derivation over a trashed title keeps it unresolved
      expect(ss.notes.links.listFrom(source.id).filter((l) => l.toItemId === null).map((l) => l.targetText)).toEqual(['Gone']);
      ss.notes.items.restore(gone.id, OWNER);
      expect(ss.notes.links.backlinks(gone.id).links).toHaveLength(1);
    });

    it('sends resolved and typed links together, and a block pointer survives only on the resolved one', () => {
      const { ss, sdb } = start();
      const resolved = ss.notes.items.create({ type: 'note', title: 'Resolved' }, OWNER);
      const typed = ss.notes.items.create({ type: 'note', title: 'Typed' }, OWNER);
      const source = ss.notes.items.create({ type: 'note', title: 'Source' }, OWNER);
      apply(ss, source.id, (f) => {
        const p = addParagraph(f, 'blk', 'x ');
        addWikilink(p, resolved.id, 'Resolved');
        addTextWikilink(p, 'Typed', { targetBlockId: 'target-block' }); // the pointer cannot be kept on a text link
        addTextWikilink(p, 'Typed', { targetBlockId: 'target-block' }); // a duplicate node is sent once
        addTextWikilink(p, 'Nowhere');
      });
      ss.docs.materializer.run(source.id);
      const rows = sdb.db.prepare("SELECT to_item_id, to_block_id, target_text FROM links WHERE from_item_id = ? AND source = 'wikilink' ORDER BY target_text").all(source.id);
      expect(rows).toEqual([
        { to_item_id: null, to_block_id: null, target_text: 'Nowhere' },
        { to_item_id: resolved.id, to_block_id: null, target_text: 'Resolved' },
        { to_item_id: typed.id, to_block_id: null, target_text: 'Typed' },
      ]);
    });

    it('does not churn the feed when a second pass finds nothing changed', () => {
      const { ss, sdb } = start();
      const target = ss.notes.items.create({ type: 'note', title: 'Target' }, OWNER);
      const source = ss.notes.items.create({ type: 'note', title: 'Source' }, OWNER);
      apply(ss, source.id, (f) => { const p = addParagraph(f, 'blk', 'x '); addTextWikilink(p, 'Target'); addTextWikilink(p, 'Dangling'); });
      ss.docs.materializer.run(source.id);
      const links = ss.notes.links.listFrom(source.id).map((l) => l.id).sort();
      const before = { link: feedCount(sdb, 'link'), doc: feedCount(sdb, 'doc') };
      expect(links).toHaveLength(2);
      ss.docs.materializer.run(source.id);
      expect(ss.notes.links.listFrom(source.id).map((l) => l.id).sort()).toEqual(links);
      expect({ link: feedCount(sdb, 'link'), doc: feedCount(sdb, 'doc') }).toEqual(before);
      expect(ss.notes.links.backlinks(target.id).links).toHaveLength(1);
      // removing the typed link from the document removes its derived row
      for (const update of replica(ss.docs.getState(source.id).state).edit((f) => { f.delete(0, 1); })) ss.docs.applyUpdate(source.id, update, null);
      ss.docs.materializer.run(source.id);
      expect(ss.notes.links.listFrom(source.id)).toEqual([]);
    });
  });
});

describe('the annotation layer audit row', () => {
  it('names the guest who asked', () => {
    const opened = openSaveSphereDb(hubPaths(mkdtempSync(path.join(os.tmpdir(), 'ss-wire-'))));
    if (opened.status !== 'ready') throw new Error('expected ready');
    const rows: unknown[] = [];
    const ss = createHubSaveSphere({ db: opened.store.db, hubDb: () => { throw new Error('no hub db in this spec'); }, auditWriter: (row) => { rows.push(row); } });
    open = { sdb: opened.store, ss };
    const item = ss.notes.items.create({ type: 'file', title: 'F' }, OWNER).id;
    const sha = 'a'.repeat(64);
    opened.store.db.prepare("INSERT INTO blobs(sha256, size, created_at) VALUES(?, 1, 't')").run(sha);
    opened.store.db.prepare("INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at) VALUES('at1', ?, ?, 'a', 'application/pdf', 1, 'original', 't')").run(item, sha);
    ss.docs.ensurePdfAnnotationLayer(item, 'at1', null, 'guest-1');
    expect(rows).toEqual([expect.objectContaining({ event: 'savesphere.annotation-layer-created', actorKind: 'guest', actorId: 'guest-1' })]);
  });
});

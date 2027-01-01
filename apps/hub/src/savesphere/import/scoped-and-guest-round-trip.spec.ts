import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { UploadHub } from '../../server/uploads-test-helpers.js';
import { addBlobRef, recordBlob } from '../../blobs/registry.js';
import { addParagraph, addTextWikilink, replica } from '../docs/doc-test-helpers.js';
import { OWNER_ACTOR } from '../export/export-fixture.js';
import { readPackageToMap } from '../export/package-reader.js';
import { callerFor, exportPackage, principalFor, startHub, uploadFile } from './import-fixture.js';

/** NOTEBOOK EXPORT AND GUEST PROVENANCE (Milestone 1087, PD-286): nothing from outside the notebook is in the package, and guest-written content is still restricted from AI after import. */

const open: UploadHub[] = [];
const fresh = async (): Promise<UploadHub> => { const hub = await startHub(); open.push(hub); return hub; };
afterAll(async () => { for (const hub of open) await hub.close(); });

const AT = '2026-05-01T10:00:00.000Z';
const run = (hub: UploadHub, sql: string, ...params: Array<string | number | null>): void => { hub.sdb.db.prepare(sql).run(...params); };
const TYPED = 'the guest secret sentence about herons';
const COPIED = 'a phrase the guest wrote somewhere else entirely';
/** Words that belong to what is outside the notebook, or to the guest's identity. */
const FORBIDDEN = ['Zanzibar Merger', 'zebra-tag', 'Quokka view', 'Ocelot notebook', 'the outside body about walruses', 'Mallory', 'guest-mallory', 'share-mallory'];

function write(hub: UploadHub, itemId: string, guest: boolean, edit: (fragment: Y.XmlFragment) => void): void {
  const client = replica(hub.ss!.docs.diffSince(itemId, Y.encodeStateVector(new Y.Doc())));
  for (const update of client.edit(edit)) {
    hub.ss!.docs.applyUpdate(itemId, update, null, guest ? { guest: { guestId: 'guest-mallory', clients: [client.doc.clientID], typedTitles: [] } } : {});
  }
  hub.ss!.docs.materializer.run(itemId);
}

const restricted = (hub: UploadHub): Array<{ text: string; ai_class: number }> =>
  hub.rows<{ text: string; ai_class: number }>('SELECT text, ai_class FROM doc_blocks WHERE ai_class > 0 ORDER BY text');

describe('a title a guest typed as [[Title]] (PD-274)', () => {
  it('still resolves nowhere after a full or a notebook export is imported beside an item of that name', async () => {
    const source = await fresh();
    const { items, collections } = source.ss!.notes;
    const notebook = collections.create({ name: 'Shared' }, OWNER_ACTOR).id;
    const id = items.create({ type: 'note', title: 'Guest page', collectionIds: [notebook] }, OWNER_ACTOR).id;
    const client = replica(source.ss!.docs.diffSince(id, Y.encodeStateVector(new Y.Doc())));
    for (const update of client.edit((x) => { addTextWikilink(addParagraph(x, 'p1', 'see '), 'Private diary'); })) {
      source.ss!.docs.applyUpdate(id, update, null, { guest: { guestId: 'guest-mallory', clients: [client.doc.clientID], typedTitles: ['Private diary'] } });
    }
    source.ss!.docs.materializer.run(id);

    for (const request of [{}, { notebookId: notebook }]) {
      const dest = await fresh();
      const own = dest.ss!.notes.items.create({ type: 'note', title: 'Private diary' }, OWNER_ACTOR).id;
      const uploadId = await uploadFile(dest, (await exportPackage(source, request)).file);
      expect(await dest.ss!.imports!.start({ uploadId, mode: 'merge-as-copies' }, callerFor(dest), principalFor(dest)).done).toMatchObject({ status: 'complete', error: null });
      dest.ss!.docs.materializer.flush();
      expect(dest.rows('SELECT title, guest_id FROM guest_typed_links')).toEqual([{ title: 'Private diary', guest_id: 'imported' }]);
      // Neither at import nor when the owner's item is renamed to it again.
      for (const title of ['Something else', 'Private diary']) dest.ss!.notes.items.update(own, { basedOnRevision: dest.ss!.notes.items.get(own)!.revision, patch: { title } }, OWNER_ACTOR);
      expect(dest.rows("SELECT to_item_id FROM links WHERE target_text = 'Private diary'")).toEqual([{ to_item_id: null }]);
    }
  }, 300_000);
});

describe('a notebook export with guest-written content', () => {
  let source: UploadHub;
  let work: string;
  let inside: string;
  let outside: string;
  let file: string;

  beforeAll(async () => {
    source = await fresh();
    const { items, collections } = source.ss!.notes;
    work = collections.create({ name: 'Work' }, OWNER_ACTOR).id;
    const sub = collections.create({ name: 'Sub', parentId: work }, OWNER_ACTOR).id;
    const other = collections.create({ name: 'Ocelot notebook' }, OWNER_ACTOR).id;
    outside = items.create({ type: 'note', title: 'Zanzibar Merger', tags: ['zebra-tag'], collectionIds: [other] }, OWNER_ACTOR).id;
    inside = items.create({ type: 'note', title: 'Plans', tags: ['inside'], collectionIds: [sub, other] }, OWNER_ACTOR).id;
    run(source, "INSERT INTO views(id, name, kind, source, query, visible_properties, created_at, updated_at) VALUES('view-q', 'Quokka view', 'table', '{}', '{}', '[]', ?, ?)", AT, AT);
    for (const [id, policy] of [['share-mallory', 'excluded'], ['share-read', 'read']] as const) {
      run(source, "INSERT INTO shares(id, target_kind, item_id, capabilities, ai_policy, created_at, updated_at) VALUES(?, 'item', ?, '[]', ?, ?, ?)", id, id === 'share-read' ? outside : inside, policy, AT, AT);
      run(source, "INSERT INTO share_members(share_id, guest_id, added_at) VALUES(?, 'guest-mallory', ?)", id, AT);
    }
    write(source, outside, false, (x) => { addParagraph(x, 'o1', 'the outside body about walruses'); });
    write(source, outside, true, (x) => { addParagraph(x, 'o2', COPIED); });
    write(source, inside, false, (x) => {
      addTextWikilink(addParagraph(x, 'p1', 'see '), 'Zanzibar Merger', { label: 'that deal' });
      addParagraph(x, 'p3', `quoting: ${COPIED}`);
    });
    write(source, inside, true, (x) => { addParagraph(x, 'p2', TYPED); });
    // A file a guest attached, a title and a notebook a guest named, and a guest's comment.
    const put = await source.blobs.put(Buffer.from('guest file'));
    recordBlob(source.sdb.db, { sha256: put.sha256, size: put.size, now: source.clock.t, created: put.created });
    run(source, "INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at, guest_id, guest_shares) VALUES('att-g', ?, ?, 'g.txt', 'text/plain', ?, 'attachment', ?, 'guest-mallory', '[\"share-mallory\"]')", inside, put.sha256, put.size, AT);
    addBlobRef(source.sdb.db, { sha256: put.sha256, ownerKind: 'attachment', ownerId: 'att-g', now: source.clock.t });
    run(source, "UPDATE items SET title_guest_id = 'guest-mallory', title_guest_shares = '[\"share-mallory\"]' WHERE id = ?", inside);
    run(source, "UPDATE collections SET guest_id = 'guest-mallory', guest_shares = '[\"share-read\"]' WHERE id = ?", sub);
    run(source, "INSERT INTO comment_threads(id, item_id, anchor_kind, anchor, quote, resolved_at, resolved_by_kind, resolved_by_name, created_at, updated_at) VALUES('thread-g', ?, 'item', '{\"kind\":\"item\"}', '', ?, 'guest', 'Mallory', ?, ?)", inside, AT, AT, AT);
    run(source, "INSERT INTO comments(id, thread_id, author_kind, author_id, author_name, body, created_at) VALUES('comment-g', 'thread-g', 'guest', 'guest-mallory', 'Mallory', 'a guest remark', ?)", AT);
    source.ss!.docs.materializer.flush();
    file = (await exportPackage(source, { notebookId: work })).file;
  }, 300_000);

  it('holds the notebook and nothing from outside it', async () => {
    const files = await readPackageToMap(file);
    const structure = JSON.parse(files.get('structure.json')!.toString('utf8'));
    expect(structure.items.map((item: { id: string }) => item.id)).toEqual([inside]);
    expect(structure.collections.map((c: { name: string }) => c.name).sort()).toEqual(['Sub', 'Work']);
    expect(structure.tags.map((t: { name: string }) => t.name)).toEqual(['inside']);
    expect(structure.records.views).toEqual([]);
    const states = [...files].filter(([name]) => name.startsWith('states/')).map(([, bytes]) => Buffer.from(JSON.parse(bytes.toString('utf8')).yjsStateBase64, 'base64'));
    const everything = Buffer.concat([...files.values(), ...states]).toString('utf8');
    for (const word of FORBIDDEN) expect(everything, word).not.toContain(word);
  });

  it('refuses the vault and an unknown notebook', () => {
    const exports = source.ss!.exports!;
    expect(() => exports.start({ includeVault: true, exportPassphrase: 'correct horse battery staple', notebookId: work }, callerFor(source))).toThrow('never holds the vault');
    expect(() => exports.preview({ includeVault: false, notebookId: 'nope' })).toThrow('does not exist');
    expect(exports.preview({ includeVault: false, notebookId: work }).summary).toMatchObject({ items: 1, collections: 2, tags: 1, links: 0 });
  });

  it('imports with every guest-written passage, title, name and file still restricted', async () => {
    const dest = await fresh();
    const uploadId = await uploadFile(dest, file);
    const job = await dest.ss!.imports!.start({ uploadId, mode: 'into-empty' }, callerFor(dest), principalFor(dest)).done;
    expect(job).toMatchObject({ status: 'complete', error: null });
    expect(restricted(dest)).toEqual([{ text: `quoting: ${COPIED}`, ai_class: 2 }, { text: TYPED, ai_class: 2 }]);
    expect(dest.rows('SELECT title_guest_id, title_guest_shares FROM items')).toEqual([{ title_guest_id: 'imported', title_guest_shares: '["imported:excluded"]' }]);
    expect(dest.rows("SELECT guest_shares FROM attachments WHERE id = 'att-g'")).toEqual([{ guest_shares: '["imported:excluded"]' }]);
    expect(dest.rows("SELECT guest_shares FROM collections WHERE name = 'Sub'")).toEqual([{ guest_shares: '["imported:read"]' }]);
    expect(dest.rows('SELECT author_name, author_id FROM comments')).toEqual([{ author_name: 'Guest', author_id: 'imported' }]);
    // The restriction survives an edit that reclassifies, and a second round trip.
    write(dest, inside, false, (x) => { addParagraph(x, 'p4', 'an owner line'); });
    expect(restricted(dest)).toHaveLength(2);
    const again = await fresh();
    const second = await uploadFile(again, (await exportPackage(dest)).file);
    expect(await again.ss!.imports!.start({ uploadId: second, mode: 'into-empty' }, callerFor(again), principalFor(again)).done).toMatchObject({ status: 'complete' });
    expect(restricted(again)).toEqual(restricted(dest));
  }, 120_000);

  it('merges without lifting anything that already applies', async () => {
    const before = restricted(source);
    const tags = source.rows('SELECT * FROM tags ORDER BY id');
    const uploadId = await uploadFile(source, file);
    expect(await source.ss!.imports!.start({ uploadId, mode: 'merge-as-copies' }, callerFor(source), principalFor(source)).done).toMatchObject({ status: 'complete', error: null });
    const after = restricted(source);
    for (const row of before) expect(after).toContainEqual(row);
    expect(after.length).toBeGreaterThan(before.length);
    expect(source.rows('SELECT * FROM tags ORDER BY id')).toEqual(tags);
  }, 120_000);
});

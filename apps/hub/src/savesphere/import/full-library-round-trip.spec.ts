import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { ITEM_BASE_KINDS } from '@dude-devtools/savesphere';
import { captureUpdates } from '@dude-devtools/savesphere-doc';
import { AnnotationLayer } from '@dude-devtools/savesphere-pdf/annotations';
import { recordBlob, addBlobRef } from '../../blobs/registry.js';
import type { UploadHub } from '../../server/uploads-test-helpers.js';
import { replaceDerivedPassages } from '../processing/derived-passages.js';
import { rebuildPropertyPassages } from '../structure/property-index.js';
import { OWNER_ACTOR } from '../export/export-fixture.js';
import { callerFor, exportPackage, noteFormsOf, principalFor, startHub, uploadFile } from './import-fixture.js';

/** THE FULL LIBRARY ROUND TRIP (Milestone 1086, PD-286): a library holding one item of every base kind and one of every structure, exported (format 2) and imported into an empty Hub and merged into itself. */

const open: UploadHub[] = [];
const fresh = async (): Promise<UploadHub> => { const hub = await startHub(); open.push(hub); return hub; };
afterAll(async () => { for (const hub of open) await hub.close(); });

const AT = '2026-05-01T10:00:00.000Z';
const run = (hub: UploadHub, sql: string, ...params: Array<string | number | null>): void => { hub.sdb.db.prepare(sql).run(...params); };

async function populate(hub: UploadHub): Promise<Record<string, string>> {
  const ss = hub.ss!;
  const ids: Record<string, string> = {};
  const book = ss.notes.collections.create({ name: 'Shelf' }, OWNER_ACTOR);
  ids['book'] = book.id;
  run(hub, 'UPDATE collections SET is_deck = 1 WHERE id = ?', book.id);
  for (const type of ITEM_BASE_KINDS) {
    if (type === 'file') continue;
    const input = { title: `A ${type}`, tags: ['all'], collectionIds: [book.id] };
    ids[type] = (type === 'canvas' ? ss.notes.items.createCanvas(input, OWNER_ACTOR)
      : type === 'bookmark' ? ss.notes.items.createCaptured({ type, ...input }, OWNER_ACTOR) : ss.notes.items.create({ type, ...input }, OWNER_ACTOR)).id;
    hub.clock.t += 60_000;
  }
  run(hub, "UPDATE items SET inbox_at = ?, inbox_reason = 'capture', pins = '{\"title\":true}', source_meta = ?, snoozed_until = ?, last_opened_at = ? WHERE id = ?", AT, JSON.stringify({ from: ids['book'] }), AT, AT, ids['bookmark']!);

  // A user type with a property of every stored shape, on a custom note.
  run(hub, "INSERT INTO item_types(id, name, icon, base_kind, default_notebook_id, position, created_at, updated_at) VALUES('type-book', 'Book', 'x', 'note', ?, 20, ?, ?)", book.id, AT, AT);
  for (const [id, name, kind, config] of [['prop-pages', 'Pages', 'number', '{}'], ['prop-rel', 'Related', 'relation', '{}'], ['prop-twice', 'Twice', 'formula', '{"source":"prop(\\"Pages\\") * 2"}']] as const) {
    run(hub, "INSERT INTO property_defs(id, type_id, name, kind, config, position, created_at, updated_at) VALUES(?, 'type-book', ?, ?, ?, 0, ?, ?)", id, name, kind, config, AT, AT);
  }
  ids['custom'] = ss.notes.items.create({ type: 'note', title: 'Dune' }, OWNER_ACTOR).id;
  run(hub, "UPDATE items SET type_id = 'type-book' WHERE id = ?", ids['custom']!);
  run(hub, "INSERT INTO item_properties(item_id, property_id, value_number, updated_at) VALUES(?, 'prop-pages', 412, ?)", ids['custom']!, AT);
  run(hub, "INSERT INTO item_properties(item_id, property_id, value_json, updated_at) VALUES(?, 'prop-rel', ?, ?)", ids['custom']!, JSON.stringify([ids['person']]), AT);
  run(hub, "INSERT INTO links(id, from_item_id, to_item_id, kind, target_text, source, created_at) VALUES('link-prop', ?, ?, 'property', 'prop-rel', 'manual', ?)", ids['custom']!, ids['person']!, AT);
  rebuildPropertyPassages(hub.sdb.db, ids['custom']!);
  // A built-in definition the owner renamed.
  run(hub, "UPDATE property_defs SET name = 'When', revision = 2 WHERE id = 'builtin:task:due'");
  run(hub, "INSERT INTO item_properties(item_id, property_id, value_date, updated_at) VALUES(?, 'builtin:task:due', '2026-06-01', ?)", ids['task']!, AT);
  rebuildPropertyPassages(hub.sdb.db, ids['task']!);

  run(hub, "INSERT INTO saved_searches(id, name, query, smart_collection_of, created_at, updated_at) VALUES('search-1', 'Smart', ?, ?, ?, ?)", JSON.stringify({ collectionId: book.id }), book.id, AT, AT);
  run(hub, "INSERT INTO views(id, name, kind, source, query, visible_properties, created_at, updated_at) VALUES('view-1', 'Books', 'table', ?, '{}', ?, ?, ?)",
    JSON.stringify({ kind: 'type', id: 'type-book' }), JSON.stringify(['prop-pages', 'prop-twice']), AT, AT);

  const task = ids['task']!;
  run(hub, "INSERT INTO task_completions(id, task_id, completed_at, satisfied_due, prior_status, created_at) VALUES('done-1', ?, ?, '2026-05-01', 'todo', ?)", task, AT, AT);
  run(hub, "INSERT INTO reminders(id, item_id, kind, at, state, updated_at, created_at) VALUES(?, ?, 'due', ?, 'fired', ?, ?)", `rem:${task}:due:0`, task, AT, AT, AT);
  const card = ids['flashcard']!;
  run(hub, "INSERT INTO card_state(item_id, ordinal, card_key, kind, due, stability, difficulty, reps, state, last_review, updated_at) VALUES(?, 0, 'key-1', 'basic', ?, 2.5, 4.5, 1, 'review', ?, ?)", card, AT, AT, AT);
  run(hub, "INSERT INTO card_reviews(id, item_id, ordinal, kind, rating, reviewed_at, duration_ms, created_at) VALUES('review-1', ?, 0, 'review', 3, ?, 900, ?)", card, AT, AT);
  run(hub, "INSERT INTO card_reviews(id, item_id, ordinal, kind, target_id, reviewed_at, created_at) VALUES('review-2', ?, 0, 'undo', 'review-1', ?, ?)", card, AT, AT);

  const blob = async (text: string): Promise<{ sha256: string; size: number }> => {
    const put = await hub.blobs.put(Buffer.from(text));
    recordBlob(hub.sdb.db, { sha256: put.sha256, size: put.size, now: hub.clock.t, created: put.created });
    return put;
  };
  const icon = await blob('icon-bytes');
  const bookmark = ids['bookmark']!;
  run(hub, "INSERT INTO bookmarks(item_id, url, normalized_url, site_name, icon_sha256, fetch_state) VALUES(?, 'https://example.test/a', 'https://example.test/a', 'Example', ?, 'done')", bookmark, icon.sha256);
  addBlobRef(hub.sdb.db, { sha256: icon.sha256, ownerKind: 'bookmark', ownerId: bookmark, now: hub.clock.t });
  const page = await blob('---\ntitle: "x"\n---\n\nThe zanzibar page survives link rot.\n');
  run(hub, "INSERT INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, params_hash, output_sha256, output_size, created_at) VALUES('art-1', ?, 'readable-text', ?, 'readable-text', '1', 'p', ?, ?, ?)", bookmark, page.sha256, page.sha256, page.size, AT);
  addBlobRef(hub.sdb.db, { sha256: page.sha256, ownerKind: 'derived-artifact', ownerId: 'art-1', now: hub.clock.t });
  const video = await blob('archived-video-bytes');
  run(hub, "INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at) VALUES('att-video', ?, ?, 'archive.mp4', 'video/mp4', ?, 'original', ?)", bookmark, video.sha256, video.size, AT);
  addBlobRef(hub.sdb.db, { sha256: video.sha256, ownerKind: 'attachment', ownerId: 'att-video', now: hub.clock.t });
  replaceDerivedPassages(hub.sdb.db, bookmark, 'art-1', ['The zanzibar page survives link rot.']);
  run(hub, 'INSERT INTO recognition_item_flags(item_id, never_cloud, updated_at) VALUES(?, 1, ?)', ids['note']!, AT);
  // A file item that holds an earlier version of itself, and a custom view over a formula (a computed column).
  const v1 = await blob('version-one');
  const v2 = await blob('version-two');
  ids['file'] = ss.notes.items.createCaptured({ type: 'file', title: 'A file' }, OWNER_ACTOR).id;
  for (const [id, put, role] of [['att-old', v1, 'attachment'], ['att-new', v2, 'original']] as const) {
    run(hub, "INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at) VALUES(?, ?, ?, 'a.txt', 'text/plain', ?, ?, ?)", id, ids['file']!, put.sha256, put.size, role, AT);
    addBlobRef(hub.sdb.db, { sha256: put.sha256, ownerKind: 'attachment', ownerId: id, now: hub.clock.t });
  }
  // A PDF with an annotation layer, a comment thread on the page and one on the item.
  const pdf = await blob('%PDF-1.7 pages');
  run(hub, "INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at) VALUES('att-pdf', ?, ?, 'a.pdf', 'application/pdf', ?, 'attachment', ?)", ids['note']!, pdf.sha256, pdf.size, AT);
  addBlobRef(hub.sdb.db, { sha256: pdf.sha256, ownerKind: 'attachment', ownerId: 'att-pdf', now: hub.clock.t });
  const layer = ss.docs.ensurePdfAnnotationLayer(ids['note']!, 'att-pdf');
  const doc = new Y.Doc();
  const annotations = new AnnotationLayer(doc, { newId: () => 'c1' });
  for (const update of captureUpdates(doc, () => annotations.addComment({ pageIndex: 3, target: { point: [10, 10] }, text: 'ask about the warranty' }))) {
    ss.docs.applyUpdate({ itemId: ids['note']!, docId: layer.docId }, update, null);
  }
  ss.docs.annotations.run(ids['note']!);
  const anchor = JSON.stringify({ kind: 'pdf', attachmentId: 'att-pdf', page: 3, quads: [[0, 12, 100, 12, 0, 0, 100, 0]] });
  run(hub, "INSERT INTO comment_threads(id, item_id, anchor_kind, anchor, attachment_id, quote, created_at, updated_at) VALUES('thread-1', ?, 'pdf', ?, 'att-pdf', 'pages', ?, ?)", ids['note']!, anchor, AT, AT);
  run(hub, "INSERT INTO comments(id, thread_id, author_kind, author_id, author_name, body, created_at) VALUES('comment-1', 'thread-1', 'owner', 'owner-1', 'Owner', 'worth a look', ?)", AT);
  return ids;
}

/** Every library table the export carries, as plain data in a stable order. */
const TABLES: ReadonlyArray<[string, string]> = [
  ['items', 'SELECT id, type, type_id, title, inbox_at, inbox_reason, snoozed_until, source_meta, pins, resurface, last_opened_at, owner_edited, created_at, updated_at FROM items ORDER BY id'],
  ['collections', 'SELECT id, name, is_deck FROM collections ORDER BY id'],
  ['links', 'SELECT id, from_item_id, to_item_id, kind, target_text FROM links ORDER BY id'],
  ['item_types', 'SELECT id, name, icon, base_kind, default_notebook_id, builtin, position, created_at, updated_at FROM item_types ORDER BY id'],
  ['property_defs', 'SELECT id, type_id, name, kind, config, builtin, position FROM property_defs ORDER BY id'],
  ['views', 'SELECT id, name, kind, source, query, visible_properties, page_size FROM views ORDER BY id'],
  ['saved_searches', 'SELECT id, name, query, smart_collection_of FROM saved_searches ORDER BY id'],
  ['item_properties', 'SELECT item_id, property_id, value_text, value_number, value_bool, value_date, value_json, updated_at FROM item_properties ORDER BY item_id, property_id'],
  ['task_completions', 'SELECT id, task_id, completed_at, satisfied_due, prior_status, created_at FROM task_completions ORDER BY id'],
  ['reminders', 'SELECT id, item_id, kind, at, state, snoozed_until, created_at FROM reminders ORDER BY id'],
  ['card_state', 'SELECT * FROM card_state ORDER BY item_id, ordinal'],
  ['card_reviews', 'SELECT id, item_id, ordinal, kind, rating, reviewed_at, duration_ms, target_id FROM card_reviews ORDER BY id'],
  ['bookmarks', 'SELECT * FROM bookmarks ORDER BY item_id'],
  ['derived_artifacts', 'SELECT id, item_id, kind, processor, output_sha256 FROM derived_artifacts ORDER BY id'],
  ['pdf_annotation_layers', 'SELECT doc_id, item_id, attachment_id, source_sha256, created_at FROM pdf_annotation_layers ORDER BY doc_id'],
  ['annotation_states', "SELECT doc_id, state FROM doc_state WHERE kind = 'pdf-annotations' ORDER BY doc_id"],
  ['comment_threads', 'SELECT id, item_id, anchor_kind, anchor, attachment_id, quote, orphaned, created_at FROM comment_threads ORDER BY id'],
  ['comments', 'SELECT id, thread_id, author_kind, author_id, author_name, body, created_at FROM comments ORDER BY id'],
  ['attachments', 'SELECT id, item_id, blob_sha256, role FROM attachments ORDER BY id'],
  ['recognition_item_flags', 'SELECT * FROM recognition_item_flags ORDER BY item_id'],
  ['doc_blocks', 'SELECT item_id, block_id, kind, text FROM doc_blocks ORDER BY item_id, ordinal'],
];
const snapshot = (hub: UploadHub): Record<string, unknown[]> => Object.fromEntries(TABLES.map(([name, sql]) => [name, hub.rows(sql)]));
const count = (hub: UploadHub, sql: string): number => hub.rows<{ n: number }>(sql)[0]!.n;

const importInto = async (hub: UploadHub, file: string, mode: 'into-empty' | 'merge-as-copies') => {
  const uploadId = await uploadFile(hub, file);
  return hub.ss!.imports!.start({ uploadId, mode }, callerFor(hub), principalFor(hub)).done;
};

describe('a library holding one of each round trips', () => {
  let source: UploadHub;
  let ids: Record<string, string>;
  let file: string;

  beforeAll(async () => {
    source = await fresh();
    ids = await populate(source);
    source.ss!.docs.materializer.flush();
    file = (await exportPackage(source)).file;
  }, 300_000);

  it('imports into an empty Hub with every row equal and the blobs, passages and feed rebuilt', async () => {
    const dest = await fresh();
    const uploadId = await uploadFile(dest, file);
    const preview = await dest.ss!.imports!.preview(uploadId, principalFor(dest));
    expect(preview.summary.formatVersion).toBe(2);
    const job = await dest.ss!.imports!.start({ uploadId, mode: 'into-empty' }, callerFor(dest), principalFor(dest)).done;
    expect(job).toMatchObject({ status: 'complete', error: null });
    expect(snapshot(dest)).toEqual(snapshot(source));
    expect(await noteFormsOf(dest)).toEqual(await noteFormsOf(source));
    expect(count(dest, 'SELECT COUNT(*) AS n FROM blobs b WHERE NOT EXISTS (SELECT 1 FROM blob_refs r WHERE r.blob_sha256 = b.sha256)')).toBe(0);
    expect(dest.ss!.notes.search.search({ q: 'zanzibar', limit: 10 }).results.map((hit) => hit.item.id)).toEqual([ids['bookmark']]);
    expect(dest.ss!.notes.search.search({ q: '412', limit: 10 }).results.map((hit) => hit.item.id)).toEqual([ids['custom']]);
    for (const kind of ['item-type', 'property-def', 'view', 'saved-search', 'item-property', 'task-completion', 'reminder', 'card-state', 'card-review', 'bookmark', 'comment-thread', 'comment']) {
      expect(count(dest, `SELECT COUNT(*) AS n FROM change_feed WHERE entity_kind = '${kind}'`), kind).toBeGreaterThan(0);
    }
  }, 120_000);

  it('merges into the Hub that made it, with new ids, references rewired and names kept unique', async () => {
    const before = snapshot(source);
    const job = await importInto(source, file, 'merge-as-copies');
    expect(job).toMatchObject({ status: 'complete', error: null });
    const after = snapshot(source);
    for (const [name] of TABLES) {
      const kept = new Set((before[name] as unknown[]).map((row) => JSON.stringify(row)));
      expect((after[name] as unknown[]).filter((row) => kept.has(JSON.stringify(row))).length, `${name} existing rows`).toBe(kept.size);
    }
    const copy = source.rows<{ id: string; type_id: string }>("SELECT id, type_id FROM items WHERE title = 'Dune' AND id <> ?", ids['custom']!)[0]!;
    expect(copy.type_id).not.toBe('type-book');
    expect(source.rows('SELECT name FROM item_types WHERE id = ?', copy.type_id)).toEqual([{ name: 'Book (imported)' }]);
    const person = source.rows<{ id: string }>("SELECT id FROM items WHERE title = 'A person' AND id <> ?", ids['person']!)[0]!;
    const values = JSON.stringify(source.rows('SELECT * FROM item_properties WHERE item_id = ?', copy.id));
    expect(values).toContain(person.id);
    expect(values).not.toContain(ids['person']!);
    const task = source.rows<{ id: string }>("SELECT id FROM items WHERE title = 'A task' AND id <> ?", ids['task']!)[0]!;
    expect(source.rows('SELECT id FROM reminders WHERE item_id = ?', task.id)).toEqual([{ id: `rem:${task.id}:due:0` }]);
    expect(count(source, "SELECT COUNT(*) AS n FROM card_state WHERE card_key = 'key-1'")).toBe(1);
    const views = source.rows<{ source: string; visible_properties: string }>("SELECT source, visible_properties FROM views WHERE id <> 'view-1'")[0]!;
    expect(views.source).toContain(copy.type_id);
    expect(views.visible_properties).not.toContain('prop-pages');
    const note = source.rows<{ id: string }>("SELECT id FROM items WHERE title = 'A note' AND id <> ?", ids['note']!)[0]!;
    const pdfCopy = source.rows<{ id: string }>("SELECT id FROM attachments WHERE item_id = ? AND media_type = 'application/pdf'", note.id)[0]!;
    expect(pdfCopy.id).not.toBe('att-pdf');
    const thread = source.rows<{ anchor: string; attachment_id: string }>('SELECT anchor, attachment_id FROM comment_threads WHERE item_id = ?', note.id)[0]!;
    expect([thread.attachment_id, JSON.parse(thread.anchor).attachmentId]).toEqual([pdfCopy.id, pdfCopy.id]);
    expect(source.rows<{ doc_id: string }>('SELECT doc_id FROM pdf_annotation_layers WHERE item_id = ?', note.id)[0]!.doc_id).toContain(`pdf-annotations:${pdfCopy.id}:`);
    expect(source.rows('SELECT text FROM doc_blocks WHERE item_id = ? AND kind = ?', note.id, 'annotation')).toEqual([{ text: 'ask about the warranty' }]);
    expect(count(source, "SELECT COUNT(*) AS n FROM links WHERE kind = 'property' AND target_text <> 'prop-rel'")).toBe(1);
  }, 120_000);
});

describe('a reverse rollup round trips (Milestone 1097)', () => {
  it('keeps its direction and follows the relation and target, into an empty Hub and merged as copies', async () => {
    const source = await fresh();
    const { types, properties, itemProperties, computed } = source.ss!.notes.structure;
    const typed = (typeId: string, title: string): string => {
      const id = source.ss!.notes.items.create({ type: 'note', title }, OWNER_ACTOR).id;
      run(source, 'UPDATE items SET type_id = ? WHERE id = ?', typeId, id);
      return id;
    };
    const project = types.create({ name: 'Project' }, OWNER_ACTOR).id;
    const task = types.create({ name: 'Chore' }, OWNER_ACTOR).id;
    const rel = properties.create({ typeId: task, name: 'Project', kind: 'relation', config: { targetTypeId: project } }, OWNER_ACTOR).id;
    const est = properties.create({ typeId: task, name: 'Est', kind: 'number' }, OWNER_ACTOR).id;
    const total = properties.create({ typeId: project, name: 'Total', kind: 'rollup', config: { relationPropertyId: rel, targetPropertyId: est, aggregate: 'sum', reverse: true } }, OWNER_ACTOR).id;
    const p1 = typed(project, 'P1');
    for (const points of [3, 4]) itemProperties.write(typed(task, 'T' + points), [{ propertyId: rel, value: [p1], basedOnRevision: 0 }, { propertyId: est, value: points, basedOnRevision: 0 }], OWNER_ACTOR);
    expect(computed.evaluator(source.clock.t).computedValue(p1, total)).toMatchObject({ value: 7 });
    const { file } = await exportPackage(source);

    const check = (hub: UploadHub, rollupId: string): void => {
      const { config, type_id } = hub.rows<{ config: string; type_id: string }>('SELECT config, type_id FROM property_defs WHERE id = ?', rollupId)[0]!;
      const { relationPropertyId, targetPropertyId, reverse } = JSON.parse(config) as Record<string, string>;
      expect(reverse).toBe(true);
      const owners = hub.rows<{ id: string; type_id: string }>('SELECT id, type_id FROM property_defs WHERE id IN (?, ?)', relationPropertyId!, targetPropertyId!);
      expect(owners).toHaveLength(2);
      expect(owners[0]!.type_id).toBe(owners[1]!.type_id);
      const item = hub.rows<{ id: string }>("SELECT id FROM items WHERE title = 'P1' AND type_id = ?", type_id)[0]!.id;
      expect(hub.ss!.notes.structure.computed.evaluator(hub.clock.t).computedValue(item, rollupId)).toMatchObject({ value: 7 });
    };
    const empty = await fresh();
    expect(await importInto(empty, file, 'into-empty')).toMatchObject({ status: 'complete', error: null });
    check(empty, total);
    expect(await importInto(source, file, 'merge-as-copies')).toMatchObject({ status: 'complete', error: null });
    check(source, total);
    check(source, source.rows<{ id: string }>("SELECT id FROM property_defs WHERE kind = 'rollup' AND id <> ?", total)[0]!.id);
  }, 180_000);
});

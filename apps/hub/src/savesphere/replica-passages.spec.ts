import { afterEach, describe, expect, it } from 'vitest';
import { REPLICA_PASSAGE_LIMITS } from '@dude-devtools/savesphere';
import { transaction } from '@dude-devtools/sqlite-store';
import { readFeed } from './change-feed.js';
import { loadReplicaPassages, noteDerivedPassagesChanged, resolvePassageAttachment } from './replica-passages.js';
import { ANNOTATION_ORDINAL_BASE, deleteDerivedPassages, replaceDerivedPassages, replaceOcrPagePassages } from './processing/derived-passages.js';
import { openFrameworkFixture } from './recognition/framework-fixture.js';
import type { FrameworkFixture } from './recognition/framework-fixture.js';
import { renderTextPng } from './recognition/text-image-fixture.js';

/**
 * Milestone 988 (PD-232): the Hub half of the replica's derived passages. A real `savesphere.db`: the writers of `ocr` passages feed one `passages` row per change, a removed artifact is a tombstone, the answer is
 * text only, bounded per item, anchored (page and attachment) and never reaches a vault item.
 */
const open: FrameworkFixture[] = [];
afterEach(() => { while (open.length > 0) open.pop()!.close(); });
const start = (): FrameworkFixture => { const h = openFrameworkFixture(); open.push(h); return h; };

const passagesFeed = (h: FrameworkFixture, itemId?: string) => readFeed(h.fx.db, 0, 1000).entries.filter((e) => e.entityKind === 'passages' && (itemId === undefined || e.entityId === itemId)).map((e) => ({ id: e.entityId, op: e.op, revision: e.revision }));

/** A file item with an image original and one derived artifact standing for what read it (the artifact id is what an `ocr` block ID names). */
async function scanItem(h: FrameworkFixture, artifactId = 'art1'): Promise<{ itemId: string; attachmentId: string; sha: string }> {
  const made = await h.file(renderTextPng('SCAN', 3).png, 'scan.png');
  h.fx.db.prepare(
    `INSERT INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, params_hash, state, created_at) VALUES(?, ?, 'recognized-text', ?, 'ocr.tesseract', '7', '', 'ok', 't')`,
  ).run(artifactId, made.itemId, made.sha);
  return made;
}
const write = (h: FrameworkFixture, run: () => void): void => transaction(h.fx.db, run);

describe('the replica feed row for derived passages (Milestone 988)', () => {
  it('writes one passages row per ocr change with a rising revision, a tombstone when the artifact is removed and an upsert again when text returns', async () => {
    const h = start();
    const { itemId } = await scanItem(h);
    expect(passagesFeed(h)).toEqual([]);
    write(h, () => replaceOcrPagePassages(h.fx.db, itemId, 'art1', 1, ['alpha bravo']));
    write(h, () => replaceOcrPagePassages(h.fx.db, itemId, 'art1', 2, ['charlie delta']));
    write(h, () => replaceOcrPagePassages(h.fx.db, itemId, 'art1', 2, ['charlie delta']));
    expect(passagesFeed(h)).toEqual([{ id: itemId, op: 'upsert', revision: 1 }, { id: itemId, op: 'upsert', revision: 2 }, { id: itemId, op: 'upsert', revision: 3 }]);
    // An empty page with nothing before it changes nothing; clearing a page that had text is a change.
    write(h, () => replaceOcrPagePassages(h.fx.db, itemId, 'art1', 9, []));
    expect(passagesFeed(h)).toHaveLength(3);
    write(h, () => replaceOcrPagePassages(h.fx.db, itemId, 'art1', 2, []));
    expect(passagesFeed(h).at(-1)).toEqual({ id: itemId, op: 'upsert', revision: 4 });
    // The artifact is superseded or removed: no passage is left, so the row is a delete and the tombstone is written.
    write(h, () => deleteDerivedPassages(h.fx.db, itemId, 'art1'));
    expect(passagesFeed(h).at(-1)).toEqual({ id: itemId, op: 'delete', revision: 5 });
    expect(h.fx.rows("SELECT entity_id FROM tombstones WHERE entity_kind = 'passages'")).toEqual([{ entity_id: itemId }]);
    // Deleting nothing writes nothing; new text clears the tombstone (add-wins).
    write(h, () => deleteDerivedPassages(h.fx.db, itemId, 'art1'));
    expect(passagesFeed(h)).toHaveLength(5);
    write(h, () => replaceOcrPagePassages(h.fx.db, itemId, 'art1', 1, ['echo']));
    expect(passagesFeed(h).at(-1)).toEqual({ id: itemId, op: 'upsert', revision: 6 });
    expect(h.fx.rows("SELECT 1 FROM tombstones WHERE entity_kind = 'passages'")).toEqual([]);
  });

  it('feeds only the kinds a replica is sent: a snapshot artifact (a bookmark or PDF text layer) is not a feed event', async () => {
    const h = start();
    const { itemId } = await scanItem(h);
    write(h, () => replaceDerivedPassages(h.fx.db, itemId, 'snap1', ['readable page text']));
    write(h, () => deleteDerivedPassages(h.fx.db, itemId, 'snap1'));
    expect(passagesFeed(h)).toEqual([]);
    expect(loadReplicaPassages(h.fx.db, [itemId])).toEqual({ found: [], missing: [itemId] });
  });

  it('writes nothing for an id without an items row: the vault never reaches the feed or an answer (PD-138)', async () => {
    const h = start();
    h.vaultItem('vault-secret');
    write(h, () => noteDerivedPassagesChanged(h.fx.db, 'vault-secret'));
    expect(passagesFeed(h)).toEqual([]);
    expect(loadReplicaPassages(h.fx.db, ['vault-secret', 'never-existed'])).toEqual({ found: [], missing: ['vault-secret', 'never-existed'] });
    // A recognition job that names a vault id is skipped before any engine runs, so no passage and no feed row appear.
    await h.framework.runJob('ocr.image', { itemId: 'vault-secret', attachmentId: 'att-x' } as never, 1, new AbortController().signal);
    expect(h.fx.rows("SELECT 1 FROM doc_blocks WHERE item_id = 'vault-secret'")).toEqual([]);
    expect(passagesFeed(h)).toEqual([]);
  });
});

describe('the answer a replica reads (Milestone 988)', () => {
  it('is text only with the page and the attachment: ocr pages in order, annotations first, other kinds left out', async () => {
    const h = start();
    const { itemId, attachmentId } = await scanItem(h);
    write(h, () => {
      replaceOcrPagePassages(h.fx.db, itemId, 'art1', 3, ['third page words']);
      replaceOcrPagePassages(h.fx.db, itemId, 'art1', 1, ['first page words']);
      replaceDerivedPassages(h.fx.db, itemId, 'snap1', ['not fed snapshot']);
      h.fx.db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, ?, 'p1.c7', 'annotation', 'remember the warranty', 'h1')").run(itemId, ANNOTATION_ORDINAL_BASE);
      h.fx.db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, 2, 'p1.junk id', 'annotation', 'malformed anchor', 'h2')").run(itemId);
    });
    const answer = loadReplicaPassages(h.fx.db, [itemId]);
    expect(answer.missing).toEqual([]);
    expect(answer.found).toHaveLength(1);
    expect(answer.found[0]!.passages.map((p) => [p.kind, p.page, p.text, p.attachmentId])).toEqual([
      ['annotation', 2, 'remember the warranty', null],
      ['ocr', 1, 'first page words', attachmentId],
      ['ocr', 3, 'third page words', attachmentId],
    ]);
    expect(answer.found[0]!.passages.every((p) => Object.keys(p).sort().join() === 'attachmentId,blockId,kind,page,text')).toBe(true);
    expect(answer.found[0]!.truncated).toBe(false);
  });

  it('names the attachment of an annotation only when the item has one layered attachment', async () => {
    const h = start();
    const { itemId, attachmentId } = await scanItem(h);
    const layer = (att: string, sha: string): void => {
      h.fx.db.prepare("INSERT INTO pdf_annotation_layers(doc_id, item_id, attachment_id, source_sha256, created_at) VALUES(?, ?, ?, ?, 't')").run(`pdf-annotations:${att}:${sha}`, itemId, att, sha);
    };
    layer(attachmentId, 'a'.repeat(64));
    expect(resolvePassageAttachment(h.fx.db, itemId, 'annotation', 'p0.c1')).toBe(attachmentId);
    layer(attachmentId, 'b'.repeat(64)); // the same attachment re-saved: still one attachment
    expect(resolvePassageAttachment(h.fx.db, itemId, 'annotation', 'p0.c1')).toBe(attachmentId);
    const second = (await h.file(renderTextPng('TWO', 3).png, 'two.png')).attachmentId;
    h.fx.db.prepare("UPDATE attachments SET item_id = ?, role = 'attachment' WHERE id = ?").run(itemId, second);
    layer(second, 'c'.repeat(64));
    expect(resolvePassageAttachment(h.fx.db, itemId, 'annotation', 'p0.c1')).toBeNull();
    expect(resolvePassageAttachment(h.fx.db, itemId, 'ocr', 'p1.unknown-artifact')).toBeNull();
    expect(resolvePassageAttachment(h.fx.db, itemId, 'paragraph', 'blk')).toBeNull();
  });

  it('is bounded per item: at most the passage count and the character ceiling, truncated says so, whole passages only', async () => {
    const h = start();
    const { itemId } = await scanItem(h);
    write(h, () => {
      for (let page = 1; page <= REPLICA_PASSAGE_LIMITS.maxPassages + 20; page += 1) replaceOcrPagePassages(h.fx.db, itemId, 'art1', page, [`page ${page} text`]);
    });
    const many = loadReplicaPassages(h.fx.db, [itemId]).found[0]!;
    expect(many.passages).toHaveLength(REPLICA_PASSAGE_LIMITS.maxPassages);
    expect(many.truncated).toBe(true);
    expect(many.passages[0]!.page).toBe(1);
    expect(many.passages.at(-1)!.page).toBe(REPLICA_PASSAGE_LIMITS.maxPassages);

    const other = await scanItem(h, 'art2');
    const big = 'w'.repeat(1_200);
    write(h, () => { for (let page = 1; page <= 300; page += 1) replaceOcrPagePassages(h.fx.db, other.itemId, 'art2', page, [big]); });
    const heavy = loadReplicaPassages(h.fx.db, [other.itemId]).found[0]!;
    expect(heavy.truncated).toBe(true);
    expect(heavy.passages.reduce((n, p) => n + p.text.length, 0)).toBeLessThanOrEqual(REPLICA_PASSAGE_LIMITS.maxChars);
    expect(heavy.passages.every((p) => p.text === big)).toBe(true);
  });

  it('is the same text the Hub search finds: the hit carries the kind, the anchor and the attachment', async () => {
    const h = start();
    const { itemId, attachmentId } = await scanItem(h);
    write(h, () => replaceOcrPagePassages(h.fx.db, itemId, 'art1', 4, ['harbour pelican census']));
    const hit = h.fx.search.search({ q: 'pelican' }).results[0]!;
    expect(hit.item.id).toBe(itemId);
    expect(hit.snippet).toMatchObject({ kind: 'ocr', blockId: 'p4.art1', attachmentId });
  });
});

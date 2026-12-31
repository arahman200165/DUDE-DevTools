import { afterEach, describe, expect, it } from 'vitest';
import { ATTACHMENTS_PER_ITEM_MAX } from '@dude-devtools/savesphere';
import { blobRefCount, getBlobRow } from '../blobs/registry.js';
import { OTHER_PRINCIPAL, OWNER_PRINCIPAL, openAttachmentsFixture, sha256Of } from './attachments-fixture.js';
import { SaveSphereError } from './context.js';
import { OWNER } from './notes-fixture.js';

const open: Array<ReturnType<typeof openAttachmentsFixture>> = [];
const start = (): ReturnType<typeof openAttachmentsFixture> => {
  const fx = openAttachmentsFixture();
  open.push(fx);
  return fx;
};
afterEach(() => { while (open.length > 0) open.pop()!.close(); });

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const refused = (run: () => unknown): SaveSphereError | undefined => {
  try { run(); } catch (error) { return error instanceof SaveSphereError ? error : undefined; }
  return undefined;
};
const owners = (fx: ReturnType<typeof openAttachmentsFixture>, sha: string): string[] =>
  fx.rows<{ owner_kind: string; owner_id: string }>('SELECT owner_kind, owner_id FROM blob_refs WHERE blob_sha256 = ? ORDER BY owner_kind, owner_id', sha).map((r) => `${r.owner_kind}:${r.owner_id}`);

describe('attachments service: adding a file', () => {
  it('adopts a completed upload as a note attachment: the row, the blob reference swap, the feed row, the audit row and the item clock', async () => {
    const fx = start();
    const note = fx.items.create({ type: 'note', title: 'Note' }, OWNER);
    const payload = bytes('hello attachment');
    const sha = sha256Of(payload);
    const uploadId = await fx.upload(payload, { name: 'hello.txt', mime: 'text/plain' });
    expect(owners(fx, sha)).toEqual([`upload:${uploadId}`]);
    fx.advance();

    const attachment = fx.attachments.add(note.id, { uploadId }, OWNER, OWNER_PRINCIPAL);
    expect(attachment).toMatchObject({ itemId: note.id, sha256: sha, name: 'hello.txt', mediaType: 'text/plain', size: payload.byteLength, role: 'attachment', trashedAt: null, revision: 1 });
    expect(fx.attachments.get(attachment.id)).toEqual(attachment);
    expect(fx.attachments.list(note.id)).toEqual([attachment]);

    // The blob is stored once and now belongs to the attachment, never unreferenced in between.
    expect(owners(fx, sha)).toEqual([`attachment:${attachment.id}`]);
    expect(getBlobRow(fx.db, sha)).toMatchObject({ size: payload.byteLength, state: 'ok', unreferencedSince: null });
    expect(fx.rows('SELECT attached_at FROM uploads WHERE id = ?', uploadId)).toEqual([{ attached_at: fx.now() }]);

    expect(fx.rows("SELECT entity_kind, entity_id, op, revision FROM change_feed WHERE entity_kind = 'attachment'")).toEqual([{ entity_kind: 'attachment', entity_id: attachment.id, op: 'upsert', revision: 1 }]);
    expect(fx.items.get(note.id)!.updatedAt).toBe(new Date(fx.now()).toISOString());
    expect(fx.items.get(note.id)!.revision).toBe(1); // a file added is not a metadata edit

    const audit = fx.outbox().filter((row) => row.event === 'savesphere.attachment-added');
    expect(audit).toHaveLength(1);
    expect(JSON.parse(audit[0]!.payload_json)).toEqual({ itemId: note.id, attachmentId: attachment.id, role: 'attachment', size: payload.byteLength });
    expect(audit[0]!.payload_json).not.toContain('hello.txt'); // ids and the size only
  });

  it('answers the attachment already there when the same file is attached again (Milestone 1089)', async () => {
    const fx = start();
    const note = fx.items.create({ type: 'note' }, OWNER);
    const first = fx.attachments.add(note.id, { uploadId: await fx.upload(bytes('same'), { name: 'page.jpg' }) }, OWNER, OWNER_PRINCIPAL);
    const again = await fx.upload(bytes('same'), { name: 'page.jpg' });
    expect(fx.attachments.add(note.id, { uploadId: again }, OWNER, OWNER_PRINCIPAL)).toEqual(first);
    expect(fx.attachments.list(note.id)).toHaveLength(1);
    expect(owners(fx, sha256Of(bytes('same')))).toEqual([`attachment:${first.id}`]);
    // Another name is another attachment, and so is the same file after the first was removed.
    fx.attachments.add(note.id, { uploadId: await fx.upload(bytes('same'), { name: 'copy.jpg' }) }, OWNER, OWNER_PRINCIPAL);
    fx.attachments.trash(note.id, first.id, OWNER);
    expect(fx.attachments.add(note.id, { uploadId: await fx.upload(bytes('same'), { name: 'page.jpg' }) }, OWNER, OWNER_PRINCIPAL).id).not.toBe(first.id);
  });

  it('takes the name and the media type from the upload, lets the caller override them, and normalizes both', async () => {
    const fx = start();
    const note = fx.items.create({ type: 'note' }, OWNER);
    const fromUpload = fx.attachments.add(note.id, { uploadId: await fx.upload(bytes('a'), { name: 'from-upload.png', mime: 'IMAGE/PNG; charset=x' }) }, OWNER, OWNER_PRINCIPAL);
    expect(fromUpload).toMatchObject({ name: 'from-upload.png', mediaType: 'image/png' });
    const overridden = fx.attachments.add(note.id, { uploadId: await fx.upload(bytes('b'), { name: 'x', mime: 'text/plain' }), name: '..\\evil/‮txt\u0000.bin', mediaType: 'Application/PDF' }, OWNER, OWNER_PRINCIPAL);
    expect(overridden).toMatchObject({ name: 'txt.bin', mediaType: 'application/pdf' });
    const untyped = fx.attachments.add(note.id, { uploadId: await fx.upload(bytes('c'), { name: 'plain' }) }, OWNER, OWNER_PRINCIPAL);
    expect(untyped.mediaType).toBe('application/octet-stream');
  });

  it('refuses a file with no name, a bad media type, an unknown upload, someone else\'s upload and an unfinished one, changing nothing', async () => {
    const fx = start();
    const note = fx.items.create({ type: 'note' }, OWNER);
    const nameless = await fx.upload(bytes('n'));
    const typed = await fx.upload(bytes('t'), { name: 't.bin' });
    const foreign = await fx.upload(bytes('f'), { name: 'f.bin', principal: OTHER_PRINCIPAL });
    const unfinished = await fx.upload(bytes('u'), { name: 'u.bin', complete: false });
    const attempts: Array<[string, () => unknown, string]> = [
      ['no name', () => fx.attachments.add(note.id, { uploadId: nameless }, OWNER, OWNER_PRINCIPAL), 'invalid'],
      ['bad media type', () => fx.attachments.add(note.id, { uploadId: typed, mediaType: 'not a type' }, OWNER, OWNER_PRINCIPAL), 'invalid'],
      ['unknown upload', () => fx.attachments.add(note.id, { uploadId: 'nope' }, OWNER, OWNER_PRINCIPAL), 'not-found'],
      ['foreign upload', () => fx.attachments.add(note.id, { uploadId: foreign }, OWNER, OWNER_PRINCIPAL), 'not-found'],
      ['unfinished upload', () => fx.attachments.add(note.id, { uploadId: unfinished, name: 'u.bin' }, OWNER, OWNER_PRINCIPAL), 'upload-not-complete'],
      ['unknown item', () => fx.attachments.add('missing', { uploadId: typed }, OWNER, OWNER_PRINCIPAL), 'not-found'],
    ];
    for (const [label, run, code] of attempts) expect(refused(run)?.code, label).toBe(code);
    expect(fx.rows('SELECT COUNT(*) AS n FROM attachments')).toEqual([{ n: 0 }]);
    expect(fx.rows("SELECT COUNT(*) AS n FROM change_feed WHERE entity_kind = 'attachment'")).toEqual([{ n: 0 }]);
    expect(owners(fx, sha256Of(bytes('t')))).toEqual([`upload:${typed}`]); // still the upload's, so garbage collection keeps it
    expect(fx.outbox().filter((row) => row.event.startsWith('savesphere.attachment'))).toEqual([]);
  });

  it('refuses to change the files of a trashed item and of an item that does not exist', async () => {
    const fx = start();
    const note = fx.items.create({ type: 'note' }, OWNER);
    const uploadId = await fx.upload(bytes('x'), { name: 'x.bin' });
    const attachment = fx.attachments.add(note.id, { uploadId }, OWNER, OWNER_PRINCIPAL);
    fx.items.trash(note.id, OWNER);
    const second = await fx.upload(bytes('y'), { name: 'y.bin' });
    expect(refused(() => fx.attachments.add(note.id, { uploadId: second }, OWNER, OWNER_PRINCIPAL))?.code).toBe('invalid');
    expect(refused(() => fx.attachments.trash(note.id, attachment.id, OWNER))?.code).toBe('invalid');
    expect(fx.attachments.list(note.id)).toHaveLength(1);
    fx.items.restore(note.id, OWNER);
    expect(fx.attachments.add(note.id, { uploadId: second }, OWNER, OWNER_PRINCIPAL).name).toBe('y.bin');
  });

  it('stores identical bytes once and gives each attachment its own reference', async () => {
    const fx = start();
    const note = fx.items.create({ type: 'note' }, OWNER);
    const a = fx.attachments.add(note.id, { uploadId: await fx.upload(bytes('same'), { name: 'one.txt' }) }, OWNER, OWNER_PRINCIPAL);
    const b = fx.attachments.add(note.id, { uploadId: await fx.upload(bytes('same'), { name: 'two.txt' }) }, OWNER, OWNER_PRINCIPAL);
    expect(a.sha256).toBe(b.sha256);
    expect(fx.rows('SELECT COUNT(*) AS n FROM blobs')).toEqual([{ n: 1 }]);
    expect(owners(fx, a.sha256)).toEqual([`attachment:${a.id}`, `attachment:${b.id}`].sort());
  });

  it(`stops at ${ATTACHMENTS_PER_ITEM_MAX} files on one note (trashed ones count)`, async () => {
    const fx = start();
    const note = fx.items.create({ type: 'note' }, OWNER);
    const first = fx.attachments.add(note.id, { uploadId: await fx.upload(bytes('seed'), { name: 'seed.bin' }) }, OWNER, OWNER_PRINCIPAL);
    const insert = fx.db.prepare("INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at) VALUES(?, ?, ?, 'n', 'text/plain', 4, 'attachment', ?)");
    for (let i = 1; i < ATTACHMENTS_PER_ITEM_MAX; i += 1) insert.run(`filler-${i}`, note.id, first.sha256, '2026-10-31T00:00:00.000Z');
    expect(fx.attachments.list(note.id)).toHaveLength(ATTACHMENTS_PER_ITEM_MAX);
    const over = await fx.upload(bytes('over'), { name: 'over.bin' });
    expect(refused(() => fx.attachments.add(note.id, { uploadId: over }, OWNER, OWNER_PRINCIPAL))?.code).toBe('limit-exceeded');
    expect(owners(fx, sha256Of(bytes('over')))).toEqual([`upload:${over}`]);
  });
});

describe('attachments service: File items', () => {
  it('creates a File item and its original together, titled after the file unless a title is given', async () => {
    const fx = start();
    const sha = sha256Of(bytes('the file'));
    const created = fx.attachments.createFileItem({ file: { uploadId: await fx.upload(bytes('the file'), { name: 'report.pdf', mime: 'application/pdf' }) }, tags: ['Work'] }, OWNER, OWNER_PRINCIPAL);
    expect(created.item).toMatchObject({ type: 'file', title: 'report.pdf', tags: ['work'], trashedAt: null });
    expect(created.attachment).toMatchObject({ itemId: created.item.id, sha256: sha, name: 'report.pdf', mediaType: 'application/pdf', role: 'original' });
    expect(fx.attachments.list(created.item.id)).toEqual([created.attachment]);
    expect(fx.rows('SELECT COUNT(*) AS n FROM doc_state')).toEqual([{ n: 0 }]); // a file has no body

    const titled = fx.attachments.createFileItem({ title: 'Quarterly', file: { uploadId: await fx.upload(bytes('second'), { name: 'q.pdf' }) } }, OWNER, OWNER_PRINCIPAL);
    expect(titled.item.title).toBe('Quarterly');
    const feed = fx.rows<{ entity_kind: string }>("SELECT entity_kind FROM change_feed WHERE entity_kind IN ('item', 'attachment') ORDER BY seq").map((r) => r.entity_kind);
    expect(feed).toEqual(expect.arrayContaining(['item', 'attachment']));
  });

  it('leaves neither the item nor a reference behind when the file is refused', async () => {
    const fx = start();
    const unfinished = await fx.upload(bytes('late'), { name: 'late.bin', complete: false });
    const foreign = await fx.upload(bytes('theirs'), { name: 'theirs.bin', principal: OTHER_PRINCIPAL });
    expect(refused(() => fx.attachments.createFileItem({ file: { uploadId: unfinished } }, OWNER, OWNER_PRINCIPAL))?.code).toBe('upload-not-complete');
    expect(refused(() => fx.attachments.createFileItem({ file: { uploadId: foreign } }, OWNER, OWNER_PRINCIPAL))?.code).toBe('not-found');
    expect(refused(() => fx.attachments.createFileItem({ file: { uploadId: 'ghost' } }, OWNER, OWNER_PRINCIPAL))?.code).toBe('not-found');
    expect(fx.rows('SELECT COUNT(*) AS n FROM items')).toEqual([{ n: 0 }]);
    expect(fx.rows('SELECT COUNT(*) AS n FROM attachments')).toEqual([{ n: 0 }]);
    expect(fx.outbox().filter((row) => row.event === 'savesphere.item-created')).toEqual([]);
    expect(owners(fx, sha256Of(bytes('theirs')))).toEqual([`upload:${foreign}`]);
  });

  it('gives an empty File item its one original later, and refuses a second, an attachment role on a file and an original on a note', async () => {
    const fx = start();
    const file = fx.items.create({ type: 'file', title: 'Empty' }, OWNER);
    const note = fx.items.create({ type: 'note' }, OWNER);
    const one = await fx.upload(bytes('one'), { name: 'one.bin' });
    const two = await fx.upload(bytes('two'), { name: 'two.bin' });
    expect(refused(() => fx.attachments.add(file.id, { uploadId: one, role: 'attachment' }, OWNER, OWNER_PRINCIPAL))?.code).toBe('invalid');
    expect(refused(() => fx.attachments.add(note.id, { uploadId: one, role: 'original' }, OWNER, OWNER_PRINCIPAL))?.code).toBe('invalid');
    expect(fx.attachments.add(file.id, { uploadId: one }, OWNER, OWNER_PRINCIPAL).role).toBe('original');
    expect(refused(() => fx.attachments.add(file.id, { uploadId: two }, OWNER, OWNER_PRINCIPAL))?.code).toBe('exists');
    expect(fx.attachments.list(file.id)).toHaveLength(1);
    expect(owners(fx, sha256Of(bytes('two')))).toEqual([`upload:${two}`]);
  });
});

describe('attachments service: soft remove', () => {
  it('trashes and restores an attachment: the blob stays referenced, the revision and the feed move, nothing is deleted', async () => {
    const fx = start();
    const note = fx.items.create({ type: 'note' }, OWNER);
    const attachment = fx.attachments.add(note.id, { uploadId: await fx.upload(bytes('keep me'), { name: 'keep.txt' }) }, OWNER, OWNER_PRINCIPAL);
    fx.advance();

    const trashed = fx.attachments.trash(note.id, attachment.id, OWNER);
    expect(trashed).toMatchObject({ id: attachment.id, revision: 2, trashedAt: new Date(fx.now()).toISOString() });
    expect(fx.attachments.list(note.id)).toEqual([]);
    expect(fx.attachments.list(note.id, { trashed: true })).toEqual([trashed]);
    expect(fx.attachments.list(note.id, { trashed: 'any' })).toEqual([trashed]);
    expect(owners(fx, attachment.sha256)).toEqual([`attachment:${attachment.id}`]);
    expect(getBlobRow(fx.db, attachment.sha256)).toMatchObject({ unreferencedSince: null });
    expect(fx.attachments.trash(note.id, attachment.id, OWNER)).toEqual(trashed); // already trashed: nothing more happens

    fx.advance();
    const restored = fx.attachments.restore(note.id, attachment.id, OWNER);
    expect(restored).toMatchObject({ revision: 3, trashedAt: null });
    expect(fx.attachments.restore(note.id, attachment.id, OWNER)).toEqual(restored);
    expect(fx.attachments.list(note.id)).toEqual([restored]);

    expect(fx.rows("SELECT revision FROM change_feed WHERE entity_kind = 'attachment' AND entity_id = ? ORDER BY seq", attachment.id).map((r) => (r as { revision: number }).revision)).toEqual([1, 2, 3]);
    expect(fx.outbox().map((row) => row.event).filter((event) => event.startsWith('savesphere.attachment'))).toEqual(['savesphere.attachment-added', 'savesphere.attachment-trashed', 'savesphere.attachment-restored']);
    expect(fx.rows("SELECT COUNT(*) AS n FROM tombstones WHERE entity_kind = 'attachment'")).toEqual([{ n: 0 }]);
  });

  it('never trashes a File item\'s original on its own, and answers not-found for an attachment that belongs to another item', async () => {
    const fx = start();
    const { item, attachment } = fx.attachments.createFileItem({ file: { uploadId: await fx.upload(bytes('orig'), { name: 'orig.bin' }) } }, OWNER, OWNER_PRINCIPAL);
    const note = fx.items.create({ type: 'note' }, OWNER);
    const noteFile = fx.attachments.add(note.id, { uploadId: await fx.upload(bytes('side'), { name: 'side.bin' }) }, OWNER, OWNER_PRINCIPAL);
    expect(refused(() => fx.attachments.trash(item.id, attachment.id, OWNER))?.code).toBe('invalid');
    expect(refused(() => fx.attachments.trash(item.id, noteFile.id, OWNER))?.code).toBe('not-found');
    expect(refused(() => fx.attachments.restore(note.id, attachment.id, OWNER))?.code).toBe('not-found');
    expect(fx.attachments.get(attachment.id)).toMatchObject({ trashedAt: null, revision: 1 });
  });
});

describe('attachments service: finding and releasing blobs', () => {
  it('names the attachment that makes a blob servable, a live one first, and knows nothing about a hash no attachment holds', async () => {
    const fx = start();
    const note = fx.items.create({ type: 'note' }, OWNER);
    const older = fx.attachments.add(note.id, { uploadId: await fx.upload(bytes('twin'), { name: 'older.txt', mime: 'text/plain' }) }, OWNER, OWNER_PRINCIPAL);
    fx.advance();
    const newer = fx.attachments.add(note.id, { uploadId: await fx.upload(bytes('twin'), { name: 'newer.txt', mime: 'text/plain' }) }, OWNER, OWNER_PRINCIPAL);
    expect(fx.attachments.findByBlob(older.sha256)?.id).toBe(older.id);
    fx.advance();
    fx.attachments.trash(note.id, older.id, OWNER);
    expect(fx.attachments.findByBlob(older.sha256)?.id).toBe(newer.id); // the live one wins over the older trashed one
    fx.advance();
    fx.attachments.trash(note.id, newer.id, OWNER);
    expect(fx.attachments.findByBlob(older.sha256)?.id).toBe(older.id); // all trashed: still the owner's, still servable
    expect(fx.attachments.findByBlob('c'.repeat(64))).toBeUndefined();
    const stray = await fx.blobs.put(bytes('stored but never attached'));
    expect(fx.attachments.findByBlob(stray.sha256)).toBeUndefined();
  });

  it('releases every blob reference an item holds for the purge, and leaves the rows for the cascade', async () => {
    const fx = start();
    const note = fx.items.create({ type: 'note' }, OWNER);
    const other = fx.items.create({ type: 'note' }, OWNER);
    const a = fx.attachments.add(note.id, { uploadId: await fx.upload(bytes('mine one'), { name: 'a.txt' }) }, OWNER, OWNER_PRINCIPAL);
    const b = fx.attachments.add(note.id, { uploadId: await fx.upload(bytes('mine two'), { name: 'b.txt' }) }, OWNER, OWNER_PRINCIPAL);
    fx.attachments.trash(note.id, b.id, OWNER);
    const kept = fx.attachments.add(other.id, { uploadId: await fx.upload(bytes('not mine'), { name: 'c.txt' }) }, OWNER, OWNER_PRINCIPAL);
    fx.advance();

    expect(fx.attachments.releaseItemBlobRefs(note.id)).toBe(2);
    expect(blobRefCount(fx.db, a.sha256)).toBe(0);
    expect(blobRefCount(fx.db, b.sha256)).toBe(0);
    expect(getBlobRow(fx.db, a.sha256)!.unreferencedSince).toBe(new Date(fx.now()).toISOString()); // the grace period starts now
    expect(blobRefCount(fx.db, kept.sha256)).toBe(1);
    expect(fx.attachments.list(note.id, { trashed: 'any' })).toHaveLength(2);
    expect(fx.attachments.releaseItemBlobRefs(note.id)).toBe(0);

    fx.db.prepare('DELETE FROM items WHERE id = ?').run(note.id); // what the purge does next
    expect(fx.rows('SELECT id FROM attachments')).toEqual([{ id: kept.id }]);
  });
});

import { describe, expect, it } from 'vitest';
import { composeMirrorFile, splitMirrorFile } from '@dude-devtools/savesphere';
import { MirrorFsError } from './mirror-ports';
import { ITEM1, ITEM2, NB1, NB2, createEngineKit, payload, sha } from './mirror-test-kit';

const mdFiles = (kit: ReturnType<typeof createEngineKit>): string[] => kit.mem.files().filter((f) => f.endsWith('.md') && !f.startsWith('.savesphere/'));

describe('mirror engine: first write', () => {
  it('writes a note atomically into its notebook folder with front matter and journals it', async () => {
    const kit = createEngineKit();
    const result = await kit.engine.push(kit.grant, payload());
    expect(result).toEqual({ outcome: 'written' });
    const files = mdFiles(kit);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^Work\/Meeting notes.*\.md$/);
    const text = kit.mem.text(files[0]!)!;
    const parts = splitMirrorFile(text);
    expect(parts.frontMatterRaw).toContain(ITEM1);
    expect(parts.body).toContain('Hello world');
    const row = kit.journal.row(kit.grant.id, ITEM1)!;
    expect(row).toMatchObject({ path: files[0], state: 'written', reason: null, textHash: sha(text) });
    // the content went through a temp file under .savesphere/tmp and was renamed in
    expect(kit.mem.calls.some((c) => c.startsWith('writeTemp') && c.includes('.savesphere'))).toBe(true);
    expect(kit.mem.calls.some((c) => c.startsWith('rename'))).toBe(true);
    expect(kit.engine.echo(kit.grant.id).isEcho(files[0]!, sha(text))).toBe(true);
  });

  it('is unchanged on a second identical push and writes nothing more', async () => {
    const kit = createEngineKit();
    await kit.engine.push(kit.grant, payload());
    const before = kit.mem.calls.length;
    expect(await kit.engine.push(kit.grant, payload())).toEqual({ outcome: 'unchanged' });
    expect(kit.mem.calls.slice(before).filter((c) => /^(writeTemp|writeNew|rename)/.test(c))).toEqual([]);
  });

  it('updates the same file in place when the text changes', async () => {
    const kit = createEngineKit();
    await kit.engine.push(kit.grant, payload());
    const path = mdFiles(kit)[0]!;
    expect(await kit.engine.push(kit.grant, payload({ body: 'Changed\n', updated: '2026-12-10T10:00:00.000Z' }))).toMatchObject({ outcome: 'written' });
    expect(mdFiles(kit)).toEqual([path]);
    expect(kit.mem.text(path)).toContain('Changed');
  });

  it('never mirrors a vault item or a type without a layout', async () => {
    const kit = createEngineKit();
    expect(await kit.engine.push(kit.grant, payload({ type: 'task' as 'note' }))).toEqual({ outcome: 'skipped', reason: 'not-mirrored' });
    expect(await kit.engine.push(kit.grant, payload({ type: 'password' as 'note' }))).toEqual({ outcome: 'skipped', reason: 'not-mirrored' });
    expect(kit.mem.files()).toEqual([]);
  });

  it('skips an item outside the grant scope without writing', async () => {
    const kit = createEngineKit();
    const grant = { ...kit.grant, scope: { notebookIds: [NB2] } };
    expect(await kit.engine.push(grant, payload())).toEqual({ outcome: 'skipped', reason: 'out-of-scope' });
    expect(kit.mem.files()).toEqual([]);
  });

  it('refuses when the folder is gone', async () => {
    const kit = createEngineKit();
    kit.mem.entries.delete(kit.mem.root);
    expect(await kit.engine.push(kit.grant, payload())).toEqual({ outcome: 'refused', reason: 'folder-unavailable' });
  });
});

describe('mirror engine: never overwrites what it did not write', () => {
  it('writes a conflict sibling when the planned path is occupied by an unknown file', async () => {
    const kit = createEngineKit();
    await kit.engine.push(kit.grant, payload());
    const path = mdFiles(kit)[0]!;
    // a second device-less run: forget the journal, leave the file (somebody else's file at the planned path)
    kit.journal.rows.clear();
    kit.mem.put(path, 'somebody else wrote this');
    const result = await kit.engine.push(kit.grant, payload({ body: 'new text\n' }));
    expect(result).toEqual({ outcome: 'needs-attention', reason: 'path-occupied' });
    expect(kit.mem.text(path)).toBe('somebody else wrote this');
    const sibling = mdFiles(kit).find((f) => f !== path)!;
    expect(sibling).toMatch(/conflict/);
    expect(kit.journal.row(kit.grant.id, ITEM1)).toMatchObject({ state: 'needs-attention', reason: 'path-occupied', path: sibling });
  });

  it('adopts a file that already holds exactly the same text', async () => {
    const kit = createEngineKit();
    await kit.engine.push(kit.grant, payload());
    const path = mdFiles(kit)[0]!;
    kit.journal.rows.clear();
    expect(await kit.engine.push(kit.grant, payload())).toEqual({ outcome: 'unchanged' });
    expect(mdFiles(kit)).toEqual([path]);
    expect(kit.journal.row(kit.grant.id, ITEM1)?.state).toBe('written');
  });

  it('leaves a file edited outside untouched and writes a conflict copy beside it, once', async () => {
    const kit = createEngineKit();
    await kit.engine.push(kit.grant, payload());
    const path = mdFiles(kit)[0]!;
    const edited = `${kit.mem.text(path)}\nmy own line\n`;
    kit.mem.put(path, edited);
    const next = payload({ body: 'Changed in the app\n', updated: '2026-12-10T10:00:00.000Z' });
    expect(await kit.engine.push(kit.grant, next)).toEqual({ outcome: 'needs-attention', reason: 'edited-outside' });
    expect(kit.mem.text(path)).toBe(edited);
    const siblings = mdFiles(kit).filter((f) => f !== path);
    expect(siblings).toHaveLength(1);
    expect(kit.mem.text(siblings[0]!)).toContain('Changed in the app');
    // the very same push again does not pile up copies
    expect(await kit.engine.push(kit.grant, next)).toEqual({ outcome: 'needs-attention', reason: 'edited-outside' });
    expect(mdFiles(kit).filter((f) => f !== path)).toHaveLength(1);
  });

  it('does not replace a file that is edited between the check and the rename (hash re-checked after the temp write)', async () => {
    const kit = createEngineKit();
    await kit.engine.push(kit.grant, payload());
    const path = mdFiles(kit)[0]!;
    let touched = false;
    const original = kit.mem.fs.writeTemp;
    kit.mem.fs.writeTemp = async (p, d, o) => { await original(p, d, o); if (!touched && p.includes('.savesphere')) { touched = true; kit.mem.put(path, 'edited during the write'); } };
    const result = await kit.engine.push(kit.grant, payload({ body: 'Changed\n', updated: '2026-12-10T10:00:00.000Z' }));
    expect(result).toEqual({ outcome: 'needs-attention', reason: 'edited-outside' });
    expect(kit.mem.text(path)).toBe('edited during the write');
  });

  it('flags needs-attention when the file went missing, and writes nothing', async () => {
    const kit = createEngineKit();
    await kit.engine.push(kit.grant, payload());
    const path = mdFiles(kit)[0]!;
    kit.mem.entries.delete(kit.mem.abs(path));
    expect(await kit.engine.push(kit.grant, payload({ body: 'Changed\n' }))).toEqual({ outcome: 'needs-attention', reason: 'file-missing' });
    expect(mdFiles(kit)).toEqual([]);
  });

  it('never creates a file through writeNew over an existing one (exclusive create)', async () => {
    const kit = createEngineKit();
    kit.mem.put('x.md', 'old');
    await expect(kit.mem.fs.writeNew(kit.mem.abs('x.md'), new Uint8Array([1]))).rejects.toBeInstanceOf(MirrorFsError);
    expect(kit.mem.text('x.md')).toBe('old');
  });
});

describe('mirror engine: moves and the Recycle Bin', () => {
  it('moves the file when the item is renamed', async () => {
    const kit = createEngineKit();
    await kit.engine.push(kit.grant, payload());
    const before = mdFiles(kit)[0]!;
    const result = await kit.engine.push(kit.grant, payload({ title: 'Renamed note', updated: '2026-12-10T10:00:00.000Z' }));
    expect(result).toMatchObject({ outcome: expect.stringMatching(/moved|written/) });
    const after = mdFiles(kit);
    expect(after).toHaveLength(1);
    expect(after[0]).not.toBe(before);
    expect(after[0]).toMatch(/Renamed note/);
    expect(kit.journal.row(kit.grant.id, ITEM1)?.path).toBe(after[0]);
  });

  it('moves the file when the item is re-filed into another notebook', async () => {
    const kit = createEngineKit();
    await kit.engine.push(kit.grant, payload());
    await kit.engine.push(kit.grant, payload({ collectionIds: [NB2], notebooks: [{ id: NB2, name: 'Home', parentId: null }] }));
    expect(mdFiles(kit)).toHaveLength(1);
    expect(mdFiles(kit)[0]).toMatch(/^Home\//);
  });

  it('does not move onto an occupied path: flags move-blocked and keeps the file', async () => {
    const kit = createEngineKit();
    await kit.engine.push(kit.grant, payload());
    const before = mdFiles(kit)[0]!;
    await kit.engine.push(kit.grant, payload({ collectionIds: [NB2], notebooks: [{ id: NB2, name: 'Home', parentId: null }] }));
    const moved = mdFiles(kit)[0]!;
    // put the first item back to the first place while somebody holds that name
    kit.mem.put(before, 'other file');
    const result = await kit.engine.push(kit.grant, payload());
    expect(result).toEqual({ outcome: 'written', reason: 'move-blocked' });
    expect(kit.mem.text(before)).toBe('other file');
    expect(kit.mem.has(moved)).toBe(true);
    expect(kit.journal.row(kit.grant.id, ITEM1)).toMatchObject({ state: 'needs-attention', reason: 'move-blocked' });
  });

  it('sends a trashed item file to the Recycle Bin, never deletes it', async () => {
    const kit = createEngineKit();
    await kit.engine.push(kit.grant, payload());
    const path = mdFiles(kit)[0]!;
    expect(await kit.engine.push(kit.grant, payload({ trashed: true }))).toEqual({ outcome: 'recycled' });
    expect(kit.trash.trashed).toEqual([kit.mem.abs(path)]);
    expect(kit.journal.row(kit.grant.id, ITEM1)?.state).toBe('recycled');
    expect(kit.engine.echo(kit.grant.id).lastHash(path)).toBeUndefined();
    // a second trashed push does nothing
    expect(await kit.engine.push(kit.grant, payload({ trashed: true }))).toEqual({ outcome: 'skipped' });
    expect(kit.trash.trashed).toHaveLength(1);
  });

  it('refuses with recycle-unavailable and keeps the file when the Recycle Bin cannot take it', async () => {
    const kit = createEngineKit();
    await kit.engine.push(kit.grant, payload());
    const path = mdFiles(kit)[0]!;
    kit.trash.behaviour.fail = true;
    expect(await kit.engine.push(kit.grant, payload({ trashed: true }))).toEqual({ outcome: 'refused', reason: 'recycle-unavailable' });
    expect(kit.mem.has(path)).toBe(true);
    expect(kit.journal.row(kit.grant.id, ITEM1)).toMatchObject({ state: 'needs-attention', reason: 'recycle-unavailable' });
  });

  it('writes a fresh file when a recycled item is restored', async () => {
    const kit = createEngineKit();
    await kit.engine.push(kit.grant, payload());
    await kit.engine.push(kit.grant, payload({ trashed: true }));
    expect(await kit.engine.push(kit.grant, payload())).toMatchObject({ outcome: 'written' });
    expect(mdFiles(kit)).toHaveLength(1);
    expect(kit.journal.row(kit.grant.id, ITEM1)?.state).toBe('written');
  });

  it('releases the file (leaves it in place) when the item leaves the scope', async () => {
    const kit = createEngineKit();
    const grant = { ...kit.grant, scope: { notebookIds: [NB1] } };
    await kit.engine.push(grant, payload());
    const path = mdFiles(kit)[0]!;
    expect(await kit.engine.push(grant, payload({ collectionIds: [NB2], notebooks: [{ id: NB2, name: 'Home', parentId: null }] }))).toEqual({ outcome: 'released' });
    expect(kit.mem.has(path)).toBe(true);
    expect(kit.journal.row(grant.id, ITEM1)?.state).toBe('released');
    expect(kit.trash.trashed).toEqual([]);
  });
});

describe('mirror engine: attachments', () => {
  const bytes = new Uint8Array(Buffer.from('PNGDATA-0123456789'));
  const attachment = { id: 'att-00000001', sha256: sha(bytes), name: 'pic.png', size: bytes.length };
  const withAttachment = (): ReturnType<typeof payload> => payload({ attachments: [attachment], body: `![pic](/api/v1/savesphere/blobs/${attachment.sha256})\n` });

  it('copies an attachment into _attachments/ once and rewrites the link to a relative path', async () => {
    const kit = createEngineKit({ attachments: { [attachment.id]: bytes } });
    const result = await kit.engine.push(kit.grant, withAttachment());
    expect(result.outcome).toBe('written');
    const attachmentFile = kit.mem.files().find((f) => f.startsWith('_attachments/'))!;
    expect(attachmentFile).toBeDefined();
    expect(Buffer.from(kit.mem.entries.get(kit.mem.abs(attachmentFile))!.bytes).equals(Buffer.from(bytes))).toBe(true);
    const note = kit.mem.text(mdFiles(kit)[0]!)!;
    expect(note).toContain('_attachments/');
    expect(note).not.toContain('/api/v1/savesphere/blobs/');
    // a second push does not read the attachment again
    const reads = kit.att.reads.length;
    await kit.engine.push(kit.grant, withAttachment());
    expect(kit.att.reads.length).toBe(reads);
  });

  it('flags attachment-unavailable but still writes the note', async () => {
    const kit = createEngineKit();
    const result = await kit.engine.push(kit.grant, withAttachment());
    expect(result).toMatchObject({ outcome: 'written', reason: 'attachment-unavailable' });
    expect(mdFiles(kit)).toHaveLength(1);
    expect(kit.journal.row(kit.grant.id, ITEM1)).toMatchObject({ state: 'needs-attention', reason: 'attachment-unavailable' });
  });

  it('refuses to keep an attachment whose bytes do not match the hash', async () => {
    const kit = createEngineKit({ attachments: { [attachment.id]: new Uint8Array(Buffer.from('different bytes')) } });
    const result = await kit.engine.push(kit.grant, withAttachment());
    expect(result).toMatchObject({ reason: 'attachment-failed' });
    expect(kit.mem.files().some((f) => f.startsWith('_attachments/'))).toBe(false);
  });

  it('never replaces an existing file at the attachment path', async () => {
    const kit = createEngineKit({ attachments: { [attachment.id]: bytes } });
    await kit.engine.push(kit.grant, withAttachment());
    const path = kit.mem.files().find((f) => f.startsWith('_attachments/'))!;
    kit.mem.put(path, 'user replaced this');
    await kit.engine.push(kit.grant, payload({ attachments: [attachment], body: `![pic](/api/v1/savesphere/blobs/${attachment.sha256})\nmore\n`, updated: '2026-12-11T10:00:00.000Z' }));
    expect(kit.mem.text(path)).toBe('user replaced this');
  });
});

describe('mirror engine: containment', () => {
  it('refuses to write through a link or junction directory', async () => {
    const kit = createEngineKit();
    kit.mem.link('Work');
    expect(await kit.engine.push(kit.grant, payload())).toEqual({ outcome: 'refused', reason: 'link-in-path' });
    expect(kit.mem.calls.some((c) => c.startsWith('writeNew') || c.startsWith('rename'))).toBe(false);
  });

  it('refuses when the granted root itself became a link', async () => {
    const kit = createEngineKit();
    kit.mem.entries.set(kit.mem.root, { kind: 'link', bytes: new Uint8Array(), mtimeMs: 1 });
    expect(await kit.engine.push(kit.grant, payload())).toEqual({ outcome: 'refused', reason: 'link-in-path' });
  });

  it('refuses when the temp directory is a link', async () => {
    const kit = createEngineKit();
    kit.mem.link('.savesphere');
    const result = await kit.engine.push(kit.grant, payload());
    expect(result.outcome).toBe('refused');
    expect(mdFiles(kit)).toEqual([]);
  });

  it('a hostile notebook name cannot leave the folder', async () => {
    const kit = createEngineKit();
    const result = await kit.engine.push(kit.grant, payload({ collectionIds: [NB1], notebooks: [{ id: NB1, name: '..\\..\\evil/../..', parentId: null }] }));
    expect(result.outcome === 'written' || result.outcome === 'refused').toBe(true);
    for (const f of kit.mem.files()) expect(f.split('/').every((s) => s !== '..')).toBe(true);
    for (const call of kit.mem.calls) expect(call).not.toMatch(/\.\.[\\/]/);
  });

  it('a hostile title cannot produce a reserved name or leave the folder', async () => {
    const kit = createEngineKit();
    await kit.engine.push(kit.grant, payload({ title: '../../CON', collectionIds: [], notebooks: [] }));
    for (const f of kit.mem.files()) { expect(f.split('/').every((seg) => seg !== '..' && seg !== '.')).toBe(true); expect(f.startsWith('/')).toBe(false); }
  });

  it('keeps the other item independent: two items, two files', async () => {
    const kit = createEngineKit();
    await kit.engine.push(kit.grant, payload());
    await kit.engine.push(kit.grant, payload({ itemId: ITEM2, title: 'Meeting notes' }));
    expect(mdFiles(kit)).toHaveLength(2);
    expect(new Set(mdFiles(kit).map((f) => f.toLowerCase())).size).toBe(2);
  });

  it('an unreachable journal is a MirrorPortError, not a write', async () => {
    const kit = createEngineKit();
    kit.journal.behaviour.down = true;
    await expect(kit.engine.push(kit.grant, payload())).rejects.toMatchObject({ code: 'agent-unavailable' });
    expect(mdFiles(kit)).toEqual([]);
  });

  it('a failing rename is a closed refusal, never a half-written target', async () => {
    const kit = createEngineKit();
    kit.mem.hooks.failRename = true;
    expect(await kit.engine.push(kit.grant, payload())).toEqual({ outcome: 'refused', reason: 'write-failed' });
    expect(mdFiles(kit)).toEqual([]);
  });

  it('keeps the compose/split round trip stable', () => {
    const text = composeMirrorFile('title: x', 'body\n');
    expect(splitMirrorFile(text)).toEqual({ frontMatterRaw: 'title: x', body: 'body\n' });
  });
});

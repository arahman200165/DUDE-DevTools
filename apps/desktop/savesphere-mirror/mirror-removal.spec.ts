import { describe, expect, it } from 'vitest';
import { ITEM1, ITEM2, NB1, NB2, createEngineKit, createIncomingKit, createServiceKit, payload, sha } from './mirror-test-kit';
import type { DesktopMirrorPushPayload } from '@dude-devtools/contracts/shared/models/platform-bridge.model';

/** Copies of an item moved to the vault or permanently removed are deleted for good; nothing else ever is (32-SS6, Milestone 1116). */

const PHOTO = Uint8Array.from([1, 2, 3, 4, 5]);
const withFiles = (over: Partial<DesktopMirrorPushPayload> = {}): DesktopMirrorPushPayload =>
  payload({ attachments: [{ id: 'att-1', sha256: sha(PHOTO), name: 'photo.png', size: PHOTO.length }], inkSidecars: [{ blockId: 'ink-block-1', svg: '<svg>secret</svg>' }], ...over });

async function mirrored() {
  const kit = createEngineKit({ attachments: { 'att-1': PHOTO } });
  await kit.engine.push(kit.grant, withFiles());
  const files = kit.mem.files().filter((f) => !f.startsWith('.savesphere/'));
  expect(files).toHaveLength(3); // the note, its attachment copy and its ink SVG
  const sweep = async () => {
    const page = await kit.journal.port.removed(kit.grant.id, null, 200);
    return Promise.all(page.entries.map((row) => kit.engine.removeCopies(kit.grant, row)));
  };
  const note = files.find((f) => f.endsWith('.md'))!;
  const left = (): string[] => kit.mem.files().filter((f) => !f.startsWith('.savesphere/'));
  return { ...kit, files, note, left, sweep };
}

describe('mirror removal of a vaulted or permanently removed item', () => {
  it('permanently deletes the note, attachment copy and ink SVG, and forgets the row without using the Recycle Bin', async () => {
    const kit = await mirrored();
    kit.journal.removedItems.add(ITEM1);
    expect(await kit.sweep()).toEqual([{ outcome: 'removed' }]);
    expect(kit.left()).toEqual([]);
    expect(kit.trash.trashed).toEqual([]);
    expect(kit.journal.row(kit.grant.id, ITEM1)).toBeUndefined();
  });

  it('leaves a file the owner edited, reports it, and deletes the rest', async () => {
    const kit = await mirrored();
    kit.mem.put(kit.note, 'my own words');
    kit.journal.removedItems.add(ITEM1);
    expect(await kit.sweep()).toEqual([{ outcome: 'needs-attention', reason: 'removed-kept' }]);
    expect(kit.left()).toEqual([kit.note]);
    expect(kit.mem.text(kit.note)).toBe('my own words');
    expect(kit.journal.row(kit.grant.id, ITEM1)).toMatchObject({ state: 'needs-attention', reason: 'removed-kept', path: kit.note, baseBody: null, frontMatterRaw: null });
    // a later sweep still leaves it, and it goes once the owner has deleted it
    await kit.sweep();
    expect(kit.left()).toEqual([kit.note]);
    kit.mem.entries.delete(kit.mem.abs(kit.note));
    expect(await kit.sweep()).toEqual([{ outcome: 'removed' }]);
  });

  it('deletes the conflict copy it wrote beside an edited file', async () => {
    const kit = await mirrored();
    kit.mem.put(kit.note, 'my own words');
    await kit.engine.push(kit.grant, withFiles({ body: 'changed in the app\n' }));
    expect(kit.left()).toHaveLength(4);
    kit.journal.removedItems.add(ITEM1);
    await kit.sweep();
    expect(kit.left()).toEqual([kit.note]);
  });

  it('keeps an attachment copy another live item also holds', async () => {
    const kit = await mirrored();
    await kit.engine.push(kit.grant, withFiles({ itemId: ITEM2, title: 'Second' }));
    kit.journal.removedItems.add(ITEM1);
    expect(await kit.sweep()).toEqual([{ outcome: 'removed' }]);
    const attachment = kit.files.find((f) => f.includes('_attachments/'))!;
    expect(kit.mem.has(attachment)).toBe(true);
    expect(kit.mem.has(kit.note)).toBe(false);
  });

  it('deletes both files of a canvas', async () => {
    const kit = createEngineKit();
    await kit.engine.push(kit.grant, payload({ type: 'canvas', body: '', canvas: { svg: '<svg/>', json: '{"a":1}' } }));
    kit.journal.removedItems.add(ITEM1);
    for (const row of (await kit.journal.port.removed(kit.grant.id, null, 200)).entries) await kit.engine.removeCopies(kit.grant, row);
    expect(kit.mem.files().filter((f) => !f.startsWith('.savesphere/'))).toEqual([]);
  });

  it('deletes the copies of a released item, but only once the item is removed, and never a file it did not write', async () => {
    const kit = await mirrored();
    kit.mem.put('Work/own.md', 'the owner wrote this');
    const narrowed = { ...kit.grant, scope: { notebookIds: [NB2] } };
    expect(await kit.engine.push(narrowed, withFiles())).toEqual({ outcome: 'released' });
    await kit.sweep(); // out of scope is not removed
    expect(kit.left()).toHaveLength(4);
    kit.journal.removedItems.add(ITEM1);
    await kit.sweep();
    expect(kit.left()).toEqual(['Work/own.md']);
  });

  it('does nothing while the folder is unavailable, and keeps the row for the next sweep', async () => {
    const kit = await mirrored();
    kit.journal.removedItems.add(ITEM1);
    const root = kit.mem.entries.get(kit.mem.root)!;
    kit.mem.entries.delete(kit.mem.root);
    expect(await kit.sweep()).toEqual([{ outcome: 'refused', reason: 'folder-unavailable' }]);
    expect(kit.journal.row(kit.grant.id, ITEM1)).toBeDefined();
    kit.mem.entries.set(kit.mem.root, root);
    expect(await kit.sweep()).toEqual([{ outcome: 'removed' }]);
  });
});

describe('mirror service sweep', () => {
  async function granted() {
    const kit = createServiceKit();
    const preview = await kit.service.preview(1, { rootPath: kit.mem.root, scope: { all: true } });
    await kit.service.confirm(1, preview.token);
    await kit.service.push(payload({ collectionIds: [NB1] }));
    const left = (): string[] => kit.mem.files().filter((f) => !f.startsWith('.savesphere/'));
    expect(left()).toHaveLength(1);
    return { ...kit, left };
  }

  it('deletes a removal made while the app was closed, and never writes the item again', async () => {
    const kit = await granted();
    kit.journal.removedItems.add(ITEM1);
    await kit.service.sweepRemoved();
    expect(kit.left()).toEqual([]);
    expect((await kit.service.push(payload())).grants).toEqual([{ grantId: 'grant-1', outcome: 'skipped', reason: 'not-mirrored' }]);
    expect(kit.left()).toEqual([]);
  });

  it('deletes nothing for an item that is only missing from the replica', async () => {
    const kit = await granted();
    kit.library.state.items = []; // partial, rebuilding or resyncing: the library has nothing, and no removal is proven
    await kit.service.sweepRemoved();
    expect(kit.left()).toHaveLength(1);
    expect(kit.journal.row('grant-1', ITEM1)).toMatchObject({ state: 'written' });
  });
});

describe('mirror incoming after a removal', () => {
  it('never reads a removed item\'s files back into the library', async () => {
    const kit = createIncomingKit();
    await kit.engine.push(kit.grant, payload());
    const note = kit.mem.files().find((f) => f.endsWith('.md') && !f.startsWith('.savesphere/'))!;
    const text = `${kit.mem.text(note)}edited\n`;
    kit.mem.put(note, text);
    kit.mem.put('Work/copy.md', text);
    kit.journal.removedItems.add(ITEM1);
    expect(await kit.incoming.processPath(kit.grant, note)).toMatchObject({ kind: 'skipped' });
    for (const row of (await kit.journal.port.removed(kit.grant.id, null, 200)).entries) await kit.engine.removeCopies(kit.grant, row);
    expect(await kit.incoming.processPath(kit.grant, note)).toMatchObject({ kind: 'skipped' });
    // the row is forgotten once nothing is kept; here the edited note keeps it, and a copy that claims its id is skipped too
    expect(await kit.incoming.processPath(kit.grant, 'Work/copy.md')).toMatchObject({ kind: 'skipped' });
    expect(kit.events).toEqual([]);
  });
});

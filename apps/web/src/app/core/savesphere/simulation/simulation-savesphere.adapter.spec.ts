import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createSampleRecipe, generateSampleDataset } from '@dude-devtools/sample-data';
import { BLOCK_ID_ATTR, contentFragment } from '@dude-devtools/savesphere-doc';
import { SaveSphereDocSession } from '../doc-session';
import { createSimulationDocTransport } from './simulation-doc.transport';
import { createSimulationSaveSphere, disposeSimulationSaveSphere } from './simulation-savesphere.adapter';

function storage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: key => values.get(key) ?? null,
    key: index => [...values.keys()][index] ?? null,
    removeItem: key => { values.delete(key); },
    setItem: (key, value) => { values.set(key, value); },
  };
}

const source = () => {
  const recipe = createSampleRecipe('empty', 50, '2026-12-12');
  return generateSampleDataset({ ...recipe, quantities: { ...recipe.quantities, notes: 3, captures: 2, files: 1, ink: 2, processing: 4 } });
};

describe('the isolated SaveSphere simulation', () => {
  it('restores edited metadata and real note updates from only the supplied storage', async () => {
    const dataset = source();
    const isolated = storage();
    const regular = storage();
    const port = createSimulationSaveSphere(isolated, dataset);
    const note = await port.createItem({ type: 'note', title: 'Unpublished sample' });
    const doc = new Y.Doc();
    const session = new SaveSphereDocSession({ itemId: note.id, doc, transport: createSimulationDocTransport(isolated, dataset) });
    try {
      await expect.poll(() => session.writable()).toBe(true);
      const paragraph = new Y.XmlElement('paragraph');
      paragraph.setAttribute(BLOCK_ID_ATTR, 'unique-review-block');
      paragraph.push([new Y.XmlText('Café release receipts')]);
      contentFragment(doc).push([paragraph]);
      session.flush();
      const result = await port.search('cafe release');
      expect(result.results[0].snippet).toMatchObject({ blockId: 'unique-review-block', text: 'Café release receipts' });
      await port.updateItem(note.id, { basedOnRevision: note.revision, patch: { pinned: true } });
    } finally {
      session.destroy();
      doc.destroy();
      disposeSimulationSaveSphere(isolated);
    }
    const refreshed = createSimulationSaveSphere(isolated, dataset);
    expect((await refreshed.getItem(note.id)).pinned).toBe(true);
    expect((await refreshed.search('receipts')).results.some(row => row.item.id === note.id)).toBe(true);
    await expect(createSimulationSaveSphere(regular, dataset).getItem(note.id)).rejects.toMatchObject({ kind: 'not-found' });
  });

  it('exposes navigable backlinks, inbox triage and usable document revision comparisons', async () => {
    const dataset = source();
    const isolated = storage();
    const port = createSimulationSaveSphere(isolated, dataset);
    const notes = dataset.records.notes;
    const link = await port.createLink({ fromItemId: notes[0].id, toItemId: notes[1].id, kind: 'source', label: 'Evidence' });
    expect((await port.listBacklinks(notes[1].id)).links).toContainEqual(expect.objectContaining({ linkId: link.id, fromTitle: notes[0].title }));
    const receipt = await port.capture({ idempotencyKey: 'local-capture', channel: 'quick', text: 'A note for the staging inbox' });
    expect((await port.inboxList()).entries.some(entry => entry.item.id === receipt.itemId)).toBe(true);
    const result = await port.inboxTriage({ action: 'done', itemIds: [receipt.itemId] });
    expect(result.applied).toBe(1);
    expect((await port.inboxList()).entries.some(entry => entry.item.id === receipt.itemId)).toBe(false);
    const historic = notes.find(note => (note.revisions?.length ?? 0) > 1)!;
    const { versions } = await port.history(historic.id);
    const diff = await port.compareVersions(historic.id, versions[1].id, versions[0].id);
    expect(diff.added).toBeGreaterThan(0);
    expect(diff.removed).toBeGreaterThan(0);
    const restored = await port.restoreVersion(historic.id, versions[1].id);
    expect(restored.changed).toBe(true);
    expect(restored.preRestoreVersionId).toBeTruthy();
    disposeSimulationSaveSphere(isolated);
  });
});

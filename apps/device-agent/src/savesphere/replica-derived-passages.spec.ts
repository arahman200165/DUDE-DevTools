import { afterEach, describe, expect, it } from 'vitest';
import { REPLICA_PASSAGE_LIMITS } from '@dude-devtools/savesphere';
import type { SaveSphereReplicaPassage } from '@dude-devtools/contracts/hub';
import { FakeHub, T0, feedEntry, hubItem, makeReplica } from './replica-fixtures.js';
import { createReplicaSyncDriver } from './replica-sync.js';

/**
 * Milestone 988 (PD-232): the Hub's derived passages on the desktop replica. The real replica database (migration 4: `origin`, `page`, `attachment_id`), the real feed apply and the real `passages_fts`: an offline search finds
 * the text of a scan and of an annotation, says where it was found, a local note derive never removes what the Hub fed, and a superseded artifact, a trashed item and a purge behave.
 */
const closers: Array<() => void> = [];
afterEach(() => { while (closers.length > 0) closers.pop()?.(); });
function setup(): ReturnType<typeof makeReplica> {
  const made = makeReplica();
  closers.push(made.close);
  return made;
}
const page = (entries: ReturnType<typeof feedEntry>[]) => ({ entries, nextSeq: entries[entries.length - 1]!.seq, headSeq: entries[entries.length - 1]!.seq });
const ocr = (n: number, text: string, attachmentId: string | null = 'att1'): SaveSphereReplicaPassage => ({ kind: 'ocr', blockId: `p${n}.art1`, text, page: n, attachmentId });
const annotation = (pageIndex: number, id: string, text: string): SaveSphereReplicaPassage => ({ kind: 'annotation', blockId: `p${pageIndex}.${id}`, text, page: pageIndex + 1, attachmentId: 'att1' });
const fed = (itemId: string, passages: SaveSphereReplicaPassage[]) => ({ passages: [{ itemId, passages, truncated: false }] });

describe('derived passages on the desktop replica (Milestone 988, PD-232)', () => {
  it('asks for the passages of an item by id and finds the scan text offline, saying where: kind, page anchor and the attachment', () => {
    const { replica } = setup();
    const entries = [feedEntry(1, 'item', 'f1'), feedEntry(2, 'passages', 'f1', 'upsert', 1)];
    expect(replica.feedRefs(entries).map((r) => `${r.kind}:${r.id}`).sort()).toEqual(['item:f1', 'passages:f1']);
    replica.applyFeedPage(page(entries), { items: [hubItem('f1', { type: 'file', title: 'Field folder' })], ...fed('f1', [ocr(1, 'harbour inspection notes'), ocr(4, 'the pelican population census')]) });
    const hit = replica.search('pelican').results[0]!;
    expect(hit.item.id).toBe('f1');
    expect(hit.snippet).toMatchObject({ kind: 'ocr', blockId: 'p4.art1', attachmentId: 'att1' });
    expect(hit.snippet!.text).toContain('pelican');
    expect(replica.search('harbour').results[0]!.snippet).toMatchObject({ blockId: 'p1.art1' });
    // A replay is at or below the cursor: nothing is asked for again.
    expect(replica.feedRefs(entries)).toEqual([]);
  });

  it('finds annotation text with its page and says so, without an attachment when the Hub could not tell', () => {
    const { replica } = setup();
    replica.applyFeedPage(page([feedEntry(1, 'item', 'f1'), feedEntry(2, 'passages', 'f1')]), {
      items: [hubItem('f1', { type: 'file' })], ...fed('f1', [{ ...annotation(2, 'c9', 'ask about the warranty'), attachmentId: null }]),
    });
    const hit = replica.search('warranty').results[0]!;
    expect(hit.snippet).toMatchObject({ kind: 'annotation', blockId: 'p2.c9' });
    expect(hit.snippet).not.toHaveProperty('attachmentId');
  });

  it('replaces the fed set wholesale on a new row, empties it on a delete row, and a vanished item (missing) empties it too', () => {
    const { replica } = setup();
    replica.applyFeedPage(page([feedEntry(1, 'item', 'f1'), feedEntry(2, 'passages', 'f1')]), { items: [hubItem('f1', { type: 'file' })], ...fed('f1', [ocr(1, 'alpha words'), ocr(2, 'bravo words')]) });
    expect(replica.search('bravo').results).toHaveLength(1);
    replica.applyFeedPage(page([feedEntry(3, 'passages', 'f1', 'upsert', 2)]), fed('f1', [ocr(1, 'alpha words'), ocr(3, 'charlie words')]));
    expect(replica.search('bravo').results).toHaveLength(0);
    expect(replica.search('charlie').results).toHaveLength(1);
    expect(replica.search('alpha').results).toHaveLength(1);
    // The artifact was superseded: a delete row, no entity asked for.
    expect(replica.feedRefs([feedEntry(4, 'passages', 'f1', 'delete', 3)])).toEqual([]);
    replica.applyFeedPage(page([feedEntry(4, 'passages', 'f1', 'delete', 3)]), {});
    expect(replica.search('alpha').results).toHaveLength(0);
    // An upsert the Hub answers as missing (the item has none left by the time it is read) clears them as well.
    replica.applyFeedPage(page([feedEntry(5, 'passages', 'f1', 'upsert', 4)]), fed('f1', [ocr(1, 'delta words')]));
    expect(replica.search('delta').results).toHaveLength(1);
    replica.applyFeedPage(page([feedEntry(6, 'passages', 'f1', 'upsert', 5)]), {});
    expect(replica.search('delta').results).toHaveLength(0);
  });

  it('the last row per item in a page wins, and a passages row for an item it does not hold is dropped', () => {
    const { replica } = setup();
    expect(replica.feedRefs([feedEntry(1, 'passages', 'f1', 'upsert', 1), feedEntry(2, 'passages', 'f1', 'delete', 2)])).toEqual([]);
    replica.applyFeedPage(page([feedEntry(1, 'item', 'f1'), feedEntry(2, 'passages', 'f1'), feedEntry(3, 'passages', 'ghost')]), {
      items: [hubItem('f1', { type: 'file' })], passages: [{ itemId: 'f1', passages: [ocr(1, 'kept text')], truncated: false }, { itemId: 'ghost', passages: [ocr(1, 'orphan text')], truncated: false }],
    });
    expect(replica.search('kept').results).toHaveLength(1);
    expect(replica.search('orphan').results).toHaveLength(0);
  });

  it('a local note derive never removes the fed passages, and the feed never removes the note text', () => {
    const { replica } = setup();
    replica.applyFeedPage(page([feedEntry(1, 'item', 'n1'), feedEntry(2, 'doc', 'n1', 'upsert', 1), feedEntry(3, 'passages', 'n1')]), { items: [hubItem('n1')], ...fed('n1', [ocr(2, 'scanned receipt total', 'att9')]) });
    replica.appendLocalUpdate('n1', Uint8Array.from([1]), { derived: { passages: [{ blockId: 'p1', kind: 'paragraph', text: 'my own paragraph' }], links: [] } });
    expect(replica.search('receipt').results).toHaveLength(1);
    expect(replica.search('paragraph').results).toHaveLength(1);
    replica.appendLocalUpdate('n1', Uint8Array.from([2]), { derived: { passages: [{ blockId: 'p1', kind: 'paragraph', text: 'rewritten sentence' }], links: [] } });
    expect(replica.search('receipt').results).toHaveLength(1);
    expect(replica.search('paragraph').results).toHaveLength(0);
    replica.applyFeedPage(page([feedEntry(4, 'passages', 'n1', 'delete', 2)]), {});
    expect(replica.search('receipt').results).toHaveLength(0);
    expect(replica.search('sentence').results).toHaveLength(1);
  });

  it('a trashed item is hidden by its own flag and listed with trashed: any; a purge removes the passages with it', () => {
    const { replica } = setup();
    replica.applyFeedPage(page([feedEntry(1, 'item', 'f1'), feedEntry(2, 'passages', 'f1')]), { items: [hubItem('f1', { type: 'file' })], ...fed('f1', [ocr(1, 'pelican census')]) });
    replica.applyFeedPage(page([feedEntry(3, 'item', 'f1', 'upsert', 2)]), { items: [hubItem('f1', { type: 'file', revision: 2, trashedAt: T0 })] });
    expect(replica.search('pelican').results).toHaveLength(0);
    expect(replica.search('pelican', { trashed: 'any' }).results).toHaveLength(1);
    replica.applyFeedPage(page([feedEntry(4, 'item', 'f1', 'delete', 3)]), {});
    expect(replica.search('pelican', { trashed: 'any' }).results).toHaveLength(0);
    expect(replica.state()).toBeDefined();
  });

  it('bounds what a hostile Hub sends: the passage and character ceilings, a kind that is not fed and a block ID that does not agree with its kind', () => {
    const { replica } = setup();
    const many = Array.from({ length: REPLICA_PASSAGE_LIMITS.maxPassages + 50 }, (_, i) => ocr(i + 1, `word${i}`));
    const hostile = [
      { ...ocr(1, 'smuggled ink'), kind: 'ink' as never }, { ...ocr(1, 'smuggled snapshot'), kind: 'snapshot' as never }, { ...ocr(1, 'bad anchor'), blockId: 'nonsense' },
      { ...ocr(1, 'x'.repeat(REPLICA_PASSAGE_LIMITS.maxPassageChars + 1)) },
    ];
    replica.applyFeedPage(page([feedEntry(1, 'item', 'f1'), feedEntry(2, 'passages', 'f1')]), { items: [hubItem('f1', { type: 'file' })], ...fed('f1', [...hostile, ...many]) });
    const rows = replica.search('word1').results.length;
    expect(rows).toBe(1);
    expect(replica.search('smuggled').results).toHaveLength(0);
    expect(replica.search('anchor').results).toHaveLength(0);
    expect(replica.search(`word${REPLICA_PASSAGE_LIMITS.maxPassages + 10}`).results).toHaveLength(0);
    expect(replica.search('word0').results).toHaveLength(1);
  });

  it('syncs through the driver: a Hub that recognizes a scan after the item reached the replica delivers the text', async () => {
    const made = setup();
    const hub = new FakeHub();
    made.replica.markEnabled();
    made.replica.markConfirmed();
    const driver = createReplicaSyncDriver({ replica: made.replica, hub, now: () => new Date(T0) });
    hub.addItem(hubItem('f1', { type: 'file', title: 'Scan' }));
    expect(await driver.syncOnce()).toMatchObject({ outcome: 'ok' });
    expect(made.replica.search('pelican').results).toHaveLength(0);
    hub.setPassages('f1', [ocr(1, 'pelican census page one')]);
    expect(await driver.syncOnce()).toMatchObject({ outcome: 'ok' });
    expect(made.replica.search('pelican').results[0]!.snippet).toMatchObject({ kind: 'ocr', blockId: 'p1.art1' });
    hub.setPassages('f1', []);
    await driver.syncOnce();
    expect(made.replica.search('pelican').results).toHaveLength(0);
    // Offline replay: syncing again with nothing new changes nothing.
    expect(await driver.syncOnce()).toMatchObject({ outcome: 'ok' });
  });
});

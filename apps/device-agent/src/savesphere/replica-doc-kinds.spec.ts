import { afterEach, describe, expect, it } from 'vitest';
import { canvasDocId, noteBodyDocId, pdfAnnotationsDocId } from '@dude-devtools/savesphere';
import { allRows } from '@dude-devtools/sqlite-store';
import { FakeHub, T0, bytesOf, feedEntry, hubAttachment, hubItem, makeReplica, sha256Of } from './replica-fixtures.js';
import { createReplicaSyncDriver } from './replica-sync.js';
import type { SaveSphereReplica } from './replica.js';

/** Document kinds and `doc_id` in the desktop replica (32-SS4, Milestone 967, PD-218). */

const closers: Array<() => void> = [];
afterEach(() => { while (closers.length > 0) closers.pop()?.(); });
function setup(): ReturnType<typeof makeReplica> {
  const made = makeReplica();
  closers.push(made.close);
  return made;
}
const page = (entries: ReturnType<typeof feedEntry>[]) => ({ entries, nextSeq: entries[entries.length - 1]?.seq ?? 0, headSeq: entries[entries.length - 1]?.seq ?? 0 });
const SHA = 'a'.repeat(64);
const PDF_DOC = pdfAnnotationsDocId('att1', SHA);
const hex = (b: Uint8Array | null): string => (b === null ? 'null' : Buffer.from(b).toString('hex'));

function withPdf(replica: SaveSphereReplica, base = 0): void {
  const pdf = hubAttachment('att1', 'f1', bytesOf(1, 2, 3), { mediaType: 'application/pdf', role: 'original' });
  replica.applyFeedPage(page([feedEntry(base + 1, 'item', 'f1'), feedEntry(base + 2, 'attachment', 'att1')]), { items: [hubItem('f1', { type: 'file' })], attachments: [pdf] });
}

describe('replica documents addressed by doc_id', () => {
  it('stores a canvas item and keeps its document apart from a note body, by doc_id', () => {
    const { replica } = setup();
    replica.applyFeedPage(page([feedEntry(1, 'item', 'c1'), feedEntry(2, 'item', 'n1')]), { items: [hubItem('c1', { type: 'canvas' }), hubItem('n1')] });
    expect(replica.getItem('c1')?.type).toBe('canvas');
    replica.appendLocalUpdate(canvasDocId('c1'), bytesOf(1));
    replica.appendLocalUpdate('n1', bytesOf(2));
    replica.appendLocalUpdate(noteBodyDocId('n1'), bytesOf(3));
    expect(replica.materializeDoc(canvasDocId('c1'))).toMatchObject({ itemId: 'c1', docId: 'canvas:c1', kind: 'canvas' });
    expect(replica.materializeDoc(canvasDocId('c1'))?.pending.map((p) => hex(p.bytes))).toEqual(['01']);
    // The item id is the note-body alias, exactly the doc_id of the note body.
    expect(replica.materializeDoc('n1')?.pending.map((p) => hex(p.bytes))).toEqual(['02', '03']);
    expect(replica.materializeDoc(noteBodyDocId('n1'))).toMatchObject({ docId: 'note-body:n1', kind: 'note-body' });
    expect(replica.materializeDoc('c1')).toBeNull();
    expect(replica.docsWithPending().map((d) => [d.docId, d.kind, d.itemId]).sort()).toEqual([['canvas:c1', 'canvas', 'c1'], ['note-body:n1', 'note-body', 'n1']]);
    expect(replica.itemsWithPendingDocs().sort()).toEqual(['c1', 'n1']);
  });

  it('numbers pending updates and the log per document, and rebases one document without touching another', () => {
    const { replica } = setup();
    replica.applyFeedPage(page([feedEntry(1, 'item', 'c1')]), { items: [hubItem('c1', { type: 'canvas' })] });
    withPdf(replica, 10);
    replica.applyPulledUpdates(canvasDocId('c1'), [1, 2, 3].map((s) => ({ seq: s, bytes: bytesOf(s) })), 3);
    replica.applyPulledUpdates(PDF_DOC, [{ seq: 1, bytes: bytesOf(7) }], 1);
    replica.appendLocalUpdate(PDF_DOC, bytesOf(70));
    replica.applyDocSnapshot(canvasDocId('c1'), bytesOf(100), 3);
    expect(replica.materializeDoc(canvasDocId('c1'))).toMatchObject({ baseSeq: 3, lastSeq: 3, updates: [] });
    expect(replica.materializeDoc(PDF_DOC)).toMatchObject({ itemId: 'f1', kind: 'pdf-annotations', baseSeq: 0, lastSeq: 1 });
    expect(replica.materializeDoc(PDF_DOC)?.pending.map((p) => hex(p.bytes))).toEqual(['46']);
    const claimed = replica.claimDocUpdates(PDF_DOC);
    expect(claimed).toHaveLength(1);
    expect(replica.claimDocUpdates(canvasDocId('c1'))).toEqual([]);
    replica.ackDocUpdates(PDF_DOC, claimed.map((c) => c.opId), 2);
    expect(replica.materializeDoc(PDF_DOC)?.pending).toEqual([]);
  });

  it('refuses a document the item cannot have, a malformed id, derived data for a non-body, and a vault or unknown owner', () => {
    const { replica } = setup();
    replica.applyFeedPage(page([feedEntry(1, 'item', 'c1'), feedEntry(2, 'item', 'n1')]), { items: [hubItem('c1', { type: 'canvas' }), hubItem('n1')] });
    expect(() => replica.appendLocalUpdate('n1', bytesOf(1), { derived: { passages: [], links: [] } })).not.toThrow();
    // A canvas derives passages (Milestone 994) but never links; a pdf-annotations layer derives nothing on a replica.
    expect(() => replica.appendLocalUpdate(canvasDocId('c1'), bytesOf(1), { derived: { passages: [], links: [] } })).not.toThrow();
    expect(() => replica.appendLocalUpdate(canvasDocId('c1'), bytesOf(9), { derived: { passages: [], links: [{ blockId: 'e1', targetItemId: 'n1' }] } })).toThrow(expect.objectContaining({ code: 'invalid' }));
    expect(() => replica.appendLocalUpdate(canvasDocId('n1'), bytesOf(1))).toThrow(expect.objectContaining({ code: 'not-a-note' }));
    expect(() => replica.appendLocalUpdate('c1', bytesOf(1))).toThrow(expect.objectContaining({ code: 'not-a-note' }));
    expect(() => replica.appendLocalUpdate('bogus:1', bytesOf(1))).toThrow(expect.objectContaining({ code: 'invalid' }));
    expect(() => replica.appendLocalUpdate(canvasDocId('gone'), bytesOf(1))).toThrow(expect.objectContaining({ code: 'unknown-item' }));
    expect(() => replica.appendLocalUpdate(PDF_DOC, bytesOf(1))).toThrow(expect.objectContaining({ code: 'unknown-item' }));
    // Only a note body and a canvas have passages: a canvas marks itself stale (listed by doc id) and re-derives; a pdf-annotations layer does neither.
    replica.applyPulledUpdates(canvasDocId('c1'), [{ seq: 1, bytes: bytesOf(1) }], 1);
    expect(replica.staleDerivedDocs()).toEqual(['canvas:c1']);
    expect(() => replica.replaceDerived(canvasDocId('c1'), { passages: [], links: [{ blockId: 'e1', targetItemId: 'n1' }] })).toThrow(expect.objectContaining({ code: 'invalid' }));
    expect(() => replica.replaceDerived(canvasDocId('c1'), { passages: [], links: [] })).not.toThrow();
    expect(replica.staleDerivedDocs()).toEqual([]);
    withPdf(replica, 20);
    replica.applyPulledUpdates(PDF_DOC, [{ seq: 1, bytes: bytesOf(7) }], 1);
    expect(replica.staleDerivedDocs()).toEqual([]);
    expect(() => replica.replaceDerived(PDF_DOC, { passages: [], links: [] })).toThrow(expect.objectContaining({ code: 'invalid' }));
  });
});

describe('the feed: doc rows of every kind', () => {
  it('reads an item-id doc row as the note body and a colon-bearing one as that doc_id', () => {
    const { replica } = setup();
    replica.applyFeedPage(
      page([feedEntry(1, 'item', 'n1'), feedEntry(2, 'item', 'c1'), feedEntry(3, 'doc', 'n1', 'upsert', 2), feedEntry(4, 'doc', canvasDocId('c1'), 'upsert', 5), feedEntry(5, 'doc', canvasDocId('c1'), 'upsert', 6)]),
      { items: [hubItem('n1'), hubItem('c1', { type: 'canvas' })] },
    );
    const plan = replica.planDocPulls();
    expect(plan.pull).toEqual([
      { itemId: 'c1', docId: 'canvas:c1', kind: 'canvas', afterSeq: 0 },
      { itemId: 'n1', docId: 'note-body:n1', kind: 'note-body', afterSeq: 0 },
    ]);
    expect(plan.snapshot).toEqual([]);
    expect(replica.materializeDoc(canvasDocId('c1'))).toMatchObject({ lastSeq: 0 });
  });

  it('drops a doc row whose item is not held, is a vault type, or is the wrong type for the kind; and a malformed id', () => {
    const { replica } = setup();
    const vault = { ...hubItem('v1'), type: 'secure-note' } as unknown as ReturnType<typeof hubItem>;
    replica.applyFeedPage(
      page([feedEntry(1, 'item', 'n1'), feedEntry(2, 'item', 'v1'), feedEntry(3, 'doc', canvasDocId('n1')), feedEntry(4, 'doc', canvasDocId('v1')), feedEntry(5, 'doc', canvasDocId('missing')), feedEntry(6, 'doc', 'junk:id')]),
      { items: [hubItem('n1'), vault] },
    );
    expect(allRows(replica.db.prepare('SELECT doc_id FROM docs'))).toEqual([]);
  });

  it('keeps a pdf layer whose attachment is not here yet ownerless, then gives it the attachment\'s item', () => {
    const { replica } = setup();
    replica.applyFeedPage(page([feedEntry(1, 'item', 'f1'), feedEntry(2, 'doc', PDF_DOC, 'upsert', 4)]), { items: [hubItem('f1', { type: 'file' })] });
    expect(allRows(replica.db.prepare('SELECT doc_id, item_id, kind, remote_seq FROM docs'))).toEqual([{ doc_id: PDF_DOC, item_id: null, kind: 'pdf-annotations', remote_seq: 4 }]);
    expect(replica.planDocPulls().pull).toEqual([]);
    const pdf = hubAttachment('att1', 'f1', bytesOf(1, 2, 3), { mediaType: 'application/pdf', role: 'original' });
    replica.applyFeedPage(page([feedEntry(3, 'attachment', 'att1')]), { attachments: [pdf] });
    expect(replica.planDocPulls().pull).toEqual([{ itemId: 'f1', docId: PDF_DOC, kind: 'pdf-annotations', afterSeq: 0 }]);
  });

  it('removes every kind of document with its item on a purge, ownerless layers included', () => {
    const { replica } = setup();
    replica.applyFeedPage(page([feedEntry(1, 'item', 'c1'), feedEntry(2, 'doc', canvasDocId('c1'))]), { items: [hubItem('c1', { type: 'canvas' })] });
    replica.applyPulledUpdates(canvasDocId('c1'), [{ seq: 1, bytes: bytesOf(1) }], 1);
    replica.appendLocalUpdate(canvasDocId('c1'), bytesOf(2));
    // A layer announced before its attachment, whose attachment (and item) then arrive and are purged.
    replica.applyFeedPage(page([feedEntry(3, 'doc', PDF_DOC)]), {});
    withPdf(replica, 3);
    replica.applyFeedPage(page([feedEntry(8, 'item', 'c1', 'delete'), feedEntry(9, 'item', 'f1', 'delete')]), {});
    for (const table of ['docs', 'doc_updates', 'doc_pending']) expect(allRows(replica.db.prepare(`SELECT 1 FROM ${table}`))).toEqual([]);
  });
});

describe('the driver speaks docId to the Hub for every kind but the note body', () => {
  it('snapshots, pulls and pushes a canvas and a pdf layer, and the note body stays the item-keyed alias', async () => {
    const { replica, close } = makeReplica();
    closers.push(close);
    replica.markEnabled(); replica.markConfirmed();
    const hub = new FakeHub();
    hub.addItem(hubItem('n1'));
    hub.addItem(hubItem('c1', { type: 'canvas' }));
    hub.addItem(hubItem('f1', { type: 'file' }));
    const pdf = hubAttachment('att1', 'f1', bytesOf(1, 2, 3), { mediaType: 'application/pdf', role: 'original' });
    hub.addAttachment(pdf, bytesOf(1, 2, 3));
    hub.acceptDocUpdates('n1', [bytesOf(1)]);
    hub.acceptDocUpdates('c1', [bytesOf(2), bytesOf(3)], canvasDocId('c1'));
    hub.acceptDocUpdates('f1', [bytesOf(4)], PDF_DOC);
    const driver = createReplicaSyncDriver({ replica, hub, now: () => new Date(T0) });
    const first = await driver.syncOnce();
    expect(first).toMatchObject({ outcome: 'ok', error: null });
    expect(replica.materializeDoc('n1')?.updates.map((u) => u.seq)).toEqual([1]);
    expect(replica.materializeDoc(canvasDocId('c1'))?.updates.map((u) => hex(u.bytes))).toEqual(['02', '03']);
    expect(replica.materializeDoc(PDF_DOC)).toMatchObject({ itemId: 'f1', lastSeq: 1 });
    // The item-keyed note body never sent a docId; the other kinds always did.
    expect(hub.docIdsSeen.filter((d) => d === undefined).length).toBeGreaterThan(0);
    expect(hub.docIdsSeen).toEqual(expect.arrayContaining([canvasDocId('c1'), PDF_DOC]));
    expect(hub.docIdsSeen).not.toContain(noteBodyDocId('n1'));

    hub.docIdsSeen = [];
    replica.appendLocalUpdate(canvasDocId('c1'), bytesOf(20));
    replica.appendLocalUpdate(PDF_DOC, bytesOf(40));
    replica.appendLocalUpdate('n1', bytesOf(10));
    await driver.syncOnce();
    expect(hub.docs.get(canvasDocId('c1'))?.entries.map((e) => hex(e.bytes))).toEqual(['02', '03', '14']);
    expect(hub.docs.get(PDF_DOC)?.entries.map((e) => hex(e.bytes))).toEqual(['04', '28']);
    expect(hub.docs.get('n1')?.entries.map((e) => hex(e.bytes))).toEqual(['01', '0a']);
    expect(hub.docIdsSeen).toEqual(expect.arrayContaining([canvasDocId('c1'), PDF_DOC, undefined]));
    expect(replica.outbox().docUpdates).toEqual({ pending: 0, inflight: 0, failed: 0 });
    expect(sha256Of(bytesOf(1, 2, 3))).toBe(pdf.sha256);
  });
});

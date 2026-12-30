import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { captureUpdates, currentStrokeHash, extractFromDoc, writeRecord } from '@dude-devtools/savesphere-doc';
import { InkStore } from '@dude-devtools/savesphere-ink';
import type { PlacedStroke } from '@dude-devtools/savesphere-ink';
import { createDocStore } from './doc-store.js';
import { MATERIALIZE_QUIET_MS } from './materializer.js';
import { addParagraph, addTextWikilink, addWikilink, blocksOf, countRows, docFixture, replica } from './doc-test-helpers.js';
import type { DocFixture } from './doc-test-helpers.js';

const fixtures: DocFixture[] = [];
const make = (): DocFixture => {
  const f = docFixture();
  fixtures.push(f);
  return f;
};
afterEach(() => { for (const f of fixtures.splice(0)) f.close(); });

describe('document materializer', () => {
  it('writes the Hub-computed passages, replaces the derived links and appends one feed entry, after the quiet window', () => {
    const f = make();
    const id = f.note('a');
    const target = f.note('t');
    const r = replica();
    const updates = r.edit((frag) => {
      addParagraph(frag, 'b1', 'First paragraph');
      const second = addParagraph(frag, 'b2', 'See ');
      addWikilink(second, target, 'Target note');
    });
    f.store.applyUpdate(id, updates[0]!, 'd1');
    expect(blocksOf(f.db, id)).toEqual([]); // nothing runs until the quiet window ends
    expect(f.scheduler.pending()).toBe(1);
    f.scheduler.advance(MATERIALIZE_QUIET_MS - 1);
    expect(f.host.feed).toEqual([]);
    f.scheduler.advance(1);

    const expected = extractFromDoc(r.doc);
    expect(blocksOf(f.db, id)).toEqual(expected.passages.map((p, ordinal) => ({ ordinal, block_id: p.blockId, kind: p.fieldKind, text: p.text })));
    expect(blocksOf(f.db, id).map((b) => b.text)).toEqual(['First paragraph', 'See Target note']);
    expect(f.host.links).toEqual([{ itemId: id, links: [{ blockId: 'b2', targetItemId: target, label: 'Target note' }] }]);
    expect(f.host.feed).toEqual([{ itemId: id, seq: 1, deviceId: null }]);
    expect(f.db.prepare('SELECT last_seq, materialized_seq FROM doc_state WHERE item_id = ?').get(id)).toEqual({ last_seq: 1, materialized_seq: 1 });
  });

  it('passes the resolved and the text-only links of the merged document, each node once and without a block pointer on text', () => {
    const f = make();
    const id = f.note('a');
    const r = replica();
    f.store.applyUpdate(id, r.edit((frag) => {
      const p = addParagraph(frag, 'b1', 'x ');
      addWikilink(p, 'item-1', 'One');
      addTextWikilink(p, 'Typed', { label: 'lbl', targetBlockId: 'tb' });
      addTextWikilink(p, 'Typed', { label: 'lbl', targetBlockId: 'tb' });
      addTextWikilink(p, 'Plain');
    })[0]!, 'd1');
    f.store.materializer.run(id);
    expect(f.host.links).toEqual([{ itemId: id, links: [
      { blockId: 'b1', targetItemId: 'item-1', label: 'One' },
      { blockId: 'b1', targetText: 'Typed', label: 'lbl' },
      { blockId: 'b1', targetText: 'Plain', label: 'Plain' },
    ] }]);
  });

  it('coalesces a burst into one pass, bounded by the maximum wait', () => {
    const f = make();
    const id = f.note('a');
    const r = replica();
    const push = (text: string): void => { f.store.applyUpdate(id, r.edit((frag) => { addParagraph(frag, `b${f.host.feed.length}${text}`, text); })[0]!, 'd1'); };
    push('one');
    f.scheduler.advance(MATERIALIZE_QUIET_MS - 100);
    push('two');
    f.scheduler.advance(MATERIALIZE_QUIET_MS - 100);
    push('three');
    expect(f.host.feed).toEqual([]);
    f.scheduler.advance(MATERIALIZE_QUIET_MS);
    expect(f.host.feed).toEqual([{ itemId: id, seq: 3, deviceId: null }]);
    expect(blocksOf(f.db, id).map((b) => b.text)).toEqual(['one', 'two', 'three']);

    // A writer that never pauses (an update every 700 ms, inside the quiet window) still gets a pass by the maximum wait.
    const before = f.host.feed.length;
    for (let i = 0; i < 8; i += 1) {
      push(`busy${i}`);
      f.scheduler.advance(700);
    }
    expect(f.host.feed.length).toBeGreaterThan(before);
    expect(f.host.feed.length).toBeLessThan(before + 8);
  });

  it('replaces the rows when a block is edited or removed, and leaves them untouched when only the order of work changed', () => {
    const f = make();
    const id = f.note('a');
    const r = replica();
    f.store.applyUpdate(id, r.edit((frag) => { addParagraph(frag, 'b1', 'keep'); addParagraph(frag, 'b2', 'edit me'); })[0]!, 'd1');
    f.store.materializer.run(id);
    const rowids = (): number[] => (f.db.prepare('SELECT rowid FROM doc_blocks WHERE item_id = ? ORDER BY ordinal').all(id) as Array<{ rowid: number }>).map((x) => x.rowid);
    const first = rowids();
    f.store.materializer.run(id); // a pass over unchanged passages writes no rows
    expect(rowids()).toEqual(first);
    f.store.applyUpdate(id, r.edit((frag) => {
      const second = frag.get(1) as Y.XmlElement;
      (second.get(0) as Y.XmlText).insert(0, 'now ');
    })[0]!, 'd1');
    f.store.materializer.run(id);
    expect(blocksOf(f.db, id).map((b) => b.text)).toEqual(['keep', 'now edit me']);
    f.store.applyUpdate(id, r.edit((frag) => { frag.delete(0, 1); })[0]!, 'd1');
    f.store.materializer.run(id);
    expect(blocksOf(f.db, id)).toEqual([{ ordinal: 0, block_id: 'b2', kind: 'paragraph', text: 'now edit me' }]);
    expect(f.host.feed.map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  it('trusts only its own computation: the rows follow the merged document whatever the writers claimed', () => {
    const f = make();
    const id = f.note('a');
    const left = replica();
    const right = replica();
    const a = left.edit((frag) => { addParagraph(frag, 'l1', 'left text'); });
    const b = right.edit((frag) => { addParagraph(frag, 'r1', 'right text'); });
    f.store.applyUpdate(id, a[0]!, 'left');
    f.store.applyUpdate(id, b[0]!, 'right');
    f.store.materializer.flush();
    const merged = replica(f.store.getState(id).state).doc;
    expect(blocksOf(f.db, id).map((row) => row.text)).toEqual(extractFromDoc(merged).passages.map((p) => p.text));
  });

  it('writes every passage of a duplicated block ID until the repair, then the repaired IDs', () => {
    const f = make();
    const id = f.note('a');
    const r = replica();
    f.store.applyUpdate(id, r.edit((frag) => { addParagraph(frag, 'dup', 'one'); addParagraph(frag, 'dup', 'two'); })[0]!, 'd1');
    f.store.materializer.run(id);
    expect(blocksOf(f.db, id).map((b) => [b.block_id, b.text])).toEqual([['dup', 'one'], ['dup', 'two']]);
    f.store.getState(id); // opening repairs, and the repair is itself materialized
    f.store.materializer.flush();
    expect(new Set(blocksOf(f.db, id).map((b) => b.block_id)).size).toBe(2);
  });

  it('catches up documents a crash left behind, and a failed pass is retried', () => {
    const f = make();
    const id = f.note('a');
    f.store.applyUpdate(id, replica().edit((frag) => { addParagraph(frag, 'b1', 'survives a restart'); })[0]!, 'd1');
    // A restart: the debounce timer and the in-memory documents are gone, the rows are not.
    f.store.dispose();
    const restarted = createDocStore({ db: f.db, now: () => f.clock.t, host: f.host, scheduler: f.scheduler });
    expect(blocksOf(f.db, id)).toEqual([]);
    expect(restarted.materializer.catchUp()).toBe(1);
    expect(blocksOf(f.db, id).map((b) => b.text)).toEqual(['survives a restart']);
    expect(restarted.materializer.catchUp()).toBe(0);
    restarted.dispose();

    const failing = make();
    const other = failing.note('b');
    const errors: string[] = [];
    let broken = true;
    const flaky = createDocStore({
      db: failing.db, now: () => failing.clock.t, scheduler: failing.scheduler,
      host: { ...failing.host, appendDocFeed: (entry) => { if (broken) throw new Error('feed unavailable'); failing.host.appendDocFeed(entry); } },
      onMaterializeError: (itemId) => { errors.push(itemId); },
    });
    flaky.applyUpdate(other, replica().edit((frag) => { addParagraph(frag, 'b1', 'retry me'); })[0]!, 'd1');
    failing.scheduler.advance(MATERIALIZE_QUIET_MS);
    expect(errors).toEqual([other]);
    expect(blocksOf(failing.db, other)).toEqual([]); // the failed pass rolled back entirely
    broken = false;
    failing.scheduler.advance(5000);
    expect(blocksOf(failing.db, other).map((b) => b.text)).toEqual(['retry me']);
    expect(countRows(failing.db, 'doc_state', other)).toBe(1);
    flaky.dispose();
  });
});

describe('document materializer: orphaned ink (PD-223)', () => {
  it('collects the strokes of a deleted ink block as a Hub-authored update that a replica receives, and leaves live blocks alone', () => {
    const f = make();
    const id = f.note('a');
    const writer = replica();
    const stroke = (strokeId: string): PlacedStroke => ({ id: strokeId, tool: 'pen', brush: 'pressure-pen', size: 2.4, color: 'auto', startTime: 1, points: Array.from({ length: 6 }, (_, i) => ({ x: i * 5, y: i * 3, t: i * 8, pressure: 0.5, tilt: 0.7, orientation: 3.9 })) });
    const first = writer.edit((frag) => {
      addParagraph(frag, 'p1', 'text');
      for (const blockId of ['ink-keep', 'ink-gone']) {
        const el = new Y.XmlElement('inkBlock');
        frag.insert(frag.length, [el]);
        el.setAttribute('blockId', blockId);
      }
    });
    for (const update of first) f.store.applyUpdate(id, update, 'd1');
    const strokes = captureUpdates(writer.doc, () => {
      new InkStore(writer.doc, { container: 'ink:ink-keep' }).add(stroke('k1'));
      new InkStore(writer.doc, { container: 'ink:ink-gone' }).add(stroke('g1'));
    });
    for (const update of strokes) f.store.applyUpdate(id, update, 'd1');
    // a second writer deletes the block in the text (the strokes map is left behind, as an editor delete does)
    const deleter = replica(f.store.getState(id).state);
    const deletion = deleter.edit((frag) => { frag.delete(2, 1); });
    for (const update of deletion) f.store.applyUpdate(id, update, 'd2');

    const before = (f.db.prepare('SELECT last_seq FROM doc_state WHERE item_id = ?').get(id) as { last_seq: number }).last_seq;
    f.store.materializer.run(id);
    f.store.materializer.run(id);
    const after = (f.db.prepare('SELECT last_seq FROM doc_state WHERE item_id = ?').get(id) as { last_seq: number }).last_seq;
    expect(after).toBe(before + 1); // one Hub-authored update, and the second pass finds nothing more to collect
    expect(f.db.prepare("SELECT origin FROM doc_updates WHERE item_id = ? AND seq = ?").get(id, after)).toEqual({ origin: 'hub-repair' });

    const merged = replica(f.store.getState(id).state);
    expect([...merged.doc.getMap('ink:ink-gone').keys()]).toEqual([]);
    expect([...merged.doc.getMap('ink:ink-keep').keys()]).toEqual(['k1']);
    // a replica that pulls the log applies the collection too
    const pulled = replica();
    for (const update of f.store.pullUpdates(id, 0).updates) Y.applyUpdate(pulled.doc, update.update);
    expect([...pulled.doc.getMap('ink:ink-gone').keys()]).toEqual([]);
  });
});

describe('document materializer: handwriting passages (PD-224, PD-232)', () => {
  const stroke = (strokeId: string): PlacedStroke => ({ id: strokeId, tool: 'pen', brush: 'pressure-pen', size: 2.4, color: 'auto', startTime: 1, points: Array.from({ length: 6 }, (_, i) => ({ x: i * 5, y: i * 3, t: i * 8, pressure: 0.5, tilt: 0.7, orientation: 3.9 })) });

  it('indexes a recognition record as an `ink` passage that FTS finds, jumps to the ink block, and drops when the block is deleted in the text', () => {
    const f = make();
    const id = f.note('a');
    const writer = replica();
    for (const update of writer.edit((frag) => {
      addParagraph(frag, 'p1', 'plain text');
      const el = new Y.XmlElement('inkBlock');
      frag.insert(frag.length, [el]);
      el.setAttribute('blockId', 'ink1');
    })) f.store.applyUpdate(id, update, 'd1');
    for (const update of captureUpdates(writer.doc, () => {
      new InkStore(writer.doc, { container: 'ink:ink1' }).add(stroke('s1'));
      expect(writeRecord(writer.doc, 'ink1', {
        lines: [{ text: 'quokka itinerary', strokeIds: ['s1'] }], engine: 'test', engineVersion: '1', language: 'en',
        strokeHash: currentStrokeHash(writer.doc, 'ink1'), recognizedAt: 1, source: 'device',
      })).toBe('written');
    })) f.store.applyUpdate(id, update, 'd1');
    f.store.materializer.run(id);
    expect(blocksOf(f.db, id)).toEqual([
      { ordinal: 0, block_id: 'p1', kind: 'paragraph', text: 'plain text' },
      { ordinal: 1, block_id: 'ink1', kind: 'ink', text: 'quokka itinerary' },
    ]);
    const hit = f.db.prepare("SELECT b.block_id AS block_id, b.kind AS kind FROM doc_blocks_fts JOIN doc_blocks b ON b.rowid = doc_blocks_fts.rowid WHERE doc_blocks_fts MATCH 'quokka'").all();
    expect(hit).toEqual([{ block_id: 'ink1', kind: 'ink' }]);

    // the block is deleted in the text: the Hub collects strokes and record, and the passage goes
    const deleter = replica(f.store.getState(id).state);
    for (const update of deleter.edit((frag) => { frag.delete(1, 1); })) f.store.applyUpdate(id, update, 'd2');
    f.store.materializer.run(id);
    expect(blocksOf(f.db, id).map((b) => b.kind)).toEqual(['paragraph']);
    const merged = replica(f.store.getState(id).state);
    expect(merged.doc.getMap('inktext:ink1').size).toBe(0);
    expect(f.db.prepare("SELECT COUNT(*) AS n FROM doc_blocks_fts WHERE doc_blocks_fts MATCH 'quokka'").get()).toEqual({ n: 0 });
  });
});

describe('document materializer: linked titles (PD-273)', () => {
  it('keeps titles out of the passages and writes them beside the block text in the owner-only index', () => {
    const f = make();
    const id = f.note('a');
    const target = f.note('t');
    const r = replica();
    const send = (updates: Uint8Array[]): void => { for (const update of updates) f.store.applyUpdate(id, update, 'd1'); };
    send(r.edit((frag) => {
      const p = addParagraph(frag, 'b1', 'See ');
      const link = new Y.XmlElement('wikilink');
      p.insert(1, [link]);
      link.setAttribute('targetItemId', target);
    }));
    f.store.materializer.run(id);
    const rows = (): unknown[] => f.db.prepare('SELECT block_id, text, titles FROM doc_link_text WHERE item_id = ?').all(id);
    expect(blocksOf(f.db, id).map((b) => b.text)).toEqual(['See ']);
    expect(rows()).toEqual([{ block_id: 'b1', text: 'See ', titles: 't' }]);
    send(r.edit((frag) => (frag.get(0) as Y.XmlElement).delete(1, 1)));
    f.store.materializer.run(id);
    expect(rows()).toEqual([]);
  });
});

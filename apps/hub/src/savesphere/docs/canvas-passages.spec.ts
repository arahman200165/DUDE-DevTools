import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { CanvasStore, writeRecognition } from '@dude-devtools/savesphere-canvas';
import type { CanvasRecognitionRecord } from '@dude-devtools/savesphere-canvas';
import { canvasDocId } from '@dude-devtools/savesphere';
import { captureUpdates } from '@dude-devtools/savesphere-doc';
import { latestFeedSeq } from '../change-feed.js';
import { openNotesFixture, OWNER } from '../notes-fixture.js';
import { createPurgeService } from '../purge-service.js';
import { MATERIALIZE_QUIET_MS } from './materializer.js';
import { DERIVED_ORDINAL_BASE } from '../processing/derived-passages.js';
import { blocksOf, manualScheduler } from './doc-test-helpers.js';
import type { DocStore } from './doc-store.js';
import { createDocServices } from './wire.js';

/** Canvas search passages on the Hub (Milestone 994, PD-232): text elements and recognized handwriting become `doc_blocks` rows of the canvas item, found by the real search service (FTS) with the Hub's own merged document as the source. */
interface Fixture extends ReturnType<typeof openNotesFixture> {
  docs: DocStore;
  tick: () => void;
  canvas(id: string, title?: string): string;
  vault(id: string): void;
  writer(canvasId: string): { store: CanvasStore; edit(run: (s: CanvasStore) => void): void };
  /** Every insert or delete on `doc_blocks` since the fixture was opened (a temp trigger), so "writes nothing" is measurable. */
  blockWrites(): number;
}

const open: Fixture[] = [];
afterEach(() => { for (const f of open.splice(0)) { f.docs.dispose(); f.close(); } });

function fixture(): Fixture {
  const base = openNotesFixture('2026-12-12T00:00:00.000Z');
  const clock = { t: base.now() };
  const scheduler = manualScheduler(clock);
  const docs = createDocServices({ ctx: base.ctx, links: base.links, scheduler });
  const iso = (): string => new Date(base.now()).toISOString();
  base.db.exec('CREATE TEMP TABLE block_writes(n INTEGER)');
  for (const op of ['INSERT', 'DELETE']) base.db.exec(`CREATE TEMP TRIGGER block_writes_${op.toLowerCase()} AFTER ${op} ON main.doc_blocks BEGIN INSERT INTO block_writes(n) VALUES (1); END`);
  const f: Fixture = {
    ...base, docs,
    tick: () => scheduler.advance(MATERIALIZE_QUIET_MS),
    canvas(id, title = 'Board') {
      base.db.prepare('INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, ?, ?, ?, ?)').run(id, 'canvas', title, iso(), iso());
      docs.ensureDoc({ itemId: id, docId: canvasDocId(id) });
      return id;
    },
    vault(id) {
      const b = (n: number): Buffer => Buffer.alloc(n, 1);
      base.db.prepare('INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES(?, ?, 1, ?, ?, ?, ?, ?, ?)')
        .run(id, 'credential', b(24), b(20), b(24), b(40), iso(), iso());
    },
    writer(canvasId) {
      const store = new CanvasStore();
      return {
        store,
        edit(run) {
          for (const update of captureUpdates(store.doc, () => run(store))) docs.applyUpdate({ itemId: canvasId, docId: canvasDocId(canvasId) }, update, 'dev-1');
          scheduler.advance(0);
        },
      };
    },
    blockWrites: () => (base.db.prepare('SELECT COUNT(*) AS n FROM temp.block_writes').get() as { n: number }).n,
  };
  open.push(f);
  return f;
}

const text = (id: string, body: string) => ({ id, kind: 'text' as const, transform: [0, 0] as [number, number], w: 200, h: 60, text: body });
const pen = (id: string, seed: number) => ({
  id, tool: 'pen' as const, brush: 'pressure-pen' as const, size: 3, color: 'auto', startTime: 0,
  points: Array.from({ length: 24 }, (_, i) => ({ x: seed * 10 + i * 2, y: seed * 7 + Math.sin(i / 4) * 6, t: i * 4, pressure: 0.5, tilt: 0.7, orientation: 3.9 })),
});
const record = (lines: Array<{ text: string; strokeIds: string[] }>, at = 1): CanvasRecognitionRecord => ({ engine: 'fake', version: '1', language: 'en', source: 'hub', lines, at });
const rows = (f: Fixture, id: string): Array<{ ordinal: number; block_id: string; kind: string; text: string }> => blocksOf(f.db, id);
const hits = (f: Fixture, q: string, extra: Parameters<Fixture['search']['search']>[0] extends infer Q ? Partial<Q> : never = {}) => f.search.search({ q, ...extra }).results;

describe('canvas text elements as search hits', () => {
  it('indexes a text element as a paragraph passage whose block id is the element id, and the real search finds it with the canvas type filter', () => {
    const f = fixture();
    f.canvas('c1', 'Board');
    f.writer('c1').edit((s) => s.addMany([text('tx1', 'Quarterly zebra planning'), text('tx2', 'unrelated words')]));
    expect(rows(f, 'c1')).toEqual([]); // nothing inside the quiet window
    f.tick();
    expect(rows(f, 'c1')).toEqual([
      { ordinal: 0, block_id: 'tx1', kind: 'paragraph', text: 'Quarterly zebra planning' },
      { ordinal: 1, block_id: 'tx2', kind: 'paragraph', text: 'unrelated words' },
    ]);
    const found = hits(f, 'zebra');
    expect(found).toHaveLength(1);
    expect(found[0]!.item).toMatchObject({ id: 'c1', type: 'canvas' });
    expect(found[0]!.snippet).toMatchObject({ blockId: 'tx1', kind: 'paragraph' });
    expect(found[0]!.snippet!.text).toContain('zebra');
    expect(found[0]!.snippet!.ranges.length).toBeGreaterThan(0);
    expect(hits(f, 'zebra', { type: 'canvas' })).toHaveLength(1);
    expect(hits(f, 'zebra', { type: 'note' })).toEqual([]);
    expect(f.items.list({ type: 'canvas' }).items.map((i) => i.id)).toEqual(['c1']);
    expect(f.db.prepare('SELECT materialized_seq, last_seq FROM doc_state WHERE doc_id = ?').get(canvasDocId('c1'))).toEqual({ materialized_seq: 1, last_seq: 1 });
  });

  it('a canvas title is found too, and the canvas keeps its card links beside the passages', () => {
    const f = fixture();
    f.canvas('c1', 'Orchid roadmap');
    f.writer('c1').edit((s) => s.add(text('tx1', 'hello')));
    f.tick();
    const found = hits(f, 'orchid');
    expect(found).toHaveLength(1);
    expect(found[0]!.item.id).toBe('c1');
    expect(found[0]!.snippet).toBeNull();
  });

  it('editing a text element rewrites its row (the old words go), deleting it removes the row, and an undo-like re-add brings it back', () => {
    const f = fixture();
    f.canvas('c1');
    const w = f.writer('c1');
    w.edit((s) => s.addMany([text('tx1', 'alpha beta'), text('tx2', 'gamma delta')]));
    f.tick();
    expect(hits(f, 'alpha')).toHaveLength(1);
    w.edit((s) => s.setText('tx1', 'epsilon beta'));
    f.tick();
    expect(rows(f, 'c1').map((r) => r.text)).toEqual(['epsilon beta', 'gamma delta']);
    expect(hits(f, 'alpha')).toEqual([]);
    expect(hits(f, 'epsilon')[0]!.snippet).toMatchObject({ blockId: 'tx1', kind: 'paragraph' });
    w.edit((s) => s.remove(['tx1']));
    f.tick();
    expect(rows(f, 'c1')).toEqual([{ ordinal: 0, block_id: 'tx2', kind: 'paragraph', text: 'gamma delta' }]);
    expect(hits(f, 'epsilon')).toEqual([]);
    expect(hits(f, 'gamma')).toHaveLength(1);
    w.edit((s) => s.remove(['tx2']));
    f.tick();
    expect(rows(f, 'c1')).toEqual([]);
    expect(hits(f, 'gamma')).toEqual([]);
  });

  it('an unchanged pass writes nothing: a drag, a resize and a repeated run leave doc_blocks untouched', () => {
    const f = fixture();
    f.canvas('c1');
    const w = f.writer('c1');
    w.edit((s) => s.addMany([text('tx1', 'steady words'), { id: 'sh', kind: 'shape', transform: [0, 0], w: 10, h: 10, data: { shape: 'rectangle' } }]));
    f.tick();
    const written = f.blockWrites();
    expect(written).toBeGreaterThan(0);
    w.edit((s) => s.move(['tx1', 'sh'], 40, 40));
    f.tick();
    w.edit((s) => s.resize('sh', 30, 30));
    f.tick();
    f.docs.canvasCards.run('c1');
    f.docs.canvasCards.run('c1');
    expect(f.blockWrites()).toBe(written);
    expect(f.db.prepare('SELECT materialized_seq, last_seq FROM doc_state WHERE doc_id = ?').get(canvasDocId('c1'))).toMatchObject({ materialized_seq: 3, last_seq: 3 });
    w.edit((s) => s.setText('tx1', 'changed words'));
    f.tick();
    expect(f.blockWrites()).toBeGreaterThan(written);
  });

  it('a pass writes no replica feed row for the passages (replicas derive them from the document) and leaves derived and annotation ranges alone', () => {
    const f = fixture();
    f.canvas('c1');
    const stamp = new Date(f.now()).toISOString();
    expect(stamp).toBeTruthy();
    f.db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES('c1', ?, 'art', 'ocr', 'scanned words', 'h1')").run(DERIVED_ORDINAL_BASE);
    f.db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES('c1', ?, 'p1.x', 'annotation', 'margin words', 'h2')").run(DERIVED_ORDINAL_BASE * 2);
    const feedBefore = latestFeedSeq(f.db);
    f.writer('c1').edit((s) => s.add(text('tx1', 'board words')));
    f.tick();
    const passagesFeed = f.db.prepare("SELECT COUNT(*) AS n FROM change_feed WHERE entity_kind = 'passages' AND seq > ?").get(feedBefore) as { n: number };
    expect(passagesFeed.n).toBe(0);
    expect(f.db.prepare('SELECT block_id, kind FROM doc_blocks WHERE item_id = ? ORDER BY ordinal').all('c1')).toEqual([
      { block_id: 'tx1', kind: 'paragraph' }, { block_id: 'art', kind: 'ocr' }, { block_id: 'p1.x', kind: 'annotation' },
    ]);
    f.writer('c1').edit((s) => s.setText('tx1', 'other words'));
    f.tick();
    expect(f.db.prepare('SELECT COUNT(*) AS n FROM doc_blocks WHERE item_id = ? AND ordinal >= ?').get('c1', DERIVED_ORDINAL_BASE)).toEqual({ n: 2 });
  });
});

describe('canvas handwriting as search hits', () => {
  it('indexes a recognition line as an ink passage under the first stroke, found by the real search', () => {
    const f = fixture();
    f.canvas('c1');
    const w = f.writer('c1');
    w.edit((s) => { s.addInk(pen('st1', 1)); s.addInk(pen('st2', 2)); });
    w.edit((s) => writeRecognition(s.doc, 'k1', record([{ text: 'grocery list: oat milk', strokeIds: ['st1', 'st2'] }])));
    f.tick();
    expect(rows(f, 'c1')).toEqual([{ ordinal: 0, block_id: 'st1', kind: 'ink', text: 'grocery list: oat milk' }]);
    const found = hits(f, 'oat milk');
    expect(found).toHaveLength(1);
    expect(found[0]!.item).toMatchObject({ id: 'c1', type: 'canvas' });
    expect(found[0]!.snippet).toMatchObject({ blockId: 'st1', kind: 'ink' });
    expect(hits(f, 'groc', { type: 'canvas' })).toHaveLength(1);
  });

  it('a stale record whose strokes were deleted yields no hit, and a record whose strokes still exist keeps indexing after a move', () => {
    const f = fixture();
    f.canvas('c1');
    const w = f.writer('c1');
    w.edit((s) => { s.addInk(pen('st1', 1)); s.addInk(pen('st2', 2)); });
    w.edit((s) => { writeRecognition(s.doc, 'k1', record([{ text: 'vanishing quokka', strokeIds: ['st1'] }])); writeRecognition(s.doc, 'k2', record([{ text: 'lasting wombat', strokeIds: ['st2'] }])); });
    f.tick();
    expect(hits(f, 'quokka')).toHaveLength(1);
    w.edit((s) => s.move(['st2'], 30, 0)); // the record's key is stale now, the words stay
    f.tick();
    expect(hits(f, 'wombat')).toHaveLength(1);
    w.edit((s) => s.remove(['st1']));
    f.tick();
    expect(hits(f, 'quokka')).toEqual([]);
    expect(rows(f, 'c1').map((r) => r.text)).toEqual(['lasting wombat']);
  });

  it('text and handwriting together: text first by element id, then handwriting', () => {
    const f = fixture();
    f.canvas('c1');
    const w = f.writer('c1');
    w.edit((s) => { s.add(text('tx1', 'typed heron')); s.addInk(pen('st1', 1)); });
    w.edit((s) => writeRecognition(s.doc, 'k1', record([{ text: 'written heron', strokeIds: ['st1'] }])));
    f.tick();
    expect(rows(f, 'c1').map((r) => [r.ordinal, r.kind, r.block_id])).toEqual([[0, 'paragraph', 'tx1'], [1, 'ink', 'st1']]);
    expect(hits(f, 'heron')).toHaveLength(1); // one item, its best passage
  });
});

describe('hostile canvas text', () => {
  it('angle brackets, controls, FTS operators and 100k characters neither break the index nor the search, and the typed text stays plain', () => {
    const f = fixture();
    f.canvas('c1');
    const nasty = '<script>alert(1)</script> \u0000\u0007 NEAR/2 OR AND NOT "quoted" * ( ) ^ : - needle';
    f.writer('c1').edit((s) => s.addMany([text('tx1', nasty), text('tx2', `${'filler '.repeat(14_000)}tailword`)]));
    f.tick();
    const stored = rows(f, 'c1');
    expect(stored).toHaveLength(2);
    expect(stored[0]!.text).toContain('<script>');
    expect(stored[0]!.text).not.toMatch(/[\u0000-\u0008]/);
    expect(stored[1]!.text.length).toBeLessThanOrEqual(8000);
    const found = hits(f, 'needle');
    expect(found).toHaveLength(1);
    expect(found[0]!.snippet!.text).not.toContain('\u0000');
    for (const q of ['"', '*', 'NEAR', 'OR', 'AND OR NOT', '"unbalanced', 'tx1:', '^needle', 'a OR b', '(', ')', 'NEAR/2', '<script>', '-needle', "' OR 1=1 --"]) {
      expect(() => f.search.search({ q }), q).not.toThrow();
    }
    expect(hits(f, 'quoted')).toHaveLength(1);
    expect(() => f.search.checkIndex()).not.toThrow();
  });

  it('a hostile document (damaged elements and records written straight into the canvas) indexes nothing and does not throw', () => {
    const f = fixture();
    f.canvas('c1');
    const w = f.writer('c1');
    w.edit((s) => {
      s.doc.getMap<unknown>('inktext:canvas').set('bad', { lines: 5 });
      s.doc.getMap<unknown>('inktext:canvas').set('worse', 'nope');
      s.doc.getMap<unknown>('elements').set('not a valid id!', new Y.Map());
    });
    expect(() => f.tick()).not.toThrow();
    expect(rows(f, 'c1')).toEqual([]);
  });
});

describe('vault items are never indexed (PD-138)', () => {
  it('a vault id has no canvas pass: no rows, no feed rows, and the text of a card to it is not a passage', () => {
    const f = fixture();
    f.canvas('c1');
    f.vault('v1');
    const feedBefore = latestFeedSeq(f.db);
    expect(f.docs.canvasCards.run('v1')).toBeNull();
    f.docs.canvasCards.schedule('v1');
    expect(() => f.tick()).not.toThrow();
    expect(f.db.prepare('SELECT COUNT(*) AS n FROM doc_blocks WHERE item_id = ?').get('v1')).toEqual({ n: 0 });
    expect(latestFeedSeq(f.db)).toBe(feedBefore);
    f.writer('c1').edit((s) => s.addMany([{ id: 'k1', kind: 'card', transform: [0, 0], w: 10, h: 10, data: { item: 'v1', vault: true, title: 'secret credential title' } }]));
    f.tick();
    expect(rows(f, 'c1')).toEqual([]);
    expect(hits(f, 'secret')).toEqual([]);
    expect(hits(f, 'credential')).toEqual([]);
  });
});

describe('trash, restore and purge', () => {
  it('a trashed canvas keeps its rows (search hides it unless asked), restore needs no re-index, and purge removes every row and index entry', async () => {
    const f = fixture();
    f.canvas('c1');
    f.writer('c1').edit((s) => s.add(text('tx1', 'ephemeral ocelot')));
    f.tick();
    f.items.trash('c1', OWNER);
    expect(rows(f, 'c1')).toHaveLength(1);
    expect(hits(f, 'ocelot')).toEqual([]);
    expect(hits(f, 'ocelot', { trashed: true })).toHaveLength(1);
    expect(hits(f, 'ocelot', { trashed: 'any', type: 'canvas' })).toHaveLength(1);
    f.items.restore('c1', OWNER);
    expect(hits(f, 'ocelot')).toHaveLength(1);

    f.items.trash('c1', OWNER);
    const purge = createPurgeService(f.ctx, { items: f.items, attachments: f.attachments, docs: { evict: (id) => f.docs.evict(id) } });
    const plan = purge.plan({ itemIds: ['c1'] });
    await purge.apply(plan, OWNER);
    expect(f.db.prepare('SELECT COUNT(*) AS n FROM doc_blocks WHERE item_id = ?').get('c1')).toEqual({ n: 0 });
    expect(hits(f, 'ocelot', { trashed: 'any' })).toEqual([]);
    expect(() => f.search.checkIndex()).not.toThrow();
  });
});

describe('catch-up', () => {
  it('finishes the passages of a canvas whose timer was lost (a crash before the quiet window), once', () => {
    const f = fixture();
    f.canvas('c1');
    f.writer('c1').edit((s) => s.add(text('tx1', 'recovered lemur')));
    f.docs.canvasCards.dispose(); // as a crash would
    expect(rows(f, 'c1')).toEqual([]);
    expect(f.docs.canvasCards.catchUp()).toBe(1);
    expect(hits(f, 'lemur')[0]!.snippet).toMatchObject({ blockId: 'tx1', kind: 'paragraph' });
    expect(f.docs.canvasCards.catchUp()).toBe(0);
  });
});

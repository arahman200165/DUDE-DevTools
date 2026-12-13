import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { CanvasStore, cardData } from '@dude-devtools/savesphere-canvas';
import { canvasDocId } from '@dude-devtools/savesphere';
import { captureUpdates } from '@dude-devtools/savesphere-doc';
import { latestFeedSeq, readFeed } from '../change-feed.js';
import { openNotesFixture } from '../notes-fixture.js';
import { MATERIALIZE_QUIET_MS } from './materializer.js';
import { manualScheduler } from './doc-test-helpers.js';
import type { DocStore } from './doc-store.js';
import { createDocServices } from './wire.js';
import { CANVAS_CARD_LINK_BLOCK } from './canvas-cards.js';

/** Item cards on the Hub (Milestone 993, PD-234): the links of a canvas are derived from its own merged document, through the real links service and a real savesphere.db. */
interface Fixture extends ReturnType<typeof openNotesFixture> {
  docs: DocStore;
  advance: (ms?: number) => void;
  tick: () => void;
  item(id: string, type: string, title: string): string;
  vault(id: string): void;
  /** One writer: a canvas store whose edits come back as updates the Hub applies. */
  writer(canvasId: string): { store: CanvasStore; edit(run: (s: CanvasStore) => void): void };
}

const open: Fixture[] = [];
afterEach(() => { for (const f of open.splice(0)) { f.docs.dispose(); f.close(); } });

const blob = (n: number): Buffer => Buffer.alloc(n, 1);

function fixture(): Fixture {
  const base = openNotesFixture('2026-12-12T00:00:00.000Z');
  const clock = { t: base.now() };
  const scheduler = manualScheduler(clock);
  const docs = createDocServices({ ctx: base.ctx, links: base.links, scheduler });
  const iso = (): string => new Date(base.now()).toISOString();
  const f: Fixture = {
    ...base, docs,
    tick: () => scheduler.advance(MATERIALIZE_QUIET_MS),
    item(id, type, title) {
      base.db.prepare('INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, ?, ?, ?, ?)').run(id, type, title, iso(), iso());
      if (type === 'canvas') docs.ensureDoc({ itemId: id, docId: canvasDocId(id) });
      return id;
    },
    vault(id) {
      base.db.prepare('INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES(?, ?, 1, ?, ?, ?, ?, ?, ?)')
        .run(id, 'credential', blob(24), blob(20), blob(24), blob(40), iso(), iso());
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
  };
  open.push(f);
  return f;
}

const card = (id: string, item: string, vault = false) => ({ id, kind: 'card' as const, transform: [0, 0] as [number, number], w: 200, h: 100, data: cardData(item, vault) });
const targets = (f: Fixture, canvas: string): string[] => f.links.listFrom(canvas).map((l) => l.toItemId ?? '').sort();
const backlinkSources = (f: Fixture, item: string): string[] => f.links.backlinks(item).links.map((l) => l.fromItemId);
const linkRows = (f: Fixture): Array<{ from_item_id: string; to_item_id: string | null; source: string; from_block_id: string | null }> =>
  f.db.prepare('SELECT from_item_id, to_item_id, source, from_block_id FROM links ORDER BY from_item_id, to_item_id').all() as never;

describe('card links derived from a canvas document', () => {
  it('creates a link canvas -> item with the first card, after the quiet window, and the canvas is a backlink of the item', () => {
    const f = fixture();
    f.item('c1', 'canvas', 'Board');
    f.item('n1', 'note', 'Plan');
    const w = f.writer('c1');
    w.edit((s) => s.addMany([card('k1', 'n1')]));
    expect(targets(f, 'c1')).toEqual([]); // nothing inside the quiet window
    f.tick();
    expect(targets(f, 'c1')).toEqual(['n1']);
    const row = linkRows(f)[0]!;
    expect(row).toMatchObject({ from_item_id: 'c1', to_item_id: 'n1', source: 'wikilink', from_block_id: CANVAS_CARD_LINK_BLOCK });
    const backlinks = f.links.backlinks('n1').links;
    expect(backlinks).toHaveLength(1);
    expect(backlinks[0]).toMatchObject({ fromItemId: 'c1', fromTitle: 'Board', fromTrashed: false, fromBlockId: CANVAS_CARD_LINK_BLOCK });
    expect(f.db.prepare('SELECT materialized_seq, last_seq FROM doc_state WHERE doc_id = ?').get(canvasDocId('c1'))).toEqual({ materialized_seq: 1, last_seq: 1 });
  });

  it('removes the link only with the LAST card for the item; a second card for the same item makes no second link', () => {
    const f = fixture();
    f.item('c1', 'canvas', 'Board');
    f.item('n1', 'note', 'Plan');
    f.item('n2', 'note', 'Other');
    const w = f.writer('c1');
    w.edit((s) => s.addMany([card('k1', 'n1'), card('k2', 'n1'), card('k3', 'n2')]));
    f.tick();
    expect(targets(f, 'c1')).toEqual(['n1', 'n2']);
    expect(linkRows(f)).toHaveLength(2);
    w.edit((s) => s.remove(['k1']));
    f.tick();
    expect(targets(f, 'c1')).toEqual(['n1', 'n2']); // k2 still points at n1
    w.edit((s) => s.remove(['k2']));
    f.tick();
    expect(targets(f, 'c1')).toEqual(['n2']);
    expect(backlinkSources(f, 'n1')).toEqual([]);
    expect(backlinkSources(f, 'n2')).toEqual(['c1']);
  });

  it('keeps the link id of an unchanged link (no feed churn) and writes feed rows only for real differences', () => {
    const f = fixture();
    f.item('c1', 'canvas', 'Board');
    f.item('n1', 'note', 'Plan');
    const w = f.writer('c1');
    w.edit((s) => s.addMany([card('k1', 'n1')]));
    f.tick();
    const id = f.links.listFrom('c1')[0]!.id;
    const feedBefore = readFeed(f.db, 0, 1000).entries.filter((e) => e.entityKind === 'link').length;
    w.edit((s) => s.move(['k1'], 40, 40));
    f.tick();
    expect(f.links.listFrom('c1')[0]!.id).toBe(id);
    expect(feedBefore).toBeGreaterThan(0);
    expect(readFeed(f.db, 0, 1000).entries.filter((e) => e.entityKind === 'link').length).toBe(feedBefore);
  });

  it('follows deletion of a frame with its cards, and an undo that brings them back (the document names the set)', () => {
    const f = fixture();
    f.item('c1', 'canvas', 'Board');
    f.item('n1', 'note', 'Plan');
    const w = f.writer('c1');
    w.edit((s) => s.addMany([{ id: 'fr', kind: 'frame', transform: [0, 0], w: 500, h: 500 }, { ...card('k1', 'n1'), parent: 'fr' }]));
    f.tick();
    expect(targets(f, 'c1')).toEqual(['n1']);
    w.edit((s) => s.remove(['fr'], { deleteChildren: true }));
    f.tick();
    expect(targets(f, 'c1')).toEqual([]);
  });

  it('a card to the canvas itself and to a missing item make no link; a card to a trashed item keeps the link', () => {
    const f = fixture();
    f.item('c1', 'canvas', 'Board');
    f.item('n1', 'note', 'Plan');
    f.db.prepare("UPDATE items SET trashed_at = ? WHERE id = 'n1'").run(new Date(f.now()).toISOString());
    const w = f.writer('c1');
    w.edit((s) => s.addMany([card('k1', 'c1'), card('k2', 'missing-item'), card('k3', 'n1')]));
    f.tick();
    expect(targets(f, 'c1')).toEqual(['n1']);
  });

  it('two canvases referencing one item are both backlinks, and a card in another canvas does not touch this one', () => {
    const f = fixture();
    f.item('c1', 'canvas', 'Board one');
    f.item('c2', 'canvas', 'Board two');
    f.item('n1', 'note', 'Plan');
    f.writer('c1').edit((s) => s.addMany([card('k1', 'n1')]));
    const w2 = f.writer('c2');
    w2.edit((s) => s.addMany([card('k9', 'n1')]));
    f.tick();
    expect(backlinkSources(f, 'n1').sort()).toEqual(['c1', 'c2']);
    w2.edit((s) => s.remove(['k9']));
    f.tick();
    expect(backlinkSources(f, 'n1')).toEqual(['c1']);
  });

  it('is the Hub\'s own state that counts: a hostile writer cannot plant a link, and a replay changes nothing', () => {
    const f = fixture();
    f.item('c1', 'canvas', 'Board');
    f.item('n1', 'note', 'Plan');
    const w = f.writer('c1');
    w.edit((s) => s.addMany([{ id: 'x', kind: 'card', transform: [0, 0], w: 10, h: 10, data: { item: 'n1', links: [{ to: 'n9' }], derived: true } }]));
    f.tick();
    expect(targets(f, 'c1')).toEqual(['n1']);
    expect(f.docs.canvasCards.run('c1')).toBe(1);
    expect(linkRows(f)).toHaveLength(1);
    expect(f.docs.canvasCards.run('no-doc')).toBeNull();
  });

  it('catch-up finishes a canvas whose pass did not run (a crash before the quiet window)', () => {
    const f = fixture();
    f.item('c1', 'canvas', 'Board');
    f.item('n1', 'note', 'Plan');
    const w = f.writer('c1');
    w.edit((s) => s.addMany([card('k1', 'n1')]));
    // drop the timer, as a crash would
    f.docs.canvasCards.dispose();
    expect(targets(f, 'c1')).toEqual([]);
    expect(f.docs.canvasCards.catchUp()).toBe(1);
    expect(targets(f, 'c1')).toEqual(['n1']);
    expect(f.docs.canvasCards.catchUp()).toBe(0);
  });
});

describe('vault items and card links (PD-138)', () => {
  it('a card to a vault item makes NO link row, NO feed row and NO backlink, with or without the vault marker', () => {
    const f = fixture();
    f.item('c1', 'canvas', 'Board');
    f.item('n1', 'note', 'Plan');
    f.vault('v1');
    f.vault('v2');
    const feedBefore = latestFeedSeq(f.db);
    const w = f.writer('c1');
    w.edit((s) => s.addMany([card('k1', 'v1', true), card('k2', 'v2', false), card('k3', 'n1')]));
    f.tick();
    expect(targets(f, 'c1')).toEqual(['n1']);
    const rows = JSON.stringify(linkRows(f));
    expect(rows).not.toContain('v1');
    expect(rows).not.toContain('v2');
    const feed = JSON.stringify(readFeed(f.db, feedBefore, 1000).entries);
    expect(feed).toContain('"entityKind":"link"'); // the n1 link and the canvas doc rows were fed, so a vault ID missing from them means something
    expect(feed).not.toContain('"v1"');
    expect(feed).not.toContain('"v2"');
    expect(f.links.backlinks('v1').links).toEqual([]);
    expect(f.db.prepare('SELECT COUNT(*) AS n FROM links WHERE to_item_id IN (?, ?)').get('v1', 'v2')).toEqual({ n: 0 });
    expect(f.db.prepare('SELECT COUNT(*) AS n FROM links WHERE target_text IS NOT NULL AND target_text LIKE ?').get('%v1%')).toEqual({ n: 0 });
  });

  it('search never finds a canvas through a vault card, and a vault title never enters the canvas rows', () => {
    const f = fixture();
    f.item('c1', 'canvas', 'Board');
    f.vault('v1');
    f.writer('c1').edit((s) => s.addMany([card('k1', 'v1', true)]));
    f.tick();
    expect(f.db.prepare('SELECT COUNT(*) AS n FROM doc_blocks WHERE item_id = ?').get('c1')).toEqual({ n: 0 });
    expect(f.search.search({ q: 'v1' }).results).toEqual([]);
  });

  it('the Hub answers no item for a vault ID on the ordinary items routes (a card preview source finds nothing), and the exported canvas state holds the ID and marker only', () => {
    const f = fixture();
    f.item('c1', 'canvas', 'Board');
    f.vault('v1');
    expect(f.items.get('v1')).toBeUndefined();
    expect(f.items.list({}).items.map((i) => i.id)).not.toContain('v1');
    f.writer('c1').edit((s) => s.addMany([card('k1', 'v1', true)]));
    const state = f.docs.getState({ itemId: 'c1', docId: canvasDocId('c1') }).state;
    const exported = new CanvasStore();
    Y.applyUpdate(exported.doc, state);
    expect(exported.get('k1')!.data).toEqual({ item: 'v1', vault: true });
    expect(JSON.stringify(exported.list())).not.toMatch(/title|snippet|tags|text/);
  });
});

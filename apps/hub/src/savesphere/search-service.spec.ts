import { afterEach, describe, expect, it } from 'vitest';
import type { Db } from '@dude-devtools/sqlite-store';
import { OWNER, openNotesFixture } from './notes-fixture.js';
import { createNotesServices } from './index.js';
import { createSearchService } from './search-service.js';
import type { SearchHit, SearchQuery } from './index.js';
import { SEARCH_MAX_OFFSET } from './search-service.js';
import { MATERIALIZE_QUIET_MS } from './docs/materializer.js';
import { addParagraph, docFixture, replica } from './docs/doc-test-helpers.js';
import type { DocFixture } from './docs/doc-test-helpers.js';
import { checkSearchIndex, clearSearchIndex } from '../savesphere-db/search-index.js';
import { DERIVED_ORDINAL_BASE } from './processing/derived-passages.js';

type Fixture = ReturnType<typeof openNotesFixture>;
const fixtures: Fixture[] = [];
const docFixtures: DocFixture[] = [];
const make = (): Fixture => { const f = openNotesFixture(); fixtures.push(f); return f; };
afterEach(() => {
  for (const f of fixtures.splice(0)) f.close();
  for (const f of docFixtures.splice(0)) f.close();
});

/** Writes passages the way the materializer does (the rows, not the Yjs state): the triggers are what keeps the index current. */
function passages(db: Db, itemId: string, texts: string[], kind = 'paragraph'): void {
  db.prepare('DELETE FROM doc_blocks WHERE item_id = ?').run(itemId);
  texts.forEach((text, ordinal) => db.prepare('INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, ?, ?, ?, ?, ?)').run(itemId, ordinal, `b${ordinal}`, kind, text, `h${ordinal}`));
}
const ids = (hits: SearchHit[]): string[] => hits.map((h) => h.item.id);
const sliced = (text: string, ranges: Array<{ start: number; end: number }>): string[] => ranges.map((r) => text.slice(r.start, r.end));

describe('search service', () => {
  it('finds a note by its title and by a passage, ranks the title hit first and highlights both as structured ranges', () => {
    const f = make();
    const byTitle = f.items.create({ type: 'note', title: 'Quarterly budget review' }, OWNER);
    const byBody = f.items.create({ type: 'note', title: 'Meeting notes' }, OWNER);
    f.items.create({ type: 'note', title: 'Unrelated' }, OWNER);
    passages(f.db, byBody.id, ['Agenda for today', 'We went through the budget line by line and agreed on the budget.']);
    const { results } = f.search.search({ q: 'budget' });
    expect(ids(results)).toEqual([byTitle.id, byBody.id]);
    expect(results[0]!.item.title).toBe('Quarterly budget review');
    expect(sliced(results[0]!.item.title, results[0]!.titleRanges)).toEqual(['budget']);
    expect(results[0]!.snippet).toBeNull();
    expect(results[1]!.titleRanges).toEqual([]);
    const snippet = results[1]!.snippet!;
    expect(snippet).toMatchObject({ blockId: 'b1', kind: 'paragraph' });
    expect(new Set(sliced(snippet.text, snippet.ranges))).toEqual(new Set(['budget']));
    expect(snippet.text).not.toMatch(/[\u0002\u0003]/);
    expect(results[0]!.score).toBeLessThan(0);
  });

  it('excerpts the best passage even when the title won the item, and none when only the title matches', () => {
    const f = make();
    const both = f.items.create({ type: 'note', title: 'Harbour' }, OWNER);
    const titleOnly = f.items.create({ type: 'note', title: 'Harbour office' }, OWNER);
    passages(f.db, both.id, ['nothing here', 'the harbour closes at dusk', 'the harbour harbour harbour']);
    const hits = f.search.search({ q: 'harbour' }).results;
    expect(ids(hits)).toEqual(expect.arrayContaining([both.id, titleOnly.id]));
    const first = hits.find((h) => h.item.id === both.id)!;
    expect(first.titleRanges).toHaveLength(1);
    expect(first.snippet).not.toBeNull();
    expect(first.snippet!.blockId).toBe('b2'); // the densest passage, not the first match
    expect(hits.find((h) => h.item.id === titleOnly.id)!.snippet).toBeNull();
  });

  it('matches a prefix on the last bare term, folds case and diacritics, and treats operators as plain text', () => {
    const f = make();
    const a = f.items.create({ type: 'note', title: 'Café résumé planning' }, OWNER);
    const b = f.items.create({ type: 'note', title: 'NEAR the cafe AND bar' }, OWNER);
    passages(f.db, a.id, ['Crème brûlée recipe']); // decomposed forms
    expect(ids(f.search.search({ q: 'resu' }).results)).toEqual([a.id]);
    expect(ids(f.search.search({ q: 'CAFE' }).results).sort()).toEqual([a.id, b.id].sort());
    expect(ids(f.search.search({ q: 'creme brulee' }).results)).toEqual([a.id]);
    expect(ids(f.search.search({ q: 'resu ' }).results)).toEqual([]); // trailing space: the last term is whole, not a prefix
    expect(ids(f.search.search({ q: 'near the cafe and bar' }).results)).toEqual([b.id]);
    expect(ids(f.search.search({ q: '"cafe and"' }).results)).toEqual([b.id]); // a phrase
    for (const q of ['title:cafe', 'cafe*', 'NOT cafe', '"', '*-+()^:', '   ']) expect(() => f.search.search({ q })).not.toThrow();
    expect(f.search.search({ q: '*-+()^:' })).toEqual({ results: [], nextOffset: null });
    expect(f.search.search({ q: 'title:cafe' }).results).toEqual([]); // `title` is a word to look for, never a column filter
  });

  it('keeps the index current: a title edit, a passage rewrite and a delete are reflected', () => {
    const f = make();
    const a = f.items.create({ type: 'note', title: 'Alpha plan' }, OWNER);
    passages(f.db, a.id, ['first draft of the zeppelin proposal']);
    expect(ids(f.search.search({ q: 'zeppelin' }).results)).toEqual([a.id]);
    f.items.update(a.id, { basedOnRevision: 1, patch: { title: 'Beta plan' } }, OWNER);
    expect(ids(f.search.search({ q: 'alpha' }).results)).toEqual([]);
    expect(ids(f.search.search({ q: 'beta' }).results)).toEqual([a.id]);
    passages(f.db, a.id, ['second draft about the dirigible']);
    expect(ids(f.search.search({ q: 'zeppelin' }).results)).toEqual([]);
    expect(ids(f.search.search({ q: 'dirigible' }).results)).toEqual([a.id]);
    f.db.prepare("UPDATE doc_blocks SET text = 'now about the blimp' WHERE item_id = ?").run(a.id);
    expect(ids(f.search.search({ q: 'dirigible' }).results)).toEqual([]);
    expect(ids(f.search.search({ q: 'blimp' }).results)).toEqual([a.id]);
    checkSearchIndex(f.db);
    f.db.prepare('DELETE FROM items WHERE id = ?').run(a.id); // a purge: the passages leave through the foreign-key cascade
    expect(f.search.search({ q: 'blimp' }).results).toEqual([]);
    expect(f.search.search({ q: 'beta' }).results).toEqual([]);
    expect(f.db.prepare('SELECT COUNT(*) AS n FROM doc_blocks').get()).toEqual({ n: 0 });
    checkSearchIndex(f.db);
  });

  it('excludes the trash by default, and trash and restore move an item out of and back into the results', () => {
    const f = make();
    const a = f.items.create({ type: 'note', title: 'Garden shed plans' }, OWNER);
    passages(f.db, a.id, ['lumber list']);
    f.items.trash(a.id, OWNER);
    expect(f.search.search({ q: 'garden' }).results).toEqual([]);
    expect(f.search.search({ q: 'lumber' }).results).toEqual([]);
    expect(ids(f.search.search({ q: 'garden', trashed: true }).results)).toEqual([a.id]);
    expect(ids(f.search.search({ q: 'garden', trashed: 'any' }).results)).toEqual([a.id]);
    f.items.restore(a.id, OWNER);
    expect(ids(f.search.search({ q: 'garden' }).results)).toEqual([a.id]);
    expect(f.search.search({ q: 'garden', trashed: true }).results).toEqual([]);
  });

  it('filters by type, tag, collection (with descendants), archive state and a date range', () => {
    const f = make();
    const note = f.items.create({ type: 'note', title: 'Report draft', tags: ['Work', 'draft'] }, OWNER);
    f.advance(24 * 3600_000);
    const file = f.items.create({ type: 'file', title: 'Report scan', tags: ['work'] }, OWNER);
    f.advance(24 * 3600_000);
    const archived = f.items.create({ type: 'note', title: 'Report old', archived: true }, OWNER);
    const book = f.collections.create({ name: 'Book' }, OWNER);
    const chapter = f.collections.create({ name: 'Chapter', parentId: book.id }, OWNER);
    f.collections.addItem(chapter.id, note.id, OWNER);
    f.collections.addItem(book.id, file.id, OWNER);
    const all = ids(f.search.search({ q: 'report' }).results).sort();
    expect(all).toEqual([note.id, file.id, archived.id].sort());

    expect(ids(f.search.search({ q: 'report', type: 'file' }).results)).toEqual([file.id]);
    expect(ids(f.search.search({ q: 'report', tag: '#WORK' }).results).sort()).toEqual([note.id, file.id].sort());
    expect(ids(f.search.search({ q: 'report', tag: 'draft' }).results)).toEqual([note.id]);
    expect(f.search.search({ q: 'report', tag: 'nope' }).results).toEqual([]);
    expect(ids(f.search.search({ q: 'report', collectionId: book.id }).results)).toEqual([file.id]);
    expect(ids(f.search.search({ q: 'report', collectionId: book.id, includeDescendants: true }).results).sort()).toEqual([note.id, file.id].sort());
    expect(ids(f.search.search({ q: 'report', archived: true }).results)).toEqual([archived.id]);
    expect(ids(f.search.search({ q: 'report', archived: false }).results).sort()).toEqual([note.id, file.id].sort());

    const day1 = new Date(f.now() - 24 * 3600_000).toISOString();
    const created = { dateField: 'created' } as const;
    expect(ids(f.search.search({ q: 'report', from: day1, ...created }).results).sort()).toEqual([file.id, archived.id].sort());
    expect(ids(f.search.search({ q: 'report', to: day1, ...created }).results).sort()).toEqual([note.id, file.id].sort());
    expect(ids(f.search.search({ q: 'report', from: day1, to: day1, ...created }).results)).toEqual([file.id]);
    expect(ids(f.search.search({ q: 'report', from: '2026-10-31', to: '2026-10-31T00:00:00.000Z', ...created }).results)).toEqual([note.id]);
    // The default field is the last change: joining a collection moved the note's `updated_at` to now.
    expect(ids(f.search.search({ q: 'report', from: day1 }).results)).toHaveLength(3);
    expect(() => f.search.search({ q: 'report', from: 'yesterday' })).toThrow(/not valid/);
    expect(() => f.search.search({ q: 'report', from: '2026-12-01', to: '2026-11-01' })).toThrow(/after/);
  });

  it('pages by offset with a cap on the page size and on how deep a client can go', () => {
    const f = make();
    const created: string[] = [];
    for (let i = 0; i < 7; i += 1) created.push(f.items.create({ type: 'note', title: `Topic ${i}` }, OWNER).id);
    const first = f.search.search({ q: 'topic', limit: 3 });
    expect(first.results).toHaveLength(3);
    expect(first.nextOffset).toBe(3);
    const second = f.search.search({ q: 'topic', limit: 3, offset: first.nextOffset! });
    const third = f.search.search({ q: 'topic', limit: 3, offset: second.nextOffset! });
    expect(third.results).toHaveLength(1);
    expect(third.nextOffset).toBeNull();
    expect(new Set([...ids(first.results), ...ids(second.results), ...ids(third.results)]).size).toBe(7);
    expect(f.search.search({ q: 'topic', limit: 9999 }).results).toHaveLength(7);
    expect(() => f.search.search({ q: 'topic', offset: SEARCH_MAX_OFFSET + 1 })).toThrow(/offset/);
    expect(() => f.search.search({ q: 'x'.repeat(300) })).toThrow(/too long/);
  });

  it('never returns markup: a passage full of HTML comes back as plain text with ranges', () => {
    const f = make();
    const a = f.items.create({ type: 'note', title: 'Snippets' }, OWNER);
    passages(f.db, a.id, ['<script>alert(1)</script> and a <b>needle</b> in <img src=x onerror=boom()>'], 'code');
    const hit = f.search.search({ q: 'needle' }).results[0]!;
    const snippet = hit.snippet!;
    expect(snippet.kind).toBe('code');
    expect(snippet.text).toContain('<script>');
    expect(sliced(snippet.text, snippet.ranges)).toEqual(['needle']);
    expect(JSON.stringify(hit)).not.toMatch(/<mark|<em|[\u0002\u0003]/);
  });

  it('repairs from the content: clearing the index empties search, a rebuild restores it and the index verifies', () => {
    const f = make();
    const a = f.items.create({ type: 'note', title: 'Cartography' }, OWNER);
    passages(f.db, a.id, ['maps of the northern coast']);
    clearSearchIndex(f.db);
    expect(f.search.search({ q: 'cartography' }).results).toEqual([]);
    expect(f.search.search({ q: 'northern' }).results).toEqual([]);
    f.search.rebuildIndex();
    expect(ids(f.search.search({ q: 'cartography' }).results)).toEqual([a.id]);
    expect(ids(f.search.search({ q: 'northern' }).results)).toEqual([a.id]);
    f.search.checkIndex();
  });
});

describe('search candidate pools', () => {
  it('ranks identically whatever the pool size: a tiny pool widens, then falls back to the exact path, and answers like the default', () => {
    const f = make();
    let n = 0;
    const words = ['alpha', 'beta', 'gamma', 'delta'];
    const tags = ['red', 'blue'];
    for (let i = 0; i < 60; i += 1) {
      n += 1;
      const item = f.items.create({ type: i % 7 === 0 ? 'file' : 'note', title: `${words[i % 4]} ${words[(i * 3) % 4]} ${i % 5 === 0 ? 'alpha' : ''}`, tags: [tags[i % 2]!] }, OWNER);
      if (item.type === 'note') passages(f.db, item.id, Array.from({ length: 1 + (i % 3) }, (_, b) => `${words[(i + b) % 4]} ${'alpha '.repeat(i % 4)}${words[(i * 5 + b) % 4]} filler${b}`));
    }
    expect(n).toBe(60);
    const exactOnly = createSearchService(f.ctx, { items: f.items, tuning: { steps: [], factor: 1 } }); // no candidate step at all: always the exact path
    const tiny = createSearchService(f.ctx, { items: f.items, tuning: { steps: [1, 2], factor: 1 } });
    const queries: SearchQuery[] = [
      { q: 'alpha' }, { q: 'alp' }, { q: 'alpha beta' }, { q: 'gamma', limit: 5 }, { q: 'alpha', limit: 5, offset: 10 }, { q: 'alpha', tag: 'red' }, { q: 'alpha', tag: 'blue', limit: 3 },
      { q: 'delta', type: 'file' }, { q: 'delta', type: 'note', limit: 4, offset: 4 }, { q: 'beta', archived: false, trashed: false }, { q: '"alpha alpha"' },
    ];
    for (const query of queries) {
      const reference = exactOnly.search(query);
      expect(reference.results.length, JSON.stringify(query)).toBeGreaterThan(0);
      for (const service of [tiny, f.search]) {
        const got = service.search(query);
        expect(ids(got.results), JSON.stringify(query)).toEqual(ids(reference.results));
        expect(got.nextOffset, JSON.stringify(query)).toBe(reference.nextOffset);
        expect(got.results.map((h) => h.score), JSON.stringify(query)).toEqual(reference.results.map((h) => h.score));
        // An excerpt is the best passage the pool saw: identical for a note the body won; a note the TITLE won may lack one when its passages ranked outside a tiny pool.
        got.results.forEach((hit, i) => {
          const wanted = reference.results[i]!;
          if (hit.snippet === null && wanted.snippet !== null) expect(hit.titleRanges.length, JSON.stringify(query)).toBeGreaterThan(0);
          else expect(hit.snippet?.blockId ?? null, JSON.stringify(query)).toBe(wanted.snippet?.blockId ?? null);
        });
      }
    }
  });
});

describe('search over the materializer', () => {
  it('follows a document edit through the materializer, including the passage it replaces', () => {
    const d = docFixture();
    docFixtures.push(d);
    const services = createNotesServices({ db: d.db, now: () => d.clock.t });
    const id = d.note('note-1');
    const r = replica();
    d.store.applyUpdate(id, r.edit((frag) => { addParagraph(frag, 'p1', 'The albatross crossed the southern ocean'); })[0]!, 'dev');
    expect(services.search.search({ q: 'albatross' }).results).toEqual([]); // nothing is indexed before the materializer's quiet window ends
    d.scheduler.advance(MATERIALIZE_QUIET_MS);
    const hit = services.search.search({ q: 'albatr' }).results[0]!;
    expect(hit.item.id).toBe(id);
    expect(hit.snippet).toMatchObject({ blockId: 'p1', kind: 'paragraph' });
    expect(sliced(hit.snippet!.text, hit.snippet!.ranges)).toEqual(['albatross']);

    d.store.applyUpdate(id, r.edit((frag) => {
      frag.delete(0, frag.length);
      addParagraph(frag, 'p2', 'Only the petrel remains');
    })[0]!, 'dev');
    d.scheduler.advance(MATERIALIZE_QUIET_MS);
    expect(services.search.search({ q: 'albatross' }).results).toEqual([]);
    expect(ids(services.search.search({ q: 'petrel' }).results)).toEqual([id]);
    services.search.checkIndex();
  });

  it('finds a bookmark by its title, by its own note passages and by the readable text of its page (derived passages), and filters on the bookmark type', () => {
    const f = make();
    const bookmark = f.items.createCaptured({ type: 'bookmark', title: 'Lighthouse keepers', inboxReason: 'capture' }, OWNER);
    const note = f.items.create({ type: 'note', title: 'Notes about periscopes and lighthouse lamps' }, OWNER);
    // the bookmark's own note body (ordinals from 0) and a snapshot of its page (derived passages: ordinals from the base, kind `snapshot`, the artifact id as block id)
    f.db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, 0, 'b0', 'paragraph', 'my remark about periscopes', 'h0')").run(bookmark.id);
    f.db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, ?, 'artifact-1', 'snapshot', 'the keeper climbed the spiral staircase every evening', 'h1')").run(bookmark.id, DERIVED_ORDINAL_BASE);
    expect(ids(f.search.search({ q: 'lighthouse' }).results).sort()).toEqual([bookmark.id, note.id].sort()); // title hits
    expect(ids(f.search.search({ q: 'periscopes' }).results).sort()).toEqual([bookmark.id, note.id].sort()); // own note passage and the note's title
    const staircase = f.search.search({ q: 'spiral staircase' }).results;
    expect(ids(staircase)).toEqual([bookmark.id]);
    expect(staircase[0]!.snippet).toMatchObject({ blockId: 'artifact-1', kind: 'snapshot' });
    expect(new Set(sliced(staircase[0]!.snippet!.text, staircase[0]!.snippet!.ranges))).toEqual(new Set(['spiral', 'staircase']));
    expect(ids(f.search.search({ q: 'periscopes', type: 'bookmark' }).results)).toEqual([bookmark.id]);
    expect(ids(f.search.search({ q: 'periscopes', type: 'note' }).results)).toEqual([note.id]);
    expect(ids(f.search.search({ q: 'staircase', type: 'note' }).results)).toEqual([]);
    // a trashed bookmark leaves the default results with its snapshot, and comes back from the trash filter
    f.items.trash(bookmark.id, OWNER);
    expect(ids(f.search.search({ q: 'staircase' }).results)).toEqual([]);
    expect(ids(f.search.search({ q: 'staircase', trashed: true }).results)).toEqual([bookmark.id]);
    checkSearchIndex(f.db);
  });
});

describe('search by linked titles (PD-273, owner only)', () => {
  it('finds a note by the title of what it links to, with that block as the snippet, through a rename and until the link goes', () => {
    const f = make();
    const target = f.items.create({ type: 'note', title: 'Zeppelin' }, OWNER);
    const source = f.items.create({ type: 'note', title: 'Meeting notes' }, OWNER);
    const insert = f.db.prepare('INSERT INTO doc_link_text(item_id, block_id, text, titles) VALUES(?, ?, ?, ?)');
    f.db.prepare("INSERT INTO links(id, from_item_id, from_block_id, to_item_id, target_text, kind, source, created_at) VALUES('l1', ?, 'b0', ?, 'Zeppelin', 'wikilink', 'wikilink', ?)")
      .run(source.id, target.id, new Date(0).toISOString());
    passages(f.db, source.id, ['we discussed']);
    insert.run(source.id, 'b0', 'we discussed', 'Zeppelin');

    const found = (q: string): string[] => ids(f.search.search({ q }).results);
    expect(found('zeppelin').sort()).toEqual([source.id, target.id].sort());
    expect(found('discussed zeppelin')).toEqual([source.id]);
    const snippet = f.search.search({ q: 'discussed zeppelin' }).results[0]!.snippet!;
    expect(snippet).toMatchObject({ blockId: 'b0', kind: 'paragraph' });
    // The passages hold no title: only the owner's index finds it.
    expect(f.db.prepare('SELECT text FROM doc_blocks WHERE item_id = ?').all(source.id)).toEqual([{ text: 'we discussed' }]);

    f.items.update(target.id, { basedOnRevision: target.revision, patch: { title: 'Dirigible' } }, OWNER);
    expect(found('discussed zeppelin')).toEqual([]);
    expect(found('discussed dirigible')).toEqual([source.id]);
    checkSearchIndex(f.db);
    f.db.prepare("DELETE FROM links WHERE id = 'l1'").run();
    expect(found('discussed dirigible')).toEqual([]);
  });
});

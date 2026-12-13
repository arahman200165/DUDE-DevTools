import { afterEach, describe, expect, it } from 'vitest';
import { allRows, getMeta, openSqliteDatabase, runMigrations, transaction } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { toFtsQuery } from '@dude-devtools/savesphere';
import { REPLICA_MIGRATIONS } from './replica-migrations.js';

const dbs: Db[] = [];

function openReplica(): Db {
  const db = openSqliteDatabase(':memory:');
  dbs.push(db);
  const result = runMigrations(db, REPLICA_MIGRATIONS, { backupDir: '', now: () => new Date('2026-10-31T00:00:00Z') });
  expect(result).toEqual({ status: 'ready', from: 0, to: 5 });
  return db;
}

afterEach(() => {
  while (dbs.length > 0) dbs.pop()?.close();
});

function addPassages(db: Db, rows: Array<{ item: string; text: string; kind?: string }>): void {
  const insert = db.prepare('INSERT INTO passages(item_id, block_id, kind, text) VALUES(?, ?, ?, ?)');
  transaction(db, () => rows.forEach((r, i) => insert.run(r.item, `b${i}`, r.kind ?? 'body', r.text)));
}

function search(db: Db, input: string, limit = 20): Array<{ item_id: string; rank: number }> {
  const match = toFtsQuery(input);
  if (match === null) return [];
  return allRows(
    db.prepare(
      'SELECT p.item_id, bm25(passages_fts) AS rank FROM passages_fts JOIN passages p ON p.id = passages_fts.rowid WHERE passages_fts MATCH ? ORDER BY rank LIMIT ?',
    ),
    match,
    limit,
  );
}

describe('FTS5 in the Agent SQLite', () => {
  it('is compiled in and the replica migration applies with its checksum', () => {
    const db = openReplica();
    const options = allRows<Record<string, string>>(db.prepare('PRAGMA compile_options')).map((r) => Object.values(r)[0]);
    const version = (db.prepare('SELECT sqlite_version() AS v').get() as { v: string }).v;
    console.log(`[863] node ${process.version}, sqlite ${version}, ENABLE_FTS5=${options.includes('ENABLE_FTS5')}`);
    expect(options).toContain('ENABLE_FTS5');
    expect(getMeta(db, 'schema_version')).toBe('5');
    const rerun = runMigrations(db, REPLICA_MIGRATIONS, { backupDir: '', now: () => new Date() });
    expect(rerun).toEqual({ status: 'ready', from: 5, to: 5 });
  });

  it('ranks by bm25: the denser and shorter match comes first', () => {
    const db = openReplica();
    addPassages(db, [
      { item: 'long', text: 'a long rambling passage about many things where kubernetes appears once among a great deal of other unrelated words' },
      { item: 'dense', text: 'kubernetes kubernetes operators' },
      { item: 'none', text: 'nothing relevant here' },
    ]);
    expect(search(db, 'kubernetes').map((r) => r.item_id)).toEqual(['dense', 'long']);
    expect(search(db, 'kubernetes')[0].rank).toBeLessThan(0);
  });

  it('matches prefixes, including one and two letter prefixes', () => {
    const db = openReplica();
    addPassages(db, [{ item: 'a', text: 'synchronization of replicas' }, { item: 'b', text: 'synthesis of results' }, { item: 'c', text: 'unrelated' }]);
    expect(search(db, 'synch').map((r) => r.item_id)).toEqual(['a']);
    expect(search(db, 'syn').map((r) => r.item_id).sort()).toEqual(['a', 'b']);
    expect(search(db, 'sy').map((r) => r.item_id).sort()).toEqual(['a', 'b']);
    expect(search(db, 's').map((r) => r.item_id).sort()).toEqual(['a', 'b']);
    expect(search(db, 'syn ').map((r) => r.item_id)).toEqual([]);
  });

  it('folds diacritics and case in both directions, in composed and decomposed forms', () => {
    const db = openReplica();
    addPassages(db, [{ item: 'cafe', text: 'Meet at the Café Müller' }, { item: 'plain', text: 'naive resume' }, { item: 'accent', text: 'Naïve résumé' }]);
    expect(search(db, 'cafe muller').map((r) => r.item_id)).toEqual(['cafe']);
    expect(search(db, 'CAFÉ').map((r) => r.item_id)).toEqual(['cafe']);
    expect(search(db, 'café').map((r) => r.item_id)).toEqual(['cafe']);
    expect(search(db, 'naive resume').map((r) => r.item_id).sort()).toEqual(['accent', 'plain']);
    expect(search(db, 'naïve résumé').map((r) => r.item_id).sort()).toEqual(['accent', 'plain']);
  });

  it('supports phrases and snippets', () => {
    const db = openReplica();
    addPassages(db, [{ item: 'a', text: 'the quick brown fox jumps' }, { item: 'b', text: 'brown quick fox' }]);
    expect(search(db, '"quick brown"').map((r) => r.item_id)).toEqual(['a']);
    const row = db
      .prepare("SELECT snippet(passages_fts, 0, '[', ']', '...', 8) AS s FROM passages_fts WHERE passages_fts MATCH ?")
      .get(toFtsQuery('brow') as string) as { s: string };
    expect(row.s).toContain('[brown]');
  });

  it('keeps the index in step with updates and deletes through the triggers', () => {
    const db = openReplica();
    addPassages(db, [{ item: 'a', text: 'alpha beta' }]);
    db.prepare("UPDATE passages SET text = 'gamma delta' WHERE item_id = 'a'").run();
    expect(search(db, 'alpha')).toEqual([]);
    expect(search(db, 'gamma').map((r) => r.item_id)).toEqual(['a']);
    db.prepare("DELETE FROM passages WHERE item_id = 'a'").run();
    expect(search(db, 'gamma')).toEqual([]);
    db.exec("INSERT INTO passages_fts(passages_fts) VALUES('integrity-check')");
  });

  it('never throws on arbitrary user input and treats operators as text', () => {
    const db = openReplica();
    addPassages(db, [{ item: 'a', text: 'foo and bar or baz not qux near title' }, { item: 'b', text: 'only foo here' }]);
    const hostile = ['foo AND', 'NOT foo', 'foo OR', '"foo', 'foo"', '(foo', 'foo)', 'foo*', '*', '^foo', 'title: foo', 'NEAR(foo bar, 2)', 'foo -bar', '-', '""', '"" foo', "foo'; DROP TABLE passages;--", '\u0000foo', '{foo}', 'foo bar:', 'a:b:c', '😀 foo'];
    for (const input of hostile) expect(() => search(db, input), input).not.toThrow();
    expect(search(db, 'foo AND').map((r) => r.item_id).sort()).toEqual(['a']);
    expect(search(db, 'NOT foo').map((r) => r.item_id).sort()).toEqual(['a']);
    expect(search(db, '"" foo').map((r) => r.item_id).sort()).toEqual(['a', 'b']);
    expect(allRows(db.prepare("SELECT name FROM sqlite_master WHERE name = 'passages'")).length).toBe(1);
    let seed = 7;
    const next = (): number => (seed = (seed * 1664525 + 1013904223) >>> 0);
    const alphabet = ['"', '*', '(', ')', ':', '-', '+', '^', ' ', 'AND', 'OR', 'NOT', 'NEAR', 'foo', 'é', '東', '\\', "'", ','];
    for (let i = 0; i < 2000; i += 1) {
      const input = Array.from({ length: 1 + (next() % 8) }, () => alphabet[next() % alphabet.length]).join(next() % 2 ? '' : ' ');
      expect(() => search(db, input), input).not.toThrow();
    }
  });

  it('stores update bytes as opaque BLOBs and reads them back identical', () => {
    const db = openReplica();
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    const big = new Uint8Array(256 * 1024).map((_, i) => (i * 31) & 0xff);
    const insert = db.prepare('INSERT INTO doc_updates(doc_id, item_id, seq, bytes) VALUES(?, ?, ?, ?)');
    insert.run('note-body:d1', 'd1', 1, all);
    insert.run('note-body:d1', 'd1', 2, big);
    const rows = allRows<{ seq: number; bytes: Uint8Array }>(db.prepare('SELECT seq, bytes FROM doc_updates WHERE doc_id = ? AND seq > ? ORDER BY seq'), 'note-body:d1', 0);
    expect(rows.map((r) => r.seq)).toEqual([1, 2]);
    expect(Buffer.from(rows[0].bytes).equals(Buffer.from(all))).toBe(true);
    expect(Buffer.from(rows[1].bytes).equals(Buffer.from(big))).toBe(true);
  });
});

describe('FTS5 at 50,000 passages', () => {
  it('answers ranked prefix queries well inside the 200 ms p95 target', () => {
    const db = openReplica();
    let seed = 20261031;
    const rand = (): number => {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const syllables = ['ka', 'lo', 'mi', 'ne', 'ru', 'sa', 'ti', 'vo', 'xe', 'zu', 'ba', 'de', 'fi', 'go', 'hu', 'jo'];
    const vocabulary = Array.from({ length: 8000 }, () => Array.from({ length: 2 + Math.floor(rand() * 3) }, () => syllables[Math.floor(rand() * syllables.length)]).join(''));
    // A Zipf-like draw: low ranks are common words, high ranks are rare.
    const word = (): string => vocabulary[Math.floor(vocabulary.length * rand() ** 2.5)];

    const insertStart = performance.now();
    const insert = db.prepare('INSERT INTO passages(item_id, block_id, kind, text) VALUES(?, ?, ?, ?)');
    transaction(db, () => {
      for (let i = 0; i < 50_000; i += 1) {
        insert.run(`item-${Math.floor(i / 10)}`, `b${i}`, 'body', Array.from({ length: 24 }, word).join(' '));
      }
    });
    const insertMs = performance.now() - insertStart;

    const query = db.prepare(
      "SELECT p.item_id, p.block_id, bm25(passages_fts) AS rank, snippet(passages_fts, 0, '[', ']', '...', 12) AS s FROM passages_fts JOIN passages p ON p.id = passages_fts.rowid WHERE passages_fts MATCH ? ORDER BY rank LIMIT 20",
    );
    const timings: number[] = [];
    let hits = 0;
    for (let i = 0; i < 200; i += 1) {
      const terms = Array.from({ length: 1 + Math.floor(rand() * 3) }, word);
      if (rand() < 0.5) terms[terms.length - 1] = terms[terms.length - 1].slice(0, 2 + Math.floor(rand() * 2));
      const match = toFtsQuery(terms.join(' ')) as string;
      const start = performance.now();
      hits += query.all(match).length;
      timings.push(performance.now() - start);
    }
    timings.sort((a, b) => a - b);
    const pct = (p: number): number => timings[Math.min(timings.length - 1, Math.floor(p * timings.length))];
    console.log(
      `[863] fts5 50,000 passages: insert ${insertMs.toFixed(0)} ms; ${timings.length} queries p50 ${pct(0.5).toFixed(2)} ms, p95 ${pct(0.95).toFixed(2)} ms, max ${timings[timings.length - 1].toFixed(2)} ms; ${hits} rows returned`,
    );
    expect(hits).toBeGreaterThan(0);
    expect(pct(0.95)).toBeLessThan(200);
  });
});

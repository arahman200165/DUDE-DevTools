import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checksumOf, getMeta } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { hubPaths } from '../../config/data-dir.js';
import { openSaveSphereDb } from '../open.js';
import { SAVESPHERE_MIGRATIONS } from './index.js';
import { saveSphereMigration0033 } from './0033-cards.js';

const T = '2026-12-14T00:00:00.000Z';

function openReady(migrations = SAVESPHERE_MIGRATIONS, dir = mkdtempSync(path.join(os.tmpdir(), 'ss-0033-'))): { db: Db; close: () => void; dir: string } {
  const opened = openSaveSphereDb(hubPaths(dir), { migrations });
  if (opened.status !== 'ready') throw new Error('expected ready');
  return { db: opened.store.db, close: () => opened.store.close(), dir };
}
const addCard = (db: Db, id: string): void => { db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, 'flashcard', 'Q', ?, ?)").run(id, T, T); };

describe('savesphere.db migration 0033 cards', () => {
  it('is registered thirty-third, floors the reader at 33 and upgrades a store at version 32 keeping its collections and undo log', () => {
    expect(SAVESPHERE_MIGRATIONS[32]).toBe(saveSphereMigration0033);
    expect(saveSphereMigration0033).toMatchObject({ version: 33, name: 'cards', minReaderVersion: 33 });
    expect(checksumOf(saveSphereMigration0033)).toMatch(/^[0-9a-f]{64}$/);
    const before = openReady(SAVESPHERE_MIGRATIONS.slice(0, 32));
    before.db.prepare('INSERT INTO structure_revisions(id, kind, entity_id, affected, payload, created_at, undone_at) VALUES(?, ?, ?, ?, ?, ?, ?)').run('keep', 'task-skip', 't1', 1, '{"x":1}', T, T);
    before.db.prepare('INSERT INTO collections(id, name, created_at, updated_at) VALUES(?, ?, ?, ?)').run('c1', 'Spanish', T, T);
    before.close();
    const after = openReady(SAVESPHERE_MIGRATIONS.slice(0, 33), before.dir);
    expect(getMeta(after.db, 'schema_version')).toBe('33');
    expect(after.db.prepare('SELECT id, kind, entity_id, affected, payload, created_at, undone_at FROM structure_revisions').all()).toEqual([
      { id: 'keep', kind: 'task-skip', entity_id: 't1', affected: 1, payload: '{"x":1}', created_at: T, undone_at: T },
    ]);
    expect(after.db.prepare('SELECT id, name, is_deck FROM collections').all()).toEqual([{ id: 'c1', name: 'Spanish', is_deck: 0 }]);
    after.close();
    expect(openSaveSphereDb(hubPaths(before.dir), { migrations: SAVESPHERE_MIGRATIONS.slice(0, 32) }).status).toBe('incompatible');
  });

  it('accepts the cards-reset revision kind, refuses an unknown one, and keeps the entity index', () => {
    const { db, close } = openReady();
    const insert = db.prepare('INSERT INTO structure_revisions(id, kind, entity_id, affected, payload, created_at) VALUES(?, ?, ?, ?, ?, ?)');
    expect(() => insert.run('a', 'cards-reset', 'deck', 3, '{}', T)).not.toThrow();
    expect(() => insert.run('b', 'task-skip', 't', 1, '{}', T)).not.toThrow();
    expect(() => insert.run('c', 'something-else', 't', 0, '{}', T)).toThrow();
    const indexes = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'structure_revisions' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map((r) => r.name);
    expect(indexes).toEqual(['idx_structure_revisions_entity']);
    close();
  });

  it('adds the deck flag as a boolean that defaults to a plain collection', () => {
    const { db, close } = openReady();
    db.prepare('INSERT INTO collections(id, name, created_at, updated_at) VALUES(?, ?, ?, ?)').run('c1', 'Plain', T, T);
    db.prepare('INSERT INTO collections(id, name, is_deck, created_at, updated_at) VALUES(?, ?, 1, ?, ?)').run('c2', 'Deck', T, T);
    expect(db.prepare('SELECT id, is_deck FROM collections ORDER BY id').all()).toEqual([{ id: 'c1', is_deck: 0 }, { id: 'c2', is_deck: 1 }]);
    expect(() => db.prepare("UPDATE collections SET is_deck = 2 WHERE id = 'c1'").run()).toThrow();
    close();
  });

  it('creates card_state: one row per (item, ordinal), a unique card key, bounded kind, state and ordinal, removed with the item', () => {
    const { db, close } = openReady();
    addCard(db, 'f1');
    addCard(db, 'f2');
    const insert = db.prepare('INSERT INTO card_state(item_id, ordinal, card_key, kind, due, state, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?)');
    insert.run('f1', 0, 'fc_a', 'basic', T, 'new', T);
    insert.run('f1', 1, null, 'reversed', T, 'new', T);
    insert.run('f2', 0, null, 'basic', T, 'new', T); // a null key is not unique-constrained
    expect(() => insert.run('f1', 0, 'fc_x', 'basic', T, 'new', T)).toThrow(); // (item, ordinal) is the key
    expect(() => insert.run('f2', 1, 'fc_a', 'basic', T, 'new', T)).toThrow(); // the card key is unique
    expect(() => insert.run('f2', 99, 'fc_z', 'cloze', T, 'new', T)).toThrow(); // ordinal 0 to 98
    expect(() => insert.run('f2', 2, 'fc_y', 'fancy', T, 'new', T)).toThrow(); // not a kind
    expect(() => insert.run('f2', 3, 'fc_w', 'basic', T, 'lost', T)).toThrow(); // not a state
    expect(() => insert.run('nope', 0, 'fc_v', 'basic', T, 'new', T)).toThrow(); // no such item (a vault id has no items row)
    expect(db.prepare('SELECT revision, stability, reps FROM card_state WHERE item_id = ? AND ordinal = 0').get('f1')).toEqual({ revision: 1, stability: 0, reps: 0 });
    const plan = (sql: string, ...args: string[]): string[] => (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as Array<{ detail: string }>).map((r) => r.detail);
    expect(plan("SELECT item_id FROM card_state WHERE state = 'review' AND due <= ?", T).some((d) => d.includes('idx_card_state_due'))).toBe(true);
    expect(plan('SELECT item_id FROM card_state WHERE card_key = ?', 'fc_a').some((d) => d.includes('idx_card_state_key'))).toBe(true);
    db.prepare("DELETE FROM items WHERE id = 'f1'").run();
    expect(db.prepare('SELECT COUNT(*) AS n FROM card_state').get()).toEqual({ n: 1 });
    close();
  });

  it('creates card_reviews: append-only, a review has a rating and an undo has a target, ids in the replica alphabet, removed with the item', () => {
    const { db, close } = openReady();
    addCard(db, 'f1');
    const review = db.prepare("INSERT INTO card_reviews(id, item_id, ordinal, kind, rating, reviewed_at, duration_ms, state_before, target_id, created_at) VALUES(?, ?, 0, ?, ?, ?, 0, ?, ?, ?)");
    review.run('r1', 'f1', 'review', 3, T, '{"state":"new"}', null, T);
    review.run('u1', 'f1', 'undo', null, T, null, 'r1', T);
    expect(() => review.run('r1', 'f1', 'review', 3, T, null, null, T)).toThrow(); // the id is the key
    expect(() => review.run('r2', 'f1', 'review', 5, T, null, null, T)).toThrow(); // rating 1 to 4
    expect(() => review.run('r3', 'f1', 'review', null, T, null, null, T)).toThrow(); // a review needs a rating
    expect(() => review.run('r4', 'f1', 'review', 3, T, null, 'r1', T)).toThrow(); // a review has no target
    expect(() => review.run('u2', 'f1', 'undo', 3, T, null, 'r1', T)).toThrow(); // an undo has no rating
    expect(() => review.run('u3', 'f1', 'undo', null, T, null, null, T)).toThrow(); // an undo needs a target
    expect(() => review.run('u4', 'f1', 'undo', null, T, '{"state":"new"}', 'r1', T)).toThrow(); // an undo has no state before
    expect(() => review.run('bad:id', 'f1', 'review', 3, T, null, null, T)).toThrow(); // letters, digits, hyphen, underscore
    expect(() => review.run('r5', 'f1', 'review', 3, T, 'not json', null, T)).toThrow();
    expect(() => review.run('r6', 'nope', 'review', 3, T, null, null, T)).toThrow(); // no such item
    expect(() => db.prepare("UPDATE card_reviews SET rating = 4 WHERE id = 'r1'").run()).toThrow(/append-only/);
    expect(db.prepare('SELECT id, kind, rating, revision FROM card_reviews ORDER BY id').all()).toEqual([
      { id: 'r1', kind: 'review', rating: 3, revision: 1 }, { id: 'u1', kind: 'undo', rating: null, revision: 1 },
    ]);
    const plan = (sql: string, ...args: Array<string | number>): string[] => (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as Array<{ detail: string }>).map((r) => r.detail);
    expect(plan('SELECT id FROM card_reviews WHERE item_id = ? AND ordinal = ?', 'f1', 0).some((d) => d.includes('idx_card_reviews_card'))).toBe(true);
    db.prepare("DELETE FROM items WHERE id = 'f1'").run(); // a purge still removes the log (a delete is not an update)
    expect(db.prepare('SELECT COUNT(*) AS n FROM card_reviews').get()).toEqual({ n: 0 });
    close();
  });
});

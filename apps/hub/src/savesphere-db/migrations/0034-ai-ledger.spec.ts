import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checksumOf, getMeta } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { hubPaths } from '../../config/data-dir.js';
import { openSaveSphereDb } from '../open.js';
import { SAVESPHERE_MIGRATIONS } from './index.js';
import { saveSphereMigration0034 } from './0034-ai-ledger.js';

function openReady(migrations = SAVESPHERE_MIGRATIONS, dir = mkdtempSync(path.join(os.tmpdir(), 'ss-0034-'))): { db: Db; close: () => void; dir: string } {
  const opened = openSaveSphereDb(hubPaths(dir), { migrations });
  if (opened.status !== 'ready') throw new Error('expected ready');
  return { db: opened.store.db, close: () => opened.store.close(), dir };
}

describe('savesphere.db migration 0034 ai-ledger', () => {
  it('is registered thirty-fourth, floors the reader at 34 and upgrades a store at version 33 without touching its rows', () => {
    expect(SAVESPHERE_MIGRATIONS[33]).toBe(saveSphereMigration0034);
    expect(saveSphereMigration0034).toMatchObject({ version: 34, name: 'ai-ledger', minReaderVersion: 34 });
    expect(checksumOf(saveSphereMigration0034)).toMatch(/^[0-9a-f]{64}$/);
    const before = openReady(SAVESPHERE_MIGRATIONS.slice(0, 33));
    before.db.prepare("INSERT INTO settings(key, value, updated_at) VALUES('srs', '{}', '2026-12-17T00:00:00.000Z')").run();
    before.close();
    const after = openReady(SAVESPHERE_MIGRATIONS.slice(0, 34), before.dir);
    expect(getMeta(after.db, 'schema_version')).toBe('34');
    expect(after.db.prepare("SELECT key FROM settings WHERE key = 'srs'").all()).toEqual([{ key: 'srs' }]);
    after.close();
    expect(openSaveSphereDb(hubPaths(before.dir), { migrations: SAVESPHERE_MIGRATIONS.slice(0, 33) }).status).toBe('incompatible');
  });

  it('creates ai_disclosures with closed columns only (no free text), a closed egress and outcome shape, and newest-first index', () => {
    const { db, close } = openReady();
    const columns = (db.prepare('PRAGMA table_info(ai_disclosures)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(columns).toEqual(['id', 'at', 'task', 'provider_id', 'model', 'egress', 'bytes', 'input_tokens', 'output_tokens', 'item_count', 'outcome']);
    const insert = db.prepare('INSERT INTO ai_disclosures(at, task, provider_id, model, egress, bytes, input_tokens, output_tokens, item_count, outcome) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    expect(() => insert.run(1, 'summaries', 'p1', 'm', 'local', 10, 2, 3, 1, 'ok')).not.toThrow();
    expect(() => insert.run(2, 'summaries', 'p1', 'm', 'cloud', 0, 0, 0, 2, 'refused:spend-cap')).not.toThrow();
    expect(() => insert.run(3, 'summaries', 'p1', 'm', 'cloud', 0, 0, 0, 2, 'failed:timeout')).not.toThrow();
    expect(() => insert.run(4, 'summaries', 'p1', 'm', 'lan', 0, 0, 0, 0, 'ok')).toThrow(); // not an egress class
    expect(() => insert.run(5, 'summaries', 'p1', 'm', 'local', 0, 0, 0, 0, 'because I said so')).toThrow(); // not a closed outcome
    expect(() => insert.run(6, 'summaries', 'p1', 'm', 'local', -1, 0, 0, 0, 'ok')).toThrow();
    const plan = (db.prepare('EXPLAIN QUERY PLAN SELECT id FROM ai_disclosures ORDER BY at DESC LIMIT 5').all() as Array<{ detail: string }>).map((r) => r.detail);
    expect(plan.some((d) => d.includes('idx_ai_disclosures_at'))).toBe(true);
    close();
  });

  it('creates ai_ledger keyed by a YYYY-MM month with integer micro-USD costs and an index the month sum uses', () => {
    const { db, close } = openReady();
    const insert = db.prepare('INSERT INTO ai_ledger(at, month, task, provider_id, model, input_tokens, output_tokens, cost_micro_usd) VALUES(?, ?, ?, ?, ?, ?, ?, ?)');
    expect(() => insert.run(1, '2026-12', 'summaries', 'p1', 'm', 5, 6, 700)).not.toThrow();
    expect(() => insert.run(2, '2026-13x', 'summaries', 'p1', 'm', 0, 0, 0)).toThrow();
    expect(() => insert.run(3, '2026-1', 'summaries', 'p1', 'm', 0, 0, 0)).toThrow();
    expect(() => insert.run(4, '2026-12', 'summaries', 'p1', 'm', 0, 0, -1)).toThrow();
    expect(db.prepare('SELECT SUM(cost_micro_usd) AS s FROM ai_ledger WHERE month = ?').get('2026-12')).toEqual({ s: 700 });
    const plan = (db.prepare("EXPLAIN QUERY PLAN SELECT SUM(cost_micro_usd) FROM ai_ledger WHERE month = '2026-12'").all() as Array<{ detail: string }>).map((r) => r.detail);
    expect(plan.some((d) => d.includes('idx_ai_ledger_month'))).toBe(true);
    close();
  });
});

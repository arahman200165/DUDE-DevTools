import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPLICA_SQL_DIALECT } from '@dude-devtools/savesphere';
import { createParityKit, replicaSeedStatements, runParityQueries } from '@dude-devtools/savesphere/query-testing';
import { migrateMobileDatabase } from '../storage/migrations';
import type { SqlConnection, SqlDatabase, SqlValue } from '../storage/sql';

/**
 * Query parity on the Android replica schema (32-SS5, Milestone 1011, PD-246): the SAME compiler (the replica dialect) over the Android migrations (schema 6), driven through the async `SqlDatabase`
 * port, must agree with the in-memory evaluator on every page of 240 seeded random queries, with computed properties materialized and through the candidate-scan plan.
 */

class NodeSql implements SqlDatabase {
  readonly db = new DatabaseSync(':memory:');
  private queue = Promise.resolve();
  async exec(sql: string): Promise<void> { this.db.exec(sql); }
  async run(sql: string, ...values: SqlValue[]): Promise<void> { this.db.prepare(sql).run(...values); }
  async all<T>(sql: string, ...values: SqlValue[]): Promise<T[]> { return this.db.prepare(sql).all(...values) as T[]; }
  async first<T>(sql: string, ...values: SqlValue[]): Promise<T | null> { return (this.db.prepare(sql).get(...values) as T | undefined) ?? null; }
  async exclusive<T>(work: (tx: SqlConnection) => Promise<T>): Promise<T> {
    const previous = this.queue; let release!: () => void; this.queue = new Promise((resolve) => { release = resolve; }); await previous;
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = await work(this); this.db.exec('COMMIT'); return result; } catch (error) { this.db.exec('ROLLBACK'); throw error; } finally { release(); }
  }
  async close(): Promise<void> { this.db.close(); }
}

const kit = createParityKit(20261215, 150);
const sql = new NodeSql();

beforeAll(async () => {
  await migrateMobileDatabase(sql);
  sql.db.exec('BEGIN');
  for (const statement of replicaSeedStatements(kit.plan)) sql.db.prepare(statement.sql).run(...statement.params);
  sql.db.exec('COMMIT');
}, 60_000);
afterAll(async () => { await sql.close(); });

const store = () => ({ dialect: REPLICA_SQL_DIALECT, itemKey: 'item_id', all: (text: string, params: ReadonlyArray<string | number>) => sql.all<Record<string, unknown>>(text, ...(params as SqlValue[])) });

describe('Android replica query parity', () => {
  it('agrees with the evaluator over 120 queries with computed properties materialized', async () => {
    const result = await runParityQueries(kit, store(), { count: 120, materialize: true });
    expect(result.mismatch).toBeNull();
    expect(result.stats.nonEmpty).toBeGreaterThan(100);
  });

  it('agrees through the candidate-scan plan with computed properties unmaterialized', async () => {
    kit.reseed(98);
    const result = await runParityQueries(kit, store(), { count: 120, materialize: false });
    expect(result.mismatch).toBeNull();
    expect(result.stats.scan).toBeGreaterThan(40);
  });
});

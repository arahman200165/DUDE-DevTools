import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPLICA_SQL_DIALECT } from '@dude-devtools/savesphere';
import { createParityKit, replicaSeedStatements, runParityQueries } from '@dude-devtools/savesphere/query-testing';
import type { Db } from '@dude-devtools/sqlite-store';
import { openReplicaDatabase } from './replica-db.js';

/**
 * Query parity on the Device Agent replica schema (32-SS5, Milestone 1011, PD-246): the SAME compiler (the replica dialect) over the replica's own migrations (version 5) must agree with the in-memory
 * evaluator on every page of 240 seeded random queries, both with computed properties materialized and through the candidate-scan plan. The larger Hub spec (`apps/hub/.../query-parity.spec.ts`) is the
 * main proof; this one pins the replica column names (`item_id`, `item_collections`, `item_tags(name)`, `passages`) and the replica FTS tables.
 */

let db: Db;
const kit = createParityKit(20261214, 150);

beforeAll(() => {
  const opened = openReplicaDatabase(':memory:');
  if (opened.status !== 'ready') throw new Error(opened.message);
  db = opened.db;
  db.exec('BEGIN');
  for (const statement of replicaSeedStatements(kit.plan)) db.prepare(statement.sql).run(...statement.params);
  db.exec('COMMIT');
}, 60_000);
afterAll(() => db?.close());

const store = () => ({ dialect: REPLICA_SQL_DIALECT, itemKey: 'item_id', all: (sql: string, params: ReadonlyArray<string | number>) => db.prepare(sql).all(...params) as Array<Record<string, unknown>> });

describe('replica query parity (Device Agent schema)', () => {
  it('agrees with the evaluator over 120 queries with computed properties materialized', async () => {
    const result = await runParityQueries(kit, store(), { count: 120, materialize: true });
    expect(result.mismatch).toBeNull();
    expect(result.stats.nonEmpty).toBeGreaterThan(100);
  });

  it('agrees through the candidate-scan plan with computed properties unmaterialized', async () => {
    kit.reseed(99);
    const result = await runParityQueries(kit, store(), { count: 120, materialize: false });
    expect(result.mismatch).toBeNull();
    expect(result.stats.scan).toBeGreaterThan(40);
  });
});

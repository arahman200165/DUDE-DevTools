import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateMobileDatabase } from '../../storage/migrations';
import type { SqlConnection, SqlDatabase, SqlValue } from '../../storage/sql';
import { createMobileReplica } from '../replica';
import { planAlarms } from './alarm-plan';
import { parseNotifyPreferences } from '@dude-devtools/savesphere/notify/model';

class NodeSql implements SqlDatabase {
  readonly db = new DatabaseSync(':memory:');
  private queue = Promise.resolve();
  async exec(sql: string): Promise<void> { this.db.exec(sql); }
  async run(sql: string, ...values: SqlValue[]): Promise<void> { this.db.prepare(sql).run(...values); }
  async all<T>(sql: string, ...values: SqlValue[]): Promise<T[]> { return this.db.prepare(sql).all(...values) as T[]; }
  async first<T>(sql: string, ...values: SqlValue[]): Promise<T | null> { return (this.db.prepare(sql).get(...values) as T | undefined) ?? null; }
  async exclusive<T>(work: (tx: SqlConnection) => Promise<T>): Promise<T> {
    const previous = this.queue; let release!: () => void; this.queue = new Promise(resolve => { release = resolve; }); await previous;
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = await work(this); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; } finally { release(); }
  }
  async close(): Promise<void> { this.db.close(); }
}

const NOW = '2026-12-18T12:00:00.000Z';
const opened: NodeSql[] = [];
afterEach(async () => { for (const db of opened.splice(0)) { try { await db.close(); } catch { /* closed */ } } });

const ITEM = (n: number): string => `0198a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a0${n}`;

async function seed() {
  const db = new NodeSql(); opened.push(db); await migrateMobileDatabase(db);
  const item = (id: string, over: { archived?: number; trashed?: string | null; conflict?: string | null } = {}) => db.run(
    "INSERT INTO items (item_id, type, title, archived, trashed_at, conflict_of, created_at, updated_at) VALUES (?, 'task', 'SECRET-TITLE buy medication', ?, ?, ?, ?, ?)",
    id, over.archived ?? 0, over.trashed ?? null, over.conflict ?? null, NOW, NOW);
  const reminder = (id: string, itemId: string, at: string, state = 'pending', withdrawn = 0, snoozed: string | null = null) => db.run(
    'INSERT INTO reminders (id, item_id, kind, at, state, snoozed_until, updated_at, local, withdrawn) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)', id, itemId, 'due', at, state, snoozed, NOW, withdrawn);
  await item(ITEM(1)); await item(ITEM(2), { trashed: '2026-12-17T00:00:00.000Z' }); await item(ITEM(3), { archived: 1 }); await item(ITEM(4), { conflict: ITEM(1) });
  await reminder('rem:live', ITEM(1), '2026-12-18T13:00:00.000Z');
  await reminder('rem:snoozed', ITEM(1), '2026-12-18T08:00:00.000Z', 'snoozed', 0, '2026-12-18T14:00:00.000Z');
  await reminder('rem:fired', ITEM(1), '2026-12-18T13:00:00.000Z', 'fired');
  await reminder('rem:withdrawn', ITEM(1), '2026-12-18T13:00:00.000Z', 'pending', 1);
  await reminder('rem:trashed', ITEM(2), '2026-12-18T13:00:00.000Z');
  await reminder('rem:archived', ITEM(3), '2026-12-18T13:00:00.000Z');
  await reminder('rem:conflict', ITEM(4), '2026-12-18T13:00:00.000Z');
  await reminder('rem:orphan', ITEM(9), '2026-12-18T13:00:00.000Z');
  return createMobileReplica({ db, now: () => new Date(NOW), newId: () => 'unused' });
}

describe('armableReminders (the local read the alarms are planned from)', () => {
  it('lists only pending and snoozed reminders of live, unarchived, unconflicted items, and no row of an orphaned, trashed or vault item', async () => {
    const replica = await seed();
    const rows = await replica.structureReads.armableReminders();
    expect(rows.map(r => r.id)).toEqual(['rem:snoozed', 'rem:live']);
    expect(rows.every(r => r.trashedAt === null && !r.archived && r.conflictOf === null)).toBe(true);
  });

  it('carries ids, kinds, instants and flags only: no title or text reaches the alarm layer', async () => {
    const replica = await seed();
    const text = JSON.stringify(await replica.structureReads.armableReminders());
    expect(text).not.toContain('SECRET-TITLE');
    expect(text).not.toContain('medication');
  });

  it('lists open due tasks and reviewed cards of live items only, as ids and instants (the task and card alarms)', async () => {
    const replica = await seed();
    const db = opened.at(-1)!;
    for (const n of [1, 2, 3, 4]) await db.run("INSERT INTO item_properties (item_id, property_id, value_date, updated_at) VALUES (?, 'builtin:task:due', '2026-12-19', ?)", ITEM(n), NOW);
    const due = await replica.structureReads.armableDue();
    expect(due.tasks).toEqual([{ itemId: ITEM(1), due: '2026-12-19' }]);
    expect(due.cards).toEqual([]);
  });

  it('plans from the real rows: the snooze end is the instant, and nothing but ids and instants is armed', async () => {
    const replica = await seed();
    const plan = planAlarms({ reminders: await replica.structureReads.armableReminders(), prefs: parseNotifyPreferences(null), now: NOW, tz: 'UTC' });
    expect(plan.arm).toEqual([{ id: 'rem:live', at: '2026-12-18T13:00:00.000Z' }, { id: 'rem:snoozed', at: '2026-12-18T14:00:00.000Z' }]);
    expect(Object.keys(plan.arm[0]!).sort()).toEqual(['at', 'id']);
    expect(plan.dueIds).toEqual([]);
  });
});

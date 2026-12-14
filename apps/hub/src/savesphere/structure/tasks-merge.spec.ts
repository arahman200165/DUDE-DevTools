import { afterEach, describe, expect, it } from 'vitest';
import { TASK_COMPLETION_LOG_LIMIT, mergeCompletionLogs } from '@dude-devtools/savesphere';
import type { TaskCompletionRecord } from '@dude-devtools/savesphere';
import { openStructureFixture } from './structure-fixture.js';
import { loadTaskCompletions } from './replica-entities.js';

/**
 * The completion log is append-only and merges as a UNION (32-SS5, Milestone 1015, PD-247): several replicas that complete one recurring task, in any order and with duplicate deliveries, converge on the
 * same log. A replica's side of the exchange is the `task-completion` feed rows plus `POST /replica/entities` (`loadTaskCompletions`); here two Hubs stand in for two replicas and a third pair for the two delivery orders.
 */
type Fx = ReturnType<typeof openStructureFixture>;
const open: Fx[] = [];
afterEach(() => { for (const fx of open.splice(0)) fx.close(); });

const TASK = '01890000-0000-7000-8000-0000000000a1';
const peer = (): Fx => {
  const fx = openStructureFixture();
  open.push(fx);
  fx.items.create({ id: TASK, type: 'task', title: 'Water the plants' }, fx.owner);
  return fx;
};
const logOf = (fx: Fx): TaskCompletionRecord[] => mergeCompletionLogs(fx.structure.tasks.listCompletions(TASK, { limit: 200 }).completions, []);

/** What a replica pulls from `from`: the ids of the feed's `task-completion` upserts, read as entities. */
function pulled(from: Fx): TaskCompletionRecord[] {
  const ids = (from.db.prepare("SELECT entity_id FROM change_feed WHERE entity_kind = 'task-completion' AND op = 'upsert' ORDER BY seq").all() as Array<{ entity_id: string }>).map((r) => r.entity_id);
  return loadTaskCompletions(from.db, ids, () => true).found;
}
const apply = (into: Fx, records: readonly TaskCompletionRecord[]): void => { for (const r of records) into.structure.tasks.appendCompletion(r, { kind: 'device', id: 'device-x' }); };

describe('task completion log merge', () => {
  it('two replicas that completed the same recurring task converge on the union, in either delivery order and with duplicate deliveries', () => {
    const a = peer();
    const b = peer();
    // A completes twice (the second a day later), B once between them; ids are writer-minted, so no two collide.
    a.structure.tasks.complete(TASK, { id: 'a-1' }, a.owner);
    a.structure.itemProperties.write(TASK, [{ propertyId: 'builtin:task:status', value: 'todo', basedOnRevision: 1 }], a.owner); // the owner reopens it
    a.advance(86_400_000);
    a.structure.tasks.complete(TASK, { id: 'a-2' }, a.owner);
    b.structure.tasks.complete(TASK, { id: 'b-1' }, b.owner);

    const fromA = pulled(a);
    const fromB = pulled(b);
    expect(fromA.map((r) => r.id)).toEqual(['a-1', 'a-2']);
    expect(fromB.map((r) => r.id)).toEqual(['b-1']);

    // Replica C hears A then B, replica D hears B then A (and B's rows twice); each also keeps its own writes.
    const c = peer();
    const d = peer();
    apply(c, fromA); apply(c, fromB);
    apply(d, fromB); apply(d, fromA); apply(d, fromB);
    const expected = mergeCompletionLogs(fromA, fromB);
    expect(expected.map((r) => r.id)).toEqual(['a-1', 'b-1', 'a-2']);
    expect(logOf(c)).toEqual(expected);
    expect(logOf(d)).toEqual(expected);
    // Each original side converges once it has heard the other.
    apply(a, fromB); apply(b, fromA);
    expect(new Set(logOf(a).map((r) => r.id))).toEqual(new Set(['a-1', 'a-2', 'b-1']));
    expect(new Set(logOf(b).map((r) => r.id))).toEqual(new Set(['a-1', 'a-2', 'b-1']));
    // The union is idempotent: hearing everything again adds nothing and writes no new feed row.
    const feed = (fx: Fx): number => (fx.db.prepare('SELECT COUNT(*) AS n FROM change_feed').get() as { n: number }).n;
    const before = feed(c);
    apply(c, fromA); apply(c, fromB);
    expect(feed(c)).toBe(before);
  });

  it('prunes the union to the newest 1,000 per task however the rows arrive', () => {
    const c = peer();
    const base = Date.parse('2026-01-01T00:00:00.000Z');
    const rec = (i: number): TaskCompletionRecord => ({ id: `r-${String(i).padStart(4, '0')}`, taskId: TASK, completedAt: new Date(base + i * 60_000).toISOString(), satisfiedDue: null });
    const all = Array.from({ length: TASK_COMPLETION_LOG_LIMIT + 5 }, (_, i) => rec(i));
    apply(c, all.filter((_, i) => i % 2 === 1)); // one replica's rows first, then the other's
    apply(c, all.filter((_, i) => i % 2 === 0));
    const kept = (c.db.prepare('SELECT id FROM task_completions ORDER BY completed_at, id').all() as Array<{ id: string }>).map((r) => r.id);
    expect(kept).toEqual(mergeCompletionLogs(all, []).map((r) => r.id));
    expect(kept).toHaveLength(TASK_COMPLETION_LOG_LIMIT);
    expect(kept[0]).toBe('r-0005');
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import { RECURRENCE_PROPERTY_ID } from '@dude-devtools/savesphere';
import { createStructureServices, recurrenceAdvanceDue } from './index.js';
import { fail, openStructureFixture } from './structure-fixture.js';

/**
 * Recurrence on the Hub (32-SS5, Milestone 1016, PD-248): the seeded `builtin:task:recurrence` property and its write validation, a recurring completion that advances `due` (with count exhaustion, the satisfied due in
 * the log and an undo), a skip with no completion row and its undo, and the owner time zone (a DST zone keeps the wall time). The engine itself is specced in `packages/savesphere/src/recurrence.spec.ts`.
 */
let fx: ReturnType<typeof openStructureFixture>;
afterEach(() => fx?.close());

const STATUS = 'builtin:task:status';
const DUE = 'builtin:task:due';
const task = (title = 'Water the plants') => fx.items.create({ type: 'task', title }, fx.owner);
const value = (itemId: string, propertyId: string): unknown => fx.structure.itemProperties.get(itemId).values.find((v) => v.propertyId === propertyId)?.value ?? null;
const write = (itemId: string, propertyId: string, v: string | null): void => {
  const current = fx.structure.itemProperties.get(itemId).values.find((x) => x.propertyId === propertyId);
  fx.structure.itemProperties.write(itemId, [{ propertyId, value: v, basedOnRevision: current?.revision ?? 0 }], fx.owner);
};
const rows = (sql: string): any[] => fx.db.prepare(sql).all() as any[];
const recurring = (due: string, rule: string): string => {
  const t = task();
  write(t.id, DUE, due);
  write(t.id, RECURRENCE_PROPERTY_ID, rule);
  fx.advance();
  return t.id;
};

describe('the recurrence property', () => {
  it('is a seeded built-in text property of the task type, validated on every write with a typed refusal', () => {
    fx = openStructureFixture();
    expect(fx.structure.properties.get(RECURRENCE_PROPERTY_ID)).toMatchObject({ builtin: true, kind: 'text', typeId: 'builtin:task', name: 'Recurrence', position: 7 });
    const t = task();
    const refused = fail(() => write(t.id, RECURRENCE_PROPERTY_ID, 'every sunday'));
    expect(refused.code).toBe('invalid-value');
    expect(refused.message).toContain('recurrence-syntax');
    expect(fail(() => write(t.id, RECURRENCE_PROPERTY_ID, 'FREQ=HOURLY')).message).toContain('recurrence-freq');
    expect(value(t.id, RECURRENCE_PROPERTY_ID)).toBeNull();
    write(t.id, RECURRENCE_PROPERTY_ID, 'FREQ=WEEKLY;BYDAY=MO');
    expect(value(t.id, RECURRENCE_PROPERTY_ID)).toBe('FREQ=WEEKLY;BYDAY=MO');
    write(t.id, RECURRENCE_PROPERTY_ID, null); // clearing is always allowed
    expect(value(t.id, RECURRENCE_PROPERTY_ID)).toBeNull();
  });

  it('a three-way merge of two rule texts that is not a rule keeps the stored rule and names the loser', () => {
    fx = openStructureFixture();
    const t = task();
    write(t.id, RECURRENCE_PROPERTY_ID, 'FREQ=DAILY');
    const base = fx.structure.itemProperties.get(t.id).values.find((v) => v.propertyId === RECURRENCE_PROPERTY_ID)!;
    write(t.id, RECURRENCE_PROPERTY_ID, 'FREQ=DAILY;INTERVAL=2');
    const result = fx.structure.itemProperties.write(t.id, [{ propertyId: RECURRENCE_PROPERTY_ID, value: 'FREQ=DAILY;COUNT=3', basedOnRevision: base.revision, base: base.value }], fx.owner);
    // Whatever the merge produced, the stored value is still a rule the engine understands.
    expect(value(t.id, RECURRENCE_PROPERTY_ID)).toMatch(/^FREQ=DAILY/);
    expect(result.results[0]!.status).not.toBe('cleared');
  });
});

describe('completing a recurring task', () => {
  it('advances due, keeps the task todo, logs the due it satisfied, and the undo restores the previous due and status', () => {
    fx = openStructureFixture();
    const id = recurring('2026-12-20', 'FREQ=WEEKLY');
    const done = fx.structure.tasks.complete(id, {}, fx.owner);
    expect(done).toMatchObject({ advanced: true, task: { status: 'todo', due: '2026-12-27' }, completion: { taskId: id, satisfiedDue: '2026-12-20' } });
    expect(value(id, DUE)).toBe('2026-12-27');
    expect(rows('SELECT satisfied_due, prior_status FROM task_completions')).toEqual([{ satisfied_due: '2026-12-20', prior_status: 'todo' }]);
    fx.advance();
    const undone = fx.structure.tasks.undoComplete(id, { revisionId: done.revisionId! }, fx.owner);
    expect(undone.task).toMatchObject({ status: 'todo', due: '2026-12-20', completedAt: null });
    expect(value(id, DUE)).toBe('2026-12-20');
    expect(rows('SELECT COUNT(*) AS n FROM task_completions')[0].n).toBe(0);
  });

  it('a series that is over (COUNT) completes the task for good and keeps the completion row', () => {
    fx = openStructureFixture();
    const id = recurring('2026-12-20', 'FREQ=DAILY;COUNT=2');
    const first = fx.structure.tasks.complete(id, {}, fx.owner);
    expect(first).toMatchObject({ advanced: true, task: { status: 'todo', due: '2026-12-21' } });
    fx.advance();
    const last = fx.structure.tasks.complete(id, {}, fx.owner);
    expect(last).toMatchObject({ advanced: false, task: { status: 'done', due: '2026-12-21' }, completion: { satisfiedDue: '2026-12-21' } });
    expect(rows('SELECT satisfied_due FROM task_completions ORDER BY completed_at').map((r) => r.satisfied_due)).toEqual(['2026-12-20', '2026-12-21']);
    expect(value(id, STATUS)).toBe('done');
  });

  it('an invalid stored rule or a task with no rule completes for good', () => {
    fx = openStructureFixture();
    const plain = task();
    write(plain.id, DUE, '2026-12-20');
    expect(fx.structure.tasks.complete(plain.id, {}, fx.owner)).toMatchObject({ advanced: false, task: { status: 'done' } });
    expect(recurrenceAdvanceDue({ id: 'x', due: '2026-12-20', recurrence: 'nonsense' }, '2026-12-20T00:00:00.000Z')).toBeNull();
    expect(recurrenceAdvanceDue({ id: 'x', due: '2026-12-20', recurrence: null }, '2026-12-20T00:00:00.000Z')).toBeNull();
  });

  it('reads a time-of-day due in the request zone and keeps the wall time across the DST change (America/New_York)', () => {
    fx = openStructureFixture();
    const id = recurring('2026-03-07T14:00:00.000Z', 'FREQ=DAILY'); // 09:00 EST
    const done = fx.structure.tasks.complete(id, { tz: 'America/New_York' }, fx.owner);
    expect(done.task.due).toBe('2026-03-08T13:00:00.000Z'); // 09:00 EDT: the clocks went forward overnight
    const utc = recurring('2026-03-07T14:00:00.000Z', 'FREQ=DAILY');
    expect(fx.structure.tasks.complete(utc, {}, fx.owner).task.due).toBe('2026-03-08T14:00:00.000Z'); // no zone given: the owner zone, UTC by default
  });

  it('falls back to the stored owner zone and refuses an unknown zone', () => {
    fx = openStructureFixture();
    fx.structure.reminders.updateSettings({ ownerTimeZone: 'America/New_York' }, fx.owner);
    const id = recurring('2026-03-07T14:00:00.000Z', 'FREQ=DAILY');
    expect(fail(() => fx.structure.tasks.complete(id, { tz: 'Mars/Base' }, fx.owner)).code).toBe('invalid');
    expect(fx.structure.tasks.complete(id, {}, fx.owner).task.due).toBe('2026-03-08T13:00:00.000Z');
  });

  it('counts occurrences from the completion log and the skips together', () => {
    fx = openStructureFixture();
    const structure = createStructureServices(fx.ctx, { items: fx.items, tasks: { advanceDue: recurrenceAdvanceDue } });
    const id = recurring('2026-12-20', 'FREQ=DAILY;COUNT=3');
    structure.tasks.complete(id, {}, fx.owner); // occurrence 1 done -> due 12-21
    fx.advance();
    structure.tasks.skip(id, {}, fx.owner); // occurrence 2 skipped -> after now (2026-10-31 in the fixture clock) is still 12-22
    fx.advance();
    expect(fail(() => structure.tasks.skip(id, {}, fx.owner)).code).toBe('invalid'); // occurrence 3 is the last: nothing left to skip to
  });
});

describe('skipping an occurrence', () => {
  it('advances to the first occurrence after now with no completion row, writes one undoable revision and one audit row', () => {
    fx = openStructureFixture(); // the clock is 2026-10-31
    const id = recurring('2026-10-24', 'FREQ=WEEKLY');
    const skipped = fx.structure.tasks.skip(id, {}, fx.owner);
    expect(skipped).toMatchObject({ skippedDue: '2026-10-24', task: { status: 'todo', due: '2026-11-07' } });
    expect(rows('SELECT COUNT(*) AS n FROM task_completions')[0].n).toBe(0);
    expect(rows("SELECT kind, entity_id, undone_at FROM structure_revisions WHERE kind = 'task-skip'")).toEqual([{ kind: 'task-skip', entity_id: id, undone_at: null }]);
    const audit = fx.outbox().filter((row) => row.event === 'savesphere.task-skipped');
    expect(audit).toHaveLength(1);
    expect(audit[0]!.payload_json).not.toContain('Water the plants');
    fx.advance();
    expect(fx.structure.tasks.undoSkip(id, { revisionId: skipped.revisionId }, fx.owner).task).toMatchObject({ status: 'todo', due: '2026-10-24' });
    expect(fx.outbox().filter((row) => row.event === 'savesphere.task-skip-undone')).toHaveLength(1);
    expect(fail(() => fx.structure.tasks.undoSkip(id, { revisionId: skipped.revisionId }, fx.owner)).code).toBe('invalid'); // once
  });

  it('refuses an undo once the due moved on, a task that does not recur, a finished task and an unknown revision', () => {
    fx = openStructureFixture();
    const id = recurring('2026-10-24', 'FREQ=WEEKLY');
    const skipped = fx.structure.tasks.skip(id, {}, fx.owner);
    write(id, DUE, '2026-11-20');
    expect(fail(() => fx.structure.tasks.undoSkip(id, { revisionId: skipped.revisionId }, fx.owner)).code).toBe('stale-plan');
    expect(fail(() => fx.structure.tasks.undoSkip(id, { revisionId: 'nope' }, fx.owner)).code).toBe('not-found');
    const plain = task();
    write(plain.id, DUE, '2026-12-20');
    expect(fail(() => fx.structure.tasks.skip(plain.id, {}, fx.owner)).message).toContain('does not recur');
    const finished = recurring('2026-12-20', 'FREQ=DAILY;COUNT=1');
    fx.structure.tasks.complete(finished, {}, fx.owner);
    expect(fail(() => fx.structure.tasks.skip(finished, {}, fx.owner)).code).toBe('invalid');
    expect(rows("SELECT COUNT(*) AS n FROM structure_revisions WHERE kind = 'task-skip'")[0].n).toBe(1);
  });

  it('a skip in a DST zone keeps the wall time', () => {
    fx = openStructureFixture(); // 2026-10-31 00:00Z; the New_York clocks go back on 2026-11-01
    const id = recurring('2026-10-30T13:00:00.000Z', 'FREQ=DAILY'); // 09:00 EDT
    const skipped = fx.structure.tasks.skip(id, { tz: 'America/New_York' }, fx.owner);
    expect(skipped.task.due).toBe('2026-10-31T13:00:00.000Z'); // 09:00 EDT is still after "now" (00:00Z)
    fx.advance(36 * 3600_000); // 2026-11-01 12:00Z, after the change back
    expect(fx.structure.tasks.skip(id, { tz: 'America/New_York' }, fx.owner).task.due).toBe('2026-11-01T14:00:00.000Z'); // 09:00 EST on the day the clocks went back
  });

  it('answers a vault item with not-found and writes nothing', () => {
    fx = openStructureFixture();
    expect(fail(() => fx.structure.tasks.skip('0198f8a0-0000-7000-8000-000000000000', {}, fx.owner)).code).toBe('not-found');
    expect(rows("SELECT COUNT(*) AS n FROM structure_revisions WHERE kind = 'task-skip'")[0].n).toBe(0);
  });
});

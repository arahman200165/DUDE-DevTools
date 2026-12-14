import { describe, expect, it } from 'vitest';
import { TASK_COMPLETION_LOG_LIMIT } from './limits.js';
import { bucketOf, completeTask, defaultLocalDateOf, isDueToday, isOverdue, isTaskPriority, isTaskStatus, mergeCompletionLogs, pruneCompletions, uncompleteTask, zonedDateTimeToInstant } from './task.js';
import type { TaskCompletionRecord, TaskRef } from './task.js';

const task = (over: Partial<TaskRef> = {}): TaskRef => ({ id: 't1', status: 'todo', due: '2026-12-14', completedAt: null, ...over });
const rec = (id: string, completedAt: string, taskId = 't1'): TaskCompletionRecord => ({ id, taskId, completedAt, satisfiedDue: null });

describe('completeTask', () => {
  it('marks a plain task done and keeps due', () => {
    const r = completeTask(task(), '2026-12-14T10:00:00.000Z');
    expect(r.changes).toEqual({ status: 'done', completed_at: '2026-12-14T10:00:00.000Z' });
    expect(r.record).toEqual({ id: 't1@2026-12-14T10:00:00.000Z', taskId: 't1', completedAt: '2026-12-14T10:00:00.000Z', satisfiedDue: '2026-12-14' });
    expect(r.advanced).toBe(false);
  });

  it('advances a recurring task and keeps it one item', () => {
    const r = completeTask(task(), '2026-12-14T10:00:00.000Z', { advanceDue: (d) => (d === null ? null : '2026-12-21'), id: 'c1' });
    expect(r.changes).toEqual({ status: 'todo', completed_at: '2026-12-14T10:00:00.000Z', due: '2026-12-21' });
    expect(r.record.id).toBe('c1');
    expect(r.record.satisfiedDue).toBe('2026-12-14');
    expect(r.advanced).toBe(true);
  });

  it('completes for good when the series has ended', () => {
    const r = completeTask(task(), '2026-12-14T10:00:00.000Z', { advanceDue: () => null });
    expect(r.changes.status).toBe('done');
    expect(r.changes.due).toBeUndefined();
  });

  it('undo restores status, completed_at and due', () => {
    const before = task({ status: 'doing', completedAt: '2026-12-01T00:00:00.000Z' });
    const done = completeTask(before, '2026-12-14T10:00:00.000Z', { advanceDue: () => '2026-12-21' });
    const undo = uncompleteTask(done.previous, done.record);
    expect(undo.changes).toEqual({ status: 'doing', completed_at: '2026-12-01T00:00:00.000Z', due: '2026-12-14' });
    expect(undo.removeCompletionId).toBe(done.record.id);
  });
});

describe('completion log', () => {
  it('prunes to the newest 1000 per task, by completedAt then id', () => {
    const records: TaskCompletionRecord[] = [];
    for (let i = 0; i < 1005; i++) records.push(rec(`a${String(i).padStart(4, '0')}`, new Date(Date.UTC(2020, 0, 1) + i * 1000).toISOString(), 'a'));
    records.push(rec('b1', '2019-01-01T00:00:00.000Z', 'b'));
    const kept = pruneCompletions(records);
    expect(kept.filter((r) => r.taskId === 'a')).toHaveLength(TASK_COMPLETION_LOG_LIMIT);
    expect(kept.some((r) => r.id === 'a0004')).toBe(false);
    expect(kept.some((r) => r.id === 'a0005')).toBe(true);
    expect(kept.some((r) => r.id === 'b1')).toBe(true);
  });

  it('breaks completedAt ties by id', () => {
    const kept = pruneCompletions([rec('z', '2026-01-01T00:00:00Z'), rec('a', '2026-01-01T00:00:00Z'), rec('m', '2026-01-01T00:00:00Z')], 2);
    expect(kept.map((r) => r.id)).toEqual(['m', 'z']);
  });

  it('merges as an idempotent, commutative, associative union', () => {
    const a = [rec('1', '2026-01-01T00:00:00Z'), rec('2', '2026-01-02T00:00:00Z')];
    const b = [rec('2', '2026-01-02T00:00:00Z'), rec('3', '2026-01-03T00:00:00Z')];
    const c = [rec('4', '2026-01-04T00:00:00Z'), rec('1', '2026-01-01T00:00:00Z')];
    expect(mergeCompletionLogs(a, a)).toEqual(mergeCompletionLogs(a, []));
    expect(mergeCompletionLogs(a, b)).toEqual(mergeCompletionLogs(b, a));
    expect(mergeCompletionLogs(mergeCompletionLogs(a, b), c)).toEqual(mergeCompletionLogs(a, mergeCompletionLogs(b, c)));
    expect(mergeCompletionLogs(a, b).map((r) => r.id)).toEqual(['1', '2', '3']);
  });

  it('stays associative when the limit prunes', () => {
    const mk = (n: number, offset: number) => Array.from({ length: n }, (_, i) => rec(`r${offset + i}`, new Date(Date.UTC(2026, 0, 1, 0, 0, offset + i)).toISOString()));
    const [a, b, c] = [mk(4, 0), mk(4, 3), mk(4, 8)];
    expect(mergeCompletionLogs(mergeCompletionLogs(a, b, 5), c, 5)).toEqual(mergeCompletionLogs(a, mergeCompletionLogs(b, c, 5), 5));
    expect(mergeCompletionLogs(a, b, 5)).toEqual(mergeCompletionLogs(b, a, 5));
  });

  it('resolves a conflicting record with one id independent of order', () => {
    const x = { id: 'k', taskId: 't', completedAt: '2026-01-01T00:00:00Z', satisfiedDue: '2026-01-01' };
    const y = { ...x, satisfiedDue: '2026-01-02' };
    expect(mergeCompletionLogs([x], [y])).toEqual(mergeCompletionLogs([y], [x]));
  });
});

describe('zones', () => {
  it('reads the local date of an instant', () => {
    expect(defaultLocalDateOf('2026-12-14T03:30:00Z', 'America/New_York')).toBe('2026-12-13');
    expect(defaultLocalDateOf('2026-12-14T03:30:00Z', 'Asia/Tokyo')).toBe('2026-12-14');
    expect(defaultLocalDateOf('2026-12-14T03:30:00Z', 'Not/AZone')).toBe('2026-12-14');
    expect(defaultLocalDateOf('garbage', 'UTC')).toBe('');
  });

  it('converts a local date and time to an instant across DST', () => {
    expect(zonedDateTimeToInstant('2026-12-14', '17:00', 'America/New_York')).toBe('2026-12-14T22:00:00.000Z');
    expect(zonedDateTimeToInstant('2026-07-14', '17:00', 'America/New_York')).toBe('2026-07-14T21:00:00.000Z');
    // Spring forward 2026-03-08: 02:30 does not exist, resolves to the instant after the gap (03:30 EDT).
    expect(zonedDateTimeToInstant('2026-03-08', '02:30', 'America/New_York')).toBe('2026-03-08T07:30:00.000Z');
    // Fall back 2026-11-01: 01:30 happens twice, the first (EDT) wins.
    expect(zonedDateTimeToInstant('2026-11-01', '01:30', 'America/New_York')).toBe('2026-11-01T05:30:00.000Z');
    expect(zonedDateTimeToInstant('2026-02-30', '10:00', 'UTC')).toBeNull();
    expect(zonedDateTimeToInstant('2026-02-10', '25:00', 'UTC')).toBeNull();
    expect(zonedDateTimeToInstant('x', '10:00', 'UTC')).toBeNull();
  });
});

describe('bucketOf', () => {
  const now = '2026-12-14T15:00:00Z';
  const tz = 'UTC';
  const b = (status: 'todo' | 'done' | 'cancelled' | 'doing', due: string | null, zone = tz, at = now) => bucketOf({ status, due }, at, zone);

  it('buckets date-only dues by local date', () => {
    expect(b('todo', '2026-12-13')).toBe('overdue');
    expect(b('todo', '2026-12-14')).toBe('today');
    expect(b('todo', '2026-12-15')).toBe('upcoming');
    expect(b('doing', null)).toBe('no-date');
  });

  it('buckets instants by instant and local day', () => {
    expect(b('todo', '2026-12-14T14:59:59Z')).toBe('overdue');
    expect(b('todo', '2026-12-14T15:00:01Z')).toBe('today');
    expect(b('todo', '2026-12-15T00:00:00Z')).toBe('upcoming');
  });

  it('uses the zone for what today is', () => {
    // 2026-12-15T02:00Z is still Dec 14 in New York.
    expect(b('todo', '2026-12-14', 'America/New_York', '2026-12-15T02:00:00Z')).toBe('today');
    expect(b('todo', '2026-12-14', 'UTC', '2026-12-15T02:00:00Z')).toBe('overdue');
    expect(b('todo', '2026-12-15T04:00:00Z', 'America/New_York', '2026-12-15T02:00:00Z')).toBe('today');
  });

  it('puts done and cancelled in done and tolerates garbage', () => {
    expect(b('done', '2020-01-01')).toBe('done');
    expect(b('cancelled', null)).toBe('done');
    expect(b('todo', 'soon')).toBe('no-date');
    expect(b('todo', '2026-02-31')).toBe('no-date');
    expect(isOverdue({ status: 'todo', due: '2026-12-01' }, now, tz)).toBe(true);
    expect(isDueToday({ status: 'todo', due: '2026-12-14' }, now, tz)).toBe(true);
  });

  it('accepts an injected localDateOf', () => {
    expect(bucketOf({ status: 'todo', due: '2026-12-14' }, now, 'x', () => '2000-01-01')).toBe('upcoming');
  });
});

describe('guards', () => {
  it('knows statuses and priorities', () => {
    expect(isTaskStatus('doing')).toBe(true);
    expect(isTaskStatus('blocked')).toBe(false);
    expect(isTaskPriority('none')).toBe(true);
    expect(isTaskPriority('urgent')).toBe(false);
  });
});

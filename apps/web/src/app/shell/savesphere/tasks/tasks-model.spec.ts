import { describe, expect, it } from 'vitest';
import {
  BUILTIN_PROPERTY_DEFS, evaluateQuery, validateQuery, type AgendaBucket, type QueryItem, type QueryPropertyDef, type SavesphereQuery,
} from '@dude-devtools/savesphere';
import type { SaveSphereQueryRow } from '@dude-devtools/contracts/hub';
import { item } from '../../../core/savesphere/testing/fake-savesphere-port';
import {
  AGENDA_BUCKETS, AGENDA_PAGE_SIZE, PROP_COMPLETED_AT, PROP_DUE, PROP_PRIORITY, PROP_STATUS, PROP_RECURRENCE, agendaQuery, completionMessage, convertPlan, convertRefusal, dueFromInputs, formatDue,
  highlightSegments, inputsFromDue, isTaskOverdue, nextBucket, nextRowIndex, noteTasksQuery, quickAddPreview, softLimitBanner, taskOfRow,
} from './tasks-model';

// Friday 2026-12-11 12:00 in New York is 17:00Z; the local date is the 11th in New York and in UTC.
const NOW = '2026-12-11T17:00:00.000Z';
const NY = 'America/New_York';
const defs: QueryPropertyDef[] = BUILTIN_PROPERTY_DEFS.map((def) => ({ id: def.id, kind: def.kind, config: def.config }));
const context = { now: NOW, tz: NY };

describe('agenda bucket queries', () => {
  it('every bucket is a valid PD-246 query over the built-in task properties, paged at 50', () => {
    for (const bucket of AGENDA_BUCKETS) {
      const validation = validateQuery(agendaQuery(bucket.id, '2026-12-11', 'UTC'), defs);
      expect(validation.ok, `${bucket.id}: ${JSON.stringify(validation.ok ? '' : validation.issues)}`).toBe(true);
      expect(agendaQuery(bucket.id, '2026-12-11', 'UTC').pageSize).toBe(AGENDA_PAGE_SIZE);
    }
  });

  it('a note-tasks query is valid and a cursor is carried through', () => {
    expect(validateQuery(noteTasksQuery('019a0000-0000-7000-8000-000000000001'), defs).ok).toBe(true);
    expect(agendaQuery('today', '2026-12-11', 'UTC', 'abc').cursor).toBe('abc');
  });

  /** The evaluator is the parity oracle of the Hub's SQL, so running the bucket queries over a few tasks proves which bucket each lands in. */
  it('puts each task in its bucket when evaluated (an open task with no status is open)', () => {
    const tasks: Array<{ id: string; status?: string; due?: string; done?: string }> = [
      { id: 'late', status: 'todo', due: '2026-12-10' },
      { id: 'now', status: 'doing', due: '2026-12-11' },
      { id: 'nostatus', due: '2026-12-11T22:00:00.000Z' },
      { id: 'soon', status: 'todo', due: '2026-12-12' },
      { id: 'someday', status: 'todo' },
      { id: 'finished', status: 'done', due: '2026-12-11', done: '2026-12-11T10:00:00.000Z' },
      { id: 'dropped', status: 'cancelled', done: '2026-12-09T10:00:00.000Z' },
    ];
    const stamp = '2026-12-01T00:00:00.000Z';
    const items: QueryItem[] = tasks.map((t) => ({ id: t.id, type: 'task', typeId: null, title: t.id, pinned: false, archived: false, needsReview: false, trashedAt: null, createdAt: stamp, updatedAt: stamp, inboxAt: null, snoozedUntil: null, tags: [], collectionIds: [] }));
    const value = (id: string, propertyId: string): string | undefined => {
      const t = tasks.find((candidate) => candidate.id === id)!;
      return propertyId === PROP_STATUS ? t.status : propertyId === PROP_DUE ? t.due : propertyId === PROP_COMPLETED_AT ? t.done : undefined;
    };
    const idsOf = (bucket: AgendaBucket): string[] => {
      const validation = validateQuery(agendaQuery(bucket, '2026-12-11', 'UTC'), defs);
      if (!validation.ok) throw new Error('invalid');
      const result = evaluateQuery(validation.query as SavesphereQuery, { items, collections: [], links: [], defs, valueOf: value, textScores: () => null }, { now: NOW, computedValue: () => ({ ok: true, value: null }) });
      if (!result.ok) throw new Error('refused');
      return result.rows.map((row) => row.id);
    };
    expect(idsOf('overdue')).toEqual(['late']);
    expect(idsOf('today')).toEqual(['now', 'nostatus']);
    expect(idsOf('upcoming')).toEqual(['soon']);
    expect(idsOf('no-date')).toEqual(['someday']);
    expect(idsOf('done')).toEqual(['finished', 'dropped']);
  });
});

describe('a row as a task', () => {
  const row = (values: SaveSphereQueryRow['values'], title = 'Pay rent'): SaveSphereQueryRow => ({ item: item('t1', { type: 'task', title }), values, computed: {} });

  it('reads status, due, priority and completion, with safe defaults', () => {
    expect(taskOfRow(row({ [PROP_STATUS]: 'doing', [PROP_DUE]: '2026-12-12', [PROP_PRIORITY]: 'high', [PROP_COMPLETED_AT]: '2026-12-11T10:00:00.000Z' }))).toEqual({
      id: 't1', title: 'Pay rent', status: 'doing', due: '2026-12-12', priority: 'high', completedAt: '2026-12-11T10:00:00.000Z', recurrence: null,
    });
    expect(taskOfRow(row({}, '  '))).toMatchObject({ title: 'Untitled task', status: 'todo', due: null, priority: 'none' });
    expect(taskOfRow(row({ [PROP_STATUS]: 'bogus', [PROP_PRIORITY]: 7 }))).toMatchObject({ status: 'todo', priority: 'none' });
  });

  it('marks an open task overdue by the owner zone, an instant by the minute and a date by the day', () => {
    expect(isTaskOverdue({ status: 'todo', due: '2026-12-10' }, NOW, NY)).toBe(true);
    expect(isTaskOverdue({ status: 'todo', due: '2026-12-11' }, NOW, NY)).toBe(false);
    expect(isTaskOverdue({ status: 'todo', due: '2026-12-11T16:00:00.000Z' }, NOW, NY)).toBe(true);
    expect(isTaskOverdue({ status: 'done', due: '2026-12-01' }, NOW, NY)).toBe(false);
  });
});

describe('dates', () => {
  it('words a date relative to the local day and a time in the owner zone', () => {
    expect(formatDue('2026-12-11', NOW, NY)).toBe('Today');
    expect(formatDue('2026-12-12', NOW, NY)).toBe('Tomorrow');
    expect(formatDue('2026-12-10', NOW, NY)).toBe('Yesterday');
    expect(formatDue('2026-12-21', NOW, NY)).toBe('Mon, Dec 21');
    expect(formatDue('2026-12-11T22:00:00.000Z', NOW, NY)).toBe('Today 5:00 PM');
    expect(formatDue(null, NOW, NY)).toBeNull();
  });

  it('round-trips the inline inputs through the stored value', () => {
    expect(dueFromInputs('2026-12-12', '', NY)).toBe('2026-12-12');
    expect(dueFromInputs('2026-12-12', '17:00', NY)).toBe('2026-12-12T22:00:00.000Z');
    expect(dueFromInputs('', '17:00', NY)).toBeNull();
    expect(inputsFromDue('2026-12-12T22:00:00.000Z', NY)).toEqual({ date: '2026-12-12', time: '17:00' });
    expect(inputsFromDue('2026-12-12', NY)).toEqual({ date: '2026-12-12', time: '' });
    expect(inputsFromDue(null, NY)).toEqual({ date: '', time: '' });
  });
});

describe('quick add preview', () => {
  it('shows the cleaned title, the due, the priority and the writes before anything is saved', () => {
    const preview = quickAddPreview('buy milk tomorrow 5pm !high', context);
    expect(preview.title).toBe('buy milk');
    expect(preview.due).toBe('2026-12-12T22:00:00.000Z');
    expect(preview.chips.map((chip) => chip.label)).toEqual(['Due Tomorrow 5:00 PM', 'High priority']);
    expect(preview.writes).toEqual([
      { propertyId: PROP_STATUS, value: 'todo' },
      { propertyId: PROP_DUE, value: '2026-12-12T22:00:00.000Z' },
      { propertyId: PROP_PRIORITY, value: 'high' },
    ]);
    expect(preview.canSave).toBe(true);
    expect(preview.recurrenceNotice).toBeNull();
  });

  it('keeps a date-only due as a date, and a plain title as only a to-do', () => {
    expect(quickAddPreview('call the bank friday', context).due).toBe('2026-12-18');
    expect(quickAddPreview('water the plants', context)).toMatchObject({ title: 'water the plants', due: null, chips: [], writes: [{ propertyId: PROP_STATUS, value: 'todo' }] });
  });

  it('turns a repeat phrase into a chip and a recurrence write (Milestone 1016), anchored to the due date', () => {
    const preview = quickAddPreview('water plants every monday', context);
    expect(preview.recurrencePhrase).not.toBeNull();
    expect(preview.chips.find((chip) => chip.kind === 'recurrence')?.label).toBe('Repeats: every Monday');
    expect(preview.recurrenceNotice).toBeNull();
    expect(preview.recurrence).toBe('FREQ=WEEKLY;BYDAY=MO');
    expect(preview.writes).toContainEqual({ propertyId: PROP_RECURRENCE, value: 'FREQ=WEEKLY;BYDAY=MO' });
    const monthly = quickAddPreview('pay rent monthly friday', context);
    expect(monthly.recurrence).toBe('FREQ=MONTHLY;BYMONTHDAY=18');
    expect(quickAddPreview('stretch every 2 weeks', context).recurrence).toBe('FREQ=WEEKLY;BYDAY=FR;INTERVAL=2');
  });

  it('cannot save an empty line, a line with no title or a line that is too long', () => {
    expect(quickAddPreview('', context)).toMatchObject({ canSave: false, problem: null });
    expect(quickAddPreview('tomorrow 5pm', context)).toMatchObject({ canSave: false });
    expect(quickAddPreview('tomorrow 5pm', context).problem).not.toBeNull();
    expect(quickAddPreview('x'.repeat(501), context)).toMatchObject({ canSave: false });
  });

  it('marks the understood words in an echo of the line that rebuilds it exactly', () => {
    const text = 'buy milk tomorrow 5pm !high';
    const preview = quickAddPreview(text, context);
    const segments = highlightSegments(text, preview.tokens);
    expect(segments.map((segment) => segment.text).join('')).toBe(text);
    expect(segments.filter((segment) => segment.kind !== null).map((segment) => segment.kind)).toContain('priority');
  });
});

describe('convert to task', () => {
  const line = { text: 'Send the invoice tomorrow !low', blockId: 'blk-1', checklist: true, checked: false };

  it('plans the task a checklist line would become, with the same preview as quick add', () => {
    const plan = convertPlan(line, 'note-1', context)!;
    expect(plan.plan).toMatchObject({ title: 'Send the invoice', sourceItemId: 'note-1', sourceBlockId: 'blk-1', status: 'todo' });
    expect(plan.preview.chips.map((chip) => chip.label)).toEqual(['Due Tomorrow', 'Low priority']);
    expect(plan.writes.map((write) => write.propertyId)).toEqual([PROP_STATUS, PROP_DUE, PROP_PRIORITY]);
  });

  it('a checked line becomes a done task with its completion time', () => {
    const plan = convertPlan({ ...line, checked: true }, 'note-1', context)!;
    expect(plan.writes).toContainEqual({ propertyId: PROP_STATUS, value: 'done' });
    expect(plan.writes).toContainEqual({ propertyId: PROP_COMPLETED_AT, value: NOW });
  });

  it('refuses a line with no checklist, no block id, no text or one that is already a task', () => {
    expect(convertPlan({ text: 'Just a paragraph', blockId: 'blk-1' }, 'note-1', context)).toBeNull();
    expect(convertRefusal(null, false)).toBe('not-a-checklist-line');
    expect(convertRefusal({ ...line, blockId: null }, false)).toBe('no-block-id');
    expect(convertRefusal({ ...line, text: '  ' }, false)).toBe('empty');
    expect(convertRefusal(line, true)).toBe('already-task');
    expect(convertRefusal(line, false)).toBeNull();
    expect(convertPlan({ ...line, blockId: null }, 'note-1', context)).toBeNull();
  });
});

describe('keyboard, banner and messages', () => {
  it('moves through rows and buckets without wrapping', () => {
    expect(nextRowIndex('ArrowDown', 0, 3)).toBe(1);
    expect(nextRowIndex('j', 2, 3)).toBe(2);
    expect(nextRowIndex('k', 0, 3)).toBe(0);
    expect(nextRowIndex('End', 0, 3)).toBe(2);
    expect(nextRowIndex('Home', 2, 3)).toBe(0);
    expect(nextRowIndex('x', 0, 3)).toBeNull();
    expect(nextRowIndex('ArrowDown', 0, 0)).toBeNull();
    expect(nextBucket('ArrowDown', 'today')).toBe('upcoming');
    expect(nextBucket('ArrowUp', 'today')).toBe('today');
    expect(nextBucket('End', 'today')).toBe('done');
    expect(nextBucket('j', 'today')).toBeNull();
  });

  it('shows the soft-limit banner only over 20,000 tasks', () => {
    expect(softLimitBanner(null)).toBeNull();
    expect(softLimitBanner({ total: 20_000, softLimit: 20_000, overSoftLimit: false })).toBeNull();
    expect(softLimitBanner({ total: 20_001, softLimit: 20_000, overSoftLimit: true })).toContain('20,000');
  });

  it('words a completion', () => {
    expect(completionMessage('Pay rent', false)).toBe('Completed “Pay rent”.');
    expect(completionMessage('Pay rent', true)).toContain('next occurrence');
  });
});

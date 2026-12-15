import { describe, expect, it } from 'vitest';
import type { SaveSphereReminder } from '@dude-devtools/contracts/hub';
import type { PropertyDefRecord, SavedSearchRecord, ViewRecord } from '@dude-devtools/savesphere/structure';
import type { Agenda, DeckRow, QueueEntry, QueueResult } from '../structure-reads';
import type { ReplicaItem, ReplicaQueryResult } from '../types';
import { UNDO_WINDOW_MS, bucketModels, deviceTimeZone, firstBucket, formatDue, quickAddPreview, taskRow } from './agenda-model';
import { calendarView, entryFor, neighbour, openLabel, resolveTarget, shiftYearMonth, withPeriod, yearMonthOf, yearsAgoLabel } from './journal-model';
import { commitValue, dateInputValue, formatValue, propertyRows, relationIds, toggleEntry } from './property-model';
import { DUE_LIST_MAX, bellSnoozeChoices, dueBadge, dueReminderRows, dueSummary, reminderRows, snoozeChoices } from './reminder-model';
import { RATINGS, canUndo, cardText, currentCard, deckRows, isFinished, limitsText, progressText, rate, ratingButtons, reveal, startSession, undoLast } from './review-model';
import { columnsOf, computedText, mergePages, viewChoices, viewModel } from './view-model';

const NOW = '2026-12-14T10:00:00.000Z';
const task = (over: Partial<Agenda['buckets']['today'][number]> = {}) => ({ itemId: 't1', title: 'Pay rent', status: 'todo' as const, due: '2026-12-14', completedAt: null, priority: 'high', recurrence: null, ...over });

describe('agenda model', () => {
  it('builds rows with a spoken label and offers skip for an open repeating task only', () => {
    const row = taskRow(task({ recurrence: 'FREQ=WEEKLY' }), NOW, 'UTC');
    expect(row.meta).toBe('Due Today · High priority · Repeats');
    expect(row.accessibilityLabel).toBe('Pay rent. Due Today · High priority · Repeats');
    expect(row.canSkip).toBe(true);
    const done = taskRow(task({ status: 'done', recurrence: 'FREQ=WEEKLY' }), NOW, 'UTC');
    expect(done.canSkip).toBe(false);
    expect(done.canComplete).toBe(false);
    expect(taskRow(task({ title: '  ' }), NOW, 'UTC').title).toBe('Untitled task');
  });

  it('words a due relative to today in the owner zone and keeps the time of an instant', () => {
    expect(formatDue(null, NOW, 'UTC')).toBeNull();
    expect(formatDue('2026-12-15', NOW, 'UTC')).toBe('Tomorrow');
    expect(formatDue('2026-12-13', NOW, 'UTC')).toBe('Yesterday');
    expect(formatDue('2026-12-14T17:00:00.000Z', NOW, 'UTC')).toMatch(/^Today 5:00\s?PM$/);
    expect(formatDue('2026-12-14T23:30:00.000Z', NOW, 'Asia/Tokyo')).toMatch(/^Tomorrow 8:30\s?AM$/);
    expect(deviceTimeZone()).toBeTruthy();
    expect(UNDO_WINDOW_MS).toBe(10_000);
  });

  it('orders the five buckets, keeps the full counts and opens on Overdue when something is', () => {
    const agenda: Agenda = { buckets: { overdue: [task({ itemId: 'a' })], today: [], upcoming: [], 'no-date': [], done: [] }, counts: { overdue: 7, today: 0, upcoming: 0, 'no-date': 0, done: 0 }, now: NOW, tz: 'UTC' };
    const models = bucketModels(agenda);
    expect(models.map(model => model.info.id)).toEqual(['today', 'upcoming', 'overdue', 'no-date', 'done']);
    expect(models.find(model => model.info.id === 'overdue')).toMatchObject({ count: 7 });
    expect(firstBucket(agenda)).toBe('overdue');
    expect(firstBucket({ ...agenda, counts: { ...agenda.counts, overdue: 0 } })).toBe('today');
  });

  it('shows what the quick add understood and the property writes that follow creating the task', () => {
    const preview = quickAddPreview('call mum tomorrow 5pm !high every monday', { now: NOW, tz: 'UTC' });
    expect(preview.title).toBe('call mum');
    expect(preview.chips.some(chip => chip.startsWith('Due Tomorrow'))).toBe(true);
    expect(preview.chips).toContain('High priority');
    expect(preview.writes[0]).toEqual({ propertyId: 'builtin:task:status', value: 'todo' });
    expect(preview.writes.map(write => write.propertyId)).toContain('builtin:task:recurrence');
    expect(quickAddPreview('   ', { now: NOW, tz: 'UTC' }).canSave).toBe(false);
    expect(quickAddPreview('tomorrow', { now: NOW, tz: 'UTC' })).toMatchObject({ canSave: false });
    expect(quickAddPreview('x'.repeat(600), { now: NOW, tz: 'UTC' }).problem).toContain('500');
  });
});

describe('journal model', () => {
  it('reads a route: none is today, a real period and date move to the key date, anything else is null', () => {
    expect(resolveTarget(undefined, undefined, '2026-12-14')).toEqual({ period: 'day', date: '2026-12-14' });
    expect(resolveTarget('week', '2026-12-16', '2026-12-14')).toEqual({ period: 'week', date: '2026-12-14' });
    expect(resolveTarget('week', '1970-01-01', '2026-12-14')).toBeNull();
    expect(resolveTarget(['day'], ['2026-02-03'], '2026-12-14')).toEqual({ period: 'day', date: '2026-02-03' });
    expect(resolveTarget('year', '2026-12-16', 'x')).toBeNull();
    expect(resolveTarget('day', '2026-13-40', 'x')).toBeNull();
    expect(resolveTarget('day', undefined, 'x')).toBeNull();
  });

  it('moves to the previous and next entry, switches period and names the open button', () => {
    expect(neighbour({ period: 'day', date: '2026-12-01' }, -1)).toEqual({ period: 'day', date: '2026-11-30' });
    expect(neighbour({ period: 'week', date: '2026-12-14' }, 1)).toEqual({ period: 'week', date: '2026-12-21' });
    expect(withPeriod({ period: 'day', date: '2026-12-16' }, 'week')).toEqual({ period: 'week', date: '2026-12-14' });
    expect(openLabel({ period: 'day', date: '2026-12-14' }, false)).toBe("Create this day's entry");
    expect(openLabel({ period: 'week', date: '2026-12-14' }, true)).toBe("Open this week's entry");
    expect(entryFor([{ id: 'j', date: '2026-12-14', period: 'day' }], { period: 'week', date: '2026-12-14' })).toBeNull();
    expect(yearsAgoLabel(1)).toBe('1 year ago');
    expect(yearsAgoLabel(3)).toBe('3 years ago');
  });

  it('marks entries on the month grid with words as well as flags', () => {
    const view = calendarView(yearMonthOf('2026-12-14'), [{ id: 'j', date: '2026-12-10', period: 'day' }, { id: 'w', date: '2026-12-07', period: 'week' }], '2026-12-14', { period: 'day', date: '2026-12-14' });
    expect(view.title).toBe('December 2026');
    const cells = view.weeks.flatMap(week => week.days);
    expect(cells.find(cell => cell.date === '2026-12-10')).toMatchObject({ hasEntry: true, label: expect.stringContaining('has an entry') });
    expect(cells.find(cell => cell.date === '2026-12-14')).toMatchObject({ isToday: true, selected: true });
    expect(cells.find(cell => cell.date === '2026-12-14')?.label).toMatch(/today.*open$/);
    expect(view.weeks.find(week => week.weekStart === '2026-12-07')).toMatchObject({ hasWeekEntry: true });
    expect(view.from <= '2026-12-01' && view.to >= '2026-12-31').toBe(true);
    expect(shiftYearMonth({ year: 2026, month: 12 }, 1)).toEqual({ year: 2027, month: 1 });
    expect(shiftYearMonth({ year: 1970, month: 1 }, -1)).toBeNull();
  });
});

const def = (over: Partial<PropertyDefRecord> & Pick<PropertyDefRecord, 'id' | 'kind'>): PropertyDefRecord => ({
  typeId: 'builtin:task', name: over.id, config: {} as never, builtin: false, position: 0, revision: 1, createdAt: '', updatedAt: '', deletedAt: null, needsReview: false, conflictOf: null, ...over,
});

describe('property model', () => {
  it('validates through the portable validator and clears on blank input', () => {
    expect(commitValue(def({ id: 'n', kind: 'number' }), '3,5')).toEqual({ ok: true, value: 3.5 });
    expect(commitValue(def({ id: 'n', kind: 'number' }), 'abc')).toMatchObject({ ok: false });
    expect(commitValue(def({ id: 'n', kind: 'number' }), '  ')).toEqual({ ok: true, value: null });
    expect(commitValue(def({ id: 'u', kind: 'url' }), 'javascript:alert(1)')).toMatchObject({ ok: false });
    expect(commitValue(def({ id: 'u', kind: 'url' }), 'https://example.com')).toEqual({ ok: true, value: 'https://example.com' });
    expect(commitValue(def({ id: 'c', kind: 'checkbox' }), false)).toEqual({ ok: true, value: false });
    expect(commitValue(def({ id: 'f', kind: 'formula' }), '1')).toMatchObject({ ok: false });
    expect(commitValue(def({ id: 'd', kind: 'date' }), '2026-02-30')).toMatchObject({ ok: false });
  });

  it('reads a date with a time in local words and keeps an all-day date date-only', () => {
    const timed = def({ id: 'd', kind: 'date', config: { includeTime: true, timeZone: 'utc' } as never });
    expect(dateInputValue(timed, '2026-12-14T09:30:00.000Z')).toBe('2026-12-14 09:30');
    expect(dateInputValue(timed, '2026-12-14')).toBe('2026-12-14');
    expect(commitValue(timed, '2026-12-14 09:30')).toEqual({ ok: true, value: '2026-12-14T09:30:00.000Z' });
    expect(commitValue(timed, '2026-12-14')).toEqual({ ok: true, value: '2026-12-14' });
  });

  it('shows selects by option name, relations by title and a removed option or item in words', () => {
    const select = def({ id: 's', kind: 'select', config: { options: [{ id: 'a', name: 'Alpha', color: null }] } as never });
    expect(formatValue(select, 'a')).toBe('Alpha');
    expect(formatValue(select, 'gone')).toBe('Removed option');
    expect(formatValue(def({ id: 'r', kind: 'relation' }), ['x', 'y', 'z'], new Map([['x', 'Plan'], ['y', null]]))).toBe('Plan, Deleted item, Item');
    expect(formatValue(def({ id: 'c', kind: 'checkbox' }), true)).toBe('Checked');
    expect(toggleEntry(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggleEntry(['a'], 'a')).toBeNull();
  });

  it('lists rows in order with an editor per kind, computed and relation rows read-only', () => {
    const defs = [def({ id: 't', kind: 'text', name: 'Notes' }), def({ id: 'f', kind: 'formula', name: 'Score' }), def({ id: 'r', kind: 'relation', name: 'Project' }), def({ id: 'x', kind: 'text', deletedAt: 'now' })];
    const rows = propertyRows({ item: {} as ReplicaItem, typeId: 'builtin:task', defs, values: new Map([['t', { value: 'hello', revision: 2 }], ['r', { value: ['i1'], revision: 1 }]]) }, new Map([['i1', 'Plan']]));
    expect(rows.map(row => row.id)).toEqual(['t', 'f', 'r']);
    expect(rows[0]).toMatchObject({ editor: 'text', text: 'hello', draft: 'hello', readOnly: null });
    expect(rows[1]).toMatchObject({ editor: null, text: 'Computed' });
    expect(rows[2]).toMatchObject({ editor: null, text: 'Plan' });
    expect(rows[2]!.readOnly).toContain('read-only');
    expect(relationIds({ item: {} as ReplicaItem, typeId: '', defs, values: new Map([['r', { value: ['i1', 'i2'], revision: 1 }]]) })).toEqual(['i1', 'i2']);
  });
});

describe('reminder model', () => {
  const reminder = (over: Partial<SaveSphereReminder>): SaveSphereReminder => ({ id: 'r1', itemId: 'i', kind: 'custom', at: '2026-12-14T15:00:00.000Z', state: 'pending', snoozedUntil: null, updatedAt: NOW, ...over });

  it('lists with a spoken label; a snoozed reminder shows its snooze end; a dismissed one offers nothing; only a custom one can be deleted', () => {
    const [pending, snoozed, dismissed, due] = reminderRows([reminder({}), reminder({ id: 'r2', state: 'snoozed', snoozedUntil: '2026-12-15T09:00:00.000Z' }), reminder({ id: 'r3', state: 'dismissed' }), reminder({ id: 'r4', kind: 'due' })], NOW, 'UTC');
    expect(pending).toMatchObject({ kind: 'Custom reminder', state: 'Waiting', canSnooze: true, canDismiss: true, canDelete: true });
    expect(pending!.accessibilityLabel).toContain('Waiting');
    expect(snoozed!.when).toContain('Tomorrow');
    expect(dismissed).toMatchObject({ canSnooze: false, canDismiss: false });
    expect(due!.canDelete).toBe(false);
  });

  it('offers four snooze presets in the owner zone', () => {
    const choices = snoozeChoices(NOW, 'UTC');
    expect(choices.map(choice => choice.id)).toEqual(['1h', '3h', 'tomorrow', 'week']);
    expect(choices[0]!.until).toBe('2026-12-14T11:00:00.000Z');
    expect(choices[2]!.until).toBe('2026-12-15T09:00:00.000Z');
    expect(choices[3]!.until).toBe('2026-12-21T09:00:00.000Z');
  });

  it('lists the due reminders with the item titles as data, caps the list and counts without naming a title (Milestone 1023)', () => {
    const many = Array.from({ length: 25 }, (_, index) => reminder({ id: 'r' + index, itemId: 'i' + index }));
    const rows = dueReminderRows(many, new Map([['i0', 'Pay rent'], ['i1', '  ']]), NOW, 'UTC');
    expect(rows).toHaveLength(DUE_LIST_MAX);
    expect(rows[0]).toMatchObject({ id: 'r0', itemId: 'i0', title: 'Pay rent', when: expect.stringContaining('Today') });
    expect(rows[0]!.accessibilityLabel).toContain('Pay rent');
    expect(rows[1]!.title).toBe('Untitled item');
    expect(rows[2]!.title).toBe('Untitled item');
    expect(dueBadge(7)).toBe('7');
    expect(dueBadge(100)).toBe('99+');
    expect(dueSummary(0)).toBe('No reminders are due.');
    expect(dueSummary(1)).toBe('1 reminder is due.');
    expect(dueSummary(12)).toBe('12 reminders are due.');
    expect(dueSummary(12)).not.toContain('Pay rent');
  });

  it('offers the bell snoozes: 10 minutes and 1 hour from now, and tomorrow at 09:00 in the owner zone', () => {
    const utc = bellSnoozeChoices(NOW, 'UTC');
    expect(utc.map(choice => choice.id)).toEqual(['10m', '1h', 'tomorrow']);
    expect(utc.map(choice => choice.until)).toEqual(['2026-12-14T10:10:00.000Z', '2026-12-14T11:00:00.000Z', '2026-12-15T09:00:00.000Z']);
    expect(bellSnoozeChoices(NOW, 'America/New_York')[2]!.until).toBe('2026-12-15T14:00:00.000Z');
  });
});

const card = (over: Partial<QueueEntry> = {}): QueueEntry => ({
  itemId: 'c1', ordinal: 0, title: 'Capitals', kind: 'basic', state: 'new', due: NOW, front: '## France?', back: '**Paris**',
  intervals: [{ rating: 1, due: NOW, label: '1m' }, { rating: 2, due: NOW, label: '6m' }, { rating: 3, due: NOW, label: '1d' }, { rating: 4, due: NOW, label: '4d' }], ...over,
});

describe('review model', () => {
  it('shows the answer on demand, rates only after the reveal and moves on', () => {
    let session = startSession([card(), card({ itemId: 'c2' })], 1000);
    expect(progressText(session)).toBe('Card 1 of 2');
    expect(rate(session, 3, 2000)).toBeNull();
    session = reveal(session);
    const next = rate(session, 3, 6000)!;
    expect(next.call).toEqual({ itemId: 'c1', ordinal: 0, rating: 3, durationMs: 5000 });
    expect(next.session).toMatchObject({ index: 1, revealed: false });
    expect(currentCard(next.session)?.itemId).toBe('c2');
    expect(canUndo(next.session)).toBe(true);
  });

  it('undoes the last rating back onto that card with the answer hidden, and finishes', () => {
    let session = reveal(startSession([card()], 0));
    const rated = rate(session, 1, 100)!;
    session = rated.session;
    expect(isFinished(session)).toBe(true);
    expect(progressText(session)).toBe('All 1 reviewed.');
    expect(rate(session, 1, 200)).toBeNull();
    const back = undoLast(session, 300)!;
    expect(back.call).toEqual({ itemId: 'c1', ordinal: 0 });
    expect(back.session).toMatchObject({ index: 0, revealed: false, rated: [] });
    expect(undoLast(back.session, 400)).toBeNull();
  });

  it('labels the four ratings with their intervals and reads card text as text, not markup', () => {
    const buttons = ratingButtons(card());
    expect(buttons.map(button => button.name)).toEqual(RATINGS.map(entry => entry.name));
    expect(buttons[2]!.accessibilityLabel).toBe('Good, next review in 1d');
    expect(ratingButtons(card({ intervals: [] }))[0]!.accessibilityLabel).toBe('Again');
    expect(cardText('## France?\n**Paris** and __Lyon__\n```\ncode\n```')).toBe('France?\nParis and Lyon\ncode');
    expect(cardText('<script>x</script>')).toBe('<script>x</script>');
  });

  it('states the counts and the default daily limits, and lists decks with their nesting', () => {
    const result: QueueResult = { deckId: null, now: NOW, queue: [], counts: { learning: 1, review: 2, new: 3, reviewDeferred: 4, newDeferred: 0 }, limits: { newPerDay: 20, reviewsPerDay: 200, doneNew: 5, doneReview: 6 } };
    expect(limitsText(result)).toBe("1 learning, 2 to review, 3 new. Today's limits: 20 new, 200 reviews; 5 new and 6 reviews done; 4 waiting for tomorrow.");
    const decks: DeckRow[] = [{ id: 'd1', name: 'Geo', parentId: null, total: 10, new: 2, learning: 1, due: 3, queue: 6 }, { id: 'd2', name: 'Europe', parentId: 'd1', total: 4, new: 0, learning: 0, due: 1, queue: 1 }];
    const rows = deckRows(decks);
    expect(rows.map(row => row.depth)).toEqual([0, 1]);
    expect(rows[1]!.accessibilityLabel).toBe('Europe. 1 to do today · 0 new · 0 learning · 1 due · 4 cards');
  });
});

const item = (id: string, title = id): ReplicaItem => ({ id, type: 'task', typeId: null, title, pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1, createdAt: '', updatedAt: '', collectionIds: [], tags: [], deletedEdit: false, conflictOf: null, createdByDevice: null, inboxAt: null, inboxReason: null, snoozedUntil: null, syncState: 'synced' });
const result = (over: Partial<ReplicaQueryResult> = {}): ReplicaQueryResult => ({
  rows: [
    { item: item('a', 'Alpha'), values: { p1: 'done', p2: 3 }, computed: { f1: { ok: true, value: 9 } } },
    { item: item('b', ' '), values: {}, computed: { f1: { ok: false, code: 'cycle' } } },
  ], groups: [], nextCursor: null, plan: 'sql', volatile: false, truncated: false, queryHash: 'h', evaluatedAt: NOW, ...over,
});

describe('view model', () => {
  const defs = new Map([['p1', def({ id: 'p1', kind: 'text', name: 'Status' })], ['p2', def({ id: 'p2', kind: 'number', name: 'Points' })], ['f1', def({ id: 'f1', kind: 'formula', name: 'Score' })], ['gone', def({ id: 'gone', kind: 'text', deletedAt: 'x' })]]);

  it('shows the visible columns that still exist, stored and computed cells in words, and an error cell as Error', () => {
    const columns = columnsOf(['p1', 'p2', 'f1', 'gone', 'missing'], defs);
    expect(columns.map(column => column.id)).toEqual(['p1', 'p2', 'f1']);
    const model = viewModel(result(), columns, new Map());
    expect(model.columns).toEqual(['Title', 'Status', 'Points', 'Score']);
    const [a, b] = model.groups[0]!.rows;
    expect(a!.cells.map(cell => cell.text)).toEqual(['done', '3', '9']);
    expect(a!.cells.map(cell => cell.editable)).toEqual([true, true, false]);
    expect(b!.title).toBe('Untitled');
    expect(b!.cells.map(cell => cell.text)).toEqual(['empty', 'empty', 'Error']);
    expect(computedText({ ok: true, value: ['x', null] })).toBe('x, empty');
  });

  it('groups rows by the evaluated groups, says a truncated answer and pages by cursor', () => {
    const grouped = viewModel(result({ groups: [{ key: 'Open', itemIds: ['a'] }, { key: null, itemIds: ['b'] }], truncated: true, nextCursor: 'c1' }), [], new Map());
    expect(grouped.groups.map(group => group.label)).toEqual(['Open', 'No value']);
    expect(grouped.notes[0]).toContain('5,000');
    expect(grouped.hasMore).toBe(true);
    const merged = mergePages(result({ groups: [{ key: 'Open', itemIds: ['a'] }] }), result({ rows: [{ item: item('c'), values: {}, computed: {} }], groups: [{ key: 'Open', itemIds: ['c'] }] }));
    expect(merged.rows.map(row => row.item.id)).toEqual(['a', 'b', 'c']);
    expect(merged.groups).toEqual([{ key: 'Open', itemIds: ['a', 'c'] }]);
  });

  it('lists saved views then saved searches and says when a view is shown as a list', () => {
    const views = [{ id: 'v1', name: 'Tasks', kind: 'table' }, { id: 'v2', name: 'Board', kind: 'board' }] as ViewRecord[];
    const searches = [{ id: 's1', name: 'Recent' }] as SavedSearchRecord[];
    const choices = viewChoices(views, searches);
    expect(choices.map(choice => `${choice.kind}:${choice.name}`)).toEqual(['view:Tasks', 'view:Board', 'search:Recent']);
    expect(choices[1]!.detail).toContain('shown as a list');
  });
});

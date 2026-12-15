import { describe, expect, it } from 'vitest';
import { deck } from '../review/testing/review-fixtures';
import type { TaskView } from '../tasks/tasks-model';
import {
  AGENDA_PANEL_EMPTY, CARDS_PANEL_CAUGHT_UP, CARDS_PANEL_NO_DECKS, REMINDERS_PANEL_EMPTY, agendaPanelView, bellAnnouncement, bellBadge, bellLabel, cardsPanelView, remindersPanelView,
} from './home-structure-model';

const NOW = '2026-12-11T17:00:00.000Z';
const TZ = 'America/New_York';
const task = (id: string, due: string | null, overrides: Partial<TaskView> = {}): TaskView => ({ id, title: `Task ${id}`, status: 'todo', due, priority: 'none', completedAt: null, recurrence: null, ...overrides });
const base = { status: 'loaded' as const, overdue: [], today: [], overdueMore: false, todayMore: false, errorMessage: null };

describe('agendaPanelView', () => {
  it('counts overdue and today, lists overdue first and caps the rows at five', () => {
    const view = agendaPanelView({ ...base, overdue: [task('o1', '2026-12-08'), task('o2', '2026-12-09')], today: ['t1', 't2', 't3', 't4'].map((id) => task(id, '2026-12-11')) }, NOW, TZ);
    expect(view.state).toBe('rows');
    expect(view.countLabel).toBe('2 overdue · 4 due today');
    expect(view.rows.map((row) => row.id)).toEqual(['o1', 'o2', 't1', 't2', 't3']);
    expect(view.rows[0]).toMatchObject({ overdue: true, dueText: 'Tue, Dec 8' });
    expect(view.rows[2]).toMatchObject({ overdue: false, dueText: 'Today' });
    expect(view.hiddenCount).toBe(1);
  });

  it('says "50+" when the Hub had another page, and leaves the overdue part out when there is none', () => {
    expect(agendaPanelView({ ...base, today: [task('t1', '2026-12-11')], todayMore: true }, NOW, TZ).countLabel).toBe('1+ due today');
    expect(agendaPanelView({ ...base, overdue: [task('o1', '2026-12-01')], overdueMore: true }, NOW, TZ).countLabel).toBe('1+ overdue · 0 due today');
  });

  it('has an honest empty state, a loading state until the first read and an error that keeps rows already shown', () => {
    expect(agendaPanelView(base, NOW, TZ)).toMatchObject({ state: 'empty', message: AGENDA_PANEL_EMPTY });
    expect(agendaPanelView({ ...base, status: 'loading' }, NOW, TZ).state).toBe('loading');
    expect(agendaPanelView({ ...base, status: 'error', errorMessage: 'The Hub did not answer.' }, NOW, TZ)).toMatchObject({ state: 'error', message: 'The Hub did not answer.' });
    expect(agendaPanelView({ ...base, status: 'error', today: [task('t1', '2026-12-11')] }, NOW, TZ).state).toBe('rows');
  });
});

describe('cardsPanelView', () => {
  it('lists the three biggest queues with their counts and skips decks with nothing to study', () => {
    const decks = [deck('a', { name: 'Alpha', queue: 4 }), deck('b', { name: 'Beta', queue: 9 }), deck('c', { name: 'Gamma', queue: 0 }), deck('d', { name: 'Delta', queue: 4 }), deck('e', { name: 'Eps', queue: 1 })];
    const view = cardsPanelView({ status: 'ready', decks, errorMessage: null });
    expect(view.state).toBe('rows');
    expect(view.rows.map((row) => row.name)).toEqual(['Beta', 'Alpha', 'Delta']);
    expect(view.rows[0]).toMatchObject({ id: 'b', queue: 9, counts: '4 new, 1 learning, 5 due, 10 in all' });
    expect(view.hiddenCount).toBe(1);
    expect(view.queueTotal).toBe(18);
  });

  it('counts only top-level decks in the total (a sub-deck is inside its parent)', () => {
    const view = cardsPanelView({ status: 'ready', decks: [deck('p', { queue: 6 }), deck('c', { queue: 6, parentId: 'p' })], errorMessage: null });
    expect(view.queueTotal).toBe(6);
  });

  it('says so when there are no decks, when everything is studied and when the read failed', () => {
    expect(cardsPanelView({ status: 'ready', decks: [], errorMessage: null })).toMatchObject({ state: 'empty', message: CARDS_PANEL_NO_DECKS });
    expect(cardsPanelView({ status: 'ready', decks: [deck('a', { queue: 0 })], errorMessage: null })).toMatchObject({ state: 'caught-up', message: CARDS_PANEL_CAUGHT_UP });
    expect(cardsPanelView({ status: 'loading', decks: [], errorMessage: null }).state).toBe('loading');
    expect(cardsPanelView({ status: 'error', decks: [], errorMessage: 'No answer.' })).toMatchObject({ state: 'error', message: 'No answer.' });
  });
});

describe('remindersPanelView and the bell helpers', () => {
  const input = { status: 'loaded' as const, dueNow: ['a', 'b'], comingUp: ['c'], errorMessage: null };

  it('counts due now and coming up and shows the due ones', () => {
    expect(remindersPanelView(input)).toMatchObject({ state: 'rows', dueCount: 2, upcomingCount: 1, rows: ['a', 'b'], countLabel: '2 due now · 1 coming up', hiddenCount: 0 });
    expect(remindersPanelView({ ...input, dueNow: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }).hiddenCount).toBe(2);
  });

  it('is honestly empty, loading or failed', () => {
    expect(remindersPanelView({ ...input, dueNow: [], comingUp: [] })).toMatchObject({ state: 'empty', message: REMINDERS_PANEL_EMPTY });
    expect(remindersPanelView({ ...input, status: 'loading', dueNow: [], comingUp: [] }).state).toBe('loading');
    expect(remindersPanelView({ ...input, status: 'error', dueNow: [], comingUp: [], errorMessage: 'x' }).state).toBe('error');
  });

  it('puts the count in the bell name, caps the badge at 99+ and announces a count, never a title', () => {
    expect(bellLabel(0)).toBe('Reminders');
    expect(bellLabel(3)).toBe('Reminders, 3 due');
    expect(bellBadge(7)).toBe('7');
    expect(bellBadge(100)).toBe('99+');
    expect(bellAnnouncement(0)).toBe('');
    expect(bellAnnouncement(1)).toBe('1 reminder is due.');
    expect(bellAnnouncement(4)).toBe('4 reminders are due.');
  });
});

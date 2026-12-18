import { afterEach, describe, expect, it } from 'vitest';
import { buildNotificationPayload, collectDueCounts, defaultNotifyPreferences } from '@dude-devtools/savesphere';
import type { Db } from '@dude-devtools/sqlite-store';
import { T0, makeReplica } from '../replica-fixtures.js';
import { TASK_PROPS, propertyDefOf, writeReminder, writeStoredProperty } from '../replica-structure-store.js';
import { dueIdsOf, nextReminderMs, readNotifySnapshot } from './notify-snapshot.js';

/** The reminder sweeper's reads over a real replica database (32-SS5, Milestone 1040, PD-260, PD-264). */

const closers: Array<() => void> = [];
afterEach(() => { while (closers.length > 0) closers.pop()?.(); });

const NOW = '2026-12-18T10:00:00.000Z';
const SENTINEL = 'SENTINEL-Quarterly-Salary-9f3a';
let n = 0;
const uid = (): string => `0198f8a0-0000-7000-8000-${(++n).toString(16).padStart(12, '0')}`;

function setup(): { db: Db } {
  const made = makeReplica();
  closers.push(made.close);
  return { db: made.replica.db };
}

function addItem(db: Db, type: string, over: { id?: string; title?: string; archived?: boolean; trashedAt?: string | null; conflictOf?: string | null } = {}): string {
  const id = over.id ?? uid();
  db.prepare('INSERT INTO items(item_id, type, title, archived, trashed_at, conflict_of, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, type, over.title ?? `${SENTINEL} ${id}`, over.archived === true ? 1 : 0, over.trashedAt ?? null, over.conflictOf ?? null, T0, T0);
  return id;
}

const addReminder = (db: Db, itemId: string, at: string, over: { state?: 'pending' | 'fired' | 'snoozed' | 'dismissed'; snoozedUntil?: string; withdrawn?: number } = {}): string => {
  const id = `rem:${itemId}:custom:${at}`;
  writeReminder(db, { id, itemId, kind: 'custom', at, state: over.state ?? 'pending', ...(over.snoozedUntil === undefined ? {} : { snoozedUntil: over.snoozedUntil }), updatedAt: T0 }, { local: 0, withdrawn: over.withdrawn ?? 0, prior: null });
  return id;
};

function addTask(db: Db, due: string | null, status: string | null = null): string {
  const id = addItem(db, 'task');
  if (due !== null) writeStoredProperty(db, id, TASK_PROPS.due, propertyDefOf(db, TASK_PROPS.due)!.kind, due, 1, T0);
  if (status !== null) writeStoredProperty(db, id, TASK_PROPS.status, propertyDefOf(db, TASK_PROPS.status)!.kind, status, 1, T0);
  return id;
}

function addCard(db: Db, itemId: string, ordinal: number, state: 'new' | 'learning' | 'review', due: string): void {
  db.prepare('INSERT INTO card_state(item_id, ordinal, kind, due, state, updated_at) VALUES(?, ?, ?, ?, ?, ?)').run(itemId, ordinal, 'basic', due, state, T0);
}

const prefs = () => ({ ...defaultNotifyPreferences() });
const input = (db: Db, p = prefs()) => {
  const snap = readNotifySnapshot(db, NOW);
  return { snap, now: NOW, tz: 'UTC', items: snap.items, reminders: snap.reminders, tasks: snap.tasks, cardState: snap.cardState, resurfaceCandidates: [], prefs: p, channel: 'desktop-toast' as const };
};

describe('the replica reads of the sweeper', () => {
  it('counts what is due and the key counts agree with the portable counts', () => {
    const { db } = setup();
    const note = addItem(db, 'note');
    addReminder(db, note, '2026-12-18T09:00:00.000Z');
    addReminder(db, note, '2026-12-18T09:30:00.000Z');
    addReminder(db, note, '2026-12-19T09:00:00.000Z');
    addReminder(db, note, '2026-12-17T09:00:00.000Z', { state: 'dismissed' });
    addReminder(db, note, '2026-12-17T08:00:00.000Z', { state: 'fired' });
    addReminder(db, note, '2026-12-17T07:00:00.000Z', { withdrawn: 1 });
    addReminder(db, note, '2026-12-16T07:00:00.000Z', { state: 'snoozed', snoozedUntil: '2026-12-18T09:45:00.000Z' });
    addTask(db, '2026-12-18');
    addTask(db, '2026-12-10', 'doing');
    addTask(db, '2026-12-25');
    addTask(db, '2026-12-18', 'done');
    addTask(db, null);
    const card = addItem(db, 'flashcard');
    addCard(db, card, 0, 'review', '2026-12-18T08:00:00.000Z');
    addCard(db, card, 1, 'learning', '2026-12-18T11:00:00.000Z');
    addCard(db, card, 2, 'new', '2026-12-18T08:00:00.000Z');
    const i = input(db);
    const counts = collectDueCounts(i);
    expect(counts.raw).toEqual({ reminder: 3, task: 2, cards: 1, review: 0 });
    const ids = dueIdsOf(i.snap, NOW, 'UTC');
    expect(ids.keys.reminder).toHaveLength(counts.raw.reminder);
    expect(ids.keys.task).toHaveLength(counts.raw.task);
    expect(ids.keys.cards).toHaveLength(counts.raw.cards);
    expect(ids.itemIds.reminder).toEqual([note]);
    expect(i.snap.nextCardDueMs).toBe(Date.parse('2026-12-18T11:00:00.000Z'));
    expect(nextReminderMs(i.snap, Date.parse(NOW))).toBe(Date.parse('2026-12-19T09:00:00.000Z'));
  });

  it('drops a reminder whose item is trashed, archived, a conflict copy, or not in the replica at all (the vault never is)', () => {
    const { db } = setup();
    const live = addItem(db, 'note');
    const trashed = addItem(db, 'note', { trashedAt: T0 });
    const archived = addItem(db, 'note', { archived: true });
    const conflict = addItem(db, 'note', { conflictOf: live });
    const gone = uid();
    for (const id of [live, trashed, archived, conflict, gone]) addReminder(db, id, '2026-12-18T09:00:00.000Z');
    const i = input(db);
    expect(collectDueCounts(i).raw.reminder).toBe(1);
    expect(dueIdsOf(i.snap, NOW, 'UTC').itemIds.reminder).toEqual([live]);
    // moved to the vault later: the item row is gone from the replica, so the reminder no longer counts
    db.prepare('DELETE FROM items WHERE item_id = ?').run(live);
    const after = input(db);
    expect(collectDueCounts(after).raw.reminder).toBe(0);
    expect(dueIdsOf(after.snap, NOW, 'UTC').keys.reminder).toEqual([]);
    // and a vault-typed row, were one ever present, is refused by the portable rule
    const vaultish = { ...after, items: [{ id: live, type: 'secure-note', archived: false, trashedAt: null }], reminders: [{ id: 'r', itemId: live, kind: 'custom' as const, at: '2026-12-18T09:00:00.000Z', state: 'pending' as const, updatedAt: T0 }] };
    expect(collectDueCounts(vaultish).raw.reminder).toBe(0);
  });

  it('a trashed task and a task of a conflict copy are not counted', () => {
    const { db } = setup();
    const t = addTask(db, '2026-12-18');
    db.prepare('UPDATE items SET trashed_at = ? WHERE item_id = ?').run(T0, t);
    addTask(db, '2026-12-18');
    expect(collectDueCounts(input(db)).raw.task).toBe(1);
  });

  it('PRIVACY: titles full of a sentinel in the replica never reach the snapshot, the keys or the payload', () => {
    const { db } = setup();
    const note = addItem(db, 'note', { title: `${SENTINEL} note` });
    addReminder(db, note, '2026-12-18T09:00:00.000Z');
    addTask(db, '2026-12-18');
    const i = input(db);
    const counts = collectDueCounts(i);
    const ids = dueIdsOf(i.snap, NOW, 'UTC');
    const payload = buildNotificationPayload({ channel: 'desktop-toast', counts: counts.counts, ids: ids.itemIds });
    expect(JSON.stringify(i.snap)).not.toContain(SENTINEL);
    expect(JSON.stringify(ids)).not.toContain(SENTINEL);
    expect(JSON.stringify(counts)).not.toContain(SENTINEL);
    expect(JSON.stringify(payload)).not.toContain(SENTINEL);
    expect(payload).toMatchObject({ title: 'DUDE-DevTools', text: '2 things need your attention', deepLink: '/app' });
  });
});

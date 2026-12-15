import { REMINDERS_PER_ITEM_LIMIT, computeTaskReminders, dismiss, isTaskStatus, markFired, mergeReminder, snooze } from '@dude-devtools/savesphere';
import type { Reminder, ReminderKind, ReminderState, ReminderTask } from '@dude-devtools/savesphere';
import { SAVESPHERE_REMINDERS_PAGE_DEFAULT, SAVESPHERE_REMINDERS_PAGE_MAX, SAVESPHERE_REMINDER_ID_PATTERN } from '@dude-devtools/contracts/hub';
import type { SaveSphereReminder, SaveSphereReminderSettings } from '@dude-devtools/contracts/hub';
import { isValidTimeZone } from '@dude-devtools/persistence';
import type { Db } from '@dude-devtools/sqlite-store';
import { appendFeed } from '../change-feed.js';
import { SaveSphereError, auditEvent, clampLimit, commit, decodeCursor, deviceIdOf, encodeCursor, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import { readReminderSettings, toPortableSettings, writeReminderSettings } from './reminder-settings.js';
import { itemRow, readStoredValue } from './store.js';

/**
 * Reminders (32-SS5, Milestone 1016, PD-248): the `reminders` rows (migration 0032), the change feed kind `reminder`, and the Hub's copy of the derivation every client runs. A task's `due` and the owner's default
 * offsets DERIVE `due` and `before` rows (`computeTaskReminders`: deterministic ids, so replicas converge); the owner adds CUSTOM reminders to any live item. `at` is an absolute UTC instant. Snooze, dismiss and fire are
 * field updates merged last-writer-wins by `updatedAt` through the portable `mergeReminder`, so a replay changes nothing and two actors converge. A vault id has no `items` row, so it answers `not-found` like every
 * other item route and never gets a reminder; a purge removes an item's reminders with the item.
 *
 * `recomputeTask` runs INSIDE the transaction of the write that moved a task's `due` or `status` (the item-property write path) and of a skip, a completion and an undo: it re-derives the task's rows, upserting only
 * those that differ (one `reminder` feed row each, revision +1) and deleting the ones that no longer apply (a feed `delete` with a tombstone), so it is cheap and idempotent. A task that is done or cancelled has no
 * derived reminders; a custom reminder is never touched by it. Audit rows (`savesphere.reminder-created`, `reminder-updated`, `reminder-deleted`) carry ids and counts only, never a title; the derived rows a task
 * write maintains are audited by that write's own row.
 */

interface ReminderRow { id: string; item_id: string; kind: string; at: string; state: string; snoozed_until: string | null; updated_at: string; revision: number }
const COLUMNS = 'id, item_id, kind, at, state, snoozed_until, updated_at, revision';
const ID_RE = new RegExp(SAVESPHERE_REMINDER_ID_PATTERN);

const toPortable = (row: ReminderRow): Reminder => ({
  id: row.id, itemId: row.item_id, kind: row.kind as ReminderKind, at: row.at, state: row.state as ReminderState, ...(row.snoozed_until === null ? {} : { snoozedUntil: row.snoozed_until }), updatedAt: row.updated_at,
});
export const toReminderRecord = (row: ReminderRow): SaveSphereReminder => ({
  id: row.id, itemId: row.item_id, kind: row.kind as ReminderKind, at: row.at, state: row.state as ReminderState, snoozedUntil: row.snoozed_until, updatedAt: row.updated_at,
});

const same = (a: Reminder, b: Reminder): boolean => a.id === b.id && a.itemId === b.itemId && a.kind === b.kind && a.at === b.at && a.state === b.state && (a.snoozedUntil ?? null) === (b.snoozedUntil ?? null) && a.updatedAt === b.updatedAt;
const isoOf = (text: string): string | null => { const ms = Date.parse(text); return Number.isNaN(ms) ? null : new Date(ms).toISOString(); };

export interface ReminderListOptions { itemId?: string; state?: ReminderState; from?: string; to?: string; limit?: number; cursor?: string }
export interface ReminderPage { reminders: SaveSphereReminder[]; nextCursor: string | null }
export interface ReminderPatch { state?: ReminderState; snoozedUntil?: string | null; at?: string }
export interface RescheduleResult { tasks: number; upserted: number; removed: number }
export interface RecomputeOptions {
  /** A zone change: a fired, dismissed or snoozed reminder keeps its state while its instant moves. */
  keepResolved?: boolean;
  /** Settings to derive from (default: the stored ones). */
  settings?: SaveSphereReminderSettings;
}

export interface RemindersService {
  list(options?: ReminderListOptions): ReminderPage;
  get(id: string): SaveSphereReminder | undefined;
  /** A custom reminder on a live (not trashed) non-vault item; at most `REMINDERS_PER_ITEM_LIMIT` per item. An `id` that already exists for this item answers the stored row. */
  createCustom(itemId: string, input: { at: string; id?: string }, actor: SaveSphereActor): SaveSphereReminder;
  /** Snooze, dismiss, fire or reset a reminder and, for a custom one, move it; merged last-writer-wins by instant (`options.now`, default the clock), so an older update changes nothing. */
  update(id: string, patch: ReminderPatch, actor: SaveSphereActor, options?: { now?: number; asVersion?: boolean }): SaveSphereReminder;
  /** Deletes a CUSTOM reminder; a derived one is `invalid` (dismiss it instead). */
  delete(id: string, actor: SaveSphereActor): { id: string; deleted: boolean };
  /** Re-derives one task's due and before reminders in the CURRENT transaction (call it inside the write that moved the task). Returns the rows written and removed. */
  recomputeTask(taskId: string, at: number, deviceId: string | null, options?: RecomputeOptions): { upserted: number; removed: number };
  /** After a zone change or a clock set: recomputes every task that has a due or a derived reminder. `zone-changed` with `newTz` also stores the zone. Counts only. */
  reschedule(change: { kind: 'time-set' | 'zone-changed'; newTz?: string }, actor: SaveSphereActor): RescheduleResult;
  settings(): SaveSphereReminderSettings;
  /** Changes the owner's reminder settings and re-derives every task's reminders. */
  updateSettings(input: unknown, actor: SaveSphereActor): { settings: SaveSphereReminderSettings; recomputed: RescheduleResult };
}

export function createRemindersService(ctx: SaveSphereContext): RemindersService {
  const { db } = ctx;
  const loadRow = (id: string): ReminderRow | undefined => db.prepare(`SELECT ${COLUMNS} FROM reminders WHERE id = ?`).get(id) as ReminderRow | undefined;

  function requireLiveItem(itemId: string): void {
    const item = itemRow(db, itemId);
    if (item === undefined || item.trashed) throw new SaveSphereError('not-found', 'That item does not exist.');
  }

  function putRow(reminder: Reminder, at: number, deviceId: string | null, existing: ReminderRow | undefined): number {
    const revision = (existing?.revision ?? 0) + 1;
    if (existing === undefined) {
      db.prepare('INSERT INTO reminders(id, item_id, kind, at, state, snoozed_until, updated_at, revision, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(reminder.id, reminder.itemId, reminder.kind, reminder.at, reminder.state, reminder.snoozedUntil ?? null, reminder.updatedAt, revision, iso(at));
    } else {
      db.prepare('UPDATE reminders SET at = ?, state = ?, snoozed_until = ?, updated_at = ?, revision = ? WHERE id = ?')
        .run(reminder.at, reminder.state, reminder.snoozedUntil ?? null, reminder.updatedAt, revision, reminder.id);
    }
    appendFeed(db, { kind: 'reminder', id: reminder.id, op: 'upsert', revision, at, deviceId });
    return revision;
  }

  function dropRow(row: ReminderRow, at: number, deviceId: string | null): void {
    db.prepare('DELETE FROM reminders WHERE id = ?').run(row.id);
    appendFeed(db, { kind: 'reminder', id: row.id, op: 'delete', revision: row.revision + 1, at, deviceId });
  }

  function taskOf(taskId: string): { live: boolean; task: ReminderTask } | undefined {
    const item = itemRow(db, taskId);
    if (item === undefined || item.type !== 'task') return undefined;
    const status = readStoredValue(db, taskId, 'builtin:task:status', 'select')?.value;
    const due = readStoredValue(db, taskId, 'builtin:task:due', 'date')?.value;
    return { live: !item.trashed, task: { id: taskId, status: isTaskStatus(status) ? status : 'todo', due: typeof due === 'string' ? due : null } };
  }

  function recomputeTask(taskId: string, at: number, deviceId: string | null, options: RecomputeOptions = {}): { upserted: number; removed: number } {
    const found = taskOf(taskId);
    if (found === undefined || !found.live) return { upserted: 0, removed: 0 };
    const rows = db.prepare(`SELECT ${COLUMNS} FROM reminders WHERE item_id = ?`).all(taskId) as unknown as ReminderRow[];
    const existing = rows.map(toPortable);
    const settings = toPortableSettings(options.settings ?? readReminderSettings(db));
    const plan = computeTaskReminders(found.task, settings, existing, iso(at), options.keepResolved === true ? { keepResolved: true } : {});
    let upserted = 0;
    let removed = 0;
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const reminder of plan.reminders) {
      const have = byId.get(reminder.id);
      if (have !== undefined && same(toPortable(have), reminder)) continue;
      putRow(reminder, at, deviceId, have);
      upserted += 1;
    }
    for (const id of plan.removeIds) {
      const have = byId.get(id);
      if (have === undefined) continue;
      dropRow(have, at, deviceId);
      removed += 1;
    }
    return { upserted, removed };
  }

  function recomputeAll(options: RecomputeOptions, actor: SaveSphereActor): RescheduleResult {
    const at = ctx.now();
    const ids = db.prepare(
      `SELECT item_id FROM reminders WHERE kind <> 'custom' UNION SELECT p.item_id FROM item_properties p JOIN items i ON i.id = p.item_id WHERE p.property_id = 'builtin:task:due' AND i.type = 'task' ORDER BY 1`,
    ).all() as unknown as Array<{ item_id: string }>;
    const total: RescheduleResult = { tasks: ids.length, upserted: 0, removed: 0 };
    for (const { item_id: id } of ids) {
      const result = recomputeTask(id, at, deviceIdOf(actor), options);
      total.upserted += result.upserted;
      total.removed += result.removed;
    }
    return total;
  }

  return {
    list(options = {}) {
      const limit = clampLimit(options.limit, SAVESPHERE_REMINDERS_PAGE_DEFAULT, SAVESPHERE_REMINDERS_PAGE_MAX);
      const after = decodeCursor(options.cursor, (value): value is { a: string; i: string } => typeof value === 'object' && value !== null && typeof (value as { a?: unknown }).a === 'string' && typeof (value as { i?: unknown }).i === 'string');
      const where: string[] = ['i.trashed_at IS NULL'];
      const args: string[] = [];
      if (options.itemId !== undefined) { where.push('r.item_id = ?'); args.push(options.itemId); }
      if (options.state !== undefined) { where.push('r.state = ?'); args.push(options.state); }
      const from = options.from === undefined ? undefined : isoOf(options.from);
      const to = options.to === undefined ? undefined : isoOf(options.to);
      if ((options.from !== undefined && from === null) || (options.to !== undefined && to === null)) throw new SaveSphereError('invalid', 'The range is not a valid date.');
      if (from !== undefined && from !== null) { where.push('r.at >= ?'); args.push(from); }
      if (to !== undefined && to !== null) { where.push('r.at <= ?'); args.push(to); }
      if (after !== undefined) { where.push('(r.at > ? OR (r.at = ? AND r.id > ?))'); args.push(after.a, after.a, after.i); }
      const rows = db.prepare(`SELECT ${COLUMNS.split(', ').map((c) => `r.${c}`).join(', ')} FROM reminders r JOIN items i ON i.id = r.item_id WHERE ${where.join(' AND ')} ORDER BY r.at ASC, r.id ASC LIMIT ?`).all(...args, limit + 1) as unknown as ReminderRow[];
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      return { reminders: page.map(toReminderRecord), nextCursor: rows.length > limit && last !== undefined ? encodeCursor({ a: last.at, i: last.id }) : null };
    },

    get(id) {
      const row = loadRow(id);
      return row === undefined ? undefined : toReminderRecord(row);
    },

    createCustom(itemId, input, actor) {
      const at = isoOf(input.at);
      if (at === null) throw new SaveSphereError('invalid', 'The reminder time is not a valid date.');
      if (input.id !== undefined && !ID_RE.test(input.id)) throw new SaveSphereError('invalid', 'The reminder id is not valid.');
      return commit(ctx, () => {
        requireLiveItem(itemId);
        const id = input.id ?? ctx.newId();
        const have = loadRow(id);
        if (have !== undefined) {
          if (have.item_id !== itemId || have.kind !== 'custom') throw new SaveSphereError('exists', 'A reminder with this id already exists.');
          return toReminderRecord(have);
        }
        const count = (db.prepare('SELECT COUNT(*) AS n FROM reminders WHERE item_id = ?').get(itemId) as { n: number }).n;
        if (count >= REMINDERS_PER_ITEM_LIMIT) throw new SaveSphereError('limit-exceeded', `An item has at most ${REMINDERS_PER_ITEM_LIMIT} reminders.`);
        const now = ctx.now();
        const reminder: Reminder = { id, itemId, kind: 'custom', at, state: 'pending', updatedAt: iso(now) };
        putRow(reminder, now, deviceIdOf(actor), undefined);
        auditEvent(ctx, { event: 'savesphere.reminder-created', actor, at: now, dedupeKey: `reminder.created:${id}`, detail: { reminderId: id, itemId, kind: 'custom' } });
        return toReminderRecord(loadRow(id)!);
      });
    },

    update(id, patch, actor, options = {}) {
      if (patch.state === undefined && patch.at === undefined && patch.snoozedUntil === undefined) throw new SaveSphereError('invalid', 'Name what to change.');
      if (patch.state === 'snoozed' && (patch.snoozedUntil === undefined || patch.snoozedUntil === null)) throw new SaveSphereError('invalid', 'A snooze needs the time it ends.');
      if (patch.snoozedUntil !== undefined && patch.snoozedUntil !== null && isoOf(patch.snoozedUntil) === null) throw new SaveSphereError('invalid', 'The snooze time is not a valid date.');
      const moved = patch.at === undefined ? undefined : isoOf(patch.at);
      if (patch.at !== undefined && moved === null) throw new SaveSphereError('invalid', 'The reminder time is not a valid date.');
      return commit(ctx, () => {
        const row = loadRow(id);
        if (row === undefined) throw new SaveSphereError('not-found', 'That reminder does not exist.');
        if (moved !== undefined && row.kind !== 'custom') throw new SaveSphereError('invalid', 'Only a custom reminder can be moved: a derived one follows its task.');
        const now = options.now ?? ctx.now();
        const nowIso = iso(now);
        const stored = toPortable(row);
        let candidate: Reminder = stored;
        if (moved !== undefined && moved !== null && moved !== stored.at) {
          const { snoozedUntil: _gone, ...rest } = stored;
          void _gone;
          candidate = { ...rest, at: moved, state: 'pending', updatedAt: nowIso };
        }
        // A replica operation (`asVersion`) is a VERSION of the row stamped `nowIso`, built from what the update says and not from a transition applied to the stored state: the merge alone then decides (last writer wins by
        // `updatedAt`, an equal instant the higher state rank), so an older dismissal against a newer snooze or fire gives the same row in either arrival order.
        if (patch.state !== undefined && options.asVersion === true) {
          const { snoozedUntil: _gone, ...rest } = candidate;
          void _gone;
          candidate = patch.state === 'snoozed'
            ? { ...rest, state: 'snoozed', snoozedUntil: isoOf(patch.snoozedUntil as string) as string, updatedAt: nowIso }
            : { ...rest, state: patch.state, updatedAt: nowIso };
        } else if (patch.state === 'snoozed') candidate = snooze(candidate, isoOf(patch.snoozedUntil as string) as string, nowIso);
        else if (patch.state === 'dismissed') candidate = dismiss(candidate, nowIso);
        else if (patch.state === 'fired') candidate = markFired(candidate, nowIso);
        else if (patch.state === 'pending' && candidate.state !== 'pending') {
          const { snoozedUntil: _gone, ...rest } = candidate;
          void _gone;
          candidate = { ...rest, state: 'pending', updatedAt: nowIso };
        }
        const merged = mergeReminder(stored, candidate);
        if (same(merged, stored)) return toReminderRecord(row);
        putRow(merged, now, deviceIdOf(actor), row);
        auditEvent(ctx, { event: 'savesphere.reminder-updated', actor, at: now, dedupeKey: `reminder.updated:${id}:${row.revision + 1}`, detail: { reminderId: id, itemId: row.item_id, state: merged.state } });
        return toReminderRecord(loadRow(id)!);
      });
    },

    delete(id, actor) {
      return commit(ctx, () => {
        const row = loadRow(id);
        if (row === undefined) throw new SaveSphereError('not-found', 'That reminder does not exist.');
        if (row.kind !== 'custom') throw new SaveSphereError('invalid', 'A derived reminder follows its task: dismiss it instead.');
        const now = ctx.now();
        dropRow(row, now, deviceIdOf(actor));
        auditEvent(ctx, { event: 'savesphere.reminder-deleted', actor, at: now, dedupeKey: `reminder.deleted:${id}:${row.revision + 1}`, detail: { reminderId: id, itemId: row.item_id } });
        return { id, deleted: true };
      });
    },

    recomputeTask,

    reschedule(change, actor) {
      if (change.kind === 'zone-changed' && change.newTz === undefined) throw new SaveSphereError('invalid', 'A zone change needs the new time zone.');
      if (change.newTz !== undefined && !isValidTimeZone(change.newTz)) throw new SaveSphereError('invalid', 'That is not a time zone this Hub knows.');
      return commit(ctx, () => {
        if (change.kind === 'zone-changed' && change.newTz !== undefined && readReminderSettings(db).ownerTimeZone !== change.newTz) writeReminderSettings(ctx, { ownerTimeZone: change.newTz }, actor);
        const result = recomputeAll({ keepResolved: change.kind === 'zone-changed' }, actor);
        const at = ctx.now();
        auditEvent(ctx, { event: 'savesphere.reminder-updated', actor, at, dedupeKey: `reminder.rescheduled:${ctx.newId()}`, detail: { kind: change.kind, tasks: result.tasks, upserted: result.upserted, removed: result.removed } });
        return result;
      });
    },

    settings: () => readReminderSettings(db),

    updateSettings(input, actor) {
      return commit(ctx, () => {
        const before = readReminderSettings(db);
        const settings = writeReminderSettings(ctx, input, actor);
        const recomputed = recomputeAll({ keepResolved: settings.ownerTimeZone !== before.ownerTimeZone }, actor);
        return { settings, recomputed };
      });
    },
  };
}


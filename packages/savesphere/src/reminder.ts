import { REMINDERS_PER_ITEM_LIMIT } from './limits.js';
import { instantToZonedWall, zonedDateTimeToInstant } from './task.js';
import type { TaskStatus } from './task.js';

/**
 * Reminders (32-SS5, Milestone 1016, PD-248, amended by the Milestone 1004 spike): rows derived on every client from a task's `due` and the owner's default offsets, plus custom reminders on any item. Pure and
 * deterministic: `now` is an ISO instant the caller passes, a zone is an IANA name, and the only host facility is `Intl.DateTimeFormat`.
 *
 * - `at` is ALWAYS an absolute UTC instant. A reminder derived from a local time (the 09:00 of an all-day task in the owner's zone) must be recomputed when the owner's zone or the device clock changes
 *   (`reschedulePlan`); a reminder derived from a task due that is itself an instant never moves with the zone.
 * - Reminder ids of derived rows are deterministic (`rem:<itemId>:<kind>:<offsetMinutes>`), so two offline replicas derive the same rows and merge instead of duplicating.
 * - A reminder that already fired or was dismissed stays so while its instant is unchanged; a changed due reschedules it to `pending`. Quiet hours DEFER delivery to the end of the window and never drop a reminder.
 * - Snooze, dismiss and fire are field updates merged last-writer-wins by `updatedAt` (`mergeReminder`); a reminder fired on one replica may fire once more on another until the next sync.
 */

export const REMINDER_KINDS = ['due', 'before', 'custom'] as const;
export type ReminderKind = (typeof REMINDER_KINDS)[number];
export const REMINDER_STATES = ['pending', 'fired', 'snoozed', 'dismissed'] as const;
export type ReminderState = (typeof REMINDER_STATES)[number];

export interface Reminder {
  id: string;
  itemId: string;
  kind: ReminderKind;
  /** The absolute UTC instant, `YYYY-MM-DDTHH:MM:SS(.sss)Z`. */
  at: string;
  state: ReminderState;
  /** Present while `state` is `snoozed`: the instant the snooze ends. */
  snoozedUntil?: string;
  updatedAt: string;
}

export interface QuietHours {
  /** `HH:mm`, local to `tz`. */
  start: string;
  end: string;
  tz: string;
}

export interface ReminderSettings {
  /** Minutes before the due at which a reminder fires: `0` is the due reminder (kind `due`), above 0 a `before` reminder. At most `REMINDERS_PER_ITEM_LIMIT`, each 0 to 525,600. */
  defaultOffsetsMinutes: number[];
  /** The owner's zone: where an all-day task's local time is read. */
  ownerTz: string;
  /** The local time an all-day (date-only) task is reminded at; default `09:00`. */
  allDayTime?: string;
  /** A window in which nothing is delivered. May span midnight. Equal start and end mean none. */
  quietHours?: QuietHours;
}

/** The task fields reminders derive from. `due` is a date (`YYYY-MM-DD`, all-day) or a UTC instant. */
export interface ReminderTask {
  id: string;
  status: TaskStatus;
  due: string | null;
}

export const REMINDER_OFFSET_MAX_MINUTES = 525_600;
export const DEFAULT_ALL_DAY_TIME = '09:00';

const MINUTE = 60_000;
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export const reminderId = (itemId: string, kind: 'due' | 'before', offsetMinutes: number): string => `rem:${itemId}:${kind}:${offsetMinutes}`;

const minutesOf = (hhmm: string): number | null => {
  const m = HHMM.exec(hhmm);
  return m === null ? null : Number(m[1]) * 60 + Number(m[2]);
};

const validZone = (tz: unknown): boolean => {
  if (typeof tz !== 'string' || tz === '') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export type ReminderSettingsError = 'offsets' | 'owner-tz' | 'all-day-time' | 'quiet-hours';

/** The first problem of a settings value (the Hub validates the owner's settings with it), or `null`. */
export function validateReminderSettings(settings: ReminderSettings): ReminderSettingsError | null {
  const offsets = settings.defaultOffsetsMinutes;
  if (!Array.isArray(offsets) || offsets.length > REMINDERS_PER_ITEM_LIMIT || !offsets.every((o) => Number.isInteger(o) && o >= 0 && o <= REMINDER_OFFSET_MAX_MINUTES) || new Set(offsets).size !== offsets.length) return 'offsets';
  if (!validZone(settings.ownerTz)) return 'owner-tz';
  if (settings.allDayTime !== undefined && minutesOf(settings.allDayTime) === null) return 'all-day-time';
  const q = settings.quietHours;
  if (q !== undefined && (minutesOf(q.start) === null || minutesOf(q.end) === null || !validZone(q.tz))) return 'quiet-hours';
  return null;
}

// ---- Derivation ---------------------------------------------------------------------------------------------------------------------------------------

/** The instant a task is due at: a UTC instant is itself, an all-day date is `allDayTime` in `tz`. `null` for an unreadable due. */
export function dueInstantOf(due: string, tz: string, allDayTime: string = DEFAULT_ALL_DAY_TIME): number | null {
  if (DATE_ONLY.test(due)) {
    const iso = zonedDateTimeToInstant(due, minutesOf(allDayTime) === null ? DEFAULT_ALL_DAY_TIME : allDayTime, tz);
    return iso === null ? null : Date.parse(iso);
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(due)) return null;
  const ms = Date.parse(due);
  return Number.isNaN(ms) ? null : ms;
}

export interface ReminderPlan {
  /** The derived due and before reminders the task now has, with unchanged existing rows carried over as they are. Upsert the rows that differ from what is stored. */
  reminders: Reminder[];
  /** Ids of stored derived rows (due and before) that no longer apply: the task completed, lost its due, or an offset was removed. */
  removeIds: string[];
}

export interface ComputeRemindersOptions {
  /** On a zone change: a fired, dismissed or snoozed reminder keeps its state while its instant moves (the owner is not alerted twice for travelling). Default false: a changed instant resets to pending. */
  keepResolved?: boolean;
}

const isDerivedKind = (kind: ReminderKind): boolean => kind === 'due' || kind === 'before';

/**
 * Derives the reminders of one task from its due and the owner's default offsets. A done or cancelled task, or one with no readable due, has none (its stored derived rows are listed in `removeIds`).
 * Custom reminders are never touched. An existing row with the same id and the same instant is preserved whatever its state; a different instant resets it to `pending` (the due changed: PD-248 amendment).
 */
export function computeTaskReminders(task: ReminderTask, settings: ReminderSettings, existing: readonly Reminder[], now: string, options: ComputeRemindersOptions = {}): ReminderPlan {
  const mine = existing.filter((r) => r.itemId === task.id);
  const customCount = mine.filter((r) => r.kind === 'custom').length;
  const desired: Reminder[] = [];
  const base = task.due === null || task.status === 'done' || task.status === 'cancelled' ? null : dueInstantOf(task.due, settings.ownerTz, settings.allDayTime);
  if (base !== null) {
    const offsets = [...new Set(settings.defaultOffsetsMinutes.filter((o) => Number.isInteger(o) && o >= 0 && o <= REMINDER_OFFSET_MAX_MINUTES))].sort((a, b) => a - b).slice(0, Math.max(0, REMINDERS_PER_ITEM_LIMIT - customCount));
    for (const offset of offsets) {
      const kind = offset === 0 ? 'due' : 'before';
      const id = reminderId(task.id, kind, offset);
      const at = new Date(base - offset * MINUTE).toISOString();
      const have = mine.find((r) => r.id === id);
      if (have !== undefined && Date.parse(have.at) === Date.parse(at)) desired.push(have);
      else if (have !== undefined && options.keepResolved === true && have.state !== 'pending') desired.push({ ...have, at, updatedAt: now });
      else desired.push({ id, itemId: task.id, kind, at, state: 'pending', updatedAt: now });
    }
  }
  const keep = new Set(desired.map((r) => r.id));
  const removeIds = mine.filter((r) => isDerivedKind(r.kind) && !keep.has(r.id)).map((r) => r.id).sort();
  return { reminders: desired, removeIds };
}

export interface RescheduleChange {
  /** `time-set`: the device clock jumped (instants are unchanged, the client re-arms its alarms). `zone-changed`: the owner's or device zone changed (`newTz` is the new owner zone). `due-changed`: tasks were edited. */
  kind: 'time-set' | 'zone-changed' | 'due-changed';
  newTz?: string;
}

export interface ReschedulePlan extends ReminderPlan {
  /** The instants the client must (re)arm with the operating system: pending and snoozed reminders of the result whose delivery time (quiet hours applied) is after `now`, soonest first. */
  rearm: Array<{ id: string; at: string }>;
}

/**
 * What a client does when the time or the time zone changed (the 1004 amendment: instants are absolute, so a local-time reminder is recomputed). Runs `computeTaskReminders` over every task with the new zone
 * and returns the rows to upsert, the rows to remove and the alarms to re-arm. Reminders of tasks not listed (and every custom reminder) are carried through unchanged into `rearm` only.
 */
export function reschedulePlan(tasks: readonly ReminderTask[], reminders: readonly Reminder[], settings: ReminderSettings, change: RescheduleChange, now: string): ReschedulePlan {
  const effective: ReminderSettings = change.kind === 'zone-changed' && change.newTz !== undefined && validZone(change.newTz) ? { ...settings, ownerTz: change.newTz } : settings;
  const options: ComputeRemindersOptions = { keepResolved: change.kind === 'zone-changed' };
  const out = new Map(reminders.map((r) => [r.id, r]));
  const removeIds: string[] = [];
  const changed: Reminder[] = [];
  for (const task of tasks) {
    const plan = computeTaskReminders(task, effective, reminders, now, options);
    for (const r of plan.reminders) {
      if (out.get(r.id) !== r) changed.push(r);
      out.set(r.id, r);
    }
    for (const id of plan.removeIds) {
      out.delete(id);
      removeIds.push(id);
    }
  }
  const nowMs = Date.parse(now);
  const rearm = [...out.values()]
    .filter((r) => r.state === 'pending' || r.state === 'snoozed')
    .map((r) => ({ id: r.id, ms: deliverAtMs(r, effective.quietHours) }))
    .filter((r) => r.ms > nowMs)
    .sort((a, b) => a.ms - b.ms || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((r) => ({ id: r.id, at: new Date(r.ms).toISOString() }));
  return { reminders: changed, removeIds: removeIds.sort(), rearm };
}

// ---- Delivery -----------------------------------------------------------------------------------------------------------------------------------------

/** The instant a reminder wants to be delivered at, before quiet hours: `at` for a pending one, `snoozedUntil` (or `at`) for a snoozed one. `NaN` for a fired or dismissed one or an unreadable instant. */
export function effectiveInstantMs(r: Reminder): number {
  if (r.state === 'pending') return Date.parse(r.at);
  if (r.state === 'snoozed') return Date.parse(r.snoozedUntil ?? r.at);
  return Number.NaN;
}

function wallMinutes(ms: number, tz: string): number | null {
  const wall = instantToZonedWall(new Date(ms).toISOString(), tz);
  return wall === null ? null : minutesOf(wall.time);
}

function windowOf(q: QuietHours | undefined): { start: number; end: number } | null {
  if (q === undefined) return null;
  const start = minutesOf(q.start);
  const end = minutesOf(q.end);
  return start === null || end === null || start === end ? null : { start, end };
}

/** True when the instant falls inside the quiet window, read as local wall time in the window's zone (so a DST change never moves the window). A window may span midnight. */
export function inQuietHours(ms: number, quiet: QuietHours | undefined): boolean {
  const w = windowOf(quiet);
  if (w === null || quiet === undefined || Number.isNaN(ms)) return false;
  const m = wallMinutes(ms, quiet.tz);
  if (m === null) return false;
  return w.start < w.end ? m >= w.start && m < w.end : m >= w.start || m < w.end;
}

/** The first instant at or after `ms` that is outside the quiet window (`ms` itself when it is not inside). */
export function quietHoursEndMs(ms: number, quiet: QuietHours | undefined): number {
  const w = windowOf(quiet);
  if (w === null || quiet === undefined || !inQuietHours(ms, quiet)) return ms;
  const wall = instantToZonedWall(new Date(ms).toISOString(), quiet.tz);
  if (wall === null) return ms;
  const m = minutesOf(wall.time)!;
  let date = wall.date;
  if (w.start > w.end && m >= w.start) {
    const next = new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000);
    date = next.toISOString().slice(0, 10);
  }
  const endText = quiet.end;
  const c = Date.parse(zonedDateTimeToInstant(date, endText, quiet.tz) ?? '');
  if (Number.isNaN(c)) return ms;
  // An overlap offers the end wall time twice: take the first occurrence that is after `ms`.
  const options = [c, c + 30 * MINUTE, c + 60 * MINUTE].filter((x) => x > ms && wallMinutes(x, quiet.tz) === w.end && !inQuietHours(x, quiet));
  if (options.length > 0) return Math.min(...options);
  // A gap swallowed the end wall time: the window ends at the first minute after the jump, before the shifted instant.
  let result = c;
  for (let i = 0; i < 180 && result - MINUTE > ms && !inQuietHours(result - MINUTE, quiet); i++) result -= MINUTE;
  return result > ms ? result : ms;
}

function deliverAtMs(r: Reminder, quiet: QuietHours | undefined): number {
  return quietHoursEndMs(effectiveInstantMs(r), quiet);
}

/** The instant a pending or snoozed reminder is delivered, after deferring past quiet hours (`null` for a fired or dismissed one). Use it to arm an operating-system alarm. */
export function deliverAt(r: Reminder, quiet?: QuietHours): string | null {
  const ms = deliverAtMs(r, quiet);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/**
 * The reminders to deliver at `now`: pending ones whose `at` has passed and snoozed ones whose snooze has ended, soonest first (then by id). While `now` is inside the quiet window nothing is returned; the
 * reminders stay pending and come back once the window has ended, so quiet hours defer and never drop.
 */
export function dueReminders(reminders: readonly Reminder[], now: string, quiet?: QuietHours): Reminder[] {
  const nowMs = Date.parse(now);
  if (Number.isNaN(nowMs) || inQuietHours(nowMs, quiet)) return [];
  return reminders
    .map((r) => ({ r, ms: effectiveInstantMs(r) }))
    .filter((x) => x.ms <= nowMs)
    .sort((a, b) => a.ms - b.ms || (a.r.id < b.r.id ? -1 : a.r.id > b.r.id ? 1 : 0))
    .map((x) => x.r);
}

// ---- State changes ----------------------------------------------------------------------------------------------------------------------------------------

const stripSnooze = (r: Reminder): Reminder => {
  const { snoozedUntil: _unused, ...rest } = r;
  void _unused;
  return rest;
};

/** Snoozes until an instant. A dismissed reminder stays dismissed; an unreadable `until` changes nothing. */
export function snooze(r: Reminder, until: string, now: string): Reminder {
  if (r.state === 'dismissed' || Number.isNaN(Date.parse(until))) return r;
  return { ...r, state: 'snoozed', snoozedUntil: until, updatedAt: now };
}

export function dismiss(r: Reminder, now: string): Reminder {
  return r.state === 'dismissed' ? r : { ...stripSnooze(r), state: 'dismissed', updatedAt: now };
}

/** Marks a reminder fired. A dismissed one stays dismissed, and one already fired is unchanged. */
export function markFired(r: Reminder, now: string): Reminder {
  return r.state === 'dismissed' || r.state === 'fired' ? r : { ...stripSnooze(r), state: 'fired', updatedAt: now };
}

// ---- Merge ----------------------------------------------------------------------------------------------------------------------------------------------

const STATE_RANK: Record<ReminderState, number> = { pending: 0, snoozed: 1, fired: 2, dismissed: 3 };

function compareReminders(a: Reminder, b: Reminder): number {
  const ta = Date.parse(a.updatedAt);
  const tb = Date.parse(b.updatedAt);
  const na = Number.isNaN(ta) ? -Infinity : ta;
  const nb = Number.isNaN(tb) ? -Infinity : tb;
  if (na !== nb) return na < nb ? -1 : 1;
  if (STATE_RANK[a.state] !== STATE_RANK[b.state]) return STATE_RANK[a.state] < STATE_RANK[b.state] ? -1 : 1;
  for (const [x, y] of [[a.at, b.at], [a.snoozedUntil ?? '', b.snoozedUntil ?? ''], [a.kind, b.kind], [a.itemId, b.itemId], [a.updatedAt, b.updatedAt]] as const) {
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/**
 * Merges two versions of one reminder row, last writer wins by `updatedAt`; at an equal instant the higher state wins (dismissed, then fired, then snoozed, then pending), and a total order over the remaining
 * fields breaks any further tie. Deterministic, commutative, associative and idempotent: replicas converge whatever order they merge in.
 */
export function mergeReminder(a: Reminder, b: Reminder): Reminder {
  return compareReminders(a, b) >= 0 ? a : b;
}

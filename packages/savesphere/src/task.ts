import { TASK_COMPLETION_LOG_LIMIT } from './limits.js';

/**
 * Tasks (32-SS5, Milestone 1015, PD-247). Pure, deterministic helpers over the built-in task properties (`builtin:task:status`, `due`, `completed_at`, ...): completion and its undo, the completion log's
 * prune and union merge, the time-zone helpers and the Agenda buckets. Nothing reads a clock or a time zone from the host: `now` is an ISO instant the caller passes, the zone is an IANA name, and the only host
 * facility is `Intl.DateTimeFormat` (a JavaScript built-in). Recurrence arithmetic is Milestone 1016: `completeTask` takes the next-occurrence function as an injected callback.
 */

export const TASK_STATUSES = ['todo', 'doing', 'done', 'cancelled'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** The seeded select options are low, medium and high; "none" is the property being unset. */
export const TASK_PRIORITIES = ['none', 'low', 'medium', 'high'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const isTaskStatus = (value: unknown): value is TaskStatus => typeof value === 'string' && (TASK_STATUSES as readonly string[]).includes(value);
export const isTaskPriority = (value: unknown): value is TaskPriority => typeof value === 'string' && (TASK_PRIORITIES as readonly string[]).includes(value);

/** The status option id a priority is stored as, or `null` for none (the property is cleared). */
export const priorityOptionId = (priority: TaskPriority): 'low' | 'medium' | 'high' | null => (priority === 'none' ? null : priority);

/** A date (`YYYY-MM-DD`, floating all-day) or a UTC instant (`YYYY-MM-DDTHH:MM:SS[.sss]Z`), the two forms a `date` property stores. */
export type TaskDate = string;

/** The task fields completion reads. `completedAt` is `completed_at`. */
export interface TaskSnapshot {
  status: TaskStatus;
  due: TaskDate | null;
  completedAt: string | null;
}

export interface TaskRef extends TaskSnapshot {
  id: string;
}

/** One completion log row (`task_completions`): the task, when it was completed, and the due value it satisfied. */
export interface TaskCompletionRecord {
  id: string;
  taskId: string;
  completedAt: string;
  satisfiedDue: TaskDate | null;
}

/** The property writes a completion or an undo makes. `due` is present only when it changes. */
export interface TaskChanges {
  status: TaskStatus;
  completed_at: string | null;
  due?: TaskDate | null;
}

export interface CompleteTaskOptions {
  /** The log record ID. Default `"<taskId>@<now>"`, deterministic, so two replicas completing the same task at the same instant write the same record. */
  id?: string;
  /** The next occurrence of a recurring task (Milestone 1016), from the due value it satisfied. `null` means the series has ended. Absent for a task that does not recur. */
  advanceDue?: (due: TaskDate | null) => TaskDate | null;
}

export interface TaskCompletion {
  changes: TaskChanges;
  record: TaskCompletionRecord;
  /** The values to restore on undo: pass it to `uncompleteTask`. */
  previous: TaskSnapshot;
  /** True when a recurring task moved on to its next occurrence instead of becoming done. */
  advanced: boolean;
}

/**
 * Completes a task. A task that does not recur becomes `done` with `completed_at = now`. A recurring task (a callback that returns the next due) stays ONE item: `due` advances, the status returns to `todo`, and
 * `completed_at` records the latest completion. The log record carries the due value that was satisfied. A callback that returns `null` (the series is over) completes the task for good.
 */
export function completeTask(task: TaskRef, now: string, options: CompleteTaskOptions = {}): TaskCompletion {
  const record: TaskCompletionRecord = { id: options.id ?? `${task.id}@${now}`, taskId: task.id, completedAt: now, satisfiedDue: task.due };
  const previous: TaskSnapshot = { status: task.status, due: task.due, completedAt: task.completedAt };
  const next = options.advanceDue === undefined ? null : options.advanceDue(task.due);
  if (next !== null) return { changes: { status: 'todo', completed_at: now, due: next }, record, previous, advanced: true };
  return { changes: { status: 'done', completed_at: now }, record, previous, advanced: false };
}

export interface TaskUncompletion {
  changes: TaskChanges;
  /** The completion record the undo withdraws from the owner's view. */
  removeCompletionId: string;
}

/** Undoes a completion: restores the status, `completed_at` and `due` the task had before. */
export function uncompleteTask(previous: TaskSnapshot, record: TaskCompletionRecord): TaskUncompletion {
  return { changes: { status: previous.status, completed_at: previous.completedAt, due: previous.due }, removeCompletionId: record.id };
}

const byCompletion = (a: TaskCompletionRecord, b: TaskCompletionRecord): number =>
  a.completedAt < b.completedAt ? -1 : a.completedAt > b.completedAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** Keeps the newest `limit` records of each task (by `completedAt`, then ID). Returns every kept record in ascending (`completedAt`, ID) order. */
export function pruneCompletions(records: readonly TaskCompletionRecord[], limit: number = TASK_COMPLETION_LOG_LIMIT): TaskCompletionRecord[] {
  const byTask = new Map<string, TaskCompletionRecord[]>();
  for (const record of records) {
    const list = byTask.get(record.taskId);
    if (list === undefined) byTask.set(record.taskId, [record]);
    else list.push(record);
  }
  const kept: TaskCompletionRecord[] = [];
  for (const list of byTask.values()) {
    list.sort(byCompletion);
    for (const record of limit >= list.length ? list : list.slice(list.length - Math.max(0, limit))) kept.push(record);
  }
  return kept.sort(byCompletion);
}

const recordKey = (r: TaskCompletionRecord): string => `${r.taskId}\u0000${r.completedAt}\u0000${r.satisfiedDue ?? ''}`;

/**
 * The append-only union of two completion logs by record ID, pruned to the per-task limit, in ascending (`completedAt`, ID) order. Idempotent, commutative and associative (pruning keeps each task's newest records,
 * which is a function of the union). Two records with one ID that disagree (which only a buggy writer produces) resolve to the one whose content sorts first, so the result never depends on argument order.
 */
export function mergeCompletionLogs(a: readonly TaskCompletionRecord[], b: readonly TaskCompletionRecord[], limit: number = TASK_COMPLETION_LOG_LIMIT): TaskCompletionRecord[] {
  const byId = new Map<string, TaskCompletionRecord>();
  for (const record of [...a, ...b]) {
    const have = byId.get(record.id);
    if (have === undefined || recordKey(record) < recordKey(have)) byId.set(record.id, record);
  }
  return pruneCompletions([...byId.values()], limit);
}

/** The Agenda bucket of a task (PD-247). */
export type AgendaBucket = 'overdue' | 'today' | 'upcoming' | 'no-date' | 'done';

/** The local calendar date (`YYYY-MM-DD`) of an instant in an IANA zone. Injectable so a host with its own zone database can replace it. */
export type LocalDateOf = (instantIso: string, tz: string) => string;

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

/** `Intl.DateTimeFormat` based default of `LocalDateOf`. An unknown zone falls back to UTC rather than throwing. */
export const defaultLocalDateOf: LocalDateOf = (instantIso, tz) => {
  const ms = Date.parse(instantIso);
  if (Number.isNaN(ms)) return '';
  const parts = zonedParts(ms, tz);
  return `${pad(parts.year, 4)}-${pad(parts.month, 2)}-${pad(parts.day, 2)}`;
};

const pad = (n: number, width: number): string => String(n).padStart(width, '0');

interface ZonedParts { year: number; month: number; day: number; hour: number; minute: number; second: number }

/**
 * One formatter per zone. Constructing an `Intl.DateTimeFormat` costs tens of microseconds, and the resurfacing engine reads the local date of EVERY item (50,000 on the PD-255 corpus): a formatter built per call
 * made `computeResurfacing` take 3.5 s there (Milestone 1046); with the cache it is a few hundred milliseconds. The map is bounded (a hostile zone string cannot grow it without limit).
 */
const ZONE_FORMATTERS = new Map<string, Intl.DateTimeFormat>();
const ZONE_FORMATTERS_MAX = 64;

function formatterFor(tz: string): Intl.DateTimeFormat {
  const known = ZONE_FORMATTERS.get(tz);
  if (known !== undefined) return known;
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    format = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
  if (ZONE_FORMATTERS.size >= ZONE_FORMATTERS_MAX) ZONE_FORMATTERS.clear();
  ZONE_FORMATTERS.set(tz, format);
  return format;
}

function zonedParts(ms: number, tz: string): ZonedParts {
  const format = formatterFor(tz);
  const out: ZonedParts = { year: 0, month: 0, day: 0, hour: 0, minute: 0, second: 0 };
  for (const part of format.formatToParts(new Date(ms))) {
    if (part.type in out) out[part.type as keyof ZonedParts] = Number(part.value);
  }
  return out;
}

/** The local wall-clock date (`YYYY-MM-DD`) and time (`HH:mm`, seconds dropped) of an instant in an IANA zone, or `null` for an unreadable instant. An unknown zone is read as UTC. */
export function instantToZonedWall(instantIso: string, tz: string): { date: string; time: string } | null {
  const ms = Date.parse(instantIso);
  if (Number.isNaN(ms)) return null;
  const p = zonedParts(ms, tz);
  return { date: `${pad(p.year, 4)}-${pad(p.month, 2)}-${pad(p.day, 2)}`, time: `${pad(p.hour, 2)}:${pad(p.minute, 2)}` };
}

/**
 * The UTC instant (`YYYY-MM-DDTHH:MM:00.000Z`) of a local date and time in an IANA zone, or `null` for a malformed input. A time that falls in a DST gap resolves to the instant after the gap; one that occurs twice
 * resolves to the first occurrence. An unknown zone is read as UTC.
 */
export function zonedDateTimeToInstant(date: string, time: string, tz: string): string | null {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const tm = /^(\d{2}):(\d{2})$/.exec(time);
  if (dm === null || tm === null) return null;
  const [y, mo, d, h, mi] = [Number(dm[1]), Number(dm[2]), Number(dm[3]), Number(tm[1]), Number(tm[2])];
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  if (Number.isNaN(wall) || new Date(wall).getUTCDate() !== d || h > 23 || mi > 59) return null;
  const offsetAt = (ms: number): number => {
    const p = zonedParts(ms, tz);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
  };
  // The offsets in force a day before and a day after the wall time bracket any single transition; a candidate is valid when it reads back as the wall time.
  const before = wall - offsetAt(wall - 86_400_000);
  const after = wall - offsetAt(wall + 86_400_000);
  const roundTrips = (ms: number): boolean => {
    const p = zonedParts(ms, tz);
    return p.year === y && p.month === mo && p.day === d && p.hour === h && p.minute === mi;
  };
  const valid = [before, after].filter(roundTrips);
  // Overlap: both are valid, take the first. Gap: neither is, take the offset from before the gap (the instant after the gap).
  const pick = valid.length > 0 ? Math.min(...valid) : before;
  return new Date(pick).toISOString();
}

/**
 * The Agenda bucket of a task at `now` in `tz`. A done or cancelled task is `done`. A date-only due compares by local calendar date (before today is overdue, today is today); an instant due is overdue once it has
 * passed, otherwise it is today or upcoming by its local date. A task with no (or an unreadable) due is `no-date`.
 */
export function bucketOf(task: { status: TaskStatus; due: TaskDate | null }, now: string, tz: string, localDateOf: LocalDateOf = defaultLocalDateOf): AgendaBucket {
  if (task.status === 'done' || task.status === 'cancelled') return 'done';
  const due = task.due;
  if (due === null) return 'no-date';
  const today = localDateOf(now, tz);
  if (DATE_ONLY_RE.test(due)) {
    const ms = Date.parse(`${due}T00:00:00Z`);
    if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== due) return 'no-date';
    return due < today ? 'overdue' : due === today ? 'today' : 'upcoming';
  }
  if (!INSTANT_RE.test(due) || Number.isNaN(Date.parse(due)) || Number.isNaN(Date.parse(now)) || new Date(Date.parse(due)).toISOString().slice(0, 10) !== due.slice(0, 10)) return 'no-date';
  if (Date.parse(due) < Date.parse(now)) return 'overdue';
  const dueDay = localDateOf(due, tz);
  return dueDay === today ? 'today' : 'upcoming';
}

export const isOverdue = (task: { status: TaskStatus; due: TaskDate | null }, now: string, tz: string, localDateOf?: LocalDateOf): boolean => bucketOf(task, now, tz, localDateOf) === 'overdue';
export const isDueToday = (task: { status: TaskStatus; due: TaskDate | null }, now: string, tz: string, localDateOf?: LocalDateOf): boolean => bucketOf(task, now, tz, localDateOf) === 'today';

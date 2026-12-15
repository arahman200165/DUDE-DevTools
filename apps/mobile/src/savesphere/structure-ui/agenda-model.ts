import { QUICK_ADD_MAX_LENGTH, TITLE_MAX_LENGTH } from '@dude-devtools/savesphere/limits';
import { parseQuickAdd } from '@dude-devtools/savesphere/quick-add';
import type { QuickAddResult } from '@dude-devtools/savesphere/quick-add';
import { RECURRENCE_PROPERTY_ID, formatRecurrence, parseRecurrencePhrase } from '@dude-devtools/savesphere/recurrence';
import { defaultLocalDateOf, priorityOptionId, zonedDateTimeToInstant } from '@dude-devtools/savesphere/task';
import type { AgendaBucket, TaskPriority, TaskStatus } from '@dude-devtools/savesphere/task';
import type { Agenda, AgendaTask } from '../structure-reads';

/** Pure view-models of the Android Agenda screen (32-SS5, Milestone 1021; PD-247): the bucket rail, a task row with its spoken label, the due words and the quick add preview. No React, no replica. */

export const PROP_STATUS = 'builtin:task:status';
export const PROP_DUE = 'builtin:task:due';
export const PROP_PRIORITY = 'builtin:task:priority';

/** How long Undo stays offered after a complete or skip (the web's window). */
export const UNDO_WINDOW_MS = 10_000;

export interface BucketInfo { readonly id: AgendaBucket; readonly label: string; readonly empty: string }
export const AGENDA_BUCKETS: readonly BucketInfo[] = [
  { id: 'today', label: 'Today', empty: 'Nothing is due today.' },
  { id: 'upcoming', label: 'Upcoming', empty: 'Nothing is due after today.' },
  { id: 'overdue', label: 'Overdue', empty: 'Nothing is overdue.' },
  { id: 'no-date', label: 'No date', empty: 'Every open task has a due date.' },
  { id: 'done', label: 'Done', empty: 'No task has been completed yet.' },
];

export const PRIORITY_LABELS: Readonly<Record<TaskPriority, string>> = { none: 'No priority', low: 'Low priority', medium: 'Medium priority', high: 'High priority' };
export const STATUS_LABELS: Readonly<Record<TaskStatus, string>> = { todo: 'To do', doing: 'Doing', done: 'Done', cancelled: 'Cancelled' };

/** The owner's IANA zone. Hermes ships `Intl`; UTC where it does not say. */
export function deviceTimeZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}

// ---- Dates ----------------------------------------------------------------------------------------------------------------------------------------

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
const utcOf = (date: string): number => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));
const addDays = (date: string, n: number): string => new Date(utcOf(date) + n * DAY_MS).toISOString().slice(0, 10);

export const localToday = (nowIso: string, tz: string): string => defaultLocalDateOf(nowIso, tz);

function dayWords(date: string, today: string): string {
  if (date === today) return 'Today';
  if (date === addDays(today, 1)) return 'Tomorrow';
  if (date === addDays(today, -1)) return 'Yesterday';
  const sameYear = date.slice(0, 4) === today.slice(0, 4);
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) }).format(new Date(utcOf(date)));
}

function timeIn(ms: number, tz: string): string {
  const options = { hour: 'numeric', minute: '2-digit' } as const;
  try { return new Intl.DateTimeFormat('en-US', { timeZone: tz, ...options }).format(new Date(ms)); } catch { return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options }).format(new Date(ms)); }
}

/** "Today", "Tomorrow", "Mon, Dec 21", with the local time for a due that has one ("Today 5:00 PM"). Null for no due. */
export function formatDue(due: string | null, nowIso: string, tz: string): string | null {
  if (due === null) return null;
  const today = localToday(nowIso, tz);
  if (DATE_ONLY.test(due)) return dayWords(due, today);
  const ms = Date.parse(due);
  if (Number.isNaN(ms)) return null;
  return `${dayWords(localToday(due, tz), today)} ${timeIn(ms, tz)}`;
}

// ---- Rows -----------------------------------------------------------------------------------------------------------------------------------------

export interface TaskRowModel {
  readonly itemId: string;
  readonly title: string;
  readonly done: boolean;
  readonly dueLabel: string | null;
  readonly priorityLabel: string | null;
  readonly repeats: boolean;
  /** The row's meta line: the due words, the priority and "repeats", joined. */
  readonly meta: string;
  readonly accessibilityLabel: string;
  /** Skip is offered for an open repeating task only. */
  readonly canSkip: boolean;
  readonly canComplete: boolean;
}

const finished = (status: TaskStatus): boolean => status === 'done' || status === 'cancelled';

export function taskRow(task: AgendaTask, now: string, tz: string): TaskRowModel {
  const done = finished(task.status);
  const dueLabel = formatDue(task.due, now, tz);
  const priority = task.priority === null || task.priority === 'none' ? null : (task.priority as TaskPriority);
  const priorityLabel = priority === null || !(priority in PRIORITY_LABELS) ? null : PRIORITY_LABELS[priority];
  const repeats = task.recurrence !== null;
  const meta = [dueLabel === null ? null : `Due ${dueLabel}`, priorityLabel, repeats ? 'Repeats' : null, done ? STATUS_LABELS[task.status] : null].filter((part): part is string => part !== null).join(' · ');
  const title = task.title.trim() === '' ? 'Untitled task' : task.title;
  return { itemId: task.itemId, title, done, dueLabel, priorityLabel, repeats, meta, accessibilityLabel: `${title}${meta === '' ? '' : `. ${meta}`}`, canSkip: !done && repeats, canComplete: !done };
}

export interface BucketModel { readonly info: BucketInfo; readonly count: number; readonly rows: readonly TaskRowModel[] }

/** The five buckets in rail order, each with its full count (the agenda read caps the rows, never the counts) and its rows. */
export function bucketModels(agenda: Agenda): readonly BucketModel[] {
  return AGENDA_BUCKETS.map(info => ({ info, count: agenda.counts[info.id], rows: agenda.buckets[info.id].map(task => taskRow(task, agenda.now, agenda.tz)) }));
}

export const bucketTabLabel = (model: BucketModel): string => `${model.info.label}, ${model.count}`;

/** The bucket to open first: Overdue when something is, else Today. */
export function firstBucket(agenda: Agenda): AgendaBucket {
  return agenda.counts.overdue > 0 ? 'overdue' : 'today';
}

export function completionMessage(title: string, advanced: boolean): string {
  return advanced ? `Done “${title}”. It repeats, so the next one is scheduled.` : `Done “${title}”.`;
}
export const skipMessage = (title: string): string => `Skipped “${title}”.`;

// ---- Quick add ------------------------------------------------------------------------------------------------------------------------------------

export interface TaskWrite { readonly propertyId: string; readonly value: string }

export interface QuickAddPreview {
  readonly title: string;
  readonly chips: readonly string[];
  readonly canSave: boolean;
  readonly problem: string | null;
  /** The property writes that follow creating the task: status, then due, priority and recurrence when present. */
  readonly writes: readonly TaskWrite[];
}

const EMPTY: QuickAddPreview = { title: '', chips: [], canSave: false, problem: null, writes: [] };

function dueOf(parsed: QuickAddResult, tz: string): string | null {
  if (parsed.due === undefined) return null;
  if (parsed.due.time === undefined) return parsed.due.date;
  return zonedDateTimeToInstant(parsed.due.date, parsed.due.time, tz) ?? parsed.due.date;
}

/** What a typed phrase would become, parsed with the deterministic quick-add parser (the same one the Hub and the desktop use) and shown before anything is saved. */
export function quickAddPreview(text: string, context: { readonly now: string; readonly tz: string }): QuickAddPreview {
  if (text.trim() === '') return EMPTY;
  if (text.length > QUICK_ADD_MAX_LENGTH) return { ...EMPTY, problem: `That is longer than ${QUICK_ADD_MAX_LENGTH} characters. Shorten it, then add the task.` };
  const parsed = parseQuickAdd(text, context);
  const due = dueOf(parsed, context.tz);
  const dueLabel = formatDue(due, context.now, context.tz);
  const priority = parsed.priority === undefined || parsed.priority === 'none' ? null : parsed.priority;
  const phrase = parsed.recurrencePhrase ?? null;
  const rule = phrase === null ? null : parseRecurrencePhrase(phrase, parsed.due?.date ?? localToday(context.now, context.tz));
  const recurrence = rule === null ? null : formatRecurrence(rule);
  const chips: string[] = [];
  if (dueLabel !== null) chips.push(`Due ${dueLabel}`);
  if (priority !== null) chips.push(PRIORITY_LABELS[priority]);
  if (phrase !== null) chips.push(recurrence === null ? `Repeat not understood: ${phrase}` : `Repeats: ${phrase}`);
  const writes: TaskWrite[] = [{ propertyId: PROP_STATUS, value: 'todo' }];
  if (due !== null) writes.push({ propertyId: PROP_DUE, value: due });
  const option = priority === null ? null : priorityOptionId(priority);
  if (option !== null) writes.push({ propertyId: PROP_PRIORITY, value: option });
  if (recurrence !== null) writes.push({ propertyId: RECURRENCE_PROPERTY_ID, value: recurrence });
  const title = parsed.title.slice(0, TITLE_MAX_LENGTH).trim();
  return { title, chips, canSave: title !== '', problem: title === '' ? 'Add a title: the words left after the date, priority and repeat are taken out.' : null, writes };
}

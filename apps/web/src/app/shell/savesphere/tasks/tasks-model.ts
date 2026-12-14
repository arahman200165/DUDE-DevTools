import type { SaveSphereQueryCondition, SaveSphereQueryRequest, SaveSphereQueryRow, SaveSphereTasksSummary } from '@dude-devtools/contracts/hub';
import {
  QUICK_ADD_MAX_LENGTH, RECURRENCE_PROPERTY_ID, TITLE_MAX_LENGTH, bucketOf, defaultLocalDateOf, formatRecurrence, isTaskPriority, isTaskStatus, parseChecklistLine, parseQuickAdd,
  parseRecurrencePhrase, planTaskFromChecklist, priorityOptionId, zonedDateTimeToInstant,
  type AgendaBucket, type ChecklistLine, type QuickAddResult, type QuickAddToken, type TaskFromChecklist, type TaskPriority, type TaskStatus,
} from '@dude-devtools/savesphere';
import { summarizeRecurrence } from './recurrence/recurrence-model';

/**
 * The pure rules of Tasks on the web (32-SS5, Milestone 1015; PD-246, PD-247): the five Agenda buckets as ordinary PD-246 queries, a query row as a task, the quick-add preview the owner sees BEFORE saving,
 * the due date as the page edits it, and the convert-to-task plan of a checklist line. No signal, no Hub, no clock of its own (`now` and the time zone are passed in), so every function is testable alone.
 */

// ---- The built-in task properties ----------------------------------------------------------------------------------------------------------------

export const TASK_TYPE_ID = 'builtin:task';
export const PROP_STATUS = 'builtin:task:status';
export const PROP_DUE = 'builtin:task:due';
export const PROP_PRIORITY = 'builtin:task:priority';
export const PROP_COMPLETED_AT = 'builtin:task:completed_at';
/** The serialized recurrence rule (a text property, Milestone 1016, PD-248). */
export const PROP_RECURRENCE = RECURRENCE_PROPERTY_ID;

/** Rows per Agenda page (PD-247 surfaces: paged at 50). */
export const AGENDA_PAGE_SIZE = 50;
/** How long Undo is offered after a completion. */
export const UNDO_WINDOW_MS = 10_000;
/** The re-evaluation tick while the Agenda is visible. */
export const AGENDA_TICK_MS = 60_000;
export const SOFT_LIMIT_TEXT = 'You have more than 20,000 tasks. Nothing is blocked, but lists and the Agenda get slower. Complete or delete old tasks, or archive them.';

// ---- Agenda buckets -------------------------------------------------------------------------------------------------------------------------------

export interface BucketInfo { readonly id: AgendaBucket; readonly label: string; readonly empty: string }

/** The Agenda rail, in the order of PD-247. */
export const AGENDA_BUCKETS: readonly BucketInfo[] = [
  { id: 'today', label: 'Today', empty: 'Nothing is due today.' },
  { id: 'upcoming', label: 'Upcoming', empty: 'Nothing is due after today.' },
  { id: 'overdue', label: 'Overdue', empty: 'Nothing is overdue.' },
  { id: 'no-date', label: 'No date', empty: 'Every open task has a due date.' },
  { id: 'done', label: 'Done', empty: 'No task has been completed yet.' },
];

export const isAgendaBucket = (value: unknown): value is AgendaBucket => AGENDA_BUCKETS.some((bucket) => bucket.id === value);
export const bucketLabel = (id: AgendaBucket): string => AGENDA_BUCKETS.find((bucket) => bucket.id === id)?.label ?? id;

const VISIBLE = [PROP_STATUS, PROP_DUE, PROP_PRIORITY, PROP_COMPLETED_AT, PROP_RECURRENCE];
const kindIsTask: SaveSphereQueryCondition = { field: 'type', op: 'kind-is', values: ['task'] };
/** `is-not` matches an empty value, so a task with no status yet is open. */
const openStatus: SaveSphereQueryCondition[] = [
  { field: 'property', propertyId: PROP_STATUS, op: 'is-not', value: 'done' },
  { field: 'property', propertyId: PROP_STATUS, op: 'is-not', value: 'cancelled' },
];

/**
 * The query of one bucket (PD-246 over task items). Dates in the Hub's query model compare on the UTC day, so `today` is the owner's LOCAL calendar date (`YYYY-MM-DD`) passed as an absolute operand: a task
 * whose due is a date (an all-day task) is exact; one whose due is an instant lands in the bucket of its UTC day, and the row itself is re-read with the owner's zone (`taskOfRow`, `bucketOf`) for its overdue
 * styling. Open buckets sort by due date, oldest first (a task with no due sorts last); Done sorts by completion, newest first.
 */
export function agendaQuery(bucket: AgendaBucket, today: string, cursor: string | null = null): SaveSphereQueryRequest {
  const due = (op: 'before' | 'on' | 'after'): SaveSphereQueryCondition => ({ field: 'property', propertyId: PROP_DUE, op, value: today });
  const conditions: SaveSphereQueryCondition[] =
    bucket === 'done' ? [kindIsTask, { field: 'property', propertyId: PROP_STATUS, op: 'any-of', values: ['done', 'cancelled'] }]
    : bucket === 'today' ? [kindIsTask, ...openStatus, due('on')]
    : bucket === 'upcoming' ? [kindIsTask, ...openStatus, due('after')]
    : bucket === 'overdue' ? [kindIsTask, ...openStatus, due('before')]
    : [kindIsTask, ...openStatus, { field: 'property', propertyId: PROP_DUE, op: 'empty' }];
  const sorts: NonNullable<SaveSphereQueryRequest['sorts']> =
    bucket === 'done' ? [{ by: 'property', propertyId: PROP_COMPLETED_AT, dir: 'desc' }, { by: 'updated', dir: 'desc' }]
    : bucket === 'no-date' ? [{ by: 'created', dir: 'desc' }]
    : [{ by: 'property', propertyId: PROP_DUE, dir: 'asc' }, { by: 'title', dir: 'asc' }];
  return { source: { kind: 'all' }, text: '', filters: [{ mode: 'and', conditions }], sorts, group: null, visibleProperties: VISIBLE, pageSize: AGENDA_PAGE_SIZE, cursor };
}

/** The tasks a note's checklist lines became: every task item that links to the note. */
export function noteTasksQuery(noteId: string): SaveSphereQueryRequest {
  return {
    source: { kind: 'all' }, text: '', filters: [{ mode: 'and', conditions: [kindIsTask, { field: 'links', op: 'links-to', value: noteId }] }], sorts: [{ by: 'created', dir: 'asc' }],
    group: null, visibleProperties: [PROP_STATUS], pageSize: 200, cursor: null,
  };
}

// ---- A row as a task ------------------------------------------------------------------------------------------------------------------------------

export interface TaskView {
  readonly id: string;
  readonly title: string;
  readonly status: TaskStatus;
  readonly due: string | null;
  readonly priority: TaskPriority;
  readonly completedAt: string | null;
  /** The serialized recurrence rule, or null for a task that does not repeat. */
  readonly recurrence: string | null;
}

const asText = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

export function taskOfRow(row: SaveSphereQueryRow): TaskView {
  const status = row.values[PROP_STATUS];
  const priority = row.values[PROP_PRIORITY];
  return {
    id: row.item.id,
    title: row.item.title.trim() === '' ? 'Untitled task' : row.item.title,
    status: isTaskStatus(status) ? status : 'todo',
    due: asText(row.values[PROP_DUE]),
    priority: isTaskPriority(priority) ? priority : 'none',
    completedAt: asText(row.values[PROP_COMPLETED_AT]),
    recurrence: asText(row.values[PROP_RECURRENCE]),
  };
}

export const isDone = (task: Pick<TaskView, 'status'>): boolean => task.status === 'done' || task.status === 'cancelled';
export const isTaskOverdue = (task: Pick<TaskView, 'status' | 'due'>, now: string, tz: string): boolean => bucketOf(task, now, tz) === 'overdue';
export const PRIORITY_LABELS: Readonly<Record<TaskPriority, string>> = { none: 'No priority', low: 'Low priority', medium: 'Medium priority', high: 'High priority' };
export const STATUS_LABELS: Readonly<Record<TaskStatus, string>> = { todo: 'To do', doing: 'Doing', done: 'Done', cancelled: 'Cancelled' };

/** The owner's time zone, or UTC where the browser does not say. */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

// ---- Dates ----------------------------------------------------------------------------------------------------------------------------------------

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
const utcOf = (date: string): number => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));
const addDays = (date: string, n: number): string => new Date(utcOf(date) + n * DAY_MS).toISOString().slice(0, 10);

/** The local calendar date of an ISO instant in `tz`. */
export const localToday = (nowIso: string, tz: string): string => defaultLocalDateOf(nowIso, tz);

function dayWords(date: string, today: string): string {
  if (date === today) return 'Today';
  if (date === addDays(today, 1)) return 'Tomorrow';
  if (date === addDays(today, -1)) return 'Yesterday';
  const sameYear = date.slice(0, 4) === today.slice(0, 4);
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) }).format(new Date(utcOf(date)));
}

function formatIn(ms: number, tz: string, options: Intl.DateTimeFormatOptions, locale = 'en-US'): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat(locale, { timeZone: tz, ...options });
  } catch {
    return new Intl.DateTimeFormat(locale, { timeZone: 'UTC', ...options });
  }
}

/** "Today", "Tomorrow", "Mon, Dec 21", with the local time for a due that has one ("Today 5:00 PM"). Null for no due. */
export function formatDue(due: string | null, nowIso: string, tz: string): string | null {
  if (due === null) return null;
  const today = localToday(nowIso, tz);
  if (DATE_ONLY.test(due)) return dayWords(due, today);
  const ms = Date.parse(due);
  if (Number.isNaN(ms)) return null;
  return `${dayWords(localToday(due, tz), today)} ${formatIn(ms, tz, { hour: 'numeric', minute: '2-digit' }).format(new Date(ms))}`;
}

/** What the inline editor's two inputs hold for a due: the local date and the local `HH:mm` (empty for a date-only or missing due). */
export function inputsFromDue(due: string | null, tz: string): { date: string; time: string } {
  if (due === null) return { date: '', time: '' };
  if (DATE_ONLY.test(due)) return { date: due, time: '' };
  const ms = Date.parse(due);
  if (Number.isNaN(ms)) return { date: '', time: '' };
  const parts = formatIn(ms, tz, { hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }, 'en-GB').formatToParts(new Date(ms));
  const get = (type: string): string => parts.find((part) => part.type === type)?.value ?? '00';
  return { date: localToday(due, tz), time: `${get('hour')}:${get('minute')}` };
}

/** The stored due for the two inputs: nothing, a calendar date (all-day) or, with a time, the UTC instant of that local time. Null clears the due. */
export function dueFromInputs(date: string, time: string, tz: string): string | null {
  if (!DATE_ONLY.test(date)) return null;
  if (time === '') return date;
  return zonedDateTimeToInstant(date, time, tz) ?? date;
}

// ---- Quick add and convert: the preview ----------------------------------------------------------------------------------------------------------

export interface TaskWrite { readonly propertyId: string; readonly value: string | null }

export interface PreviewChip { readonly kind: 'due' | 'priority' | 'recurrence'; readonly label: string; readonly text: string }

/** Shown when a repeat phrase was found but is not one the rule engine can store, so it is not saved. */
export const RECURRENCE_UNREADABLE_NOTICE = 'That repeat could not be read as a rule, so it will not be saved. Set the repeat on the task after adding it.';

export interface TaskPreview {
  readonly title: string;
  readonly due: string | null;
  readonly dueLabel: string | null;
  readonly priority: TaskPriority | null;
  readonly recurrencePhrase: string | null;
  /** The serialized rule the phrase became (what is written to the recurrence property), or null. */
  readonly recurrence: string | null;
  readonly chips: readonly PreviewChip[];
  /** Muted copy shown only when a repeat phrase was found but cannot be saved. */
  readonly recurrenceNotice: string | null;
  readonly canSave: boolean;
  /** Why it cannot be saved, or null. */
  readonly problem: string | null;
  /** The property writes that follow creating the item: status, then due, priority and recurrence when present. */
  readonly writes: readonly TaskWrite[];
  readonly tokens: readonly QuickAddToken[];
}

const EMPTY_PREVIEW: TaskPreview = { title: '', due: null, dueLabel: null, priority: null, recurrencePhrase: null, recurrence: null, chips: [], recurrenceNotice: null, canSave: false, problem: null, writes: [], tokens: [] };

export interface PreviewContext { readonly now: string; readonly tz: string }

/** The due value of a parse: a date, or the UTC instant of date and time in the owner's zone. */
function dueOf(parsed: QuickAddResult, tz: string): string | null {
  if (parsed.due === undefined) return null;
  if (parsed.due.time === undefined) return parsed.due.date;
  return zonedDateTimeToInstant(parsed.due.date, parsed.due.time, tz) ?? parsed.due.date;
}

function previewOfParsed(parsed: QuickAddResult, title: string, context: PreviewContext, status: TaskStatus): TaskPreview {
  const due = dueOf(parsed, context.tz);
  const dueLabel = formatDue(due, context.now, context.tz);
  const priority = parsed.priority === undefined || parsed.priority === 'none' ? null : parsed.priority;
  const phrase = parsed.recurrencePhrase ?? null;
  // The day a weekly, monthly or yearly phrase repeats on is pinned to the due date (or today), so a month-end clamp never drifts it.
  const rule = phrase === null ? null : parseRecurrencePhrase(phrase, parsed.due?.date ?? localToday(context.now, context.tz));
  const recurrence = rule === null ? null : formatRecurrence(rule);
  const textOf = (kinds: ReadonlyArray<QuickAddToken['kind']>): string => parsed.tokens.filter((token) => kinds.includes(token.kind)).map((token) => token.text).join(' ');
  const chips: PreviewChip[] = [];
  if (dueLabel !== null) chips.push({ kind: 'due', label: `Due ${dueLabel}`, text: textOf(['date', 'time']) });
  if (priority !== null) chips.push({ kind: 'priority', label: PRIORITY_LABELS[priority], text: textOf(['priority']) });
  if (phrase !== null) chips.push({ kind: 'recurrence', label: `Repeats: ${rule === null ? phrase : summarizeRecurrence(rule).replace(/^Every/, 'every')}`, text: phrase });
  const writes: TaskWrite[] = [{ propertyId: PROP_STATUS, value: status }];
  if (due !== null) writes.push({ propertyId: PROP_DUE, value: due });
  const option = priority === null ? null : priorityOptionId(priority);
  if (option !== null) writes.push({ propertyId: PROP_PRIORITY, value: option });
  if (recurrence !== null) writes.push({ propertyId: PROP_RECURRENCE, value: recurrence });
  const trimmed = title.trim();
  return {
    title: trimmed, due, dueLabel, priority, recurrencePhrase: phrase, recurrence, chips, recurrenceNotice: phrase !== null && recurrence === null ? RECURRENCE_UNREADABLE_NOTICE : null,
    canSave: trimmed !== '', problem: trimmed === '' ? 'Add a title: the words left after the date, priority and repeat are taken out.' : null, writes, tokens: parsed.tokens,
  };
}

/** What a typed phrase would become, parsed with the deterministic quick-add parser and shown before anything is saved. */
export function quickAddPreview(text: string, context: PreviewContext): TaskPreview {
  if (text.trim() === '') return EMPTY_PREVIEW;
  if (text.length > QUICK_ADD_MAX_LENGTH) return { ...EMPTY_PREVIEW, problem: `That is longer than ${QUICK_ADD_MAX_LENGTH} characters. Shorten it, then add the task.` };
  const parsed = parseQuickAdd(text, context);
  return previewOfParsed(parsed, parsed.title.slice(0, TITLE_MAX_LENGTH), context, 'todo');
}

/** The segments of `text` with the understood phrases marked, so the echo of the input can show which words were read as a date, a time, a priority or a repeat. */
export function highlightSegments(text: string, tokens: readonly QuickAddToken[]): ReadonlyArray<{ readonly text: string; readonly kind: QuickAddToken['kind'] | null }> {
  const ordered = [...tokens].sort((a, b) => a.start - b.start);
  const out: Array<{ text: string; kind: QuickAddToken['kind'] | null }> = [];
  let at = 0;
  for (const token of ordered) {
    if (token.start < at || token.end > text.length) continue;
    if (token.start > at) out.push({ text: text.slice(at, token.start), kind: null });
    out.push({ text: text.slice(token.start, token.end), kind: token.kind });
    at = token.end;
  }
  if (at < text.length) out.push({ text: text.slice(at), kind: null });
  return out;
}

// ---- Convert to task ------------------------------------------------------------------------------------------------------------------------------

export interface ConvertPlan {
  readonly plan: TaskFromChecklist;
  readonly preview: TaskPreview;
  /** The writes after create: the preview's, plus `completed_at` for a line that was already checked. */
  readonly writes: readonly TaskWrite[];
}

export type ConvertRefusal = 'not-a-checklist-line' | 'no-block-id' | 'already-task' | 'empty';

export const CONVERT_REFUSALS: Readonly<Record<ConvertRefusal, string>> = {
  'not-a-checklist-line': 'Put the caret in a checklist line to turn it into a task.',
  'no-block-id': 'This line has no stable id yet. Edit the line or wait a moment, then try again.',
  'already-task': 'This line is already a task.',
  empty: 'A checklist line needs some text to become a task.',
};

/** Why a line cannot be converted, or null when it can. */
export function convertRefusal(line: ChecklistLine | null, alreadyTask: boolean): ConvertRefusal | null {
  if (line === null) return 'not-a-checklist-line';
  if (alreadyTask) return 'already-task';
  if (line.blockId === null || line.blockId === undefined || line.blockId === '') return 'no-block-id';
  const parsed = parseChecklistLine(line.text);
  const text = parsed !== null ? parsed.text : line.checklist === true ? line.text.trim() : null;
  if (text === null) return 'not-a-checklist-line';
  return text === '' ? 'empty' : null;
}

/** The task a checklist line would become, with the same preview a quick add shows. Null when the line is not promotable. */
export function convertPlan(line: ChecklistLine, noteId: string, context: PreviewContext): ConvertPlan | null {
  const plan = planTaskFromChecklist(line, noteId, context);
  if (plan === null) return null;
  const preview = previewOfParsed(plan.parsed, plan.title, context, plan.status);
  const writes = plan.status === 'done' ? [...preview.writes, { propertyId: PROP_COMPLETED_AT, value: context.now }] : preview.writes;
  return { plan, preview, writes };
}

// ---- Keyboard and banner --------------------------------------------------------------------------------------------------------------------------

/** The row a list key moves to (arrows, `j`/`k`, Home, End), or null for any other key. */
export function nextRowIndex(key: string, current: number, count: number): number | null {
  if (count <= 0) return null;
  switch (key) {
    case 'ArrowDown': case 'j': return Math.min(count - 1, current + 1);
    case 'ArrowUp': case 'k': return Math.max(0, current - 1);
    case 'Home': return 0;
    case 'End': return count - 1;
    default: return null;
  }
}

/** The bucket a rail key moves to (arrows, Home, End), or null. */
export function nextBucket(key: string, current: AgendaBucket): AgendaBucket | null {
  const index = AGENDA_BUCKETS.findIndex((bucket) => bucket.id === current);
  const arrow = key === 'ArrowRight' ? 'ArrowDown' : key === 'ArrowLeft' ? 'ArrowUp' : key;
  const to = key === 'j' || key === 'k' ? null : nextRowIndex(arrow, index, AGENDA_BUCKETS.length);
  return to === null ? null : AGENDA_BUCKETS[to]!.id;
}

/** The soft-limit banner text, or null while the Hub is within the limit (it shows when over 20,000 tasks). */
export const softLimitBanner = (summary: SaveSphereTasksSummary | null): string | null => (summary !== null && summary.overSoftLimit ? SOFT_LIMIT_TEXT : null);

/** The sentence after a completion. */
export function completionMessage(title: string, advanced: boolean, next: string | null = null): string {
  if (!advanced) return `Completed “${title}”.`;
  return next === null ? `Completed “${title}”. It moved on to its next occurrence.` : `Completed “${title}”. Next: ${next}.`;
}

/** The sentence after skipping an occurrence: the due it moved to. */
export const skipMessage = (title: string, next: string | null): string => (next === null ? `Skipped “${title}”.` : `Skipped “${title}”. Next: ${next}.`);

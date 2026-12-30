import type { SaveSphereGuestItem, SaveSphereGuestShare } from '@dude-devtools/contracts/hub/savesphere-guest-view.schema';

export const SHARE_KIND_LABELS: Readonly<Record<SaveSphereGuestShare['kind'], string>> = {
  item: 'Item',
  notebook: 'Notebook',
  'saved-search': 'Saved search',
  view: 'View',
  'task-list': 'Task list',
};

export const ITEM_TYPE_LABELS: Readonly<Record<SaveSphereGuestItem['type'], string>> = {
  note: 'Note',
  file: 'File',
  bookmark: 'Bookmark',
  canvas: 'Canvas',
  task: 'Task',
  person: 'Person',
  event: 'Event',
};

const TASK_STATUS_LABELS = { todo: 'To do', doing: 'Doing', done: 'Done', cancelled: 'Cancelled' } as const;
const TASK_PRIORITY_LABELS = { low: 'Low priority', medium: 'Medium priority', high: 'High priority' } as const;

/** A task row's work fields. A date-only due is shown as written, so no time zone moves it a day. */
export function taskLabel(task: NonNullable<SaveSphereGuestItem['task']>): string {
  const due = task.due === null ? '' : ` · due ${valueLabel('date', task.due)}`;
  return `${TASK_STATUS_LABELS[task.status]}${due}${task.priority === null ? '' : ` · ${TASK_PRIORITY_LABELS[task.priority]}`}`;
}

/** A day in the reader's own locale; the raw text when it is not a date. */
export function dayLabel(instant: string): string {
  const date = new Date(instant);
  return Number.isNaN(date.getTime()) ? instant : date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/** A property value as text. A date-only value is shown as written, so no time zone moves it a day. */
export function valueLabel(kind: string, value: unknown): string {
  if (Array.isArray(value)) return value.map((entry) => valueLabel(kind, entry)).join(', ');
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (kind === 'date' && typeof value === 'string' && value.includes('T')) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }
  return value === null || value === undefined ? '' : String(value);
}

export interface Segment {
  readonly text: string;
  readonly mark: boolean;
}

/** Splits text by the matched `[start, end)` ranges. Every run is drawn as a text node, so nothing in it is ever markup. */
export function segmentsOf(text: string, ranges: readonly { readonly start: number; readonly end: number }[]): Segment[] {
  const out: Segment[] = [];
  let at = 0;
  for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
    const start = Math.max(at, range.start);
    const end = Math.min(text.length, range.end);
    if (end <= start) continue;
    if (start > at) out.push({ text: text.slice(at, start), mark: false });
    out.push({ text: text.slice(start, end), mark: true });
    at = end;
  }
  if (at < text.length) out.push({ text: text.slice(at), mark: false });
  return out;
}

export const fromBase64 = (value: string): Uint8Array => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));

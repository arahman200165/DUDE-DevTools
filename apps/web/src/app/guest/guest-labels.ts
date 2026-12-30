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

/** A day in the reader's own locale; the raw text when it is not a date. */
export function dayLabel(instant: string): string {
  const date = new Date(instant);
  return Number.isNaN(date.getTime()) ? instant : date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

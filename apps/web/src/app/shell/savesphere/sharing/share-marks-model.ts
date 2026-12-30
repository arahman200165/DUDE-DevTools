import type { SaveSphereShareOverviewResponse, SaveSphereShareTarget } from '@dude-devtools/contracts/hub';
import type { ItemShareMark } from './sharing-marks.store';
import { sameTarget } from './share-model';

export interface MarkChip {
  readonly id: 'shared' | 'link' | 'guest-created' | 'guest-written' | 'tasks';
  readonly label: string;
  /** The longer sentence, for a tooltip and a screen reader. */
  readonly hint: string;
}

const HOW: Readonly<Record<ItemShareMark['via'][number], string>> = { item: 'itself', notebook: 'a notebook', query: 'a view or saved search', included: 'a linked item that was included' };

export function itemChips(mark: ItemShareMark | undefined): MarkChip[] {
  if (mark === undefined) return [];
  const through = mark.via.length === 0 ? '' : ` through ${mark.via.map((v) => HOW[v]).join(' and ')}`;
  const chips: MarkChip[] = [];
  if (mark.people) chips.push({ id: 'shared', label: 'Shared', hint: `Shared with people${through}` });
  if (mark.link) chips.push({ id: 'link', label: 'Public link', hint: `Anyone with a link can read it${through}` });
  if (mark.guestCreated) chips.push({ id: 'guest-created', label: 'Added by a guest', hint: 'A guest created this item' });
  if (mark.guestWritten) chips.push({ id: 'guest-written', label: 'Guest writing', hint: 'Something in this item was written by a guest' });
  return chips;
}

export function notebookChips(overview: SaveSphereShareOverviewResponse | null, notebookId: string): MarkChip[] {
  if (overview === null) return [];
  const entry = overview.notebooks.find((n) => n.notebookId === notebookId);
  const chips: MarkChip[] = [];
  if (entry?.people) chips.push(entry.tasksOnly ? { id: 'tasks', label: 'Tasks shared', hint: 'Its tasks are shared as a task list' } : { id: 'shared', label: 'Shared', hint: 'Shared with people, with everything in it' });
  if (entry?.link) chips.push({ id: 'link', label: 'Public link', hint: entry.tasksOnly ? 'Anyone with a link can read its tasks' : 'Anyone with a link can read what is in it' });
  if (overview.guestNotebooks.some((n) => n.notebookId === notebookId)) chips.push({ id: 'guest-created', label: 'Guest name', hint: 'A guest wrote this notebook name' });
  return chips;
}

/** Whether a view or saved search itself (whole or as a task list) has a share or link. */
export function targetChips(overview: SaveSphereShareOverviewResponse | null, targets: readonly SaveSphereShareTarget[]): MarkChip[] {
  if (overview === null || !overview.targets.some((entry) => targets.some((target) => sameTarget(entry.target, target)))) return [];
  return [{ id: 'shared', label: 'Shared', hint: 'This has a share or a public link' }];
}

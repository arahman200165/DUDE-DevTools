import type { SaveSphereReplicaMark } from '@dude-devtools/contracts/hub';
import { isShareableItemType } from '@dude-devtools/savesphere/sharing/targets';

/**
 * Share marks and filing warnings from the replica's `mark` rows (32-SS6, Milestone 1083; PD-271), so both work offline and signed out and are as fresh as the last sync. Every chip is a WORD with a longer sentence;
 * colour is never the only cue.
 */

export interface MarkChip {
  readonly id: 'shared' | 'link' | 'tasks' | 'guest-created' | 'guest-written' | 'suggestions';
  readonly label: string;
  /** The longer sentence a screen reader hears. */
  readonly hint: string;
}

const HOW: Readonly<Record<SaveSphereReplicaMark['via'][number], string>> = { item: 'itself', notebook: 'a notebook', query: 'a view or saved search', included: 'a linked item that was included' };

/** The chips of one marked thing: an item, a notebook, a view or a saved search. */
export function chipsOf(mark: SaveSphereReplicaMark | undefined): MarkChip[] {
  if (mark === undefined) return [];
  const chips: MarkChip[] = [];
  const through = mark.via.length === 0 ? '' : ` through ${mark.via.map((v) => HOW[v]).join(' and ')}`;
  if (mark.people) chips.push(mark.tasksOnly ? { id: 'tasks', label: 'Tasks shared', hint: 'Its tasks are shared as a task list' } : { id: 'shared', label: 'Shared', hint: `Shared with people${through}` });
  if (mark.link) chips.push({ id: 'link', label: 'Public link', hint: `Anyone with a link can read it${through}` });
  if (mark.guestCreated) chips.push({ id: 'guest-created', label: 'Added by a guest', hint: mark.kind === 'collection' ? 'A guest wrote this name' : 'A guest created this' });
  if (mark.guestWritten) chips.push({ id: 'guest-written', label: 'Guest writing', hint: mark.guestName === null ? 'Something here was written by a guest' : `Something here was written by ${mark.guestName}` });
  // The Hub's open AI suggestions for an item (Milestone 1108): a count only; the suggestions stay on the Hub.
  const count = mark.kind === 'item' ? mark.suggestionCount : 0;
  if (count > 0) chips.push({ id: 'suggestions', label: count === 1 ? '1 suggestion' : `${count} suggestions`, hint: 'AI suggestions are waiting; review them on your Hub or the desktop app' });
  return chips;
}

export const chipsById = (marks: readonly SaveSphereReplicaMark[]): ReadonlyMap<string, readonly MarkChip[]> => new Map(marks.map((m) => [m.id, chipsOf(m)] as const).filter(([, chips]) => chips.length > 0));

/** What is about to happen: items filed into notebooks, or items already in notebooks turned into tasks (`taskListsOnly`). */
export interface FilingRequest {
  readonly notebookIds: readonly string[];
  /** The types of the items involved; leave out when they are not known. */
  readonly itemTypes?: readonly string[];
  readonly taskListsOnly?: boolean;
  /** What becomes visible, for the question: "this item", "these tasks". */
  readonly what: string;
}

export const UNCHECKED_WARNING = 'This device could not check whether that is shared. If it is, others will see it.';

/** One sentence per notebook of the request where something becomes visible to someone else. Journal entries, flashcards and vault items are never shared. */
export function filingLines(marks: readonly SaveSphereReplicaMark[], names: ReadonlyMap<string, string>, request: FilingRequest): string[] {
  const types = request.itemTypes;
  if (types !== undefined && !types.some((type) => isShareableItemType(type))) return [];
  const tasks = types === undefined || types.includes('task');
  return [...new Set(request.notebookIds)].flatMap((id) => {
    const mark = marks.find((m) => m.kind === 'collection' && m.id === id);
    if (mark === undefined || (!mark.people && !mark.link) || (mark.tasksOnly && !tasks) || (request.taskListsOnly === true && !mark.tasksOnly)) return [];
    const who = [mark.people ? 'the people it is shared with' : '', mark.link ? 'anyone with its public link' : ''].filter((part) => part !== '').join(' and ');
    const name = names.get(id);
    return [`${name === undefined ? 'This notebook' : `“${name}”`} is shared: ${request.what} will be visible to ${who}.`];
  });
}

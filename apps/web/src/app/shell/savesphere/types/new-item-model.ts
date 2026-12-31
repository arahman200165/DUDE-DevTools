import type { SaveSphereItemTypeEntry } from '@dude-devtools/contracts/hub';
import { journalTemplateFor } from '@dude-devtools/savesphere';
import { typeIconOf, type TypeIconName } from './type-model';

/**
 * The pure rules of the type picker in "New" (32-SS5, Milestone 1009; PD-243): which types can be created as a plain item, and what creating one does (the item's base kind, the type row, the body template and
 * the default notebook). A file, a bookmark and a canvas have their own entries (an upload, a URL, an empty canvas), so they are not in this list. No signal, no Hub.
 */

/** The base kinds this picker creates: the note (and every owner type, which is a note) and the five built-in kinds. */
export const PICKER_BASE_KINDS: readonly string[] = ['note', 'task', 'journal', 'flashcard', 'person', 'event'];

export interface NewItemChoice {
  readonly typeId: string;
  readonly label: string;
  readonly icon: TypeIconName;
  readonly baseKind: string;
  readonly builtin: boolean;
}

/** The live types the picker offers, in the order of the Types page (position). */
export function newItemChoices(types: readonly SaveSphereItemTypeEntry[]): NewItemChoice[] {
  return types
    .filter((type) => type.deletedAt === null && type.conflictOf === null && PICKER_BASE_KINDS.includes(type.baseKind))
    .sort((a, b) => a.position - b.position)
    .map((type) => ({ typeId: type.id, label: type.name, icon: typeIconOf(type.icon), baseKind: type.baseKind, builtin: type.builtin }));
}

export interface NewItemPlan {
  /** The `type` of the create request: the base kind. */
  readonly createType: string;
  /** The type row to put the item in after it is created; null when the built-in row of the base kind already applies. */
  readonly assignTypeId: string | null;
  /** Markdown to write into the new item's body, or null for an empty body. */
  readonly template: string | null;
  /** The notebook (collection) to file it in, when it still exists; null otherwise. */
  readonly notebookId: string | null;
}

/**
 * What creating an item of `type` does. A built-in type is its own base kind (`builtin:task` is a `task` item; `builtin:note` a plain note); an owner type is a note put in the type row. The default
 * notebook is used only while it still exists (`knownCollectionIds`), so a trashed or removed notebook never fails the create. An all-whitespace template is no template.
 */
export function planNewItem(type: Pick<SaveSphereItemTypeEntry, 'id' | 'baseKind' | 'builtin' | 'bodyTemplate' | 'defaultNotebookId'>, knownCollectionIds: ReadonlySet<string>): NewItemPlan {
  // A journal template may carry a weekly part after its marker; an item made from the picker takes the day's.
  const body = type.bodyTemplate !== null && type.baseKind === 'journal' ? journalTemplateFor(type.bodyTemplate, 'day') : type.bodyTemplate;
  const template = body !== null && body.trim() !== '' ? body : null;
  const notebookId = type.defaultNotebookId !== null && knownCollectionIds.has(type.defaultNotebookId) ? type.defaultNotebookId : null;
  return { createType: type.baseKind, assignTypeId: type.builtin ? null : type.id, template, notebookId };
}

/** The body of the create request for a plan. */
export const createRequestOf = (plan: NewItemPlan): { type: string; collectionIds?: string[] } => ({ type: plan.createType, ...(plan.notebookId === null ? {} : { collectionIds: [plan.notebookId] }) });

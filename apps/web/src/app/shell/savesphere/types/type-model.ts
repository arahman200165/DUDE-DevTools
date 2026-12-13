import type { SaveSphereItemTypeEntry } from '@dude-devtools/contracts/hub';
import { OWNER_ITEM_TYPES_MAX, planItemTypeDelete, validateItemTypeCreate, validateItemTypeUpdate, type ItemTypeRowLike } from '@dude-devtools/savesphere';

/**
 * The pure rules of the Types page (32-SS5, Milestone 1009; PD-243): the closed icon set, the rows and their order, the form's validation (the portable validators of `@dude-devtools/savesphere`, so the page
 * and the Hub agree), what a delete is refused with and how a reorder is built. No signal, no Hub. Every sentence is fixed text: a type's name and template are shown as data, never inside a sentence.
 */

/** The icons a type can have: the ones SaveSphere already draws (the item row: note, file, bookmark, canvas) and the five built-in kinds. An unknown name draws as `note`. */
export const TYPE_ICON_NAMES = ['note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event'] as const;
export type TypeIconName = (typeof TYPE_ICON_NAMES)[number];
const ICON_SET: ReadonlySet<string> = new Set(TYPE_ICON_NAMES);
export const typeIconOf = (icon: string): TypeIconName => (ICON_SET.has(icon) ? (icon as TypeIconName) : 'note');
export const TYPE_ICON_LABELS: Readonly<Record<TypeIconName, string>> = {
  note: 'Note', file: 'File', bookmark: 'Bookmark', canvas: 'Canvas', task: 'Task', journal: 'Journal', flashcard: 'Flashcard', person: 'Person', event: 'Event',
};

export const BASE_KIND_LABELS: Readonly<Record<string, string>> = {
  note: 'Note', file: 'File', bookmark: 'Bookmark', canvas: 'Canvas', task: 'Task', journal: 'Journal', flashcard: 'Flashcard', person: 'Person', event: 'Event',
};

export interface TypeRow {
  readonly id: string;
  readonly name: string;
  readonly icon: TypeIconName;
  readonly builtin: boolean;
  readonly baseKind: string;
  readonly baseKindLabel: string;
  readonly itemCount: number;
  readonly propertyCount: number;
  readonly hasTemplate: boolean;
  readonly notebookName: string | null;
  /** "3 items, 5 properties" */
  readonly counts: string;
}

const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

const isLive = (type: SaveSphereItemTypeEntry): boolean => type.deletedAt === null && type.conflictOf === null;

/** The live types in `position` order (then name), as rows. `notebookName` resolves a default notebook ID to the name to show (null for none or an unknown one). */
export function typeRows(types: readonly SaveSphereItemTypeEntry[], notebookName: (id: string) => string | null = () => null): TypeRow[] {
  return types
    .filter(isLive)
    .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))
    .map((type) => ({
      id: type.id,
      name: type.name,
      icon: typeIconOf(type.icon),
      builtin: type.builtin,
      baseKind: type.baseKind,
      baseKindLabel: BASE_KIND_LABELS[type.baseKind] ?? type.baseKind,
      itemCount: type.itemCount,
      propertyCount: type.propertyCount,
      hasTemplate: type.bodyTemplate !== null && type.bodyTemplate !== '',
      notebookName: type.defaultNotebookId === null ? null : notebookName(type.defaultNotebookId),
      counts: `${plural(type.itemCount, 'item')}, ${plural(type.propertyCount, 'property', 'properties')}`,
    }));
}

/**
 * The full ordered ID list after moving one type a step up or down among the live types, for the reorder route (`orderedIds`), or null when it cannot move (already first or last, or unknown). A built-in can be
 * reordered too: position is a display order, not an identity.
 */
export function reorderedIds(orderedIds: readonly string[], id: string, direction: 'up' | 'down'): string[] | null {
  const index = orderedIds.indexOf(id);
  const target = direction === 'up' ? index - 1 : index + 1;
  if (index < 0 || target < 0 || target >= orderedIds.length) return null;
  const next = [...orderedIds];
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}

export interface TypeDraft {
  readonly name: string;
  readonly icon: string;
  readonly bodyTemplate: string;
  /** The default notebook (a collection ID), or the empty string for none. */
  readonly defaultNotebookId: string;
}

export const EMPTY_TYPE_DRAFT: TypeDraft = { name: '', icon: 'note', bodyTemplate: '', defaultNotebookId: '' };

export const draftOf = (type: SaveSphereItemTypeEntry): TypeDraft => ({
  name: type.name, icon: typeIconOf(type.icon), bodyTemplate: type.bodyTemplate ?? '', defaultNotebookId: type.defaultNotebookId ?? '',
});

export interface TypeFieldErrors { name?: string; icon?: string; template?: string; notebook?: string; form?: string }

const FIELD_OF: Readonly<Record<string, keyof TypeFieldErrors>> = { name: 'name', icon: 'icon', bodyTemplate: 'template', defaultNotebookId: 'notebook' };

/** The portable validator's message per field (its sentences are fixed text, never user content). */
const errorsOf = (issues: readonly { field: string; message: string }[]): TypeFieldErrors => {
  const out: TypeFieldErrors = {};
  for (const issue of issues) {
    const key = FIELD_OF[issue.field] ?? 'form';
    out[key] ??= issue.message;
  }
  return out;
};

const hasNone = (value: string): string | null => (value === '' ? null : value);

export type TypeSaveResult =
  | { readonly ok: true; readonly body: { name: string; icon: string; bodyTemplate: string | null; defaultNotebookId: string | null } }
  | { readonly ok: false; readonly errors: TypeFieldErrors };

/** Validates a draft for CREATE against the existing rows (name unique case-insensitively, 100 owner types). The body carries only what the Hub's create route takes. */
export function validateNewType(draft: TypeDraft, existing: readonly SaveSphereItemTypeEntry[]): TypeSaveResult {
  const result = validateItemTypeCreate({ name: draft.name, icon: draft.icon, bodyTemplate: hasNone(draft.bodyTemplate), defaultNotebookId: hasNone(draft.defaultNotebookId) }, { existing: existing as readonly ItemTypeRowLike[] });
  return result.ok ? { ok: true, body: result.value } : { ok: false, errors: errorsOf(result.issues) };
}

export type TypeUpdateResult =
  | { readonly ok: true; readonly body: { name?: string; icon?: string; bodyTemplate?: string | null; defaultNotebookId?: string | null } }
  | { readonly ok: false; readonly errors: TypeFieldErrors };

/** Validates an edit: only the fields that differ from the stored type go in the patch; nothing different is "Nothing to change." (no request). */
export function validateTypeEdit(draft: TypeDraft, current: SaveSphereItemTypeEntry, existing: readonly SaveSphereItemTypeEntry[]): TypeUpdateResult {
  const before = draftOf(current);
  const patch: Record<string, unknown> = {};
  if (draft.name.trim() !== before.name) patch['name'] = draft.name;
  if (draft.icon !== before.icon) patch['icon'] = draft.icon;
  if (draft.bodyTemplate !== before.bodyTemplate) patch['bodyTemplate'] = hasNone(draft.bodyTemplate);
  if (draft.defaultNotebookId !== before.defaultNotebookId) patch['defaultNotebookId'] = hasNone(draft.defaultNotebookId);
  const result = validateItemTypeUpdate(current as ItemTypeRowLike & { baseKind: string }, patch, { existing: existing as readonly ItemTypeRowLike[] });
  return result.ok ? { ok: true, body: result.value } : { ok: false, errors: errorsOf(result.issues) };
}

export const ownerTypeCount = (types: readonly SaveSphereItemTypeEntry[]): number => types.filter((type) => isLive(type) && !type.builtin).length;
export const ownerTypeLimitReached = (types: readonly SaveSphereItemTypeEntry[]): boolean => ownerTypeCount(types) >= OWNER_ITEM_TYPES_MAX;

export type DeleteGuard =
  | { readonly allowed: true; readonly moveFirst: false; readonly text: string }
  | { readonly allowed: false; readonly moveFirst: boolean; readonly text: string };

/**
 * What the Delete button of a type says before anything is sent: a built-in is refused outright; an owner type that still has items is refused with the count and a pointer to the move action (the
 * Hub refuses it too, with `type-has-items`); an empty owner type can be deleted. The sentence names only a count.
 */
export function deleteGuard(type: Pick<SaveSphereItemTypeEntry, 'builtin' | 'itemCount'>): DeleteGuard {
  const plan = planItemTypeDelete(type, type.itemCount);
  if (plan.ok) return { allowed: true, moveFirst: false, text: 'This type has no items. Deleting it removes the type and its property definitions.' };
  if (plan.code === 'builtin-protected') return { allowed: false, moveFirst: false, text: 'A built-in type cannot be deleted.' };
  return {
    allowed: false, moveFirst: true,
    text: `${plural(plan.itemCount, 'item')} still use${plan.itemCount === 1 ? 's' : ''} this type. Move ${plan.itemCount === 1 ? 'it' : 'them'} to another type first, then delete the type.`,
  };
}

/** The types the items of `from` can move to: live types of the same base kind (an owner type is base kind `note`, so `builtin:note` and every owner type), never `from` itself. */
export function moveTargets(types: readonly SaveSphereItemTypeEntry[], fromTypeId: string): readonly SaveSphereItemTypeEntry[] {
  const from = types.find((type) => type.id === fromTypeId);
  if (from === undefined) return [];
  return types.filter((type) => isLive(type) && type.id !== fromTypeId && type.baseKind === from.baseKind).sort((a, b) => a.position - b.position);
}

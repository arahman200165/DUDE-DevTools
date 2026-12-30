import { ITEM_TYPES, VAULT_ITEM_TYPES } from '../item.js';
import type { ItemType } from '../item.js';

/**
 * What a share points at (PD-271). A `saved-search` also names a smart collection (a collection whose membership is a saved search). A task list is not an object of its own: it is a notebook, or a saved
 * view of tasks.
 */
export const SHARE_TARGET_KINDS = ['item', 'notebook', 'saved-search', 'view', 'task-list'] as const;
export type ShareTargetKind = (typeof SHARE_TARGET_KINDS)[number];

export const TASK_LIST_SOURCES = ['notebook', 'view'] as const;
export type TaskListSource = (typeof TASK_LIST_SOURCES)[number];

export type ShareTarget =
  | { readonly kind: Exclude<ShareTargetKind, 'task-list'>; readonly id: string }
  | { readonly kind: 'task-list'; readonly source: TaskListSource; readonly id: string };

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A target with exactly the keys of its kind, or null. */
export function parseShareTarget(value: unknown): ShareTarget | null {
  if (typeof value !== 'object' || value === null) return null;
  const { kind, id, source, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length > 0 || typeof id !== 'string' || !ID.test(id)) return null;
  if (kind === 'task-list') return (TASK_LIST_SOURCES as readonly unknown[]).includes(source) ? { kind, source: source as TaskListSource, id } : null;
  if (source !== undefined || !(SHARE_TARGET_KINDS as readonly unknown[]).includes(kind)) return null;
  return { kind: kind as Exclude<ShareTargetKind, 'task-list'>, id };
}

/** Guests can add tasks only to a notebook-backed list. */
export function taskListAcceptsAdds(target: ShareTarget): boolean {
  return target.kind === 'task-list' && target.source === 'notebook';
}

/**
 * Item types no share ever reaches, even when a query matches or a notebook holds them (PD-271): journal entries, flashcards and the vault's types (vault items live in their own tables; the types are
 * listed so the answer is still no if one is ever asked about). Review logs and Copilot threads are not items.
 */
export const NEVER_SHAREABLE_ITEM_TYPES: readonly ItemType[] = ['journal', 'flashcard', ...VAULT_ITEM_TYPES];

/** Deny by default: an unknown type is not shareable. */
export function isShareableItemType(type: unknown): boolean {
  return (ITEM_TYPES as readonly unknown[]).includes(type) && !(NEVER_SHAREABLE_ITEM_TYPES as readonly unknown[]).includes(type);
}

import type { SaveSphereItem } from '@dude-devtools/contracts/hub';
import { typeRowIdOfItem } from '../types/move-model';
import { RELATION_LIMIT } from './property-values';

/**
 * The rules of the relation picker (32-SS5, Milestone 1010; PD-244, PD-264): which of the items a search returned may be offered. Never the vault (its items carry no properties and are in no relation), never a
 * trashed item, never the item being edited or one already chosen, and, when the relation names a target type, only items of that type row (`builtin:note` is every plain note). A relation holds at most 100
 * items (`RELATION_LIMIT`); the picker says how many places are left and offers nothing once there are none. Pure.
 */

export interface RelationCandidate {
  readonly id: string;
  readonly title: string;
  /** The item's type row (`typeId`, or the built-in row of its base kind). */
  readonly typeRowId: string;
}

const VAULT_TYPES: ReadonlySet<string> = new Set(['secure-note', 'credential', 'id-record']);

export interface CandidateRules {
  /** The relation's target type, or null for any type. */
  readonly targetTypeId: string | null;
  /** Items that must not be offered: the item being edited and the ones already related. */
  readonly excludeIds: ReadonlySet<string>;
  readonly limit: number;
}

export function relationCandidates(items: readonly SaveSphereItem[], rules: CandidateRules): RelationCandidate[] {
  const out: RelationCandidate[] = [];
  for (const item of items) {
    if (VAULT_TYPES.has(item.type) || item.trashedAt !== null || rules.excludeIds.has(item.id)) continue;
    const typeRowId = typeRowIdOfItem(item);
    if (rules.targetTypeId !== null && typeRowId !== rules.targetTypeId) continue;
    if (out.some((candidate) => candidate.id === item.id)) continue;
    out.push({ id: item.id, title: item.title.trim() === '' ? 'Untitled' : item.title, typeRowId });
    if (out.length >= rules.limit) break;
  }
  return out;
}

/** How many more items the relation can take. */
export const relationRoom = (selectedCount: number, max: number = RELATION_LIMIT): number => Math.max(0, max - selectedCount);

export const relationStatusText = (selectedCount: number, max: number = RELATION_LIMIT): string =>
  relationRoom(selectedCount, max) === 0 ? `The relation is full (${max} items). Remove one to add another.` : `${selectedCount} of ${max} items.`;

export const noMatchText = (restricted: boolean): string => (restricted ? 'No item of the type this relation points to has that title.' : 'No item has that title.');

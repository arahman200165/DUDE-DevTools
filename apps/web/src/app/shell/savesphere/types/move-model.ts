import type { SaveSphereItem, SaveSphereTypeMoveResponse, SaveSphereTypeMoveSummary } from '@dude-devtools/contracts/hub';

/**
 * The view model of the two-step "Move items to type" action (32-SS5, Milestone 1009; PD-243): what a selection's source type is, the request, the rows and notes of a preview (items moved, values kept, values
 * dropped per property), whether the owner must acknowledge a loss, and the result sentence. The state machine is `confirm-flow.ts`. Pure.
 */

export interface MoveRequest {
  readonly fromTypeId: string;
  readonly toTypeId: string;
  /** Absent: every live item of the source type (at most 500 per request, the Hub says when it was cut). */
  readonly itemIds?: readonly string[];
}

/** The type row an item belongs to: its `typeId`, or the built-in row of its base kind (`builtin:note`, `builtin:task`, ...). */
export const typeRowIdOfItem = (item: Pick<SaveSphereItem, 'type' | 'typeId'>): string => item.typeId ?? `builtin:${item.type}`;

export type MoveSource = { readonly ok: true; readonly fromTypeId: string } | { readonly ok: false; readonly text: string };

/** The one source type of a selection (the route moves items out of ONE type): refused with a sentence for no selection or a mix of types. */
export function sourceOfSelection(items: readonly Pick<SaveSphereItem, 'type' | 'typeId'>[]): MoveSource {
  if (items.length === 0) return { ok: false, text: 'Select items first.' };
  const ids = new Set(items.map(typeRowIdOfItem));
  if (ids.size > 1) return { ok: false, text: 'The selected items have different types. Select items of one type to move them.' };
  return { ok: true, fromTypeId: [...ids][0]! };
}

export interface MoveRow { readonly label: string; readonly value: string }

export function moveRows(summary: SaveSphereTypeMoveSummary): MoveRow[] {
  return [
    { label: 'Items to move', value: String(summary.items) },
    { label: 'Values that stay', value: String(summary.valuesKept) },
    { label: 'Values removed', value: String(summary.valuesDropped) },
  ];
}

export function moveNotes(summary: SaveSphereTypeMoveSummary): string[] {
  const notes: string[] = [];
  if (summary.truncated) notes.push(`This type has ${summary.eligibleTotal} items. One move takes at most ${summary.items}; run it again for the rest.`);
  if (summary.valuesKept > 0) notes.push('A property stays when the new type has one with the same ID, or the same name and kind.');
  if (summary.valuesDropped > 0) notes.push('Values of properties the new type does not have are removed from the items. The move is one revision that can be undone.');
  return notes;
}

export const moveNeedsAcknowledgement = (summary: Pick<SaveSphereTypeMoveSummary, 'valuesDropped'>): boolean => summary.valuesDropped > 0;

export const moveAcknowledgementText = (summary: Pick<SaveSphereTypeMoveSummary, 'valuesDropped'>): string =>
  `I understand that ${summary.valuesDropped} value${summary.valuesDropped === 1 ? '' : 's'} will be removed from the moved items.`;

export function moveResultText(result: SaveSphereTypeMoveResponse): string {
  const base = `Moved ${result.moved} item${result.moved === 1 ? '' : 's'}: ${result.valuesKept} values kept, ${result.valuesDropped} removed.`;
  return result.remaining > 0 ? `${base} ${result.remaining} still ${result.remaining === 1 ? 'has' : 'have'} the old type; move again to carry on.` : base;
}

/** The sentence shown when a move has nowhere to go (no other type of the same base kind). */
export const NO_MOVE_TARGET = 'There is no other type of the same base kind to move these items to. Create a type first.';

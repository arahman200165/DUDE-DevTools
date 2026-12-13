import type { MaterializedDoc, ReplicaItem } from '../types';
import { isNoteLikeItemType } from '@dude-devtools/savesphere/item';

/**
 * Why the editor is read-only for an item (PD-155, PD-159, PD-167, PD-174). The editor is offered only for a live note whose text is on this device; everything else opens the
 * read-only text view. A vault item never reaches the replica (it is refused at the feed), so an item that is not in it reads as `not-on-device`.
 */
export type ReadOnlyReason = 'trashed' | 'not-a-note' | 'not-a-canvas' | 'not-on-device' | 'text-not-downloaded' | 'too-large' | 'update-required';

export interface EditorAccess {
  readonly editable: boolean;
  readonly reason: ReadOnlyReason | null;
}

export const READ_ONLY_NOTES: Readonly<Record<ReadOnlyReason, string>> = {
  trashed: 'This note is in the trash. Restore it to edit.',
  'not-a-note': 'Only a note has text to edit.',
  'not-a-canvas': 'Only a canvas opens on the canvas.',
  'not-on-device': 'This note is not on this device.',
  'text-not-downloaded': 'The text of this note has not reached this device yet. It can be edited after the next sync.',
  'too-large': 'This note is too large to edit on this device.',
  // PD-223: the note was written by a newer editor schema (an ink block or image this build cannot draw); it is shown as read-only text and never rewritten.
  'update-required': 'Update DUDE to edit this note.',
};

/** The same reasons in the words for a canvas (Milestone 994 part B). */
export const READ_ONLY_CANVASES: Readonly<Record<ReadOnlyReason, string>> = {
  trashed: 'This canvas is in the trash. Restore it to edit.',
  'not-a-note': 'Only a canvas opens here.',
  'not-a-canvas': 'Only a canvas opens here.',
  'not-on-device': 'This canvas is not on this device.',
  'text-not-downloaded': 'This canvas has not reached this device yet. It can be opened after the next sync.',
  'too-large': 'This canvas is too large to open on this device.',
  'update-required': 'Update DUDE to edit this canvas.',
};

/** Pure: whether the item may be edited here, given its row and its materialized document (null: no document row yet). `kind` is the item type the page edits: a note (default) or a canvas. */
export function editorAccess(item: Pick<ReplicaItem, 'type' | 'trashedAt' | 'syncState'> | null, doc: Pick<MaterializedDoc, 'snapshot'> | null, kind: 'note' | 'canvas' = 'note'): EditorAccess {
  if (item === null) return { editable: false, reason: 'not-on-device' };
  if (kind === 'note' ? !isNoteLikeItemType(item.type) : item.type !== kind) return { editable: false, reason: kind === 'note' ? 'not-a-note' : 'not-a-canvas' };
  if (item.trashedAt !== null) return { editable: false, reason: 'trashed' };
  // A note the Hub knows but whose document has not been pulled would open empty, and typing into it would fork its first block: wait for the sync.
  if (doc === null && item.syncState === 'synced') return { editable: false, reason: 'text-not-downloaded' };
  return { editable: true, reason: null };
}

/** The line shown above the read-only text when the editor is not used: the specific reason for a note that cannot be edited here, else the PD-155 fallback notice. */
export function fallbackNote(reason: string | null, unavailableNotice: string, kind: 'note' | 'canvas' = 'note'): string {
  const words = kind === 'note' ? READ_ONLY_NOTES : READ_ONLY_CANVASES;
  return reason !== null && Object.prototype.hasOwnProperty.call(words, reason) ? words[reason as ReadOnlyReason] : unavailableNotice;
}

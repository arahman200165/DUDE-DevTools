import { SAVE_STATE_LABELS, type SaveState } from '@dude-devtools/savesphere/save-state';
import { formatBytes, formatRelativeTime } from './format';
import { formatBudget } from './replica-settings';
import type { AttachmentRow, BacklinkRow, PassageRow } from './query';
import type { ItemSaveRow } from './save-state';
import type { ReplicaItem } from './types';

/**
 * The pure view models of the Android SaveSphere read screens (32-SS2, Milestone 880): how a row, a save-state chip, a Needs review reason, an attachment's availability,
 * a backlink and the read-only note body read. Wording is ported from the web and desktop view models (apps/mobile imports no web code); every chip and flag is TEXT, so
 * colour is never the only cue (PD-164).
 */

export const UNTITLED = 'Untitled';
export const itemTitle = (item: Pick<ReplicaItem, 'title'>): string => (item.title.trim() === '' ? UNTITLED : item.title);
export const TYPE_LABELS: Readonly<Record<ReplicaItem['type'], string>> = {
  note: 'Note', file: 'File', bookmark: 'Bookmark', canvas: 'Canvas', task: 'Task', journal: 'Journal', flashcard: 'Flashcard', person: 'Person', event: 'Event',
};

export function itemFlags(item: ReplicaItem): readonly string[] {
  const flags: string[] = [];
  if (item.pinned) flags.push('Pinned');
  if (item.archived) flags.push('Archived');
  if (item.trashedAt !== null) flags.push(item.purgeEligible ? 'In trash, eligible for purge' : 'In trash');
  if (item.needsReview) flags.push('Needs review');
  if (item.conflictOf !== null) flags.push('Conflict copy');
  if (item.deletedEdit) flags.push('Edited after deletion');
  return flags;
}

// ---- Save state chip (PD-164) ----------------------------------------------------------------------------------------------------------------------

export interface SaveChip {
  readonly state: SaveState;
  /** Exactly the PD-164 vocabulary: `locally saved`, `pending upload`, `saved to Hub`, `failed`. */
  readonly label: string;
  /** A theme status token, never a raw colour; the label carries the meaning. */
  readonly tone: 'ok' | 'busy' | 'warn' | 'error';
  readonly accessibilityLabel: string;
}

const CHIP_TONES: Readonly<Record<SaveState, SaveChip['tone']>> = { 'saved-to-hub': 'ok', 'pending-upload': 'busy', 'locally-saved': 'warn', failed: 'error' };

export function saveChip(row: Pick<ItemSaveRow, 'state' | 'outstanding' | 'conflict'> | undefined): SaveChip {
  const state: SaveState = row?.state ?? 'saved-to-hub';
  const label = SAVE_STATE_LABELS[state];
  const outstanding = row?.outstanding ?? 0;
  const count = outstanding > 0 ? `, ${outstanding} ${outstanding === 1 ? 'change' : 'changes'} waiting` : '';
  return { state, label, tone: CHIP_TONES[state], accessibilityLabel: `Save state: ${label}${count}` };
}

/** The chip a list row shows: nothing when the item is settled (a long list of "saved to Hub" is noise), the word otherwise. */
export const rowChip = (row: Pick<ItemSaveRow, 'state' | 'outstanding' | 'conflict'> | undefined): SaveChip | null =>
  row === undefined || (row.state === 'saved-to-hub' && row.outstanding === 0) ? null : saveChip(row);

// ---- Rows ------------------------------------------------------------------------------------------------------------------------------------------

export interface ItemRowModel {
  readonly id: string;
  /** The item type: a row opens the note screen, or the canvas for a `canvas` (`item-route.ts`). */
  readonly type: ReplicaItem['type'];
  readonly title: string;
  readonly typeLabel: string;
  readonly flags: readonly string[];
  readonly tags: readonly string[];
  readonly updated: string;
  readonly chip: SaveChip | null;
  /** One sentence for screen readers: title, type, flags, save state and age. */
  readonly accessibilityLabel: string;
}

export function toItemRow(item: ReplicaItem, save: ItemSaveRow | undefined, now: number): ItemRowModel {
  const flags = itemFlags(item);
  const chip = rowChip(save);
  const updated = formatRelativeTime(item.updatedAt, now);
  const title = itemTitle(item);
  const parts = [title, TYPE_LABELS[item.type], ...flags, ...(chip === null ? [] : [chip.label]), `updated ${updated}`];
  return { id: item.id, type: item.type, title, typeLabel: TYPE_LABELS[item.type], flags, tags: item.tags, updated, chip, accessibilityLabel: parts.join(', ') };
}

// ---- Needs review reasons (PD-159, PD-160), ported from the web ------------------------------------------------------------------------------------

export const CONFLICT_COPY_REASON = 'Edited on two devices — this is the copy of the other version.';
export const DELETED_EDIT_REASON = 'Edited while deleted elsewhere — kept in trash with your edit.';
export const GENERIC_REVIEW_REASON = 'This item needs a look.';
/** What a host that cannot clear the flag says in place of a "Mark reviewed" button (Android cannot in Milestone 880: it is a Hub route). */
export const MARK_REVIEWED_NEEDS_HUB = 'Marking this reviewed needs the Hub. Open DUDE-DevTools from your Hub in a browser; until then it stays listed here.';

export interface ReviewReason {
  readonly kind: 'conflict-copy' | 'deleted-edit' | 'other';
  readonly text: string;
  /** The other version (`conflictOf`) to open, for a conflict copy. */
  readonly link: { readonly itemId: string; readonly label: string } | null;
  readonly hint: string;
}

export function reviewReason(item: Pick<ReplicaItem, 'conflictOf' | 'deletedEdit'>): ReviewReason {
  if (item.conflictOf !== null) {
    return { kind: 'conflict-copy', text: CONFLICT_COPY_REASON, link: { itemId: item.conflictOf, label: 'Open the original' }, hint: 'Compare the two, keep what you want, then mark it reviewed on your Hub. Nothing was lost.' };
  }
  if (item.deletedEdit) {
    return { kind: 'deleted-edit', text: DELETED_EDIT_REASON, link: null, hint: 'Restore it from the trash on your Hub to keep it, or leave it there. Your edit was not dropped.' };
  }
  return { kind: 'other', text: GENERIC_REVIEW_REASON, link: null, hint: 'Mark it reviewed on your Hub once you have looked.' };
}

// ---- Attachments -----------------------------------------------------------------------------------------------------------------------------------

export interface AttachmentContext {
  /** The Hub cannot be reached right now (no session, or the last run could not reach it). */
  readonly offline: boolean;
  /** What is left of the storage budget (budget minus used), or null when unknown. */
  readonly freeBytes: number | null;
}

export interface AttachmentAvailability {
  readonly kind: 'on-device' | 'not-downloaded' | 'needs-hub' | 'over-budget';
  readonly label: 'On this device' | 'Not downloaded';
  readonly note: string | null;
  /** The open/download action works: the file is here, or it can be fetched now within the budget. */
  readonly canOpen: boolean;
}

/** On Android a file that is here opens through the system share sheet; one that is not is fetched from the Hub only within the budget and never while offline. */
export function attachmentAvailability(attachment: Pick<AttachmentRow, 'blob' | 'size'>, context: AttachmentContext): AttachmentAvailability {
  if (attachment.blob === 'present') return { kind: 'on-device', label: 'On this device', note: null, canOpen: true };
  const label = 'Not downloaded';
  if (context.offline) return { kind: 'needs-hub', label, note: 'Not downloaded — needs the Hub. You are offline, so it cannot be fetched until you reconnect.', canOpen: false };
  if (context.freeBytes !== null && attachment.size > context.freeBytes) {
    return { kind: 'over-budget', label, note: `Not downloaded — it does not fit what is left of your storage budget (${formatBudget(Math.max(0, context.freeBytes))} free). Raise the budget in Settings > SaveSphere.`, canOpen: false };
  }
  return { kind: 'not-downloaded', label, note: 'Not downloaded — opening it fetches it from the Hub, within your storage budget.', canOpen: true };
}

export interface AttachmentRowModel {
  readonly id: string;
  readonly name: string;
  readonly mediaType: string;
  readonly sizeLabel: string;
  readonly roleLabel: string;
  readonly trashed: boolean;
  readonly availability: AttachmentAvailability;
  readonly actionLabel: string;
  readonly accessibilityLabel: string;
}

export function toAttachmentRow(attachment: AttachmentRow, context: AttachmentContext): AttachmentRowModel {
  const availability = attachmentAvailability(attachment, context);
  const actionLabel = availability.kind === 'on-device' ? 'Open' : 'Download and open';
  return {
    id: attachment.id, name: attachment.name, mediaType: attachment.mediaType, sizeLabel: formatBytes(attachment.size), roleLabel: attachment.role === 'original' ? 'Original file' : 'Attachment',
    trashed: attachment.trashedAt !== null, availability, actionLabel,
    accessibilityLabel: `${attachment.name}, ${formatBytes(attachment.size)}, ${availability.label}${availability.note === null ? '' : `. ${availability.note}`}`,
  };
}

/** Removed attachments are hidden unless asked for. */
export const visibleAttachments = (attachments: readonly AttachmentRow[], showRemoved: boolean): readonly AttachmentRow[] =>
  showRemoved ? attachments : attachments.filter((attachment) => attachment.trashedAt === null);

/** Words for an engine refusal while fetching an attachment; never the raw error. */
export function attachmentFailure(error: unknown): string {
  const reason = (error as { reason?: unknown } | null)?.reason;
  if (reason === 'over-budget') return 'This file does not fit your storage budget. Raise the budget in Settings > SaveSphere, then try again.';
  if (reason === 'not-on-hub') return 'The Hub no longer has this file.';
  if (reason === 'mismatch') return 'The downloaded file did not match its checksum and was discarded. Try again.';
  if (reason === 'not-synced') return 'This attachment has not reached this device yet. Sync, then try again.';
  return 'The file could not be downloaded. Check the connection to your Hub and try again.';
}

// ---- Backlinks and the read-only body --------------------------------------------------------------------------------------------------------------

export interface BacklinkModel { readonly itemId: string; readonly title: string; readonly note: string | null; readonly accessibilityLabel: string }

export function toBacklinks(rows: readonly BacklinkRow[]): readonly BacklinkModel[] {
  const seen = new Set<string>();
  const out: BacklinkModel[] = [];
  for (const row of rows) {
    if (seen.has(row.fromItemId)) continue;
    seen.add(row.fromItemId);
    const title = row.fromTitle.trim() === '' ? UNTITLED : row.fromTitle;
    out.push({ itemId: row.fromItemId, title, note: row.fromTrashed ? 'In trash' : null, accessibilityLabel: `Linked from ${title}${row.fromTrashed ? ', in trash' : ''}` });
  }
  return out;
}

export const EDITING_NOTE = 'This text is read-only here.';

export interface BodyBlock { readonly blockId: string; readonly kind: 'heading' | 'paragraph'; readonly text: string }

export interface BodyModel {
  readonly blocks: readonly BodyBlock[];
  /** Said above or instead of the text: why it may be missing or old. Null when there is nothing to caution about. */
  readonly caution: string | null;
  readonly editingNote: string;
}

/**
 * The read-only body of a note: the derived passages as plain paragraphs in block order (native code never decodes the document, PD-173). Since Milestone 881 the editor
 * WebView shows an editable note; this is what a file, a note whose text is not here yet and the PD-155 fallback (the editor failed) show. `stale` is true while the document changed since anyone derived its passages (a remote edit arrived), so the words say so.
 */
export function toBody(item: Pick<ReplicaItem, 'type'>, passages: readonly PassageRow[], stale: boolean): BodyModel {
  const blocks = passages.filter((p) => p.text.trim() !== '').map((p): BodyBlock => ({ blockId: p.blockId, kind: p.kind === 'heading' ? 'heading' : 'paragraph', text: p.text }));
  if (item.type === 'file') return { blocks: [], caution: null, editingNote: EDITING_NOTE };
  // A canvas (Milestone 994 part B): the text found on it (typed text and recognized handwriting, derived by the Hub and brought by the feed), read-only; the canvas itself opens in its own screen.
  if (item.type === 'canvas') return { blocks, caution: blocks.length === 0 ? 'No text from this canvas is on this device. It may have none, or it has not synced yet.' : null, editingNote: EDITING_NOTE };
  if (blocks.length === 0) {
    return { blocks, caution: stale ? 'The text of this note has arrived but cannot be shown as plain text yet. It will appear with the editor.' : 'This note has no text on this device yet. It may be empty, or its text has not reached this device.', editingNote: EDITING_NOTE };
  }
  return { blocks, caution: stale ? 'This note changed on another device; the text below may be out of date until the editor opens it.' : null, editingNote: EDITING_NOTE };
}

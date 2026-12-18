import type { SaveSphereItem, SaveSpherePurgeResponse, SaveSpherePurgeSummary, SaveSphereTrashSummary } from '@dude-devtools/contracts/hub';
import { formatBytes } from './savesphere-view-model';

/** How long the Hub keeps an item in the trash before the daily job marks it purge-eligible (PD-130), used until the Hub's own `retentionDays` is read. */
export const DEFAULT_RETENTION_DAYS = 30;
/** The Hub's purge confirmation lives 60 seconds. Counted from when the preview ARRIVED on this page, so a skewed clock cannot make it look valid. */
export const PURGE_TOKEN_TTL_MS = 60_000;

export const PERMANENT_SENTENCE = 'Deleting is permanent: the items, their attachments, their version history and their stored files are removed from your Hub and cannot be restored.';
export const BACKUP_SENTENCE =
  'Backups keep a purged item until they pass their own retention, because a purge never rewrites a backup. Restoring an older backup brings purged items back.';
export const STEP_UP_SENTENCE = 'You may be asked for your owner password again before anything is deleted.';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface TrashNote {
  /** Marked by the daily job: the owner may purge it. */
  readonly eligible: boolean;
  /** Whole days left before it becomes purge-eligible (0 when it is, or when it is due today). */
  readonly daysLeft: number;
  /** One sentence: always text, never colour alone ("Purge eligible", "12 days left in the trash", "Last day in the trash"). */
  readonly text: string;
}

/** The trash badge of a trashed item; null for a live item. The Hub's `purgeEligible` flag wins over the clock (the daily job decides, nothing else does). */
export function trashNote(item: Pick<SaveSphereItem, 'trashedAt' | 'purgeEligible'>, now: number, retentionDays = DEFAULT_RETENTION_DAYS): TrashNote | null {
  if (item.trashedAt === null) return null;
  if (item.purgeEligible) return { eligible: true, daysLeft: 0, text: 'Purge eligible' };
  const trashed = Date.parse(item.trashedAt);
  const elapsedDays = Number.isNaN(trashed) ? 0 : Math.max(0, Math.floor((now - trashed) / DAY_MS));
  const daysLeft = Math.max(0, retentionDays - elapsedDays);
  if (daysLeft === 0) return { eligible: false, daysLeft, text: 'Becomes purge eligible at the next daily check' };
  return { eligible: false, daysLeft, text: daysLeft === 1 ? '1 day left in the trash' : `${daysLeft} days left in the trash` };
}

const plural = (count: number, one: string, many: string): string => `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;

/** The toolbar sentence over the trash view. */
export function describeTrashSummary(summary: SaveSphereTrashSummary): string {
  if (summary.trashed === 0) return 'The trash is empty.';
  const held = `${plural(summary.trashed, 'item is', 'items are')} in the trash`;
  const eligible = summary.purgeEligible === 0
    ? `none is past the ${summary.retentionDays}-day limit yet`
    : `${summary.purgeEligible.toLocaleString('en-US')} ${summary.purgeEligible === 1 ? 'is' : 'are'} past the ${summary.retentionDays}-day limit and can be purged`;
  return `${held}; ${eligible}.`;
}

export interface PreviewRow {
  readonly label: string;
  readonly value: string;
}

/** The counts of a purge preview, in the order the owner weighs them. */
export function previewRows(summary: SaveSpherePurgeSummary): readonly PreviewRow[] {
  return [
    { label: 'Items deleted', value: summary.items.toLocaleString('en-US') },
    { label: 'Attachments deleted (including removed ones)', value: summary.attachments.toLocaleString('en-US') },
    { label: 'Stored document and history', value: formatBytes(summary.docBytes) },
    { label: 'Files freed from the Hub disk', value: `${summary.blobCount.toLocaleString('en-US')} (${formatBytes(summary.blobBytes)})` },
    { label: 'Links removed with them', value: summary.linksRemoved.toLocaleString('en-US') },
    { label: 'Wikilinks in other notes left unresolved', value: summary.linksDemoted.toLocaleString('en-US') },
  ];
}

/** Extra sentences the preview needs: a pass cut at the per-request maximum, and what happens to links in surviving notes. */
export function previewNotes(summary: SaveSpherePurgeSummary): readonly string[] {
  const notes: string[] = [];
  if (summary.truncated) {
    notes.push(`This pass covers the oldest ${summary.items.toLocaleString('en-US')} of ${summary.eligibleTotal.toLocaleString('en-US')} purge-eligible items. Run the purge again afterwards for the rest.`);
  }
  if (summary.linksDemoted > 0) {
    notes.push('Notes that link to these items keep the link text, but it will no longer open anything.');
  }
  return notes;
}

export const acknowledgementLabel = (items: number): string =>
  `I understand that ${plural(items, 'item', 'items')} will be deleted permanently and that backups keep them until their retention expires.`;

/** The word of the desktop's typed confirmation (32-SS5, Milestone 1044): the owner types `PURGE <count>`, exactly, for more than one item. */
export const PURGE_WORD = 'PURGE';
/** The exact phrase the desktop asks for: the word and the number of items the PREVIEW said (so a different count is not a confirmation of this preview). */
export const purgePhrase = (items: number): string => `${PURGE_WORD} ${items}`;
/** Whether what was typed confirms a purge of `items`: exactly one needs no phrase (the explicit delete button is the confirmation), more than one needs the phrase (case-sensitive, surrounding blanks ignored). */
export const typedConfirmationMatches = (typed: string, items: number): boolean => items === 1 || (items > 1 && typed.trim() === purgePhrase(items));
export const typedConfirmationLabel = (items: number): string => `Type ${purgePhrase(items)} to confirm that ${plural(items, 'item', 'items')} will be deleted permanently.`;
/** Said after a desktop purge: the Hub deleted at once, and this computer's copy follows by sync. */
export const DESKTOP_SYNC_SENTENCE = "This computer's copy removes them when it next syncs with the Hub, which was just requested.";

export const confirmButtonLabel = (items: number): string => `Delete ${plural(items, 'item', 'items')} permanently`;

/** The title the owner sees over the preview. */
export const previewTitle = (summary: SaveSpherePurgeSummary): string =>
  summary.mode === 'items' ? (summary.items === 1 ? 'Delete this item permanently' : 'Delete these items permanently') : 'Purge items past the trash limit';

/** The selection of a purge: every purge-eligible item, or exactly these trashed items. */
export type PurgeSelection = { readonly mode: 'eligible' } | { readonly mode: 'items'; readonly itemIds: readonly string[] };

export const selectionIds = (selection: PurgeSelection): readonly string[] | undefined => (selection.mode === 'items' ? selection.itemIds : undefined);

/** Whether a preview received at `previewedAt` can still be applied at `now`. */
export const previewIsFresh = (previewedAt: number, now: number): boolean => now - previewedAt < PURGE_TOKEN_TTL_MS;

/** The result sentence for the live region (counts only, never a title). */
export function describeResult(result: SaveSpherePurgeResponse): string {
  if (result.purged === 0) return 'Nothing was deleted: the items were already gone.';
  const parts = [`Deleted ${plural(result.purged, 'item', 'items')} permanently`, plural(result.attachments, 'attachment', 'attachments')];
  const freed = result.blobsDeleted === 0 ? 'no files were removed from the Hub disk' : `${plural(result.blobsDeleted, 'file', 'files')} (${formatBytes(result.bytesFreed)}) removed from the Hub disk`;
  const sentences = [`${parts[0]} with ${parts[1]}; ${freed}.`];
  if (result.linksDemoted > 0) sentences.push(`${plural(result.linksDemoted, 'link', 'links')} in other notes no longer ${result.linksDemoted === 1 ? 'opens' : 'open'} anything.`);
  if (result.blobsDeferred > 0) sentences.push(`${plural(result.blobsDeferred, 'file', 'files')} could not be removed right now and will be cleaned up by the regular collector.`);
  sentences.push('Backups keep these items until their retention expires.');
  return sentences.join(' ');
}

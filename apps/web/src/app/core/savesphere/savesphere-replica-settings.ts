import type { SaveSphereReplicaPreview } from '@dude-devtools/contracts/hub';
import type { SaveSphereLocalStatus } from '@dude-devtools/contracts';
import { formatBytes, formatRelativeTime } from './savesphere-view-model';

/**
 * The pure half of Settings > Sync > SaveSphere on the desktop (Milestone 878, chunk B2; PD-171, PD-174): how the replica's status reads, what the first-sync
 * preview says, the budget input, and the flow that keeps the download behind the owner's confirmation (preview, then budget, then confirm; and the two-step
 * delete of the local copy). No Angular and no I/O: `SaveSphereReplicaService` runs it, and a spec pins the confirmation boundary.
 */

export const GIB = 1024 ** 3;
export const MIB = 1024 ** 2;
/** The Hub's bounds (`SaveSphereReplicaPreview.minBudgetBytes` and `maxBudgetBytes`); the preview carries the real ones and these are only used before it arrives. */
export const BUDGET_MIN_BYTES = 256 * MIB;
export const BUDGET_MAX_BYTES = 1024 * GIB;
export const DESKTOP_DEFAULT_BUDGET_BYTES = 10 * GIB;

// ---- Budget input ----------------------------------------------------------------------------------------------------------------------------------

export interface BudgetBounds { readonly minBytes: number; readonly maxBytes: number }
export const DEFAULT_BUDGET_BOUNDS: BudgetBounds = { minBytes: BUDGET_MIN_BYTES, maxBytes: BUDGET_MAX_BYTES };

export type BudgetParse = { readonly ok: true; readonly bytes: number } | { readonly ok: false; readonly message: string };

/** The budget text is a number of GiB (decimals allowed, so 0.5 is 512 MiB). Anything that is not a finite positive number, or is outside the Hub's bounds, is refused with a sentence. */
export function parseBudgetGiB(text: string, bounds: BudgetBounds = DEFAULT_BUDGET_BOUNDS): BudgetParse {
  const trimmed = text.trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return { ok: false, message: 'Enter the budget as a number of GiB, for example 10.' };
  const bytes = Math.round(Number(trimmed) * GIB);
  if (!Number.isSafeInteger(bytes) || bytes <= 0) return { ok: false, message: 'Enter the budget as a number of GiB, for example 10.' };
  if (bytes < bounds.minBytes) return { ok: false, message: `The budget cannot be smaller than ${formatBudget(bounds.minBytes)}.` };
  if (bytes > bounds.maxBytes) return { ok: false, message: `The budget cannot be larger than ${formatBudget(bounds.maxBytes)}.` };
  return { ok: true, bytes };
}

/** `10 GiB`, `512 MiB`, `1 TiB`: whole numbers where they are whole. */
export function formatBudget(bytes: number): string {
  const tib = bytes / (GIB * 1024);
  if (Number.isInteger(tib) && tib >= 1) return `${tib} TiB`;
  const gib = bytes / GIB;
  if (gib >= 1) return `${Number.isInteger(gib) ? gib : Math.round(gib * 10) / 10} GiB`;
  return `${Math.round(bytes / MIB)} MiB`;
}

export const budgetText = (bytes: number): string => String(Math.round((bytes / GIB) * 1000) / 1000);

// ---- The first-sync preview ------------------------------------------------------------------------------------------------------------------------

export type PreviewFit = 'all' | 'partial' | 'required-over';

export interface PreviewSummary {
  /** Label and value rows, in reading order. */
  readonly rows: ReadonlyArray<{ readonly label: string; readonly value: string }>;
  readonly fit: PreviewFit;
  /** The sentence that says what fits the budget (never promises more than the preview says). */
  readonly fitSentence: string;
  /** Always shown: nothing has been downloaded, and the vault is never copied. */
  readonly notes: readonly string[];
}

const plural = (n: number, one: string, many: string): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export function previewFitOf(preview: Pick<SaveSphereReplicaPreview, 'fits' | 'allFits'>): PreviewFit {
  if (!preview.fits) return 'required-over';
  return preview.allFits ? 'all' : 'partial';
}

export function summarizePreview(preview: SaveSphereReplicaPreview): PreviewSummary {
  const c = preview.counts;
  const rows = [
    { label: 'Items', value: `${c.items.toLocaleString('en-US')} (${plural(c.notes, 'note', 'notes')}, ${plural(c.files, 'file item', 'file items')}, ${c.trashedItems.toLocaleString('en-US')} in the trash)` },
    { label: 'Notebooks, tags and links', value: `${plural(c.collections, 'collection', 'collections')}, ${plural(c.tags, 'tag', 'tags')}, ${plural(c.links, 'link', 'links')}` },
    { label: 'Note text', value: formatBytes(preview.documentBytes) },
    { label: 'Metadata (estimate)', value: formatBytes(preview.metadataBytesEstimate) },
    { label: 'Attachments', value: `${plural(c.attachments, 'file', 'files')}, ${formatBytes(preview.attachmentBytes)}` },
    { label: 'Needed on this device', value: `${formatBytes(preview.requiredBytes)} (notes and metadata, never removed)` },
    { label: 'Storage budget', value: formatBudget(preview.budgetBytes) },
  ];
  const fit = previewFitOf(preview);
  const notes = ['Nothing has been downloaded yet. It starts only when you confirm.', 'The vault is never copied to this device.'];
  let fitSentence: string;
  if (fit === 'all') {
    fitSentence = `Everything fits: ${formatBytes(preview.totalBytes)} of the ${formatBudget(preview.budgetBytes)} budget.`;
  } else if (fit === 'partial') {
    fitSentence = `Your notes and metadata (${formatBytes(preview.requiredBytes)}) fit. ${plural(preview.attachmentsFitCount, 'attachment', 'attachments')} (${formatBytes(preview.attachmentsFitBytes)}) of ${c.attachments.toLocaleString('en-US')} fit what is left, newest and pinned first. The rest stay on the Hub, and opening one later fetches it only if it fits.`;
  } else {
    fitSentence = `Your notes and metadata need ${formatBytes(preview.requiredBytes)}, which is ${formatBytes(preview.overByBytes)} more than this budget. Raise the budget to continue; nothing can be copied until it fits.`;
  }
  return { rows, fit, fitSentence, notes };
}

export const boundsOf = (preview: SaveSphereReplicaPreview | null): BudgetBounds =>
  preview === null ? DEFAULT_BUDGET_BOUNDS : { minBytes: preview.minBudgetBytes, maxBytes: preview.maxBudgetBytes };

// ---- Status ----------------------------------------------------------------------------------------------------------------------------------------

export type ReplicaTone = 'ok' | 'busy' | 'warn' | 'error' | 'off';

export interface ReplicaHeadline {
  readonly tone: ReplicaTone;
  /** A short state word for the chip: `Off`, `Setup not finished`, `Up to date`, `Syncing`, `Offline`, `Paused`, `Problem`. */
  readonly label: string;
  readonly detail: string;
}

export const OFFLINE_SENTENCE = 'Offline — your edits are saved on this device and will upload when reconnected.';

const BLOCKED_REASONS: Readonly<Record<string, string>> = {
  'needs-first-sync': 'finish the first sync in the section above',
  paused: 'sync is paused for this device',
  revoked: 'this device was disconnected from the Hub',
  standalone: 'this device is standalone and not connected to a Hub',
  consent: 'the SaveSphere category is not turned on for this device',
  'hub-outdated': 'the Hub needs an update',
  'needs-reconcile': 'the Hub needs to be reconciled with this device first',
  'replica-outdated': 'DUDE-DevTools on this device needs an update',
};

const RUN_FAILURES: Readonly<Record<string, string>> = {
  feed: 'reading changes from the Hub',
  ops: 'sending your edits',
  'docs-push': 'sending note text',
  'docs-pull': 'receiving note text',
  blobs: 'downloading attachments',
};

/** A fixed sentence for the owner; nothing the Agent or the Hub wrote is repeated. */
export function describeReplica(status: SaveSphereLocalStatus | null, now: number = Date.now()): ReplicaHeadline {
  if (status === null) return { tone: 'busy', label: 'Checking', detail: 'Reading the state of this device’s SaveSphere copy…' };
  const copy = status.localCopy.exists ? ` A local copy of ${formatBytes(status.localCopy.bytes)} is still on this device.` : '';
  switch (status.phase) {
    case 'category-off':
    case 'not-enabled':
      return { tone: 'off', label: 'Off', detail: `SaveSphere is not copied to this device.${copy}` };
    case 'needs-confirm':
      return { tone: 'warn', label: 'Setup not finished', detail: 'You turned SaveSphere on but have not confirmed what to copy and how much space to use. Nothing has been downloaded.' };
    case 'blocked': {
      const why = status.blockedBy === null ? undefined : BLOCKED_REASONS[status.blockedBy];
      return { tone: 'warn', label: 'Paused', detail: `Syncing cannot run right now${why === undefined ? '' : `: ${why}`}. Your notes stay readable and editable on this device.` };
    }
    case 'offline':
      return { tone: 'warn', label: 'Offline', detail: OFFLINE_SENTENCE };
    case 'syncing':
      return { tone: 'busy', label: 'Syncing', detail: 'Syncing with your Hub…' };
    case 'idle':
      return { tone: 'ok', label: 'Up to date', detail: status.lastSyncedAt === null ? 'Waiting for the first sync to finish.' : `Last synced ${formatRelativeTime(status.lastSyncedAt, now)}.` };
    case 'error': {
      const where = status.lastRun?.error === null || status.lastRun === null ? undefined : RUN_FAILURES[status.lastRun.error.phase];
      return { tone: 'error', label: 'Problem', detail: `The last sync did not finish${where === undefined ? '' : ` while ${where}`}. Your edits are safe on this device; use Sync now to try again.` };
    }
    case 'unavailable':
      return { tone: 'error', label: 'Unavailable', detail: `The local copy could not be opened (it is damaged or was written by a newer DUDE-DevTools). It has not been deleted.${copy}` };
  }
}

export interface StatusFact { readonly label: string; readonly value: string }

export function statusFacts(status: SaveSphereLocalStatus, now: number = Date.now()): readonly StatusFact[] {
  const facts: StatusFact[] = [
    { label: 'Last sync', value: status.lastSyncedAt === null ? 'Never' : `${formatRelativeTime(status.lastSyncedAt, now)} (${status.lastSyncedAt.slice(0, 16).replace('T', ' ')} UTC)` },
    { label: 'Waiting to upload', value: status.save.outstanding === 0 ? 'Nothing' : plural(status.save.outstanding, 'change', 'changes') },
    { label: 'Conflicts to review', value: status.save.conflicts === 0 ? 'None' : String(status.save.conflicts) },
    { label: 'Refused by the Hub', value: status.save.failed === 0 ? 'None' : plural(status.save.failed, 'change', 'changes') },
  ];
  if (status.counts !== null) facts.push({ label: 'On this device', value: `${plural(status.counts.items, 'item', 'items')} (${status.counts.trashed} in the trash)` });
  if (status.usage !== null) facts.push({ label: 'Storage used', value: `${formatBytes(status.usage.usedBytes)} of ${formatBudget(status.usage.budgetBytes)}${status.usage.overBudget ? ' (over budget; unpinned attachments will be removed)' : ''}` });
  return facts;
}

/** The one-line notice the SaveSphere list shows on a desktop (null when there is nothing to say). Offline is not an error: edits are safe and queue. */
export function replicaBanner(status: SaveSphereLocalStatus | null): { readonly kind: 'info' | 'warning' | 'error'; readonly text: string } | null {
  if (status === null) return null;
  switch (status.phase) {
    case 'offline':
      return { kind: 'info', text: OFFLINE_SENTENCE };
    case 'blocked':
      return { kind: 'warning', text: 'Syncing is paused. Your edits are saved on this device and will upload when it resumes. See Settings > Sync.' };
    case 'error':
      return { kind: 'error', text: 'The last sync did not finish. Your edits are safe on this device. Use Sync now in Settings > Sync, or wait: it retries by itself.' };
    case 'unavailable':
      return { kind: 'error', text: 'The local SaveSphere copy could not be opened. See Settings > Sync.' };
    default:
      return null;
  }
}

/** Whether Disable and Delete make sense: there is something to stop, or something on disk. */
export const canDisable = (status: SaveSphereLocalStatus | null): boolean => status !== null && (status.enabled || status.phase === 'needs-confirm') && status.categoryEnabled;
export const hasLocalCopy = (status: SaveSphereLocalStatus | null): boolean => status !== null && status.localCopy.exists;
export const isReplicating = (status: SaveSphereLocalStatus | null): boolean => status !== null && status.categoryEnabled && status.enabled && status.confirmed;
export const unsentEdits = (status: SaveSphereLocalStatus | null): number => (status === null ? 0 : status.save.outstanding);

// ---- The flow: preview, then budget, then confirm; delete in two steps ----------------------------------------------------------------------------

export type ReplicaFlow =
  | { readonly step: 'idle' }
  | { readonly step: 'preparing' }
  | { readonly step: 'preview'; readonly preview: SaveSphereReplicaPreview; readonly budgetBytes: number; readonly refreshing: boolean }
  | { readonly step: 'starting'; readonly preview: SaveSphereReplicaPreview; readonly budgetBytes: number }
  | { readonly step: 'wipe-confirm'; readonly unsent: number }
  | { readonly step: 'wipe-discard-confirm'; readonly unsent: number }
  | { readonly step: 'wiping'; readonly discard: boolean; readonly unsent: number };

export type ReplicaFlowEvent =
  | { readonly type: 'enable-clicked' }
  | { readonly type: 'preview-ready'; readonly preview: SaveSphereReplicaPreview }
  | { readonly type: 'budget-edited'; readonly budgetBytes: number }
  | { readonly type: 'refresh-clicked' }
  | { readonly type: 'confirm-clicked' }
  | { readonly type: 'confirmed' }
  | { readonly type: 'failed' }
  | { readonly type: 'cancel' }
  | { readonly type: 'wipe-clicked'; readonly unsent: number }
  | { readonly type: 'wipe-confirmed' }
  | { readonly type: 'wipe-kept' }
  | { readonly type: 'wiped' };

export const IDLE: ReplicaFlow = { step: 'idle' };

/** The preview is current for the budget in the box, fits, and no refresh is running: the only state from which Confirm may start the download. */
export function canConfirm(flow: ReplicaFlow): boolean {
  return flow.step === 'preview' && !flow.refreshing && flow.preview.budgetBytes === flow.budgetBytes && flow.preview.fits;
}

export function reduceReplicaFlow(flow: ReplicaFlow, event: ReplicaFlowEvent): ReplicaFlow {
  switch (event.type) {
    case 'enable-clicked':
      return flow.step === 'idle' ? { step: 'preparing' } : flow;
    case 'preview-ready':
      if (flow.step === 'preparing') return { step: 'preview', preview: event.preview, budgetBytes: event.preview.budgetBytes, refreshing: false };
      if (flow.step === 'preview' && flow.refreshing) return { step: 'preview', preview: event.preview, budgetBytes: flow.budgetBytes, refreshing: false };
      return flow;
    case 'budget-edited':
      return flow.step === 'preview' ? { ...flow, budgetBytes: event.budgetBytes } : flow;
    case 'refresh-clicked':
      return flow.step === 'preview' && !flow.refreshing ? { ...flow, refreshing: true } : flow;
    case 'confirm-clicked':
      return canConfirm(flow) && flow.step === 'preview' ? { step: 'starting', preview: flow.preview, budgetBytes: flow.budgetBytes } : flow;
    case 'confirmed':
      return flow.step === 'starting' ? IDLE : flow;
    case 'failed':
      if (flow.step === 'preparing') return IDLE;
      if (flow.step === 'preview') return { ...flow, refreshing: false };
      if (flow.step === 'starting') return { step: 'preview', preview: flow.preview, budgetBytes: flow.budgetBytes, refreshing: false };
      if (flow.step === 'wiping') return IDLE;
      return flow;
    case 'cancel':
      return flow.step === 'preview' || flow.step === 'wipe-confirm' || flow.step === 'wipe-discard-confirm' ? IDLE : flow;
    case 'wipe-clicked':
      return flow.step === 'idle' ? { step: 'wipe-confirm', unsent: event.unsent } : flow;
    case 'wipe-confirmed':
      if (flow.step === 'wipe-confirm') return { step: 'wiping', discard: false, unsent: flow.unsent };
      if (flow.step === 'wipe-discard-confirm') return { step: 'wiping', discard: true, unsent: flow.unsent };
      return flow;
    case 'wipe-kept':
      return flow.step === 'wiping' && !flow.discard ? { step: 'wipe-discard-confirm', unsent: flow.unsent } : flow;
    case 'wiped':
      return flow.step === 'wiping' ? IDLE : flow;
  }
}

/** Busy flows must not be cancelled from under a running call. */
export const flowIsBusy = (flow: ReplicaFlow): boolean => flow.step === 'preparing' || flow.step === 'starting' || flow.step === 'wiping' || (flow.step === 'preview' && flow.refreshing);

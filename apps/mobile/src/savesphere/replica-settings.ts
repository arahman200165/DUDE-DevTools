import type { SaveSphereReplicaPreview } from '@dude-devtools/contracts/hub';
import { formatBytes, formatRelativeTime, plural } from './format';
import type { ReplicaSyncStatus } from './sync-engine';
import type { ReplicaStateView, ReplicaUsage } from './types';
import type { SaveSummary } from './save-state';

/**
 * The pure half of Settings > SaveSphere on Android (32-SS2, Milestone 880, PD-171, PD-174): a port of the desktop's `savesphere-replica-settings.ts` (apps/mobile imports
 * no web code). It words the status, summarizes the first-sync preview, parses the budget and holds the flow that keeps the download behind the owner's confirmation
 * (preview, then budget, then confirm; deleting the local copy in two steps and a third that names unsent edits). `reduceReplicaFlow` is the confirmation boundary and has
 * its own spec; the screen only renders what it returns.
 */

export const GIB = 1024 ** 3;
export const MIB = 1024 ** 2;
export const BUDGET_MIN_BYTES = 256 * MIB;
export const BUDGET_MAX_BYTES = 1024 * GIB;
export const ANDROID_DEFAULT_BUDGET_BYTES = 2 * GIB;

// ---- Budget input ----------------------------------------------------------------------------------------------------------------------------------

export interface BudgetBounds { readonly minBytes: number; readonly maxBytes: number }
export const DEFAULT_BUDGET_BOUNDS: BudgetBounds = { minBytes: BUDGET_MIN_BYTES, maxBytes: BUDGET_MAX_BYTES };
export type BudgetParse = { readonly ok: true; readonly bytes: number } | { readonly ok: false; readonly message: string };

/** `10 GiB`, `512 MiB`, `1 TiB`: whole numbers where they are whole. */
export function formatBudget(bytes: number): string {
  const tib = bytes / (GIB * 1024);
  if (Number.isInteger(tib) && tib >= 1) return `${tib} TiB`;
  const gib = bytes / GIB;
  if (gib >= 1) return `${Number.isInteger(gib) ? gib : Math.round(gib * 10) / 10} GiB`;
  return `${Math.round(bytes / MIB)} MiB`;
}

/** The budget text is a number of GiB (decimals allowed, so 0.5 is 512 MiB); anything else, or a value outside the Hub's bounds, is refused with a sentence. */
export function parseBudgetGiB(text: string, bounds: BudgetBounds = DEFAULT_BUDGET_BOUNDS): BudgetParse {
  const trimmed = text.trim().replace(',', '.');
  const bad = { ok: false, message: 'Enter the budget as a number of GiB, for example 2.' } as const;
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return bad;
  const bytes = Math.round(Number(trimmed) * GIB);
  if (!Number.isSafeInteger(bytes) || bytes <= 0) return bad;
  if (bytes < bounds.minBytes) return { ok: false, message: `The budget cannot be smaller than ${formatBudget(bounds.minBytes)}.` };
  if (bytes > bounds.maxBytes) return { ok: false, message: `The budget cannot be larger than ${formatBudget(bounds.maxBytes)}.` };
  return { ok: true, bytes };
}

export const budgetText = (bytes: number): string => String(Math.round((bytes / GIB) * 1000) / 1000);

export const boundsOf = (preview: SaveSphereReplicaPreview | null): BudgetBounds =>
  preview === null ? DEFAULT_BUDGET_BOUNDS : { minBytes: preview.minBudgetBytes, maxBytes: preview.maxBudgetBytes };

// ---- The first-sync preview ------------------------------------------------------------------------------------------------------------------------

export type PreviewFit = 'all' | 'partial' | 'required-over';

export interface PreviewSummary {
  readonly rows: ReadonlyArray<{ readonly label: string; readonly value: string }>;
  readonly fit: PreviewFit;
  /** What fits the budget; never promises more than the preview says. */
  readonly fitSentence: string;
  /** Always shown: nothing is downloaded until confirmation, the vault is never copied, Android syncs only in the foreground. */
  readonly notes: readonly string[];
}

export function previewFitOf(preview: Pick<SaveSphereReplicaPreview, 'fits' | 'allFits'>): PreviewFit {
  if (!preview.fits) return 'required-over';
  return preview.allFits ? 'all' : 'partial';
}

export function summarizePreview(preview: SaveSphereReplicaPreview): PreviewSummary {
  const c = preview.counts;
  const rows = [
    { label: 'Items', value: `${c.items.toLocaleString('en-US')} (${plural(c.notes, 'note', 'notes')}, ${plural(c.files, 'file item', 'file items')}, ${(c.bookmarks ?? 0) > 0 ? `${plural(c.bookmarks ?? 0, 'bookmark', 'bookmarks')}, ` : ''}${c.trashedItems.toLocaleString('en-US')} in the trash)` },
    { label: 'Notebooks, tags and links', value: `${plural(c.collections, 'collection', 'collections')}, ${plural(c.tags, 'tag', 'tags')}, ${plural(c.links, 'link', 'links')}` },
    { label: 'Note text', value: formatBytes(preview.documentBytes) },
    { label: 'Metadata (estimate)', value: formatBytes(preview.metadataBytesEstimate) },
    { label: 'Attachments', value: `${plural(c.attachments, 'file', 'files')}, ${formatBytes(preview.attachmentBytes)}` },
    { label: 'Needed on this device', value: `${formatBytes(preview.requiredBytes)} (notes and metadata, never removed)` },
    { label: 'Storage budget', value: formatBudget(preview.budgetBytes) },
  ];
  const fit = previewFitOf(preview);
  const notes = [
    'Nothing has been downloaded yet. It starts only when you confirm.',
    'The vault is never copied to this device.',
    'Android syncs only while DUDE-DevTools is open on screen, never in the background.',
  ];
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

// ---- Status ----------------------------------------------------------------------------------------------------------------------------------------

export type ReplicaTone = 'ok' | 'busy' | 'warn' | 'error' | 'off';

export interface ReplicaHeadline {
  readonly tone: ReplicaTone;
  /** A short state word for the chip: `Off`, `Setup not finished`, `Up to date`, `Syncing`, `Paused`, `Problem`. */
  readonly label: string;
  readonly detail: string;
}

/** What the headline reads: the owner's switch, whether a Hub session exists, the replica rows, the last run and whether a run is going. */
export interface ReplicaStatusInput {
  readonly categoryOn: boolean;
  /** A device session for the enrolled Hub exists (the engine can be built). */
  readonly connected: boolean;
  readonly state: ReplicaStateView;
  readonly last: ReplicaSyncStatus | null;
  readonly running: boolean;
  readonly save: SaveSummary;
  readonly usage: ReplicaUsage | null;
  /** The local copy has rows or files even though the category is off. */
  readonly hasLocalCopy: boolean;
}

const RUN_FAILURES: Readonly<Record<string, string>> = {
  feed: 'reading changes from the Hub',
  ops: 'sending your edits',
  'docs-push': 'sending note text',
  'docs-pull': 'receiving note text',
  blobs: 'downloading attachments',
};

/** A fixed sentence for the owner; nothing the Hub or the engine wrote is repeated. */
export function describeReplica(input: ReplicaStatusInput, now: number = Date.now()): ReplicaHeadline {
  const copy = input.hasLocalCopy ? ` A local copy is still on this device${input.usage === null ? '' : ` (${formatBytes(input.usage.usedBytes)})`}.` : '';
  if (!input.connected) {
    return { tone: 'off', label: 'Off', detail: `Connect this device to your Hub to use SaveSphere.${copy}` };
  }
  if (!input.categoryOn || !input.state.enabled) {
    if (input.categoryOn && !input.state.enabled) return { tone: 'warn', label: 'Setup not finished', detail: 'You turned SaveSphere on but have not reviewed what to copy. Nothing has been downloaded.' };
    return { tone: 'off', label: 'Off', detail: `SaveSphere is not copied to this device.${copy}` };
  }
  if (!input.state.confirmed) {
    return { tone: 'warn', label: 'Setup not finished', detail: 'You turned SaveSphere on but have not confirmed what to copy and how much space to use. Nothing has been downloaded.' };
  }
  if (input.running) return { tone: 'busy', label: 'Syncing', detail: 'Syncing with your Hub…' };
  const run = input.last;
  if (run !== null && run.outcome === 'blocked') {
    const why = run.error?.kind === 'consent' ? 'the SaveSphere category is not turned on for this device' : run.error?.kind === 'auth' ? 'the Hub did not accept this device' : run.error?.kind === 'outdated' ? 'DUDE on this device needs an update' : undefined;
    return { tone: 'warn', label: 'Paused', detail: `Syncing cannot run right now${why === undefined ? '' : `: ${why}`}. Your notes stay readable on this device.` };
  }
  if (run !== null && run.outcome === 'failed') {
    if (run.error?.kind === 'unavailable') return { tone: 'warn', label: 'Offline', detail: 'Offline. What is on this device stays readable and will sync when the Hub is reachable.' };
    const where = run.error === null ? undefined : RUN_FAILURES[run.error.phase];
    return { tone: 'error', label: 'Problem', detail: `The last sync did not finish${where === undefined ? '' : ` while ${where}`}. Your edits are safe on this device; it tries again by itself while DUDE-DevTools is open.` };
  }
  if (input.state.lastError !== null && input.state.failureCount > 0 && run === null) {
    return { tone: 'error', label: 'Problem', detail: 'The last sync did not finish. Your edits are safe on this device; it tries again by itself while DUDE-DevTools is open.' };
  }
  return { tone: 'ok', label: 'Up to date', detail: input.state.lastSyncedAt === null ? 'Waiting for the first sync to finish. It runs while DUDE-DevTools is open on screen.' : `Last synced ${formatRelativeTime(input.state.lastSyncedAt, now)}.` };
}

export interface StatusFact { readonly label: string; readonly value: string }

export function statusFacts(input: ReplicaStatusInput, now: number = Date.now()): readonly StatusFact[] {
  const facts: StatusFact[] = [
    { label: 'Last sync', value: input.state.lastSyncedAt === null ? 'Never' : `${formatRelativeTime(input.state.lastSyncedAt, now)} (${input.state.lastSyncedAt.slice(0, 16).replace('T', ' ')} UTC)` },
    { label: 'Waiting to upload', value: input.save.outstanding === 0 ? 'Nothing' : plural(input.save.outstanding, 'change', 'changes') },
    { label: 'Conflicts to review', value: input.save.conflicts === 0 ? 'None' : String(input.save.conflicts) },
    { label: 'Refused by the Hub', value: input.save.failed === 0 ? 'None' : plural(input.save.failed, 'change', 'changes') },
  ];
  if (input.usage !== null) facts.push({ label: 'Storage used', value: `${formatBytes(input.usage.usedBytes)} of ${formatBudget(input.usage.budgetBytes)}${input.usage.overBudget ? ' (over budget; unpinned attachments will be removed)' : ''}` });
  return facts;
}

/** Whether the SaveSphere destination is offered: the category is on and the owner confirmed the first sync. Readable offline and while a sync is failing. */
export const isReplicating = (input: Pick<ReplicaStatusInput, 'categoryOn' | 'state'>): boolean => input.categoryOn && input.state.enabled && input.state.confirmed;
/** Whether "Turn off, keep local copy" makes sense. */
export const canTurnOff = (input: Pick<ReplicaStatusInput, 'categoryOn' | 'connected'>): boolean => input.connected && input.categoryOn;
export const unsentEdits = (input: Pick<ReplicaStatusInput, 'save'>): number => input.save.outstanding;

// ---- The flow: preview, then budget, then confirm; delete in two steps (three with unsent edits) ----------------------------------------------------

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

/** The sentences of the delete steps, so the screen and the spec share them. */
export function wipeWording(flow: Extract<ReplicaFlow, { step: 'wipe-confirm' | 'wipe-discard-confirm' | 'wiping' }>): { readonly title: string; readonly body: string; readonly action: string } {
  if (flow.step === 'wipe-discard-confirm') {
    return {
      title: 'Discard unsent changes?',
      body: `${plural(flow.unsent, 'change', 'changes')} on this device ${flow.unsent === 1 ? 'has' : 'have'} not reached the Hub. Deleting the local copy now permanently discards ${flow.unsent === 1 ? 'it' : 'them'}. Go back and sync first to keep ${flow.unsent === 1 ? 'it' : 'them'}.`,
      action: 'Discard unsent changes and delete the local copy',
    };
  }
  return {
    title: 'Delete the local SaveSphere copy?',
    body: 'This removes every SaveSphere note, search index and downloaded attachment from this device and turns the category off. Nothing is deleted from your Hub, and you can copy it again later.',
    action: 'Delete local copy',
  };
}

// ---- Words for a failed action ---------------------------------------------------------------------------------------------------------------------

/** One sentence for an error thrown by the runtime or the Hub; never the raw message (it can name a server, an id or a token). */
export function replicaActionError(error: unknown): string {
  const e = (error ?? {}) as { name?: unknown; code?: unknown; reason?: unknown; status?: unknown };
  if (e.name === 'ReplicaError' && e.code === 'pending-changes') return 'Some changes on this device have not reached the Hub yet. Sync first, or choose to discard them.';
  if (e.reason === 'category-disabled') return 'The Hub has not heard that SaveSphere is turned on for this device yet. Keep DUDE-DevTools open and try again in a moment.';
  if (e.reason === 'replica-not-enabled' || e.reason === 'replica-not-confirmed') return 'SaveSphere setup is not finished on the Hub. Start again from "Turn on SaveSphere".';
  if (e.code === 'not-enrolled') return 'Connect this device to your Hub first.';
  if (e.code === 'revoked' || e.code === 'pin-mismatch' || e.code === 'tls-untrusted' || e.code === 'authority-changed' || e.code === 'key-unavailable' || e.code === 'key-rejected') return 'The Hub connection needs attention. Open Environment & Hub to review it.';
  if (e.status === 429) return 'The Hub is busy. Wait a moment and try again.';
  if (typeof e.status === 'number' && e.status >= 400 && e.status < 500) return 'The Hub did not accept that. Check the budget and try again.';
  return 'The Hub could not be reached. Check the connection and try again; nothing was changed on this device.';
}

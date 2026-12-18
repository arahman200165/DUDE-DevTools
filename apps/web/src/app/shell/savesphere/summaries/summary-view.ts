import { SAVESPHERE_SUMMARY_REFUSAL_REASONS } from '@dude-devtools/contracts/hub';
import type {
  SaveSphereRelatedItem,
  SaveSphereRelatedResponse,
  SaveSphereSummary,
  SaveSphereSummaryPreviewResponse,
  SaveSphereSummaryTarget,
  SaveSphereSummaryTargetKind,
} from '@dude-devtools/contracts/hub';
import type { CopilotBlock } from '@dude-devtools/savesphere-ai/copilot-render';
import { answerView, formatMicroUsd, plural } from '../ask/ask-view';
import type { RefusalView } from '../ask/ask-view';

/**
 * The pure rules of the summary and related-items panels (32-SS5, Milestone 1037, PD-258): the closed refusal reasons to plain words ("summary", never "question"), the view of a stored summary (a label that says it is not the
 * owner's text, its provenance, the stale badge as TEXT, how much was read, its points with the citations the Hub verified, the "Unsupported" flag), the disclosure shown BEFORE a summary is sent, and the related items grouped
 * into links, backlinks and similar items. No signal, no Hub, no DOM: the store and the two small panels only bind these.
 */

export const SUMMARY_LABEL = 'AI summary — not your text';
export const STALE_BADGE = 'Stale — the source changed';
export const GENERAL_KNOWLEDGE_NOTE = 'General knowledge — not backed by your notes';
export const SUMMARY_UNSUPPORTED_FLAG = 'Unsupported: your notes do not back this';
export const NEEDS_HUB_TEXT = 'Summaries need your Hub';
export const RELATED_NEEDS_HUB_TEXT = 'Related items need your Hub';
export const RELATED_DEGRADED_NOTE = 'Similar items need embeddings — showing links only';

// ---- Refusals and errors ---------------------------------------------------------------------------------------------------------------------------

const SETTINGS = { action: 'settings', actionLabel: 'Open the AI settings' } as const;
const NONE = { action: null, actionLabel: null } as const;

const REFUSALS: Readonly<Record<(typeof SAVESPHERE_SUMMARY_REFUSAL_REASONS)[number], RefusalView>> = {
  'task-disabled': { text: 'Summaries are turned off, so nothing was summarized. Turn them on in the AI settings and choose a chat provider.', ...SETTINGS },
  paused: { text: 'AI is paused on your Hub, so nothing was summarized. Resume it in the AI settings.', ...SETTINGS },
  'no-provider': { text: 'No provider is chosen for summaries yet. Add a local or cloud provider in the AI settings and choose it for summaries.', ...SETTINGS },
  'spend-cap': { text: 'Your monthly spend cap does not allow this summary (a cap of $0.00 allows no cloud summary). Raise the cap in the AI settings, or choose a local provider.', ...SETTINGS },
  'unsupported-slot': { text: 'The provider or model chosen for summaries cannot chat. Choose a chat model for it in the AI settings.', ...SETTINGS },
  'never-cloud': { text: 'An item in this summary is marked "never send to cloud" and summaries use a cloud provider, so nothing was sent.', ...NONE },
  vault: { text: 'Vault items are never sent to an AI provider, so nothing was summarized.', ...NONE },
  'circuit-open': { text: 'The provider failed several times in a row, so the Hub is not calling it for a while. Try again later.', ...NONE },
  timeout: { text: 'The provider did not answer in time. Nothing was stored; try again.', ...NONE },
  'provider-error': { text: 'The provider reported an error. Nothing was stored; try again.', ...NONE },
  'provider-refused': { text: 'The provider declined to write this summary.', ...NONE },
  'invalid-response': { text: 'The provider sent a summary that could not be used. Nothing was stored; try again.', ...NONE },
  'input-too-large': { text: 'The passages to summarize are larger than the model accepts. Summarize a smaller notebook or collection, or one item.', ...NONE },
  aborted: { text: 'The summary was cancelled.', ...NONE },
  'no-sources': { text: 'There is nothing to summarize here yet: no readable passages were found.', ...NONE },
  'bad-answer': { text: 'The model did not answer in the required format, so nothing was shown or stored. Try again.', ...NONE },
};

const GENERIC: RefusalView = { text: 'The summary could not be made. Nothing was changed.', ...NONE };

/** True for one of the closed summary refusals. */
export const isSummaryRefusalReason = (code: string): boolean => Object.hasOwn(REFUSALS, code);

/** The plain-language text and next step for one of the Hub's closed summary refusals; an unknown one reads as the generic sentence (never the Hub's own text). */
export const summaryRefusalView = (reason: string): RefusalView => (isSummaryRefusalReason(reason) ? REFUSALS[reason as keyof typeof REFUSALS] : GENERIC);

/** The sentence for a failed call: a closed refusal is worded above; a transport or session failure has a fixed sentence of its own. */
export function summaryErrorView(code: string): RefusalView {
  if (isSummaryRefusalReason(code)) return summaryRefusalView(code);
  switch (code) {
    case 'network': return { text: 'The Hub could not be reached. Check that it is running.', ...NONE };
    case 'unavailable':
    case 'conflict': return { text: 'Summaries are not available on this Hub yet.', ...NONE };
    case 'unauthorized': return { text: 'You are not signed in to the Hub. Sign in again.', ...NONE };
    case 'rate-limited': return { text: 'Too many requests. Wait a moment and try again.', ...NONE };
    default: return GENERIC;
  }
}

// ---- The disclosure before sending -----------------------------------------------------------------------------------------------------------------

export interface SummaryDisclosureItem {
  readonly itemId: string;
  readonly title: string;
  readonly passages: number;
}

export interface SummaryDisclosureView {
  readonly egress: 'local' | 'cloud' | null;
  readonly provider: string;
  readonly headline: string;
  /** The items whose passages would be sent: listed for a cloud provider only (a local one shows the count alone). */
  readonly items: readonly SummaryDisclosureItem[];
  readonly cost: string | null;
  readonly cap: string | null;
  readonly capOk: boolean;
  readonly notes: readonly string[];
  readonly refusal: RefusalView | null;
  readonly refusalReason: string | null;
  /** Nothing prevents the send (no refusal, a provider, passages to read, and for a cloud provider the cap allows it). */
  readonly canSend: boolean;
  /** A cloud provider: the owner presses an explicit Send; a summary is never sent to the cloud on its own. */
  readonly needsExplicitSend: boolean;
}

const providerLabel = (providerId: string | null, model: string | null): string => (providerId === null ? 'the provider' : model === null || model === '' ? providerId : `${providerId} (${model})`);

/** The cap check line of a preview: what is spent, what is left, and whether this summary fits. */
export function summaryCapLine(cap: SaveSphereSummaryPreviewResponse['cap']): string {
  if (cap.monthlyCapMicroUsd === 0) return 'Your monthly cap is $0.00, so no cloud summary can run. Set a cap in the AI settings.';
  const state = `${formatMicroUsd(cap.spentMicroUsd)} spent of ${formatMicroUsd(cap.monthlyCapMicroUsd)}, ${formatMicroUsd(cap.remainingMicroUsd)} left`;
  return cap.allowed ? `Within your monthly cap: ${state}.` : `This summary would go over your monthly cap: ${state}.`;
}

export function summaryDisclosureView(preview: SaveSphereSummaryPreviewResponse): SummaryDisclosureView {
  const provider = providerLabel(preview.providerId, preview.model);
  const cloud = preview.egress === 'cloud';
  const notes: string[] = [];
  if (preview.excludedNeverCloud > 0) notes.push(`${plural(preview.excludedNeverCloud, 'item')} marked "never send to cloud" ${preview.excludedNeverCloud === 1 ? 'was' : 'were'} left out.`);
  if (preview.droppedPassages > 0) notes.push(`${plural(preview.droppedPassages, 'more passage')} did not fit and ${preview.droppedPassages === 1 ? 'was' : 'were'} left out.`);
  if (preview.candidateItems > preview.itemCount && preview.itemCount > 0) notes.push(`Only ${plural(preview.itemCount, 'item')} of ${preview.candidateItems.toLocaleString('en-US')} can be read for one summary.`);
  if (preview.existing) notes.push('A current summary exists; this one replaces it.');
  let headline: string;
  if (preview.egress === null) headline = 'No provider is chosen for summaries, so nothing can be sent.';
  else if (preview.passageCount === 0) headline = 'No passage was found, so no notes will be sent.';
  else if (cloud) headline = `${plural(preview.passageCount, 'passage')} from ${plural(preview.itemCount, 'item')} will be sent to ${provider}.`;
  else headline = `${plural(preview.passageCount, 'passage')} will go to your local provider ${provider}. Nothing leaves your machine.`;
  const capOk = !cloud || preview.cap.allowed;
  const refusal = preview.refusal === null ? null : summaryRefusalView(preview.refusal);
  return {
    egress: preview.egress,
    provider,
    headline,
    items: cloud ? preview.items.map((item) => ({ itemId: item.itemId, title: item.title === '' ? 'Untitled' : item.title, passages: item.passages })) : [],
    cost: cloud ? `Estimated cost: ${preview.estimatedCostMicroUsd === null ? 'unknown (this model has no price set)' : formatMicroUsd(preview.estimatedCostMicroUsd)}` : null,
    cap: cloud ? summaryCapLine(preview.cap) : null,
    capOk,
    notes,
    refusal,
    refusalReason: preview.refusal,
    canSend: preview.refusal === null && preview.egress !== null && preview.passageCount > 0 && capOk,
    needsExplicitSend: cloud,
  };
}

/** What a preview was made for: the target. A preview authorizes a send for the SAME target only. */
export const targetKey = (target: SaveSphereSummaryTarget): string => `${target.kind}:${target.id}`;

// ---- A stored summary ------------------------------------------------------------------------------------------------------------------------------

export interface SummaryCitationView {
  readonly key: string;
  readonly itemId: string;
  readonly blockId: string;
  readonly title: string;
}

export interface SummaryPointView {
  readonly text: string;
  /** Only the citations the Hub verified for this point, each a link to the cited item. */
  readonly citations: readonly SummaryCitationView[];
  readonly unsupported: boolean;
  /** The words of the flag, shown as text and not by color alone; null for a supported point. */
  readonly flag: string | null;
}

export interface SummaryView {
  readonly id: string;
  readonly label: string;
  readonly provenance: string;
  /** "Stale — the source changed" when the source changed since; null otherwise. Text, never color alone. */
  readonly staleBadge: string | null;
  readonly stale: boolean;
  readonly origin: 'notes' | 'general-knowledge';
  readonly generalKnowledgeNote: string | null;
  /** The summary text as the closed Markdown token tree; an `item-link` is kept only for an item one of the points cites. */
  readonly blocks: readonly CopilotBlock[];
  readonly truncated: boolean;
  readonly coverage: string;
  readonly points: readonly SummaryPointView[];
  readonly hasUnsupported: boolean;
}

const INSTANT = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/;

/** `2026-12-17 10:00 UTC` from an ISO instant (no time-zone guessing; an unreadable instant says so). */
export function formatCreated(createdAt: string): string {
  const match = INSTANT.exec(createdAt);
  return match === null ? 'an unknown time' : `${match[1]} ${match[2]} UTC`;
}

/** "Based on 12 of 40 items, 20 passages", plus a note when passages did not fit. */
export function coverageLine(covered: SaveSphereSummary['covered']): string {
  const passages = plural(covered.passages, 'passage');
  const items = covered.candidateItems > 0 ? `${covered.items.toLocaleString('en-US')} of ${plural(covered.candidateItems, 'item')}` : plural(covered.items, 'item');
  const dropped = covered.droppedPassages > 0 ? ` (${plural(covered.droppedPassages, 'more passage')} did not fit)` : '';
  return `Based on ${items}, ${passages}${dropped}`;
}

export function summaryView(summary: SaveSphereSummary): SummaryView {
  const claims = summary.points.map((point) => ({ text: point.text, citations: point.citations, unsupported: point.unsupported, answerStart: null, answerEnd: null }));
  // The same renderer the Copilot uses: a link to an item stays a link only for an item the points cite.
  const rendered = answerView({ answer: summary.summary, claims, source: summary.source, mixed: false, hasUnsupported: summary.hasUnsupported });
  const points = summary.points.map((point): SummaryPointView => ({
    text: point.text,
    citations: point.citations.map((c, i) => ({ key: `${c.itemId}:${c.blockId}:${i}`, itemId: c.itemId, blockId: c.blockId, title: c.title === '' ? 'Untitled' : c.title })),
    unsupported: point.unsupported,
    flag: point.unsupported ? SUMMARY_UNSUPPORTED_FLAG : null,
  }));
  const provider = providerLabel(summary.providerId === '' ? null : summary.providerId, summary.model);
  return {
    id: summary.id,
    label: SUMMARY_LABEL,
    provenance: `Written by ${provider} on ${formatCreated(summary.createdAt)}`,
    staleBadge: summary.stale ? STALE_BADGE : null,
    stale: summary.stale,
    origin: summary.source,
    generalKnowledgeNote: summary.source === 'general-knowledge' ? GENERAL_KNOWLEDGE_NOTE : null,
    blocks: rendered.blocks,
    truncated: rendered.truncated,
    coverage: coverageLine(summary.covered),
    points,
    hasUnsupported: summary.hasUnsupported || points.some((p) => p.unsupported),
  };
}

/** The panel heading for a target kind. */
export const targetHeading = (kind: SaveSphereSummaryTargetKind): string => (kind === 'item' ? 'Summary of this item' : kind === 'notebook' ? 'Summary of this notebook' : 'Summary of this collection');

// ---- Related items ---------------------------------------------------------------------------------------------------------------------------------

export interface RelatedRowView {
  readonly itemId: string;
  readonly title: string;
  /** `87% similar` for a similar item; null for a link. */
  readonly similarity: string | null;
}

export interface RelatedSectionView {
  readonly key: SaveSphereRelatedItem['reason'];
  readonly heading: string;
  readonly rows: readonly RelatedRowView[];
}

export interface RelatedView {
  readonly sections: readonly RelatedSectionView[];
  readonly empty: boolean;
  readonly degradedNote: string | null;
}

const SECTION_HEADINGS: Readonly<Record<SaveSphereRelatedItem['reason'], string>> = { linked: 'Linked from this item', backlink: 'Linking to this item', similar: 'Similar items' };
const SECTION_ORDER: readonly SaveSphereRelatedItem['reason'][] = ['linked', 'backlink', 'similar'];

export const similarityText = (similarity: number | null): string | null => (similarity === null || !Number.isFinite(similarity) ? null : `${Math.round(Math.min(1, Math.max(0, similarity)) * 100)}% similar`);

export function relatedView(response: SaveSphereRelatedResponse): RelatedView {
  const sections = SECTION_ORDER.map((key): RelatedSectionView => ({
    key,
    heading: SECTION_HEADINGS[key],
    rows: response.items.filter((item) => item.reason === key).map((item) => ({ itemId: item.itemId, title: item.title === '' ? 'Untitled' : item.title, similarity: key === 'similar' ? similarityText(item.similarity) : null })),
  })).filter((section) => section.rows.length > 0);
  return { sections, empty: response.items.length === 0, degradedNote: response.degraded === 'no-embeddings' ? RELATED_DEGRADED_NOTE : null };
}

/** The sentence for a failed related-items read (no AI is involved). */
export function relatedErrorText(code: string): string {
  switch (code) {
    case 'network': return 'The Hub could not be reached. Check that it is running.';
    case 'unauthorized': return 'You are not signed in to the Hub. Sign in again.';
    case 'rate-limited': return 'Too many requests. Wait a moment and try again.';
    default: return 'Related items could not be read. Try again.';
  }
}

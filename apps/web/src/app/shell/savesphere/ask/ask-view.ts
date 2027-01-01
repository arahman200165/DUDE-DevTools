import { SAVESPHERE_COPILOT_LIMITS } from '@dude-devtools/contracts/hub';
import type {
  SaveSphereCopilotThread,
  SaveSphereAiSettings,
  SaveSphereCopilotAskRequest,
  SaveSphereCopilotAskResponse,
  SaveSphereCopilotClaim,
  SaveSphereCopilotDisclosure,
  SaveSphereCopilotPreviewRequest,
  SaveSphereCopilotPreviewResponse,
  SaveSphereCopilotScope,
  SaveSphereCopilotThreadSummary,
  SaveSphereCopilotTurn,
} from '@dude-devtools/contracts/hub';
import { renderCopilotMarkdown } from '@dude-devtools/savesphere-ai/copilot-render';
import type { CopilotBlock, CopilotInline } from '@dude-devtools/savesphere-ai/copilot-render';

/**
 * The pure rules of the Ask panel (32-SS5, Milestone 1036, PD-258): the scope filters to a request, the closed refusal reasons to plain words, money from integer micro-USD, the disclosure a question shows BEFORE it is sent,
 * and the view of an answer (its sanitized Markdown tree, its claims with their citations, the "Unsupported" flag and the "general knowledge" label) and of the thread list. No signal, no Hub, no DOM: the page's store and
 * its small components only bind these.
 */

export const ASK_LIMITS = SAVESPHERE_COPILOT_LIMITS;

// ---- Scope filters ---------------------------------------------------------------------------------------------------------------------------------

/** What the filter controls hold: every field is a string ('' is "no filter"); the dates are the `YYYY-MM-DD` of a date input. */
export interface AskScopeFilters {
  readonly notebookId: string;
  readonly collectionId: string;
  readonly typeId: string;
  readonly dateFrom: string;
  readonly dateTo: string;
  /** "Only this item and its links": an item id, or ''. */
  readonly onlyItemId: string;
}

export const EMPTY_SCOPE: AskScopeFilters = { notebookId: '', collectionId: '', typeId: '', dateFrom: '', dateTo: '', onlyItemId: '' };

const ITEM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isItemId = (value: string): boolean => ITEM_ID.test(value);

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The local calendar day of a `YYYY-MM-DD`, or null when it is not a real date. */
function parseDay(value: string): { y: number; m: number; d: number } | null {
  const match = DAY.exec(value);
  if (match === null) return null;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(y, m - 1, d);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d ? { y, m, d } : null;
}

/** The first instant of the owner's local day (the Hub compares the last-updated time against it). */
export function dayStartIso(value: string): string | null {
  const day = parseDay(value);
  return day === null ? null : new Date(day.y, day.m - 1, day.d, 0, 0, 0, 0).toISOString();
}

/** The last instant of the owner's local day: a date-only "to" would otherwise stop at its midnight. */
export function dayEndIso(value: string): string | null {
  const day = parseDay(value);
  return day === null ? null : new Date(day.y, day.m - 1, day.d, 23, 59, 59, 999).toISOString();
}

/** Why the filters cannot be used, or null. */
export function scopeProblem(filters: AskScopeFilters): string | null {
  if (filters.dateFrom !== '' && dayStartIso(filters.dateFrom) === null) return 'The "from" date is not a valid date.';
  if (filters.dateTo !== '' && dayEndIso(filters.dateTo) === null) return 'The "to" date is not a valid date.';
  if (filters.dateFrom !== '' && filters.dateTo !== '' && filters.dateFrom > filters.dateTo) return 'The "from" date is after the "to" date.';
  return null;
}

/** The filters as the request's `scope`; undefined when nothing narrows the question. A filter that is empty, or a date or item id that is not valid, is left out (`scopeProblem` reports the dates). */
export function scopeToPayload(filters: AskScopeFilters): SaveSphereCopilotScope | undefined {
  const scope: { -readonly [K in keyof SaveSphereCopilotScope]: SaveSphereCopilotScope[K] } = {};
  if (isItemId(filters.notebookId)) scope.notebookId = filters.notebookId;
  if (isItemId(filters.collectionId)) scope.collectionId = filters.collectionId;
  const typeId = filters.typeId.trim();
  if (typeId !== '' && typeId.length <= 80) scope.typeId = typeId;
  const from = filters.dateFrom === '' ? null : dayStartIso(filters.dateFrom);
  if (from !== null) scope.dateFrom = from;
  const to = filters.dateTo === '' ? null : dayEndIso(filters.dateTo);
  if (to !== null) scope.dateTo = to;
  if (isItemId(filters.onlyItemId)) scope.onlyItemId = filters.onlyItemId;
  return Object.keys(scope).length === 0 ? undefined : scope;
}

/** True when at least one filter narrows the question. */
export const hasScope = (filters: AskScopeFilters): boolean => scopeToPayload(filters) !== undefined;

export function questionProblem(question: string): string | null {
  const text = question.trim();
  if (text === '') return 'Type a question first.';
  if (text.length > ASK_LIMITS.questionChars) return `A question can be at most ${ASK_LIMITS.questionChars.toLocaleString('en-US')} characters; this one is ${text.length.toLocaleString('en-US')}.`;
  return null;
}

export interface AskRequestInput {
  readonly question: string;
  readonly threadId: string | null;
  readonly filters: AskScopeFilters;
  readonly allowGeneralKnowledge: boolean;
}

export function previewPayload(input: AskRequestInput): SaveSphereCopilotPreviewRequest {
  const scope = scopeToPayload(input.filters);
  return { question: input.question.trim(), ...(input.threadId === null ? {} : { threadId: input.threadId }), ...(scope === undefined ? {} : { scope }) };
}

export function askPayload(input: AskRequestInput): SaveSphereCopilotAskRequest {
  return { ...previewPayload(input), ...(input.allowGeneralKnowledge ? { allowGeneralKnowledge: true } : {}) };
}

/** What a preview was made for: a question, a thread and the filters. A preview only authorizes a send of the SAME request, so the key changes with any of them. */
export const requestKey = (input: AskRequestInput): string => JSON.stringify([input.question.trim(), input.threadId, scopeToPayload(input.filters) ?? null, input.allowGeneralKnowledge]);

// ---- Refusals and errors ---------------------------------------------------------------------------------------------------------------------------

export interface RefusalView {
  readonly text: string;
  /** What the notice offers next: the AI settings page, a new conversation, or nothing. */
  readonly action: 'settings' | 'new-thread' | null;
  readonly actionLabel: string | null;
}

const SETTINGS = { action: 'settings', actionLabel: 'Open the AI settings' } as const;
const NONE = { action: null, actionLabel: null } as const;

const REFUSALS: Readonly<Record<string, RefusalView>> = {
  'task-disabled': { text: 'The Copilot is turned off, so nothing was asked. Turn it on in the AI settings and choose a chat provider.', ...SETTINGS },
  paused: { text: 'AI is paused on your Hub, so nothing was asked. Resume it in the AI settings.', ...SETTINGS },
  'no-provider': { text: 'No chat provider is chosen for the Copilot yet. Add a local or cloud provider in the AI settings and choose it for the Copilot.', ...SETTINGS },
  'spend-cap': { text: 'Your monthly spend cap does not allow this question (a cap of $0.00 allows no cloud question). Raise the cap in the AI settings, or choose a local provider.', ...SETTINGS },
  'unsupported-slot': { text: 'The provider or model chosen for the Copilot cannot chat. Choose a chat model for it in the AI settings.', ...SETTINGS },
  'never-cloud': { text: 'An item that matches is marked "never send to cloud" and the Copilot uses a cloud provider, so nothing was sent.', ...NONE },
  vault: { text: 'Vault items are never sent to an AI provider, so nothing was asked.', ...NONE },
  'circuit-open': { text: 'The provider failed several times in a row, so the Hub is not calling it for a while. Try again later.', ...NONE },
  timeout: { text: 'The provider did not answer in time. Nothing was stored; try again.', ...NONE },
  'provider-error': { text: 'The provider reported an error. Nothing was stored; try again.', ...NONE },
  'provider-refused': { text: 'The provider declined to answer this question.', ...NONE },
  'invalid-response': { text: 'The provider sent an answer that could not be used. Nothing was stored; try again.', ...NONE },
  'input-too-large': { text: 'The question and the matching passages are larger than the model accepts. Narrow the scope or shorten the question.', ...NONE },
  aborted: { text: 'The question was cancelled.', ...NONE },
  'no-sources': { text: 'Nothing in the chosen scope matches your question. Widen the filters, or allow an answer from general knowledge.', ...NONE },
  'bad-answer': { text: 'The model did not answer in the required format, so nothing was shown or stored. Try again.', ...NONE },
  'thread-full': { text: `This thread has reached its limit of ${ASK_LIMITS.maxTurns} questions. Start a new thread.`, action: 'new-thread', actionLabel: 'New thread' },
};

const GENERIC: RefusalView = { text: 'The Copilot could not answer. Nothing was changed.', ...NONE };

/** The plain-language text and next step for one of the Hub's closed refusal reasons; an unknown one reads as the generic sentence (never the Hub's own text). */
export const refusalView = (reason: string): RefusalView => REFUSALS[reason] ?? GENERIC;

/** True for a code that is one of the closed refusals. */
export const isRefusalReason = (code: string): boolean => Object.hasOwn(REFUSALS, code);

/** The sentence for a failed call: a closed refusal reason is worded above; a transport or session failure has a fixed sentence of its own. */
export function errorView(code: string): RefusalView {
  if (isRefusalReason(code)) return refusalView(code);
  switch (code) {
    case 'network': return { text: 'The Hub could not be reached. Check that it is running.', ...NONE };
    case 'unavailable':
    case 'conflict': return { text: 'The Copilot is not available on this Hub yet.', ...NONE };
    case 'unauthorized': return { text: 'You are not signed in to the Hub. Sign in again.', ...NONE };
    case 'rate-limited': return { text: 'Too many requests. Wait a moment and try again.', ...NONE };
    default: return GENERIC;
  }
}

/** Whether the Copilot can be asked now, from the AI settings (null when they could not be read: then the preview decides). */
export function copilotReadiness(settings: SaveSphereAiSettings | null): { readonly ready: boolean; readonly view: RefusalView | null } {
  if (settings === null) return { ready: true, view: null };
  const task = settings.tasks.copilot;
  if (!task.enabled) return { ready: false, view: refusalView('task-disabled') };
  if (settings.paused) return { ready: false, view: refusalView('paused') };
  if (task.providerId === undefined || !settings.providers.some((p) => p.id === task.providerId)) return { ready: false, view: refusalView('no-provider') };
  return { ready: true, view: null };
}

// ---- Money -----------------------------------------------------------------------------------------------------------------------------------------

const MICRO = 1_000_000;

/**
 * Dollars from INTEGER micro-USD, with string and integer arithmetic only (no floating-point division): whole dollars with thousands separators, then the fraction with trailing zeros trimmed but at least cents:
 * `4200` is `$0.0042`, `1_500_000` is `$1.50`, `1` is `$0.000001`. Null, a negative, a fraction or an unsafe integer reads as `unknown`.
 */
export function formatMicroUsd(micro: number | null | undefined): string {
  if (micro === null || micro === undefined || !Number.isSafeInteger(micro) || micro < 0) return 'unknown';
  const whole = Math.floor(micro / MICRO);
  let fraction = String(micro - whole * MICRO).padStart(6, '0').replace(/0+$/, '');
  if (fraction.length < 2) fraction = fraction.padEnd(2, '0');
  return `$${String(whole).replace(/\B(?=(\d{3})+$)/g, ',')}.${fraction}`;
}

export const plural = (count: number, one: string, many = `${one}s`): string => `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;

/** The cap check line of a preview: what is spent, what is left, and whether this question fits. */
export function capLine(cap: SaveSphereCopilotPreviewResponse['cap']): string {
  if (cap.monthlyCapMicroUsd === 0) return 'Your monthly cap is $0.00, so no cloud question can run. Set a cap in the AI settings.';
  const state = `${formatMicroUsd(cap.spentMicroUsd)} spent of ${formatMicroUsd(cap.monthlyCapMicroUsd)}, ${formatMicroUsd(cap.remainingMicroUsd)} left`;
  return cap.allowed ? `Within your monthly cap: ${state}.` : `This question would go over your monthly cap: ${state}.`;
}

// ---- The disclosure before sending -----------------------------------------------------------------------------------------------------------------

export interface DisclosureItem {
  readonly itemId: string;
  readonly title: string;
  readonly passages: number;
}

export interface DisclosureView {
  readonly egress: 'local' | 'cloud' | null;
  readonly provider: string;
  readonly headline: string;
  /** The items whose passages would be sent: listed for a cloud provider only (a local one shows the count alone). */
  readonly items: readonly DisclosureItem[];
  readonly cost: string | null;
  readonly cap: string | null;
  readonly capOk: boolean;
  readonly notes: readonly string[];
  readonly refusal: RefusalView | null;
  readonly refusalReason: string | null;
  /** Nothing prevents the send (no refusal, a provider, and for a cloud provider the cap allows it). */
  readonly canSend: boolean;
  /** A cloud provider: the owner presses an explicit Send, a question is never sent on its own. */
  readonly needsExplicitSend: boolean;
}

const providerLabel = (providerId: string | null, model: string | null): string => (providerId === null ? 'the provider' : model === null || model === '' ? providerId : `${providerId} (${model})`);

export function disclosureView(preview: SaveSphereCopilotPreviewResponse): DisclosureView {
  const provider = providerLabel(preview.providerId, preview.model);
  const cloud = preview.egress === 'cloud';
  const notes: string[] = [];
  if (preview.excludedNeverCloud > 0) notes.push(`${plural(preview.excludedNeverCloud, 'item')} marked "never send to cloud" ${preview.excludedNeverCloud === 1 ? 'was' : 'were'} left out.`);
  if (preview.droppedPassages > 0) notes.push(`${plural(preview.droppedPassages, 'more matching passage')} did not fit and ${preview.droppedPassages === 1 ? 'was' : 'were'} left out.`);
  if (preview.degraded !== null || preview.retrievalMode === 'fts') notes.push('The search used keywords only (the meaning index was not usable), so related passages may be missing.');
  let headline: string;
  if (preview.egress === null) headline = 'No chat provider is chosen, so nothing can be sent.';
  else if (preview.passageCount === 0) headline = 'No passage matches, so no notes will be sent.';
  else if (cloud) headline = `${plural(preview.passageCount, 'passage')} from ${preview.itemCount === 1 ? 'this' : 'these'} ${plural(preview.itemCount, 'item')} will be sent to ${provider}.`;
  else headline = `${plural(preview.passageCount, 'passage')} will go to your local provider ${provider}. Nothing leaves your machine.`;
  const refusal = preview.refusal === null ? null : refusalView(preview.refusal);
  const capOk = !cloud || preview.cap.allowed;
  return {
    egress: preview.egress,
    provider,
    headline,
    items: cloud ? preview.items.map((item) => ({ itemId: item.itemId, title: item.title === '' ? 'Untitled' : item.title, passages: item.passages })) : [],
    cost: cloud ? `Estimated cost: ${preview.estimatedCostMicroUsd === null ? 'unknown (this model has no price set)' : formatMicroUsd(preview.estimatedCostMicroUsd)}` : null,
    cap: cloud ? capLine(preview.cap) : null,
    capOk,
    notes,
    refusal,
    refusalReason: preview.refusal,
    canSend: preview.refusal === null && preview.egress !== null && capOk,
    needsExplicitSend: cloud,
  };
}

/** One line under a live answer: what was sent and what it cost (a local provider has no cost). */
export function sentLine(disclosure: SaveSphereCopilotDisclosure): string {
  const provider = providerLabel(disclosure.providerId, disclosure.model);
  if (disclosure.egress === 'local') return `${plural(disclosure.passageCount, 'passage')} from ${plural(disclosure.itemCount, 'item')} went to your local provider ${provider}.`;
  const estimate = disclosure.estimatedCostMicroUsd === null ? '' : ` (estimated ${formatMicroUsd(disclosure.estimatedCostMicroUsd)})`;
  return `${plural(disclosure.passageCount, 'passage')} from ${plural(disclosure.itemCount, 'item')} were sent to ${provider}. Cost ${formatMicroUsd(disclosure.costMicroUsd)}${estimate}.`;
}

// ---- The answer ------------------------------------------------------------------------------------------------------------------------------------

export const GENERAL_KNOWLEDGE_LABEL = 'From general knowledge — not from your notes';
export const MIXED_LABEL = 'Partly from general knowledge — not every sentence comes from your notes';
export const NOTES_LABEL = 'From your notes';
export const UNSUPPORTED_FLAG = 'Unsupported: your notes do not back this claim';

export interface AskCitationView {
  /** A guest wrote in the cited passage (PD-280): the chip says so. */
  readonly guestWritten?: boolean;
  readonly key: string;
  readonly itemId: string;
  readonly blockId: string;
  readonly title: string;
}

export interface AskClaimView {
  readonly text: string;
  readonly citations: readonly AskCitationView[];
  readonly unsupported: boolean;
  /** The words of the flag ("Unsupported: ..."), shown as text and not by color alone; null for a supported claim. */
  readonly flag: string | null;
}

export interface AskSourceView {
  readonly itemId: string;
  readonly title: string;
  readonly claims: number;
}

export interface AskAnswerView {
  /** The answer as the closed Markdown token tree, with every `item-link` kept only for an item the answer is known to have used; the template renders it by interpolation. */
  readonly blocks: readonly CopilotBlock[];
  readonly truncated: boolean;
  readonly claims: readonly AskClaimView[];
  /** The items the verified citations point to, once each, with how many claims each backs. */
  readonly sources: readonly AskSourceView[];
  readonly origin: 'notes' | 'general-knowledge';
  readonly originLabel: string;
  readonly mixedLabel: string | null;
  readonly hasUnsupported: boolean;
  readonly plain: string;
}

export interface AnswerSource {
  readonly answer: string;
  readonly claims: readonly SaveSphereCopilotClaim[];
  readonly source: 'notes' | 'general-knowledge';
  readonly mixed: boolean;
  readonly hasUnsupported: boolean;
}

function demote(tokens: readonly CopilotInline[], allowed: ReadonlySet<string>): CopilotInline[] {
  return tokens.map((token): CopilotInline => {
    if (token.type === 'item-link') return allowed.has(token.itemId) ? token : { type: 'text', text: token.label };
    if (token.type === 'bold' || token.type === 'italic') return { type: token.type, children: demote(token.children, allowed) };
    return token;
  });
}

function inlineText(tokens: readonly CopilotInline[]): string {
  return tokens.map((token) => (token.type === 'break' ? '\n' : token.type === 'bold' || token.type === 'italic' ? inlineText(token.children) : token.type === 'item-link' ? token.label : token.text)).join('');
}

/** The answer as plain text (what "Copy answer" puts on the clipboard): no markup characters of the subset beyond list markers. */
export function blocksToPlainText(blocks: readonly CopilotBlock[]): string {
  return blocks
    .map((block) => {
      if (block.type === 'code-block') return block.text;
      if (block.type === 'list') return block.items.map((item, i) => `${block.ordered ? `${block.start + i}.` : '-'} ${inlineText(item)}`).join('\n');
      return inlineText(block.children);
    })
    .join('\n\n');
}

/**
 * The view of one answer. The Hub already replaced links to items that were not retrieved by their label; the client does it again as a second line: an `item-link` stays a link only when its item is one the verified
 * citations name or one of `retrievedItemIds` (the items of the preview the owner saw), and is plain label text otherwise. External URLs, images, HTML and `javascript:` are never tokens at all (the renderer keeps them as text).
 */
export function answerView(input: AnswerSource, retrievedItemIds: Iterable<string> = []): AskAnswerView {
  const titles = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const claim of input.claims) {
    for (const citation of new Set(claim.citations.map((c) => c.itemId))) counts.set(citation, (counts.get(citation) ?? 0) + 1);
    for (const citation of claim.citations) if (!titles.has(citation.itemId)) titles.set(citation.itemId, citation.title);
  }
  const allowed = new Set<string>([...counts.keys(), ...retrievedItemIds]);
  const rendered = renderCopilotMarkdown(input.answer);
  const blocks = rendered.blocks.map((block): CopilotBlock => {
    if (block.type === 'paragraph' || block.type === 'heading') return { ...block, children: demote(block.children, allowed) };
    if (block.type === 'list') return { ...block, items: block.items.map((item) => demote(item, allowed)) };
    return block;
  });
  const claims = input.claims.map((claim): AskClaimView => ({
    text: claim.text,
    citations: claim.citations.map((c, i) => ({ key: `${c.itemId}:${c.blockId}:${i}`, itemId: c.itemId, blockId: c.blockId, title: c.title === '' ? 'Untitled' : c.title, ...(c.guestWritten === true ? { guestWritten: true } : {}) })),
    unsupported: claim.unsupported,
    flag: claim.unsupported ? UNSUPPORTED_FLAG : null,
  }));
  const sources = [...counts.entries()].map(([itemId, count]): AskSourceView => ({ itemId, title: (titles.get(itemId) ?? '') === '' ? 'Untitled' : (titles.get(itemId) as string), claims: count }));
  const general = input.source === 'general-knowledge';
  return {
    blocks,
    truncated: rendered.truncated,
    claims,
    sources,
    origin: input.source,
    originLabel: general ? GENERAL_KNOWLEDGE_LABEL : NOTES_LABEL,
    mixedLabel: !general && input.mixed ? MIXED_LABEL : null,
    hasUnsupported: input.hasUnsupported || claims.some((c) => c.unsupported),
    plain: blocksToPlainText(blocks),
  };
}

export interface AskTurnView {
  readonly id: string;
  readonly question: string;
  readonly answer: AskAnswerView;
  /** What was sent and what it cost: the disclosure line (a live answer) or the count (a stored turn). */
  readonly sent: string;
  readonly at: string | null;
}

/** A turn read back from a stored thread: only the items its claims cite can be linked (the retrieved set of the time is not stored). */
export function storedTurnView(turn: SaveSphereCopilotTurn): AskTurnView {
  return {
    id: turn.id,
    question: turn.question,
    answer: answerView(turn),
    sent: turn.source === 'general-knowledge' && turn.passageCount === 0 ? 'No notes were sent.' : `${plural(turn.passageCount, 'passage')} from ${plural(turn.itemCount, 'item')} were used.`,
    at: turn.at,
  };
}

/** A turn that was just answered. `retrievedItemIds` are the items of the preview the owner saw before sending. */
export function liveTurnView(question: string, response: SaveSphereCopilotAskResponse, retrievedItemIds: Iterable<string>): AskTurnView {
  return { id: response.messageId, question, answer: answerView(response, retrievedItemIds), sent: sentLine(response.disclosure), at: null };
}

// ---- Threads ---------------------------------------------------------------------------------------------------------------------------------------

export interface ThreadRowView {
  readonly id: string;
  readonly title: string;
  readonly meta: string;
  readonly turns: number;
  readonly full: boolean;
}

export function threadRows(threads: readonly SaveSphereCopilotThreadSummary[]): ThreadRowView[] {
  return threads.map((thread) => ({
    id: thread.id,
    title: thread.title.trim() === '' ? 'Untitled thread' : thread.title,
    meta: `${plural(thread.turns, 'question')} · ${thread.updatedAt.slice(0, 10)}`,
    turns: thread.turns,
    full: thread.turns >= ASK_LIMITS.maxTurns,
  }));
}

export const THREAD_LIMITS_NOTE =
  `A thread holds up to ${ASK_LIMITS.maxTurns} questions, and up to ${ASK_LIMITS.maxThreads} threads are kept: starting another then removes the one you used least recently. Threads stay on your Hub, are never synced or exported, and you can delete them here.`;

export const deleteAllLabel = (count: number): string => `Delete all ${count.toLocaleString('en-US')} ${count === 1 ? 'thread' : 'threads'}`;

/** One thread as Markdown (Milestone 1097): each question, its answer and the notes its claims cite, by title. Only what the thread read answers with. */
export function threadMarkdown(thread: SaveSphereCopilotThread): string {
  const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
  const out: string[] = [`# ${oneLine(thread.title)}`, '', `Ask SaveSphere, ${thread.createdAt.slice(0, 10)}, ${thread.model}`];
  for (const turn of thread.messages) {
    out.push('', `## ${oneLine(turn.question)}`, '');
    if (turn.source === 'general-knowledge') out.push('_From general knowledge, not from your notes._', '');
    else if (turn.mixed) out.push('_Partly from general knowledge._', '');
    out.push(turn.answer.trim());
    const cited = new Map<string, string>();
    for (const claim of turn.claims) for (const citation of claim.citations) cited.set(citation.itemId, `${oneLine(citation.title) || 'Untitled'}${citation.guestWritten === true ? ' (written by a guest)' : ''}`);
    if (cited.size > 0) out.push('', 'Sources:', '', ...[...cited.values()].map((title) => `- ${title}`));
    const unsupported = turn.claims.filter((claim) => claim.unsupported);
    if (unsupported.length > 0) out.push('', 'Unsupported by your notes:', '', ...unsupported.map((claim) => `- ${oneLine(claim.text)}`));
  }
  return `${out.join('\n')}\n`;
}

/** A safe file name from the thread title. */
export function threadFileName(title: string): string {
  const slug = title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return `thread-${slug || 'untitled'}.md`;
}

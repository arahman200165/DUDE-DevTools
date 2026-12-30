import { randomBytes } from 'node:crypto';
import {
  AiError, COPILOT_LIMITS, buildCopilotPrompt, estimateCostMicroUsd, parseCopilotAnswer, verifyCitations,
} from '@dude-devtools/savesphere-ai';
import type { CitationEmbeddingSimilarity, CopilotAnswer, ModelInfo, ModelPrice, Provider } from '@dude-devtools/savesphere-ai';
import { SAVESPHERE_COPILOT_LIMITS } from '@dude-devtools/contracts/hub';
import type {
  SaveSphereCopilotAskRequest, SaveSphereCopilotAskResponse, SaveSphereCopilotClaim, SaveSphereCopilotDeleteResponse, SaveSphereCopilotPreviewRequest, SaveSphereCopilotPreviewResponse, SaveSphereCopilotRefusalReason,
  SaveSphereCopilotThread, SaveSphereCopilotThreadsResponse,
} from '@dude-devtools/contracts/hub';
import { SaveSphereError, auditEvent, commit, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import type { HubAi } from '../ai/index.js';
import type { PassageEmbedder } from '../ai/embeddings/embed-core.js';
import { eligibleItem } from '../ai/pipeline/source.js';
import type { Retriever, RetrievedPassage } from './retrieval.js';
import { stripUnsentLinks } from './strip-links.js';
import { THREAD_MAX_BYTES, threadTitleOf } from './thread-store.js';
import type { GuestTaint, StoredClaim, StoredThread, StoredTurn, ThreadStore } from './thread-store.js';

/**
 * The Copilot service (32-SS5, Milestone 1035, PD-258, PD-252, PD-264). `ask` is the whole pipeline, in this order, and it fails CLOSED at every step:
 *
 * 1. the thread (a full one is refused before anything else), then the task's readiness (paused, off, no provider: a closed reason, the provider is never called);
 * 2. retrieval (`retrieval.ts`: hybrid search, never the vault, the trash excluded, the scope filters; items marked never send to cloud are left out for a cloud provider);
 * 3. no passage at all is `no-sources` for a scoped question, or for an unscoped one unless the owner passed `allowGeneralKnowledge` (the prompt then carries no passage and the answer is labelled general knowledge);
 * 4. the fixed prompt (`buildCopilotPrompt`) with a fresh CSPRNG delimiter per request: passages are DELIMITED DATA with opaque numeric handles; ids, block ids and titles never reach the model;
 * 5. ONE broker call under task `copilot` with the ids of the items whose text is sent (so the vault guard, the never-cloud flag, the spend cap, the ledger and the disclosure record all apply); a refusal is a closed reason;
 * 6. the strict parser (`parseCopilotAnswer`): anything that does not fit is `bad-answer`. There is NO repair prompt and no second call (a second call would see more content and cost again);
 * 7. links to items that were not sent are replaced by their label, then `verifyCitations` maps each cited handle back to the passage it named, drops one that does not map, and flags a claim its passage does not support
 *    (lexical support, plus embedding similarity from the local embedder when it is ready);
 * 8. handles are mapped to `{ itemId, blockId }` here, on the Hub, and the turn is stored in the thread (ids only, never passage text) with its audit event in ONE transaction.
 *
 * The Copilot has no tools: nothing in this file writes to an item, fetches, sends or reads the vault. The only writes are the thread, the audit row and (by the broker) the disclosure and ledger rows.
 */
export const REFUSAL_MESSAGES: Readonly<Record<SaveSphereCopilotRefusalReason, string>> = {
  'task-disabled': 'The Copilot is turned off. Turn it on in the AI settings.',
  paused: 'AI is paused. Resume it in the AI settings.',
  'no-provider': 'No chat provider is chosen for the Copilot, or its adapter is not available.',
  vault: 'The vault is never sent to an AI provider.',
  'never-cloud': 'An item is marked never send to cloud, and the Copilot uses a cloud provider.',
  'spend-cap': 'The monthly cloud spend cap does not allow this question.',
  'circuit-open': 'The provider is paused after repeated failures.',
  timeout: 'The provider did not answer in time.',
  'provider-error': 'The provider failed.',
  'provider-refused': 'The provider declined the request.',
  'invalid-response': 'The provider returned an unusable response.',
  'unsupported-slot': 'The chosen provider or model cannot chat.',
  'input-too-large': 'The question and passages are larger than the model allows.',
  aborted: 'The question was cancelled.',
  'no-sources': 'Nothing in the chosen scope matches the question.',
  'bad-answer': 'The model did not answer in the required format. Nothing was stored; try again.',
  'thread-full': 'This conversation has reached its limit. Start a new one.',
};

/** A closed refusal of an ask or a preview. The route answers 409 with `reason`; the message is fixed per reason. */
export class CopilotRefusal extends Error {
  constructor(readonly reason: SaveSphereCopilotRefusalReason) {
    super(REFUSAL_MESSAGES[reason]);
    this.name = 'CopilotRefusal';
  }
}

export interface CopilotServiceDeps {
  ctx: SaveSphereContext;
  ai: Pick<HubAi, 'broker' | 'settings' | 'providers' | 'usage'>;
  retriever: Retriever;
  threads: ThreadStore;
  /** The local query embedder (the 1028 runner) for the embedding half of citation support; absent means lexical support only. */
  embedder?: PassageEmbedder;
  /** Whether the embedder can answer now (the model, the runtime and the vector library are present). */
  embeddingsReady?: () => boolean;
  /** The per-request delimiter source (a spec passes a fixed one); default 24 CSPRNG bytes as 48 hex characters. */
  delimiter?: () => string;
}

export interface CopilotService {
  ask(input: SaveSphereCopilotAskRequest, actor: SaveSphereActor, signal?: AbortSignal): Promise<SaveSphereCopilotAskResponse>;
  preview(input: SaveSphereCopilotPreviewRequest): Promise<SaveSphereCopilotPreviewResponse>;
  listThreads(): SaveSphereCopilotThreadsResponse;
  getThread(id: string): SaveSphereCopilotThread;
  deleteThread(id: string, actor: SaveSphereActor): SaveSphereCopilotDeleteResponse;
  deleteAllThreads(actor: SaveSphereActor): SaveSphereCopilotDeleteResponse;
}

type Ready = { ok: true; provider: Provider; model: ModelInfo; price: ModelPrice | undefined } | { ok: false; reason: SaveSphereCopilotRefusalReason };

const dot = (a: Float32Array, b: Float32Array): number => {
  let sum = 0; let na = 0; let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) { const x = a[i] as number; const y = b[i] as number; sum += x * y; na += x * x; nb += y * y; }
  return na === 0 || nb === 0 ? 0 : sum / Math.sqrt(na * nb);
};

export function createCopilotService(deps: CopilotServiceDeps): CopilotService {
  const { ctx, ai, retriever, threads } = deps;
  const delimiter = deps.delimiter ?? ((): string => randomBytes(24).toString('hex'));

  function readiness(): Ready {
    const settings = ai.settings.get();
    if (settings.paused) return { ok: false, reason: 'paused' };
    const task = settings.tasks.copilot;
    if (!task.enabled) return { ok: false, reason: 'task-disabled' };
    const provider = task.providerId === undefined ? undefined : ai.providers.list().find((p) => p.id === task.providerId);
    if (provider === undefined) return { ok: false, reason: 'no-provider' };
    const model = task.model === undefined ? provider.models.find((m) => m.slots.includes('chat')) : provider.models.find((m) => m.id === task.model);
    if (model === undefined || !model.slots.includes('chat') || !provider.slots.includes('chat') || typeof provider.chat !== 'function') return { ok: false, reason: 'unsupported-slot' };
    return { ok: true, provider, model, price: provider.prices[model.id] };
  }

  function threadForTurn(threadId: string | undefined): StoredThread | undefined {
    if (threadId === undefined) return undefined;
    const thread = threads.get(threadId);
    if (thread === undefined) throw new SaveSphereError('not-found', 'That conversation does not exist.');
    if (thread.turns >= SAVESPHERE_COPILOT_LIMITS.maxTurns || threads.sizeOf(threadId) > THREAD_MAX_BYTES) throw new CopilotRefusal('thread-full');
    return thread;
  }

  const historyOf = (thread: StoredThread | undefined): Array<{ role: 'user' | 'assistant'; content: string }> =>
    (thread?.messages ?? []).flatMap((turn) => [{ role: 'user' as const, content: turn.question }, { role: 'assistant' as const, content: turn.answer }]);

  /** A synchronous claim-to-passage similarity from the local embedder, computed up front for the claims that cited something and the passages they cited. Undefined when the embedder is absent or fails. */
  async function similarityOf(answer: CopilotAnswer, byHandle: ReadonlyMap<number, string>): Promise<CitationEmbeddingSimilarity | undefined> {
    if (deps.embedder === undefined || deps.embeddingsReady?.() !== true) return undefined;
    const claims = [...new Set(answer.claims.filter((c) => c.handles.some((h) => byHandle.has(h))).map((c) => c.text))];
    const passages = [...new Set(answer.claims.flatMap((c) => c.handles).filter((h) => byHandle.has(h)).map((h) => byHandle.get(h) as string))];
    if (claims.length === 0 || passages.length === 0) return undefined;
    let windows: Float32Array[][];
    try { windows = await deps.embedder.embed([...claims, ...passages]); } catch { return undefined; }
    if (windows.length !== claims.length + passages.length) return undefined;
    const vectors = new Map<string, Float32Array[]>();
    [...claims, ...passages].forEach((text, index) => { vectors.set(text, windows[index] ?? []); });
    return (claim, passage) => {
      let best = 0;
      for (const a of vectors.get(claim) ?? []) for (const b of vectors.get(passage) ?? []) best = Math.max(best, dot(a, b));
      return best;
    };
  }

  const itemsOf = (passages: readonly RetrievedPassage[]): string[] => [...new Set(passages.map((p) => p.itemId))];

  /** The prompt for a retrieval: only the passages that fit are sent, in rank order, under handles 1..N. */
  function promptFor(question: string, passages: readonly RetrievedPassage[], history: ReturnType<typeof historyOf>) {
    const prompt = buildCopilotPrompt({ delimiter: delimiter(), question, passages: passages.map((p) => ({ text: p.text, ...(p.guestShares.length > 0 ? { guest: true } : {}) })), history });
    const sent = prompt.handles.map(({ handle, index }) => ({ handle, passage: passages[index] as RetrievedPassage }));
    return { prompt, sent };
  }

  async function ask(input: SaveSphereCopilotAskRequest, actor: SaveSphereActor, signal?: AbortSignal): Promise<SaveSphereCopilotAskResponse> {
    const question = input.question.trim();
    if (question === '') throw new SaveSphereError('invalid', 'The question is empty.');
    const scope = input.scope ?? {};
    const thread = threadForTurn(input.threadId);
    const ready = readiness();
    if (!ready.ok) throw new CopilotRefusal(ready.reason);
    const egress = ready.provider.egress;

    const retrieval = await retriever.retrieve({ question, scope, excludeNeverCloud: egress === 'cloud' });
    if (retrieval.passages.length === 0 && (scope.onlyItemId !== undefined || input.allowGeneralKnowledge !== true)) throw new CopilotRefusal('no-sources');

    const { prompt, sent } = promptFor(question, retrieval.passages, historyOf(thread));
    const sentItems = itemsOf(sent.map((s) => s.passage));
    const estimated = egress === 'cloud' && ready.price !== undefined ? estimateCostMicroUsd('chat', { messages: prompt.messages, maxOutputTokens: COPILOT_LIMITS.maxOutputTokens }, ready.price) : null;

    let response;
    try {
      response = await ai.broker.chat({ task: 'copilot', itemIds: sentItems, ...(signal === undefined ? {} : { signal }) }, { messages: prompt.messages, maxOutputTokens: COPILOT_LIMITS.maxOutputTokens });
    } catch (error) {
      if (error instanceof AiError) throw new CopilotRefusal(error.code);
      throw error;
    }
    const parsed = parseCopilotAnswer(response.result.text);
    if (!parsed.ok) throw new CopilotRefusal('bad-answer');

    const answer: CopilotAnswer = { ...parsed.answer, answer: stripUnsentLinks(parsed.answer.answer, new Set(sentItems)) };
    const byHandleText = new Map(sent.map((s) => [s.handle, s.passage.text] as const));
    const byHandle = new Map(sent.map((s) => [s.handle, s.passage] as const));
    const similarity = await similarityOf(answer, byHandleText);
    const verified = verifyCitations({ answer, passagesByHandle: byHandleText, ...(similarity === undefined ? {} : { embeddingSimilarity: similarity }) });

    const claims: StoredClaim[] = verified.claims.map((claim) => {
      const seen = new Set<string>();
      const citations = claim.handles.flatMap((handle) => {
        const passage = byHandle.get(handle);
        if (passage === undefined) return [];
        const key = `${passage.itemId}\u0000${passage.blockId}`;
        if (seen.has(key)) return [];
        seen.add(key);
        return [{ itemId: passage.itemId, blockId: passage.blockId }];
      });
      return { text: claim.text, citations, unsupported: claim.unsupported, answerStart: claim.answerStart, answerEnd: claim.answerEnd };
    });

    const messageId = ctx.newId();
    // Guest writing the model saw, now or through the history, so a later policy change can drop this turn (PD-280).
    const tainted: GuestTaint[] = [
      ...(thread?.messages ?? []).flatMap((t) => (t.guest === undefined ? [] : [t.guest])),
      ...sent.flatMap((s) => (s.passage.guestShares.length === 0 ? [] : [{ shares: s.passage.guestShares, items: [s.passage.itemId] }])),
    ];
    const guest = tainted.length === 0 ? undefined : { shares: [...new Set(tainted.flatMap((t) => t.shares))], items: [...new Set(tainted.flatMap((t) => t.items))] };
    const at = iso(ctx.now());
    const turn: StoredTurn = {
      id: messageId, question, answer: verified.answer, claims, source: verified.source, mixed: verified.mixed, hasUnsupported: verified.hasUnsupported,
      passageCount: sent.length, itemCount: sentItems.length, at, ...(guest === undefined ? {} : { guest }),
    };
    const citationCount = new Set(claims.flatMap((c) => c.citations.map((x) => `${x.itemId}\u0000${x.blockId}`))).size;
    const unsupportedCount = claims.filter((c) => c.unsupported).length;
    const stored = commit(ctx, () => {
      let threadId = input.threadId;
      let turnNo: number;
      if (thread === undefined) {
        threadId = ctx.newId();
        const { evicted } = threads.insert({ id: threadId, title: threadTitleOf(question), providerId: response.providerId, model: response.model, turn, at });
        turnNo = 1;
        for (const id of evicted) auditEvent(ctx, { event: 'savesphere.copilot-thread-deleted', actor, at: ctx.now(), dedupeKey: `copilot.thread-evicted:${id}`, detail: { count: 1, evicted: true } });
        auditEvent(ctx, { event: 'savesphere.copilot-thread-created', actor, at: ctx.now(), dedupeKey: `copilot.thread-created:${threadId}`, detail: { evicted: evicted.length } });
      } else {
        const current = threads.get(thread.id);
        if (current === undefined) throw new SaveSphereError('not-found', 'That conversation does not exist.');
        if (current.turns >= SAVESPHERE_COPILOT_LIMITS.maxTurns) throw new CopilotRefusal('thread-full');
        threads.append(thread.id, turn, { providerId: response.providerId, model: response.model, at });
        turnNo = current.turns + 1;
      }
      auditEvent(ctx, {
        event: 'savesphere.copilot-answer', actor, at: ctx.now(), dedupeKey: `copilot.answer:${messageId}`,
        detail: { excerpts: sent.length, items: sentItems.length, citations: citationCount, unsupported: unsupportedCount, claims: claims.length, general: verified.source === 'general-knowledge', cloud: egress === 'cloud' },
      });
      return { threadId: threadId as string, turn: turnNo };
    });

    return {
      threadId: stored.threadId, messageId, turn: stored.turn, answer: verified.answer, claims: viewClaims(claims, byHandle), source: verified.source, mixed: verified.mixed, hasUnsupported: verified.hasUnsupported,
      disclosure: {
        passageCount: sent.length, itemCount: sentItems.length, egress, providerId: response.providerId, model: response.model, estimatedCostMicroUsd: estimated, costMicroUsd: response.costMicroUsd,
        inputTokens: response.inputTokens, outputTokens: response.outputTokens,
      },
      retrievalMode: retrieval.mode, degraded: retrieval.degraded,
    };
  }

  const isGuestWritten = (c: { itemId: string; blockId: string }): boolean =>
    ctx.db.prepare('SELECT 1 AS x FROM doc_blocks WHERE item_id = ? AND block_id = ? AND guest_shares IS NOT NULL LIMIT 1').get(c.itemId, c.blockId) !== undefined;

  /** The claims as the client sees them: citations with the item's title (for the owner's own screen). */
  function viewClaims(claims: readonly StoredClaim[], passages: ReadonlyMap<number, RetrievedPassage> | null): SaveSphereCopilotClaim[] {
    const titles = new Map<string, string>();
    if (passages !== null) for (const passage of passages.values()) titles.set(passage.itemId, passage.title);
    const titleOf = (itemId: string): string => {
      const known = titles.get(itemId);
      if (known !== undefined) return known;
      const title = (ctx.db.prepare('SELECT title FROM items WHERE id = ?').get(itemId) as { title: string } | undefined)?.title ?? '';
      titles.set(itemId, title);
      return title;
    };
    return claims.map((claim) => ({
      text: claim.text,
      // A citation to an item that is gone, in the trash or in the vault now is not shown (PD-264): it is dropped at read time.
      citations: claim.citations.filter((c) => eligibleItem(ctx.db, c.itemId)).map((c) => ({ itemId: c.itemId, blockId: c.blockId, title: titleOf(c.itemId).slice(0, 300), ...(isGuestWritten(c) ? { guestWritten: true } : {}) })),
      unsupported: claim.unsupported, answerStart: claim.answerStart, answerEnd: claim.answerEnd,
    }));
  }

  async function preview(input: SaveSphereCopilotPreviewRequest): Promise<SaveSphereCopilotPreviewResponse> {
    const question = input.question.trim();
    if (question === '') throw new SaveSphereError('invalid', 'The question is empty.');
    let thread: StoredThread | undefined;
    let threadFull = false;
    if (input.threadId !== undefined) {
      thread = threads.get(input.threadId);
      if (thread === undefined) throw new SaveSphereError('not-found', 'That conversation does not exist.');
      threadFull = thread.turns >= SAVESPHERE_COPILOT_LIMITS.maxTurns || threads.sizeOf(input.threadId) > THREAD_MAX_BYTES;
    }
    const ready = readiness();
    const egress = ready.ok ? ready.provider.egress : null;
    const retrieval = await retriever.retrieve({ question, scope: input.scope ?? {}, excludeNeverCloud: egress === 'cloud' });
    const { prompt, sent } = promptFor(question, retrieval.passages, historyOf(thread));

    const perItem = new Map<string, { title: string; passages: number }>();
    for (const { passage } of sent) {
      const entry = perItem.get(passage.itemId) ?? { title: passage.title.slice(0, 300), passages: 0 };
      entry.passages += 1;
      perItem.set(passage.itemId, entry);
    }
    const usage = ai.usage();
    const cap = ai.settings.get().monthlyCapMicroUsd;
    const estimated = ready.ok && egress === 'cloud' && ready.price !== undefined ? estimateCostMicroUsd('chat', { messages: prompt.messages, maxOutputTokens: COPILOT_LIMITS.maxOutputTokens }, ready.price) : null;
    // The broker's own rule for a cloud call: a cap above zero, a price for the model, and the month so far plus the estimate within the cap.
    const allowed = egress !== 'cloud' || (cap > 0 && estimated !== null && usage.spentMicroUsd + estimated <= cap);
    let refusal: SaveSphereCopilotRefusalReason | null = null;
    if (!ready.ok) refusal = ready.reason;
    else if (threadFull) refusal = 'thread-full';
    else if (sent.length === 0) refusal = 'no-sources';
    else if (!allowed) refusal = 'spend-cap';

    return {
      items: [...perItem.entries()].map(([itemId, entry]) => ({ itemId, title: entry.title, passages: entry.passages })),
      passageCount: sent.length, itemCount: perItem.size, droppedPassages: prompt.dropped.length, excludedNeverCloud: retrieval.excludedNeverCloud,
      egress, providerId: ready.ok ? ready.provider.id : null, model: ready.ok ? ready.model.id : null,
      estimatedInputTokens: prompt.approxTokens, estimatedCostMicroUsd: estimated,
      cap: { monthlyCapMicroUsd: cap, spentMicroUsd: usage.spentMicroUsd, remainingMicroUsd: Math.max(0, cap - usage.spentMicroUsd), allowed },
      refusal, retrievalMode: retrieval.mode, degraded: retrieval.degraded,
    };
  }

  return {
    ask,
    preview,
    listThreads: () => ({ threads: threads.list() }),
    getThread(id) {
      const thread = threads.get(id);
      if (thread === undefined) throw new SaveSphereError('not-found', 'That conversation does not exist.');
      const { messages, ...summary } = thread;
      return { ...summary, messages: messages.map(({ guest: _guest, ...turn }) => ({ ...turn, claims: viewClaims(turn.claims, null) })) };
    },
    deleteThread(id, actor) {
      return commit(ctx, () => {
        const removed = threads.remove(id);
        if (!removed) throw new SaveSphereError('not-found', 'That conversation does not exist.');
        auditEvent(ctx, { event: 'savesphere.copilot-thread-deleted', actor, at: ctx.now(), dedupeKey: `copilot.thread-deleted:${id}`, detail: { count: 1 } });
        return { deleted: 1 };
      });
    },
    deleteAllThreads(actor) {
      return commit(ctx, () => {
        const count = threads.removeAll();
        if (count > 0) auditEvent(ctx, { event: 'savesphere.copilot-thread-deleted', actor, at: ctx.now(), dedupeKey: `copilot.threads-deleted:${ctx.newId()}`, detail: { count, all: true } });
        return { deleted: count };
      });
    },
  };
}

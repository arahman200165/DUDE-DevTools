import { randomBytes } from 'node:crypto';
import { AiError, SUMMARY_LIMITS, buildSummaryPrompt, estimateCostMicroUsd, parseSummaryAnswer, summaryAsCopilotAnswer, verifyCitations } from '@dude-devtools/savesphere-ai';
import type { ModelInfo, ModelPrice, Provider } from '@dude-devtools/savesphere-ai';
import type {
  SaveSphereSummarizeResponse, SaveSphereSummary, SaveSphereSummaryDeleteResponse, SaveSphereSummaryGetResponse, SaveSphereSummaryPreviewResponse, SaveSphereSummaryRefusalReason, SaveSphereSummaryTarget,
} from '@dude-devtools/contracts/hub';
import { SaveSphereError, auditEvent, commit, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import type { HubAi } from '../ai/index.js';
import { citationSimilarity } from '../ai/embeddings/citation-similarity.js';
import type { CitationEmbedderDeps } from '../ai/embeddings/citation-similarity.js';
import { eligibleItem } from '../ai/pipeline/source.js';
import { isVaultItem } from '../recognition/vault-guard.js';
import { stripUnsentLinks } from '../copilot/strip-links.js';
import { SummaryVaultError } from './summary-sources.js';
import type { SummarySources } from './summary-sources.js';
import type { StoredSummary, StoredSummaryPoint, SummaryStore } from './summary-store.js';

/**
 * The summary service (32-SS5, Milestone 1037, PD-258, PD-254, PD-264). `summarize` is the whole pipeline and it fails CLOSED at every step, in the Copilot's order:
 *
 * 1. readiness of task `summaries` (the existing AI task of the owner's settings: paused, off, no chat provider are closed reasons, the provider is never called);
 * 2. the bounded sources (`summary-sources.ts`: never the vault, never the trash, never an AI summary; items marked never send to cloud are left out for a cloud provider and counted);
 * 3. no passage at all is `no-sources` (or `never-cloud` when only never-cloud items were left out), and the provider is not called;
 * 4. the fixed prompt (`buildSummaryPrompt`): passages are DELIMITED DATA with opaque numeric handles under a fresh CSPRNG delimiter; ids, block ids and titles never reach the model;
 * 5. ONE broker call under task `summaries` with the ids of the items whose text is sent (so the vault guard, the never-cloud flag, the spend cap, the ledger and the disclosure record all apply);
 * 6. the strict parser: anything that does not fit is `bad-answer` (no repair prompt, no second call);
 * 7. `verifyCitations` maps each cited handle back to the passage it named, drops one that does not map and flags a point its passage does not support;
 * 8. the summary row (replacing the target's earlier one) and its audit row are written in ONE transaction. Only IDs are stored for citations, never a passage; nothing is written to an item, `doc_blocks` or the change feed.
 *
 * The task is `summaries`: it already existed in the AI settings with its own on/off switch, chat provider and model (it also gates the single-note `ai.summarize` job); no new settings task was added. The summarizer has no
 * tools: nothing here fetches, sends, reads the vault or writes owner content.
 */
export const SUMMARY_PROCESSOR_NAME = 'summarize.cited';
export const SUMMARY_PROCESSOR_VERSION = '1';

export const SUMMARY_REFUSAL_MESSAGES: Readonly<Record<SaveSphereSummaryRefusalReason, string>> = {
  'task-disabled': 'Summaries are turned off. Turn them on in the AI settings.',
  paused: 'AI is paused. Resume it in the AI settings.',
  'no-provider': 'No chat provider is chosen for summaries, or its adapter is not available.',
  vault: 'The vault is never sent to an AI provider.',
  'never-cloud': 'Every item here is marked never send to cloud, and summaries use a cloud provider.',
  'spend-cap': 'The monthly cloud spend cap does not allow this summary.',
  'circuit-open': 'The provider is paused after repeated failures.',
  timeout: 'The provider did not answer in time.',
  'provider-error': 'The provider failed.',
  'provider-refused': 'The provider declined the request.',
  'invalid-response': 'The provider returned an unusable response.',
  'unsupported-slot': 'The chosen provider or model cannot chat.',
  'input-too-large': 'The text is larger than the model allows.',
  aborted: 'The summary was cancelled.',
  'no-sources': 'There is nothing to summarize here.',
  'bad-answer': 'The model did not answer in the required format. Nothing was stored; try again.',
};

/** A closed refusal. The route answers 409 with `reason`; the message is fixed per reason. */
export class SummaryRefusal extends Error {
  constructor(readonly reason: SaveSphereSummaryRefusalReason) {
    super(SUMMARY_REFUSAL_MESSAGES[reason]);
    this.name = 'SummaryRefusal';
  }
}

export interface SummaryServiceDeps extends CitationEmbedderDeps {
  ctx: SaveSphereContext;
  ai: Pick<HubAi, 'broker' | 'settings' | 'providers' | 'usage'>;
  sources: SummarySources;
  store: SummaryStore;
  /** The per-request delimiter source (a spec passes a fixed one); default 24 CSPRNG bytes as 48 hex characters. */
  delimiter?: () => string;
}

export interface SummaryService {
  summarize(target: SaveSphereSummaryTarget, actor: SaveSphereActor, signal?: AbortSignal): Promise<SaveSphereSummarizeResponse>;
  preview(target: SaveSphereSummaryTarget): SaveSphereSummaryPreviewResponse;
  get(kind: SaveSphereSummaryTarget['kind'], targetId: string): SaveSphereSummaryGetResponse;
  delete(id: string, actor: SaveSphereActor): SaveSphereSummaryDeleteResponse;
}

type Ready = { ok: true; provider: Provider; model: ModelInfo; price: ModelPrice | undefined } | { ok: false; reason: SaveSphereSummaryRefusalReason };

export function createSummaryService(deps: SummaryServiceDeps): SummaryService {
  const { ctx, ai, sources, store } = deps;
  const delimiter = deps.delimiter ?? ((): string => randomBytes(24).toString('hex'));
  const kindOfPrompt = (kind: SaveSphereSummaryTarget['kind']): 'item' | 'notebook' | 'collection' => kind;

  function readiness(): Ready {
    const settings = ai.settings.get();
    if (settings.paused) return { ok: false, reason: 'paused' };
    const task = settings.tasks.summaries;
    if (!task.enabled) return { ok: false, reason: 'task-disabled' };
    const provider = task.providerId === undefined ? undefined : ai.providers.list().find((p) => p.id === task.providerId);
    if (provider === undefined) return { ok: false, reason: 'no-provider' };
    const model = task.model === undefined ? provider.models.find((m) => m.slots.includes('chat')) : provider.models.find((m) => m.id === task.model);
    if (model === undefined || !model.slots.includes('chat') || !provider.slots.includes('chat') || typeof provider.chat !== 'function') return { ok: false, reason: 'unsupported-slot' };
    return { ok: true, provider, model, price: provider.prices[model.id] };
  }

  function gather(target: SaveSphereSummaryTarget, excludeNeverCloud: boolean) {
    try {
      return sources.gather(target.kind, target.id, { excludeNeverCloud });
    } catch (error) {
      // A vault id answers exactly like an unknown one (PD-291).
      if (error instanceof SummaryVaultError) throw new SaveSphereError('not-found', 'That item does not exist.');
      throw error;
    }
  }

  const titleOf = (itemId: string): string => (ctx.db.prepare('SELECT title FROM items WHERE id = ?').get(itemId) as { title: string } | undefined)?.title ?? '';

  /** The summary as the client sees it: citations with titles (the owner's own screen), those to an item that is gone, in the trash or in the vault now dropped (PD-264), `stale` computed now. */
  function view(row: StoredSummary, stale: boolean): SaveSphereSummary {
    const titles = new Map<string, string>();
    const title = (itemId: string): string => {
      const known = titles.get(itemId);
      if (known !== undefined) return known;
      const t = titleOf(itemId).slice(0, 300);
      titles.set(itemId, t);
      return t;
    };
    const points = row.points.map((point: StoredSummaryPoint) => ({
      text: point.text,
      citations: point.citations.filter((c) => eligibleItem(ctx.db, c.itemId)).map((c) => ({ itemId: c.itemId, blockId: c.blockId, title: title(c.itemId) })),
      unsupported: point.unsupported,
    }));
    return {
      id: row.id, target: { kind: row.targetKind, id: row.targetId }, summary: row.summary, points, source: row.source, hasUnsupported: row.hasUnsupported, processor: row.processor, version: row.version,
      providerId: row.providerId, model: row.model, createdAt: row.createdAt,
      covered: { items: row.coveredItems, passages: row.coveredPassages, candidateItems: row.candidateItems, droppedPassages: row.droppedPassages }, stale,
    };
  }

  async function summarize(target: SaveSphereSummaryTarget, actor: SaveSphereActor, signal?: AbortSignal): Promise<SaveSphereSummarizeResponse> {
    const ready = readiness();
    if (!ready.ok) {
      // A vault or missing target answers 404 before any settings refusal.
      gather(target, false);
      throw new SummaryRefusal(ready.reason);
    }
    const egress = ready.provider.egress;
    const gathered = gather(target, egress === 'cloud');
    if (gathered.passages.length === 0) throw new SummaryRefusal(gathered.excludedNeverCloud > 0 ? 'never-cloud' : 'no-sources');

    const prompt = buildSummaryPrompt({ delimiter: delimiter(), scope: kindOfPrompt(target.kind), passages: gathered.passages.map((p) => ({ text: p.text })) });
    const sent = prompt.handles.map(({ handle, index }) => ({ handle, passage: gathered.passages[index]! }));
    if (sent.length === 0) throw new SummaryRefusal('no-sources');
    const sentItems = [...new Set(sent.map((s) => s.passage.itemId))];
    const estimated = egress === 'cloud' && ready.price !== undefined ? estimateCostMicroUsd('chat', { messages: prompt.messages, maxOutputTokens: SUMMARY_LIMITS.maxOutputTokens }, ready.price) : null;

    let response;
    try {
      response = await ai.broker.chat({ task: 'summaries', itemIds: sentItems, ...(signal === undefined ? {} : { signal }) }, { messages: prompt.messages, maxOutputTokens: SUMMARY_LIMITS.maxOutputTokens });
    } catch (error) {
      if (error instanceof AiError) throw new SummaryRefusal(error.code);
      throw error;
    }
    const parsed = parseSummaryAnswer(response.result.text);
    if (!parsed.ok) throw new SummaryRefusal('bad-answer');

    const byHandleText = new Map(sent.map((s) => [s.handle, s.passage.text] as const));
    const byHandle = new Map(sent.map((s) => [s.handle, s.passage] as const));
    // A link to an item that was not sent is plain text here too (the client demotes it again; the stored text must not carry it).
    const sentIds = new Set(sentItems);
    const clean = { ...parsed.answer, summary: stripUnsentLinks(parsed.answer.summary, sentIds), points: parsed.answer.points.map((p) => ({ ...p, text: stripUnsentLinks(p.text, sentIds) })) };
    const similarity = await citationSimilarity(deps, summaryAsCopilotAnswer(clean), byHandleText);
    const verified = verifyCitations({ answer: summaryAsCopilotAnswer(clean), passagesByHandle: byHandleText, ...(similarity === undefined ? {} : { embeddingSimilarity: similarity }) });
    const points: StoredSummaryPoint[] = verified.claims.map((claim) => {
      const seen = new Set<string>();
      const citations = claim.handles.flatMap((handle) => {
        const passage = byHandle.get(handle);
        if (passage === undefined) return [];
        const key = `${passage.itemId}\u0000${passage.blockId}`;
        if (seen.has(key)) return [];
        seen.add(key);
        return [{ itemId: passage.itemId, blockId: passage.blockId }];
      });
      return { text: claim.text, citations, unsupported: claim.unsupported };
    });

    const at = iso(ctx.now());
    const row: StoredSummary = {
      id: ctx.newId(), targetKind: target.kind, targetId: target.id, summary: verified.answer, points, source: verified.source, hasUnsupported: verified.hasUnsupported,
      processor: SUMMARY_PROCESSOR_NAME, version: SUMMARY_PROCESSOR_VERSION, providerId: response.providerId, model: response.model, sourceHash: gathered.hash,
      coveredItems: sentItems.length, coveredPassages: sent.length, candidateItems: gathered.candidateItems, droppedPassages: prompt.dropped.length, createdAt: at,
    };
    const citationCount = new Set(points.flatMap((p) => p.citations.map((c) => `${c.itemId}\u0000${c.blockId}`))).size;
    commit(ctx, () => {
      // The target may have gone while the provider answered; the row's foreign key then refuses and nothing is stored.
      store.replaceTarget(row);
      auditEvent(ctx, {
        event: 'savesphere.summary-created', actor, at: ctx.now(), dedupeKey: `summary.created:${row.id}`,
        detail: { items: sentItems.length, excerpts: sent.length, citations: citationCount, unsupported: points.filter((p) => p.unsupported).length, points: points.length, cloud: egress === 'cloud' },
      });
    });
    return {
      summary: view(row, false),
      disclosure: {
        passageCount: sent.length, itemCount: sentItems.length, egress, providerId: response.providerId, model: response.model, estimatedCostMicroUsd: estimated, costMicroUsd: response.costMicroUsd,
        inputTokens: response.inputTokens, outputTokens: response.outputTokens,
      },
    };
  }

  function preview(target: SaveSphereSummaryTarget): SaveSphereSummaryPreviewResponse {
    const ready = readiness();
    const egress = ready.ok ? ready.provider.egress : null;
    const gathered = gather(target, egress === 'cloud');
    const prompt = buildSummaryPrompt({ delimiter: delimiter(), scope: kindOfPrompt(target.kind), passages: gathered.passages.map((p) => ({ text: p.text })) });
    const perItem = new Map<string, { title: string; passages: number }>();
    for (const { index } of prompt.handles) {
      const passage = gathered.passages[index]!;
      const entry = perItem.get(passage.itemId) ?? { title: passage.title.slice(0, 300), passages: 0 };
      entry.passages += 1;
      perItem.set(passage.itemId, entry);
    }
    const usage = ai.usage();
    const cap = ai.settings.get().monthlyCapMicroUsd;
    const estimated = ready.ok && egress === 'cloud' && ready.price !== undefined ? estimateCostMicroUsd('chat', { messages: prompt.messages, maxOutputTokens: SUMMARY_LIMITS.maxOutputTokens }, ready.price) : null;
    const allowed = egress !== 'cloud' || (cap > 0 && estimated !== null && usage.spentMicroUsd + estimated <= cap);
    let refusal: SaveSphereSummaryRefusalReason | null = null;
    if (!ready.ok) refusal = ready.reason;
    else if (prompt.handles.length === 0) refusal = gathered.excludedNeverCloud > 0 ? 'never-cloud' : 'no-sources';
    else if (!allowed) refusal = 'spend-cap';
    const existing = store.forTarget(target.kind, target.id);
    return {
      target, items: [...perItem.entries()].map(([itemId, entry]) => ({ itemId, title: entry.title, passages: entry.passages })),
      passageCount: prompt.handles.length, itemCount: perItem.size, candidateItems: gathered.candidateItems, droppedPassages: prompt.dropped.length, excludedNeverCloud: gathered.excludedNeverCloud,
      egress, providerId: ready.ok ? ready.provider.id : null, model: ready.ok ? ready.model.id : null, estimatedInputTokens: prompt.approxTokens, estimatedCostMicroUsd: estimated,
      cap: { monthlyCapMicroUsd: cap, spentMicroUsd: usage.spentMicroUsd, remainingMicroUsd: Math.max(0, cap - usage.spentMicroUsd), allowed },
      refusal, existing: existing !== undefined && existing.sourceHash === gathered.hash,
    };
  }

  return {
    summarize,
    preview,
    get(kind, targetId) {
      const row = store.forTarget(kind, targetId);
      if (row === undefined) return { summary: null };
      const hash = sources.hashOf(kind, targetId);
      // A target that cannot be summarized now (gone, in the trash, a vault item) has no summary to show; a vault item's row is removed, never returned.
      if (hash === null) {
        if (kind === 'item' && isVaultItem(ctx.db, targetId)) store.remove(row.id);
        return { summary: null };
      }
      return { summary: view(row, hash !== row.sourceHash) };
    },
    delete(id, actor) {
      return commit(ctx, () => {
        if (!store.remove(id)) throw new SaveSphereError('not-found', 'That summary does not exist.');
        auditEvent(ctx, { event: 'savesphere.summary-deleted', actor, at: ctx.now(), dedupeKey: `summary.deleted:${id}`, detail: { count: 1 } });
        return { deleted: 1 };
      });
    },
  };
}

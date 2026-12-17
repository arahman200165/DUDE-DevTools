import { CircuitBreaker, DEFAULT_BREAKER } from './breaker.js';
import { actualCostMicroUsd, estimateCostMicroUsd, monthKey } from './cost.js';
import { createDeadline } from './deadline.js';
import { AiError, type AiErrorCode } from './errors.js';
import { BLOCK_MAX_CHARS, ORGANIZE_MAX_INPUT_TOKENS, TRANSCRIBE_CHUNK_SECONDS, estimateInputTokens, requestBytes } from './tokens.js';
import {
  DEFAULT_MAX_CONCURRENT,
  DEFAULT_TIMEOUTS_MS,
  PROVIDER_ERROR_CODES,
  type Broker,
  type BrokerDeps,
  type BrokerRequest,
  type BrokerResponse,
  type SlotInput,
} from './broker-types.js';
import type { AiAuditEvent, DisclosureOutcome, LedgerRow } from './ports.js';
import { Semaphore } from './semaphore.js';
import { TASK_SLOTS, type AiSlot, type ModelInfo, type ModelPrice, type Provider, type SlotResultMap } from './slots.js';
import { isValidResult } from './validate.js';

interface Resolved {
  provider: Provider;
  /** The chosen model, or a placeholder (no slots) when it is unknown to the provider. */
  model: ModelInfo;
  /** False when the provider or model does not implement the slot. */
  supported: boolean;
  timeoutMs: number;
}

const SLOT_METHOD = { chat: 'chat', embeddings: 'embed', vision: 'vision', handwriting: 'handwriting', transcription: 'transcribe' } as const;

/** Task caps of PD-254 and the model's context window; refuses with `input-too-large`. */
function checkInputSize<S extends AiSlot>(request: BrokerRequest<S>, model: ModelInfo): void {
  const { task, slot, input } = request;
  const tokens = estimateInputTokens(slot, input);
  if (tokens > model.contextLimit) throw new AiError('input-too-large');
  if (task === 'organization' && tokens > ORGANIZE_MAX_INPUT_TOKENS) throw new AiError('input-too-large');
  if (slot === 'embeddings' && (input as SlotInput<'embeddings'>).texts.some((text) => text.length > BLOCK_MAX_CHARS)) throw new AiError('input-too-large');
  if (slot === 'transcription' && (input as SlotInput<'transcription'>).durationSeconds > TRANSCRIBE_CHUNK_SECONDS) throw new AiError('input-too-large');
}

function classify(error: unknown, timedOut: boolean, parent: AbortSignal | undefined): AiErrorCode {
  if (timedOut) return 'timeout';
  if (parent?.aborted) return 'aborted';
  if (error instanceof AiError) {
    if (error.code === 'aborted' || error.code === 'circuit-open') return error.code;
    return PROVIDER_ERROR_CODES.includes(error.code) ? error.code : 'provider-error';
  }
  return 'provider-error';
}

/**
 * Creates the broker (PD-252). Order of every call: slot allowed for the task, task enabled and provider chosen (no record, nothing resolved),
 * then, with the provider known: model and slot support, vault exclusion (all providers), never-cloud (cloud only), input caps, the cloud spend cap
 * (zero cap or an estimate over the remaining month refuses the CALL), the circuit breaker, then the concurrency wait and the call, both inside one timeout.
 * Exactly one disclosure record is written per resolved call, and one ledger row unless the call was refused before a send. Ledger and audit port
 * failures are swallowed so a result already paid for is still returned.
 */
export function createBroker(deps: BrokerDeps): Broker {
  const fixed = typeof deps.providers === 'function' ? undefined : new Map(deps.providers.map((provider) => [provider.id, provider] as const));
  /** A provider list given as a function is read on every call, so a Hub can register and remove providers while the broker (and its breakers and semaphores) lives. */
  const providerOf = (id: string): Provider | undefined => (fixed ? fixed.get(id) : (deps.providers as () => readonly Provider[])().find((provider) => provider.id === id));
  const semaphores = new Map<string, Semaphore>();
  const breakers = new Map<string, CircuitBreaker>();
  /** Estimated micro-USD of cloud calls in flight, so concurrent calls cannot jointly pass the cap. */
  let reserved = 0;

  const limitFor = (id: string): number => (typeof deps.maxConcurrent === 'number' ? deps.maxConcurrent : (deps.maxConcurrent?.[id] ?? DEFAULT_MAX_CONCURRENT));
  const semaphore = (id: string) => semaphores.get(id) ?? semaphores.set(id, new Semaphore(limitFor(id))).get(id)!;
  const breaker = (id: string) => breakers.get(id) ?? breakers.set(id, new CircuitBreaker(deps.clock, { ...DEFAULT_BREAKER, ...deps.breaker })).get(id)!;

  async function safe(work: () => void | Promise<void>): Promise<void> {
    try {
      await work();
    } catch {
      /* a port failure never fails or reveals a call */
    }
  }

  async function resolve<S extends AiSlot>(request: BrokerRequest<S>): Promise<Resolved> {
    if (!TASK_SLOTS[request.task].includes(request.slot)) throw new AiError('unsupported-slot');
    if (request.signal?.aborted) throw new AiError('aborted');
    if ((await deps.settings.paused?.()) === true) throw new AiError('task-disabled');
    const setting = await deps.settings.task(request.task);
    if (!setting.enabled) throw new AiError('task-disabled');
    const provider = setting.providerId === undefined ? undefined : providerOf(setting.providerId);
    if (!provider) throw new AiError('no-provider');
    const model = setting.model === undefined ? provider.models.find((m) => m.slots.includes(request.slot)) : provider.models.find((m) => m.id === setting.model);
    const timeoutMs = request.timeoutMs ?? setting.timeoutMs ?? deps.timeoutsMs?.[request.slot] ?? DEFAULT_TIMEOUTS_MS[request.slot];
    const supported = !!model && model.slots.includes(request.slot) && provider.slots.includes(request.slot) && typeof provider[SLOT_METHOD[request.slot]] === 'function';
    return { provider, model: model ?? { id: setting.model ?? '', slots: [], contextLimit: 0 }, supported, timeoutMs };
  }

  async function record(request: BrokerRequest<AiSlot>, r: Resolved, outcome: DisclosureOutcome, usage: { bytes: number; inputTokens: number; outputTokens: number }, ledger: boolean, costMicroUsd: number): Promise<void> {
    const at = deps.clock.now();
    const row: LedgerRow | null = ledger
      ? { task: request.task, providerId: r.provider.id, model: r.model.id, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, costMicroUsd, at }
      : null;
    await safe(() =>
      deps.ledger.record(
        { task: request.task, slot: request.slot, providerId: r.provider.id, model: r.model.id, egress: r.provider.egress, bytes: usage.bytes, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, itemCount: request.itemIds.length, at, outcome },
        row,
      ),
    );
  }

  async function audit(event: AiAuditEvent, request: BrokerRequest<AiSlot>, r: Resolved, counts: { inputTokens: number; outputTokens: number; costMicroUsd: number }, code?: AiErrorCode): Promise<void> {
    const emit = deps.audit?.emit.bind(deps.audit);
    if (!emit) return;
    await safe(() => emit(event, { task: request.task, providerId: r.provider.id, model: r.model.id, egress: r.provider.egress, itemCount: request.itemIds.length, ...counts, ...(code ? { code } : {}) }));
  }

  /** Guards, caps and the spend reservation. Returns the estimate reserved (0 for local). Throws an `AiError` for a refusal. */
  async function preflight<S extends AiSlot>(request: BrokerRequest<S>, r: Resolved): Promise<number> {
    const { provider, model } = r;
    if (!r.supported) throw new AiError('unsupported-slot');
    if (await deps.guards.isVault(request.itemIds)) throw new AiError('vault');
    const cloud = provider.egress === 'cloud';
    if (cloud && (await deps.guards.neverCloud(request.itemIds))) throw new AiError('never-cloud');
    checkInputSize(request, model);
    let estimate = 0;
    if (cloud) {
      const cap = await deps.settings.monthlyCapMicroUsd();
      const price: ModelPrice | undefined = provider.prices[model.id];
      if (!(cap > 0) || !price) throw new AiError('spend-cap');
      estimate = estimateCostMicroUsd(request.slot, request.input, price);
      const spent = await deps.ledger.monthToDateMicroUsd(monthKey(deps.clock.now()));
      if (spent + reserved + estimate > cap) throw new AiError('spend-cap');
      reserved += estimate;
    }
    return estimate;
  }

  async function call<S extends AiSlot>(request: BrokerRequest<S>): Promise<BrokerResponse<S>> {
    const r = await resolve(request);
    const generic = request as unknown as BrokerRequest<AiSlot>;
    const bytes = requestBytes(request.slot, request.input);
    let estimate = 0;
    let verdict: ReturnType<CircuitBreaker['check']> = 'closed';
    const cb = breaker(r.provider.id);
    try {
      estimate = await preflight(request, r);
      verdict = cb.check();
      if (verdict === 'open') throw new AiError('circuit-open');
    } catch (error) {
      reserved -= estimate;
      const code = error instanceof AiError ? error.code : 'provider-error';
      await record(generic, r, `refused:${code}`, { bytes: 0, inputTokens: 0, outputTokens: 0 }, false, 0);
      if (code === 'spend-cap') await audit('ai-spend-cap-exceeded', generic, r, { inputTokens: 0, outputTokens: 0, costMicroUsd: 0 }, code);
      throw new AiError(code);
    }

    const deadline = createDeadline(deps.clock, r.timeoutMs, request.signal);
    let release: (() => void) | undefined;
    let sent = false;
    try {
      release = await deadline.race(semaphore(r.provider.id).acquire(deadline.signal));
      if (verdict === 'closed' && cb.isCoolingDown()) throw new AiError('circuit-open');
      sent = true;
      const send = r.provider[SLOT_METHOD[request.slot]] as (req: unknown, signal: AbortSignal) => Promise<unknown>;
      const raw = await deadline.race(send.call(r.provider, { ...request.input, model: r.model.id }, deadline.signal));
      const texts = request.slot === 'embeddings' ? (request.input as SlotInput<'embeddings'>).texts.length : 0;
      if (!isValidResult(request.slot, raw, texts)) throw new AiError('invalid-response');
      const result = raw as SlotResultMap[S];
      cb.success();
      const usage = (result as { usage: { inputTokens: number; outputTokens: number } }).usage;
      const inputTokens = Math.max(0, Math.trunc(usage.inputTokens));
      const outputTokens = Math.max(0, Math.trunc(usage.outputTokens));
      const price = r.provider.prices[r.model.id];
      const costMicroUsd = r.provider.egress === 'cloud' && price ? actualCostMicroUsd(request.slot, request.input as Record<string, unknown>, { inputTokens, outputTokens, bytes }, price) : 0;
      await record(generic, r, 'ok', { bytes, inputTokens, outputTokens }, true, costMicroUsd);
      await audit('ai-call', generic, r, { inputTokens, outputTokens, costMicroUsd });
      return { result, providerId: r.provider.id, model: r.model.id, egress: r.provider.egress, inputTokens, outputTokens, costMicroUsd };
    } catch (error) {
      const code = classify(error, deadline.timedOut(), request.signal);
      if (!sent || code === 'aborted' || code === 'circuit-open') cb.release();
      else if (code === 'timeout' || code === 'provider-error') cb.failure();
      else cb.neutral();
      if (sent) {
        await record(generic, r, `failed:${code}`, { bytes, inputTokens: 0, outputTokens: 0 }, true, 0);
        if (code !== 'aborted') await audit('ai-provider-failed', generic, r, { inputTokens: 0, outputTokens: 0, costMicroUsd: 0 }, code);
      } else {
        await record(generic, r, `refused:${code}`, { bytes: 0, inputTokens: 0, outputTokens: 0 }, false, 0);
      }
      throw new AiError(code);
    } finally {
      release?.();
      deadline.dispose();
      reserved -= estimate;
    }
  }

  return {
    call,
    chat: (context, input) => call({ ...context, slot: 'chat', input }),
    embed: (context, input) => call({ ...context, slot: 'embeddings', input }),
    vision: (context, input) => call({ ...context, slot: 'vision', input }),
    handwriting: (context, input) => call({ ...context, slot: 'handwriting', input }),
    transcribe: (context, input) => call({ ...context, slot: 'transcription', input }),
  };
}

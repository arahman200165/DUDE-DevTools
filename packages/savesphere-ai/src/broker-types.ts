import type { AiErrorCode } from './errors.js';
import type { BreakerOptions } from './breaker.js';
import type { AiSettingsPort, AuditPort, ClockPort, DisclosureLedgerPort, ItemGuardPort } from './ports.js';
import type { ChatRequest, EmbedRequest, HandwritingRequest, TranscribeRequest, VisionRequest } from './requests.js';
import type { AiSlot, AiTask, EgressClass, Provider, SlotRequestMap, SlotResultMap } from './slots.js';

/** Default per-call timeouts in milliseconds (a transcription chunk is five minutes). Overridable per broker, per task setting and per call. */
export const DEFAULT_TIMEOUTS_MS: Readonly<Record<AiSlot, number>> = {
  chat: 60_000,
  embeddings: 30_000,
  vision: 90_000,
  handwriting: 90_000,
  transcription: 300_000,
};

/** Calls in flight per provider before a new one waits. */
export const DEFAULT_MAX_CONCURRENT = 2;

export interface BrokerDeps {
  /** The providers, or a function returning the current list (read per call, for a registry that changes at run time). */
  providers: readonly Provider[] | (() => readonly Provider[]);
  settings: AiSettingsPort;
  guards: ItemGuardPort;
  ledger: DisclosureLedgerPort;
  audit?: AuditPort;
  clock: ClockPort;
  /** One limit for every provider, or a limit by provider id (default 2). */
  maxConcurrent?: number | Readonly<Record<string, number>>;
  timeoutsMs?: Partial<Record<AiSlot, number>>;
  breaker?: Partial<BreakerOptions>;
}

/** Who and what a call is for. `itemIds` are only counted and checked, never recorded. */
export interface CallContext {
  task: AiTask;
  itemIds: readonly string[];
  /** Overrides the task setting and the slot default; the semaphore wait counts against it. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type SlotInput<S extends AiSlot> = Omit<SlotRequestMap[S], 'model'>;

export type BrokerRequest<S extends AiSlot> = CallContext & { slot: S; input: SlotInput<S> };

/** The provider's result plus the provenance (PD-254) and cost the caller stores with a derived artifact. */
export interface BrokerResponse<S extends AiSlot> {
  result: SlotResultMap[S];
  providerId: string;
  model: string;
  egress: EgressClass;
  inputTokens: number;
  outputTokens: number;
  costMicroUsd: number;
}

/** The only path to a provider. Every method rejects with an `AiError` carrying a closed `AiErrorCode`. */
export interface Broker {
  call<S extends AiSlot>(request: BrokerRequest<S>): Promise<BrokerResponse<S>>;
  chat(context: CallContext, input: Omit<ChatRequest, 'model'>): Promise<BrokerResponse<'chat'>>;
  embed(context: CallContext, input: Omit<EmbedRequest, 'model'>): Promise<BrokerResponse<'embeddings'>>;
  vision(context: CallContext, input: Omit<VisionRequest, 'model'>): Promise<BrokerResponse<'vision'>>;
  handwriting(context: CallContext, input: Omit<HandwritingRequest, 'model'>): Promise<BrokerResponse<'handwriting'>>;
  transcribe(context: CallContext, input: Omit<TranscribeRequest, 'model'>): Promise<BrokerResponse<'transcription'>>;
}

/** Error codes a provider adapter may raise; anything else it throws becomes `provider-error`. */
export const PROVIDER_ERROR_CODES: readonly AiErrorCode[] = ['provider-error', 'provider-refused', 'invalid-response', 'timeout'];

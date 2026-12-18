import type {
  ChatRequest,
  ChatResult,
  EmbedRequest,
  EmbedResult,
  HandwritingRequest,
  HandwritingResult,
  TranscribeRequest,
  TranscribeResult,
  VisionRequest,
  VisionResult,
} from './requests.js';

/** The five provider slots (PD-252). A provider declares the ones it implements. */
export const AI_SLOTS = ['chat', 'embeddings', 'vision', 'handwriting', 'transcription'] as const;
export type AiSlot = (typeof AI_SLOTS)[number];

/** The closed AI task list; each task is off until the owner enables it and has its own provider choice (PD-252, PD-264). */
export const AI_TASKS = ['organization', 'summaries', 'copilot', 'cloud-recognition', 'transcription', 'embeddings', 'resurface-rank'] as const;
export type AiTask = (typeof AI_TASKS)[number];

/** The slot(s) each task may use. Cloud recognition uses vision for OCR and handwriting for ink. */
export const TASK_SLOTS: Readonly<Record<AiTask, readonly AiSlot[]>> = {
  organization: ['chat'],
  summaries: ['chat'],
  copilot: ['chat'],
  'cloud-recognition': ['vision', 'handwriting'],
  transcription: ['transcription'],
  embeddings: ['embeddings'],
  // The re-rank is an embedding similarity over vectors already stored (Milestone 1038, PD-259): it needs the embeddings capability, never a chat model, and it makes no provider call at all.
  'resurface-rank': ['embeddings'],
};

/** `local` never leaves the host or LAN and has no spend cap; `cloud` sends content to a third party and is capped, flag-checked and disclosed. */
export type EgressClass = 'local' | 'cloud';

export interface ModelInfo {
  id: string;
  slots: readonly AiSlot[];
  /** Context window in tokens (the embedding input limit for an embeddings model). */
  contextLimit: number;
  /** Vector length of an embeddings model. */
  dimensions?: number;
}

/**
 * Prices in integer micro-USD (1 USD = 1,000,000), so money is never a float. Tokens are priced per one million tokens;
 * `perPageMicroUsd` prices a vision or handwriting page and `perAudioSecondMicroUsd` a transcribed second, both optional.
 */
export interface ModelPrice {
  inputMicroUsdPerMTok: number;
  outputMicroUsdPerMTok: number;
  perPageMicroUsd?: number;
  perAudioSecondMicroUsd?: number;
}
/** Model id to price. A cloud model with no entry cannot be estimated and is refused with `spend-cap`. */
export type PriceTable = Readonly<Record<string, ModelPrice>>;

/**
 * A provider adapter. It never sees the broker's settings and reads its own key through a `KeyReader` given at construction; every call method takes
 * an `AbortSignal` and must reject with an `AiError` (`provider-error`, `provider-refused`, `invalid-response`, `timeout`) rather than leak a message.
 */
export interface Provider {
  readonly id: string;
  readonly egress: EgressClass;
  readonly slots: readonly AiSlot[];
  readonly models: readonly ModelInfo[];
  readonly prices: PriceTable;
  chat?(request: ChatRequest, signal: AbortSignal): Promise<ChatResult>;
  embed?(request: EmbedRequest, signal: AbortSignal): Promise<EmbedResult>;
  vision?(request: VisionRequest, signal: AbortSignal): Promise<VisionResult>;
  handwriting?(request: HandwritingRequest, signal: AbortSignal): Promise<HandwritingResult>;
  transcribe?(request: TranscribeRequest, signal: AbortSignal): Promise<TranscribeResult>;
}

/** A secret reader given to an adapter at construction. The broker never receives one. */
export type KeyReader = () => Promise<string | undefined>;

export interface SlotRequestMap {
  chat: ChatRequest;
  embeddings: EmbedRequest;
  vision: VisionRequest;
  handwriting: HandwritingRequest;
  transcription: TranscribeRequest;
}
export interface SlotResultMap {
  chat: ChatResult;
  embeddings: EmbedResult;
  vision: VisionResult;
  handwriting: HandwritingResult;
  transcription: TranscribeResult;
}

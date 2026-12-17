import { AiError } from './errors.js';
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
import { AI_SLOTS, type AiSlot, type EgressClass, type KeyReader, type ModelInfo, type PriceTable, type Provider } from './slots.js';
import { estimateMessageTokens, estimateTokens, utf8Length } from './tokens.js';

/** One scripted behaviour, consumed in order per call; once the script is exhausted every call succeeds. */
export type FakeBehavior = 'ok' | 'fail' | 'refuse' | 'malformed' | 'timeout';

export const FAKE_EMBEDDING_DIMENSIONS = 384;

/** A call-log entry: counts and the slot only. It never holds request content or a key. */
export interface FakeCallLog {
  slot: AiSlot;
  model: string;
  bytes: number;
  usedKey: boolean;
}

export interface FakeProviderOptions {
  id?: string;
  egress?: EgressClass;
  slots?: readonly AiSlot[];
  models?: readonly ModelInfo[];
  prices?: PriceTable;
  /** Read (never logged) on each call when given, to prove a key stays inside the adapter. */
  keyReader?: KeyReader;
  script?: readonly FakeBehavior[];
  chatAnswer?: (request: ChatRequest) => string;
}

export interface FakeProvider extends Provider {
  readonly calls: readonly FakeCallLog[];
  /** The next `count` calls fail with `provider-error`. */
  failNext(count: number): void;
  /** Append behaviours to the script. */
  enqueue(...behaviors: FakeBehavior[]): void;
  /** Calls block (honouring the abort signal) until `release()`. */
  hold(): void;
  release(): void;
  /** Calls started and not yet finished. */
  inFlight(): number;
}

/** FNV-1a over UTF-16 code units. */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return hash;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A deterministic 384-dimension unit vector: each lowercase word adds a pseudo-random direction seeded by its hash, so texts that share words
 * are closer. Components lie in [-1, 1], so a fixed scale quantizes them to int8.
 */
export function fakeEmbedding(text: string): number[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const vector = new Array<number>(FAKE_EMBEDDING_DIMENSIONS).fill(0);
  for (const word of words.length ? words : ['']) {
    const next = mulberry32(fnv1a(word));
    for (let i = 0; i < vector.length; i++) vector[i] += next() * 2 - 1;
  }
  const norm = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0)) || 1;
  return vector.map((v) => Math.round((v / norm) * 1e6) / 1e6);
}

const DEFAULT_MODELS: readonly ModelInfo[] = [
  { id: 'fake-chat', slots: ['chat', 'vision', 'handwriting'], contextLimit: 16_000 },
  { id: 'fake-embed', slots: ['embeddings'], contextLimit: 512, dimensions: FAKE_EMBEDDING_DIMENSIONS },
  { id: 'fake-whisper', slots: ['transcription'], contextLimit: 0 },
];

/** Prices that make cap arithmetic easy: 1 USD per million input tokens, 2 USD per million output, 10,000 micro-USD a page, 100 per audio second. */
export const FAKE_PRICES: PriceTable = {
  'fake-chat': { inputMicroUsdPerMTok: 1_000_000, outputMicroUsdPerMTok: 2_000_000, perPageMicroUsd: 10_000 },
  'fake-embed': { inputMicroUsdPerMTok: 100_000, outputMicroUsdPerMTok: 0 },
  'fake-whisper': { inputMicroUsdPerMTok: 0, outputMicroUsdPerMTok: 0, perAudioSecondMicroUsd: 100 },
};

/** A deterministic test double implementing every slot, for the broker's specs and the later milestones'. */
export function createFakeProvider(options: FakeProviderOptions = {}): FakeProvider {
  const calls: FakeCallLog[] = [];
  const script = [...(options.script ?? [])];
  let held = false;
  let waiting: Array<() => void> = [];
  let running = 0;

  async function enter(slot: AiSlot, model: string, bytes: number, signal: AbortSignal): Promise<'ok' | 'malformed'> {
    running += 1;
    try {
      const key = options.keyReader ? await options.keyReader() : undefined;
      calls.push({ slot, model, bytes, usedKey: key !== undefined });
      if (held) {
        await new Promise<void>((resolve, reject) => {
          const onAbort = () => reject(new AiError('aborted'));
          signal.addEventListener('abort', onAbort, { once: true });
          waiting.push(() => {
            signal.removeEventListener('abort', onAbort);
            resolve();
          });
        });
      }
      if (signal.aborted) throw new AiError('aborted');
      const behavior = script.shift() ?? 'ok';
      if (behavior === 'fail') throw new AiError('provider-error');
      if (behavior === 'refuse') throw new AiError('provider-refused');
      if (behavior === 'timeout') await new Promise<void>((_, reject) => signal.addEventListener('abort', () => reject(new AiError('aborted')), { once: true }));
      return behavior === 'malformed' ? 'malformed' : 'ok';
    } finally {
      running -= 1;
    }
  }

  const malformed = <T>(): T => ({ unexpected: true }) as unknown as T;
  const chatAnswer = options.chatAnswer ?? ((request: ChatRequest) => (request.responseFormat === 'json' ? '{"ok":true}' : `fake-answer:${request.messages.length}`));

  return {
    id: options.id ?? 'fake',
    egress: options.egress ?? 'local',
    slots: options.slots ?? AI_SLOTS,
    models: options.models ?? DEFAULT_MODELS,
    prices: options.prices ?? FAKE_PRICES,
    get calls() {
      return calls;
    },
    failNext(count) {
      script.unshift(...new Array<FakeBehavior>(count).fill('fail'));
    },
    enqueue: (...behaviors) => void script.push(...behaviors),
    hold: () => void (held = true),
    release() {
      held = false;
      const pending = waiting;
      waiting = [];
      for (const resume of pending) resume();
    },
    inFlight: () => running,
    async chat(request: ChatRequest, signal): Promise<ChatResult> {
      const bytes = request.messages.reduce((n, m) => n + utf8Length(m.content), 0);
      if ((await enter('chat', request.model, bytes, signal)) === 'malformed') return malformed();
      const text = chatAnswer(request);
      return { text, usage: { inputTokens: estimateMessageTokens(request.messages), outputTokens: estimateTokens(text), bytes } };
    },
    async embed(request: EmbedRequest, signal): Promise<EmbedResult> {
      const bytes = request.texts.reduce((n, t) => n + utf8Length(t), 0);
      if ((await enter('embeddings', request.model, bytes, signal)) === 'malformed') return malformed();
      return { vectors: request.texts.map(fakeEmbedding), usage: { inputTokens: request.texts.reduce((n, t) => n + estimateTokens(t), 0), outputTokens: 0, bytes } };
    },
    async vision(request: VisionRequest, signal): Promise<VisionResult> {
      if ((await enter('vision', request.model, request.image.byteLength, signal)) === 'malformed') return malformed();
      return { text: `fake-ocr:${request.image.byteLength}`, usage: { inputTokens: 1600 * (request.pages ?? 1), outputTokens: 8, bytes: request.image.byteLength } };
    },
    async handwriting(request: HandwritingRequest, signal): Promise<HandwritingResult> {
      if ((await enter('handwriting', request.model, request.image.byteLength, signal)) === 'malformed') return malformed();
      return { text: `fake-ink:${request.image.byteLength}`, usage: { inputTokens: 1600 * (request.pages ?? 1), outputTokens: 8, bytes: request.image.byteLength } };
    },
    async transcribe(request: TranscribeRequest, signal): Promise<TranscribeResult> {
      if ((await enter('transcription', request.model, request.audio.byteLength, signal)) === 'malformed') return malformed();
      return {
        segments: [{ startSeconds: 0, endSeconds: request.durationSeconds, text: `fake-transcript:${request.audio.byteLength}` }],
        usage: { inputTokens: 0, outputTokens: 0, bytes: request.audio.byteLength },
      };
    },
  };
}

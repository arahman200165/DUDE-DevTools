import { AiError } from '../errors.js';
import type { ChatRequest, ChatResult, HandwritingRequest, HandwritingResult, VisionRequest, VisionResult } from '../requests.js';
import type { AiSlot, KeyReader, ModelInfo, ModelPrice, PriceTable, Provider } from '../slots.js';
import { utf8Length } from '../tokens.js';
import { toBase64 } from './base64.js';
import { count, parseObject, postJson, stripFence } from './http.js';
import type { FetchLike } from './http.js';
import { JSON_ONLY_INSTRUCTION, handwritingJsonPrompt, visionJsonPrompt } from './prompts.js';

/**
 * The Anthropic cloud adapter (32-SS5, Milestone 1026, PD-253): the Messages API over HTTPS to exactly `api.anthropic.com`, by `fetch` and a small request layer (no vendor SDK).
 *
 * - The ORIGIN IS A CONSTANT. There is no base-URL option, so an owner setting cannot redirect a key to another host; the Hub additionally gives the adapter a `fetch` that only
 *   reaches `api.anthropic.com:443` (`apps/hub/src/savesphere/ai/egress.ts`).
 * - The key comes from the injected `KeyReader` on EVERY call and goes only into the `x-api-key` header. It is never logged and never placed in a thrown error: every failure is an
 *   `AiError` with a closed code, built from a status or a parsed field and never from a body or a message.
 * - Slots `chat`, `vision` and `handwriting` (the cloud recognition slot of PD-229 is vision and handwriting calls). Embeddings and transcription are not offered.
 * - Mapping: a non-2xx reply (401, 403, 429, 5xx, anything) is `provider-error`; a `refusal` stop reason or a reply with no text is `provider-refused` and the refusal text is never read
 *   or surfaced; unparseable or malformed output is `invalid-response`; an abort is `aborted` and a timeout `timeout`. Token usage comes from the reply's `usage` for the ledger.
 */
export const ANTHROPIC_HOST = 'api.anthropic.com';
export const ANTHROPIC_ORIGIN = `https://${ANTHROPIC_HOST}`;
export const ANTHROPIC_MESSAGES_URL = `${ANTHROPIC_ORIGIN}/v1/messages`;
/** The `anthropic-version` header. ASSUMPTION (not verified against a live account at this milestone): the long-lived stable value. */
export const ANTHROPIC_VERSION = '2023-06-01';
export const ANTHROPIC_PROVIDER_KIND = 'anthropic';
/** The output cap when a request sets none. */
export const ANTHROPIC_DEFAULT_MAX_TOKENS = 4096;
/** Anthropic's per-image ceiling (5 MB of decoded bytes). */
export const ANTHROPIC_MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export interface AnthropicCatalogEntry {
  id: string;
  slots: readonly AiSlot[];
  /** Context window in tokens. */
  contextLimit: number;
  /** Integer micro-USD per one million tokens. */
  price: ModelPrice;
}

/**
 * The shipped model list, EDITABLE: the owner chooses which of these (or other IDs) a provider offers through the AI settings, and a release edits this list to add a model.
 * DEFAULT for chat, vision and handwriting: `claude-sonnet-5-5`; `claude-haiku-5-5` is the cheap and fast option; `claude-opus-5-5` the most capable.
 *
 * PRICES ARE AN OWNER-EDITABLE ASSUMPTION TO CONFIRM, NOT VERIFIED AGAINST A LIVE PRICE PAGE: they are the 2026-11-03 cached list prices per million tokens (Sonnet 5.5 $2 in / $10 out,
 * Opus 5.5 $4 / $20, Haiku 5.5 $0.10 / $0.50 for prompts up to 100K tokens and $0.50 / $2.50 beyond). Haiku carries the HIGHER tier so a cap estimate is never low; the ledger then
 * over-counts a short Haiku prompt rather than under-counting a long one. A model ID the owner adds that is not listed here has no price and so cannot run (the broker refuses a cloud
 * call it cannot estimate with `spend-cap`); extend this list to allow it. The context windows are the cached 1M-token figures.
 */
export const ANTHROPIC_MODEL_CATALOG: readonly AnthropicCatalogEntry[] = [
  { id: 'claude-sonnet-5-5', slots: ['chat', 'vision', 'handwriting'], contextLimit: 1_000_000, price: { inputMicroUsdPerMTok: 2_000_000, outputMicroUsdPerMTok: 10_000_000 } },
  { id: 'claude-haiku-5-5', slots: ['chat', 'vision', 'handwriting'], contextLimit: 1_000_000, price: { inputMicroUsdPerMTok: 500_000, outputMicroUsdPerMTok: 2_500_000 } },
  { id: 'claude-opus-5-5', slots: ['chat', 'vision', 'handwriting'], contextLimit: 1_000_000, price: { inputMicroUsdPerMTok: 4_000_000, outputMicroUsdPerMTok: 20_000_000 } },
];

/** The default model IDs of a new Anthropic provider, in the order the broker picks them (the first that supports the slot). */
export const ANTHROPIC_DEFAULT_MODEL_IDS: readonly string[] = ANTHROPIC_MODEL_CATALOG.map((entry) => entry.id);

export interface AnthropicProviderOptions {
  /** The provider id the Hub registered it under. */
  id: string;
  /** Read on every call; resolves undefined when no key is stored. */
  keyReader: KeyReader;
  /** The transport. The Hub passes its allowlisted `fetch`. */
  fetch: FetchLike;
  /** The model IDs this provider offers (the settings list); default is the shipped list. */
  models?: readonly string[];
  /** Replaces the shipped catalog (prices and limits). */
  catalog?: readonly AnthropicCatalogEntry[];
}

const GENERIC_SLOTS: readonly AiSlot[] = ['chat', 'vision', 'handwriting'];
const IMAGE_TYPES: readonly string[] = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
/** An API key is printable ASCII with no space; anything else is refused before it can reach a header. */
const KEY_SHAPE = /^[\u0021-\u007e]{8,512}$/u;

type Block = Record<string, unknown>;

interface Parsed {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

/** Reads a Messages reply into text and usage, or throws the closed code. */
function parseReply(status: number, bodyText: string): Parsed {
  if (status < 200 || status >= 300) throw new AiError('provider-error');
  const body = parseObject(bodyText);
  if (body['stop_reason'] === 'refusal') throw new AiError('provider-refused');
  const content = body['content'];
  if (!Array.isArray(content)) throw new AiError('invalid-response');
  const usage = body['usage'];
  const u = typeof usage === 'object' && usage !== null ? (usage as Record<string, unknown>) : undefined;
  const input = count(u?.['input_tokens']);
  const output = count(u?.['output_tokens']);
  if (input === undefined || output === undefined) throw new AiError('invalid-response');
  // Cache tokens, when present, are input the account was charged for.
  const inputTokens = input + (count(u?.['cache_creation_input_tokens']) ?? 0) + (count(u?.['cache_read_input_tokens']) ?? 0);
  let text = '';
  for (const block of content as Block[]) {
    if (typeof block === 'object' && block !== null && block['type'] === 'text' && typeof block['text'] === 'string') text += block['text'];
  }
  if (text.trim() === '') throw new AiError('provider-refused'); // an empty reply is a decline, not an answer
  return { text, inputTokens, outputTokens: output };
}

/** Reads the `{"text": string}` answer of a recognition call; anything else is `invalid-response`. */
function recognitionText(raw: string): string {
  let value: unknown;
  try {
    value = JSON.parse(stripFence(raw));
  } catch {
    throw new AiError('invalid-response');
  }
  const text = typeof value === 'object' && value !== null ? (value as Record<string, unknown>)['text'] : undefined;
  if (typeof text !== 'string') throw new AiError('invalid-response');
  return text;
}

export function createAnthropicProvider(options: AnthropicProviderOptions): Provider {
  const catalog = options.catalog ?? ANTHROPIC_MODEL_CATALOG;
  const wanted = options.models && options.models.length > 0 ? options.models : ANTHROPIC_DEFAULT_MODEL_IDS;
  const models: ModelInfo[] = [];
  const prices: Record<string, ModelPrice> = {};
  for (const id of wanted) {
    if (models.some((m) => m.id === id)) continue;
    const entry = catalog.find((e) => e.id === id);
    models.push(entry ? { id, slots: entry.slots, contextLimit: entry.contextLimit } : { id, slots: GENERIC_SLOTS, contextLimit: 200_000 });
    if (entry) prices[id] = entry.price;
  }

  async function send(body: Record<string, unknown>, signal: AbortSignal): Promise<Parsed> {
    const key = await options.keyReader();
    if (key === undefined || !KEY_SHAPE.test(key)) throw new AiError('provider-error'); // no key (or an unusable one): a closed code, no reason
    const { status, text } = await postJson(options.fetch, ANTHROPIC_MESSAGES_URL, { 'x-api-key': key, 'anthropic-version': ANTHROPIC_VERSION }, body, signal);
    return parseReply(status, text);
  }

  async function image(request: VisionRequest | HandwritingRequest, prompt: string, signal: AbortSignal): Promise<VisionResult> {
    if (!IMAGE_TYPES.includes(request.mediaType)) throw new AiError('unsupported-slot');
    if (request.image.byteLength > ANTHROPIC_MAX_IMAGE_BYTES) throw new AiError('input-too-large');
    const reply = await send(
      {
        model: request.model,
        max_tokens: request.maxOutputTokens ?? ANTHROPIC_DEFAULT_MAX_TOKENS,
        messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: request.mediaType, data: toBase64(request.image) } }, { type: 'text', text: prompt }] }],
      },
      signal,
    );
    return { text: recognitionText(reply.text), usage: { inputTokens: reply.inputTokens, outputTokens: reply.outputTokens, bytes: request.image.byteLength } };
  }

  return {
    id: options.id,
    egress: 'cloud',
    slots: ['chat', 'vision', 'handwriting'],
    models,
    prices: prices as PriceTable,
    async chat(request: ChatRequest, signal): Promise<ChatResult> {
      const system: string[] = [];
      const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [];
      let bytes = 0;
      for (const message of request.messages) {
        bytes += utf8Length(message.content);
        if (message.role === 'system') system.push(message.content);
        else messages.push({ role: message.role, content: message.content });
      }
      if (request.responseFormat === 'json') system.push(JSON_ONLY_INSTRUCTION);
      const reply = await send(
        { model: request.model, max_tokens: request.maxOutputTokens ?? ANTHROPIC_DEFAULT_MAX_TOKENS, messages, ...(system.length > 0 ? { system: system.join('\n\n') } : {}) },
        signal,
      );
      return { text: reply.text, usage: { inputTokens: reply.inputTokens, outputTokens: reply.outputTokens, bytes } };
    },
    vision: (request, signal) => image(request, visionJsonPrompt(request.language), signal),
    handwriting: (request, signal): Promise<HandwritingResult> => image(request, handwritingJsonPrompt(request.language), signal),
  };
}

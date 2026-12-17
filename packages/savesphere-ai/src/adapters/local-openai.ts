import { AiError } from '../errors.js';
import type { ChatRequest, ChatResult, EmbedRequest, EmbedResult, VisionRequest, VisionResult } from '../requests.js';
import type { AiSlot, KeyReader, ModelInfo, Provider } from '../slots.js';
import { estimateMessageTokens, estimateTokens, utf8Length } from '../tokens.js';
import { toBase64 } from './base64.js';
import { count, parseObject, postJson } from './http.js';
import type { FetchLike } from './http.js';
import { JSON_ONLY_INSTRUCTION, visionTextPrompt } from './prompts.js';

/**
 * The local OpenAI-compatible adapter (32-SS5, Milestone 1026, PD-253): the `/v1/chat/completions` and `/v1/embeddings` endpoints that Ollama and LM Studio expose, and vision through
 * `image_url` content parts for a model that supports it. Egress is `local` and the price is 0: no spend cap, nothing leaves the host or LAN.
 *
 * This portable core never resolves a name or opens a socket. It is given a `transport` that the Hub builds PINNED to a checked address (`apps/hub/src/savesphere/ai/pinned-fetch.ts`: the
 * loopback and private-LAN rule, the DNS-rebinding pin, no redirects, a response cap and a timeout), so the SSRF rules live in one place and this file cannot weaken them. The base URL is the
 * owner's; an optional key (some servers want one) comes from the `KeyReader` per call and goes only into a bearer header.
 *
 * A model's slots are INFERRED from its id (a local server's model list carries no capability data): an embedding model (`nomic-embed-text`, `bge-*`, `all-minilm`, `mxbai-embed-*`...) offers
 * `embeddings`; a vision model (`llava*`, `*-vl*`, `minicpm-v`, `moondream`, `gemma3`, ...) offers `chat` and `vision`; anything else `chat`. A spec or a later settings field can override per model.
 */
export const LOCAL_OPENAI_PROVIDER_KIND = 'local-openai';
export const LOCAL_DEFAULT_MAX_TOKENS = 2048;
/** Conservative context for a local chat model when the server reports none (Ollama's default window is small). */
export const LOCAL_CHAT_CONTEXT = 8192;
/** An embeddings model's per-call input limit as the broker checks it (the SUM of a batch), set high because the server truncates per input. */
export const LOCAL_EMBED_CONTEXT = 32_768;
const IMAGE_TYPES: readonly string[] = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
const KEY_SHAPE = /^[\u0021-\u007e]{1,512}$/u;
const EMBED_ID = /embed|(^|[/:_-])bge[-_]|minilm|(^|[/:_-])e5[-_]|(^|[/:_-])gte[-_]|arctic-embed|mxbai|nomic-bert/iu;
const VISION_ID = /llava|bakllava|vision|[-_:/]vl([-_:/.\d]|$)|minicpm-v|moondream|pixtral|gemma-?3|llama-?4|granite3?\.?2?-vision/iu;

export interface LocalOpenAiProviderOptions {
  id: string;
  /** The owner's base URL, `http(s)://host:port` with an optional `/v1` path. */
  baseUrl: string;
  /** The model IDs the owner lists. */
  models: readonly string[];
  /** The pinned transport the Hub built for this base URL. */
  transport: FetchLike;
  /** Optional: a bearer key some servers require; read per call. */
  keyReader?: KeyReader;
  /** Per-model overrides of the inferred slots and limits. */
  modelInfo?: Readonly<Record<string, Partial<Pick<ModelInfo, 'slots' | 'contextLimit' | 'dimensions'>>>>;
}

/** The slots a local model id probably supports. */
export function inferLocalSlots(modelId: string): readonly AiSlot[] {
  if (EMBED_ID.test(modelId)) return ['embeddings'];
  return VISION_ID.test(modelId) ? ['chat', 'vision'] : ['chat'];
}

/** `{base}/v1/<path>`, tolerating a base that already ends in `/v1`. */
export function localEndpoint(baseUrl: string, path: 'chat/completions' | 'embeddings'): string {
  const base = baseUrl.replace(/\/+$/u, '');
  return `${/\/v1$/u.test(base) ? base : `${base}/v1`}/${path}`;
}

function usageOf(body: Record<string, unknown>, fallbackInput: number, fallbackOutput: number): { inputTokens: number; outputTokens: number } {
  const usage = body['usage'];
  const u = typeof usage === 'object' && usage !== null ? (usage as Record<string, unknown>) : undefined;
  // Some local servers omit usage; the estimate keeps the ledger counts honest enough (a local call costs nothing).
  return { inputTokens: count(u?.['prompt_tokens']) ?? fallbackInput, outputTokens: count(u?.['completion_tokens']) ?? fallbackOutput };
}

function chatText(body: Record<string, unknown>): string {
  const choices = body['choices'];
  if (!Array.isArray(choices) || choices.length === 0) throw new AiError('invalid-response');
  const choice = choices[0] as Record<string, unknown> | null;
  if (typeof choice !== 'object' || choice === null) throw new AiError('invalid-response');
  if (choice['finish_reason'] === 'content_filter') throw new AiError('provider-refused');
  const message = choice['message'];
  if (typeof message !== 'object' || message === null) throw new AiError('invalid-response');
  const refusal = (message as Record<string, unknown>)['refusal'];
  if (typeof refusal === 'string' && refusal !== '') throw new AiError('provider-refused'); // the refusal text itself is never read further
  const content = (message as Record<string, unknown>)['content'];
  if (typeof content !== 'string' || content.trim() === '') throw new AiError('invalid-response');
  return content;
}

export function createLocalOpenAiProvider(options: LocalOpenAiProviderOptions): Provider {
  const models: ModelInfo[] = [];
  for (const id of options.models) {
    if (models.some((m) => m.id === id)) continue;
    const slots = inferLocalSlots(id);
    const base: ModelInfo = { id, slots, contextLimit: slots.includes('embeddings') ? LOCAL_EMBED_CONTEXT : LOCAL_CHAT_CONTEXT };
    models.push({ ...base, ...options.modelInfo?.[id] });
  }

  async function post(url: string, payload: unknown, signal: AbortSignal): Promise<Record<string, unknown>> {
    const headers: Record<string, string> = {};
    const key = options.keyReader ? await options.keyReader() : undefined;
    if (key !== undefined) {
      if (!KEY_SHAPE.test(key)) throw new AiError('provider-error');
      headers['authorization'] = `Bearer ${key}`;
    }
    const { status, text } = await postJson(options.transport, url, headers, payload, signal);
    if (status < 200 || status >= 300) throw new AiError('provider-error');
    return parseObject(text);
  }

  async function completion(payload: Record<string, unknown>, signal: AbortSignal): Promise<{ text: string; body: Record<string, unknown> }> {
    const body = await post(localEndpoint(options.baseUrl, 'chat/completions'), { ...payload, stream: false }, signal);
    return { text: chatText(body), body };
  }

  return {
    id: options.id,
    egress: 'local',
    slots: ['chat', 'embeddings', 'vision'],
    models,
    prices: {},
    async chat(request: ChatRequest, signal): Promise<ChatResult> {
      const messages = request.messages.map((m) => ({ role: m.role, content: m.content }));
      const bytes = request.messages.reduce((n, m) => n + utf8Length(m.content), 0);
      const json = request.responseFormat === 'json';
      if (json) messages.unshift({ role: 'system', content: JSON_ONLY_INSTRUCTION });
      const { text, body } = await completion(
        { model: request.model, messages, max_tokens: request.maxOutputTokens ?? LOCAL_DEFAULT_MAX_TOKENS, ...(json ? { response_format: { type: 'json_object' } } : {}) },
        signal,
      );
      return { text, usage: { ...usageOf(body, estimateMessageTokens(request.messages), estimateTokens(text)), bytes } };
    },
    async embed(request: EmbedRequest, signal): Promise<EmbedResult> {
      const body = await post(localEndpoint(options.baseUrl, 'embeddings'), { model: request.model, input: [...request.texts] }, signal);
      const data = body['data'];
      if (!Array.isArray(data) || data.length !== request.texts.length) throw new AiError('invalid-response');
      const ordered: Array<readonly number[] | undefined> = new Array<readonly number[] | undefined>(data.length).fill(undefined);
      data.forEach((entry: unknown, position) => {
        const row = entry as Record<string, unknown> | null;
        const embedding = row?.['embedding'];
        const index = count(row?.['index']) ?? position;
        if (!Array.isArray(embedding) || embedding.length === 0 || !embedding.every((n) => typeof n === 'number' && Number.isFinite(n)) || index >= ordered.length || ordered[index] !== undefined) throw new AiError('invalid-response');
        ordered[index] = embedding as number[];
      });
      const vectors = ordered as Array<readonly number[]>;
      const width = (vectors[0] as readonly number[]).length;
      if (vectors.some((v) => v.length !== width)) throw new AiError('invalid-response');
      const bytes = request.texts.reduce((n, t) => n + utf8Length(t), 0);
      return { vectors, usage: { ...usageOf(body, request.texts.reduce((n, t) => n + estimateTokens(t), 0), 0), bytes } };
    },
    async vision(request: VisionRequest, signal): Promise<VisionResult> {
      if (!IMAGE_TYPES.includes(request.mediaType)) throw new AiError('unsupported-slot');
      const prompt = visionTextPrompt(request.language);
      const { text, body } = await completion(
        {
          model: request.model,
          max_tokens: request.maxOutputTokens ?? LOCAL_DEFAULT_MAX_TOKENS,
          messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: `data:${request.mediaType};base64,${toBase64(request.image)}` } }] }],
        },
        signal,
      );
      return { text, usage: { ...usageOf(body, estimateTokens(prompt) + 1600, estimateTokens(text)), bytes: request.image.byteLength } };
    },
  };
}

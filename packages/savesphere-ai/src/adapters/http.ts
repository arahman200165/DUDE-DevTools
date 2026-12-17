import { AiError } from '../errors.js';

/** What an adapter needs back from a transport: a status, a header reader and the body text. The global `fetch` Response satisfies it. */
export interface FetchLikeResponse {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

/** The only request shape adapters make: a JSON POST that must not follow redirects. */
export interface FetchLikeInit {
  method: 'POST';
  headers: Record<string, string>;
  body: string;
  signal: AbortSignal;
  redirect: 'manual';
}

/**
 * The injected transport (PD-253: adapters use `fetch` and a small request layer, not a vendor SDK). The Hub supplies an allowlisted `fetch` for the cloud adapter and an
 * address-pinned one for the local adapter; a spec supplies a recorded-fixture fake. The adapter never builds a transport itself.
 */
export type FetchLike = (url: string, init: FetchLikeInit) => Promise<FetchLikeResponse>;

/** A reply larger than this is `invalid-response` (the Hub transports cap the read earlier; this is the portable backstop). */
export const MAX_RESPONSE_CHARS = 8_000_000;

/** Maps anything a transport throws to a closed code. The thrown value is never inspected beyond its name, so no message, URL or header can escape. */
export function mapTransportError(error: unknown, signal: AbortSignal): AiError {
  if (error instanceof AiError) return error;
  const name = (error as { name?: unknown } | null | undefined)?.name;
  if (name === 'TimeoutError') return new AiError('timeout');
  if (signal.aborted || name === 'AbortError') return new AiError('aborted');
  return new AiError('provider-error');
}

/** POSTs JSON and returns the status and body text. Redirects (3xx) and oversize bodies are errors. Never throws anything but an `AiError`. */
export async function postJson(transport: FetchLike, url: string, headers: Record<string, string>, payload: unknown, signal: AbortSignal): Promise<{ status: number; text: string }> {
  if (signal.aborted) throw new AiError('aborted');
  let body: string;
  try {
    body = JSON.stringify(payload);
  } catch {
    throw new AiError('provider-error');
  }
  let response: FetchLikeResponse;
  try {
    response = await transport(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', ...headers }, body, signal, redirect: 'manual' });
  } catch (error) {
    throw mapTransportError(error, signal);
  }
  if (response.status >= 300 && response.status < 400) throw new AiError('provider-error');
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    throw mapTransportError(error, signal);
  }
  if (text.length > MAX_RESPONSE_CHARS) throw new AiError('invalid-response');
  return { status: response.status, text };
}

/** Parses a JSON object body; anything else is `invalid-response`. */
export function parseObject(text: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new AiError('invalid-response');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new AiError('invalid-response');
  return value as Record<string, unknown>;
}

/** A non-negative integer count from a provider's usage field, or undefined when absent or not a count. */
export function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : undefined;
}

/** Strips one Markdown code fence a model may wrap JSON in. */
export function stripFence(text: string): string {
  const match = /^\s*```(?:json)?\s*\n?([\s\S]*?)\n?\s*```\s*$/u.exec(text);
  return match ? (match[1] as string) : text;
}

/** An optional BCP-47-ish language hint, accepted only in a strict shape so it can never carry an instruction into a prompt. */
export function safeLanguage(language: string | undefined): string | undefined {
  return language !== undefined && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/u.test(language) ? language : undefined;
}

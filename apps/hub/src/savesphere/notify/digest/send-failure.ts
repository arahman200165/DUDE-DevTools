import type { DigestFailureCode } from '@dude-devtools/contracts/hub';
import { DigestSendError } from '../../mail/mail-send-access.js';

/** What a provider sender answers: sent, or a closed code (never the provider's text, a token or an address). */
export type SendResult = { status: 'sent' } | { status: 'failed'; code: DigestFailureCode };

export const SEND_TIMEOUT_MS = 30_000;
export const SEND_ERROR_BODY_MAX = 64 * 1024;

/** Reads at most `SEND_ERROR_BODY_MAX` bytes of an error body, for its closed reason words only (the text is never kept). */
export async function readErrorBody(response: Response): Promise<string> {
  try {
    if (response.body === null) return '';
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > SEND_ERROR_BODY_MAX) { try { await reader.cancel(); } catch { /* best effort */ } break; }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
  } catch {
    return '';
  }
}

/** The closed code of an error thrown by a token source: a `DigestSendError`'s own, else `unavailable`. */
export const codeOfTokenError = (error: unknown): DigestFailureCode => (error instanceof DigestSendError ? error.code : 'unavailable');

/** True for an `https` URL on exactly the provider's host, or (the spec seam only) an `http` URL on the loopback address. */
export function isAllowedSendUrl(url: string, host: string): boolean {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === 'https:' && parsed.host === host && parsed.username === '' && parsed.password === '') || (parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1');
  } catch { return false; }
}

/** A thrown `fetch` error as a closed code: an aborted timeout is `timeout`, anything else `unavailable`. */
export const codeOfFetchError = (error: unknown): DigestFailureCode => (typeof error === 'object' && error !== null && ((error as { name?: unknown }).name === 'TimeoutError' || (error as { name?: unknown }).name === 'AbortError') ? 'timeout' : 'unavailable');

/** Parses the reason words Google or Microsoft put in a JSON error body (`reason`, `status`, `code`), lower-cased, for classification only. */
export function reasonWords(text: string): Set<string> {
  const words = new Set<string>();
  const visit = (value: unknown, depth: number): void => {
    if (depth > 4 || typeof value !== 'object' || value === null) return;
    for (const [key, entry] of Object.entries(value)) {
      if ((key === 'reason' || key === 'status' || key === 'code' || key === 'message') && typeof entry === 'string' && entry.length <= 200) words.add(entry.toLowerCase());
      else visit(entry, depth + 1);
    }
  };
  try { visit(JSON.parse(text) as unknown, 0); } catch { /* not JSON */ }
  return words;
}

const has = (words: Set<string>, needles: readonly string[]): boolean => [...words].some((w) => needles.some((n) => w.includes(n)));

/** The shared classification of an HTTP status and error words. */
export function classifySend(status: number, words: Set<string>, scopeWords: readonly string[]): DigestFailureCode {
  if (status === 401) return 'reauthorize-needed';
  if (status === 429) return 'rate-limited';
  if (status === 403) {
    if (has(words, scopeWords)) return 'send-scope-missing';
    if (has(words, ['ratelimit', 'rate_limit', 'quota', 'throttl'])) return 'rate-limited';
    return 'rejected';
  }
  if (status === 408) return 'timeout';
  if (status >= 500) return 'unavailable';
  return 'rejected';
}

import type { FetchLike, FetchLikeInit, FetchLikeResponse } from '../http.js';

export interface RecordedRequest {
  url: string;
  init: FetchLikeInit;
  json: any;
}

export interface Reply {
  status?: number;
  body?: string;
  /** Throw this instead of replying. */
  throws?: unknown;
  /** Never reply until aborted. */
  hang?: boolean;
  /** `text()` rejects. */
  textFails?: boolean;
  headers?: Record<string, string>;
}

/** A scripted `fetch`: replies in order (the last repeats) and records every request it saw. */
export function scripted(...replies: Reply[]): { fetch: FetchLike; requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  let index = 0;
  const fetch: FetchLike = (url, init) => {
    requests.push({ url, init, json: JSON.parse(init.body) });
    const reply = replies[Math.min(index, replies.length - 1)] as Reply;
    index += 1;
    if (reply.throws !== undefined) return Promise.reject(reply.throws);
    if (reply.hang === true) {
      return new Promise<FetchLikeResponse>((_, reject) => {
        init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
      });
    }
    const response: FetchLikeResponse = {
      status: reply.status ?? 200,
      headers: { get: (name) => reply.headers?.[name.toLowerCase()] ?? null },
      text: () => (reply.textFails === true ? Promise.reject(new Error('stream broke')) : Promise.resolve(reply.body ?? '')),
    };
    return Promise.resolve(response);
  };
  return { fetch, requests };
}

export const ok = (body: string): Reply => ({ status: 200, body });
export const signal = (): AbortSignal => new AbortController().signal;

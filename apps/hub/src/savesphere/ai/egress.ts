import type { FetchLike } from '@dude-devtools/savesphere-ai';

/**
 * The Hub's outbound allowlist for AI providers (32-SS5, Milestone 1026, PD-253): exactly `api.anthropic.com:443` for the Anthropic cloud adapter and nothing else. The local OpenAI-compatible
 * adapter does not use this; it goes through the address-pinned fetch of `pinned-fetch.ts` to the owner's own endpoint. Disclosed in SECURITY.md (`scripts/generate-security-doc.mjs`).
 *
 * `createAllowlistedFetch` is the ONLY `fetch` the cloud adapter is built over, and it enforces, per request and never by the caller: `https` only, no credentials in the URL, the default port,
 * the exact `host:port` in the list (no wildcard, no suffix match, no IP literal), no cookies, no cache, no redirect of any kind (any 3xx is refused, so a key can never follow a redirect to another
 * host), and a bounded body read. A refusal is an `AiEgressError` with a closed code, never a URL, a header or a body.
 */
export const AI_EGRESS_ALLOWLIST: readonly string[] = ['api.anthropic.com:443'];

/**
 * The ONE-SHOT hosts of the embedding model download (32-SS5, Milestone 1028; PD-255): the Hugging Face model repository and the CDN hosts its `resolve` URLs redirect to. This list is NOT part of `AI_EGRESS_ALLOWLIST`
 * and `createAllowlistedFetch` never consults it: it is read only by `embeddings/model-assets.ts`, whose download fetch exists only for the duration of an owner-confirmed install (step-up), reaches the two pinned URLs
 * and their redirects (the download hostnames Hugging Face documents for firewall allowlists, exact names, never a suffix), and verifies the SHA-256 of every byte. A passage, a key or any other request can never use it. Exact hostnames on 443, https only.
 */
export const AI_MODEL_DOWNLOAD_HOSTS: readonly string[] = [
  'huggingface.co', 'cdn-lfs.huggingface.co', 'cdn-lfs.hf.co', 'cdn-lfs-us-1.hf.co', 'cdn-lfs-eu-1.hf.co', 'cas-bridge.xethub.hf.co', 'transfer.xethub.hf.co', 'transfer.xethub-eu.hf.co',
  'us.aws.cdn.hf.co', 'us.gcp.cdn.hf.co',
];

export type AiEgressFailure = 'not-https' | 'host-not-allowed' | 'redirect-refused' | 'too-large' | 'network';

export class AiEgressError extends Error {
  readonly code: AiEgressFailure;
  constructor(code: AiEgressFailure) {
    super(`AI provider request refused or failed (${code}).`);
    this.name = 'AiEgressError';
    this.code = code;
  }
}

/** The platform `fetch` shape (a spec passes a fake). */
export type BaseFetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Largest provider reply read (8 MB of bytes): a chat or recognition answer is far smaller. */
export const AI_EGRESS_MAX_BYTES = 8 * 1024 * 1024;

function checkUrl(raw: string): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new AiEgressError('not-https'); }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.hash !== '') throw new AiEgressError('not-https');
  const port = url.port === '' ? '443' : url.port;
  if (!AI_EGRESS_ALLOWLIST.includes(`${url.hostname.toLowerCase()}:${port}`)) throw new AiEgressError('host-not-allowed');
  return url;
}

async function readBounded(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    try { await response.body?.cancel(); } catch { /* best effort */ }
    throw new AiEgressError('too-large');
  }
  if (response.body === null) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch { /* best effort */ }
        throw new AiEgressError('too-large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createAllowlistedFetch(options: { fetch?: BaseFetch; maxBytes?: number } = {}): FetchLike {
  const base: BaseFetch = options.fetch ?? ((input, init) => fetch(input, init));
  const maxBytes = options.maxBytes ?? AI_EGRESS_MAX_BYTES;
  return async (rawUrl, init) => {
    const url = checkUrl(rawUrl);
    let response: Response;
    try {
      response = await base(url.href, { method: init.method, headers: init.headers, body: init.body, signal: init.signal, redirect: 'manual', credentials: 'omit', cache: 'no-store' });
    } catch (error) {
      // An abort or a timeout keeps its name so the adapter maps it; everything else is a closed `network` failure with no message.
      const name = (error as { name?: unknown } | null)?.name;
      if (name === 'AbortError' || name === 'TimeoutError') throw error;
      throw new AiEgressError('network');
    }
    if (response.status >= 300 && response.status < 400) {
      try { await response.body?.cancel(); } catch { /* best effort */ }
      throw new AiEgressError('redirect-refused');
    }
    return { status: response.status, headers: response.headers, text: () => readBounded(response, maxBytes) };
  };
}

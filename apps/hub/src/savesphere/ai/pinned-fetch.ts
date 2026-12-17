import type { FetchLike } from '@dude-devtools/savesphere-ai';
import { SafeFetchError, createFetcher } from '../../net/safe-fetch/fetcher-core.js';
import type { ResolveAll } from '../../net/safe-fetch/fetcher-core.js';
import { addressPolicy, endpointOf } from './local-endpoint-guard.js';

/**
 * The address-pinned transport of the local AI adapter (32-SS5, Milestone 1026, PD-253, PD-131): the link-fetch engine (`net/safe-fetch/fetcher-core.ts`, the SSRF and DNS-rebinding rules of
 * PD-190) bound to the LOCAL-ENDPOINT policy of `local-endpoint-guard.ts`. Per call it:
 *
 * 1. refuses a URL that is not on the provider's own origin (scheme, host and port of the base URL), so the adapter can only ever reach the endpoint the owner entered;
 * 2. resolves the host ONCE and classifies EVERY answer (forbidden never; LAN allowed; anything else only for the host the owner confirmed by name);
 * 3. pins the socket to a checked address through a custom `lookup`, so the name is never resolved again and a rebinding answer cannot change where the connection goes (SNI and certificate
 *    verification keep the name);
 * 4. refuses every redirect (a 3xx is an error), reads at most `maxBytes`, and ends the whole call at the timeout or the caller's abort signal;
 * 5. sends a POST to that one address only (a body is never replayed on another address).
 *
 * A failure is thrown with a closed, neutral message (`SafeFetchError`) that never carries an address, a host or a URL; an abort and a timeout keep their `name` so the adapter maps them.
 */
export const PINNED_MAX_BYTES = 16 * 1024 * 1024;
export const PINNED_TIMEOUT_MS = 300_000;

export interface PinnedFetchOptions {
  /** The provider's base URL; only its origin may be requested. */
  baseUrl: string;
  /** The host the owner confirmed by name (the provider's stored `confirmedHost`), or undefined for a LAN-only endpoint. Read per call so a change applies at once. */
  confirmedHost?: () => string | undefined;
  /** Replaces the system resolver (specs). */
  resolveAll?: ResolveAll;
  maxBytes?: number;
  timeoutMs?: number;
}

export function createPinnedFetch(options: PinnedFetchOptions): FetchLike {
  const endpoint = endpointOf(options.baseUrl);
  const origin = endpoint === null ? undefined : new URL(options.baseUrl).origin;
  return async (rawUrl, init) => {
    let url: URL;
    try { url = new URL(rawUrl); } catch { throw new SafeFetchError('bad-url'); }
    if (endpoint === null || origin === undefined || url.origin !== origin) throw new SafeFetchError('bad-url');
    const fetcher = createFetcher({
      allowedPorts: [endpoint.port],
      isAddressAllowed: addressPolicy(endpoint.host, options.confirmedHost?.()),
      denyLocalNames: false, // `localhost`, `*.local` and single-label names are fine: the resolved addresses are what is checked
    });
    try {
      const result = await fetcher(url.href, {
        method: 'POST',
        body: Buffer.from(init.body, 'utf8'),
        headers: init.headers,
        redirects: 'refuse',
        signal: init.signal,
        maxBytes: options.maxBytes ?? PINNED_MAX_BYTES,
        timeoutMs: options.timeoutMs ?? PINNED_TIMEOUT_MS,
        ...(options.resolveAll === undefined ? {} : { resolveAll: options.resolveAll }),
      });
      return { status: result.status, headers: { get: (name) => (name.toLowerCase() === 'content-type' ? result.contentType : null) }, text: () => Promise.resolve(result.body.toString('utf8')) };
    } catch (error) {
      if (error instanceof SafeFetchError && error.reason === 'aborted') throw Object.assign(new Error(error.message), { name: 'AbortError' });
      if (error instanceof SafeFetchError && error.reason === 'timeout') throw Object.assign(new Error(error.message), { name: 'TimeoutError' });
      throw error;
    }
  };
}

import { createAnthropicProvider, createLocalOpenAiProvider } from '@dude-devtools/savesphere-ai';
import type { FetchLike, KeyReader, Provider } from '@dude-devtools/savesphere-ai';
import type { ResolveAll } from '../../net/safe-fetch/fetcher-core.js';
import { createAllowlistedFetch } from './egress.js';
import type { BaseFetch } from './egress.js';
import type { AiProviderConfig } from './ai-settings.js';
import { createPinnedFetch } from './pinned-fetch.js';

export interface AdapterDeps {
  /** The one reader of a provider's key (`ai.keyReader`). */
  keyReader: (providerId: string) => KeyReader;
  /** The configured provider as stored NOW (so a host confirmation change applies at once); undefined once it was removed. */
  configOf: (providerId: string) => AiProviderConfig | undefined;
  /** The base `fetch` under the egress allowlist (a spec passes a recorded-fixture fake); default the platform `fetch`. */
  baseFetch?: BaseFetch;
  /** Replaces the system resolver of the pinned fetch (specs). */
  resolveAll?: ResolveAll;
}

/**
 * Builds the adapter for a configured provider (Milestone 1026): `anthropic` over the allowlisted `fetch` (only `api.anthropic.com:443`), `local-openai` over the address-pinned fetch bound to the
 * provider's own base URL. Both read their key through `keyReader(id)` per call. A provider kind this build does not know cannot be configured (the settings validate it), so there is no default arm.
 */
export function buildAdapter(config: AiProviderConfig, deps: AdapterDeps): Provider {
  if (config.kind === 'anthropic') {
    return createAnthropicProvider({ id: config.id, keyReader: deps.keyReader(config.id), fetch: createAllowlistedFetch(deps.baseFetch === undefined ? {} : { fetch: deps.baseFetch }), models: config.models });
  }
  const transport: FetchLike = createPinnedFetch({
    baseUrl: config.baseUrl as string,
    confirmedHost: () => deps.configOf(config.id)?.confirmedHost,
    ...(deps.resolveAll === undefined ? {} : { resolveAll: deps.resolveAll }),
  });
  return createLocalOpenAiProvider({ id: config.id, baseUrl: config.baseUrl as string, models: config.models, transport, keyReader: deps.keyReader(config.id) });
}

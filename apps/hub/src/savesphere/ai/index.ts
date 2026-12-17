import { AI_TASKS, createBroker, disclosureFor, monthKey } from '@dude-devtools/savesphere-ai';
import type { AiTask, Broker, ClockPort, KeyReader, Provider } from '@dude-devtools/savesphere-ai';
import type { SaveSphereAiDisclosureResponse, SaveSphereAiProvider, SaveSphereAiUsageResponse } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import type { ResolveAll } from '../../net/safe-fetch/fetcher-core.js';
import { SaveSphereError } from '../context.js';
import { buildAdapter } from './adapters.js';
import type { BaseFetch } from './egress.js';
import { assessEndpoint } from './local-endpoint-guard.js';
import type { EndpointAssessment } from './local-endpoint-guard.js';
import type { SaveSphereActor } from '../context.js';
import { createAiAuditPort } from './ai-audit.js';
import type { AiAudit } from './ai-audit.js';
import { createAiLedger } from './ai-ledger.js';
import type { AiLedger } from './ai-ledger.js';
import { PROVIDER_ID_PATTERN, createAiSettingsPort, createAiSettingsService } from './ai-settings.js';
import type { AiProviderConfig, AiSettingsService } from './ai-settings.js';
import { createItemGuard } from './item-guard.js';

export { createContextAudit } from './ai-audit.js';
export type { AiAudit } from './ai-audit.js';
export { createAiLedger } from './ai-ledger.js';
export type { AiLedger } from './ai-ledger.js';
export { AI_EGRESS_ALLOWLIST, createAllowlistedFetch } from './egress.js';
export { AI_ENDPOINT_CONFIRM_ACTION, assessEndpoint, classifyLocalAddress, endpointDigest } from './local-endpoint-guard.js';
export type { EndpointAssessment } from './local-endpoint-guard.js';
export { createPinnedFetch } from './pinned-fetch.js';
export { AI_SETTINGS_ROW, createAiSettingsService, egressOfKind, readAiSettings } from './ai-settings.js';
export type { AiProviderConfig, AiSettingsService, StoredAiSettings } from './ai-settings.js';

/**
 * The key store as the AI layer sees it (structural: `secrets/ai-provider-keys.ts` implements it, and `run` passes that adapter in, so `savesphere/` and `server/` never import the secret store). A key is never
 * returned by anything the routes can reach.
 */
export interface AiKeySecrets {
  has(providerId: string): boolean;
  get(providerId: string): string | null;
  put(providerId: string, key: string): void;
  delete(providerId: string): boolean;
}

/** What a route may do with a key: set, clear, and ask whether one is present. There is deliberately no read. */
export interface HubAiKeys {
  has(providerId: string): boolean;
  /** Stores the key for a CONFIGURED provider (404 otherwise). Audit `savesphere.ai-key-set` (the provider id only). */
  set(providerId: string, key: string, actor: SaveSphereActor): void;
  /** Clears it. Returns whether one was stored. Audit `savesphere.ai-key-cleared` when it was. */
  clear(providerId: string, actor: SaveSphereActor): boolean;
}

/** The registry of provider ADAPTERS in this build (Milestone 1026 registers the real ones). The broker reads it on every call. */
export interface AiProviderRegistry {
  /** Adds or replaces the adapter for `provider.id`. The adapter was built with `ai.keyReader(id)` if it needs a key. */
  register(provider: Provider): void;
  unregister(id: string): boolean;
  has(id: string): boolean;
  list(): readonly Provider[];
}

export interface HubAiOptions {
  db: Db;
  secrets: AiKeySecrets;
  audit: AiAudit;
  now?: () => number;
  /** Timers for the broker (a spec passes a fake clock); the default is real timers over `now`. */
  clock?: ClockPort;
  /** The base `fetch` under the egress allowlist of the Anthropic adapter (a spec passes a recorded-fixture fake); default the platform `fetch`. */
  fetch?: BaseFetch;
  /** Replaces the system resolver for the local endpoint checks and the pinned fetch (specs). */
  resolveAll?: ResolveAll;
}

export interface HubAi {
  settings: AiSettingsService;
  ledger: AiLedger;
  /** The only path to a provider (PD-252). With no adapter registered every call fails `no-provider` (or `task-disabled` while the task is off). */
  broker: Broker;
  providers: AiProviderRegistry;
  keys: HubAiKeys;
  /**
   * A `KeyReader` for a provider adapter (Milestone 1026): `registerProvider(createXAdapter({ keyReader: ai.keyReader('anthropic'), ... }))`. The ONLY way to read a key; it reads the secret store on every call
   * (so a key set or cleared by the owner applies at once) and resolves undefined when none is stored. Route handlers must never call it.
   */
  keyReader(providerId: string): KeyReader;
  /** The UTC `YYYY-MM` month the spend cap is summed over now (the AI layer's own clock). */
  month(): string;
  usage(): SaveSphereAiUsageResponse;
  disclosure(): SaveSphereAiDisclosureResponse;
  /** The providers as configured, with presence-only key status (what `GET /ai/settings` shows). */
  providerViews(): SaveSphereAiProvider[];
  /**
   * Builds the adapter for a CONFIGURED provider (`anthropic` over the egress allowlist, `local-openai` over the address-pinned fetch) and registers it (Milestone 1026). `createHubAi` does it for every
   * saved provider at start; the add-provider route does it for a new one; removal unregisters (`providers.unregister`). Jobs never call it: they use `broker`.
   */
  activate(provider: AiProviderConfig): void;
  /** The local endpoint check for a base URL: LAN, needs the owner's named-host confirmation, or refused (never allowed: forbidden and metadata addresses). */
  endpoints: { assess(baseUrl: string): Promise<EndpointAssessment> };
}

/**
 * The Hub's AI foundation (32-SS5, Milestone 1025; PD-252, PD-253, PD-263, PD-264): the settings (everything off, cap 0), the SQLite ledger and disclosure log, the item guards over the vault and never-cloud flag, the
 * audit port, the key store and the BROKER of `@dude-devtools/savesphere-ai`. No real provider is registered here: SaveSphere works with none, every call then failing with the closed `no-provider` code.
 * `run` builds ONE instance over `savesphere.db`, the audit sink of the notes context and the machine-bound key store, and hands it to the routes (and, from Milestone 1026, to the adapters and the AI jobs).
 */
export function createHubAi(options: HubAiOptions): HubAi {
  const { db, secrets, audit } = options;
  const now = options.now ?? Date.now;
  const registry = new Map<string, Provider>();
  const providers: AiProviderRegistry = {
    register(provider) {
      if (!PROVIDER_ID_PATTERN.test(provider.id)) throw new Error('The AI provider id is not valid.');
      registry.set(provider.id, provider);
    },
    unregister: (id) => registry.delete(id),
    has: (id) => registry.has(id),
    list: () => [...registry.values()],
  };

  const settings = createAiSettingsService({
    db, now, audit,
    keyPresent: (id) => { try { return secrets.has(id); } catch { return false; } },
    clearKey: (id) => { try { return secrets.delete(id); } catch { return false; } },
    adapterReady: (id) => registry.has(id),
  });

  const ledger = createAiLedger(db);
  const clock: ClockPort = options.clock ?? { now, setTimeout: (callback, ms) => setTimeout(callback, ms), clearTimeout: (handle) => { clearTimeout(handle as ReturnType<typeof setTimeout>); } };
  const broker = createBroker({
    providers: () => providers.list(),
    settings: createAiSettingsPort(db),
    guards: createItemGuard(db),
    ledger,
    audit: createAiAuditPort(audit),
    clock,
  });

  const keyReader = (providerId: string): KeyReader => () => Promise.resolve(secrets.get(providerId) ?? undefined);
  const activate = (config: AiProviderConfig): void => {
    providers.register(buildAdapter(config, { keyReader, configOf: (id) => settings.get().providers.find((p) => p.id === id), ...(options.fetch === undefined ? {} : { baseFetch: options.fetch }), ...(options.resolveAll === undefined ? {} : { resolveAll: options.resolveAll }) }));
  };
  // Re-register the saved providers on start: the registry is in memory, the configuration is in savesphere.db.
  for (const saved of settings.get().providers) {
    try { activate(saved); } catch { /* a provider that cannot be built stays unregistered and reports no provider */ }
  }

  const keys: HubAiKeys = {
    has: (id) => { try { return secrets.has(id); } catch { return false; } },
    set(providerId, key, actor) {
      if (!settings.get().providers.some((p) => p.id === providerId)) throw new SaveSphereError('not-found', 'That AI provider does not exist.');
      try { secrets.put(providerId, key); } catch { throw new SaveSphereError('invalid', 'The key could not be stored: it is not a valid provider key.'); }
      audit.emit('savesphere.ai-key-set', { providerId }, actor);
    },
    clear(providerId, actor) {
      if (!settings.get().providers.some((p) => p.id === providerId)) throw new SaveSphereError('not-found', 'That AI provider does not exist.');
      let had = false;
      try { had = secrets.delete(providerId); } catch { /* an unreadable map: nothing to clear */ }
      if (had) audit.emit('savesphere.ai-key-cleared', { providerId }, actor);
      return had;
    },
  };

  return {
    settings, ledger, broker, providers, keys,
    keyReader,
    activate,
    endpoints: { assess: (baseUrl) => assessEndpoint(baseUrl, options.resolveAll) },
    month: () => monthKey(now()),
    usage() {
      const month = monthKey(now());
      const cap = settings.get().monthlyCapMicroUsd;
      const groups = ledger.usage(month);
      const spent = groups.reduce((sum, g) => sum + g.costMicroUsd, 0);
      return { month, monthlyCapMicroUsd: cap, spentMicroUsd: spent, remainingMicroUsd: Math.max(0, cap - spent), groups, disclosures: ledger.disclosureOutcomes(month) };
    },
    disclosure: () => ({ tasks: AI_TASKS.map((task: AiTask) => ({ task, local: disclosureFor(task, 'local'), cloud: disclosureFor(task, 'cloud') })) }),
    providerViews: () => settings.view().providers,
  };
}

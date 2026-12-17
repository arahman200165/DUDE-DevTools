import type { HubPaths } from '../config/data-dir.js';
import { createSecretStore } from './secret-store.js';
import type { SecretStore, SecretStoreOptions } from './secret-store.js';

/**
 * The AI provider API keys as the AI layer sees them (32-SS5, Milestone 1025, PD-252, PD-253). Like the mail connectors, ONE purpose, `savesphere.ai.providerKeys`, holds a JSON map keyed by provider id:
 * `{ "v": 1, "keys": { "<provider id>": "<key>" } }`. The whole map is one protected blob (DPAPI LocalMachine on Windows, a mode-0600 file elsewhere), never in `savesphere.db`, a backup, a diagnostics report, the
 * audit log, a queue payload, a log line, an answer or an error. A key is WRITE-ONLY for the owner: `put` and `delete` exist on the routes, `has` reports presence only; `get` is for the server-side `KeyReader` a
 * provider adapter is built with and is never reachable from a request handler's answer. A restore onto another machine finds the map missing and every provider says it needs its key again.
 *
 * `auth/` and `server/` never import the secret store (`secrets.spec.ts` keeps that boundary); `run` builds this adapter and hands it structurally to `createHubAi`. Values are never logged or returned by `has`.
 */
export const AI_PROVIDER_KEYS_PURPOSE = 'savesphere.ai.providerKeys' as const;

export interface AiProviderKeys {
  /** Presence only. */
  has(providerId: string): boolean;
  /** The key, or null; throws a value-free error when the stored map is unreadable. Only a provider adapter's `KeyReader` calls this. */
  get(providerId: string): string | null;
  put(providerId: string, key: string): void;
  /** True when an entry was removed; the purpose itself is deleted when the last entry goes. */
  delete(providerId: string): boolean;
}

const unreadable = (): Error => new Error('The stored AI provider keys are unreadable or corrupt; enter the key again.');
/** A provider key: printable text without control characters (provider keys are ASCII tokens; at most 512 characters). */
export const AI_KEY_PATTERN = /^[^\x00-\x1f\x7f]{8,512}$/u;
/** A provider id: lower-case letters, digits, hyphen and underscore. */
export const AI_PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/u;

export function createAiProviderKeys(store: Pick<SecretStore, 'get' | 'put' | 'delete' | 'status'>): AiProviderKeys {
  const readMap = (): Record<string, string> => {
    let raw: Buffer | null;
    try { raw = store.get(AI_PROVIDER_KEYS_PURPOSE); } catch { throw unreadable(); }
    if (raw === null) return {};
    try {
      const parsed = JSON.parse(raw.toString('utf8')) as { v?: unknown; keys?: unknown };
      if (parsed.v !== 1 || typeof parsed.keys !== 'object' || parsed.keys === null || Array.isArray(parsed.keys)) throw unreadable();
      const out: Record<string, string> = {};
      for (const [id, value] of Object.entries(parsed.keys as Record<string, unknown>)) {
        if (!AI_PROVIDER_ID_PATTERN.test(id) || typeof value !== 'string' || !AI_KEY_PATTERN.test(value)) throw unreadable();
        out[id] = value;
      }
      return out;
    } catch {
      throw unreadable();
    } finally {
      raw.fill(0);
    }
  };
  const writeMap = (map: Record<string, string>): void => {
    if (Object.keys(map).length === 0) { store.delete(AI_PROVIDER_KEYS_PURPOSE); return; }
    store.put(AI_PROVIDER_KEYS_PURPOSE, JSON.stringify({ v: 1, keys: map }));
  };
  const has = (id: string): boolean => store.status()[AI_PROVIDER_KEYS_PURPOSE].present && Object.prototype.hasOwnProperty.call(readMap(), id);
  return {
    has,
    get: (id) => readMap()[id] ?? null,
    put(id, key) {
      if (!AI_PROVIDER_ID_PATTERN.test(id)) throw new Error('The AI provider id is not valid.');
      if (!AI_KEY_PATTERN.test(key)) throw new Error('The AI provider key is not valid.');
      const map = readMap();
      map[id] = key;
      writeMap(map);
    },
    delete(id) {
      const map = readMap();
      if (!Object.prototype.hasOwnProperty.call(map, id)) return false;
      delete map[id];
      writeMap(map);
      return true;
    },
  };
}

/** The production adapter under `<configDir>/secrets/` (DPAPI on Windows, the 0600 file fallback elsewhere). */
export function defaultAiProviderKeys(paths: Pick<HubPaths, 'secretsDir'>, options: Omit<SecretStoreOptions, 'secretsDir'> = {}): AiProviderKeys {
  return createAiProviderKeys(createSecretStore({ secretsDir: paths.secretsDir, ...options }));
}

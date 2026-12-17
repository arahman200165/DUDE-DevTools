import { describe, expect, it } from 'vitest';
import type { TSchema } from 'typebox';
import { Value } from 'typebox/value';
import { HUB_AUDIT_EVENTS } from './audit.js';
import {
  HUB_SAVESPHERE_AI_CAP_PATH, HUB_SAVESPHERE_AI_DISCLOSURE_PATH, HUB_SAVESPHERE_AI_LEDGER_PATH, HUB_SAVESPHERE_AI_PROVIDERS_PATH, HUB_SAVESPHERE_AI_SETTINGS_PATH, HUB_SAVESPHERE_AI_USAGE_PATH,
  SAVESPHERE_AI_TASKS, SaveSphereAiCapRequest, SaveSphereAiKeyRequest, SaveSphereAiKeyResponse, SaveSphereAiLedgerQuery, SaveSphereAiProvider, SaveSphereAiProviderCreate, SaveSphereAiSettings,
  SaveSphereAiSettingsUpdate, saveSphereAiProviderKeyPath, saveSphereAiProviderPath,
} from './savesphere-ai-routes.schema.js';

const ok = (schema: TSchema, value: unknown): boolean => Value.Check(schema, value);
const off = { enabled: false };

describe('SaveSphere AI routes contract (Milestone 1025)', () => {
  it('builds the paths and holds the closed AI audit events', () => {
    expect(HUB_SAVESPHERE_AI_SETTINGS_PATH).toBe('/api/v1/savesphere/ai/settings');
    expect(HUB_SAVESPHERE_AI_PROVIDERS_PATH).toBe('/api/v1/savesphere/ai/providers');
    expect(HUB_SAVESPHERE_AI_CAP_PATH).toBe('/api/v1/savesphere/ai/cap');
    expect(HUB_SAVESPHERE_AI_LEDGER_PATH).toBe('/api/v1/savesphere/ai/ledger');
    expect(HUB_SAVESPHERE_AI_USAGE_PATH).toBe('/api/v1/savesphere/ai/usage');
    expect(HUB_SAVESPHERE_AI_DISCLOSURE_PATH).toBe('/api/v1/savesphere/ai/disclosure');
    expect(saveSphereAiProviderPath('a b')).toBe('/api/v1/savesphere/ai/providers/a%20b');
    expect(saveSphereAiProviderKeyPath('p1')).toBe('/api/v1/savesphere/ai/providers/p1/key');
    for (const event of ['ai-task-enabled', 'ai-task-disabled', 'ai-provider-added', 'ai-provider-removed', 'ai-provider-failed', 'ai-key-set', 'ai-key-cleared', 'ai-call', 'ai-spend-cap-set', 'ai-spend-cap-exceeded']) {
      expect(HUB_AUDIT_EVENTS).toContain(`savesphere.${event}`);
    }
  });

  it('settings carry all seven tasks, providers without a key, a bounded threshold and warnings', () => {
    const tasks = Object.fromEntries(SAVESPHERE_AI_TASKS.map((task) => [task, off]));
    const base = { tasks, providers: [], monthlyCapMicroUsd: 0, autoApplyThreshold: 0.85, paused: false, warnings: [] };
    expect(ok(SaveSphereAiSettings, base)).toBe(true);
    expect(ok(SaveSphereAiSettings, { ...base, autoApplyThreshold: 0.4 })).toBe(false);
    expect(ok(SaveSphereAiSettings, { ...base, monthlyCapMicroUsd: 1.5 })).toBe(false);
    expect(ok(SaveSphereAiSettings, { ...base, tasks: { ...tasks, copilot: undefined } })).toBe(false);
    const provider = { id: 'anthropic', kind: 'anthropic', label: 'Anthropic', models: ['m1'], egress: 'cloud', keyPresent: true, adapterReady: false };
    expect(ok(SaveSphereAiProvider, provider)).toBe(true);
    expect(ok(SaveSphereAiProvider, { ...provider, key: 'sk-secret' })).toBe(false); // a key is never part of a provider
  });

  it('validates the updates: at least one field, known tasks, a threshold range, a provider id pattern', () => {
    expect(ok(SaveSphereAiSettingsUpdate, {})).toBe(false);
    expect(ok(SaveSphereAiSettingsUpdate, { paused: true })).toBe(true);
    expect(ok(SaveSphereAiSettingsUpdate, { tasks: { summaries: { enabled: true, providerId: 'p1', model: null } }, autoApplyThreshold: 0.99 })).toBe(true);
    expect(ok(SaveSphereAiSettingsUpdate, { tasks: { nonsense: { enabled: true } } })).toBe(false);
    expect(ok(SaveSphereAiSettingsUpdate, { tasks: { summaries: {} } })).toBe(false);
    expect(ok(SaveSphereAiSettingsUpdate, { autoApplyThreshold: 1 })).toBe(false);
    expect(ok(SaveSphereAiProviderCreate, { id: 'Bad Id', kind: 'anthropic', label: 'x', models: ['m'] })).toBe(false);
    expect(ok(SaveSphereAiProviderCreate, { id: 'lan', kind: 'local-openai', label: 'LAN', baseUrl: 'http://127.0.0.1:11434', models: ['llama'] })).toBe(true);
    expect(ok(SaveSphereAiProviderCreate, { id: 'lan', kind: 'local-openai', label: 'LAN', models: [] })).toBe(false);
    expect(ok(SaveSphereAiProviderCreate, { id: 'lan', kind: 'other', label: 'LAN', models: ['a'] })).toBe(false);
  });

  it('keys are write-only: the request holds the key, the response only presence', () => {
    expect(ok(SaveSphereAiKeyRequest, { key: 'sk-12345678' })).toBe(true);
    expect(ok(SaveSphereAiKeyRequest, { key: 'short' })).toBe(false);
    expect(ok(SaveSphereAiKeyResponse, { providerId: 'p1', keyPresent: true })).toBe(true);
    expect(ok(SaveSphereAiKeyResponse, { providerId: 'p1', keyPresent: true, key: 'x' })).toBe(false);
  });

  it('bounds the cap and the ledger query', () => {
    expect(ok(SaveSphereAiCapRequest, { monthlyCapMicroUsd: 0 })).toBe(true);
    expect(ok(SaveSphereAiCapRequest, { monthlyCapMicroUsd: -1 })).toBe(false);
    expect(ok(SaveSphereAiCapRequest, { monthlyCapMicroUsd: 1_000_000_000_001 })).toBe(false);
    expect(ok(SaveSphereAiLedgerQuery, { month: '2026-12', limit: 50 })).toBe(true);
    expect(ok(SaveSphereAiLedgerQuery, { month: '2026-13' })).toBe(false);
    expect(ok(SaveSphereAiLedgerQuery, { limit: 501 })).toBe(false);
  });
});

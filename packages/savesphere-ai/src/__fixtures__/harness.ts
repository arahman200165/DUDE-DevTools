import { createBroker } from '../broker.js';
import type { BrokerDeps } from '../broker-types.js';
import { monthKey } from '../cost.js';
import { createFakeClock } from '../fake-clock.js';
import { createFakeProvider, type FakeProvider, type FakeProviderOptions } from '../fake-provider.js';
import type { AiAuditEvent, AiAuditPayload, AiTaskSetting, DisclosureRecord, LedgerRow } from '../ports.js';
import type { AiTask } from '../slots.js';

export const SENTINEL = 'SENTINEL-content-9f3a';
export const KEY_SENTINEL = 'sk-key-SENTINEL-77c1';

export interface HarnessOptions {
  provider?: FakeProviderOptions;
  capMicroUsd?: number;
  setting?: Partial<AiTaskSetting> | null;
  vault?: Set<string>;
  neverCloud?: Set<string>;
  maxConcurrent?: BrokerDeps['maxConcurrent'];
  breaker?: BrokerDeps['breaker'];
  paused?: boolean;
}

/** An in-memory ledger store, settings, guards and audit around the real broker. */
export function createHarness(options: HarnessOptions = {}) {
  const clock = createFakeClock();
  const provider: FakeProvider = createFakeProvider({ keyReader: async () => KEY_SENTINEL, ...options.provider });
  const disclosures: DisclosureRecord[] = [];
  const ledgerRows: LedgerRow[] = [];
  const audits: Array<{ event: AiAuditEvent; payload: AiAuditPayload }> = [];
  const state = { cap: options.capMicroUsd ?? 0, paused: options.paused ?? false };
  const taskSetting = (task: AiTask): AiTaskSetting =>
    options.setting === null ? { enabled: false } : { enabled: true, providerId: provider.id, ...options.setting };
  const broker = createBroker({
    providers: [provider],
    clock,
    maxConcurrent: options.maxConcurrent,
    breaker: options.breaker,
    settings: { task: async (task) => taskSetting(task), monthlyCapMicroUsd: async () => state.cap, paused: async () => state.paused },
    guards: {
      isVault: async (ids) => ids.some((id) => options.vault?.has(id)),
      neverCloud: async (ids) => ids.some((id) => options.neverCloud?.has(id)),
    },
    ledger: {
      record: async (disclosure, ledger) => {
        disclosures.push(disclosure);
        if (ledger) ledgerRows.push(ledger);
      },
      monthToDateMicroUsd: async (month) => ledgerRows.filter((row) => monthKey(row.at) === month).reduce((sum, row) => sum + row.costMicroUsd, 0),
    },
    audit: { emit: (event, payload) => void audits.push({ event, payload }) },
  });
  return { broker, clock, provider, disclosures, ledgerRows, audits, state };
}

/** Let pending promise continuations run (the fake clock fires timers synchronously). */
export async function flush(times = 20): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
}

export const chatInput = (content = 'hello') => ({ messages: [{ role: 'user' as const, content }] });
export const ctx = (task: AiTask = 'copilot', itemIds: string[] = ['i1']) => ({ task, itemIds });

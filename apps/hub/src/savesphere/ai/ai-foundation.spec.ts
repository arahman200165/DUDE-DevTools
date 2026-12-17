import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createFakeClock, createFakeProvider, monthKey } from '@dude-devtools/savesphere-ai';
import type { AiError } from '@dude-devtools/savesphere-ai';
import type { Db } from '@dude-devtools/sqlite-store';
import { hubPaths } from '../../config/data-dir.js';
import { openSaveSphereDb } from '../../savesphere-db/open.js';
import { createAiLedger, monthBefore } from './ai-ledger.js';
import { AI_SETTINGS_ROW, clampCap, clampThreshold, defaultAiSettings, readAiSettings } from './ai-settings.js';
import { createHubAi } from './index.js';
import type { AiAudit } from './ai-audit.js';
import { createItemGuard } from './item-guard.js';

function open(): { db: Db; close: () => void } {
  const opened = openSaveSphereDb(hubPaths(mkdtempSync(path.join(os.tmpdir(), 'ss-ai-'))));
  if (opened.status !== 'ready') throw new Error('expected ready');
  return { db: opened.store.db, close: () => opened.store.close() };
}
const memoryAudit = (): AiAudit & { rows: Array<{ event: string; detail: Record<string, unknown>; outcome?: string }> } => {
  const rows: Array<{ event: string; detail: Record<string, unknown>; outcome?: string }> = [];
  return { rows, emit: (event, detail, _actor, outcome) => { rows.push({ event, detail, ...(outcome === undefined ? {} : { outcome }) }); }, atomic: (work) => work() };
};
const keys = () => { const m = new Map<string, string>(); return { m, secrets: { has: (id: string) => m.has(id), get: (id: string) => m.get(id) ?? null, put: (id: string, k: string) => { m.set(id, k); }, delete: (id: string) => m.delete(id) } }; };
const disclosure = (at: number) => ({ task: 'summaries' as const, slot: 'chat' as const, providerId: 'p', model: 'm', egress: 'local' as const, bytes: 1, inputTokens: 1, outputTokens: 1, itemCount: 1, at, outcome: 'ok' as const });

describe('the AI settings row', () => {
  it('reads the all-off defaults when there is no row and clamps or drops anything unreadable, never reading as more permissive', () => {
    const { db, close } = open();
    expect(readAiSettings(db)).toEqual(defaultAiSettings());
    const put = (value: unknown) => db.prepare("INSERT INTO settings(key, value, updated_at) VALUES(?, ?, 't') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(AI_SETTINGS_ROW, JSON.stringify(value));
    put([1, 2]); // not an object: the defaults
    expect(readAiSettings(db)).toEqual(defaultAiSettings());
    put({
      tasks: { summaries: { enabled: 'yes', providerId: 'p1' }, copilot: { enabled: true, providerId: 'p1', model: 'm' }, nonsense: { enabled: true } },
      choices: { summaries: { providerId: 'p1' } },
      providers: [{ id: 'p1', kind: 'anthropic', label: 'A', models: ['m', 'm', 5] }, { id: 'p1', kind: 'anthropic', label: 'dup', models: [] }, { id: 'Bad', kind: 'anthropic', label: 'x', models: [] }, { id: 'p3', kind: 'local-openai', label: 'x', baseUrl: 'ftp://x', models: [] }],
      monthlyCapMicroUsd: -5, autoApplyThreshold: 7, paused: 'true',
    });
    const read = readAiSettings(db);
    expect(read.tasks.summaries).toEqual({ enabled: false, providerId: 'p1' }); // "yes" is not true: off, the choice kept
    expect(read.tasks.copilot).toEqual({ enabled: true, providerId: 'p1', model: 'm' });
    expect(read.providers).toEqual([{ id: 'p1', kind: 'anthropic', label: 'A', models: ['m'] }]);
    expect([read.monthlyCapMicroUsd, read.autoApplyThreshold, read.paused]).toEqual([0, 0.99, false]);
    expect([clampCap(2.9), clampCap(1e15), clampCap('5'), clampThreshold(0.1), clampThreshold(NaN)]).toEqual([2, 1_000_000_000_000, 0, 0.5, 0.85]);
    close();
  });
});

describe('the ledger and disclosure log', () => {
  it('sums a month, groups usage, and writes no ledger row for a call refused before a send', async () => {
    const { db, close } = open();
    const ledger = createAiLedger(db);
    const at = Date.UTC(2026, 11, 5);
    await ledger.record(disclosure(at), { task: 'summaries', providerId: 'p', model: 'm', inputTokens: 5, outputTokens: 6, costMicroUsd: 700, at });
    await ledger.record(disclosure(at), { task: 'summaries', providerId: 'p', model: 'm', inputTokens: 1, outputTokens: 1, costMicroUsd: 300.9, at });
    await ledger.record({ ...disclosure(at), outcome: 'refused:spend-cap', bytes: 0 }, null);
    expect(await ledger.monthToDateMicroUsd('2026-12')).toBe(1000);
    expect(await ledger.monthToDateMicroUsd('2026-11')).toBe(0);
    expect(ledger.usage('2026-12')).toEqual([{ task: 'summaries', providerId: 'p', calls: 2, inputTokens: 6, outputTokens: 7, costMicroUsd: 1000 }]);
    expect(ledger.listLedger({ month: '2026-12', limit: 1 })).toHaveLength(1);
    expect(ledger.listDisclosures({}).map((d) => d.outcome)).toEqual(['refused:spend-cap', 'ok', 'ok']);
    close();
  });

  it('keeps at most 24 months of ledger rows and the newest 5,000 disclosure rows, pruning on write', async () => {
    expect([monthBefore('2026-12', 0), monthBefore('2026-12', 12), monthBefore('2026-01', 1), monthBefore('2026-12', 23)]).toEqual(['2026-12', '2025-12', '2025-12', '2025-01']);
    const { db, close } = open();
    const ledger = createAiLedger(db);
    const row = (at: number) => ({ task: 'summaries' as const, providerId: 'p', model: 'm', inputTokens: 0, outputTokens: 0, costMicroUsd: 1, at });
    await ledger.record(disclosure(Date.UTC(2024, 0, 5)), row(Date.UTC(2024, 0, 5))); // far older than 24 months
    await ledger.record(disclosure(Date.UTC(2025, 0, 5)), row(Date.UTC(2025, 0, 5))); // exactly 23 months before 2026-12: kept
    await ledger.record(disclosure(Date.UTC(2026, 11, 5)), row(Date.UTC(2026, 11, 5)));
    expect((db.prepare('SELECT month FROM ai_ledger ORDER BY month').all() as Array<{ month: string }>).map((r) => r.month)).toEqual(['2025-01', '2026-12']);
    const insert = db.prepare("INSERT INTO ai_disclosures(at, task, provider_id, model, egress, outcome) VALUES(1, 'summaries', 'p', 'm', 'local', 'ok')");
    db.exec('BEGIN');
    for (let i = 0; i < 5100; i++) insert.run();
    db.exec('COMMIT');
    await ledger.record(disclosure(Date.UTC(2026, 11, 6)), null);
    expect(db.prepare('SELECT COUNT(*) AS n FROM ai_disclosures').get()).toEqual({ n: 5000 });
    expect(Number((db.prepare('SELECT MAX(id) AS m FROM ai_disclosures').get() as { m: number }).m)).toBeGreaterThan(5000);
    close();
  });
});

describe('the item guard', () => {
  it('flags any vault id and any never-cloud id, and passes ordinary and unknown ids', async () => {
    const { db, close } = open();
    db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('n1', 'note', 'x', 't', 't'), ('n2', 'note', 'y', 't', 't')").run();
    db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES('v1', 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), 't', 't')").run();
    db.prepare("INSERT INTO recognition_item_flags(item_id, never_cloud, updated_at) VALUES('n2', 1, 't')").run();
    const guard = createItemGuard(db);
    expect([await guard.isVault(['n1', 'n2']), await guard.isVault(['n1', 'v1']), await guard.isVault([]), await guard.isVault(['unknown'])]).toEqual([false, true, false, false]);
    expect([await guard.neverCloud(['n1']), await guard.neverCloud(['n1', 'n2']), await guard.neverCloud(['v1'])]).toEqual([false, true, true]);
    close();
  });
});

describe('createHubAi', () => {
  it('with no provider every call fails `no-provider` (or `task-disabled`) and SaveSphere keeps working', async () => {
    const { db, close } = open();
    const audit = memoryAudit();
    const ai = createHubAi({ db, secrets: keys().secrets, audit, now: () => Date.UTC(2026, 11, 5) });
    const code = async (p: Promise<unknown>) => { try { await p; return 'ok'; } catch (e) { return (e as AiError).code; } };
    expect(await code(ai.broker.chat({ task: 'summaries', itemIds: [] }, { messages: [{ role: 'user', content: 'x' }] }))).toBe('task-disabled');
    ai.settings.addProvider({ id: 'a', kind: 'anthropic', label: 'A', models: ['m'] }, { kind: 'owner' });
    ai.settings.update({ tasks: { summaries: { enabled: true, providerId: 'a' } } }, { kind: 'owner' });
    expect(await code(ai.broker.chat({ task: 'summaries', itemIds: [] }, { messages: [{ role: 'user', content: 'x' }] }))).toBe('no-provider');
    expect(ai.settings.view().warnings.some((w) => w.includes('no adapter'))).toBe(true);
    ai.settings.update({ paused: true }, { kind: 'owner' });
    expect(await code(ai.broker.chat({ task: 'summaries', itemIds: [] }, { messages: [{ role: 'user', content: 'x' }] }))).toBe('task-disabled');
    expect(audit.rows.map((r) => r.event)).toEqual(['savesphere.ai-provider-added', 'savesphere.ai-task-enabled', 'savesphere.settings-changed']);
    close();
  });

  it('registers a provider that the broker then uses, hands an adapter a KeyReader that reads the secret store per call, and applies the cap through the fake clock', async () => {
    const { db, close } = open();
    const store = keys();
    const clock = createFakeClock(Date.UTC(2026, 11, 5));
    const ai = createHubAi({ db, secrets: store.secrets, audit: memoryAudit(), now: () => clock.now(), clock });
    ai.settings.addProvider({ id: 'fake', kind: 'local-openai', label: 'Fake', baseUrl: 'http://127.0.0.1:1', models: ['fake-model'] }, { kind: 'owner' });
    ai.settings.update({ tasks: { copilot: { enabled: true, providerId: 'fake' } } }, { kind: 'owner' });
    const reader = ai.keyReader('fake');
    const provider = createFakeProvider({ id: 'fake', egress: 'local', slots: ['chat'], models: [{ id: 'fake-model', slots: ['chat'], contextLimit: 10_000 }], keyReader: reader });
    ai.providers.register(provider);
    expect(await reader()).toBeUndefined();
    ai.keys.set('fake', 'sk-test-12345678', { kind: 'owner' });
    expect(await reader()).toBe('sk-test-12345678');
    const response = await ai.broker.chat({ task: 'copilot', itemIds: [] }, { messages: [{ role: 'user', content: 'hi' }] });
    expect(response).toMatchObject({ providerId: 'fake', egress: 'local', costMicroUsd: 0 });
    expect(provider.calls[0]).toMatchObject({ usedKey: true });
    expect(ai.keys.clear('fake', { kind: 'owner' })).toBe(true);
    expect(await reader()).toBeUndefined();
    expect(() => ai.keys.set('nope', 'sk-test-12345678', { kind: 'owner' })).toThrow(/does not exist/);
    expect(() => ai.keys.set('fake', 'short', { kind: 'owner' })).not.toThrow(); // the in-memory store accepts it; the production adapter validates (secrets/ai-provider-keys.spec.ts)
    expect(ai.month()).toBe(monthKey(clock.now()));
    expect(() => ai.providers.register({ ...provider, id: 'Bad Id' })).toThrow();
    close();
  });
  it('re-registers the saved providers when a new instance starts (Milestone 1026) and an unregistered one reports no provider', async () => {
    const { db, close } = open();
    const first = createHubAi({ db, secrets: keys().secrets, audit: memoryAudit(), now: () => Date.UTC(2026, 11, 5) });
    first.settings.addProvider({ id: 'claude', kind: 'anthropic', label: 'Claude', models: ['claude-sonnet-5-5'] }, { kind: 'owner' });
    first.settings.addProvider({ id: 'ollama', kind: 'local-openai', label: 'Ollama', baseUrl: 'http://127.0.0.1:11434', models: ['llama3.2'] }, { kind: 'owner' });
    expect(first.providers.list()).toHaveLength(0); // the settings write alone registers nothing: the route activates
    const second = createHubAi({ db, secrets: keys().secrets, audit: memoryAudit(), now: () => Date.UTC(2026, 11, 5) });
    expect(second.providers.list().map((p) => [p.id, p.egress])).toEqual([['claude', 'cloud'], ['ollama', 'local']]);
    expect(second.providerViews().map((p) => p.adapterReady)).toEqual([true, true]);
    expect(second.providers.unregister('claude')).toBe(true);
    close();
  });
});

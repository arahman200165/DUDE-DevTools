import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { AI_TASKS, createFakeProvider } from '@dude-devtools/savesphere-ai';
import type { AiError } from '@dude-devtools/savesphere-ai';
import {
  SAVESPHERE_AI_TASKS, SaveSphereAiCapResponse, SaveSphereAiDisclosureResponse, SaveSphereAiKeyResponse, SaveSphereAiLedgerResponse, SaveSphereAiProvider, SaveSphereAiProviderRemoveResponse,
  SaveSphereAiSettings, SaveSphereAiUsageResponse,
} from '@dude-devtools/contracts/hub';
import { STEP_UP_WINDOW_MS } from '../auth/sessions.js';
import { listAudit } from '../security/audit.js';
import { B, reasonOf, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * The SaveSphere AI routes (32-SS5, Milestone 1025, PD-252, PD-253, PD-263, PD-264) against the real Hub over a real savesphere.db: credentials, the all-off defaults, validation, step-up, the write-only key (a sentinel key never
 * appears in a response, a stored audit row, a Hub audit event or a log line), the spend cap and the warnings, and the broker through the Hub's own wiring with the deterministic fake provider: no provider, a zero cap refusing a
 * cloud call, the vault and the never-send-to-cloud flag. The portable broker is specced in `packages/savesphere-ai`; the ledger and settings rules below the routes in `savesphere/ai/ai-foundation.spec.ts`.
 */
const SENTINEL = 'sk-ant-SENTINEL-KEY-do-not-leak-9f3a7c1e5b2d';
const logLines: string[] = [];
let t: StructureHub;
beforeAll(async () => { t = await startStructureHub({ ai: true, logLines }); });
afterAll(async () => { await t.close(); });

const AI = `${B}/ai`;
const count = (table: string): number => t.rows(`SELECT COUNT(*) AS n FROM ${table}`)[0].n as number;
const settingsRow = (): unknown => t.rows("SELECT value FROM settings WHERE key = 'ai'")[0];
const aiEvents = (event: string): any[] => listAudit(t.h.hub.hub.db, { limit: 200 }).filter((r) => r.event === event).map((r) => ({ ...r, detail: Object.fromEntries(Object.entries(r.detail as object).filter(([k]) => k !== 'outboxRef')) }));
const stored0Auto = (settings: { organizeAutoFields?: string[] }): string[] => settings.organizeAutoFields ?? [];
const PRICES = { 'fake-model': { inputMicroUsdPerMTok: 1_000_000, outputMicroUsdPerMTok: 2_000_000, perPageMicroUsd: 1_000 } };
const MODEL = { id: 'fake-model', slots: ['chat', 'vision', 'handwriting'] as const, contextLimit: 100_000 };
const callCtx = (task: 'summaries' | 'cloud-recognition', itemIds: string[]) => ({ task, itemIds });
const codeOf = async (promise: Promise<unknown>): Promise<string> => { try { await promise; return 'ok'; } catch (error) { return (error as AiError).code; } };

describe('credentials', () => {
  it('refuses anonymous (401), a cookie without CSRF (403) and a device token (403) on every route; accepts the owner bearer', async () => {
    const probes: Array<[string, string, unknown?]> = [
      ['GET', `${AI}/settings`], ['PUT', `${AI}/settings`, { paused: true }], ['POST', `${AI}/providers`, { id: 'p1', kind: 'anthropic', label: 'x', models: ['m'] }], ['DELETE', `${AI}/providers/p1`],
      ['PUT', `${AI}/providers/p1/key`, { key: SENTINEL }], ['DELETE', `${AI}/providers/p1/key`], ['PUT', `${AI}/cap`, { monthlyCapMicroUsd: 5 }], ['GET', `${AI}/ledger`], ['GET', `${AI}/usage`], ['GET', `${AI}/disclosure`],
    ];
    const before = [settingsRow(), count('audit_outbox'), count('ai_ledger')];
    for (const [method, path, body] of probes) {
      const extra = body === undefined ? {} : { body };
      expect((await t.h.call(method, path, { noOrigin: true, ...extra })).status, `anonymous ${method} ${path}`).toBe(401);
      if (method !== 'GET') expect((await t.h.call(method, path, { cookie: t.owner.cookie, ...extra })).status, `no csrf ${method} ${path}`).toBe(403);
      expect((await t.h.call(method, path, { bearer: t.device, noOrigin: true, ...extra })).status, `device ${method} ${path}`).toBe(403);
    }
    expect([settingsRow(), count('audit_outbox'), count('ai_ledger')]).toEqual(before);
    expect((await t.h.call('GET', `${AI}/settings`, { bearer: t.bearer, noOrigin: true })).status).toBe(200);
    expect(t.keyStore.size).toBe(0);
  });
});

describe('defaults and the shared task list', () => {
  it('has every task off, no provider, a zero cap, threshold 0.85, no pause and no warning; the contract task list equals the package list', async () => {
    expect([...SAVESPHERE_AI_TASKS]).toEqual([...AI_TASKS]);
    const settings = await t.ok('GET', `${AI}/settings`);
    expect(Value.Check(SaveSphereAiSettings, settings)).toBe(true);
    expect(Object.keys(settings.tasks)).toEqual([...AI_TASKS]);
    expect(Object.values(settings.tasks)).toEqual(AI_TASKS.map(() => ({ enabled: false })));
    expect(settings).toMatchObject({ providers: [], monthlyCapMicroUsd: 0, autoApplyThreshold: 0.85, paused: false, warnings: [] });
    const disclosure = await t.ok('GET', `${AI}/disclosure`);
    expect(Value.Check(SaveSphereAiDisclosureResponse, disclosure)).toBe(true);
    expect(disclosure.tasks.map((d: any) => d.task)).toEqual([...AI_TASKS]);
    expect(disclosure.tasks[0].cloud).toContain('Nothing is sent until you set a monthly spend cap above zero');
    const usage = await t.ok('GET', `${AI}/usage`);
    expect(Value.Check(SaveSphereAiUsageResponse, usage)).toBe(true);
    expect(usage).toMatchObject({ monthlyCapMicroUsd: 0, spentMicroUsd: 0, remainingMicroUsd: 0, groups: [] });
    expect(Value.Check(SaveSphereAiLedgerResponse, await t.ok('GET', `${AI}/ledger`))).toBe(true);
  });
});

describe('providers, tasks and validation', () => {
  it('adds providers (validated), refuses duplicates and bad input, and checks the task choice against them', async () => {
    const cloud = await t.ok('POST', `${AI}/providers`, { id: 'fake-cloud', kind: 'anthropic', label: 'Fake cloud', models: ['fake-model'] });
    expect(Value.Check(SaveSphereAiProvider, cloud)).toBe(true);
    expect(cloud).toMatchObject({ id: 'fake-cloud', egress: 'cloud', keyPresent: false, adapterReady: true }); // Milestone 1026: the route builds and registers the real adapter
    const local = await t.ok('POST', `${AI}/providers`, { id: 'fake-local', kind: 'local-openai', label: 'Fake local', baseUrl: 'http://127.0.0.1:11434/v1/', models: ['fake-model'] });
    expect(local).toMatchObject({ egress: 'local', baseUrl: 'http://127.0.0.1:11434/v1', adapterReady: true });
    expect(local.confirmedHost).toBeUndefined(); // a loopback address needs no confirmation
    const dup = await t.call('POST', `${AI}/providers`, { id: 'fake-cloud', kind: 'anthropic', label: 'again', models: ['m'] });
    expect([dup.status, reasonOf(dup)]).toEqual([409, 'exists']);
    for (const bad of [
      { id: 'p2', kind: 'local-openai', label: 'x', models: ['m'] }, // a local endpoint needs a URL
      { id: 'p2', kind: 'local-openai', label: 'x', baseUrl: 'http://user:pw@127.0.0.1/', models: ['m'] }, // no credentials in the URL
      { id: 'p2', kind: 'local-openai', label: 'x', baseUrl: 'ftp://127.0.0.1/', models: ['m'] },
      { id: 'p2', kind: 'anthropic', label: 'x', baseUrl: 'https://example.net', models: ['m'] }, // the cloud address is fixed
      { id: 'Bad Id', kind: 'anthropic', label: 'x', models: ['m'] },
      { id: 'p2', kind: 'anthropic', label: 'x', models: [] },
    ]) expect((await t.call('POST', `${AI}/providers`, bad)).status, JSON.stringify(bad)).toBe(400);
    expect(t.rows("SELECT value FROM settings WHERE key = 'ai'")).toHaveLength(1);

    const enable = async (body: unknown) => t.call('PUT', `${AI}/settings`, body);
    expect((await enable({ tasks: { summaries: { enabled: true } } })).status).toBe(400); // no provider chosen
    expect((await enable({ tasks: { summaries: { enabled: true, providerId: 'nope' } } })).status).toBe(404);
    expect((await enable({ tasks: { summaries: { enabled: true, providerId: 'fake-local', model: 'other' } } })).status).toBe(400); // the provider does not list that model
    expect((await enable({ tasks: { nonsense: { enabled: true } } })).status).toBe(400);
    expect((await enable({ autoApplyThreshold: 0.4 })).status).toBe(400);
    expect((await enable({ autoApplyThreshold: 1 })).status).toBe(400);
    expect((await enable({})).status).toBe(400);
    // The owner's opt-in for automatic organization (Milestone 1032): default none, closed kinds, never links.
    expect(stored0Auto(await t.ok('GET', `${AI}/settings`))).toEqual([]);
    expect((await enable({ organizeAutoFields: ['links'] })).status).toBe(400);
    expect((await enable({ organizeAutoFields: ['body'] })).status).toBe(400);
    expect((await t.ok('PUT', `${AI}/settings`, { organizeAutoFields: ['title', 'tags'] })).organizeAutoFields).toEqual(['title', 'tags']);
    expect(stored0Auto(await t.ok('GET', `${AI}/settings`))).toEqual(['title', 'tags']);
    expect((await t.ok('PUT', `${AI}/settings`, { organizeAutoFields: [] })).organizeAutoFields).toEqual([]);
    const stored = await t.ok('GET', `${AI}/settings`);
    expect(Object.values(stored.tasks)).toEqual(AI_TASKS.map(() => ({ enabled: false })));
  });

  it('allows enabling a cloud task with a zero cap and says in `warnings` that no cloud call runs until a cap is set', async () => {
    const res = await t.ok('PUT', `${AI}/settings`, { tasks: { summaries: { enabled: true, providerId: 'fake-cloud', model: 'fake-model' } }, autoApplyThreshold: 0.9 });
    expect(Value.Check(SaveSphereAiSettings, res)).toBe(true);
    expect(res.tasks.summaries).toEqual({ enabled: true, providerId: 'fake-cloud', model: 'fake-model' });
    expect(res.monthlyCapMicroUsd).toBe(0);
    expect(res.autoApplyThreshold).toBe(0.9);
    expect(res.warnings.some((w: string) => w.includes('monthly spend cap is 0') && w.includes('no cloud call will run until you set a cap'))).toBe(true);
    expect(res.warnings.some((w: string) => w.includes('no key stored'))).toBe(true);
    const events = aiEvents('savesphere.ai-task-enabled');
    expect(events).toHaveLength(1);
    expect(events[0].detail).toEqual({ task: 'summaries', providerId: 'fake-cloud', egress: 'cloud' });
    expect(aiEvents('savesphere.settings-changed').some((r) => (r.detail as any).setting === 'ai')).toBe(true);
    const off = await t.ok('PUT', `${AI}/settings`, { tasks: { summaries: { enabled: false } } });
    expect(off.tasks.summaries).toMatchObject({ enabled: false, providerId: 'fake-cloud' }); // the choice is remembered while off
    expect(aiEvents('savesphere.ai-task-disabled')).toHaveLength(1);
  });
});

describe('the key is write-only', () => {
  it('stores a key, answers presence only, and a sentinel never appears in a response, an audit row, a Hub audit event or a log line', async () => {
    const responses: string[] = [];
    const record = async (method: string, path: string, body?: unknown, status = 200): Promise<any> => {
      const res = await t.call(method, path, body);
      responses.push(res.raw.body);
      expect(res.status, `${method} ${path}: ${res.raw.body}`).toBe(status);
      return res.json;
    };
    const set = await record('PUT', `${AI}/providers/fake-cloud/key`, { key: SENTINEL });
    expect(Value.Check(SaveSphereAiKeyResponse, set)).toBe(true);
    expect(set).toEqual({ providerId: 'fake-cloud', keyPresent: true });
    expect(t.keyStore.get('fake-cloud')).toBe(SENTINEL); // stored in the secret store, nowhere else
    const settings = await record('GET', `${AI}/settings`);
    expect(settings.providers.find((p: any) => p.id === 'fake-cloud').keyPresent).toBe(true);
    await record('PUT', `${AI}/providers/fake-cloud/key`, { key: 'short' }, 400); // a bad key is refused without echoing it
    await record('PUT', `${AI}/providers/nope/key`, { key: SENTINEL }, 404);
    await record('GET', `${AI}/usage`);
    await record('GET', `${AI}/ledger`);
    await record('GET', `${AI}/disclosure`);
    expect(aiEvents('savesphere.ai-key-set').map((r) => r.detail)).toEqual([{ providerId: 'fake-cloud' }]);
    t.h.hub.hub.db.prepare('SELECT 1').get();
    const outbox = JSON.stringify(t.rows('SELECT * FROM audit_outbox'));
    const audit = JSON.stringify(listAudit(t.h.hub.hub.db, { limit: 200 }));
    const store = JSON.stringify([t.rows('SELECT * FROM settings'), t.rows('SELECT * FROM ai_disclosures'), t.rows('SELECT * FROM ai_ledger')]);
    for (const [name, haystack] of [['responses', responses.join('\n')], ['audit_outbox', outbox], ['audit_events', audit], ['savesphere.db settings and ledger', store], ['log', logLines.join('')]] as const) {
      expect(haystack, name).not.toContain(SENTINEL);
      expect(haystack, name).not.toContain('SENTINEL-KEY');
    }
    const cleared = await record('DELETE', `${AI}/providers/fake-cloud/key`);
    expect(cleared).toEqual({ providerId: 'fake-cloud', keyPresent: false });
    expect(t.keyStore.size).toBe(0);
    expect(aiEvents('savesphere.ai-key-cleared')).toHaveLength(1);
    await record('PUT', `${AI}/providers/fake-cloud/key`, { key: SENTINEL });
  });
});

describe('the monthly cap, the broker and the guards (the fake provider)', () => {
  const cloud = createFakeProvider({ id: 'fake-cloud', egress: 'cloud', slots: ['chat', 'vision', 'handwriting'], models: [MODEL], prices: PRICES });
  const local = createFakeProvider({ id: 'fake-local', egress: 'local', slots: ['chat'], models: [{ id: 'fake-model', slots: ['chat'], contextLimit: 100_000 }] });
  let note: any;
  let flagged: any;

  it('with no adapter registered every call fails `no-provider`, and `task-disabled` while the task is off', async () => {
    t.ai!.providers.unregister('fake-cloud'); // the route registered the real adapters; this block exercises the broker with the deterministic fake provider instead
    t.ai!.providers.unregister('fake-local');
    note = await t.ok('POST', `${B}/items`, { type: 'note', title: 'Plain' }, 201);
    await t.ok('PUT', `${AI}/settings`, { tasks: { summaries: { enabled: true, providerId: 'fake-cloud', model: 'fake-model' } } });
    expect(await codeOf(t.ai!.broker.chat(callCtx('summaries', [note.id]), { messages: [{ role: 'user', content: 'hi' }] }))).toBe('no-provider');
    expect(await codeOf(t.ai!.broker.chat({ task: 'copilot', itemIds: [] }, { messages: [{ role: 'user', content: 'hi' }] }))).toBe('task-disabled');
    expect(t.rows('SELECT COUNT(*) AS n FROM ai_ledger')[0].n).toBe(0);
  });

  it('refuses a cloud call with the default zero cap (spend-cap, audited, no ledger row), though the same call to a local provider is allowed', async () => {
    t.ai!.providers.register(cloud);
    t.ai!.providers.register(local);
    expect(t.ai!.providers.has('fake-cloud')).toBe(true);
    expect((await t.ok('GET', `${AI}/settings`)).providers.find((p: any) => p.id === 'fake-cloud').adapterReady).toBe(true);
    expect(await codeOf(t.ai!.broker.chat(callCtx('summaries', [note.id]), { messages: [{ role: 'user', content: 'hi' }] }))).toBe('spend-cap');
    expect(cloud.calls).toHaveLength(0);
    expect(aiEvents('savesphere.ai-spend-cap-exceeded')).toHaveLength(1);
    expect(aiEvents('savesphere.ai-spend-cap-exceeded')[0]).toMatchObject({ outcome: 'denied', detail: { task: 'summaries', providerId: 'fake-cloud', egress: 'cloud', reason: 'spend-cap' } });
    expect(t.rows('SELECT outcome, egress, bytes FROM ai_disclosures')).toEqual([{ outcome: 'refused:spend-cap', egress: 'cloud', bytes: 0 }]);
    expect(t.rows('SELECT COUNT(*) AS n FROM ai_ledger')[0].n).toBe(0);
    await t.ok('PUT', `${AI}/settings`, { tasks: { copilot: { enabled: true, providerId: 'fake-local' } } });
    expect(await codeOf(t.ai!.broker.chat({ task: 'copilot', itemIds: [note.id] }, { messages: [{ role: 'user', content: 'hi' }] }))).toBe('ok');
    expect(local.calls).toHaveLength(1);
    expect(t.rows("SELECT cost_micro_usd, provider_id FROM ai_ledger")).toEqual([{ cost_micro_usd: 0, provider_id: 'fake-local' }]);
  });

  it('allows the cloud call once a cap is set (audited, ledgered, in usage and the month-to-date sum), and refuses past the cap', async () => {
    const cap = await t.ok('PUT', `${AI}/cap`, { monthlyCapMicroUsd: 50_000_000 });
    expect(Value.Check(SaveSphereAiCapResponse, cap)).toBe(true);
    expect(cap.monthlyCapMicroUsd).toBe(50_000_000);
    expect(cap.warnings.some((w: string) => w.includes('spend cap is 0'))).toBe(false);
    expect(aiEvents('savesphere.ai-spend-cap-set')[0].detail).toEqual({ monthlyCapMicroUsd: 50_000_000 });
    const response = await t.ai!.broker.chat(callCtx('summaries', [note.id]), { messages: [{ role: 'user', content: 'hello there' }] });
    expect(response).toMatchObject({ providerId: 'fake-cloud', egress: 'cloud' });
    expect(response.costMicroUsd).toBeGreaterThan(0);
    const ledger = await t.ok('GET', `${AI}/ledger`);
    expect(Value.Check(SaveSphereAiLedgerResponse, ledger)).toBe(true);
    expect(ledger.rows.map((r: any) => [r.task, r.providerId, r.costMicroUsd > 0])).toEqual([['summaries', 'fake-cloud', true], ['copilot', 'fake-local', false]]);
    expect(await t.ai!.ledger.monthToDateMicroUsd(ledger.month)).toBe(response.costMicroUsd);
    const usage = await t.ok('GET', `${AI}/usage`);
    expect(usage.spentMicroUsd).toBe(response.costMicroUsd);
    expect(usage.remainingMicroUsd).toBe(50_000_000 - response.costMicroUsd);
    expect(usage.groups.map((g: any) => [g.task, g.providerId, g.calls])).toEqual([['copilot', 'fake-local', 1], ['summaries', 'fake-cloud', 1]]);
    const call = aiEvents('savesphere.ai-call').find((r) => (r.detail as any).providerId === 'fake-cloud');
    expect(call.detail).toMatchObject({ task: 'summaries', egress: 'cloud', items: 1 });
    expect(JSON.stringify(call.detail)).not.toContain('hello there');
    await t.ok('PUT', `${AI}/cap`, { monthlyCapMicroUsd: 1 });
    expect(await codeOf(t.ai!.broker.chat(callCtx('summaries', [note.id]), { messages: [{ role: 'user', content: 'hello there' }] }))).toBe('spend-cap');
  });

  it('never sends a vault item to the fake LOCAL or the fake CLOUD provider, nor a never-send-to-cloud item to the cloud one', async () => {
    await t.ok('PUT', `${AI}/cap`, { monthlyCapMicroUsd: 50_000_000 });
    t.sdb.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES('vaulty', 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), 't', 't')").run();
    flagged = await t.ok('POST', `${B}/items`, { type: 'note', title: 'Private' }, 201);
    t.sdb.db.prepare("INSERT INTO recognition_item_flags(item_id, never_cloud, updated_at) VALUES(?, 1, 't')").run(flagged.id);
    const callsBefore = [cloud.calls.length, local.calls.length];
    const messages = [{ role: 'user' as const, content: 'hi' }];
    expect(await codeOf(t.ai!.broker.chat(callCtx('summaries', [note.id, 'vaulty']), { messages }))).toBe('vault'); // fake cloud
    expect(await codeOf(t.ai!.broker.chat({ task: 'copilot', itemIds: ['vaulty'] }, { messages }))).toBe('vault'); // fake local
    expect(await codeOf(t.ai!.broker.chat(callCtx('summaries', [flagged.id]), { messages }))).toBe('never-cloud');
    expect(await codeOf(t.ai!.broker.chat({ task: 'copilot', itemIds: [flagged.id] }, { messages }))).toBe('ok'); // the flag is for cloud providers only
    expect([cloud.calls.length, local.calls.length]).toEqual([callsBefore[0], (callsBefore[1] as number) + 1]);
  });

  it('removing a provider clears its key, turns its tasks off, drops its adapter registration on the route and audits it', async () => {
    expect(t.keyStore.has('fake-cloud')).toBe(true);
    const removed = await t.ok('DELETE', `${AI}/providers/fake-cloud`);
    expect(Value.Check(SaveSphereAiProviderRemoveResponse, removed)).toBe(true);
    expect(removed).toEqual({ removed: true, tasksDisabled: ['summaries'] });
    expect(t.keyStore.has('fake-cloud')).toBe(false);
    expect(t.ai!.providers.has('fake-cloud')).toBe(false);
    const settings = await t.ok('GET', `${AI}/settings`);
    expect(settings.providers.map((p: any) => p.id)).toEqual(['fake-local']);
    expect(settings.tasks.summaries).toEqual({ enabled: false });
    expect(aiEvents('savesphere.ai-provider-removed')[0].detail).toEqual({ providerId: 'fake-cloud', kind: 'anthropic', tasksDisabled: 1 });
    expect((await t.call('DELETE', `${AI}/providers/fake-cloud`)).status).toBe(404);
  });
});

describe('step-up', () => {
  it('adding or removing a provider, setting or clearing a key and the cap need a recent step-up; settings, ledger and disclosure do not', async () => {
    t.h.clock.t += STEP_UP_WINDOW_MS + 1;
    const before = [settingsRow(), t.keyStore.size];
    for (const [method, path, body] of [
      ['POST', `${AI}/providers`, { id: 'p9', kind: 'anthropic', label: 'x', models: ['m'] }], ['DELETE', `${AI}/providers/fake-local`, undefined], ['PUT', `${AI}/providers/fake-cloud/key`, { key: SENTINEL }],
      ['DELETE', `${AI}/providers/fake-cloud/key`, undefined], ['PUT', `${AI}/cap`, { monthlyCapMicroUsd: 5_000_000 }],
      ['PUT', `${AI}/providers/fake-cloud/models`, { models: ['m'] }],
    ] as const) {
      const res = await t.call(method, path, body);
      expect([res.status, res.json.error.code], `${method} ${path}`).toEqual([403, 'step-up-required']);
    }
    expect([settingsRow(), t.keyStore.size]).toEqual(before);
    expect((await t.call('GET', `${AI}/settings`)).status).toBe(200);
    expect((await t.call('PUT', `${AI}/settings`, { paused: false })).status).toBe(200);
    expect((await t.call('GET', `${AI}/ledger`)).status).toBe(200);
  });
});

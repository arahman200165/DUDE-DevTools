import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { AiError } from '@dude-devtools/savesphere-ai';
import { SaveSphereAiProviderConfirmation, SaveSphereAiProvider } from '@dude-devtools/contracts/hub';
import { CONFIRMATION_TTL_MS } from '../security/confirmation-store.js';
import { listAudit } from '../security/audit.js';
import { B, reasonOf, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * The provider adapters through the Hub's own wiring (32-SS5, Milestone 1026, PD-253, PD-264): the two-step confirmation of a local endpoint outside the private range (a preview that writes nothing,
 * a token bound to the host, single use and short-lived, a forbidden address never allowed), and the cloud adapter built by the route over the egress allowlist with a recorded-fixture `fetch`:
 * the sentinel key reaches only the `x-api-key` header, never a response, an audit row, the ledger or a log line.
 */
const SENTINEL = 'sk-ant-SENTINEL-provider-KEY-61c0e9b4d7a2';
const AI = `${B}/ai`;
const HOSTS: Record<string, string[]> = {
  'ollama.lan': ['192.168.1.50'], 'gpu.example.com': ['203.0.113.7'], 'other.example.com': ['203.0.113.8'], 'sneaky.example.com': ['192.168.1.5', '169.254.169.254'], 'mixed.example.com': ['10.0.0.4', '93.184.216.34'],
};
const fetched: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
const logLines: string[] = [];
let t: StructureHub;

beforeAll(async () => {
  t = await startStructureHub({
    ai: true, logLines,
    aiOptions: {
      resolveAll: (host) => (HOSTS[host] === undefined ? Promise.reject(new Error('ENOTFOUND')) : Promise.resolve(HOSTS[host]!.map((address) => ({ address, family: 4 })))),
      fetch: (url, init) => {
        fetched.push({ url, headers: init?.headers as Record<string, string>, body: init?.body as string });
        return Promise.resolve(new Response(JSON.stringify({ id: 'msg_1', type: 'message', content: [{ type: 'text', text: 'cloud answer' }], stop_reason: 'end_turn', usage: { input_tokens: 12, output_tokens: 3 } }), { status: 200 }));
      },
    },
  });
});
afterAll(async () => { await t.close(); });

const providers = (): Array<{ id: string; confirmedHost?: string; adapterReady: boolean }> => t.ai!.providerViews();
const outboxCount = (): number => t.rows('SELECT COUNT(*) AS n FROM audit_outbox')[0].n as number;
const local = (id: string, baseUrl: string, extra: object = {}) => ({ id, kind: 'local-openai', label: id, baseUrl, models: ['llama3.2'], ...extra });

describe('a local endpoint inside the private range', () => {
  it('is added at once, whether it is a literal or a name that resolves only to LAN addresses', async () => {
    const lan = await t.ok('POST', `${AI}/providers`, local('lan-ip', 'http://192.168.1.20:11434'));
    expect(lan).toMatchObject({ id: 'lan-ip', adapterReady: true });
    expect(lan.confirmedHost).toBeUndefined();
    const named = await t.ok('POST', `${AI}/providers`, local('lan-name', 'http://ollama.lan:11434'));
    expect(Value.Check(SaveSphereAiProvider, named)).toBe(true);
    expect(named.confirmedHost).toBeUndefined();
    expect(t.ai!.providers.has('lan-name')).toBe(true);
  });
});

describe('the two-step confirmation of a host outside the private range', () => {
  it('answers a preview naming the exact host and writes, registers and audits nothing', async () => {
    const before = [outboxCount(), providers().length];
    const preview = await t.ok('POST', `${AI}/providers`, local('gpu', 'https://gpu.example.com:8443/v1'));
    expect(Value.Check(SaveSphereAiProviderConfirmation, preview)).toBe(true);
    expect(preview).toMatchObject({ status: 'confirmation-required', host: 'gpu.example.com', port: 8443, plaintext: false, consequenceClass: ['database-write'] });
    expect(preview.summary).toContain('gpu.example.com');
    expect(typeof preview.confirmToken).toBe('string');
    expect([outboxCount(), providers().length]).toEqual(before);
    expect(t.ai!.providers.has('gpu')).toBe(false);
    expect(await t.ok('GET', `${AI}/settings`).then((s) => s.providers.some((p: any) => p.id === 'gpu'))).toBe(false);
  });

  it('adds the provider with the confirmed host when the same request carries the token, and a token is single use', async () => {
    const body = local('gpu', 'https://gpu.example.com:8443/v1');
    const { confirmToken } = await t.ok('POST', `${AI}/providers`, body);
    const added = await t.ok('POST', `${AI}/providers`, { ...body, confirmToken });
    expect(added).toMatchObject({ id: 'gpu', confirmedHost: 'gpu.example.com', adapterReady: true, egress: 'local' });
    expect(Value.Check(SaveSphereAiProvider, added)).toBe(true);
    expect(t.ai!.providers.has('gpu')).toBe(true);
    expect(listAudit(t.h.hub.hub.db, { limit: 50 }).filter((r) => r.event === 'savesphere.ai-provider-added' && (r.detail as any).providerId === 'gpu')).toHaveLength(1);
    // The same token again (a replay) is refused; the provider id is taken now anyway, so use a fresh id to prove the token itself is spent.
    const replay = await t.call('POST', `${AI}/providers`, { ...local('gpu2', 'https://gpu.example.com:8443/v1'), confirmToken });
    expect([replay.status, reasonOf(replay)]).toEqual([403, 'confirmation-required']);
  });

  it('binds the token to the host, the port and the provider id: a token for one cannot confirm another', async () => {
    const original = local('p-a', 'http://gpu.example.com:9000');
    for (const body of [local('p-a', 'http://other.example.com:9000'), local('p-a', 'http://gpu.example.com:9001'), local('p-b', 'http://gpu.example.com:9000')]) {
      const { confirmToken } = await t.ok('POST', `${AI}/providers`, original); // a fresh preview for the original each round: the failed attempt below spends it
      const res = await t.call('POST', `${AI}/providers`, { ...body, confirmToken });
      expect([res.status, reasonOf(res)], JSON.stringify(body)).toEqual([403, 'confirmation-required']);
    }
    expect(providers().some((p) => p.id === 'p-a' || p.id === 'p-b')).toBe(false);
  });

  it('refuses a missing, unknown or expired token and changes nothing', async () => {
    const before = [outboxCount(), providers().length];
    const body = local('late', 'http://gpu.example.com:7000');
    const garbage = await t.call('POST', `${AI}/providers`, { ...body, confirmToken: 'not-a-real-token' });
    expect([garbage.status, reasonOf(garbage)]).toEqual([403, 'confirmation-required']);
    const { confirmToken } = await t.ok('POST', `${AI}/providers`, body);
    t.h.clock.t += CONFIRMATION_TTL_MS + 1;
    const expired = await t.call('POST', `${AI}/providers`, { ...body, confirmToken });
    expect([expired.status, reasonOf(expired)]).toEqual([403, 'confirmation-required']);
    expect([outboxCount() - before[0]!, providers().length]).toEqual([0, before[1]]);
  });

  it('asks again for a name that mixes a LAN and a public address, and asks again for a changed host (no confirmation carries over)', async () => {
    const mixed = await t.ok('POST', `${AI}/providers`, local('mixed', 'http://mixed.example.com:11434'));
    expect(mixed).toMatchObject({ status: 'confirmation-required', host: 'mixed.example.com' });
    // The confirmed provider `gpu` is for gpu.example.com only: a different provider at another host is a fresh preview, not covered by it.
    const other = await t.ok('POST', `${AI}/providers`, local('gpu-moved', 'https://other.example.com:8443/v1'));
    expect(other).toMatchObject({ status: 'confirmation-required', host: 'other.example.com' });
  });

  it('never allows a forbidden address, whatever the owner confirms, and refuses a host that does not resolve', async () => {
    const before = outboxCount();
    for (const baseUrl of ['http://169.254.169.254', 'http://0xA9FEA9FE', 'http://sneaky.example.com:11434', 'http://0.0.0.0:11434', 'http://[fd00:ec2::254]:11434']) {
      const res = await t.call('POST', `${AI}/providers`, local('forbidden', baseUrl));
      expect([res.status, reasonOf(res)], baseUrl).toEqual([400, 'invalid']);
      expect(res.json.error.message).toContain('never allowed');
    }
    const unresolved = await t.call('POST', `${AI}/providers`, local('nowhere', 'http://nowhere.example.com'));
    expect([unresolved.status, reasonOf(unresolved)]).toEqual([400, 'invalid']);
    expect(outboxCount()).toBe(before);
    expect(providers().some((p) => p.id === 'forbidden' || p.id === 'nowhere')).toBe(false);
  });

  it('removing a confirmed provider removes its adapter, and its confirmation with it', async () => {
    await t.ok('DELETE', `${AI}/providers/gpu`);
    expect(t.ai!.providers.has('gpu')).toBe(false);
    const again = await t.ok('POST', `${AI}/providers`, local('gpu', 'https://gpu.example.com:8443/v1'));
    expect(again.status).toBe('confirmation-required'); // a re-add starts over
  });
});

describe('the Anthropic adapter built by the route', () => {
  it('goes through the egress allowlist with the key in the header only, is capped and ledgered, and the key appears nowhere else', async () => {
    const added = await t.ok('POST', `${AI}/providers`, { id: 'claude', kind: 'anthropic', label: 'Claude', models: ['claude-sonnet-5-5', 'claude-haiku-5-5'] });
    expect(added).toMatchObject({ egress: 'cloud', adapterReady: true, keyPresent: false });
    const bodies: string[] = [JSON.stringify(added)];
    bodies.push(JSON.stringify(await t.ok('PUT', `${AI}/providers/claude/key`, { key: SENTINEL })));
    await t.ok('PUT', `${AI}/settings`, { tasks: { summaries: { enabled: true, providerId: 'claude', model: 'claude-sonnet-5-5' } } });
    const code = async (promise: Promise<unknown>) => { try { await promise; return 'ok'; } catch (e) { return (e as AiError).code; } };
    expect(await code(t.ai!.broker.chat({ task: 'summaries', itemIds: [] }, { messages: [{ role: 'user', content: 'hello there' }] }))).toBe('spend-cap'); // zero cap: no request
    expect(fetched).toHaveLength(0);
    bodies.push(JSON.stringify(await t.ok('PUT', `${AI}/cap`, { monthlyCapMicroUsd: 5_000_000 })));
    const response = await t.ai!.broker.chat({ task: 'summaries', itemIds: [] }, { messages: [{ role: 'user', content: 'hello there' }] });
    expect(response).toMatchObject({ providerId: 'claude', model: 'claude-sonnet-5-5', egress: 'cloud', inputTokens: 12, outputTokens: 3, costMicroUsd: 24 + 30 });
    expect(fetched).toHaveLength(1);
    expect(fetched[0]!.url).toBe('https://api.anthropic.com/v1/messages');
    expect(fetched[0]!.headers['x-api-key']).toBe(SENTINEL);
    expect(fetched[0]!.body).not.toContain(SENTINEL);
    // The key is in no route answer, audit row, ledger or disclosure row, settings row or log line.
    bodies.push(JSON.stringify(await t.ok('GET', `${AI}/settings`)), JSON.stringify(await t.ok('GET', `${AI}/ledger`)), JSON.stringify(await t.ok('GET', `${AI}/usage`)));
    const stored = [t.rows('SELECT * FROM ai_ledger'), t.rows('SELECT * FROM ai_disclosures'), t.rows("SELECT value FROM settings WHERE key = 'ai'"), listAudit(t.h.hub.hub.db, { limit: 500 }), t.rows('SELECT * FROM audit_outbox')];
    for (const text of [...bodies, JSON.stringify(stored), logLines.join('\n')]) expect(text).not.toContain(SENTINEL);
    expect(t.rows('SELECT cost_micro_usd FROM ai_ledger WHERE provider_id = \'claude\'')).toEqual([{ cost_micro_usd: 54 }]);
  });

  it('reports a closed provider error, not a reason, when the key is cleared', async () => {
    await t.ok('DELETE', `${AI}/providers/claude/key`);
    const before = fetched.length;
    const error = await t.ai!.broker.chat({ task: 'summaries', itemIds: [] }, { messages: [{ role: 'user', content: 'hi' }] }).catch((e: unknown) => e as AiError);
    expect(error).toMatchObject({ code: 'provider-error', message: 'The provider failed.' });
    expect(fetched).toHaveLength(before);
  });
});

describe('the owner price estimates (Milestone 1033)', () => {
  it('replaces the model list and prices, applies them to the adapter at once and forgets a removed model on a task', async () => {
    await t.ok('POST', `${AI}/providers`, { id: 'priced', kind: 'anthropic', label: 'Priced', models: ['claude-sonnet-5-5', 'claude-haiku-5-5'] });
    await t.ok('PUT', `${AI}/settings`, { tasks: { organization: { enabled: false, providerId: 'priced', model: 'claude-haiku-5-5' } } });
    const updated = await t.ok('PUT', `${AI}/providers/priced/models`, { models: ['claude-sonnet-5-5', 'my-model'], prices: { 'claude-sonnet-5-5': { inputMicroUsdPerMTok: 1_000_000, outputMicroUsdPerMTok: 5_000_000 }, 'my-model': { inputMicroUsdPerMTok: 100, outputMicroUsdPerMTok: 200 } } });
    expect(Value.Check(SaveSphereAiProvider, updated)).toBe(true);
    expect(updated.models).toEqual(['claude-sonnet-5-5', 'my-model']);
    expect(updated.prices['claude-sonnet-5-5']).toEqual({ inputMicroUsdPerMTok: 1_000_000, outputMicroUsdPerMTok: 5_000_000 });
    expect(updated.prices['my-model']).toEqual({ inputMicroUsdPerMTok: 100, outputMicroUsdPerMTok: 200 });
    const adapter = t.ai!.providers.list().find((p) => p.id === 'priced')!;
    expect(adapter.prices['claude-sonnet-5-5']).toEqual({ inputMicroUsdPerMTok: 1_000_000, outputMicroUsdPerMTok: 5_000_000 });
    expect(adapter.prices['my-model']).toEqual({ inputMicroUsdPerMTok: 100, outputMicroUsdPerMTok: 200 });
    const settings = await t.ok('GET', `${AI}/settings`);
    expect(settings.tasks.organization).toEqual({ enabled: false, providerId: 'priced' }); // the removed model was forgotten, the provider choice kept
    // Omitting prices keeps the stored estimates of the models that remain.
    const defaults = await t.ok('POST', `${AI}/providers`, { id: 'shipped', kind: 'anthropic', label: 'Shipped', models: ['claude-haiku-5-5', 'unknown-model'] });
    expect(defaults.prices).toEqual({ 'claude-haiku-5-5': { inputMicroUsdPerMTok: 500_000, outputMicroUsdPerMTok: 2_500_000 } }); // the shipped estimate is shown; an unknown model has none
    const kept = await t.ok('PUT', `${AI}/providers/priced/models`, { models: ['my-model'] });
    expect(kept.prices).toEqual({ 'my-model': { inputMicroUsdPerMTok: 100, outputMicroUsdPerMTok: 200 } });
  });

  it('refuses a price for an unlisted model, a fractional or huge price, a local provider price and an unknown provider', async () => {
    const bad = (body: unknown, id = 'priced') => t.call('PUT', `${AI}/providers/${id}/models`, body).then((r) => r.status);
    expect(await bad({ models: ['a'], prices: { b: { inputMicroUsdPerMTok: 1, outputMicroUsdPerMTok: 1 } } })).toBe(400);
    expect(await bad({ models: ['a'], prices: { a: { inputMicroUsdPerMTok: 1.5, outputMicroUsdPerMTok: 1 } } })).toBe(400);
    expect(await bad({ models: ['a'], prices: { a: { inputMicroUsdPerMTok: 2_000_000_000, outputMicroUsdPerMTok: 1 } } })).toBe(400);
    expect(await bad({ models: [] })).toBe(400);
    expect(await bad({ models: ['a'] }, 'nope')).toBe(404);
    await t.ok('POST', `${AI}/providers`, local('loc-priced', 'http://192.168.1.21:11434'));
    expect(await bad({ models: ['llama3.2'], prices: { 'llama3.2': { inputMicroUsdPerMTok: 1, outputMicroUsdPerMTok: 1 } } }, 'loc-priced')).toBe(400);
  });
});

describe('the usage answer counts the month disclosure outcomes (Milestone 1033)', () => {
  it('lists outcome names and counts, a refusal as refused:<code>, and nothing else', async () => {
    const usage = await t.ok('GET', `${AI}/usage`);
    const outcomes = Object.fromEntries((usage.disclosures as Array<{ outcome: string; calls: number }>).map((d) => [d.outcome, d.calls]));
    expect(outcomes['refused:spend-cap']).toBeGreaterThanOrEqual(1);
    expect(outcomes['ok']).toBeGreaterThanOrEqual(1);
    for (const entry of usage.disclosures) expect(Object.keys(entry).sort()).toEqual(['calls', 'outcome']);
  });
});

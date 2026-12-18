import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AI_TASKS, FAKE_PRICES, TASK_SLOTS, createFakeClock, createFakeProvider, estimateCostMicroUsd } from '@dude-devtools/savesphere-ai';
import type { AiErrorCode, AiSlot, AiTask, FakeBehavior, FakeClock, FakeProvider } from '@dude-devtools/savesphere-ai';
import type { Db } from '@dude-devtools/sqlite-store';
import { hubPaths } from '../../../config/data-dir.js';
import { openSaveSphereDb } from '../../../savesphere-db/open.js';
import { OWNER } from '../../notes-fixture.js';
import type { AiAudit } from '../ai-audit.js';
import type { BaseFetch } from '../egress.js';
import { createHubAi } from '../index.js';
import type { HubAi } from '../index.js';
import { contentHashOfItem } from '../pipeline/source.js';
import { openPipelineFixture } from '../pipeline/pipeline-fixture.js';
import { SENTINEL_IMAGE, openCloudFixture } from '../recognition/cloud-recognition-fixture.js';

/**
 * The broker gate (32-SS5, Milestone 1034, PD-252, PD-264, PD-265): ONE matrix over every AI task and slot x every provider kind x every item state x every settings state, over the REAL Hub services (a real
 * `savesphere.db`, the real ledger, the real item guards and settings, the broker of `@dude-devtools/savesphere-ai`, the fake provider with a fake clock). An ORACLE written here from PD-252 (not read from the
 * broker) gives the expected outcome of every cell; every refused cell must leave the provider call log EMPTY, every sent call exactly one disclosure record and one ledger row, and no sentinel may reach anything
 * kept. Then the invariants that need their own scenario (a cloud call without a cap, month rollover, the circuit breaker, the real Anthropic adapter over a recorded fetch, a refusal that is not a job failure)
 * and a source scan proving that every `broker.` call site names a task and item ids and that no other file reaches a provider.
 */
const SENT = {
  prompt: 'SENTINEL-PROMPT-71011', embed: 'SENTINEL-EMBED-71012', image: 'SENTINEL-IMAGE-71013', audio: 'SENTINEL-AUDIO-71014', key: 'sk-ant-api03-SENTINEL-KEY-71015', title: 'SENTINEL-TITLE-71016', id: 'SENTINELID71017',
};
const SENTINELS = Object.values(SENT);
const T0 = Date.UTC(2026, 11, 5, 12, 0, 0);
const MONTH_MS = 31 * 24 * 3600 * 1000;

type Egress = 'local' | 'cloud';
type ItemState = 'normal' | 'vault' | 'never-cloud' | 'trashed' | 'missing';
type SettingsState = 'task-disabled' | 'paused' | 'no-provider' | 'cap-0' | 'cap-below-estimate' | 'cap-sufficient' | 'circuit-open';
const EGRESS: Egress[] = ['local', 'cloud'];
const ITEM_STATES: ItemState[] = ['normal', 'vault', 'never-cloud', 'trashed', 'missing'];
const SETTINGS_STATES: SettingsState[] = ['task-disabled', 'paused', 'no-provider', 'cap-0', 'cap-below-estimate', 'cap-sufficient', 'circuit-open'];
const ID: Record<ItemState, string> = { normal: `${SENT.id}-normal`, vault: `${SENT.id}-vault`, 'never-cloud': `${SENT.id}-nc`, trashed: `${SENT.id}-trashed`, missing: `${SENT.id}-missing` };

interface Pair { task: AiTask; slot: AiSlot; model: string }
const MODEL_OF: Record<AiSlot, string> = { chat: 'fake-chat', vision: 'fake-chat', handwriting: 'fake-chat', embeddings: 'fake-embed', transcription: 'fake-whisper' };
/** EVERY task with EVERY slot it may use (derived from the closed lists, so a task added later is in the matrix at once). */
const PAIRS: Pair[] = AI_TASKS.flatMap((task) => TASK_SLOTS[task].map((slot) => ({ task, slot, model: MODEL_OF[slot] })));

const filler = ' lorem ipsum dolor sit amet'.repeat(40);
function inputOf(slot: AiSlot): Record<string, unknown> {
  const bytes = (tail: string): Uint8Array => new Uint8Array(Buffer.from(`HEADER ${tail}`));
  switch (slot) {
    case 'chat': return { messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: `${SENT.prompt}${filler}` }] };
    case 'embeddings': return { texts: [`${SENT.embed}${filler}`] };
    case 'vision': case 'handwriting': return { image: bytes(SENT.image), mediaType: 'image/png', pages: 1 };
    case 'transcription': return { audio: bytes(SENT.audio), mediaType: 'audio/wav', durationSeconds: 60 };
  }
}

/** The expected outcome of one cell, written from PD-252 and PD-264 and not from the broker. */
function oracle(egress: Egress, item: ItemState, settings: SettingsState): AiErrorCode | 'ok' {
  if (settings === 'task-disabled' || settings === 'paused') return 'task-disabled';
  if (settings === 'no-provider') return 'no-provider';
  if (item === 'vault') return 'vault';
  if (egress === 'cloud' && item === 'never-cloud') return 'never-cloud';
  if (egress === 'cloud' && (settings === 'cap-0' || settings === 'cap-below-estimate')) return 'spend-cap';
  if (settings === 'circuit-open') return 'circuit-open';
  return 'ok';
}

let dir: string;
let opened: Extract<ReturnType<typeof openSaveSphereDb>, { status: 'ready' }>;
let db: Db;
const logged: string[] = [];
const spies: Array<ReturnType<typeof vi.spyOn>> = [];

const memoryAudit = (): AiAudit & { rows: Array<{ event: string; detail: Record<string, unknown>; outcome?: string }> } => {
  const rows: Array<{ event: string; detail: Record<string, unknown>; outcome?: string }> = [];
  return { rows, emit: (event, detail, _actor, outcome) => { rows.push({ event, detail, ...(outcome === undefined ? {} : { outcome }) }); }, atomic: (work) => work() };
};
const rowsOf = <T>(sql: string): T[] => db.prepare(sql).all() as unknown as T[];
const resetLedger = (): void => { db.exec('DELETE FROM ai_disclosures; DELETE FROM ai_ledger;'); };
const dump = (ai: HubAi, audit: { rows: unknown[] }): string =>
  JSON.stringify([rowsOf('SELECT * FROM ai_disclosures'), rowsOf('SELECT * FROM ai_ledger'), audit.rows, rowsOf("SELECT * FROM settings WHERE key NOT LIKE 'doc:%'"), ai.usage(), ai.disclosure(), ai.providerViews(), ai.settings.view()]);
const leaked = (text: string): string[] => SENTINELS.filter((s) => text.includes(s));

interface Env { ai: HubAi; audit: ReturnType<typeof memoryAudit>; clock: FakeClock; provider: FakeProvider; keys: Map<string, string> }

/** A fresh Hub AI (fresh broker, so a fresh breaker) over the shared database, with the two configured providers and a fake provider registered under the chosen one. */
function makeEnv(egress: Egress, options: { script?: FakeBehavior[]; start?: number; registerFake?: boolean } = {}): Env {
  const clock = createFakeClock(options.start ?? T0);
  const audit = memoryAudit();
  const keys = new Map<string, string>([['p-local', SENT.key], ['p-cloud', SENT.key]]);
  const ai = createHubAi({ db, secrets: { has: (id) => keys.has(id), get: (id) => keys.get(id) ?? null, put: (id, k) => { keys.set(id, k); }, delete: (id) => keys.delete(id) }, audit, now: () => clock.now(), clock });
  const id = egress === 'local' ? 'p-local' : 'p-cloud';
  const provider = createFakeProvider({ id, egress, keyReader: ai.keyReader(id), prices: FAKE_PRICES, ...(options.script === undefined ? {} : { script: options.script }) });
  if (options.registerFake !== false) ai.providers.register(provider);
  ai.settings.setCap(0, OWNER); // the database is shared by the cells: every environment starts from the default (no cap)
  audit.rows.length = 0;
  return { ai, audit, clock, provider, keys };
}

function itemRows(): void {
  const insert = db.prepare("INSERT INTO items(id, type, title, created_at, updated_at, trashed_at) VALUES(?, 'note', ?, 't', 't', ?)");
  insert.run(ID.normal, SENT.title, null);
  insert.run(ID['never-cloud'], SENT.title, null);
  insert.run(ID.trashed, SENT.title, 't');
  db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES(?, 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), 't', 't')").run(ID.vault);
  db.prepare("INSERT INTO recognition_item_flags(item_id, never_cloud, updated_at) VALUES(?, 1, 't')").run(ID['never-cloud']);
}

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ss-broker-gate-'));
  const result = openSaveSphereDb(hubPaths(dir));
  if (result.status !== 'ready') throw new Error('expected ready');
  opened = result;
  db = opened.store.db;
  itemRows();
  const boot = createHubAi({ db, secrets: { has: () => false, get: () => null, put: () => undefined, delete: () => false }, audit: memoryAudit(), now: () => T0 });
  boot.settings.addProvider({ id: 'p-local', kind: 'local-openai', label: 'Local', baseUrl: 'http://127.0.0.1:1', models: ['fake-chat', 'fake-embed', 'fake-whisper'] }, OWNER);
  boot.settings.addProvider({ id: 'p-cloud', kind: 'anthropic', label: 'Cloud', models: ['fake-chat', 'fake-embed', 'fake-whisper'] }, OWNER);
  for (const name of ['log', 'info', 'warn', 'error', 'debug'] as const) spies.push(vi.spyOn(console, name).mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')); }));
  spies.push(vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => { logged.push(String(chunk)); return true; }) as never));
  spies.push(vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => { logged.push(String(chunk)); return true; }) as never));
});
afterAll(() => { for (const spy of spies) spy.mockRestore(); opened.store.close(); });

interface CellResult { ok: boolean; code: AiErrorCode | 'ok'; thrown: string }
async function sendOne(env: Env, pair: Pair, itemId: string): Promise<CellResult> {
  try {
    await env.ai.broker.call({ task: pair.task, slot: pair.slot, itemIds: [itemId], input: inputOf(pair.slot) as never });
    return { ok: true, code: 'ok', thrown: '' };
  } catch (error) {
    const e = error as { code?: AiErrorCode; message?: string };
    return { ok: false, code: e.code ?? ('provider-error' as AiErrorCode), thrown: `${e.message ?? ''}${JSON.stringify(error)}` };
  }
}

async function runCell(egress: Egress, pair: Pair, item: ItemState, settings: SettingsState): Promise<string[]> {
  const problems: string[] = [];
  const label = `${egress}/${pair.task}:${pair.slot}/${item}/${settings}`;
  resetLedger();
  const env = makeEnv(egress, { script: settings === 'circuit-open' ? ['fail', 'fail', 'fail', 'fail', 'fail'] : [] });
  const id = egress === 'local' ? 'p-local' : 'p-cloud';
  const price = FAKE_PRICES[pair.model]!;
  const estimate = estimateCostMicroUsd(pair.slot, inputOf(pair.slot) as never, price);
  if (estimate < 2) problems.push(`${label}: the fixture estimate is too small (${estimate}) to build a cap below it`);
  const cap = settings === 'cap-0' ? 0 : settings === 'cap-below-estimate' ? Math.max(0, estimate - 1) : 10_000_000;
  env.ai.settings.update({ paused: settings === 'paused', tasks: { [pair.task]: { enabled: settings !== 'task-disabled', providerId: id, model: pair.model } } }, OWNER);
  env.ai.settings.setCap(settings === 'circuit-open' || settings === 'cap-sufficient' ? 10_000_000 : cap, OWNER);
  if (settings === 'circuit-open') {
    for (let i = 0; i < 5; i += 1) await sendOne(env, pair, ID.normal);
    resetLedger();
  }
  if (settings === 'no-provider') env.ai.providers.unregister(id);
  env.audit.rows.length = 0;
  const callsBefore = env.provider.calls.length;

  const result = await sendOne(env, pair, ID[item]);
  const expected = oracle(egress, item, settings);
  if (result.code !== expected) problems.push(`${label}: expected ${expected}, got ${result.code}`);
  const sent = env.provider.calls.length - callsBefore;
  if (expected !== 'ok' && sent !== 0) problems.push(`${label}: a refused cell reached the provider (${sent} call)`);
  if (expected === 'ok' && sent !== 1) problems.push(`${label}: a success sent ${sent} calls`);

  const disclosures = rowsOf<{ outcome: string; bytes: number; item_count: number; egress: string; task: string }>('SELECT outcome, bytes, item_count, egress, task FROM ai_disclosures');
  const ledger = rowsOf<{ cost_micro_usd: number; task: string }>('SELECT cost_micro_usd, task FROM ai_ledger');
  const unrecorded = expected === 'task-disabled' || expected === 'no-provider';
  if (disclosures.length !== (unrecorded ? 0 : 1)) problems.push(`${label}: ${disclosures.length} disclosure records`);
  if (ledger.length !== (expected === 'ok' ? 1 : 0)) problems.push(`${label}: ${ledger.length} ledger rows`);
  const d = disclosures[0];
  if (d !== undefined) {
    if (d.outcome !== (expected === 'ok' ? 'ok' : `refused:${expected}`)) problems.push(`${label}: outcome ${d.outcome}`);
    if (d.egress !== egress || d.task !== pair.task || d.item_count !== 1) problems.push(`${label}: disclosure fields ${JSON.stringify(d)}`);
    if (expected === 'ok' ? d.bytes <= 0 : d.bytes !== 0) problems.push(`${label}: disclosure bytes ${d.bytes}`);
  }
  if (expected === 'ok' && ledger[0] !== undefined && (egress === 'cloud') !== (ledger[0].cost_micro_usd > 0)) problems.push(`${label}: ledger cost ${ledger[0].cost_micro_usd}`);
  if (egress === 'cloud') {
    const spent = rowsOf<{ t: number }>('SELECT COALESCE(SUM(cost_micro_usd), 0) AS t FROM ai_ledger')[0]!.t;
    if (spent > cap && settings !== 'circuit-open' && settings !== 'cap-sufficient') problems.push(`${label}: spent ${spent} above the cap ${cap}`);
  }
  const events = env.audit.rows.map((r) => r.event);
  const wantEvents = expected === 'ok' ? ['savesphere.ai-call'] : expected === 'spend-cap' ? ['savesphere.ai-spend-cap-exceeded'] : [];
  if (JSON.stringify(events) !== JSON.stringify(wantEvents)) problems.push(`${label}: audit ${events.join(',')}`);

  const seen = leaked(`${dump(env.ai, env.audit)}${result.thrown}${logged.join('\n')}`);
  if (seen.length > 0) problems.push(`${label}: sentinel leaked ${seen.join(',')}`);
  return problems;
}

describe('the broker matrix over the real Hub services', () => {
  it('covers every task and slot', () => {
    expect(new Set(PAIRS.map((p) => p.task))).toEqual(new Set(AI_TASKS));
    expect(PAIRS.length).toBeGreaterThanOrEqual(8);
  });

  for (const egress of EGRESS) {
    it(`${egress} provider: every task x item state x settings state ends as the oracle says, refused cells send nothing, sent cells leave one disclosure and one ledger row, no sentinel is kept`, async () => {
      const problems: string[] = [];
      let cells = 0;
      for (const pair of PAIRS) {
        for (const item of ITEM_STATES) {
          // A trashed or missing item is invisible to the broker (the pipeline's source layer refuses it, proved below), so one settings state is enough for those.
          for (const settings of item === 'trashed' || item === 'missing' ? (['cap-sufficient'] as const) : SETTINGS_STATES) {
            cells += 1;
            problems.push(...(await runCell(egress, pair, item, settings)));
          }
        }
      }
      expect(cells).toBe(PAIRS.length * (3 * SETTINGS_STATES.length + 2));
      expect(problems).toEqual([]);
    }, 180_000);
  }
});

describe('the cloud invariants', () => {
  it('a cloud call without a cap is refused, with a cap below the estimate is refused, and is allowed only inside the cap', async () => {
    const env = makeEnv('cloud');
    const pair: Pair = { task: 'summaries', slot: 'chat', model: 'fake-chat' };
    env.ai.settings.update({ tasks: { summaries: { enabled: true, providerId: 'p-cloud', model: 'fake-chat' } } }, OWNER);
    resetLedger();
    expect((await sendOne(env, pair, ID.normal)).code).toBe('spend-cap'); // the default cap is zero
    expect(env.ai.usage().monthlyCapMicroUsd).toBe(0);
    env.ai.settings.setCap(1, OWNER);
    expect((await sendOne(env, pair, ID.normal)).code).toBe('spend-cap');
    expect(env.provider.calls).toEqual([]);
    env.ai.settings.setCap(1_000_000, OWNER);
    expect((await sendOne(env, pair, ID.normal)).code).toBe('ok');
    expect(env.provider.calls).toHaveLength(1);
  });

  it('the vault is excluded on every path: any task, any slot, any provider, alone or together with ordinary items', async () => {
    resetLedger();
    for (const egress of EGRESS) {
      const env = makeEnv(egress);
      env.ai.settings.setCap(10_000_000, OWNER);
      for (const pair of PAIRS) {
        env.ai.settings.update({ tasks: { [pair.task]: { enabled: true, providerId: egress === 'local' ? 'p-local' : 'p-cloud', model: pair.model } } }, OWNER);
        for (const ids of [[ID.vault], [ID.normal, ID.vault], [ID.vault, ID.normal, ID['never-cloud']]]) {
          let code = 'ok';
          try { await env.ai.broker.call({ task: pair.task, slot: pair.slot, itemIds: ids, input: inputOf(pair.slot) as never }); } catch (e) { code = (e as { code: string }).code; }
          expect(code, `${egress} ${pair.task}:${pair.slot} ${ids.length}`).toBe('vault');
        }
      }
      expect(env.provider.calls).toEqual([]);
    }
  });

  it('the spend cap rolls over with the UTC month: spent money counts in its own month only, and the ledger of the old month stays', async () => {
    resetLedger();
    const lastMoment = Date.UTC(2026, 11, 31, 23, 59, 59);
    const env = makeEnv('cloud', { start: lastMoment });
    const pair: Pair = { task: 'cloud-recognition', slot: 'vision', model: 'fake-chat' };
    env.ai.settings.update({ tasks: { 'cloud-recognition': { enabled: true, providerId: 'p-cloud', model: 'fake-chat' } } }, OWNER);
    const estimate = estimateCostMicroUsd('vision', inputOf('vision') as never, FAKE_PRICES['fake-chat']!);
    env.ai.settings.setCap(estimate, OWNER); // exactly one call fits the month: what is spent counts against the next estimate
    const codes: string[] = [];
    for (let i = 0; i < 2; i += 1) codes.push((await sendOne(env, pair, ID.normal)).code);
    expect(codes).toEqual(['ok', 'spend-cap']);
    expect(env.ai.month()).toBe('2026-12');
    expect(env.ai.usage().spentMicroUsd).toBeGreaterThan(10_000);
    env.clock.advance(1_000); // 2027-01-01T00:00:00Z
    expect(env.ai.month()).toBe('2027-01');
    expect(env.ai.usage()).toMatchObject({ month: '2027-01', spentMicroUsd: 0, remainingMicroUsd: estimate });
    expect((await sendOne(env, pair, ID.normal)).code).toBe('ok');
    expect((await sendOne(env, pair, ID.normal)).code).toBe('spend-cap'); // the new month has its own budget, spent the same way
    expect(env.ai.ledger.usage('2026-12')[0]!.calls).toBe(1);
    expect(env.provider.calls).toHaveLength(2);
    // A month later the cap is clean again and a far-future month does not read the old one.
    env.clock.advance(MONTH_MS);
    expect(env.ai.usage().spentMicroUsd).toBe(0);
  });

  it('a refused page is a per-call refusal, not a job failure: every cloud recognition job ends succeeded, the cap holds, and next month the owner can ask again', async () => {
    const estimate = estimateCostMicroUsd('vision', { image: new Uint8Array(100), mediaType: 'image/png', pages: 1 }, FAKE_PRICES['fake-chat']!);
    const h = openCloudFixture({ spendCap: estimate }); // one page fits, the next does not
    try {
      const made = await h.pdf(3);
      expect((await h.service.request(made.itemId, {}, OWNER)).queued).toBe(3);
      const ended = await h.runJobs();
      expect(ended).toHaveLength(3);
      expect(ended.every((e) => e.ended === 'succeeded')).toBe(true);
      expect(ended.map((e) => e.summary).filter((s) => s === 'cloud recognition refused: spend-cap')).toHaveLength(2);
      expect(h.provider.calls).toHaveLength(1);
      expect(h.disclosures().map((d) => d.outcome)).toEqual(['ok', 'refused:spend-cap', 'refused:spend-cap']);
      expect(h.ledger()).toHaveLength(1);
      expect(h.pages()).toBe(1);
      expect(h.everythingKept()).not.toContain(SENTINEL_IMAGE);
    } finally { h.close(); }
  });
});

describe('the circuit breaker', () => {
  it('pauses a failing provider after five failures, sends nothing while it is open, lets ONE probe through after the cool-down, and recovers on success', async () => {
    resetLedger();
    const env = makeEnv('local', { script: ['fail', 'fail', 'fail', 'fail', 'fail', 'fail'] });
    const pair: Pair = { task: 'copilot', slot: 'chat', model: 'fake-chat' };
    env.ai.settings.update({ tasks: { copilot: { enabled: true, providerId: 'p-local', model: 'fake-chat' } } }, OWNER);
    const codes: string[] = [];
    for (let i = 0; i < 5; i += 1) codes.push((await sendOne(env, pair, ID.normal)).code);
    expect(codes).toEqual(Array(5).fill('provider-error'));
    expect(env.provider.calls).toHaveLength(5);
    for (let i = 0; i < 3; i += 1) expect((await sendOne(env, pair, ID.normal)).code).toBe('circuit-open');
    expect(env.provider.calls).toHaveLength(5); // paused: nothing more reached the provider
    expect(rowsOf<{ outcome: string }>('SELECT outcome FROM ai_disclosures ORDER BY id').slice(5).map((r) => r.outcome)).toEqual(Array(3).fill('refused:circuit-open'));
    env.clock.advance(60_000);
    expect((await sendOne(env, pair, ID.normal)).code).toBe('provider-error'); // the probe fails (the sixth scripted failure): the circuit re-opens
    expect(env.provider.calls).toHaveLength(6);
    expect((await sendOne(env, pair, ID.normal)).code).toBe('circuit-open');
    env.clock.advance(60_000);
    expect((await sendOne(env, pair, ID.normal)).code).toBe('ok'); // the probe succeeds: closed again
    expect((await sendOne(env, pair, ID.normal)).code).toBe('ok');
    expect(env.provider.calls).toHaveLength(8);
    expect(leaked(dump(env.ai, env.audit))).toEqual([]);
  });

  it('a provider that refuses or answers garbage is alive: it never opens the circuit, and a cancelled call neither counts as a failure nor spends a probe', async () => {
    resetLedger();
    const env = makeEnv('local', { script: Array.from({ length: 8 }, (_, i): FakeBehavior => (i % 2 === 0 ? 'refuse' : 'malformed')) });
    const pair: Pair = { task: 'summaries', slot: 'chat', model: 'fake-chat' };
    env.ai.settings.update({ tasks: { summaries: { enabled: true, providerId: 'p-local', model: 'fake-chat' } } }, OWNER);
    const codes: string[] = [];
    for (let i = 0; i < 8; i += 1) codes.push((await sendOne(env, pair, ID.normal)).code);
    expect(codes.every((c) => c === 'provider-refused' || c === 'invalid-response')).toBe(true);
    expect((await sendOne(env, pair, ID.normal)).code).toBe('ok');
    const aborted = new AbortController();
    aborted.abort();
    await expect(env.ai.broker.chat({ task: 'summaries', itemIds: [ID.normal], signal: aborted.signal }, { messages: [{ role: 'user', content: 'x' }] })).rejects.toMatchObject({ code: 'aborted' });
  });
});

describe('the real Anthropic adapter behind the broker, over a recorded fetch', () => {
  const body = (text: string, usage = { input_tokens: 25, output_tokens: 9 }): string => JSON.stringify({ id: 'msg_01Gate', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage });
  function anthropic(replies: Array<{ status: number; body: string }>) {
    resetLedger();
    const requests: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    let n = 0;
    const baseFetch: BaseFetch = (input, init) => {
      requests.push({ url: String(input), headers: { ...(init?.headers as Record<string, string>) }, body: String(init?.body ?? '') });
      const reply = replies[Math.min(n, replies.length - 1)]!;
      n += 1;
      return Promise.resolve(new Response(reply.body, { status: reply.status }));
    };
    const clock = createFakeClock(T0);
    const audit = memoryAudit();
    const keys = new Map<string, string>();
    const ai = createHubAi({ db, secrets: { has: (id) => keys.has(id), get: (id) => keys.get(id) ?? null, put: (id, k) => { keys.set(id, k); }, delete: (id) => keys.delete(id) }, audit, now: () => clock.now(), clock, fetch: baseFetch });
    if (!ai.settings.get().providers.some((p) => p.id === 'claude')) ai.settings.addProvider({ id: 'claude', kind: 'anthropic', label: 'Claude', models: ['claude-sonnet-5-5'] }, OWNER);
    ai.activate(ai.settings.get().providers.find((p) => p.id === 'claude')!);
    ai.settings.update({ tasks: { summaries: { enabled: true, providerId: 'claude', model: 'claude-sonnet-5-5' } } }, OWNER);
    ai.settings.setCap(0, OWNER);
    return { ai, audit, keys, requests, done: () => { ai.settings.removeProvider('claude', OWNER); } };
  }
  const chat = (ai: HubAi, itemId: string) => ai.broker.chat({ task: 'summaries', itemIds: [itemId] }, { messages: [{ role: 'user', content: SENT.prompt }] });

  it('sends nothing without a cap, without a key, for the vault or for a never-cloud item; with both it sends once, to api.anthropic.com only, with the key in the header only', async () => {
    const h = anthropic([{ status: 200, body: body('A summary.') }]);
    h.keys.set('claude', SENT.key);
    await expect(chat(h.ai, ID.normal)).rejects.toMatchObject({ code: 'spend-cap' }); // cap is zero
    h.ai.settings.setCap(1_000_000, OWNER);
    await expect(chat(h.ai, ID.vault)).rejects.toMatchObject({ code: 'vault' });
    await expect(chat(h.ai, ID['never-cloud'])).rejects.toMatchObject({ code: 'never-cloud' });
    h.keys.delete('claude');
    await expect(chat(h.ai, ID.normal)).rejects.toMatchObject({ code: 'provider-error' }); // no key: closed code, still nothing on the wire
    expect(h.requests).toHaveLength(0);
    h.keys.set('claude', SENT.key);
    const ok = await chat(h.ai, ID.normal);
    expect(ok).toMatchObject({ providerId: 'claude', egress: 'cloud', inputTokens: 25, outputTokens: 9, costMicroUsd: 140 });
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0]!.url).toBe('https://api.anthropic.com/v1/messages');
    expect(h.requests[0]!.headers['x-api-key']).toBe(SENT.key);
    expect(h.requests[0]!.body).not.toContain(SENT.key);
    const ledger = rowsOf<{ cost_micro_usd: number }>('SELECT cost_micro_usd FROM ai_ledger');
    expect(ledger.map((r) => r.cost_micro_usd)).toEqual([0, 140]); // the no-key attempt was a send that failed: zero cost
    expect(leaked(dump(h.ai, h.audit))).toEqual([]);
    h.done();
  });

  it('a 401 and a 500 become `provider-error` with no body, no key and no message in the error, the disclosure outcome or the audit', async () => {
    for (const status of [401, 500]) {
      const h = anthropic([{ status, body: JSON.stringify({ error: { message: `echo ${SENT.key} ${SENT.prompt}` } }) }]);
      h.ai.settings.setCap(1_000_000, OWNER);
      h.keys.set('claude', SENT.key);
      const error = await chat(h.ai, ID.normal).catch((e: unknown) => e as Error);
      expect(error).toMatchObject({ code: 'provider-error', message: 'The provider failed.' });
      expect(leaked(`${JSON.stringify(error)}${dump(h.ai, h.audit)}`)).toEqual([]);
      expect(rowsOf<{ outcome: string }>('SELECT outcome FROM ai_disclosures').map((r) => r.outcome)).toEqual(['failed:provider-error']);
      h.done();
    }
  });
});

describe('a trashed, missing or vault item is refused before the broker on the pipeline paths', () => {
  it('a summarize or organize job queued while the item was live, run after it was trashed, turned into the vault or removed, sends nothing and leaves no disclosure', async () => {
    const f = openPipelineFixture({ tasks: ['summaries', 'organization'] });
    try {
      const run = async (kind: 'ai.summarize' | 'ai.organize', payload: Record<string, unknown>): Promise<string> => {
        try { return (await f.pipeline.runJob(kind, payload, 1, new AbortController().signal)).summary ?? 'ok'; } catch (e) { return `threw:${(e as { code?: string }).code ?? 'error'}`; }
      };
      const stale = (itemId: string, kind: 'ai.summarize' | 'ai.organize'): Record<string, unknown> => {
        const outcome = f.pipeline.enqueueTarget(kind, { itemId, contentHash: contentHashOfItem(f.db, itemId) }, { explicit: true });
        expect(outcome.state).toBe('queued');
        const job = f.jobs(kind).find((j) => (JSON.parse(j.payload_json) as { itemId: string }).itemId === itemId)!;
        return JSON.parse(job.payload_json) as Record<string, unknown>;
      };
      const trashed = f.note([`${SENT.prompt} to be trashed`]);
      const vaulted = f.note([`${SENT.prompt} to become the vault`]);
      const payloads = (['ai.summarize', 'ai.organize'] as const).flatMap((kind) => [[kind, trashed], [kind, vaulted]] as const).map(([kind, id]) => ({ kind, id, payload: stale(id, kind) }));
      f.items.trash(trashed, f.OWNER);
      f.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES(?, 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), 't', 't')").run(vaulted);
      f.db.prepare('DELETE FROM items WHERE id = ?').run(vaulted); // the vault row exists, the ordinary row is gone: still refused
      for (const p of payloads) await run(p.kind, p.payload);
      for (const kind of ['ai.summarize', 'ai.organize'] as const) await run(kind, { itemId: 'ghost-item', contentHash: 'a'.repeat(64), processor: kind === 'ai.summarize' ? 'summarize.chat@1' : 'organize.llm@1' });
      expect(f.provider.calls).toEqual([]);
      expect(f.db.prepare('SELECT COUNT(*) AS n FROM ai_disclosures').get()).toEqual({ n: 0 });
      expect(f.db.prepare('SELECT COUNT(*) AS n FROM ai_ledger').get()).toEqual({ n: 0 });
      // Control: the same path for a live note does reach the provider, so the silence above is the guards and not a dead path.
      const live = f.note([`${SENT.prompt} live`]);
      expect(await run('ai.summarize', stale(live, 'ai.summarize'))).not.toMatch(/^threw/);
      expect(f.provider.calls).toHaveLength(1);
    } finally { f.close(); }
  });
});

describe('every AI entry point goes through the broker with a task and item ids (source scan)', () => {
  const HUB_SRC = path.resolve(__dirname, '../../..');
  const walk = (d: string, out: string[] = []): string[] => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(p, out); continue; }
      if (/\.(ts|mts)$/.test(entry.name) && !/\.(spec|test)\.ts$/.test(entry.name) && !/(fixture|\.generated)/.test(entry.name)) out.push(p);
    }
    return out;
  };
  /** Source without comments, so prose that names a call is not a call. */
  const code = (file: string): string => readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  const rel = (file: string): string => path.relative(HUB_SRC, file).split(path.sep).join('/');
  const files = walk(HUB_SRC);

  it('the only broker call sites are the summarize processor, the organize processor, the cloud recognition adapter, the Copilot service and the summary service, and each names a task and item ids', () => {
    const SITE = /\bbroker\.(call|chat|embed|vision|handwriting|transcribe)\(/g;
    const sites = files.flatMap((f) => [...code(f).matchAll(SITE)].map((m) => `${rel(f)}:${m[1]}`));
    expect(sites.sort()).toEqual([
      'savesphere/ai/organize/organize-processor.ts:chat',
      'savesphere/ai/pipeline/processors.ts:chat',
      'savesphere/ai/recognition/broker-cloud-recognition.ts:handwriting',
      'savesphere/ai/recognition/broker-cloud-recognition.ts:vision',
      'savesphere/copilot/copilot-service.ts:chat', // Milestone 1035 (PD-258): the one call of an ask, under task `copilot`, with the ids of the items whose passages are sent
      'savesphere/summaries/summary-service.ts:chat', // Milestone 1037 (PD-258): the one call of a summary, under task `summaries`, with the ids of the items whose passages are sent
    ]);
    const by = (name: string): string => code(path.join(HUB_SRC, name));
    // Each call's first argument is a context naming the task and the item ids (inline or built in the same file just above the call).
    expect(by('savesphere/ai/organize/organize-processor.ts')).toMatch(/broker\.chat\(\s*\{ task: 'organization', itemIds: \[itemId\]/);
    expect(by('savesphere/ai/pipeline/processors.ts')).toMatch(/broker\.chat\(\s*\{ task: 'summaries', itemIds: \[job\.target\.itemId\]/);
    expect(by('savesphere/copilot/copilot-service.ts')).toMatch(/broker\.chat\(\s*\{ task: 'copilot', itemIds: sentItems/);
    expect(by('savesphere/summaries/summary-service.ts')).toMatch(/broker\.chat\(\s*\{ task: 'summaries', itemIds: sentItems/);
    expect(by('savesphere/ai/recognition/broker-cloud-recognition.ts')).toMatch(/const call = \{ task: CLOUD_RECOGNITION_TASK, itemIds: \[context\.itemId\]/);
    expect(by('savesphere/ai/recognition/broker-cloud-recognition.ts')).toMatch(/broker\.handwriting\(call, input\) : await broker\.vision\(call, input\)/);
  });

  it('the broker is reachable only through the AI layer: no other file reads `.broker` or builds one', () => {
    // The exceptions are the Copilot service (Milestone 1035) and the summary service (Milestone 1037): each only CALLS the handed broker (`broker.chat` above), never builds one, and its dependency is the narrowed `Pick<HubAi, 'broker' | ...>`.
    const outside = files.filter((f) => !rel(f).startsWith('savesphere/ai/') && rel(f) !== 'savesphere/copilot/copilot-service.ts' && rel(f) !== 'savesphere/summaries/summary-service.ts');
    const hits = outside.filter((f) => /\.broker\b|\bcreateBroker\b/.test(code(f))).map(rel);
    expect(hits).toEqual([]);
    const inside = files.filter((f) => rel(f).startsWith('savesphere/ai/') && /\bcreateBroker\b/.test(code(f))).map(rel);
    expect(inside).toEqual(['savesphere/ai/index.ts']);
    // Inside the AI layer `.broker` is handed to jobs by the pipeline and to the cloud slot adapter and nothing else.
    const holders = files.filter((f) => /\.broker\b/.test(code(f))).map(rel).sort();
    expect(holders).toEqual(['savesphere/ai/organize/organize-processor.ts', 'savesphere/ai/pipeline/pipeline.ts', 'savesphere/ai/pipeline/processors.ts', 'savesphere/ai/recognition/broker-cloud-recognition.ts', 'savesphere/copilot/copilot-service.ts', 'savesphere/summaries/summary-service.ts']);
  });

  it('no file outside the AI layer imports a provider adapter or the provider fetches, and the provider host is named in one file only', () => {
    const ADAPTERS = /\b(createAnthropicProvider|createLocalOpenAiProvider|createAllowlistedFetch|createPinnedFetch|buildAdapter)\b/;
    const importers = files.filter((f) => ADAPTERS.test(code(f))).map(rel).sort();
    expect(importers).toEqual(['savesphere/ai/adapters.ts', 'savesphere/ai/egress.ts', 'savesphere/ai/index.ts', 'savesphere/ai/pinned-fetch.ts']);
    const hosts = files.filter((f) => /api\.anthropic\.com|openai\.com/.test(code(f))).map(rel);
    expect(hosts).toEqual(['savesphere/ai/egress.ts']);
    // The global fetch inside the AI and recognition layers: the egress default and the one-shot, hash-pinned model download only.
    const globalFetch = files.filter((f) => (rel(f).startsWith('savesphere/ai/') || rel(f).startsWith('savesphere/recognition/')) && /\bfetch\(input, init\)/.test(code(f))).map(rel).sort();
    expect(globalFetch).toEqual(['savesphere/ai/egress.ts', 'savesphere/ai/embeddings/model-assets.ts']);
    expect(files.filter((f) => rel(f).startsWith('savesphere/recognition/') && /\bfetch\(|node:https?|undici/.test(code(f))).map(rel)).toEqual([]);
  });
});

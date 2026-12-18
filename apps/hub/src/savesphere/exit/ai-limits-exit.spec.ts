import { afterEach, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { COPILOT_LIMITS, buildCopilotPrompt, createFakeClock } from '@dude-devtools/savesphere-ai';
import type { FakeClock } from '@dude-devtools/savesphere-ai';
import { SAVESPHERE_COPILOT_LIMITS, SAVESPHERE_SUMMARY_LIMITS, SaveSphereCopilotAskRequest } from '@dude-devtools/contracts/hub';
import { SaveSphereError } from '../context.js';
import { setNeverCloud } from '../recognition/cloud-slot.js';
import { CopilotRefusal } from '../copilot/copilot-service.js';
import { SummaryRefusal } from '../summaries/summary-service.js';
import { openCopilotFixture } from '../copilot/copilot-fixture.js';
import type { CopilotFixture } from '../copilot/copilot-fixture.js';
import { openSummariesFixture } from '../summaries/summaries-fixture.js';
import type { SummariesFixture } from '../summaries/summaries-fixture.js';

/**
 * The AI limits at their edges (32-SS5, Milestone 1046, PD-252, PD-258, PD-265): every limit the plan states for the Copilot and the summaries, driven through the REAL services (the real broker, the real hybrid
 * search over a real `savesphere.db`, the real thread store) with a FAKE chat provider. Each row has the edge value that passes and the value just past it that does not, and a refused call must leave the provider's
 * call log untouched. Track C's own limits (the embedding and transcription caps, the organization input cap, the circuit breaker at the broker) are proved by `ai/gate/*`; this file asserts only what Track D added
 * (the Copilot, summaries and related items), plus the broker rows the Copilot inherits (the cap at exactly the cap, paused, the never-send-to-cloud flag, the breaker's open and half-open states, the per-provider
 * semaphore, the deadline and a caller's abort) because the gate said "limits" and they are the ones a Copilot question meets first.
 *
 * Observation recorded by this suite (not changed): `COPILOT_LIMITS.maxHistoryTurns` (6) bounds the prior chat MESSAGES carried into a prompt, so it carries three question-and-answer pairs. The plan's "history 6
 * turns" is read here as six messages, the as-built meaning of the constant.
 */
const OWNER = { kind: 'owner' as const, id: 'owner-1' };
const uid = (n: number): string => `01890000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const WORD = 'sourdough';

let fx: CopilotFixture | SummariesFixture | undefined;
afterEach(() => { fx?.close(); fx = undefined; });
/** Each helper closes the fixture a test opened before (a test uses its fixtures one after the other). */
const open = (options: Parameters<typeof openCopilotFixture>[0] = {}): CopilotFixture => { fx?.close(); const f = openCopilotFixture(options); fx = f; return f; };
const openSummaries = (): SummariesFixture => { fx?.close(); const f = openSummariesFixture(); fx = f; return f; };

/** `count` notes each with one passage of `chars` characters that contains the search word. */
function seedNotes(f: CopilotFixture, count: number, chars: number, offset = 100): string[] {
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const id = uid(offset + i);
    const head = `${WORD} note ${String(i)} `;
    f.addItem(id, { title: `Note ${String(i)}`, blocks: [{ blockId: 'b1', text: (head + 'lorem ipsum '.repeat(Math.ceil(chars / 12))).slice(0, chars) }] });
    ids.push(id);
  }
  return ids;
}

const reasonOf = async (work: Promise<unknown>): Promise<string> => {
  try { await work; return 'ok'; } catch (error) { return error instanceof CopilotRefusal || error instanceof SummaryRefusal ? error.reason : error instanceof SaveSphereError ? error.code : `error:${String(error)}`; }
};
const until = async (condition: () => boolean, label: string): Promise<void> => {
  for (let i = 0; i < 400; i += 1) { if (condition()) return; await new Promise((resolve) => setTimeout(resolve, 5)); }
  throw new Error(`timed out waiting for ${label}`);
};
const count = (f: CopilotFixture, table: string): number => (f.rows<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)[0] as { n: number }).n;

describe('the Copilot: passages, the token budget, the question and the history', () => {
  it('sends 20 passages when exactly 20 match and still 20 when 21 do, as handles 1 to 20 and no 21', async () => {
    const f = open();
    seedNotes(f, 20, 200);
    f.answer.current = f.reply({ answer: 'ok' });
    const exact = await f.service.preview({ question: WORD });
    expect(exact).toMatchObject({ passageCount: 20, droppedPassages: 0 });
    await f.service.ask({ question: WORD }, OWNER);
    const sentExact = f.prompts[0]!.messages[f.prompts[0]!.messages.length - 1]!.content;
    expect((sentExact.match(/^\[\[\d+\]\] /gm) ?? []).length).toBe(20);
    expect(sentExact).toContain('[[20]] ');

    seedNotes(f, 1, 200, 500);
    const over = await f.service.preview({ question: WORD });
    expect(over.passageCount).toBe(COPILOT_LIMITS.maxPassages);
    await f.service.ask({ question: WORD }, OWNER);
    const sentOver = f.prompts[1]!.messages[f.prompts[1]!.messages.length - 1]!.content;
    expect((sentOver.match(/^\[\[\d+\]\] /gm) ?? []).length).toBe(20);
    expect(sentOver).not.toContain('[[21]] ');
  });

  it('keeps the whole prompt within 24,000 tokens: the lowest-ranked passages are dropped, never the budget exceeded, and a set that fits loses none', async () => {
    const f = open();
    seedNotes(f, 20, 4_000);
    const fits = await f.service.preview({ question: WORD });
    expect(fits.estimatedInputTokens).toBeLessThanOrEqual(COPILOT_LIMITS.maxInputTokens);
    expect(fits).toMatchObject({ passageCount: 20, droppedPassages: 0 });
    const calls = f.provider.calls.length;

    const big = open();
    seedNotes(big, 20, COPILOT_LIMITS.maxPassageChars);
    const over = await big.service.preview({ question: WORD });
    expect(over.estimatedInputTokens).toBeLessThanOrEqual(COPILOT_LIMITS.maxInputTokens);
    expect(over.droppedPassages).toBeGreaterThan(0);
    expect(over.passageCount + over.droppedPassages).toBe(20);
    // The edge, computed from the prompt builder itself: the number of 8,000-character passages that fit is exactly what the service sends.
    const text = 'x'.repeat(COPILOT_LIMITS.maxPassageChars);
    let fit = 0;
    while (fit < 20 && buildCopilotPrompt({ delimiter: 'd'.repeat(32), question: WORD, passages: Array.from({ length: fit + 1 }, () => ({ text })) }).dropped.length === 0) fit += 1;
    expect(fit).toBeGreaterThan(0);
    expect(fit).toBeLessThan(20);
    big.answer.current = big.reply({ answer: 'ok' });
    const answered = await big.service.ask({ question: WORD }, OWNER);
    expect(answered.disclosure.passageCount).toBeLessThanOrEqual(fit + 1); // the passage text differs from `x`s only in its head, so the estimate may fit one more
    expect(answered.disclosure.passageCount).toBeGreaterThanOrEqual(fit - 1);
    expect(answered.disclosure.inputTokens).toBeGreaterThan(0);
    void calls;
  });

  it('accepts a question of exactly 2,000 characters and the route schema refuses 2,001', async () => {
    expect(SAVESPHERE_COPILOT_LIMITS.questionChars).toBe(COPILOT_LIMITS.maxQuestionChars);
    expect(Value.Check(SaveSphereCopilotAskRequest, { question: 'q'.repeat(2_000) })).toBe(true);
    expect(Value.Check(SaveSphereCopilotAskRequest, { question: 'q'.repeat(2_001) })).toBe(false);
    expect(Value.Check(SaveSphereCopilotAskRequest, { question: '' })).toBe(false);
    const f = open();
    seedNotes(f, 3, 200);
    f.answer.current = f.reply({ answer: 'ok' });
    const long = `${WORD} ${'q'.repeat(2_000 - WORD.length - 1)}`;
    expect(long).toHaveLength(2_000);
    expect(await reasonOf(f.service.ask({ question: long, allowGeneralKnowledge: true }, OWNER))).toBe('ok');
    // A question the schema would have refused is still bounded by the prompt builder (a caller that skips the route cannot enlarge the prompt).
    await f.service.ask({ question: `${WORD} ${'z'.repeat(5_000)}`, allowGeneralKnowledge: true }, OWNER);
    const last = f.prompts[f.prompts.length - 1]!.messages.at(-1)!.content;
    expect(last.split('QUESTION: ')[1]!.length).toBeLessThanOrEqual(COPILOT_LIMITS.maxQuestionChars + 8);
  });

  it('carries at most 6 prior messages (three question-and-answer pairs), each cut to 1,500 characters', async () => {
    const f = open();
    seedNotes(f, 3, 200);
    f.answer.current = f.reply({ answer: 'a'.repeat(3_000) });
    const first = await f.service.ask({ question: `${WORD} one` }, OWNER);
    for (let turn = 2; turn <= 8; turn += 1) await f.service.ask({ question: `${WORD} turn ${String(turn)}`, threadId: first.threadId }, OWNER);
    expect(f.service.getThread(first.threadId).turns).toBe(8);
    const last = f.prompts[f.prompts.length - 1]!.messages;
    expect(last.map((m) => m.role)).toEqual(['system', ...Array.from({ length: COPILOT_LIMITS.maxHistoryTurns }, (_unused, i) => (i % 2 === 0 ? 'user' : 'assistant')), 'user']);
    // The oldest carried question is turn 5's (turns 5, 6 and 7 are the last three before turn 8).
    expect(last[1]!.content).toContain('turn 5');
    for (const message of last.slice(1, -1)) expect(message.content.length).toBeLessThanOrEqual(COPILOT_LIMITS.maxHistoryTurnChars);
    expect(last[2]!.content.length).toBe(COPILOT_LIMITS.maxHistoryTurnChars);
  });
});

describe('the Copilot: thread caps', () => {
  const seedThreads = (f: CopilotFixture, n: number, turns = 1): void => {
    const turn = { id: 't', question: 'q', answer: 'a', claims: [], source: 'general-knowledge' as const, mixed: false, hasUnsupported: false, passageCount: 0, itemCount: 0, at: '2026-12-01T00:00:00.000Z' };
    const at = (i: number): string => new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString();
    for (let i = 0; i < n; i += 1) {
      const messages = Array.from({ length: turns }, (_unused, k) => ({ ...turn, id: `t${String(k)}` }));
      f.db.prepare('INSERT INTO copilot_threads(id, title, provider_id, model, turns, messages, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)').run(`th${String(i).padStart(3, '0')}`, `T${String(i)}`, 'fake', 'm', turns, JSON.stringify(messages), at(i), at(i));
    }
  };
  const evictedEvents = (f: CopilotFixture): number => f.rows<{ payload_json: string }>("SELECT payload_json FROM audit_outbox WHERE event = 'savesphere.copilot-thread-deleted'").length;

  it('the 200th thread is created without evicting anything and the 201st evicts exactly the least recently active one', async () => {
    const f = open();
    seedNotes(f, 3, 200);
    f.answer.current = f.reply({ answer: 'ok' });
    seedThreads(f, SAVESPHERE_COPILOT_LIMITS.maxThreads - 1);
    await f.service.ask({ question: WORD }, OWNER);
    expect(count(f, 'copilot_threads')).toBe(200);
    expect(evictedEvents(f)).toBe(0);
    expect(f.service.listThreads().threads.map((t) => t.id)).toContain('th000');
    await f.service.ask({ question: `${WORD} again` }, OWNER);
    expect(count(f, 'copilot_threads')).toBe(200);
    expect(evictedEvents(f)).toBe(1);
    const ids = f.service.listThreads().threads.map((t) => t.id);
    expect(ids).not.toContain('th000');
    expect(ids).toContain('th001');
  });

  it('the 50th turn of a thread is answered and the 51st is thread-full with no retrieval, no provider call and no new row', async () => {
    const f = open();
    seedNotes(f, 3, 200);
    f.answer.current = f.reply({ answer: 'ok' });
    seedThreads(f, 1, SAVESPHERE_COPILOT_LIMITS.maxTurns - 1);
    const turn50 = await f.service.ask({ question: WORD, threadId: 'th000' }, OWNER);
    expect(turn50.turn).toBe(50);
    const calls = f.provider.calls.length;
    const disclosures = count(f, 'ai_disclosures');
    expect(await reasonOf(f.service.ask({ question: WORD, threadId: 'th000' }, OWNER))).toBe('thread-full');
    expect(f.provider.calls.length).toBe(calls);
    expect(count(f, 'ai_disclosures')).toBe(disclosures);
    expect(f.service.getThread('th000').turns).toBe(50);
    expect((await f.service.preview({ question: WORD, threadId: 'th000' })).refusal).toBe('thread-full');
  });
});

describe('summaries: coverage limits', () => {
  const COLL = 'nb';
  function notebook(f: SummariesFixture, items: number): void {
    f.addCollection(COLL, 'Notebook');
    for (let i = 0; i < items; i += 1) {
      const id = uid(1_000 + i);
      f.addItem(id, { title: `Note ${String(i)}`, blocks: [{ blockId: 'x1', text: `Passage one of note ${String(i)}` }, { blockId: 'x2', text: `Passage two of note ${String(i)}` }] });
      f.member(id, COLL);
    }
  }

  it('covers 20 items when there are exactly 20 and still 20 when there are 21, with the rest counted as candidates', async () => {
    const f = openSummaries();
    notebook(f, SAVESPHERE_SUMMARY_LIMITS.maxItems);
    f.answer.current = f.summaryReply({ summary: 'Twenty notes.' });
    const exact = await f.summaries.summarize({ kind: 'notebook', id: COLL }, OWNER);
    expect(exact.summary.covered).toMatchObject({ items: 20, passages: 20, candidateItems: 20 });
    const g = openSummaries();
    notebook(g, SAVESPHERE_SUMMARY_LIMITS.maxItems + 1);
    g.answer.current = g.summaryReply({ summary: 'More notes.' });
    const over = await g.summaries.summarize({ kind: 'notebook', id: COLL }, OWNER);
    expect(over.summary.covered).toMatchObject({ items: 20, passages: 20, candidateItems: 21 });
    expect(over.summary.covered.items).toBeLessThanOrEqual(SAVESPHERE_SUMMARY_LIMITS.maxItems);
  });

  it('accepts 12 points and refuses 13 as a bad answer, once, storing nothing', async () => {
    const f = openSummaries();
    notebook(f, 3);
    const points = (n: number) => Array.from({ length: n }, (_unused, i) => ({ text: `Point ${String(i)}`, handles: [1] }));
    f.answer.current = f.summaryReply({ summary: 'Twelve points.', points: points(SAVESPHERE_SUMMARY_LIMITS.points) });
    const ok = await f.summaries.summarize({ kind: 'notebook', id: COLL }, OWNER);
    expect(ok.summary.points).toHaveLength(12);
    const before = f.provider.calls.length;
    const stored = f.rows('SELECT * FROM derived_artifacts').length;
    f.answer.current = f.summaryReply({ summary: 'Thirteen points.', points: points(SAVESPHERE_SUMMARY_LIMITS.points + 1) });
    expect(await reasonOf(f.summaries.summarize({ kind: 'notebook', id: COLL }, OWNER))).toBe('bad-answer');
    expect(f.provider.calls.length - before).toBe(1);
    expect(f.rows('SELECT * FROM derived_artifacts').length).toBe(stored);
  });
});

describe('the spend cap, the per-item flag and the pause', () => {
  it('a cloud question at exactly the cap goes through and one micro-dollar under it is refused before any send; a local provider is never blocked by the cap', async () => {
    const f = open({ egress: 'cloud' });
    seedNotes(f, 3, 200);
    f.answer.current = f.reply({ answer: 'ok' });
    const estimate = (await f.service.preview({ question: WORD })).estimatedCostMicroUsd as number;
    expect(estimate).toBeGreaterThan(0);

    f.ai.settings.setCap(estimate - 1, OWNER);
    expect(await reasonOf(f.service.ask({ question: WORD }, OWNER))).toBe('spend-cap');
    expect(f.provider.calls).toHaveLength(0);
    expect(f.rows('SELECT outcome FROM ai_disclosures')).toEqual([{ outcome: 'refused:spend-cap' }]);
    expect(f.rows('SELECT * FROM ai_ledger')).toHaveLength(0);

    f.ai.settings.setCap(estimate, OWNER);
    const allowed = await f.service.preview({ question: WORD });
    expect(allowed).toMatchObject({ refusal: null, cap: { allowed: true, monthlyCapMicroUsd: estimate } });
    await f.service.ask({ question: WORD }, OWNER);
    expect(f.provider.calls).toHaveLength(1);

    // The month so far now counts: the same question needs spent + estimate, and a cap of one less is refused.
    const spent = f.ai.usage().spentMicroUsd;
    expect(spent).toBeGreaterThan(0);
    f.ai.settings.setCap(spent + estimate - 1, OWNER);
    expect(await reasonOf(f.service.ask({ question: WORD }, OWNER))).toBe('spend-cap');
    expect(f.provider.calls).toHaveLength(1);
    f.ai.settings.setCap(spent + estimate, OWNER);
    expect(await reasonOf(f.service.ask({ question: WORD }, OWNER))).toBe('ok');

    // Local: a zero cap and a spent month do not matter.
    const local = open();
    seedNotes(local, 3, 200);
    local.answer.current = local.reply({ answer: 'ok' });
    expect(local.ai.settings.get().monthlyCapMicroUsd).toBe(0);
    expect(await reasonOf(local.service.ask({ question: WORD }, OWNER))).toBe('ok');
  });

  it('an item marked never send to cloud is left out for a cloud provider (no sources when it is the only scope) and read by a local one', async () => {
    const cloud = open({ egress: 'cloud' });
    cloud.ai.settings.setCap(50_000_000, OWNER);
    const [secret, other] = seedNotes(cloud, 2, 200) as [string, string];
    setNeverCloud(cloud.db, secret, true, '2026-12-01T00:00:00.000Z');
    cloud.answer.current = cloud.reply({ answer: 'ok' });
    expect(await reasonOf(cloud.service.ask({ question: WORD, scope: { onlyItemId: secret } }, OWNER))).toBe('no-sources');
    expect(cloud.provider.calls).toHaveLength(0);
    const preview = await cloud.service.preview({ question: WORD });
    expect(preview.excludedNeverCloud).toBe(1);
    expect(preview.items.map((i) => i.itemId)).toEqual([other]);
    await cloud.service.ask({ question: WORD }, OWNER);
    expect(cloud.prompts[0]!.messages.map((m) => m.content).join('\n')).not.toContain('note 0 ');

    const local = open();
    const [flagged] = seedNotes(local, 1, 200) as [string];
    setNeverCloud(local.db, flagged, true, '2026-12-01T00:00:00.000Z');
    local.answer.current = local.reply({ answer: 'ok' });
    expect(await reasonOf(local.service.ask({ question: WORD, scope: { onlyItemId: flagged } }, OWNER))).toBe('ok');
  });

  it('paused refuses every question before retrieval and the provider, and resuming restores them', async () => {
    const f = open();
    seedNotes(f, 3, 200);
    f.answer.current = f.reply({ answer: 'ok' });
    f.ai.settings.update({ paused: true }, OWNER);
    expect(await reasonOf(f.service.ask({ question: WORD }, OWNER))).toBe('paused');
    expect((await f.service.preview({ question: WORD })).refusal).toBe('paused');
    expect(f.provider.calls).toHaveLength(0);
    expect(count(f, 'ai_disclosures')).toBe(0);
    f.ai.settings.update({ paused: false }, OWNER);
    expect(await reasonOf(f.service.ask({ question: WORD }, OWNER))).toBe('ok');
  });
});

describe('the circuit breaker, the semaphore, the deadline and an abort', () => {
  it('opens after five provider failures, stays open until the cooldown, lets ONE half-open probe through, closes on its success and re-opens on its failure', async () => {
    const f = open();
    seedNotes(f, 3, 200);
    f.answer.current = f.reply({ answer: 'ok' });
    f.provider.failNext(5);
    for (let i = 0; i < 5; i += 1) expect(await reasonOf(f.service.ask({ question: WORD }, OWNER))).toBe('provider-error');
    expect(f.provider.calls).toHaveLength(5);
    expect(await reasonOf(f.service.ask({ question: WORD }, OWNER))).toBe('circuit-open');
    expect(f.provider.calls).toHaveLength(5);
    expect(f.rows<{ outcome: string }>('SELECT outcome FROM ai_disclosures ORDER BY rowid DESC LIMIT 1')[0]!.outcome).toBe('refused:circuit-open');

    f.vault.advance(59_999);
    expect(await reasonOf(f.service.ask({ question: WORD }, OWNER))).toBe('circuit-open');
    f.vault.advance(1);
    // Half-open: the probe holds the provider; a second question meanwhile is refused, not queued behind it.
    f.provider.hold();
    const probe = f.service.ask({ question: WORD }, OWNER);
    await until(() => f.provider.inFlight() === 1, 'the probe to reach the provider');
    expect(await reasonOf(f.service.ask({ question: WORD }, OWNER))).toBe('circuit-open');
    f.provider.release();
    await probe;
    expect(await reasonOf(f.service.ask({ question: WORD }, OWNER))).toBe('ok'); // closed again

    // A failing probe re-opens it for another full cooldown.
    f.provider.failNext(5);
    for (let i = 0; i < 5; i += 1) await reasonOf(f.service.ask({ question: WORD }, OWNER));
    expect(await reasonOf(f.service.ask({ question: WORD }, OWNER))).toBe('circuit-open');
    f.vault.advance(60_000);
    f.provider.failNext(1);
    expect(await reasonOf(f.service.ask({ question: WORD }, OWNER))).toBe('provider-error');
    expect(await reasonOf(f.service.ask({ question: WORD }, OWNER))).toBe('circuit-open');
  });

  it('runs at most two provider calls at once; the rest wait on the semaphore and all complete', async () => {
    const f = open();
    seedNotes(f, 3, 200);
    f.answer.current = f.reply({ answer: 'ok' });
    f.provider.hold();
    const asks = Array.from({ length: 5 }, (_unused, i) => f.service.ask({ question: `${WORD} ${String(i)}` }, OWNER));
    await until(() => f.provider.inFlight() === 2, 'two calls in flight');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(f.provider.inFlight()).toBe(2);
    expect(f.provider.calls).toHaveLength(2);
    f.provider.release();
    const results = await Promise.all(asks);
    expect(results).toHaveLength(5);
    expect(f.provider.calls).toHaveLength(5);
    expect(count(f, 'copilot_threads')).toBe(5);
    expect(count(f, 'ai_ledger')).toBe(5);
    expect(f.provider.inFlight()).toBe(0);
  });

  it('an aborted question is refused as aborted and leaves no thread, no answer event and no cost; the semaphore and the breaker are unharmed', async () => {
    const f = open();
    seedNotes(f, 3, 200);
    f.answer.current = f.reply({ answer: 'ok' });
    f.provider.hold();
    for (let i = 0; i < 6; i += 1) {
      const controller = new AbortController();
      const ask = f.service.ask({ question: WORD }, OWNER, controller.signal);
      await until(() => f.provider.inFlight() === 1, 'the call to start');
      controller.abort();
      expect(await reasonOf(ask)).toBe('aborted');
      await until(() => f.provider.inFlight() === 0, 'the call to unwind');
    }
    expect(count(f, 'copilot_threads')).toBe(0);
    expect(f.rows("SELECT * FROM audit_outbox WHERE event LIKE 'savesphere.copilot-%'")).toHaveLength(0);
    expect(f.rows<{ outcome: string }>('SELECT DISTINCT outcome FROM ai_disclosures')).toEqual([{ outcome: 'failed:aborted' }]);
    expect(f.rows<{ cost_micro_usd: number }>('SELECT cost_micro_usd FROM ai_ledger').every((row) => Number(row.cost_micro_usd) === 0)).toBe(true);
    expect(f.ai.usage().spentMicroUsd).toBe(0);
    // Six aborts did not trip the breaker (the threshold is five failures), and both semaphore slots are free.
    f.provider.release();
    const [a, b, c] = await Promise.all([1, 2, 3].map((n) => f.service.ask({ question: `${WORD} ${String(n)}` }, OWNER)));
    expect([a.turn, b.turn, c.turn]).toEqual([1, 1, 1]);
    // An already-aborted signal never reaches the provider.
    const calls = f.provider.calls.length;
    const dead = new AbortController();
    dead.abort();
    expect(await reasonOf(f.service.ask({ question: WORD }, OWNER, dead.signal))).toBe('aborted');
    expect(f.provider.calls.length).toBe(calls);
  });

  it('a provider that never answers is cut at the 60 s chat deadline as a timeout: no thread, no cost, the failure counted once', async () => {
    const clock: FakeClock = createFakeClock(Date.parse('2026-12-01T00:00:00.000Z'));
    const f = open({ clock });
    seedNotes(f, 3, 200);
    f.answer.current = f.reply({ answer: 'ok' });
    f.provider.enqueue('timeout');
    const ask = f.service.ask({ question: WORD }, OWNER);
    await until(() => f.provider.inFlight() === 1, 'the call to hang');
    clock.advance(59_999);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(f.provider.inFlight()).toBe(1);
    clock.advance(1);
    expect(await reasonOf(ask)).toBe('timeout');
    expect(count(f, 'copilot_threads')).toBe(0);
    expect(f.rows('SELECT outcome FROM ai_disclosures')).toEqual([{ outcome: 'failed:timeout' }]);
    expect(f.ai.usage().spentMicroUsd).toBe(0);
    expect(clock.pendingTimers()).toBe(0);
    expect(await reasonOf(f.service.ask({ question: WORD }, OWNER))).toBe('ok');
  });
});

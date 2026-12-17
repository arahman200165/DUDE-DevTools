import { describe, expect, it } from 'vitest';
import { AiError, AI_ERROR_CODES, type AiErrorCode } from './errors.js';
import { KEY_SENTINEL, SENTINEL, chatInput, createHarness, ctx, flush } from './__fixtures__/harness.js';

async function code(promise: Promise<unknown>): Promise<AiErrorCode> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AiError);
    return (error as AiError).code;
  }
  throw new Error('expected a refusal');
}

describe('broker checks', () => {
  it('refuses a disabled task and a global pause without recording anything', async () => {
    const off = createHarness({ setting: null });
    expect(await code(off.broker.chat(ctx(), chatInput()))).toBe('task-disabled');
    expect(off.disclosures).toEqual([]);
    expect(off.provider.calls).toHaveLength(0);
    const paused = createHarness({ paused: true });
    expect(await code(paused.broker.chat(ctx(), chatInput()))).toBe('task-disabled');
  });

  it('reports no-provider when none is chosen or the id is unknown', async () => {
    expect(await code(createHarness({ setting: { providerId: undefined } }).broker.chat(ctx(), chatInput()))).toBe('no-provider');
    expect(await code(createHarness({ setting: { providerId: 'ghost' } }).broker.chat(ctx(), chatInput()))).toBe('no-provider');
  });

  it('refuses a slot the task does not use, and a provider or model without the slot', async () => {
    const h = createHarness();
    expect(await code(h.broker.embed(ctx('copilot'), { texts: ['a'] }))).toBe('unsupported-slot');
    const chatOnly = createHarness({ provider: { slots: ['chat'] } });
    expect(await code(chatOnly.broker.embed(ctx('embeddings'), { texts: ['a'] }))).toBe('unsupported-slot');
    expect(chatOnly.disclosures[0]?.outcome).toBe('refused:unsupported-slot');
    const badModel = createHarness({ setting: { model: 'nope' } });
    expect(await code(badModel.broker.chat(ctx(), chatInput()))).toBe('unsupported-slot');
  });

  it('excludes the vault for local AND cloud providers', async () => {
    for (const egress of ['local', 'cloud'] as const) {
      const h = createHarness({ provider: { egress }, capMicroUsd: 1_000_000, vault: new Set(['v1']) });
      expect(await code(h.broker.chat(ctx('copilot', ['i1', 'v1']), chatInput()))).toBe('vault');
      expect(h.provider.calls).toHaveLength(0);
      expect(h.disclosures[0]).toMatchObject({ outcome: 'refused:vault', bytes: 0, itemCount: 2 });
      expect(h.ledgerRows).toHaveLength(0);
    }
  });

  it('never-cloud blocks a cloud provider but not a local one', async () => {
    const cloud = createHarness({ provider: { egress: 'cloud' }, capMicroUsd: 1_000_000, neverCloud: new Set(['n1']) });
    expect(await code(cloud.broker.chat(ctx('copilot', ['n1']), chatInput()))).toBe('never-cloud');
    const local = createHarness({ neverCloud: new Set(['n1']) });
    expect((await local.broker.chat(ctx('copilot', ['n1']), chatInput())).result.text).toBe('fake-answer:1');
  });

  it('applies the task input caps', async () => {
    const h = createHarness();
    expect(await code(h.broker.chat(ctx('organization'), chatInput('x'.repeat(12_000 * 4 + 40))))).toBe('input-too-large');
    expect(await code(h.broker.embed(ctx('embeddings'), { texts: ['x'.repeat(8001)] }))).toBe('input-too-large');
    expect(await code(h.broker.transcribe(ctx('transcription'), { audio: new Uint8Array(1), mediaType: 'audio/wav', durationSeconds: 301 }))).toBe('input-too-large');
    expect(h.provider.calls).toHaveLength(0);
  });
});

describe('spend cap', () => {
  it('a zero cap refuses every cloud call and never refuses a local one', async () => {
    const cloud = createHarness({ provider: { egress: 'cloud' } });
    expect(await code(cloud.broker.chat(ctx(), chatInput()))).toBe('spend-cap');
    expect(cloud.provider.calls).toHaveLength(0);
    expect(cloud.audits.map((a) => a.event)).toEqual(['ai-spend-cap-exceeded']);
    const local = createHarness();
    await local.broker.chat(ctx(), chatInput());
    expect(local.provider.calls).toHaveLength(1);
  });

  it('refuses the call when the estimate would exceed the cap, without running the provider', async () => {
    // 1024 default output tokens at 2 USD/M = 2,048 micro-USD, plus a few input tokens.
    const h = createHarness({ provider: { egress: 'cloud' }, capMicroUsd: 2_000 });
    expect(await code(h.broker.chat(ctx(), chatInput()))).toBe('spend-cap');
    expect(h.provider.calls).toHaveLength(0);
    expect(h.disclosures[0]).toMatchObject({ outcome: 'refused:spend-cap', providerId: 'fake' });
    expect(h.ledgerRows).toHaveLength(0);
  });

  it('allows a call under the cap, books its cost, and counts it toward the next estimate', async () => {
    const h = createHarness({ provider: { egress: 'cloud', chatAnswer: () => 'x'.repeat(4000) }, capMicroUsd: 4_000 });
    const first = await h.broker.chat(ctx(), { ...chatInput(), maxOutputTokens: 100 });
    expect(first.costMicroUsd).toBeGreaterThan(0);
    expect(h.ledgerRows[0].costMicroUsd).toBe(first.costMicroUsd);
    expect(await code(h.broker.chat(ctx(), { ...chatInput(), maxOutputTokens: 1900 }))).toBe('spend-cap');
  });

  it('resets usage when the month rolls over', async () => {
    const h = createHarness({ provider: { egress: 'cloud', chatAnswer: () => 'x'.repeat(4000) }, capMicroUsd: 2_500 });
    await h.broker.chat(ctx(), { ...chatInput(), maxOutputTokens: 1000 });
    expect(await code(h.broker.chat(ctx(), { ...chatInput(), maxOutputTokens: 1000 }))).toBe('spend-cap');
    h.clock.advance(40 * 24 * 3600 * 1000);
    await h.broker.chat(ctx(), { ...chatInput(), maxOutputTokens: 1000 });
    expect(h.provider.calls).toHaveLength(2);
  });

  it('reserves in-flight estimates so concurrent calls cannot jointly pass the cap', async () => {
    const h = createHarness({ provider: { egress: 'cloud' }, capMicroUsd: 3_000, maxConcurrent: 4 });
    h.provider.hold();
    const a = h.broker.chat(ctx(), { ...chatInput(), maxOutputTokens: 1000 });
    const b = h.broker.chat(ctx(), { ...chatInput(), maxOutputTokens: 1000 });
    const settled = Promise.allSettled([a, b]);
    await flush();
    h.provider.release();
    const [ra, rb] = await settled;
    expect([ra.status, rb.status].sort()).toEqual(['fulfilled', 'rejected']);
  });

  it('refuses a cloud model with no price', async () => {
    const h = createHarness({ provider: { egress: 'cloud', prices: {} }, capMicroUsd: 1_000_000 });
    expect(await code(h.broker.chat(ctx(), chatInput()))).toBe('spend-cap');
  });
});

describe('concurrency and timeout', () => {
  it('waits at the provider limit and runs the next call when one finishes', async () => {
    const h = createHarness({ maxConcurrent: 1 });
    h.provider.hold();
    const first = h.broker.chat(ctx(), chatInput('1'));
    const second = h.broker.chat(ctx(), chatInput('2'));
    await flush();
    expect(h.provider.inFlight()).toBe(1);
    h.provider.release();
    await first;
    await flush();
    h.provider.release();
    await second;
    expect(h.provider.calls).toHaveLength(2);
  });

  it('counts the wait against the timeout', async () => {
    const h = createHarness({ maxConcurrent: 1 });
    h.provider.hold();
    const first = h.broker.chat({ ...ctx(), timeoutMs: 10_000 }, chatInput());
    const second = h.broker.chat({ ...ctx(), timeoutMs: 1_000 }, chatInput());
    const assertion = expect(code(second)).resolves.toBe('timeout');
    await flush();
    h.clock.advance(1_000);
    await assertion;
    expect(h.provider.calls).toHaveLength(1);
    h.provider.release();
    await first;
    expect(h.disclosures.map((d) => d.outcome)).toEqual(['refused:timeout', 'ok']);
  });

  it('times out a provider that never answers and aborts its signal', async () => {
    const h = createHarness({ provider: { script: ['timeout'] } });
    const pending = code(h.broker.chat({ ...ctx(), timeoutMs: 5_000 }, chatInput()));
    await flush();
    h.clock.advance(5_000);
    expect(await pending).toBe('timeout');
    expect(h.disclosures[0]).toMatchObject({ outcome: 'failed:timeout' });
    expect(h.ledgerRows[0]).toMatchObject({ costMicroUsd: 0 });
    expect(h.audits.map((a) => a.event)).toEqual(['ai-provider-failed']);
  });

  it('uses the slot default timeout and honours the caller signal', async () => {
    const h = createHarness({ provider: { script: ['timeout'] } });
    const controller = new AbortController();
    const pending = code(h.broker.chat({ ...ctx(), signal: controller.signal }, chatInput()));
    await flush();
    controller.abort();
    expect(await pending).toBe('aborted');
    expect(h.provider.inFlight()).toBe(0);
    expect(h.clock.pendingTimers()).toBe(0);
  });
});

describe('circuit breaker', () => {
  it('opens after consecutive failures, half-opens after the cooldown, and closes on a successful probe', async () => {
    const h = createHarness({ breaker: { failureThreshold: 3, cooldownMs: 10_000 } });
    h.provider.failNext(4);
    for (let i = 0; i < 3; i++) expect(await code(h.broker.chat(ctx(), chatInput()))).toBe('provider-error');
    expect(await code(h.broker.chat(ctx(), chatInput()))).toBe('circuit-open');
    expect(h.provider.calls).toHaveLength(3);
    h.clock.advance(10_000);
    expect(await code(h.broker.chat(ctx(), chatInput()))).toBe('provider-error'); // probe fails
    expect(await code(h.broker.chat(ctx(), chatInput()))).toBe('circuit-open');
    h.clock.advance(10_000);
    await h.broker.chat(ctx(), chatInput()); // probe succeeds
    await h.broker.chat(ctx(), chatInput());
    expect(h.provider.calls).toHaveLength(6);
  });

  it('lets only one probe through while half-open', async () => {
    const h = createHarness({ breaker: { failureThreshold: 1, cooldownMs: 1_000 } });
    h.provider.failNext(1);
    await code(h.broker.chat(ctx(), chatInput()));
    h.clock.advance(1_000);
    h.provider.hold();
    const probe = h.broker.chat(ctx(), chatInput());
    await flush();
    expect(await code(h.broker.chat(ctx(), chatInput()))).toBe('circuit-open');
    h.provider.release();
    await probe;
  });

  it('is not tripped by refusals or invalid responses', async () => {
    const h = createHarness({ breaker: { failureThreshold: 2, cooldownMs: 10_000 }, provider: { script: ['refuse', 'malformed', 'refuse', 'malformed'] } });
    expect(await code(h.broker.chat(ctx(), chatInput()))).toBe('provider-refused');
    expect(await code(h.broker.chat(ctx(), chatInput()))).toBe('invalid-response');
    expect(await code(h.broker.chat(ctx(), chatInput()))).toBe('provider-refused');
    expect(await code(h.broker.chat(ctx(), chatInput()))).toBe('invalid-response');
    await h.broker.chat(ctx(), chatInput());
  });

  it('counts timeouts toward the breaker', async () => {
    const h = createHarness({ breaker: { failureThreshold: 1, cooldownMs: 10_000 }, provider: { script: ['timeout'] } });
    const pending = code(h.broker.chat({ ...ctx(), timeoutMs: 100 }, chatInput()));
    await flush();
    h.clock.advance(100);
    expect(await pending).toBe('timeout');
    expect(await code(h.broker.chat(ctx(), chatInput()))).toBe('circuit-open');
  });
});

describe('records and content', () => {
  it('writes exactly one disclosure and one ledger row per call, with no content, key or item id', async () => {
    const h = createHarness({ provider: { egress: 'cloud' }, capMicroUsd: 1_000_000 });
    await h.broker.chat(ctx('copilot', ['item-SECRETID']), chatInput(`please read ${SENTINEL}`));
    expect(h.disclosures).toHaveLength(1);
    expect(h.ledgerRows).toHaveLength(1);
    expect(h.audits).toHaveLength(1);
    expect(h.disclosures[0]).toMatchObject({ task: 'copilot', providerId: 'fake', model: 'fake-chat', egress: 'cloud', itemCount: 1, outcome: 'ok' });
    expect(h.disclosures[0].bytes).toBeGreaterThan(SENTINEL.length);
    const everything = JSON.stringify([h.disclosures, h.ledgerRows, h.audits, h.provider.calls]);
    for (const secret of [SENTINEL, KEY_SENTINEL, 'item-SECRETID']) expect(everything).not.toContain(secret);
    expect(h.provider.calls[0].usedKey).toBe(true);
  });

  it('writes one record for each outcome path (ok, refused, failed)', async () => {
    const h = createHarness({ provider: { script: ['fail'] }, vault: new Set(['v']) });
    await code(h.broker.chat(ctx('copilot', ['v']), chatInput()));
    await code(h.broker.chat(ctx(), chatInput()));
    await h.broker.chat(ctx(), chatInput());
    expect(h.disclosures.map((d) => d.outcome)).toEqual(['refused:vault', 'failed:provider-error', 'ok']);
    expect(h.ledgerRows).toHaveLength(2);
  });

  it('local calls cost nothing; every slot returns a validated result', async () => {
    const h = createHarness();
    const image = new Uint8Array(10);
    expect((await h.broker.embed(ctx('embeddings'), { texts: ['a', 'b'] })).result.vectors).toHaveLength(2);
    expect((await h.broker.vision(ctx('cloud-recognition'), { image, mediaType: 'image/png' })).costMicroUsd).toBe(0);
    expect((await h.broker.handwriting(ctx('cloud-recognition'), { image, mediaType: 'image/png' })).result.text).toBe('fake-ink:10');
    expect((await h.broker.transcribe(ctx('transcription'), { audio: image, mediaType: 'audio/wav', durationSeconds: 60 })).result.segments).toHaveLength(1);
    expect(h.ledgerRows.every((row) => row.costMicroUsd === 0)).toBe(true);
  });

  it('prices vision pages and audio seconds for a cloud provider', async () => {
    const h = createHarness({ provider: { egress: 'cloud' }, capMicroUsd: 10_000_000 });
    const vision = await h.broker.vision(ctx('cloud-recognition'), { image: new Uint8Array(4), mediaType: 'image/png', pages: 2 });
    expect(vision.costMicroUsd).toBe(3_200 + 16 + 20_000);
    const audio = await h.broker.transcribe(ctx('transcription'), { audio: new Uint8Array(4), mediaType: 'audio/wav', durationSeconds: 60 });
    expect(audio.costMicroUsd).toBe(6_000);
  });

  it('errors carry a fixed message and no content', async () => {
    const h = createHarness({ vault: new Set(['v']) });
    try {
      await h.broker.chat(ctx('copilot', ['v']), chatInput(SENTINEL));
    } catch (error) {
      const text = JSON.stringify({ m: (error as Error).message, s: (error as Error).stack ?? '', e: Object.keys(error as object) });
      expect(text).not.toContain(SENTINEL);
      expect(text).not.toContain(KEY_SENTINEL);
    }
    for (const c of AI_ERROR_CODES) expect(new AiError(c).message.length).toBeGreaterThan(5);
  });
});

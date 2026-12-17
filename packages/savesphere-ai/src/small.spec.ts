import { describe, expect, it } from 'vitest';
import { CircuitBreaker } from './breaker.js';
import { disclosureFor } from './disclosure.js';
import { AI_TASKS, TASK_SLOTS, AI_SLOTS } from './slots.js';
import { createFakeClock } from './fake-clock.js';
import { FAKE_EMBEDDING_DIMENSIONS, fakeEmbedding } from './fake-provider.js';
import { estimateMessageTokens, estimateTokens, utf8Length, BLOCK_MAX_CHARS, ORGANIZE_MAX_INPUT_TOKENS, TRANSCRIBE_CHUNK_SECONDS } from './tokens.js';
import { estimateCostMicroUsd, monthKey } from './cost.js';

describe('tokens', () => {
  it('estimates chars over four rounded up, and messages with overhead', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('abcde')).toBe(2);
    expect(estimateMessageTokens([{ content: 'abcd' }, { content: 'a' }])).toBe(1 + 4 + 1 + 4);
    expect([BLOCK_MAX_CHARS, ORGANIZE_MAX_INPUT_TOKENS, TRANSCRIBE_CHUNK_SECONDS]).toEqual([8000, 12000, 300]);
  });
  it('counts UTF-8 bytes', () => {
    expect(utf8Length('aé€😀')).toBe(1 + 2 + 3 + 4);
  });
});

describe('cost', () => {
  it('is integer micro-USD and keys months in UTC', () => {
    const price = { inputMicroUsdPerMTok: 3_000_000, outputMicroUsdPerMTok: 15_000_000 };
    const cost = estimateCostMicroUsd('chat', { messages: [{ role: 'user', content: 'x'.repeat(400) }], maxOutputTokens: 10 }, price);
    expect(Number.isInteger(cost)).toBe(true);
    expect(cost).toBe(Math.ceil((104 * 3_000_000) / 1e6) + Math.ceil((10 * 15_000_000) / 1e6));
    expect(monthKey(Date.UTC(2026, 11, 31, 23, 59))).toBe('2026-12');
    expect(monthKey(Date.UTC(2027, 0, 1))).toBe('2027-01');
  });
});

describe('disclosure and tasks', () => {
  it('has text for every task and egress, naming what is sent only for cloud', () => {
    for (const task of AI_TASKS) {
      expect(disclosureFor(task, 'cloud')).toMatch(/Sends/);
      expect(disclosureFor(task, 'cloud')).toMatch(/spend cap/);
      expect(disclosureFor(task, 'local')).toMatch(/Nothing leaves your network/);
      for (const slot of TASK_SLOTS[task]) expect(AI_SLOTS).toContain(slot);
    }
  });
});

describe('fake provider embedding', () => {
  it('is deterministic, 384-dimensional, unit length and closer for shared words', () => {
    const a = fakeEmbedding('red apple pie');
    expect(a).toEqual(fakeEmbedding('red apple pie'));
    expect(a).toHaveLength(FAKE_EMBEDDING_DIMENSIONS);
    expect(Math.hypot(...a)).toBeCloseTo(1, 4);
    expect(Math.max(...a.map(Math.abs))).toBeLessThanOrEqual(1);
    const dot = (x: number[], y: number[]) => x.reduce((s, v, i) => s + v * y[i], 0);
    expect(dot(a, fakeEmbedding('red apple tart'))).toBeGreaterThan(dot(a, fakeEmbedding('blue ocean wave')));
  });
});

describe('circuit breaker unit', () => {
  it('release gives a probe slot back without a verdict', () => {
    const clock = createFakeClock();
    const breaker = new CircuitBreaker(clock, { failureThreshold: 1, cooldownMs: 100 });
    breaker.failure();
    expect(breaker.check()).toBe('open');
    clock.advance(100);
    expect(breaker.check()).toBe('probe');
    expect(breaker.check()).toBe('open');
    breaker.release();
    expect(breaker.check()).toBe('probe');
  });
});

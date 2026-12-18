import { describe, expect, it } from 'vitest';
import { COPILOT_ANSWER_LIMITS, parseCopilotAnswer } from './copilot-answer.js';

const good = { answer: 'Soak noodles.', claims: [{ text: 'Soak noodles.', handles: [1, 2] }], generalKnowledge: false };

describe('parseCopilotAnswer', () => {
  it('accepts a valid answer as text or a parsed value, with defaults for omitted claims and flag', () => {
    expect(parseCopilotAnswer(JSON.stringify(good))).toEqual({ ok: true, answer: good });
    expect(parseCopilotAnswer(good)).toEqual({ ok: true, answer: good });
    expect(parseCopilotAnswer('  {"answer":"hi"}\n')).toEqual({ ok: true, answer: { answer: 'hi', claims: [], generalKnowledge: false } });
    // Duplicate handles collapse, first-seen order.
    const r = parseCopilotAnswer({ answer: 'x', claims: [{ text: 't', handles: [3, 1, 3] }] });
    expect(r.ok && r.answer.claims[0]!.handles).toEqual([3, 1]);
  });

  it('refuses with a closed code, never repairing', () => {
    const code = (v: unknown): string => {
      const r = parseCopilotAnswer(v);
      return r.ok ? 'ok' : r.code;
    };
    expect(code('not json')).toBe('not-json');
    expect(code('```json\n{"answer":"x"}\n```')).toBe('not-json');
    expect(code('{"answer":')).toBe('not-json');
    expect(code('[1]')).toBe('not-json');
    expect(code(JSON.stringify({ ...good, extra: 1 }))).toBe('unknown-field');
    expect(code({ answer: 'x', claims: [{ text: 't', handles: [], tool: 'run' }] })).toBe('unknown-field');
    expect(code(JSON.parse('{"answer":"x","__proto__":{"a":1}}'))).toBe('unknown-field');
    expect(code(JSON.parse('{"answer":"x","constructor":1}'))).toBe('unknown-field');
    expect(code({})).toBe('schema');
    expect(code({ answer: '   ' })).toBe('schema');
    expect(code({ answer: 5 })).toBe('schema');
    expect(code({ answer: 'x', claims: 'no' })).toBe('schema');
    expect(code({ answer: 'x', claims: [{ text: '', handles: [] }] })).toBe('schema');
    expect(code({ answer: 'x', claims: [{ text: 't' }] })).toBe('schema');
    expect(code({ answer: 'x', generalKnowledge: 'yes' })).toBe('schema');
    expect(code({ answer: 'x', claims: [{ text: 't', handles: [1.5] }] })).toBe('bad-handle');
    expect(code({ answer: 'x', claims: [{ text: 't', handles: ['1'] }] })).toBe('bad-handle');
    expect(code({ answer: 'x', claims: [{ text: 't', handles: [1e300] }] })).toBe('bad-handle');
    expect(code({ answer: 'x'.repeat(COPILOT_ANSWER_LIMITS.answerChars + 1) })).toBe('too-large');
    expect(code({ answer: 'x', claims: Array.from({ length: 41 }, () => ({ text: 't', handles: [] })) })).toBe('too-large');
    expect(code({ answer: 'x', claims: [{ text: 't'.repeat(601), handles: [] }] })).toBe('too-large');
    expect(code({ answer: 'x', claims: [{ text: 't', handles: [1, 2, 3, 4, 5, 6, 7, 8, 9] }] })).toBe('too-large');
    expect(code('{"answer":"' + 'x'.repeat(70_000) + '"}')).toBe('too-large');
    expect(code(`{"a":${'['.repeat(500)}${']'.repeat(500)}}`)).toBe('too-large');
  });

  it('allows an out-of-range handle: the verifier, not the parser, decides it is fabricated', () => {
    const r = parseCopilotAnswer({ answer: 'x', claims: [{ text: 't', handles: [999, -4, 0] }] });
    expect(r.ok && r.answer.claims[0]!.handles).toEqual([999, -4, 0]);
  });

  it('does not throw for cyclic, proxy or exotic values', () => {
    const cyclic: Record<string, unknown> = { answer: 'x' };
    cyclic.claims = [cyclic];
    expect(parseCopilotAnswer(cyclic).ok).toBe(false);
    const hostile = new Proxy({}, { ownKeys: () => { throw new Error('boom'); }, getPrototypeOf: () => { throw new Error('boom'); } });
    expect(parseCopilotAnswer(hostile)).toEqual({ ok: false, code: 'schema' });
    for (const v of [null, undefined, 3, true, Symbol('s'), () => 1, new Date(), new Map(), [], 10n]) expect(() => parseCopilotAnswer(v)).not.toThrow();
  });

  it('survives a few hundred seeded random mutations of a valid response without throwing', () => {
    let seed = 0x9e3779b9;
    const rand = (): number => {
      seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x297a2d39) >>> 0;
      return seed / 0x100000000;
    };
    const pick = <T,>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;
    const junk: unknown[] = [null, undefined, 0, -1, 1.5, NaN, Infinity, '', 'x', '\u0000', 'x'.repeat(9000), true, [], {}, [[]], { answer: 'x' }, '__proto__', 1e308];
    const mutate = (value: unknown, depth: number): unknown => {
      if (depth > 6 || rand() < 0.15) return pick(junk);
      if (Array.isArray(value)) {
        const copy = value.map((v) => (rand() < 0.3 ? mutate(v, depth + 1) : v));
        if (rand() < 0.3) copy.push(pick(junk));
        if (rand() < 0.2) copy.length = Math.floor(rand() * copy.length);
        return copy;
      }
      if (value && typeof value === 'object') {
        const copy: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value)) if (rand() > 0.1) copy[k] = rand() < 0.3 ? mutate(v, depth + 1) : v;
        if (rand() < 0.3) copy[pick(['__proto__', 'constructor', 'tool', 'answer', 'claims', 'handles', 'text', 'generalKnowledge'])] = pick(junk);
        return copy;
      }
      return rand() < 0.4 ? pick(junk) : value;
    };
    let okCount = 0;
    for (let n = 0; n < 600; n++) {
      const mutated = mutate(good, 0);
      const asText = rand() < 0.5 ? JSON.stringify(mutated) : mutated;
      const text = rand() < 0.15 && typeof asText === 'string' ? asText.slice(0, Math.floor(rand() * asText.length)) : asText;
      const r = parseCopilotAnswer(text);
      if (r.ok) {
        okCount++;
        expect(typeof r.answer.answer).toBe('string');
        expect(r.answer.claims.every((c) => c.handles.every(Number.isSafeInteger))).toBe(true);
      }
    }
    expect(okCount).toBeGreaterThan(5);
    expect(okCount).toBeLessThan(600);
  });
});

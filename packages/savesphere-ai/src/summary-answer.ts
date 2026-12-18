import { jsonDepthExceeds, valueDepthExceeds } from './copilot-answer.js';
import type { CopilotAnswer, CopilotAnswerParseCode } from './copilot-answer.js';
import { SUMMARY_LIMITS } from './summary-prompt.js';

/**
 * The strict summary parser (32-SS5, Milestone 1037, PD-258). It takes UNTRUSTED model output (text, or a value already parsed) and returns a `SummaryAnswer` or a closed failure code, never throwing, never repairing and
 * never asking a second prompt to fix a response. Shape: `{ "summary": string, "points": [ { "text": string, "handles": [integer] } ] }`; `points` may be omitted (an empty list). The codes are the Copilot parser's
 * (`not-json`, `schema`, `too-large`, `unknown-field`, `bad-handle`). Whether a handle was actually retrieved is `verifyCitations`' job: `summaryAsCopilotAnswer` adapts the shape for it.
 */
export const SUMMARY_RAW_CHARS = 32_000;
const NESTING = 6;

export interface SummaryPoint { text: string; handles: number[] }
export interface SummaryAnswer { summary: string; points: SummaryPoint[] }
export type SummaryParseResult = { ok: true; answer: SummaryAnswer } | { ok: false; code: CopilotAnswerParseCode };

class Refuse extends Error { constructor(readonly code: CopilotAnswerParseCode) { super(code); } }
const refuse = (code: CopilotAnswerParseCode): never => { throw new Refuse(code); };
const FORBIDDEN: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

function plain(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return refuse('schema');
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return refuse('schema');
  if (Object.getOwnPropertySymbols(value).length > 0) return refuse('unknown-field');
  for (const key of Object.keys(value)) if (FORBIDDEN.has(key) || !allowed.includes(key)) return refuse('unknown-field');
  return value as Record<string, unknown>;
}
const own = (object: Record<string, unknown>, key: string): unknown => (Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined);

function parseValue(value: unknown): SummaryAnswer {
  const L = SUMMARY_LIMITS;
  const root = plain(value, ['summary', 'points']);
  const summary = own(root, 'summary');
  if (typeof summary !== 'string' || summary.trim().length === 0) return refuse('schema');
  if (summary.length > L.summaryChars) return refuse('too-large');
  const pointsValue = own(root, 'points');
  const points: SummaryPoint[] = [];
  if (pointsValue !== undefined) {
    if (!Array.isArray(pointsValue)) return refuse('schema');
    if (pointsValue.length > L.points) return refuse('too-large');
    for (const entry of pointsValue as unknown[]) {
      const point = plain(entry, ['text', 'handles']);
      const text = own(point, 'text');
      if (typeof text !== 'string' || text.trim().length === 0) return refuse('schema');
      if (text.length > L.pointChars) return refuse('too-large');
      const handlesValue = own(point, 'handles');
      if (!Array.isArray(handlesValue)) return refuse('schema');
      if (handlesValue.length > L.handlesPerPoint) return refuse('too-large');
      const handles: number[] = [];
      for (const handle of handlesValue as unknown[]) {
        if (typeof handle !== 'number' || !Number.isSafeInteger(handle)) return refuse('bad-handle');
        if (!handles.includes(handle)) handles.push(handle);
      }
      points.push({ text, handles });
    }
  }
  return { summary, points };
}

export function parseSummaryAnswer(input: unknown): SummaryParseResult {
  try {
    let value: unknown = input;
    if (typeof input === 'string') {
      if (input.length > SUMMARY_RAW_CHARS) return { ok: false, code: 'too-large' };
      const text = input.trim();
      if (text.charCodeAt(0) !== 0x7b) return { ok: false, code: 'not-json' };
      if (jsonDepthExceeds(text, NESTING)) return { ok: false, code: 'too-large' };
      try { value = JSON.parse(text); } catch { return { ok: false, code: 'not-json' }; }
    } else if (valueDepthExceeds(input, NESTING)) return { ok: false, code: 'too-large' };
    return { ok: true, answer: parseValue(value) };
  } catch (error) {
    return { ok: false, code: error instanceof Refuse ? error.code : 'schema' };
  }
}

/** The shape `verifyCitations` takes: the summary is the "answer", its points are the "claims". The summarizer never claims general knowledge (the prompt forbids it); a summary with no valid citation is labelled so by the verifier. */
export const summaryAsCopilotAnswer = (answer: SummaryAnswer): CopilotAnswer => ({ answer: answer.summary, claims: answer.points.map((p) => ({ text: p.text, handles: [...p.handles] })), generalKnowledge: false });

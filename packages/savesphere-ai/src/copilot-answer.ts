/**
 * The strict Copilot answer parser (32-SS5, Milestone 1035, PD-258). It takes UNTRUSTED model output (text, or a value already parsed) and returns a `CopilotAnswer` or a closed failure code. It never throws, never repairs
 * and never asks a second prompt to fix a response (a retry would see more content): a response that does not fit is dropped whole.
 *
 * Shape: `{ "answer": string, "claims": [ { "text": string, "handles": [integer] } ], "generalKnowledge": boolean }`; `claims` and `generalKnowledge` may be omitted (an empty list, `false`). Handles are only checked to be
 * integers here; whether a handle was actually retrieved is `verifyCitations`' job.
 *
 * - `not-json`: not text of one JSON value. `schema`: the wrong shape or type, a missing `answer`, an empty string. `too-large`: more characters, nesting, claims or handles than the limits. `unknown-field`: a key the schema
 *   does not name at any depth (the prototype keys among them). `bad-handle`: a handle that is not a safe integer.
 */
export const COPILOT_ANSWER_LIMITS = {
  /** The raw response text. */
  rawChars: 64_000,
  nestingDepth: 6,
  answerChars: 8000,
  claims: 40,
  claimChars: 600,
  handlesPerClaim: 8,
} as const;

export const COPILOT_ANSWER_PARSE_CODES = ['not-json', 'schema', 'too-large', 'unknown-field', 'bad-handle'] as const;
export type CopilotAnswerParseCode = (typeof COPILOT_ANSWER_PARSE_CODES)[number];

export interface CopilotClaim {
  text: string;
  handles: number[];
}

export interface CopilotAnswer {
  answer: string;
  claims: CopilotClaim[];
  /** The model's own statement that some of the answer is not from the passages. Advisory: the verifier computes the real source label. */
  generalKnowledge: boolean;
}

export type CopilotAnswerParseResult = { ok: true; answer: CopilotAnswer } | { ok: false; code: CopilotAnswerParseCode };

class Refuse extends Error {
  constructor(readonly code: CopilotAnswerParseCode) {
    super(code);
  }
}
const refuse = (code: CopilotAnswerParseCode): never => {
  throw new Refuse(code);
};

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

function plainObject(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return refuse('schema');
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return refuse('schema');
  if (Object.getOwnPropertySymbols(value).length > 0) return refuse('unknown-field');
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key) || !allowed.includes(key)) return refuse('unknown-field');
  }
  return value as Record<string, unknown>;
}

const own = (object: Record<string, unknown>, key: string): unknown => (Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined);

/** Nesting depth of JSON text, counted without parsing (a nesting bomb never reaches `JSON.parse`). String contents and escapes are skipped. */
export function jsonDepthExceeds(text: string, max: number): boolean {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (inString) {
      if (ch === 0x5c) i++;
      else if (ch === 0x22) inString = false;
    } else if (ch === 0x22) inString = true;
    else if (ch === 0x7b || ch === 0x5b) {
      depth++;
      if (depth > max) return true;
    } else if (ch === 0x7d || ch === 0x5d) depth--;
  }
  return false;
}

/** The nesting of an already parsed value, iteratively and bounded (a cyclic value ends at the bound). */
export function valueDepthExceeds(root: unknown, max: number): boolean {
  const stack: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 1 }];
  let nodes = 0;
  while (stack.length > 0) {
    const { value, depth } = stack.pop() as { value: unknown; depth: number };
    if (typeof value !== 'object' || value === null) continue;
    if (depth > max || ++nodes > 10_000) return true;
    for (const child of Array.isArray(value) ? value : Object.values(value)) stack.push({ value: child, depth: depth + 1 });
  }
  return false;
}

function parseValue(value: unknown): CopilotAnswer {
  const L = COPILOT_ANSWER_LIMITS;
  const root = plainObject(value, ['answer', 'claims', 'generalKnowledge']);
  const answer = own(root, 'answer');
  if (typeof answer !== 'string' || answer.trim().length === 0) return refuse('schema');
  if (answer.length > L.answerChars) return refuse('too-large');

  const claimsValue = own(root, 'claims');
  const claims: CopilotClaim[] = [];
  if (claimsValue !== undefined) {
    if (!Array.isArray(claimsValue)) return refuse('schema');
    if (claimsValue.length > L.claims) return refuse('too-large');
    for (const entry of claimsValue as unknown[]) {
      const claim = plainObject(entry, ['text', 'handles']);
      const text = own(claim, 'text');
      if (typeof text !== 'string' || text.trim().length === 0) return refuse('schema');
      if (text.length > L.claimChars) return refuse('too-large');
      const handlesValue = own(claim, 'handles');
      if (!Array.isArray(handlesValue)) return refuse('schema');
      if (handlesValue.length > L.handlesPerClaim) return refuse('too-large');
      const handles: number[] = [];
      for (const handle of handlesValue as unknown[]) {
        if (typeof handle !== 'number' || !Number.isSafeInteger(handle)) return refuse('bad-handle');
        // A duplicate adds nothing: kept once, in first-seen order.
        if (!handles.includes(handle)) handles.push(handle);
      }
      claims.push({ text, handles });
    }
  }

  const general = own(root, 'generalKnowledge');
  if (general !== undefined && typeof general !== 'boolean') return refuse('schema');
  return { answer, claims, generalKnowledge: general === true };
}

/** Parse the model's response. `input` is the response text, or a value already parsed. Never throws. */
export function parseCopilotAnswer(input: unknown): CopilotAnswerParseResult {
  try {
    let value: unknown = input;
    if (typeof input === 'string') {
      if (input.length > COPILOT_ANSWER_LIMITS.rawChars) return { ok: false, code: 'too-large' };
      const text = input.trim();
      if (text.charCodeAt(0) !== 0x7b) return { ok: false, code: 'not-json' };
      if (jsonDepthExceeds(text, COPILOT_ANSWER_LIMITS.nestingDepth)) return { ok: false, code: 'too-large' };
      try {
        value = JSON.parse(text);
      } catch {
        return { ok: false, code: 'not-json' };
      }
    } else if (valueDepthExceeds(input, COPILOT_ANSWER_LIMITS.nestingDepth)) return { ok: false, code: 'too-large' };
    return { ok: true, answer: parseValue(value) };
  } catch (error) {
    // Only `Refuse` is expected; anything else (a hostile getter or proxy on a pre-parsed value) is a schema failure, never a throw.
    return { ok: false, code: error instanceof Refuse ? error.code : 'schema' };
  }
}

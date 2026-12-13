// Shared limits, types and the closed error set of the PD-245 formula language (Milestone 1008).

export const LIMITS = Object.freeze({
  /** Characters (UTF-16 code units) per formula. */
  maxChars: 1000,
  /** Syntactic nesting depth: parentheses, call arguments, list literals, lambda bodies, stacked unary operators. */
  maxDepth: 32,
  /** Evaluation steps per top-level evaluation (one formula or rollup property of one item, including everything it reads). */
  maxSteps: 10_000,
  /** UTF-8 bytes of the serialised result. */
  maxResultBytes: 65_536,
  /** Related items a rollup aggregates (PD-244 relation-cap amendment). */
  maxFanout: 1000,
  /** Rollup nesting (a rollup of a rollup of a rollup is 3). */
  maxRollupDepth: 3,
  /** Characters of text allocated by all intermediate results of one evaluation. */
  maxAllocChars: 1_048_576,
  /** Nested evaluation frames of one evaluation (a deterministic guard so no host depends on its own stack size). */
  maxEvalNesting: 2_000,
});

export type Ty = { readonly t: 'number' | 'text' | 'boolean' | 'date' | 'never' } | { readonly t: 'list'; readonly of: Ty };
export const NUMBER: Ty = { t: 'number' };
export const TEXT: Ty = { t: 'text' };
export const BOOLEAN: Ty = { t: 'boolean' };
export const DATE: Ty = { t: 'date' };
/** The element type of an empty list literal; it fits anything. */
export const NEVER: Ty = { t: 'never' };
export const listOf = (of: Ty): Ty => ({ t: 'list', of });

export function tyStr(t: Ty): string {
  return t.t === 'list' ? `list<${tyStr(t.of)}>` : t.t;
}

/** Is a value of type `from` acceptable where `to` is expected? */
export function assignable(from: Ty, to: Ty): boolean {
  if (from.t === 'never') return true;
  if (from.t === 'list') return to.t === 'list' && assignable(from.of, to.of);
  return from.t === to.t;
}

/** The closed set of typed error values. A formula that fails shows one of these in the cell; nothing else escapes. */
export const ERROR_CODES = [
  'too-long', 'syntax', 'depth', 'type', 'unknown-fn', 'unknown-prop', 'unknown-var', 'cycle', 'rollup-depth', 'broken',
  'schema', 'steps', 'size', 'div-zero', 'range', 'fanout', 'bad-value', 'internal',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface FormulaError {
  code: ErrorCode;
  message: string;
  /** Zero-based character offset into the formula source, when the error has one. */
  pos?: number;
}

/** A date is epoch milliseconds (UTC); `null` is the empty number or date. */
export type Value = null | number | string | boolean | Value[];

export type EvalResult =
  | { ok: true; value: Value; type: Ty; steps: number }
  | { ok: false; error: FormulaError; steps: number };

/** Thrown inside the lexer, parser, checker and interpreter; never escapes the public entry points. */
export class Abort {
  error: FormulaError;
  constructor(error: FormulaError) { this.error = error; }
}

export function fail(code: ErrorCode, message: string, pos?: number): never {
  throw new Abort(pos === undefined ? { code, message } : { code, message, pos });
}

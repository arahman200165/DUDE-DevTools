// Shared types and limits of the PD-245 expression language prototype (32-SS5 spike, Milestone 1001). Throwaway code.

export const LIMITS = Object.freeze({
  /** Characters per formula. */
  maxChars: 1000,
  /** Syntactic nesting depth: parentheses, call arguments, list literals, lambda bodies, stacked unary operators. */
  maxDepth: 32,
  /** Evaluation steps per top-level item evaluation (one formula or rollup property of one item, including everything it reads). */
  maxSteps: 10_000,
  /** UTF-8 bytes of the serialised result. */
  maxResultBytes: 65_536,
  /** Related items a rollup aggregates. */
  maxFanout: 1000,
  /** Rollup nesting (a rollup of a rollup of a rollup is 3). */
  maxRollupDepth: 3,
  /** Characters of string allocated by all intermediate results of one evaluation (not in PD-245; added by this prototype). */
  maxAllocChars: 1_048_576,
});

export type Ty = { readonly t: 'number' | 'text' | 'boolean' | 'date' | 'never' } | { readonly t: 'list'; readonly of: Ty };
export const NUMBER: Ty = { t: 'number' };
export const TEXT: Ty = { t: 'text' };
export const BOOLEAN: Ty = { t: 'boolean' };
export const DATE: Ty = { t: 'date' };
export const NEVER: Ty = { t: 'never' };
export const listOf = (of: Ty): Ty => ({ t: 'list', of });

export function tyStr(t: Ty): string {
  return t.t === 'list' ? `list<${tyStr(t.of)}>` : t.t;
}

/** Is a value of type `from` acceptable where `to` is expected? `never` (the element of an empty list literal) fits anything. */
export function assignable(from: Ty, to: Ty): boolean {
  if (from.t === 'never') return true;
  if (from.t === 'list') return to.t === 'list' && assignable(from.of, to.of);
  return from.t === to.t;
}

export type ErrorCode =
  | 'too-long' | 'syntax' | 'depth' | 'type' | 'unknown-fn' | 'unknown-prop' | 'unknown-var' | 'cycle' | 'rollup-depth' | 'broken'
  | 'schema' | 'steps' | 'size' | 'div-zero' | 'range' | 'fanout' | 'bad-value' | 'internal';

export interface FormulaError {
  code: ErrorCode;
  message: string;
  /** Zero-based character offset into the formula source, when the error has one. */
  pos?: number;
}

/** A date is epoch milliseconds (UTC); `null` is the empty number or date. */
export type Value = null | number | string | boolean | Value[];

export type EvalResult = { ok: true; value: Value; type: Ty } | { ok: false; error: FormulaError };

/** Thrown inside the lexer, parser, checker and interpreter; never escapes the public entry points. */
export class Abort {
  error: FormulaError;
  constructor(error: FormulaError) { this.error = error; }
}

export function fail(code: ErrorCode, message: string, pos?: number): never {
  throw new Abort(pos === undefined ? { code, message } : { code, message, pos });
}

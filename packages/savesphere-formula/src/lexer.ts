// The lexer: a single hand-written pass over UTF-16 code units. No pattern matching on input, no host calls.
import { LIMITS, fail } from './types.js';

export type TokKind = 'num' | 'str' | 'id' | 'p' | 'eof';
export interface Tok {
  k: TokKind;
  /** The text of an identifier or punctuator, the decoded value of a text literal. */
  v: string;
  /** The value of a number literal. */
  n: number;
  /** Offset of the first character. */
  pos: number;
  /** Offset after the last character. */
  end: number;
}

const isDigit = (c: number): boolean => c >= 48 && c <= 57;
const isIdStart = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
const isIdPart = (c: number): boolean => isIdStart(c) || isDigit(c);
const PUNCT = '()[],+-*/%<>';

/** Tokenise a formula. Throws an Abort (typed error with a position) for an unlexable or too-long source. */
export function lex(src: string): Tok[] {
  if (typeof src !== 'string') fail('syntax', 'A formula is text');
  if (src.length > LIMITS.maxChars) fail('too-long', `A formula has at most ${LIMITS.maxChars} characters (this one has ${src.length})`, LIMITS.maxChars);
  const out: Tok[] = [];
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src.charCodeAt(i);
    if (c === 0) fail('syntax', 'NUL is not allowed in a formula', i);
    if (c === 32 || c === 9 || c === 10 || c === 13) { i++; continue; }
    const start = i;
    if (isDigit(c)) {
      while (i < n && isDigit(src.charCodeAt(i))) i++;
      if (i < n && src.charCodeAt(i) === 46) {
        i++;
        if (!(i < n && isDigit(src.charCodeAt(i)))) fail('syntax', 'A digit must follow the decimal point', i);
        while (i < n && isDigit(src.charCodeAt(i))) i++;
      }
      if (i - start > 20) fail('syntax', 'A number literal has at most 20 characters', start);
      const text = src.slice(start, i);
      const num = Number(text);
      if (!Number.isFinite(num)) fail('range', 'The number literal is too large', start);
      out.push({ k: 'num', v: text, n: num, pos: start, end: i });
      continue;
    }
    if (isIdStart(c)) {
      while (i < n && isIdPart(src.charCodeAt(i))) i++;
      out.push({ k: 'id', v: src.slice(start, i), n: 0, pos: start, end: i });
      continue;
    }
    if (c === 34 || c === 39) {
      i++;
      let s = '';
      let closed = false;
      while (i < n) {
        const d = src.charCodeAt(i);
        if (d === c) { i++; closed = true; break; }
        if (d < 32) fail('syntax', 'Control characters are not allowed in a text literal; use an escape', i);
        if (d === 92) {
          const e = src.charCodeAt(i + 1);
          if (e === 92) s += '\\';
          else if (e === 34) s += '"';
          else if (e === 39) s += "'";
          else if (e === 110) s += '\n';
          else if (e === 116) s += '\t';
          else if (e === 114) s += '\r';
          else fail('syntax', 'Unknown escape in a text literal', i);
          i += 2;
          continue;
        }
        s += src[i];
        i++;
      }
      if (!closed) fail('syntax', 'The text literal is not closed', start);
      out.push({ k: 'str', v: s, n: 0, pos: start, end: i });
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === '==' || two === '!=' || two === '<=' || two === '>=' || two === '=>') {
      out.push({ k: 'p', v: two, n: 0, pos: start, end: i + 2 });
      i += 2;
      continue;
    }
    if (PUNCT.includes(src[i])) {
      out.push({ k: 'p', v: src[i], n: 0, pos: start, end: i + 1 });
      i++;
      continue;
    }
    fail('syntax', `Unexpected character ${JSON.stringify(src[i])}`, i);
  }
  out.push({ k: 'eof', v: '', n: 0, pos: n, end: n });
  return out;
}

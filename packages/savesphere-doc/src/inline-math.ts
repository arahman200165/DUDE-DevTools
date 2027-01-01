/**
 * Inline math is plain text, `$x^2$`, not a node (32-SS6, Milestone 1096): the editor draws it, the exporter writes it verbatim and the Markdown parser reads it as literal text, so TeX backslashes and
 * underscores survive a round trip through Obsidian or VS Code. This is the one rule all three share (the Pandoc and Obsidian one): the opening `$` is followed by a non-space, the closing `$` is preceded by
 * a non-space and not followed by a digit (so "$5 and $10" is money), `\$` never opens or closes, `$$` is not inline math, and a span never crosses a line.
 */
export const INLINE_MATH_MAX_LENGTH = 500;

export interface InlineMathSpan {
  /** Offset of the opening `$`. */
  readonly from: number;
  /** Offset just after the closing `$`. */
  readonly to: number;
  readonly latex: string;
}

const isSpace = (ch: string | undefined): boolean => ch === undefined || /\s/.test(ch);

/** Whether the character at `index` is escaped by an odd run of backslashes before it. */
function isEscaped(text: string, index: number): boolean {
  let slashes = 0;
  while (text[index - 1 - slashes] === '\\') slashes++;
  return slashes % 2 === 1;
}

/** The span opening exactly at `from`, or null. Bounded by `INLINE_MATH_MAX_LENGTH`, so scanning a text is linear. */
export function inlineMathAt(text: string, from: number): InlineMathSpan | null {
  if (text[from] !== '$' || text[from + 1] === '$' || text[from - 1] === '$' || isSpace(text[from + 1]) || isEscaped(text, from)) return null;
  const limit = Math.min(text.length, from + INLINE_MATH_MAX_LENGTH + 2);
  for (let i = from + 1; i < limit; i++) {
    const ch = text[i];
    if (ch === '\n') return null;
    if (ch !== '$' || isEscaped(text, i)) continue;
    // The first unescaped `$` decides: it closes the span or there is none.
    if (isSpace(text[i - 1]) || text[i + 1] === '$' || /\d/.test(text[i + 1] ?? '')) return null;
    return { from, to: i + 1, latex: text.slice(from + 1, i) };
  }
  return null;
}

export function findInlineMath(text: string): InlineMathSpan[] {
  const spans: InlineMathSpan[] = [];
  for (let at = text.indexOf('$'); at !== -1; at = text.indexOf('$', at)) {
    const span = inlineMathAt(text, at);
    if (span) spans.push(span);
    at = span ? span.to : at + 1;
  }
  return spans;
}

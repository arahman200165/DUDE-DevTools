import { describe, expect, it } from 'vitest';
import { findInlineMath } from './inline-math.js';
import { noteToMarkdown } from './markdown.js';
import { markdownToDoc } from './markdown-to-doc.js';

const latexOf = (text: string): string[] => findInlineMath(text).map(span => span.latex);

describe('inline math (Milestone 1096)', () => {
  it('finds spans and leaves money, escapes and block math alone', () => {
    expect(latexOf('a $x^2$ and $\\frac{1}{2}$.')).toEqual(['x^2', '\\frac{1}{2}']);
    expect(latexOf('$5 and $10')).toEqual([]);
    expect(latexOf('\\$x$ and $ y $ and $$z$$ and $a\nb$')).toEqual([]);
  });

  it('survives Markdown both ways with TeX backslashes, underscores and stars as typed', () => {
    const source = 'Sum $\\sum_{i} a_i * b_i \\\\ \\{x\\}$ done\n';
    const { doc } = markdownToDoc(source);
    expect(noteToMarkdown(doc).replace(/ \^\S+/g, '')).toBe(source);
    doc.destroy();
  });

  it('keeps a pipe escaped inside a table cell', () => {
    const source = '| a |\n| --- |\n| $\\|x\\|$ |\n';
    const { doc } = markdownToDoc(source);
    expect(noteToMarkdown(doc)).toBe(source);
    doc.destroy();
  });
});

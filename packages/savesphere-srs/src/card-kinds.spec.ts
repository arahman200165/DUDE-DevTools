import { describe, expect, it } from 'vitest';
import { CARD_LIMITS, parseCards, parseCloze, renderCloze, splitSections } from './card-kinds.js';

const ok = <T>(r: { ok: boolean; value?: T; error?: unknown }): T => { expect(r.ok).toBe(true); return r.value as T; };
const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? 'ok' : r.error?.code);

describe('parseCloze', () => {
  it('reads numbers, answers, hints and positions', () => {
    const text = 'The {{c1::mitochondria::organelle}} makes {{c2::ATP}}; {{c1::again}}.';
    const clozes = ok(parseCloze(text));
    expect(clozes.map((c) => [c.number, c.answer, c.hint])).toEqual([[1, 'mitochondria', 'organelle'], [2, 'ATP', undefined], [1, 'again', undefined]]);
    for (const c of clozes) expect(text.slice(c.start, c.end)).toMatch(/^\{\{c\d::.*\}\}$/);
  });
  it('treats lookalikes as plain text', () => {
    expect(ok(parseCloze('{{c}} {{cx::a}} {{ c1::a}} {c1::a} {{c1:a}}'))).toEqual([]);
  });
  it('reports hostile inputs as typed errors and never throws', () => {
    expect(code(parseCloze('a {{c1::never closed'))).toBe('unclosed-cloze');
    expect(code(parseCloze('{{c1::'))).toBe('unclosed-cloze');
    expect(code(parseCloze('{{c1::outer {{c2::inner}} tail}}'))).toBe('nested-cloze');
    expect(code(parseCloze('{{c1::{{c1::x}}}}'))).toBe('nested-cloze');
    expect(code(parseCloze('{{c1::}}'))).toBe('empty-cloze');
    expect(code(parseCloze('{{c1::   ::hint}}'))).toBe('empty-cloze');
    expect(code(parseCloze('{{c0::x}}'))).toBe('bad-cloze-number');
    expect(code(parseCloze('{{c100::x}}'))).toBe('bad-cloze-number');
    expect(code(parseCloze('{{c999999::x}}'))).toBe('bad-cloze-number');
    expect(code(parseCloze(Array.from({ length: 21 }, (_, i) => `{{c${i + 1}::x}}`).join(' ')))).toBe('too-many-clozes');
    expect(ok(parseCloze(Array.from({ length: 20 }, (_, i) => `{{c${i + 1}::x}}`).join(' '))).length).toBe(20);
  });
  it('limits the text to 10,000 characters and stays linear on a pathological input', () => {
    expect(ok(parseCloze('a'.repeat(CARD_LIMITS.maxSideChars))).length).toBe(0);
    expect(code(parseCloze('a'.repeat(CARD_LIMITS.maxSideChars + 1)))).toBe('text-too-long');
    const started = Date.now();
    expect(code(parseCloze('{{c1::'.repeat(1600)))).toBe('nested-cloze');
    expect(code(parseCloze('{{c'.repeat(3300)))).toBe('ok');
    expect(code(parseCloze(`{{c1::x${'}'.repeat(9000)}`))).toBe('ok');
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('renderCloze', () => {
  const text = 'The {{c1::heart::organ}} pumps {{c2::blood}} and {{c1::oxygen}}.';
  it('hides the asked number on the question side and shows the others plainly', () => {
    expect(ok(renderCloze(text, 0, 'question'))).toBe('The [organ] pumps blood and […].');
    expect(ok(renderCloze(text, 1, 'question'))).toBe('The heart pumps […] and oxygen.');
  });
  it('reveals the answer on the answer side', () => {
    expect(ok(renderCloze(text, 0, 'answer'))).toBe('The **heart** pumps blood and **oxygen**.');
    expect(ok(renderCloze(text, 1, 'answer'))).toBe('The heart pumps **blood** and oxygen.');
  });
  it('passes the surrounding Markdown and any raw HTML through as text, unrendered', () => {
    expect(ok(renderCloze('<b>x</b> `{{c1::code}}` [l](u)', 0, 'question'))).toBe('<b>x</b> `[…]` [l](u)');
  });
  it('returns typed errors', () => {
    expect(code(renderCloze('{{c1::', 0, 'question'))).toBe('unclosed-cloze');
    expect(code(renderCloze('x', -1, 'question'))).toBe('ordinal-out-of-range');
    expect(code(renderCloze('x', 1.5, 'question'))).toBe('ordinal-out-of-range');
  });
});

describe('parseCards', () => {
  const body = '## Front\n\nCapital of France?\n\n## Back\n\nParis\n';
  it('reads the template sections', () => {
    expect(splitSections(body)).toEqual({ front: 'Capital of France?', back: 'Paris' });
    expect(ok(parseCards(body, 'basic'))).toEqual([{ ordinal: 0, front: 'Capital of France?', back: 'Paris' }]);
  });
  it('makes two cards for a reversed note', () => {
    expect(ok(parseCards(body, 'reversed'))).toEqual([
      { ordinal: 0, front: 'Capital of France?', back: 'Paris' },
      { ordinal: 1, front: 'Paris', back: 'Capital of France?' },
    ]);
  });
  it('makes a card per cloze number, with the Back section as extra text', () => {
    const cloze = '## Front\n\n{{c1::Paris}} is the capital of {{c2::France}}.\n\n## Back\n\nEurope\n';
    expect(ok(parseCards(cloze, 'cloze'))).toEqual([
      { ordinal: 0, front: '[…] is the capital of France.', back: '**Paris** is the capital of France.\n\nEurope' },
      { ordinal: 1, front: 'Paris is the capital of […].', back: 'Paris is the capital of **France**.\n\nEurope' },
    ]);
    expect(ok(parseCards('{{c3::x}} body only', 'cloze'))[0].ordinal).toBe(2);
  });
  it('reports typed errors', () => {
    expect(code(parseCards('## Front\n\nq\n', 'basic'))).toBe('missing-back');
    expect(code(parseCards('## Back\n\na\n', 'basic'))).toBe('missing-front');
    expect(code(parseCards('', 'cloze'))).toBe('missing-front');
    expect(code(parseCards('## Front\n\nno deletion here\n', 'cloze'))).toBe('no-cloze');
    expect(code(parseCards('## Front\n\n{{c1::a\n', 'cloze'))).toBe('unclosed-cloze');
    expect(code(parseCards(body, 'weird' as never))).toBe('unknown-kind');
  });
  it('enforces 10,000 characters per side', () => {
    const big = (n: number) => `## Front\n\n${'f'.repeat(n)}\n\n## Back\n\nb`;
    expect(code(parseCards(big(CARD_LIMITS.maxSideChars), 'basic'))).toBe('ok');
    expect(code(parseCards(big(CARD_LIMITS.maxSideChars + 1), 'basic'))).toBe('side-too-long');
    expect(code(parseCards(`## Front\n\n{{c1::${'x'.repeat(CARD_LIMITS.maxSideChars)}}}\n`, 'cloze'))).toBe('side-too-long');
  });
  it('never throws on arbitrary text', () => {
    const noise = ['#', '## Front', '## Front\n## Back\n## Front', '\u0000{{c1::\u0000', '{{c1::a}}'.repeat(30), '## Back\n{{c1::', '\r\n## Front\r\nq\r\n## Back\r\na'];
    for (const body of noise) for (const kind of ['basic', 'reversed', 'cloze'] as const) expect(() => parseCards(body, kind)).not.toThrow();
  });
});

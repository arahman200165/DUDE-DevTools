import { describe, expect, it } from 'vitest';
import { COPILOT_RENDER_LIMITS, copilotItemLinkIds, renderCopilotMarkdown } from './copilot-render.js';
import type { CopilotBlock, CopilotInline } from './copilot-render.js';

const ID = '018f3a5e-7b1c-7a2d-8e4f-00000000000a';
const render = (text: string): CopilotBlock[] => renderCopilotMarkdown(text).blocks;
const para = (text: string): CopilotInline[] => {
  const block = render(text)[0];
  if (!block || block.type !== 'paragraph') throw new Error('not a paragraph');
  return block.children;
};
/** Every piece of visible text the tree carries (text, code and label fields), to assert what could ever reach a template. */
function strings(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    for (const [k, v] of Object.entries(o)) {
      if ((k === 'text' || k === 'label') && typeof v === 'string') out.push(v);
      else strings(v, out);
    }
  }
  return out;
}
const ALLOWED_TYPES = new Set(['paragraph', 'heading', 'code-block', 'list', 'text', 'break', 'bold', 'italic', 'code', 'item-link']);
function types(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const v of value) types(v, out);
  else if (value && typeof value === 'object') {
    const t = (value as { type?: unknown }).type;
    if (typeof t === 'string') out.add(t);
    for (const v of Object.values(value)) types(v, out);
  }
  return out;
}

describe('renderCopilotMarkdown: the closed subset', () => {
  it('renders paragraphs, soft breaks, bold, italic, code and nesting', () => {
    expect(para('Hello **bold** and *italic* and `code`.\nNext line')).toEqual([
      { type: 'text', text: 'Hello ' }, { type: 'bold', children: [{ type: 'text', text: 'bold' }] }, { type: 'text', text: ' and ' },
      { type: 'italic', children: [{ type: 'text', text: 'italic' }] }, { type: 'text', text: ' and ' }, { type: 'code', text: 'code' },
      { type: 'text', text: '.' }, { type: 'break' }, { type: 'text', text: 'Next line' },
    ]);
    expect(para('**a *b* c**')).toEqual([{ type: 'bold', children: [{ type: 'text', text: 'a ' }, { type: 'italic', children: [{ type: 'text', text: 'b' }] }, { type: 'text', text: ' c' }] }]);
    expect(render('one\n\ntwo')).toHaveLength(2);
  });

  it('renders headings, code blocks, bullet and numbered lists', () => {
    const blocks = render('# Title\n\n###### Deep\n\n- a\n- **b**\n  more\n\n3. x\n4. y\n\n```ts\nconst a = "<b>";\n\nx\n```\nafter');
    expect(blocks[0]).toEqual({ type: 'heading', level: 1, children: [{ type: 'text', text: 'Title' }] });
    expect(blocks[1]).toMatchObject({ type: 'heading', level: 4 });
    expect(blocks[2]).toEqual({ type: 'list', ordered: false, start: 1, items: [[{ type: 'text', text: 'a' }], [{ type: 'bold', children: [{ type: 'text', text: 'b' }] }, { type: 'break' }, { type: 'text', text: 'more' }]] });
    expect(blocks[3]).toEqual({ type: 'list', ordered: true, start: 3, items: [[{ type: 'text', text: 'x' }], [{ type: 'text', text: 'y' }]] });
    expect(blocks[4]).toEqual({ type: 'code-block', text: 'const a = "<b>";\n\nx', lang: 'ts' });
    expect(blocks[5]).toMatchObject({ type: 'paragraph' });
  });

  it('turns only savesphere item links by UUIDv7 into item-link tokens', () => {
    expect(para(`See [my **note**](savesphere:item/${ID}) now`)).toEqual([
      { type: 'text', text: 'See ' }, { type: 'item-link', itemId: ID, label: 'my **note**' }, { type: 'text', text: ' now' },
    ]);
    expect(copilotItemLinkIds(renderCopilotMarkdown(`- [a](savesphere:item/${ID})\n\n**[b](savesphere:item/${ID})** [c](savesphere:item/018f3a5e-7b1c-7a2d-8e4f-00000000000b)`))).toEqual([ID, '018f3a5e-7b1c-7a2d-8e4f-00000000000b']);
    // Not a UUIDv7, wrong scheme shape, extra path or query: literal text, no token.
    for (const bad of ['savesphere:item/not-an-id', 'savesphere:item/' + ID + '/x', 'savesphere:item/' + ID + '?q=1', 'SAVESPHERE:item/' + ID, 'savesphere://item/' + ID, 'savesphere:vault/' + ID, ' savesphere:item/' + ID, 'savesphere:item/018f3a5e-7b1c-4a2d-8e4f-00000000000a']) {
      expect(types(renderCopilotMarkdown(`[x](${bad})`).blocks).has('item-link')).toBe(false);
    }
  });
});

describe('renderCopilotMarkdown: hostile fixtures', () => {
  const hostile = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '<a href="javascript:alert(1)">x</a>',
    '[click](javascript:alert(1))',
    '[click](JaVaScRiPt:alert(1))',
    '[click](data:text/html;base64,PHNjcmlwdD4=)',
    '[click](https://evil.test/steal?x=1)',
    '![x](https://evil.test/pixel.png)',
    '![x](savesphere:item/' + ID + ')',
    '[![x](https://evil.test/a.png)](https://evil.test)',
    '<https://evil.test>',
    'https://evil.test/auto-link',
    '[[[nested]]](https://x.test) [a [b [c]]](https://x.test)',
    '[x](https://a.test "title") [y]( https://a.test )',
    '<svg onload=alert(1)>',
    '<iframe src="https://evil.test"></iframe>',
    '&lt;script&gt;',
    '> quote\n| a | b |\n|---|---|\n---',
    '[x]:https://evil.test\n\n[x]',
    '[a](' + 'b'.repeat(5000) + ')',
  ];
  it('never produces a token other than the closed set, and no token can carry a URL or markup', () => {
    for (const input of hostile) {
      const tree = renderCopilotMarkdown(input);
      for (const t of types(tree.blocks)) expect(ALLOWED_TYPES.has(t)).toBe(true);
      // Only item-link tokens may carry an itemId, and only a UUIDv7.
      expect(copilotItemLinkIds(tree).every((id) => /^[0-9a-f-]{36}$/.test(id))).toBe(true);
      expect(JSON.stringify(tree)).not.toMatch(/"(href|src|url|html|attrs|style)"/);
    }
  });

  it('keeps HTML and external URLs as plain visible text', () => {
    expect(strings(render('<script>alert(1)</script>')).join('')).toContain('<script>alert(1)</script>');
    const link = para('[click](https://evil.test/steal)');
    expect(link.map((t) => t.type)).toEqual(['text']);
    expect(strings(link).join('')).toBe('[click](https://evil.test/steal)');
    expect(strings(para('![x](https://evil.test/p.png)')).join('')).toBe('![x](https://evil.test/p.png)');
    expect(strings(para('[click](javascript:alert(1))')).join('')).toBe('[click](javascript:alert(1))');
    // Images never become any token but text, whatever the URL.
    expect(types(render('![x](savesphere:item/' + ID + ')')).has('item-link')).toBe(false);
  });

  it('does not let a code block or inline code interpret anything', () => {
    const tree = render('```\n[x](savesphere:item/' + ID + ') **b** <b>\n```\n\n`[x](savesphere:item/' + ID + ')`');
    expect(types(tree).has('item-link')).toBe(false);
    expect(tree[0]).toMatchObject({ type: 'code-block', lang: null });
    expect(strings(tree[0]).join('')).toContain('**b** <b>');
  });

  it('sanitises the code-block language and strips control and bidi characters', () => {
    expect(render('```ts" onclick="x\ncode\n```')[0]).toMatchObject({ type: 'code-block' });
    const lang = (render('```js<script>\ncode\n```')[0] as { lang: string | null }).lang;
    expect(lang === null || /^[A-Za-z0-9_+#.-]*$/.test(lang)).toBe(true);
    const text = strings(render('a\u0000b\u202ec\u2066d\u009fe\u0007f')).join('');
    expect(text).not.toMatch(/[\u0000-\u0008\u202a-\u202e\u2066-\u2069\u007f-\u009f]/);
  });

  it('is bounded: huge input, many blocks, many list items, deep and unmatched markers', () => {
    const huge = renderCopilotMarkdown('word '.repeat(60_000));
    expect(huge.truncated).toBe(true);
    expect(strings(huge.blocks).join('').length).toBeLessThanOrEqual(COPILOT_RENDER_LIMITS.inputChars);
    const many = renderCopilotMarkdown('p\n\n'.repeat(5000));
    expect(many.blocks).toHaveLength(COPILOT_RENDER_LIMITS.blocks);
    expect(many.truncated).toBe(true);
    const items = renderCopilotMarkdown('- x\n'.repeat(1000));
    expect((items.blocks[0] as { items: unknown[] }).items).toHaveLength(COPILOT_RENDER_LIMITS.listItems);
    expect(items.truncated).toBe(true);
    // Nesting stops at the inline depth; the rest is literal text.
    const nested = renderCopilotMarkdown('**a *b **c *d *e* d* c** b* a**');
    let depth = 0;
    let level: CopilotInline[] = (nested.blocks[0] as { children: CopilotInline[] }).children;
    while (level[0] && (level[0].type === 'bold' || level[0].type === 'italic')) {
      depth++;
      level = level[0].children;
    }
    expect(depth).toBeLessThanOrEqual(COPILOT_RENDER_LIMITS.inlineDepth);
    const started = Date.now();
    for (const input of ['*a '.repeat(30_000), '**a '.repeat(25_000), '[a'.repeat(50_000), '[a](' .repeat(25_000), '`'.repeat(90_000), '*'.repeat(90_000), '*a**'.repeat(20_000), '[['.repeat(40_000)]) {
      expect(() => renderCopilotMarkdown(input)).not.toThrow();
    }
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  it('never throws on non-string input and returns an empty tree', () => {
    for (const v of [null, undefined, 5, {}, [], Symbol('x'), 10n]) expect(renderCopilotMarkdown(v)).toEqual({ blocks: [], truncated: false });
    expect(renderCopilotMarkdown('')).toEqual({ blocks: [], truncated: false });
  });

  it('survives seeded random Markdown soup without throwing and stays inside the token set', () => {
    let seed = 1234567;
    const rand = (): number => {
      seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x297a2d39) >>> 0;
      return seed / 0x100000000;
    };
    const parts = ['*', '**', '`', '```', '[', ']', '(', ')', '!', '<', '>', '#', '- ', '1. ', '\n', '\n\n', ' ', 'text', `savesphere:item/${ID}`, 'https://x.test', '\u202e', '[[', '~~~'];
    for (let n = 0; n < 400; n++) {
      let input = '';
      for (let k = Math.floor(rand() * 60); k > 0; k--) input += parts[Math.floor(rand() * parts.length)];
      const tree = renderCopilotMarkdown(input);
      for (const t of types(tree.blocks)) expect(ALLOWED_TYPES.has(t)).toBe(true);
    }
  });
});

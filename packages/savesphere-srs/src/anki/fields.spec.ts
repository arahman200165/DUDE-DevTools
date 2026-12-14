import { describe, expect, it } from 'vitest';
import { ankiFieldToMarkdown, decodeEntities, safeHref, type MediaRef } from './fields.js';
import { FIELD_LIMITS } from './limits.js';
import { markdownToAnkiHtml } from './writer-model.js';

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const mediaMap = new Map<string, MediaRef>([['cat.png', { index: 0, name: 'cat.png' }], ['purr.mp3', { index: 1, name: 'purr.mp3' }], ['a b.png', { index: 2, name: 'a b.png' }]]);
const md = (html: string) => { const r = ankiFieldToMarkdown(html, { mediaMap }); if (!r.ok) throw new Error(r.code); return r.text; };

describe('pinned vectors from the Milestone 1005 corpus (fixtures 3001 to 3012)', () => {
  it.each([
    ['bonjour', 'bonjour'],
    ['<b>merci</b> <i>beaucoup</i><br>two lines', '**merci** *beaucoup*\ntwo lines'],
    ['<ul><li>thanks</li><li>a lot</li></ul>', '- thanks\n- a lot'],
    ['un chat <img src="cat.png">', 'un chat [image: cat.png](media:0)'],
    ['a cat [sound:purr.mp3]', 'a cat [audio: purr.mp3](media:1)'],
    ['la <u>maison</u>', 'la maison'],
    ['{{c1::Paris}} is the capital of {{c2::France}}', '{{c1::Paris}} is the capital of {{c2::France}}'],
    ['The {{c1::mitochondria::organelle}} is the powerhouse', 'The {{c1::mitochondria::organelle}} is the powerhouse'],
    ['Extra: <i>Europe</i>', 'Extra: *Europe*'],
    ['<script>alert(1)</script>safe text', 'safe text'],
    ['<img src=x onerror="alert(document.cookie)">after', 'after'],
    ['<style>body{display:none}</style>styled', 'styled'],
    ['<a href="javascript:alert(1)">click</a> <a href="https://example.com/p">ok</a>', 'click [ok](https://example.com/p)'],
    ['<iframe src="https://evil.example"></iframe><svg onload=alert(1)></svg>x', 'x'],
    ['<div style="x:expression(alert(1))">&lt;script&gt;alert(2)&lt;/script&gt;</div>', '&lt;script>alert(2)&lt;/script>'],
  ])('%s', (html, expected) => { expect(md(html)).toBe(expected); });

  it('reports the media a field uses, in order, and drops files that are not in the package', () => {
    const r = ankiFieldToMarkdown('<img src="purr.mp3"> <img src="cat.png"> [sound:nothing.mp3] <img src="cat.png"> <img src="a%20b.png">', { mediaMap });
    expect(r).toMatchObject({ ok: true, media: [1, 0, 2] });
    expect(r.ok && r.text).toBe('[image: purr.mp3](media:1) [image: cat.png](media:0) [image: cat.png](media:0) [image: a b.png](media:2)');
    expect(md('<img src="data:image/png;base64,AAAA"> <img src="/etc/passwd"> <img src="https://example.com/x.png">')).toBe('[image](https://example.com/x.png)');
  });
});

describe('conversion rules', () => {
  it('handles blocks, lists, code, headings and tables', () => {
    expect(md('<h1>T</h1><p>one</p><p>two</p>')).toBe('# T\n\none\n\ntwo');
    expect(md('<div>a</div><div>b</div>')).toBe('a\nb');
    expect(md('<ol><li>x<ul><li>y</li></ul></li><li>z</li></ol>')).toBe('1. x\n   - y\n2. z');
    expect(md('<pre>a\n  <b>b</b>\n`x`</pre>')).toBe('```\na\n  b\n`x`\n```');
    expect(md('use <code>a`b</code> now')).toBe('use `` a`b `` now');
    expect(md('<table><tr><td>a</td><td>b</td></tr></table>')).toBe('a b');
    expect(md('a<hr>b')).toBe('a\n\n---\n\nb');
    expect(md('<b> bold </b>x')).toBe('**bold** x');
    expect(md('<b></b><i> </i>x')).toBe('x');
  });

  it('escapes Markdown specials, writes < as &lt;, and keeps cloze braces and MathJax', () => {
    expect(md('a*b `c` d_e f_ g')).toBe('a\\*b \\`c\\` d_e f\\_ g');
    expect(md('1. foo # h - x')).toBe('1\\. foo # h - x');
    expect(md('# h<br>- item<br>&gt; q')).toBe('\\# h\n\\- item\n\\> q');
    expect(md('x](y) and [z]')).toBe('x&#93;(y) and [z]');
    expect(md('a &lt; b &amp;lt; &copy; &#65; &#x1F600; &bogus; AT&T')).toBe('a &lt; b &amp;lt; © A \u{1F600} &amp;bogus; AT&T');
    expect(md('\\(x_1 &lt; 2\\) and \\[y*z\\]')).toBe('\\(x_1 &lt; 2\\) and \\[y*z\\]');
    expect(md('a\\b \\(unclosed')).toBe('a\\\\b \\\\(unclosed');
  });

  it('allows only http, https and mailto links and never keeps an unsafe href', () => {
    expect(md('<a href="mailto:a@b.c">mail</a>')).toBe('[mail](mailto:a@b.c)');
    expect(md('<a href="HTTP://x.example/a b(c)">t</a>')).toBe('[t](HTTP://x.example/a%20b%28c%29)');
    for (const bad of ['javascript:alert(1)', ' JaVa\nScRiPt:alert(1)', 'data:text/html,x', 'vbscript:x', '//evil.example', '/relative', '#frag', 'file:///etc/passwd', '&#106;avascript:alert(1)'])
      expect(md(`<a href="${bad}">t</a>`)).toBe('t');
    expect(safeHref('https://a.example/x')).toBe('https://a.example/x');
    expect(safeHref('ftp://a')).toBeNull();
  });

  it('decodes entities with a bounded lookahead and leaves unknown ones as text', () => {
    expect(decodeEntities('&amp;&lt;&gt;&quot;&#39;&#x27;&nbsp;')).toBe('&<>"\'\' ');
    expect(decodeEntities('&#0; &#xD800; &#99999999; &')).toBe('� � � &');
    expect(decodeEntities('&' + 'a'.repeat(100) + ';')).toBe('&' + 'a'.repeat(100) + ';');
  });

  it('strips comments, declarations, raw-text elements and event attributes without evaluating anything', () => {
    expect(md('a<!-- <script>x</script> -->b<!DOCTYPE html><?xml x?>c')).toBe('abc');
    expect(md('<script>if (a<b) x</script>ok<style><b>x</style>fine')).toBe('okfine');
    expect(md('<object data=x><embed src=y></object>z<noscript>n</noscript>')).toBe('z');
    expect(md('<script>never closed <b>x')).toBe('');
    expect(md('<b onclick="x()" style="a">t</b>')).toBe('**t**');
  });

  it('treats a stray < as text', () => {
    expect(md('1 < 2 and a<b)')).toBe('1 &lt; 2 and a&lt;b)');
    expect(md('<<>>')).toBe('&lt;&lt;>>');
  });
});

describe('budgets', () => {
  it('a field over 1 MiB is field-too-large', () => {
    expect(ankiFieldToMarkdown('x'.repeat(FIELD_LIMITS.maxChars))).toMatchObject({ ok: true });
    expect(ankiFieldToMarkdown('x'.repeat(FIELD_LIMITS.maxChars + 1))).toEqual({ ok: false, code: 'field-too-large' });
    expect(ankiFieldToMarkdown('x'.repeat(3 * 1024 * 1024))).toEqual({ ok: false, code: 'field-too-large' });
  });

  it('too many tags, too deep and too much output are field-too-complex', () => {
    expect(ankiFieldToMarkdown('<div>'.repeat(150_000))).toEqual({ ok: false, code: 'field-too-complex' });
    expect(ankiFieldToMarkdown('<b>x</b>'.repeat(100_000))).toEqual({ ok: false, code: 'field-too-complex' });
    expect(ankiFieldToMarkdown('<br>'.repeat(400_000 / 4))).toEqual({ ok: false, code: 'field-too-complex' });
    expect(ankiFieldToMarkdown('<span>'.repeat(FIELD_LIMITS.maxDepth + 1))).toEqual({ ok: false, code: 'field-too-complex' });
    expect(ankiFieldToMarkdown('<span>'.repeat(FIELD_LIMITS.maxDepth) + 'ok')).toMatchObject({ ok: true, text: 'ok' });
    const worst = ankiFieldToMarkdown('<'.repeat(FIELD_LIMITS.maxChars)); // 4 MiB of &lt;: exactly the output budget
    expect(worst.ok && worst.text.length).toBe(FIELD_LIMITS.maxOutputChars);
    expect(ankiFieldToMarkdown('*'.repeat(FIELD_LIMITS.maxChars))).toMatchObject({ ok: true });
  });

  it('is linear on adversarial inputs (each finishes in well under 3 s)', () => {
    const MiB = FIELD_LIMITS.maxChars;
    const inputs: Record<string, string> = {
      unclosedTags: '<a '.repeat(MiB / 3), lt: '<'.repeat(MiB), amp: '&'.repeat(MiB), ampHash: '&#'.repeat(MiB / 2), mathOpen: '\\('.repeat(MiB / 2), mathBrk: '\\['.repeat(MiB / 2),
      sound: '[sound:'.repeat(MiB / 7), comments: '<!--'.repeat(MiB / 4), scripts: '<script>'.repeat(MiB / 8), svgs: '<svg>'.repeat(MiB / 5), quotes: '<a href="'.repeat(MiB / 9),
      plain: 'x'.repeat(MiB), spaces: ' '.repeat(MiB), stars: '*'.repeat(MiB), unders: '_a'.repeat(MiB / 2), brackets: ']('.repeat(MiB / 2), tilde: '~'.repeat(MiB), digits: '1.'.repeat(MiB / 2),
      gtMissing: '<b'.repeat(MiB / 2), closeOnly: '</b>'.repeat(MiB / 4), pre: '<pre>' + '`'.repeat(MiB - 12) + '</pre>', code: '<code>' + 'a`'.repeat(MiB / 3),
      mathFar: '\\('.repeat(MiB / 4) + '\\)', nl: '\n'.repeat(MiB), longTag: '<a ' + 'x'.repeat(MiB - 10) + '>',
    };
    for (const [name, html] of Object.entries(inputs)) {
      const t = performance.now();
      const r = ankiFieldToMarkdown(html.slice(0, MiB), { mediaMap });
      const ms = performance.now() - t;
      expect(ms, `${name} took ${ms.toFixed(0)} ms`).toBeLessThan(3000);
      if (r.ok) expect(r.text.length).toBeLessThanOrEqual(FIELD_LIMITS.maxOutputChars);
    }
  });
});

describe('hostile fuzz', () => {
  const PIECES = [
    '<script>', '</script>', '<script', '<SCRIPT >', '<style>', '</style>', '<iframe src=x>', '</iframe>', '<object>', '<embed src=y>', '<svg onload=a>', '</svg>', '<b>', '</b>', '<i>', '</i>', '<u>', '<code>', '</code>',
    '<pre>', '</pre>', '<ul>', '</ul>', '<ol>', '</ol>', '<li>', '</li>', '<p>', '</p>', '<div>', '</div>', '<br>', '<br/>', '<hr>', '<a href="javascript:x">', '<a href="https://e.example/a">', '<a href=mailto:x@y.z>', '<a href=\'JAVA\tSCRIPT:x\'>',
    '</a>', '<img src="cat.png">', '<img src="x" onerror="y">', '<img src=http://e.example/i.png>', '[sound:purr.mp3]', '[sound:', '{{c1::', '::hint}}', '}}', '\\(', '\\)', '\\[', '\\]', '\\', '&lt;script&gt;', '&#x3C;script&#x3E;',
    '&#60;script', '&amp;', '&', '&#', '&#x', '&nbsp;', '<', '>', '<!--', '-->', '<!', '<?', '"', "'", '=', '/', 'javascript:', 'JavaScript:', 'java&#x09;script:', '<scr<script>ipt>', 'onerror=', '*', '**', '_', '`', '``', '~~', '#', '- ', '1. ', '> ', '](', '[', ']',
    'text ', 'é', '日本', '\u0000', '‮', '\n', '\t', ' ', '<table><tr><td>', '</td></tr></table>', '<h1>', '</h1>', '<math>', '<template>', '<noscript>',
  ];

  it('50,000 random and adversarial inputs never throw, stay in budget and never produce <script or javascript:', () => {
    const rand = rng(20261214);
    for (let i = 0; i < 50_000; i++) {
      const n = 1 + Math.floor(rand() * 40);
      let html = '';
      for (let k = 0; k < n; k++) html += rand() < 0.85 ? PIECES[Math.floor(rand() * PIECES.length)]! : String.fromCharCode(Math.floor(rand() * 0xffff));
      const r = ankiFieldToMarkdown(html, { mediaMap });
      if (!r.ok) continue;
      expect(r.text.length).toBeLessThanOrEqual(FIELD_LIMITS.maxOutputChars);
      expect(/<script/i.test(r.text), JSON.stringify(html)).toBe(false);
      expect(/javascript:/i.test(r.text), JSON.stringify(html)).toBe(false);
      expect(/[\u0000-\u0008\u000b-\u001f\u007f‪-‮]/.test(r.text), JSON.stringify(html)).toBe(false);
      expect(r.text).toBe(r.text.trim());
    }
  });

  it('whatever the converter writes, the exporter turns into HTML with only its own tags', () => {
    const rand = rng(77);
    const allowed = /^<\/?(?:b|i|s|br|code|pre|ul|ol|li)>|^<a href="(?:https?:\/\/|mailto:)[^"<>\s]*">|^<\/a>|^<img src="[^"<>]*">/i;
    for (let i = 0; i < 5000; i++) {
      let html = '';
      for (let k = 0, n = 1 + Math.floor(rand() * 30); k < n; k++) html += PIECES[Math.floor(rand() * PIECES.length)]!;
      const r = ankiFieldToMarkdown(html, { mediaMap });
      if (!r.ok) continue;
      const out = markdownToAnkiHtml(r.text, { mediaName: () => undefined });
      for (let at = out.indexOf('<'); at >= 0; at = out.indexOf('<', at + 1)) expect(allowed.test(out.slice(at, at + 400)), `${JSON.stringify(html)} -> ${JSON.stringify(out)}`).toBe(true);
      expect(/href="javascript/i.test(out)).toBe(false);
    }
  });
});

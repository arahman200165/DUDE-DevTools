// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it } from 'vitest';
import { highlightCode } from './code-highlight.js';
import { createSaveSphereExtensions } from './extensions.js';

const read = (code: string, language: string): string[] => highlightCode(code, language).map(token => `${token.kind}:${code.slice(token.from, token.to)}`);

describe('code highlighting and inline math decorations (Milestone 1096)', () => {
  let editor: Editor | null = null;
  afterEach(() => {
    editor?.destroy();
    editor = null;
  });

  it('marks comments, strings, numbers, keywords and tags, and leaves unknown languages plain', () => {
    expect(read('const a = "x//y"; // 2', 'ts')).toEqual(['keyword:const', 'string:"x//y"', 'comment:// 2']);
    expect(read('def f(): return 10 # ok', 'python')).toEqual(['keyword:def', 'keyword:return', 'number:10', 'comment:# ok']);
    expect(read('SELECT 1 -- x', 'sql')).toEqual(['keyword:SELECT', 'number:1', 'comment:-- x']);
    expect(read('<a href="u">t</a>', 'html')).toEqual(['tag:<a', 'string:"u"', 'tag:>', 'tag:</a', 'tag:>']);
    expect(read('const a = 1', 'brainfuck')).toEqual([]);
    expect(highlightCode('const a', null)).toEqual([]);
  });

  it('draws both without changing the document', () => {
    const element = document.createElement('div');
    editor = new Editor({
      element,
      editable: false,
      extensions: createSaveSphereExtensions(),
      content: '<p>Area $\\pi r^2$ costs $5 and <code>$x$</code></p><pre><code class="language-js">let n = 1</code></pre>',
    });
    const before = editor.getJSON();
    expect(element.querySelectorAll('.dude-math-inline')).toHaveLength(1);
    expect(element.querySelector('.dude-math-source')!.textContent).toBe('$\\pi r^2$');
    expect([...element.querySelectorAll('.tok-keyword, .tok-number')].map(node => node.textContent)).toEqual(['let', '1']);
    expect(editor.getJSON()).toEqual(before);
  });
});

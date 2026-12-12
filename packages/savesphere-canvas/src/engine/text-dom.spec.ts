// @vitest-environment jsdom
import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import { CanvasStore } from '../store.js';
import type { ThemeColors } from './element-painters.js';
import { createTextRenderer, isSafeLink, renderTextContent } from './text-dom.js';

const colors: ThemeColors = { fg: 'rgb(1, 2, 3)', muted: 'gray', accent: 'blue', bg: 'black', surface: 'green', border: 'orange' };

function setup(runs: Parameters<typeof renderTextContent>[1]) {
  const store = new CanvasStore();
  store.addMany([{ id: 't', kind: 'text', w: 100, h: 30, richText: runs }]);
  return { store, el: store.get('t')!, ctx: { colors, store } };
}

describe('the static text node', () => {
  it('renders the marks of the runs as elements and the text as text, never as HTML', () => {
    const { el, ctx } = setup([
      [{ t: 'plain ' }, { t: 'bold', bold: true }, { t: ' ' }, { t: 'both', bold: true, italic: true }, { t: ' ' }, { t: 'x', strike: true }, { t: ' ' }, { t: 'c', code: true }],
      [],
      [{ t: '<img src=x onerror=alert(1)> a < b && c > d' }],
    ]);
    const node = document.createElement('div');
    createTextRenderer().mount(node, el, ctx);
    const paras = Array.from(node.querySelectorAll('p'));
    expect(paras).toHaveLength(3);
    expect(paras[0]!.querySelector('strong')?.textContent).toBe('bold');
    expect(paras[0]!.querySelector('strong em')?.textContent).toBe('both');
    expect(paras[0]!.querySelector('s')?.textContent).toBe('x');
    expect(paras[0]!.querySelector('code')?.textContent).toBe('c');
    expect(paras[1]!.querySelector('br')).not.toBeNull(); // an empty paragraph keeps its line
    expect(paras[2]!.textContent).toBe('<img src=x onerror=alert(1)> a < b && c > d'); // angle brackets survive as text
    expect(node.querySelector('img')).toBeNull();
    expect(node.style.color).toBe('rgb(1, 2, 3)');
  });

  it('links only to http, https and mailto addresses', () => {
    const { el, ctx } = setup([[{ t: 'ok', link: 'https://example.com/a' }, { t: ' ' }, { t: 'mail', link: 'mailto:a@b.c' }, { t: ' ' }, { t: 'bad', link: 'javascript:alert(1)' }]]);
    const node = document.createElement('div');
    createTextRenderer().mount(node, el, ctx);
    const links = Array.from(node.querySelectorAll('a'));
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://example.com/a', 'mailto:a@b.c']);
    expect(links[0]!.getAttribute('rel')).toBe('noopener noreferrer nofollow');
    expect(node.textContent).toContain('bad');
    expect(isSafeLink('data:text/html,x')).toBe(false);
    expect(isSafeLink('  HTTPS://x.test')).toBe(true);
    expect(isSafeLink(undefined)).toBe(false);
  });

  it('follows a change of the text (a remote edit) through update', () => {
    const { store, el, ctx } = setup([[{ t: 'one' }]]);
    const node = document.createElement('div');
    const renderer = createTextRenderer();
    renderer.mount(node, el, ctx);
    store.setText('t', 'two\nthree');
    renderer.update!(node, store.get('t')!, ctx);
    expect(Array.from(node.querySelectorAll('p')).map((p) => p.textContent)).toEqual(['two', 'three']);
  });

  it('leaves the element being edited alone, and reports when its node goes away', () => {
    const { store, el, ctx } = setup([[{ t: 'mine' }]]);
    let editing = true;
    const gone: string[] = [];
    const renderer = createTextRenderer({ isEditing: () => editing, onUnmount: (id) => gone.push(id) });
    const node = document.createElement('div');
    node.innerHTML = '<div class="editor">typing</div>';
    renderer.mount(node, el, ctx);
    store.doc.transact(() => ((store.fragment('t')!.get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(0, 'remote '));
    renderer.update!(node, store.get('t')!, ctx);
    expect(node.querySelector('.editor')?.textContent).toBe('typing'); // the editor's DOM is not replaced
    editing = false;
    renderer.update!(node, store.get('t')!, ctx);
    expect(node.textContent).toBe('remote mine');
    renderer.unmount!(node, el);
    expect(gone).toEqual(['t']);
  });

  it('an element with no content is one empty paragraph', () => {
    const store = new CanvasStore();
    store.add({ id: 't', kind: 'text', w: 10, h: 10 });
    const node = document.createElement('div');
    createTextRenderer().mount(node, store.get('t')!, { colors, store });
    expect(node.querySelectorAll('p')).toHaveLength(1);
  });
});

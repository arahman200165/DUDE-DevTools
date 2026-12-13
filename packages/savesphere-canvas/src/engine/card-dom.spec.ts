// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { CardPreviewCache } from '../cards/preview-cache.js';
import { cardData, type CardPreview, type CardPreviewSource } from '../cards/card-model.js';
import { CanvasStore } from '../store.js';
import type { CanvasElement } from '../types.js';
import { bindCardCache, createCardRenderer, fillCard, type CardRendererOptions } from './card-dom.js';
import { DomLayer } from './dom-layer.js';
import type { ThemeColors } from './element-painters.js';

const colors: ThemeColors = { fg: 'red', muted: 'gray', accent: 'blue', bg: 'black', surface: 'green', border: 'orange' };
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

const SHA = 'cd'.repeat(32);
const note = (id: string, over: Partial<CardPreview> = {}): CardPreview => ({ itemId: id, state: 'ready', title: `Title ${id}`, type: 'note', tags: ['one', 'two'], text: 'first line\nsecond line\nthird line\nfourth line\nfifth line\nsixth line\nseventh line', ...over });

function setup(previews: Record<string, CardPreview>, extra: Partial<CardRendererOptions> = {}) {
  const gets: string[] = [];
  const source: CardPreviewSource = { async get(id) { gets.push(id); return previews[id] ?? { itemId: id, state: 'tombstone', title: '', type: null, tags: [] }; }, subscribe: () => () => undefined };
  const cache = new CardPreviewCache(source);
  const open = vi.fn();
  const options: CardRendererOptions = { cache, open, ...extra };
  const store = new CanvasStore();
  const el = (id: string, item: string, h = 160, data: Record<string, unknown> = cardData(item)): CanvasElement => ({ id, kind: 'card', z: 'a0', w: 280, h, data });
  const render = (e: CanvasElement): HTMLElement => {
    const node = document.createElement('div');
    fillCard(node, e, { colors, store }, options);
    return node;
  };
  return { cache, open, options, gets, el, render, store };
}

describe('the card DOM', () => {
  it('shows loading first, then type, title, tags and lines from the preview, all as text', async () => {
    const t = setup({ n1: note('n1', { title: '<img src=x onerror=alert(1)>' }) });
    const e = t.el('k1', 'n1');
    const first = t.render(e);
    expect(first.getAttribute('data-card-state')).toBe('loading');
    expect(first.getAttribute('aria-busy')).toBe('true');
    expect(first.textContent).toContain('Loading…');
    await tick();
    const node = t.render(e);
    expect(node.getAttribute('data-card-state')).toBe('ready');
    expect(node.querySelector('img')).toBeNull();
    expect(node.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(node.textContent).toContain('Note');
    expect(node.textContent).toContain('#one #two');
    expect(node.textContent).toContain('first line');
    expect(node.getAttribute('role')).toBe('group');
    expect(node.getAttribute('aria-label')).toBe('Note: <img src=x onerror=alert(1)>');
  });

  it('shows more lines as the card grows', async () => {
    const t = setup({ n1: note('n1') });
    t.cache.peek('n1');
    await tick();
    const lines = (h: number): number => t.render(t.el('k', 'n1', h)).querySelectorAll('div > div > div').length;
    const small = t.render(t.el('k', 'n1', 120)).textContent!.split('line').length;
    const large = t.render(t.el('k', 'n1', 300)).textContent!.split('line').length;
    expect(large).toBeGreaterThan(small);
    expect(lines(30)).toBe(0);
  });

  it('title opens the item, a real focusable button that does not start a canvas gesture', async () => {
    const t = setup({ n1: note('n1') });
    t.cache.peek('n1');
    await tick();
    const node = t.render(t.el('k1', 'n1'));
    const button = node.querySelector('button')!;
    expect(button.getAttribute('aria-label')).toBe('Open Note: Title n1');
    expect(button.tabIndex).toBe(0);
    const down = vi.fn();
    node.addEventListener('pointerdown', down);
    button.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(down).not.toHaveBeenCalled();
    button.click();
    expect(t.open).toHaveBeenCalledWith('n1');
    button.dispatchEvent(new Event('focus'));
    expect(button.style.outline).toContain('blue');
  });

  it('a tombstone says Item deleted and offers nothing', async () => {
    const t = setup({});
    t.cache.peek('gone');
    await tick();
    const node = t.render(t.el('k1', 'gone'));
    expect(node.getAttribute('data-card-state')).toBe('tombstone');
    expect(node.textContent).toBe('Item deleted');
    expect(node.querySelector('button')).toBeNull();
  });

  it('a trashed item shows Item deleted with its title and a Restore button that calls restore once', async () => {
    let done!: () => void;
    const restore = vi.fn(() => new Promise<void>((r) => { done = r; }));
    const t = setup({ tr: note('tr', { state: 'trashed', title: 'Old plan' }) }, { restore });
    t.cache.peek('tr');
    await tick();
    const node = t.render(t.el('k1', 'tr'));
    expect(node.textContent).toContain('Item deleted');
    expect(node.textContent).toContain('Old plan');
    expect(node.textContent).not.toContain('first line'); // no content of a trashed item
    const buttons = node.querySelectorAll('button');
    expect(buttons).toHaveLength(1); // Restore only: a trashed item is not opened
    expect(buttons[0]!.getAttribute('aria-label')).toBe('Restore Old plan from the trash');
    buttons[0]!.click();
    expect(restore).toHaveBeenCalledWith('tr');
    expect(buttons[0]!.disabled).toBe(true);
    done();
    await tick();
    expect(buttons[0]!.disabled).toBe(false);
    const without = setup({ tr: note('tr', { state: 'trashed', title: 'Old plan' }) });
    without.cache.peek('tr');
    await tick();
    expect(without.render(without.el('k', 'tr')).querySelector('button')).toBeNull();
  });

  it('a vault card says Vault item only: no source read, no title, tags, text or thumbnail', async () => {
    const t = setup({ v1: note('v1', { title: 'Bank password' }) });
    const node = t.render(t.el('k1', 'v1', 400, cardData('v1', true)));
    await tick();
    expect(node.getAttribute('data-card-state')).toBe('vault-locked');
    expect(node.textContent).toBe('Vault item');
    expect(node.getAttribute('aria-label')).toBe('Vault item');
    expect(node.querySelector('button')).toBeNull();
    expect(t.gets).toEqual([]);
    expect(node.innerHTML).not.toContain('Bank');
  });

  it('an unavailable item says so', async () => {
    const source: CardPreviewSource = { get: () => Promise.reject(new Error('x')), subscribe: () => () => undefined };
    const cache = new CardPreviewCache(source);
    const store = new CanvasStore();
    const node = document.createElement('div');
    const el: CanvasElement = { id: 'k', kind: 'card', z: 'a0', w: 200, h: 100, data: cardData('i1') };
    cache.peek('i1');
    await tick();
    fillCard(node, el, { colors, store }, { cache, open: () => undefined });
    expect(node.textContent).toBe('Item unavailable');
  });

  it('asks the host for a thumbnail once per reference, shows it, and drops an oversized or broken one', async () => {
    const thumbnail = vi.fn(async () => 'blob:thumb');
    const t = setup({ im: note('im', { type: 'file', text: undefined, thumb: { kind: 'image', sha256: SHA }, tags: [] }) }, { thumbnail });
    t.cache.peek('im');
    await tick();
    const layer = new DomLayer(document, { card: createCardRenderer(t.options) });
    const node = document.createElement('div');
    const e = t.el('k', 'im');
    fillCard(node, e, { colors, store: t.store }, t.options);
    await tick();
    fillCard(node, e, { colors, store: t.store }, t.options); // a re-fill reuses the URL
    expect(thumbnail).toHaveBeenCalledTimes(1);
    const img = node.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('blob:thumb');
    expect(img.alt).toBe('');
    Object.defineProperty(img, 'naturalWidth', { value: 5000 });
    Object.defineProperty(img, 'naturalHeight', { value: 5000 });
    img.dispatchEvent(new Event('load'));
    expect(node.querySelector('img')).toBeNull();
    layer.destroy();
  });

  it('mounts and updates inside the DOM layer, and bindCardCache marks only the cards of a changed item dirty', async () => {
    const previews: Record<string, CardPreview> = { n1: note('n1', { title: 'First' }) };
    const t = setup(previews);
    t.store.addMany([
      { id: 'k1', kind: 'card', w: 280, h: 160, transform: [0, 0], data: cardData('n1') },
      { id: 'k2', kind: 'card', w: 280, h: 160, transform: [300, 0], data: cardData('n1') },
      { id: 'k3', kind: 'card', w: 280, h: 160, transform: [600, 0], data: cardData('n2') },
    ]);
    const marked: string[][] = [];
    const off = bindCardCache(t.store, t.cache, (ids) => marked.push([...ids]));
    const layer = new DomLayer(document, { card: createCardRenderer(t.options) });
    const cands = t.store.list().map((element) => ({ element, bounds: { x0: 0, y0: 0, x1: 1, y1: 1 } }));
    layer.sync(cands, [0, 0], { colors, store: t.store });
    expect(layer.nodeFor('k1')!.textContent).toContain('Loading');
    await tick();
    expect(marked.flat().sort()).toEqual(['k1', 'k2', 'k3']);
    expect(marked).toHaveLength(2);
    layer.markDirty(['k1']);
    layer.sync(cands, [0, 0], { colors, store: t.store });
    expect(layer.nodeFor('k1')!.textContent).toContain('First');
    off();
    layer.destroy();
  });
});

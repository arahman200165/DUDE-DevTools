// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { CanvasStore } from '../store.js';
import type { Bounds, CanvasElement } from '../types.js';
import { DEFAULT_RENDERERS, DOM_NODE_CAP, DomLayer, domCandidates, selectDomNodes, type DomCandidate, type DomLayerRenderer } from './dom-layer.js';
import type { ThemeColors } from './element-painters.js';

const colors: ThemeColors = { fg: 'red', muted: 'gray', accent: 'blue', bg: 'black', surface: 'green', border: 'orange' };

const cand = (id: string, x: number, y: number, kind: 'text' | 'card' = 'text', extra: Partial<CanvasElement> = {}): DomCandidate => {
  const bounds: Bounds = { x0: x, y0: y, x1: x + 100, y1: y + 40 };
  return { element: { id, kind, z: 'a0', transform: [1, 0, 0, 1, x, y], w: 100, h: 40, ...extra }, bounds };
};

describe('selecting nodes', () => {
  it('keeps everything under the cap, in order', () => {
    const list = [cand('a', 0, 0), cand('b', 10, 10)];
    expect(selectDomNodes(list, [0, 0]).map((c) => c.element.id)).toEqual(['a', 'b']);
    expect(DOM_NODE_CAP).toBe(260);
  });

  it('keeps the nodes nearest the centre when over the cap, and the draw order of the kept ones', () => {
    const list = Array.from({ length: 300 }, (_, i) => cand(`n${i}`, i * 200, 0));
    const kept = selectDomNodes(list, [30_000, 20], DOM_NODE_CAP);
    expect(kept).toHaveLength(260);
    const ids = kept.map((c) => c.element.id);
    expect(ids).toEqual([...ids].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))));
    expect(ids).toContain('n150');
    expect(ids).not.toContain('n0');
    expect(ids).not.toContain('n299');
  });

  it('honours a smaller cap and a zero cap', () => {
    const list = Array.from({ length: 10 }, (_, i) => cand(`n${i}`, i * 200, 0));
    expect(selectDomNodes(list, [0, 0], 3).map((c) => c.element.id)).toEqual(['n0', 'n1', 'n2']);
    expect(selectDomNodes(list, [0, 0], 0)).toEqual([]);
  });

  it('takes only text and card elements at full detail from a cull', () => {
    const b: Bounds = { x0: 0, y0: 0, x1: 100, y1: 40 };
    const el = (id: string, kind: CanvasElement['kind']): CanvasElement => ({ id, kind, z: 'a0' });
    const out = domCandidates([
      { element: el('t', 'text'), bounds: b, detail: 'full' },
      { element: el('c', 'card'), bounds: b, detail: 'full' },
      { element: el('tiny', 'text'), bounds: b, detail: 'placeholder' },
      { element: el('dot', 'card'), bounds: b, detail: 'dot' },
      { element: el('s', 'shape'), bounds: b, detail: 'full' },
    ]);
    expect(out.map((c) => c.element.id)).toEqual(['t', 'c']);
  });
});

describe('the DOM layer', () => {
  const store = new CanvasStore();
  const ctx = { colors, store };
  const make = (renderers = DEFAULT_RENDERERS) => new DomLayer(document, renderers);

  it('sets one transform on the whole layer', () => {
    const layer = make();
    layer.setCamera({ tx: 12, ty: -5, zoom: 2.5 });
    expect(layer.element.style.transform).toBe('translate(12px,-5px) scale(2.5)');
    expect(layer.element.style.pointerEvents).toBe('none');
  });

  it('mounts a positioned node per candidate with its element transform and size', () => {
    const layer = make();
    document.body.appendChild(layer.element);
    const r = layer.sync([cand('t', 30, 40)], [0, 0], ctx);
    expect(r).toEqual({ mounted: 1, capped: false });
    const node = layer.nodeFor('t')!;
    expect(node.parentElement).toBe(layer.element);
    expect(node.style.width).toBe('100px');
    expect(node.style.height).toBe('40px');
    expect(node.style.transform).toBe('matrix(1,0,0,1,30,40)');
    expect(node.style.pointerEvents).toBe('none');
    expect(node.getAttribute('data-canvas-kind')).toBe('text');
    layer.destroy();
  });

  it('caps the nodes at about 260 and reports it', () => {
    const layer = make();
    const list = Array.from({ length: 300 }, (_, i) => cand(`n${i}`, i * 150, 0));
    const r = layer.sync(list, [150 * 150, 0], ctx);
    expect(r.mounted).toBe(260);
    expect(r.capped).toBe(true);
    expect(layer.element.children).toHaveLength(260);
    layer.destroy();
  });

  it('removes nodes that leave the view or fall over the cap, and unmounts them through the renderer', () => {
    const unmounted: string[] = [];
    const renderer: DomLayerRenderer = { mount: (n) => (n.textContent = 'x'), unmount: (_n, el) => void unmounted.push(el.id) };
    const layer = make({ text: renderer });
    layer.sync([cand('a', 0, 0), cand('b', 200, 0)], [0, 0], ctx);
    expect(layer.mountedIds().sort()).toEqual(['a', 'b']);
    layer.sync([cand('b', 200, 0)], [0, 0], ctx);
    expect(layer.mountedIds()).toEqual(['b']);
    expect(layer.element.children).toHaveLength(1);
    expect(unmounted).toEqual(['a']);
    layer.destroy();
    expect(unmounted).toEqual(['a', 'b']);
  });

  it('updates only dirty nodes, and the whole layer when asked', () => {
    let mounts = 0;
    let updates = 0;
    const renderer: DomLayerRenderer = { mount: () => void mounts++, update: () => void updates++ };
    const layer = make({ text: renderer });
    const list = [cand('a', 0, 0), cand('b', 200, 0)];
    layer.sync(list, [0, 0], ctx);
    layer.sync(list, [0, 0], ctx);
    expect([mounts, updates]).toEqual([2, 0]);
    layer.markDirty(['a', 'unknown']);
    layer.sync(list, [0, 0], ctx);
    expect(updates).toBe(1);
    layer.markAllDirty();
    layer.sync(list, [0, 0], ctx);
    expect(updates).toBe(3);
  });

  it('re-mounts into a cleared node when a renderer has no update', () => {
    let mounts = 0;
    const layer = make({ text: { mount: (n) => ((n.textContent = `m${++mounts}`), undefined) } });
    layer.sync([cand('a', 0, 0)], [0, 0], ctx);
    layer.markDirty(['a']);
    layer.sync([cand('a', 0, 0)], [0, 0], ctx);
    expect(layer.nodeFor('a')!.textContent).toBe('m2');
  });

  it('moves the nodes of a transient drag with its matrix, and puts them back after', () => {
    const layer = make();
    const list = [cand('a', 10, 10), cand('b', 300, 10)];
    layer.sync(list, [0, 0], ctx, { transient: { ids: new Set(['a']), matrix: [1, 0, 0, 1, 50, 60] } });
    expect(layer.nodeFor('a')!.style.transform).toBe('matrix(1,0,0,1,60,70)');
    expect(layer.nodeFor('b')!.style.transform).toBe('matrix(1,0,0,1,300,10)');
    layer.sync(list, [0, 0], ctx);
    expect(layer.nodeFor('a')!.style.transform).toBe('matrix(1,0,0,1,10,10)');
  });

  it('fills a text node with the element\'s text (as text, never HTML) in the theme foreground', () => {
    const s = new CanvasStore();
    s.add({ id: 't', kind: 'text', transform: [0, 0], w: 100, h: 40, text: 'a &amp; b && c' });
    const layer = make();
    layer.sync([{ element: s.get('t')!, bounds: s.bounds('t')! }], [0, 0], { colors, store: s });
    const node = layer.nodeFor('t')!;
    expect(node.textContent).toBe('a &amp; b && c');
    expect(node.children).toHaveLength(0);
    expect(node.style.color).toBe(colors.fg);
  });

  it('fills a card node with its title, tags and snippet as text, bounded', () => {
    const layer = make();
    const el: CanvasElement = { id: 'c', kind: 'card', z: 'a0', w: 200, h: 100, data: { title: `<b>${'x'.repeat(500)}</b>`, tags: ['a', 7, 'b'], snippet: 'y'.repeat(2000) } };
    layer.sync([{ element: el, bounds: { x0: 0, y0: 0, x1: 200, y1: 100 } }], [0, 0], ctx);
    const node = layer.nodeFor('c')!;
    expect(node.querySelector('b')).toBeNull();
    const [title, tags, snippet] = Array.from(node.children);
    expect(title!.textContent!.length).toBe(200);
    expect(tags!.textContent).toBe('#a #b');
    expect(snippet!.textContent!.length).toBe(600);
    expect(node.style.background).toBe(colors.surface);
  });
});

// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { CANVAS_EXPORT_LIMITS, CANVAS_MIRROR_FORMAT, CanvasStore, canvasMirrorSidecar, canvasMirrorSidecarJson, canvasSnapshot, canvasSvg, canvasToPngRequest, canvasToSvg, escapeSvgText } from './index.js';
import type { CanvasSnapshot } from './index.js';
import { connector, frame, ink, shape } from './__fixtures__/scene.js';

const SHA = 'ab'.repeat(32);
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

/** Every element kind, in one scene: a frame holding a shape, a text, an image and a card, ink and a connector between two shapes, and a loose shape outside the frame. */
function fullScene(): CanvasStore {
  const s = new CanvasStore();
  s.addMany([
    frame('f1', 0, 0, 400, 300, { style: { title: 'Plan' } }),
    shape('s1', 20, 40, { parent: 'f1', data: { shape: 'ellipse' }, style: { stroke: '#112233', fill: '#445566', sw: 3 } }),
    shape('s2', 200, 40, { parent: 'f1', data: { shape: 'diamond' } }),
    shape('s3', 300, 200, { parent: 'f1', data: { shape: 'triangle' } }),
    shape('s4', 20, 200, { parent: 'f1', data: { shape: 'line' } }),
    connector('c1', { parent: 'f1', bindA: 's1', bindB: 's2' }),
    { id: 't1', kind: 'text', parent: 'f1', transform: [10, 150], w: 200, h: 60, text: 'hello\nworld' },
    { id: 'm1', kind: 'image', parent: 'f1', transform: [220, 120], w: 120, h: 80, data: { sha: SHA } },
    { id: 'k1', kind: 'card', parent: 'f1', transform: [20, 260], w: 180, h: 30, data: { item: 'item-1', title: 'Stored title' } },
    ink('i1', 3, { parent: 'f1', transform: [60, 60] }),
    shape('outside', 900, 900),
    ink('i2', 5, { color: '#ff0000' }),
  ]);
  return s;
}

const wellFormed = (svg: string): Document => {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  expect(doc.getElementsByTagName('parsererror').length, svg.slice(0, 400)).toBe(0);
  return doc;
};

/** The characters in the runs of `ch` that are 20 or longer (the text itself, not the markup around it). */
const run = (text: string, ch: string): number => (text.match(new RegExp(`${ch}{20,}`, 'g')) ?? []).reduce((n, r) => n + r.length, 0);

describe('canvasToSvg', () => {
  it('draws every element kind as well-formed SVG and is deterministic', () => {
    const snap = canvasSnapshot(fullScene());
    const svg = canvasToSvg(snap);
    expect(canvasToSvg(snap)).toBe(svg);
    expect(canvasToSvg({ elements: [...snap.elements].reverse(), texts: snap.texts })).toBe(svg);
    const doc = wellFormed(svg);
    const root = doc.documentElement;
    expect(root.tagName).toBe('svg');
    expect(root.getAttribute('xmlns')).toBe('http://www.w3.org/2000/svg');
    for (const tag of ['path', 'rect', 'ellipse', 'polygon', 'line', 'text', 'image']) expect(doc.getElementsByTagName(tag).length, tag).toBeGreaterThan(0);
    expect(svg).toContain('>hello</tspan>');
    expect(svg).toContain('>world</tspan>');
    expect(svg).toContain('>Plan</text>');
    expect(svg).toContain('>Stored title</text>');
    expect(svg).toContain(`href="sha256:${SHA}"`);
    expect(svg).toContain('stroke="#112233"');
    expect(svg).toContain('fill="#445566"');
    expect(svg).toContain('fill="#ff0000"'); // the red stroke's ink
    expect(svg).not.toMatch(/NaN|Infinity|undefined/);
  });

  it('draws ink through the ink renderer and resolves auto to the chosen colour', () => {
    const s = new CanvasStore();
    s.add(ink('i', 2));
    const black = canvasToSvg(canvasSnapshot(s));
    expect(black).toMatch(/<path d="M[^"]+" fill="#000000"/);
    expect(canvasToSvg(canvasSnapshot(s), { autoColor: '#e0e0e0' })).toMatch(/fill="#e0e0e0"/);
    expect(canvasToSvg(canvasSnapshot(s), { autoColor: 'red" onload="x' })).toMatch(/fill="#000000"/);
  });

  it('has an empty canvas export a one pixel document', () => {
    const out = canvasSvg({ elements: [], texts: {} });
    expect(out).toMatchObject({ width: 1, height: 1 });
    wellFormed(out.svg);
  });

  it('adds a padded view box around the content and a background only for a valid colour', () => {
    const s = new CanvasStore();
    s.add(shape('a', 100, 50, { w: 80, h: 60, style: { sw: 2 } }));
    const out = canvasSvg(canvasSnapshot(s), { padding: 10 });
    expect(out.svg).toContain('viewBox="89 39 102 82"');
    expect(out.width).toBe(102);
    expect(canvasToSvg(canvasSnapshot(s), { background: '#102030' })).toContain('fill="#102030"/>');
    const translucent = canvasToSvg(canvasSnapshot(s), { background: '#10203080' });
    expect(translucent).toContain('fill="#102030" fill-opacity="0.5"');
    for (const hostile of ['red', 'url(#x)', '#12', '#102030" onload="alert(1)', 'javascript:alert(1)']) {
      const svg = canvasToSvg(canvasSnapshot(s), { background: hostile });
      expect(svg, hostile).not.toContain(hostile.slice(0, 4) === 'java' ? 'javascript' : 'onload');
      expect(svg.split('\n')[1] ?? '').not.toMatch(/^<rect x="89"/);
    }
  });

  it('accepts a palette name and falls back for a colour it cannot read', () => {
    const s = new CanvasStore();
    s.add(shape('a', 0, 0, { style: { stroke: 'accent', fill: 'surface', sw: 2 } }));
    s.add(shape('b', 100, 0, { style: { stroke: 'x" onload="alert(1)', fill: 'url(javascript:1)' } }));
    const svg = canvasToSvg(canvasSnapshot(s), { palette: { accent: '#00ff00', surface: '#101010' }, autoColor: '#333333' });
    expect(svg).toContain('stroke="#00ff00"');
    expect(svg).toContain('fill="#101010"');
    expect(svg).toContain('stroke="#333333"');
    expect(svg).not.toContain('onload');
    expect(svg).not.toContain('javascript');
    wellFormed(svg);
  });

  it('rounds numbers, clamps damaged geometry and never writes NaN', () => {
    const snap: CanvasSnapshot = {
      elements: [
        { id: 'a', kind: 'shape', z: 'a0', w: Number.NaN, h: 10, data: { shape: 'rectangle' } },
        { id: 'b', kind: 'shape', z: 'a1', w: 10.123456, h: 10, transform: [1, 0, 0, 1, Number.POSITIVE_INFINITY, 0], data: { shape: 'rectangle' } },
        { id: 'c', kind: 'shape', z: 'a2', w: 10.123456, h: 10, transform: [1, 0, 0, 1, 1.00004, -0], data: { shape: 'rectangle' } },
      ],
      texts: {},
    };
    const svg = canvasToSvg(snap);
    expect(svg).not.toMatch(/NaN|Infinity/);
    expect(svg).toContain('width="10.12"');
    wellFormed(svg);
  });
});

describe('escaping and limits', () => {
  const HOSTILE = [
    '<script>alert(1)</script>',
    ']]><script>alert(1)</script>',
    '</text><script>alert(1)</script><text>',
    '"><img src=x onerror=alert(1)>',
    "' onload='alert(1)",
    '&lt;already&gt; & <b>bold</b>',
    '<!-- comment --> <?xml version="1.0"?> <![CDATA[ x ]]>',
    'a\u0000b\u0008c\u000bd￾e￿z',
    'lone \ud800 high and \udc00 low',
  ];

  it('escapes the text of a text element, a card title and a frame title', () => {
    const s = new CanvasStore();
    s.add({ id: 't', kind: 'text', transform: [0, 0], w: 400, h: 400, text: HOSTILE.join('\n') });
    s.add({ id: 'k', kind: 'card', transform: [0, 500], w: 300, h: 40, data: { item: 'i', title: HOSTILE.join(' ') } });
    s.add(frame('f', 0, 700, 300, 100, { style: { title: HOSTILE.join(' ') } }));
    const svg = canvasToSvg(canvasSnapshot(s), { cardTitle: () => '</text><script>alert(2)</script>' });
    wellFormed(svg);
    expect(svg).not.toContain('<script');
    expect(svg).not.toContain('<img');
    expect(svg).not.toContain(']]>');
    expect(svg).not.toContain('<!--');
    expect(svg).not.toContain('<b>');
    expect(svg).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/);
    expect(svg).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(svg).toContain('&amp;lt;already&amp;gt;');
    expect(svg).toContain('&lt;/text&gt;&lt;script&gt;alert(2)&lt;/script&gt;'); // the live title won over the stored one
    // the document element is the only svg element and every tag is one the exporter writes
    const tags = new Set([...svg.matchAll(/<([a-zA-Z][a-zA-Z0-9]*)/g)].map((m) => m[1]));
    expect([...tags].filter((t) => !['svg', 'defs', 'clipPath', 'rect', 'g', 'text', 'tspan', 'path', 'ellipse', 'polygon', 'line', 'image'].includes(t!))).toEqual([]);
  });

  it('escapes in isolation', () => {
    expect(escapeSvgText('<&>"\'')).toBe('&lt;&amp;&gt;&quot;&#39;');
    expect(escapeSvgText('a\tb\r\nc')).toBe('a b c');
    expect(escapeSvgText(']]>')).toBe(']]&gt;');
    expect(escapeSvgText('😀 ok')).toBe('😀 ok'); // a real surrogate pair stays
  });

  it('cuts a huge text element to the line and character limits', () => {
    const s = new CanvasStore();
    s.add({ id: 'long', kind: 'text', transform: [0, 0], w: 100, h: 100, text: 'x'.repeat(100_000) });
    const one = canvasToSvg(canvasSnapshot(s));
    expect(one.length).toBeLessThan(CANVAS_EXPORT_LIMITS.lineChars + 2_000);
    expect(one).toContain('…');
    s.setText('long', Array.from({ length: 5_000 }, (_, i) => `line ${i}`).join('\n'));
    const many = canvasToSvg(canvasSnapshot(s));
    expect((many.match(/<tspan/g) ?? []).length).toBeLessThanOrEqual(CANVAS_EXPORT_LIMITS.textLines + 1);
    expect(many).not.toContain('line 4999');
    const wide = new CanvasStore();
    wide.add({ id: 'w', kind: 'text', transform: [0, 0], w: 100, h: 100, text: Array.from({ length: 40 }, () => 'y'.repeat(400)).join('\n') });
    const out = canvasToSvg(canvasSnapshot(wide));
    expect(run(out, 'y')).toBeLessThanOrEqual(CANVAS_EXPORT_LIMITS.textChars);
    expect(run(out, 'y')).toBeGreaterThan(CANVAS_EXPORT_LIMITS.textChars - 400);
    wellFormed(out);
  });

  it('cuts a huge card or frame title', () => {
    const s = new CanvasStore();
    s.add({ id: 'k', kind: 'card', transform: [0, 0], w: 100, h: 40, data: { item: 'i', title: 'z'.repeat(50_000) } });
    s.add(frame('f', 0, 100, 100, 100, { style: { title: 'q'.repeat(50_000) } }));
    const svg = canvasToSvg(canvasSnapshot(s));
    expect(run(svg, 'z')).toBeLessThanOrEqual(CANVAS_EXPORT_LIMITS.titleChars);
    expect(run(svg, 'q')).toBeLessThanOrEqual(CANVAS_EXPORT_LIMITS.titleChars);
  });
});

describe('images and cards', () => {
  const scene = (): CanvasStore => {
    const s = new CanvasStore();
    s.add({ id: 'm', kind: 'image', transform: [0, 0], w: 100, h: 50, data: { sha: SHA } });
    return s;
  };

  it('references an image by SHA-256 and takes a data URI only from the resolver', () => {
    const plain = canvasToSvg(canvasSnapshot(scene()));
    expect(plain).toContain(`<image x="0" y="0" width="100" height="50" href="sha256:${SHA}"`);
    expect(plain).toContain('stroke-dasharray="4 3"');
    const resolved = canvasToSvg(canvasSnapshot(scene()), { imageHref: (sha, el) => { expect(sha).toBe(SHA); expect(el.id).toBe('m'); return PNG; } });
    expect(resolved).toContain(`href="${PNG}"`);
    expect(resolved).not.toContain('stroke-dasharray');
    wellFormed(resolved);
  });

  it('refuses a resolver answer that is not a base64 raster data URI', () => {
    for (const bad of [
      'https://evil.example/x.png', 'javascript:alert(1)', 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', 'data:image/png;base64,abc"onload="x', 'data:text/html;base64,PGI+', 'file:///etc/passwd', '',
    ]) {
      const svg = canvasToSvg(canvasSnapshot(scene()), { imageHref: () => bad });
      expect(svg, bad).toContain(`href="sha256:${SHA}"`);
      expect(svg, bad).not.toContain(bad === '' ? 'href=""' : bad);
    }
  });

  it('draws an image whose SHA-256 is damaged as an outline only', () => {
    const s = new CanvasStore();
    s.add({ id: 'm', kind: 'image', transform: [0, 0], w: 10, h: 10, data: { sha: '"><script>' } });
    const svg = canvasToSvg(canvasSnapshot(s));
    expect(svg).not.toContain('<image');
    expect(svg).not.toContain('<script');
    wellFormed(svg);
  });

  it('gives a card the live title, then the stored one, as a rounded rectangle', () => {
    const s = new CanvasStore();
    s.add({ id: 'k', kind: 'card', transform: [5, 6], w: 200, h: 50, data: { item: 'item-9', title: 'Old name' } });
    const seen: string[] = [];
    const live = canvasToSvg(canvasSnapshot(s), { cardTitle: (item) => { seen.push(item); return 'New name'; } });
    expect(seen).toEqual(['item-9']);
    expect(live).toContain('>New name</text>');
    expect(live).not.toContain('Old name');
    expect(live).toContain('rx="8"');
    const missing = canvasToSvg(canvasSnapshot(s), { cardTitle: () => undefined });
    expect(missing).toContain('>Old name</text>');
    s.setData('k', { title: '' });
    expect(canvasToSvg(canvasSnapshot(s))).not.toContain('<text');
  });
});

describe('card previews in an export (Milestone 993)', () => {
  const cardScene = (): CanvasStore => {
    const s = new CanvasStore();
    s.addMany([
      { id: 'k1', kind: 'card', transform: [0, 0], w: 220, h: 80, data: { item: 'note-1' } },
      { id: 'k2', kind: 'card', transform: [0, 100], w: 220, h: 80, data: { item: 'gone-1' } },
      { id: 'k3', kind: 'card', transform: [0, 200], w: 220, h: 80, data: { item: 'vault-1', vault: true } },
      { id: 'k4', kind: 'card', transform: [0, 300], w: 220, h: 80, data: { item: 'vault-2' } },
      { id: 'k5', kind: 'card', transform: [0, 400], w: 220, h: 80, data: { item: 'late-1' } },
    ]);
    return s;
  };

  it('uses the cached preview: title and type for a ready item, the words for a tombstone, never the text or tags', () => {
    const asked: string[] = [];
    const svg = canvasToSvg(canvasSnapshot(cardScene()), {
      cardPreview: (item) => {
        asked.push(item);
        if (item === 'note-1') return { state: 'ready', title: 'Plan <b>', type: 'note' };
        if (item === 'gone-1') return { state: 'tombstone', title: 'must not show', type: 'note' };
        if (item === 'vault-2') return { state: 'vault-locked', title: 'Bank login', type: null };
        return undefined; // not in the cache
      },
    });
    expect(svg).toContain('>Note: Plan &lt;b&gt;</text>');
    expect(svg).toContain('>Item deleted</text>');
    expect(svg).not.toContain('must not show');
    expect(svg).not.toContain('Bank login');
    expect(asked).toEqual(['note-1', 'gone-1', 'vault-2', 'late-1']);
    wellFormed(svg);
  });

  it('a vault card ALWAYS reads Vault item and is never resolved, even by a resolver that would answer a title', () => {
    const asked: string[] = [];
    const svg = canvasToSvg(canvasSnapshot(cardScene()), {
      cardPreview: (item) => { asked.push(item); return { state: 'ready', title: `SECRET ${item}`, type: 'note' }; },
      cardTitle: (item) => `SECRET2 ${item}`,
    });
    expect(asked).not.toContain('vault-1');
    expect(svg.match(/Vault item/g)).toHaveLength(1);
    expect(svg).not.toContain('SECRET vault-1');
    expect(svg).not.toContain('SECRET2 vault-1');
  });

  it('the mirror sidecar records no item ID for a vault card', () => {
    const sidecar = canvasMirrorSidecar(canvasSnapshot(cardScene()));
    const byId = Object.fromEntries(sidecar.elements.map((e) => [e.id, e]));
    expect(byId.k1!.item).toBe('note-1');
    expect(byId.k3).not.toHaveProperty('item');
    expect(byId.k3!.vault).toBe(true);
    expect(JSON.stringify(sidecar)).not.toContain('vault-1');
    expect(JSON.stringify(sidecar)).not.toMatch(/title|snippet|tags/);
  });
});

describe('a frame export', () => {
  it('crops to the frame box and title strip and draws only the frame and its descendants', () => {
    const snap = canvasSnapshot(fullScene());
    const out = canvasSvg(snap, { frameId: 'f1' });
    wellFormed(out.svg);
    expect(out.svg).toContain('viewBox="0 -24 400 324"');
    expect(out).toMatchObject({ width: 400, height: 324 });
    expect(out.svg).toContain('clip-path="url(#frame)"');
    expect(out.svg).toContain('>Plan</text>');
    expect(out.svg).toContain('>hello</tspan>');
    expect(out.svg).not.toContain('x="900"');
    // the shape outside the frame and the loose red ink are not in it
    expect(out.svg).not.toContain('fill="#ff0000"');
    expect(canvasToSvg(snap)).toContain('fill="#ff0000"');
  });

  it('follows the frame when it moves, and includes nested frames', () => {
    const s = new CanvasStore();
    s.addMany([frame('outer', 100, 200, 300, 200), frame('inner', 120, 240, 100, 80, { parent: 'outer' }), shape('deep', 130, 250, { parent: 'inner', w: 20, h: 20 }), shape('away', 0, 0)]);
    const out = canvasSvg(canvasSnapshot(s), { frameId: 'outer' });
    expect(out.svg).toContain('viewBox="100 176 300 224"');
    expect(out.svg.match(/<rect /g)!.length).toBeGreaterThanOrEqual(3); // outer, inner, deep (and a clip rect)
    expect(out.svg).not.toContain('width="80" height="60"'); // `away`
  });

  it('refuses an unknown frame and an element that is not a frame', () => {
    const snap = canvasSnapshot(fullScene());
    for (const frameId of ['nope', 's1']) expect(() => canvasToSvg(snap, { frameId })).toThrowError(expect.objectContaining({ code: 'unknown-element' }));
  });
});

describe('canvasToPngRequest', () => {
  const snap = (): CanvasSnapshot => {
    const s = new CanvasStore();
    s.add(shape('a', 0, 0, { w: 1000, h: 500, style: { sw: 0 } }));
    return canvasSnapshot(s);
  };

  it('gives the SVG and a bitmap size at the requested scale', () => {
    const req = canvasToPngRequest(snap(), { padding: 0, scale: 2 });
    expect(req).toMatchObject({ width: 2000, height: 1000, scale: 2, reduced: false, mediaType: 'image/png' });
    expect(req.svg).toBe(canvasToSvg(snap(), { padding: 0 }));
    expect(canvasToPngRequest(snap(), { padding: 0 })).toMatchObject({ width: 1000, height: 500, scale: 1 });
  });

  it('reduces the scale to the side and pixel limits', () => {
    const side = canvasToPngRequest(snap(), { padding: 0, scale: 16, maxSide: 4000 });
    expect(side).toMatchObject({ width: 4000, height: 2000, reduced: true });
    const pixels = canvasToPngRequest(snap(), { padding: 0, scale: 16, maxPixels: 1_000_000 });
    expect(pixels.width * pixels.height).toBeLessThanOrEqual(1_000_000);
    expect(pixels.reduced).toBe(true);
    expect(canvasToPngRequest(snap(), { scale: Number.NaN }).scale).toBe(1);
    expect(canvasToPngRequest(snap(), { scale: -3 }).scale).toBe(1);
  });
});

describe('the mirror sidecar', () => {
  it('describes every element, versioned and read-only, without ink bytes or card titles', () => {
    const snap = canvasSnapshot(fullScene());
    const sidecar = canvasMirrorSidecar(snap);
    expect(sidecar).toMatchObject({ format: CANVAS_MIRROR_FORMAT, version: 1, readOnly: true });
    expect(sidecar.counts).toEqual({ card: 1, connector: 1, frame: 1, image: 1, ink: 2, shape: 5, text: 1 });
    expect(sidecar.elements).toHaveLength(12);
    const byId = Object.fromEntries(sidecar.elements.map((e) => [e.id, e]));
    expect(byId.i1!.ink).toEqual({ points: 30, bytes: expect.any(Number) });
    expect(byId.m1!.sha256).toBe(SHA);
    expect(byId.k1!.item).toBe('item-1');
    expect(byId.t1!.text).toBe('hello\nworld');
    expect(byId.f1!.style!.title).toBe('Plan');
    expect(byId.s1!.shape).toBe('ellipse');
    expect(byId.c1!.connector).toMatchObject({ bindA: 's1', bindB: 's2' });
    expect(byId.s1!.parent).toBe('f1');
    expect(sidecar.bounds).not.toBeNull();
    const json = canvasMirrorSidecarJson(snap);
    expect(json.endsWith('}\n')).toBe(true);
    expect(JSON.parse(json)).toEqual(sidecar);
    expect(json).not.toContain('Stored title');
    expect(json).not.toMatch(/"d"|"data"|base64/);
    expect(canvasMirrorSidecarJson(snap)).toBe(json);
    expect(json.length).toBeLessThan(10_000);
  });

  it('orders elements by z and then ID whatever order they arrive in', () => {
    const snap = canvasSnapshot(fullScene());
    const shuffled: CanvasSnapshot = { elements: [...snap.elements].reverse(), texts: snap.texts };
    expect(canvasMirrorSidecarJson(shuffled)).toBe(canvasMirrorSidecarJson(snap));
  });

  it('cuts hostile or huge values and writes only what it understands', () => {
    const snap: CanvasSnapshot = {
      elements: [
        { id: 't', kind: 'text', z: 'a0', w: 10, h: 10 },
        { id: 'm', kind: 'image', z: 'a1', w: 10, h: 10, data: { sha: '<script>', extra: 'x' } },
        { id: 'k', kind: 'card', z: 'a2', w: 10, h: 10, data: { item: 'i'.repeat(1000), title: 'secret' } },
        { id: 'f', kind: 'frame', z: 'a3', w: 10, h: 10, style: { title: 't'.repeat(5000), stroke: 's'.repeat(500), secret: 'nope' } },
      ],
      texts: { t: 'x'.repeat(100_000) },
    };
    const sidecar = canvasMirrorSidecar(snap);
    const byId = Object.fromEntries(sidecar.elements.map((e) => [e.id, e]));
    expect(byId.t!.text!.length).toBeLessThanOrEqual(CANVAS_EXPORT_LIMITS.lineChars);
    expect(byId.m!.sha256).toBeUndefined();
    expect(byId.k!.item).toBeUndefined(); // an ID over 128 characters is not an item ID (Milestone 993)
    expect(byId.f!.style!.title!.length).toBeLessThanOrEqual(CANVAS_EXPORT_LIMITS.titleChars);
    expect(byId.f!.style).not.toHaveProperty('secret');
    expect(JSON.stringify(sidecar)).not.toContain('secret');
    expect(canvasMirrorSidecar({ elements: [], texts: {} })).toMatchObject({ bounds: null, counts: {}, elements: [] });
  });
});

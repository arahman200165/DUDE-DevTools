import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import { CANVAS_LIMITS } from '../constants.js';
import { CanvasStore } from '../store.js';
import { connector, frame, ink, shape } from '../__fixtures__/scene.js';
import { CLIPBOARD_FORMAT, CLIPBOARD_LIMITS, ClipboardError, PasteError, base64ToBytes, bytesToBase64, parseClipboard, planDuplicate, planPaste, serializeSelection, stringifyClipboard, type ClipboardPayload } from './clipboard.js';

const counter = (prefix = 'n'): (() => string) => {
  let i = 0;
  return () => `${prefix}${++i}`;
};

/** A canvas with a frame holding two shapes, a bound connector between them, a free connector, a bound connector to an outside shape, formatted text and ink. */
function scene(): CanvasStore {
  const store = new CanvasStore();
  store.addMany([
    frame('f', 100, 100, 600, 400),
    shape('a', 120, 150, { parent: 'f', style: { stroke: 'accent', fill: 'surface', sw: 3 } }),
    shape('b', 400, 150, { parent: 'f', data: { shape: 'ellipse' } }),
    connector('inner', { bindA: { id: 'a', a: 'r' }, bindB: { id: 'b' } }),
    connector('free', { pointA: [0, 0], pointB: [90, 40] }),
    shape('outside', 900, 900),
    connector('toOut', { bindA: { id: 'a' }, bindB: { id: 'outside' } }),
    { id: 't', kind: 'text', transform: [150, 300], w: 200, h: 40, style: { stroke: 'fg' }, parent: 'f', text: 'first line\nsecond' },
    ink('s', 3),
  ]);
  return store;
}

const firstText = (store: CanvasStore, id: string): Y.XmlText => (store.fragment(id)!.get(0) as Y.XmlElement).get(0) as Y.XmlText;

describe('base64', () => {
  it('round trips every length and refuses what is not base64', () => {
    for (const n of [0, 1, 2, 3, 4, 5, 255]) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + 11) & 255);
      expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
    }
    expect(bytesToBase64(new TextEncoder().encode('hello'))).toBe('aGVsbG8=');
    for (const bad of ['a', 'abc', 'a$cd', '====', 'ab=d', 'abcd==ab']) expect(base64ToBytes(bad)).toBeUndefined();
  });
});

describe('copy', () => {
  it("carries a frame's children, the connectors between copied elements, and relative z order", () => {
    const store = scene();
    const p = serializeSelection(store, ['f']);
    expect(p.format).toBe(CLIPBOARD_FORMAT);
    expect(p.elements.map((e) => e.id)).toEqual(['f', 'a', 'b', 'inner', 't']); // draw order; inner joins two copied elements; toOut does not
    expect(p.elements.find((e) => e.id === 'a')!.parent).toBe('f');
  });

  it('freezes a connector end whose target is not copied at the place it had', () => {
    const store = scene();
    const p = serializeSelection(store, ['a', 'toOut']);
    const c = p.elements.find((e) => e.id === 'toOut')!;
    expect(c.bindA).toEqual({ id: 'a' });
    expect(c.bindB).toBeNull();
    expect(c.pointB).toEqual(store.connector('toOut')!.b);
  });

  it('carries ink stroke entries and formatted text', () => {
    const store = scene();
    store.doc.transact(() => {
      firstText(store, 't').format(0, 5, { bold: {}, link: { href: 'https://example.com/' } });
    });
    const p = serializeSelection(store, ['s', 't']);
    expect(p.elements.find((e) => e.id === 's')!.ink).toEqual(expect.any(String));
    const t = p.elements.find((e) => e.id === 't')!;
    expect(t.text![0]![0]).toEqual({ t: 'first', bold: true, link: 'https://example.com/' });
    expect(t.text![0]![1]).toEqual({ t: ' line' });
    expect(t.text![1]![0]).toEqual({ t: 'second' });
  });

  it('refuses an empty selection and more than 300 elements', () => {
    const store = scene();
    expect(() => serializeSelection(store, [])).toThrow(ClipboardError);
    const big = new CanvasStore();
    for (let i = 0; i < 400; i += 300) big.addMany(Array.from({ length: Math.min(300, 400 - i) }, (_, j) => shape(`s${i + j}`, i + j, 0)));
    expect(() => serializeSelection(big, big.ids())).toThrow(/at most 300/);
    expect(() => serializeSelection(big, big.ids().slice(0, 300))).not.toThrow();
  });
});

describe('paste round trip', () => {
  it('gives every element a new ID, remaps parents and bindings, keeps z order and places the group', () => {
    const store = scene();
    const parsed = parseClipboard(stringifyClipboard(serializeSelection(store, ['f'])));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const target = new CanvasStore();
    const ids = target.addMany(planPaste(parsed.payload, { at: [1000, 1000], newId: counter() }));
    expect(ids).toEqual(['n1', 'n2', 'n3', 'n4', 'n5']);
    expect(target.get('n2')!.parent).toBe('n1');
    expect(target.get('n4')!.bindA).toEqual({ id: 'n2', a: 'r' });
    expect(target.get('n4')!.bindB).toEqual({ id: 'n3' });
    expect(target.list().map((e) => e.id)).toEqual(['n1', 'n2', 'n3', 'n4', 'n5']); // the relative z order
    const b = target.bounds('n1')!;
    expect((b.x0 + b.x1) / 2).toBeCloseTo(1000, -1); // the frame holds the rest, so the group is centred on the point
    expect(target.text('n5')).toBe('first line\nsecond');
    expect(target.get('n2')!.style).toEqual({ stroke: 'accent', fill: 'surface', sw: 3 });
    expect(target.get('n3')!.data).toEqual({ shape: 'ellipse' });
  });

  it('keeps text marks across the trip', () => {
    const store = scene();
    store.doc.transact(() => firstText(store, 't').format(0, 5, { italic: {}, code: {} }));
    const parsed = parseClipboard(stringifyClipboard(serializeSelection(store, ['t'])));
    if (!parsed.ok) throw new Error('parse');
    const target = new CanvasStore();
    target.addMany(planPaste(parsed.payload, { newId: counter() }));
    const delta = firstText(target, 'n1').toDelta();
    expect(delta[0]).toEqual({ insert: 'first', attributes: { italic: {}, code: {} } });
    expect(delta[1]).toEqual({ insert: ' line' });
  });

  it('keeps ink as the same stroke blob and colour', () => {
    const store = scene();
    store.recolor(['s'], '#ff0000');
    const parsed = parseClipboard(stringifyClipboard(serializeSelection(store, ['s'])));
    if (!parsed.ok) throw new Error('parse');
    const target = new CanvasStore();
    target.addMany(planPaste(parsed.payload, { delta: [30, 40], newId: counter() }));
    const pasted = target.get('n1')!;
    expect(pasted.data).toEqual(store.get('s')!.data);
    expect(pasted.color).toBe('#ff0000');
    expect(pasted.transform).toEqual([1, 0, 0, 1, 30, 40]);
    expect(target.stroke('n1')!.points.length).toBeGreaterThan(0);
  });

  it('shifts connector free ends and freezes what lost its target', () => {
    const store = scene();
    const parsed = parseClipboard(stringifyClipboard(serializeSelection(store, ['free', 'toOut', 'a'])));
    if (!parsed.ok) throw new Error('parse');
    const target = new CanvasStore();
    target.addMany(planPaste(parsed.payload, { delta: [10, 20], newId: counter() }));
    const free = target.get('n2')!;
    expect(free.pointA).toEqual([10, 20]);
    expect(free.pointB).toEqual([100, 60]);
    const frozen = target.get('n3')!;
    expect(frozen.bindA?.id).toBe('n1');
    expect(frozen.bindB).toBeFalsy();
    const end = store.connector('toOut')!.b;
    expect(frozen.pointB).toEqual([end[0] + 10, end[1] + 20]);
  });

  it('puts the pasted top-level elements into the frame under the paste point', () => {
    const parsed = parseClipboard(stringifyClipboard(serializeSelection(scene(), ['outside', 'a'])));
    if (!parsed.ok) throw new Error('parse');
    const target = new CanvasStore();
    target.add(frame('home', 0, 0, 1000, 1000));
    const ids = target.addMany(planPaste(parsed.payload, { at: [300, 300], newId: counter(), parent: 'home' }));
    expect(ids.every((id) => target.get(id)!.parent === 'home')).toBe(true);
  });

  it('works between two documents that are merged replicas', () => {
    const a = scene();
    const parsed = parseClipboard(stringifyClipboard(serializeSelection(a, ['a', 'b', 'inner'])));
    if (!parsed.ok) throw new Error('parse');
    const doc2 = new Y.Doc();
    new CanvasStore(doc2).addMany(planPaste(parsed.payload, { at: [0, 0], newId: counter('x') }));
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(doc2));
    expect(a.has('x1')).toBe(true);
    expect(a.has('a')).toBe(true);
  });

  it('duplicate is a paste shifted by 16 each way, with new IDs, from the store', () => {
    const inits = planDuplicate(scene(), ['a'], counter('d'));
    expect(inits).toHaveLength(1);
    expect(inits[0]!.id).toBe('d1');
    expect(inits[0]!.transform).toEqual([1, 0, 0, 1, 136, 166]);
  });

  it('refuses more than 300 elements', () => {
    const payload: ClipboardPayload = { format: CLIPBOARD_FORMAT, version: 1, bounds: { x0: 0, y0: 0, x1: 1, y1: 1 }, elements: Array.from({ length: 301 }, (_, i) => ({ id: `e${i}`, kind: 'frame' as const, w: 1, h: 1 })) };
    expect(() => planPaste(payload, { newId: counter() })).toThrow(PasteError);
    expect(CLIPBOARD_LIMITS.maxElements).toBe(CANVAS_LIMITS.maxElementsPerTransaction);
  });
});

describe('hostile payloads', () => {
  const wrap = (elements: unknown[], extra: Record<string, unknown> = {}): string => JSON.stringify({ format: CLIPBOARD_FORMAT, version: 1, bounds: { x0: 0, y0: 0, x1: 10, y1: 10 }, elements, ...extra });
  const parse = (elements: unknown[], extra?: Record<string, unknown>) => parseClipboard(wrap(elements, extra));

  it('refuses what is not a payload', () => {
    for (const text of ['', 'not json', '[]', '{}', '{"format":"other","version":1}', JSON.stringify({ format: CLIPBOARD_FORMAT, version: 2, elements: [] }), JSON.stringify({ format: CLIPBOARD_FORMAT, version: 1, elements: 'x' })]) {
      expect(parseClipboard(text).ok).toBe(false);
    }
    expect(parseClipboard(wrap([])).ok).toBe(false);
    expect(parseClipboard('x'.repeat(CLIPBOARD_LIMITS.maxBytes + 1))).toEqual({ ok: false, reason: 'too-large' });
    expect(parse(Array.from({ length: 301 }, (_, i) => ({ id: `e${i}`, kind: 'frame', w: 1, h: 1 })))).toEqual({ ok: false, reason: 'too-many-elements' });
  });

  it('rebuilds each element from an allow-list: unknown keys and prototype tricks do not survive', () => {
    const text = '{"format":"' + CLIPBOARD_FORMAT + '","version":1,"__proto__":{"polluted":1},"extra":1,"elements":[{"id":"a","kind":"shape","w":10,"h":10,"__proto__":{"polluted":1},"constructor":"x","script":"<script>","data":{"shape":"rectangle","onclick":"x","__proto__":{"polluted":1}},"style":{"stroke":"fg","evil":1,"__proto__":{"polluted":1}}}]}';
    const r = parseClipboard(text);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(Object.keys(r.payload).sort()).toEqual(['bounds', 'elements', 'format', 'version']);
    const el = r.payload.elements[0]!;
    expect(Object.keys(el).sort()).toEqual(['data', 'h', 'id', 'kind', 'style', 'w']);
    expect(el.data).toEqual({ shape: 'rectangle' });
    expect(el.style).toEqual({ stroke: 'fg' });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('drops elements with an unknown kind, an unusable box, non-finite or absurd numbers, or a singular transform', () => {
    const r = parse([
      { id: 'ok', kind: 'frame', w: 5, h: 5 },
      { id: 'k', kind: 'script', w: 1, h: 1 },
      { id: 'nobox', kind: 'shape', data: { shape: 'rectangle' } },
      { id: 'neg', kind: 'frame', w: -1, h: 1 },
      { id: 'huge', kind: 'frame', w: 1e12, h: 1 },
      { id: 'nan', kind: 'frame', w: null, h: 1 },
      { id: 'sing', kind: 'frame', w: 1, h: 1, transform: [0, 0, 0, 0, 0, 0] },
      { id: 'len', kind: 'frame', w: 1, h: 1, transform: [1, 2, 3] },
      { id: '', kind: 'frame', w: 1, h: 1 },
      { id: 'x'.repeat(200), kind: 'frame', w: 1, h: 1 },
      'string',
      null,
      { id: 'ok', kind: 'frame', w: 9, h: 9 }, // a duplicate ID
    ]);
    expect(r.ok && r.payload.elements.map((e) => e.id)).toEqual(['ok']);
    expect(r.ok && r.payload.elements[0]!.w).toBe(5);
  });

  it('keeps only #rrggbb[aa] and token colours, and widths in range', () => {
    const r = parse([
      { id: 'a', kind: 'shape', w: 1, h: 1, data: { shape: 'ellipse' }, style: { stroke: 'url(javascript:alert(1))', fill: '#12345678', sw: 1e9 } },
      { id: 'b', kind: 'shape', w: 1, h: 1, data: { shape: 'nope' }, style: { stroke: 'red', fill: 'accent', sw: 4 } },
    ]);
    if (!r.ok) throw new Error('parse');
    expect(r.payload.elements[0]!.style).toEqual({ fill: '#12345678' });
    expect(r.payload.elements[1]!.data).toEqual({ shape: 'rectangle' }); // an unknown shape becomes the default
    expect(r.payload.elements[1]!.style).toEqual({ fill: 'accent', sw: 4 });
  });

  it('keeps only safe links and known marks in text, and caps size', () => {
    const r = parse([{ id: 't', kind: 'text', w: 10, h: 10, text: [[{ t: 'a', bold: true, link: 'javascript:alert(1)', extra: 1 }, { t: 'b', link: 'https://ok.example/x', code: 'yes' }, { t: 'c', link: 'mailto:me@example.com' }]] }]);
    if (!r.ok) throw new Error('parse');
    expect(r.payload.elements[0]!.text).toEqual([[{ t: 'a', bold: true }, { t: 'b', link: 'https://ok.example/x' }, { t: 'c', link: 'mailto:me@example.com' }]]);
    expect(parse([{ id: 't', kind: 'text', w: 1, h: 1, text: [[{ t: 'x'.repeat(CLIPBOARD_LIMITS.maxTextChars + 1) }]] }]).ok).toBe(false);
    expect(parse([{ id: 't', kind: 'text', w: 1, h: 1, text: 'plain' }]).ok).toBe(false);
    expect(parse([{ id: 't', kind: 'text', w: 1, h: 1, text: Array.from({ length: CLIPBOARD_LIMITS.maxParagraphs + 1 }, () => []) }]).ok).toBe(false);
  });

  it('refuses ink blobs that are not base64, do not decode or are too big', () => {
    const good = bytesToBase64(scene().get('s')!.data as Uint8Array);
    const r = parse([
      { id: 'ok', kind: 'ink', ink: good },
      { id: 'b64', kind: 'ink', ink: 'not base64!' },
      { id: 'junk', kind: 'ink', ink: bytesToBase64(new Uint8Array([1, 2, 3, 4, 5])) },
      { id: 'none', kind: 'ink' },
      { id: 'big', kind: 'ink', ink: 'A'.repeat(CLIPBOARD_LIMITS.maxInkBlobBytes * 2) },
    ]);
    expect(r.ok && r.payload.elements.map((e) => e.id)).toEqual(['ok']);
  });

  it('clears a parent that is not a frame of the payload, and cuts a frame cycle', () => {
    const r = parse([
      { id: 'f1', kind: 'frame', w: 5, h: 5, parent: 'f2' },
      { id: 'f2', kind: 'frame', w: 5, h: 5, parent: 'f1' },
      { id: 'a', kind: 'shape', w: 1, h: 1, data: { shape: 'rectangle' }, parent: 'ghost' },
      { id: 'b', kind: 'shape', w: 1, h: 1, data: { shape: 'rectangle' }, parent: 'a' },
      { id: 'self', kind: 'frame', w: 5, h: 5, parent: 'self' },
    ]);
    if (!r.ok) throw new Error('parse');
    const byId = Object.fromEntries(r.payload.elements.map((e) => [e.id, e]));
    expect(byId.a!.parent).toBeUndefined();
    expect(byId.b!.parent).toBeUndefined();
    expect(byId.self!.parent).toBeUndefined();
    // the cycle is cut, so the result can be added to a store
    expect(() => new CanvasStore().addMany(planPaste(r.payload, { newId: counter() }))).not.toThrow();
  });

  it('turns a binding to something outside the payload, to itself, or to a connector into a free end', () => {
    const r = parse([
      { id: 'a', kind: 'frame', w: 5, h: 5 },
      { id: 'c1', kind: 'connector', pointA: [0, 0], pointB: [5, 5], bindA: { id: 'ghost' }, bindB: { id: 'a', a: 'weird' } },
      { id: 'c2', kind: 'connector', pointA: [0, 0], pointB: [5, 5], bindA: { id: 'c2' }, bindB: { id: 'c1' } },
      { id: 'c3', kind: 'connector', pointA: [0, 0] }, // no second end: dropped
    ]);
    if (!r.ok) throw new Error('parse');
    const byId = Object.fromEntries(r.payload.elements.map((e) => [e.id, e]));
    expect(byId.c1!.bindA).toBeNull();
    expect(byId.c1!.bindB).toEqual({ id: 'a' });
    expect(byId.c2!.bindA).toBeNull();
    expect(byId.c2!.bindB).toBeNull();
    expect(byId.c3).toBeUndefined();
  });

  it('keeps only known card and image fields, with bounded strings', () => {
    const r = parse([
      { id: 'c', kind: 'card', w: 10, h: 10, data: { item: 'abc', title: 'T'.repeat(500), tags: ['x', 1, 'y'.repeat(100)], snippet: 's', href: 'javascript:1' } },
      { id: 'i', kind: 'image', w: 10, h: 10, data: { sha: 'z'.repeat(64), alt: 'a' } },
      { id: 'j', kind: 'image', w: 10, h: 10, data: { sha: 'a'.repeat(64), url: 'http://x' } },
    ]);
    if (!r.ok) throw new Error('parse');
    const [c, i, j] = r.payload.elements;
    expect(c!.data).toEqual({ item: 'abc', title: 'T'.repeat(200), snippet: 's', tags: ['x', 'y'.repeat(64)] });
    expect(i!.data).toEqual({ alt: 'a' });
    expect(j!.data).toEqual({ sha: 'a'.repeat(64) });
  });

  it('ignores bounds that are not numbers and computes its own', () => {
    const r = parse([{ id: 'a', kind: 'frame', w: 10, h: 20, transform: [5, 6] }], { bounds: { x0: 'a', y0: 0, x1: 1, y1: 1 } });
    expect(r.ok && r.payload.bounds).toEqual({ x0: 5, y0: 6, x1: 15, y1: 26 });
  });

  it('strips control characters from titles', () => {
    const r = parse([{ id: 'a', kind: 'frame', w: 1, h: 1, style: { title: 'a\u0000b\u0007c\nd' } }]);
    expect(r.ok && r.payload.elements[0]!.style!.title).toBe('abc\nd');
  });
});

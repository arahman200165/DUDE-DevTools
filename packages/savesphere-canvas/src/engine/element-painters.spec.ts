import { describe, expect, it } from 'vitest';
import { packStrokeData } from '@dude-devtools/savesphere-ink';
import { CanvasStore } from '../store.js';
import type { CanvasElement } from '../types.js';
import { FakePath, RecordingContext, fakePathFactory } from './__fixtures__/recording-context.js';
import { connector, frame, ink, shape } from '../__fixtures__/scene.js';
import { PathCache, inkPaint, paintElement, resolveColor, type PaintEnv, type ThemeColors } from './element-painters.js';

const colors: ThemeColors = { fg: 'rgb(1 2 3)', muted: 'rgb(4 5 6)', accent: 'rgb(7 8 9)', bg: 'rgb(0 0 0)', surface: 'rgb(9 9 9)', border: 'rgb(5 5 5)', palette: { red: '#ff0000' } };
const bounds = { x0: 0, y0: 0, x1: 80, y1: 60 };

function setup(inits: Parameters<CanvasStore['addMany']>[0]) {
  const store = new CanvasStore();
  store.addMany(inits);
  const paths = new PathCache(fakePathFactory);
  const env: PaintEnv = { colors, lookup: store.lookup, paths };
  const ctx = new RecordingContext();
  const target = { ctx, base: [2, 0, 0, 2, 10, 20] as [number, number, number, number, number, number], scale: 2 };
  const get = (id: string): CanvasElement => store.get(id)!;
  return { store, env, ctx, target, get, paths };
}

describe('colours', () => {
  it('resolve hex, palette names and token names; anything else is the fallback', () => {
    expect(resolveColor('#aabbcc', colors, 'x')).toBe('#aabbcc');
    expect(resolveColor('#aabbccdd', colors, 'x')).toBe('#aabbccdd');
    expect(resolveColor('red', colors, 'x')).toBe('#ff0000');
    expect(resolveColor('accent', colors, 'x')).toBe(colors.accent);
    expect(resolveColor('javascript:alert(1)', colors, 'fb')).toBe('fb');
    expect(resolveColor('url(x)', colors, 'fb')).toBe('fb');
    expect(resolveColor('#12', colors, 'fb')).toBe('fb');
    expect(resolveColor(42, colors, 'fb')).toBe('fb');
    expect(resolveColor(undefined, colors, 'fb')).toBe('fb');
  });

  it('gives auto ink the theme foreground and an alpha colour its opacity', () => {
    expect(inkPaint('auto', colors)).toEqual({ color: colors.fg, alpha: 1 });
    expect(inkPaint(undefined, colors)).toEqual({ color: colors.fg, alpha: 1 });
    expect(inkPaint('not a colour', colors)).toEqual({ color: colors.fg, alpha: 1 });
    const c = inkPaint('#ff000080', colors);
    expect(c.color).toBe('#ff0000');
    expect(c.alpha).toBeCloseTo(128 / 255);
  });
});

describe('ink', () => {
  it('fills one cached path under the element transform and the tile base', () => {
    const { ctx, target, env, get } = setup([ink('s', 1, { transform: [5, 6], color: '#00ff00' })]);
    expect(paintElement(target, get('s'), bounds, 'full', env)).toBe(true);
    const fill = ctx.of('fill');
    expect(fill).toHaveLength(1);
    expect(fill[0]!.args[0]).toBeInstanceOf(FakePath);
    expect(fill[0]!.fillStyle).toBe('#00ff00');
    // element translation (5, 6), then the base: scale 2, offset (10, 20)
    expect(fill[0]!.matrix).toEqual([2, 0, 0, 2, 20, 32]);
  });

  it('tessellates once per stroke: repeated paints and other transforms reuse the Path2D', () => {
    const { ctx, target, env, get, paths } = setup([ink('s', 1)]);
    for (let i = 0; i < 5; i++) paintElement(target, get('s'), bounds, 'full', env);
    expect(paths.stats.inkBuilt).toBe(1);
    expect(paths.stats.inkHits).toBe(4);
    const created = new Set(ctx.of('fill').map((c) => (c.args[0] as FakePath).id));
    expect(created.size).toBe(1);
    // the same blob at another transform is another element object but the same decoded points, so still the same path
    const moved = { ...get('s'), transform: [1, 0, 0, 1, 40, 40] as [number, number, number, number, number, number] };
    paintElement(target, moved, bounds, 'full', env);
    expect(paths.stats.inkBuilt).toBe(1);
  });

  it('draws auto ink in the theme foreground and a translucent colour with its opacity', () => {
    const { ctx, target, env, get } = setup([ink('a', 1), ink('b', 2, { color: '#112233cc' })]);
    paintElement(target, get('a'), bounds, 'full', env);
    paintElement(target, get('b'), bounds, 'full', env);
    const [a, b] = ctx.of('fill');
    expect(a!.fillStyle).toBe(colors.fg);
    expect(a!.alpha).toBe(1);
    expect(b!.fillStyle).toBe('#112233');
    expect(b!.alpha).toBeCloseTo(0.8, 1);
    expect(ctx.globalAlpha).toBe(1);
  });

  it('draws nothing for a damaged blob', () => {
    const { target, env, ctx } = setup([]);
    const bad: CanvasElement = { id: 'x', kind: 'ink', z: 'a0', data: new Uint8Array([1, 2, 3]) };
    expect(paintElement(target, bad, bounds, 'full', env)).toBe(false);
    expect(ctx.of('fill')).toHaveLength(0);
    const empty: CanvasElement = { id: 'y', kind: 'ink', z: 'a0', data: packStrokeData({ tool: 'pen', brush: 'pressure-pen', size: 3, startTime: 0, points: [] }) };
    expect(() => paintElement(target, empty, bounds, 'full', env)).not.toThrow();
  });
});

describe('level of detail', () => {
  it('a dot is one filled rectangle and never tessellates', () => {
    const { ctx, target, env, get, paths } = setup([ink('s', 1, { color: '#ff0000' })]);
    expect(paintElement(target, get('s'), { x0: 10, y0: 10, x1: 10.2, y1: 10.2 }, 'dot', env)).toBe(true);
    expect(paths.stats.inkBuilt).toBe(0);
    const r = ctx.of('fillRect')[0]!;
    expect(r.fillStyle).toBe('#ff0000');
    expect(r.args[0]).toBe(10);
    expect(r.args[2]).toBeCloseTo(1.2 / 2); // at least 1.2 surface px
  });

  it('a dot of anything but ink is the muted colour', () => {
    const { ctx, target, env, get } = setup([shape('r', 0, 0)]);
    paintElement(target, get('r'), { x0: 0, y0: 0, x1: 0.5, y1: 0.5 }, 'dot', env);
    expect(ctx.of('fillRect')[0]!.fillStyle).toBe(colors.muted);
  });

  it('text and cards are placeholders when small and the DOM layer\'s when large', () => {
    const { ctx, target, env } = setup([]);
    const text: CanvasElement = { id: 't', kind: 'text', z: 'a0', w: 100, h: 20 };
    const card: CanvasElement = { id: 'c', kind: 'card', z: 'a1', w: 100, h: 20 };
    expect(paintElement(target, text, bounds, 'placeholder', env)).toBe(true);
    expect(paintElement(target, card, bounds, 'placeholder', env)).toBe(true);
    expect(ctx.of('fillRect').map((c) => [c.fillStyle, c.alpha])).toEqual([[colors.muted, 0.35], [colors.accent, 0.55]]);
    ctx.reset();
    expect(paintElement(target, text, bounds, 'full', env)).toBe(false);
    expect(paintElement(target, card, bounds, 'full', env)).toBe(false);
    expect(ctx.calls).toHaveLength(0);
  });
});

describe('shapes', () => {
  it('fills and strokes the cached outline in the element\'s colours', () => {
    const { ctx, target, env, get, paths } = setup([shape('r', 5, 5, { style: { stroke: 'red', fill: '#00000080', sw: 3 } })]);
    paintElement(target, get('r'), bounds, 'full', env);
    paintElement(target, get('r'), bounds, 'full', env);
    expect(paths.stats.shapesBuilt).toBe(1);
    const [fill] = ctx.of('fill');
    const [stroke] = ctx.of('stroke');
    expect(fill!.fillStyle).toBe('#00000080');
    expect(stroke!.strokeStyle).toBe('#ff0000');
    expect(stroke!.lineWidth).toBe(3);
    expect((fill!.args[0] as FakePath).ops[0]).toEqual(['rect', 0, 0, 80, 60]);
  });

  it('draws each shape\'s outline, and a line has no fill', () => {
    const outline = (shapeName: string, extra: object = {}) => {
      const { ctx, target, env, get } = setup([shape('s', 0, 0, { data: { shape: shapeName }, style: { fill: '#ffffff' }, ...extra })]);
      paintElement(target, get('s'), bounds, 'full', env);
      return { path: ((ctx.of('stroke')[0]!.args[0]) as FakePath).ops, fills: ctx.of('fill').length };
    };
    expect(outline('ellipse').path[0]![0]).toBe('ellipse');
    expect(outline('diamond').path.map((o) => o[0])).toEqual(['moveTo', 'lineTo', 'lineTo', 'lineTo', 'closePath']);
    expect(outline('triangle').path.map((o) => o[0])).toEqual(['moveTo', 'lineTo', 'lineTo', 'closePath']);
    const line = outline('line');
    expect(line.path).toEqual([['moveTo', 0, 0], ['lineTo', 80, 60]]);
    expect(line.fills).toBe(0);
    // a remote replica may write a shape this version does not know: it is a rectangle, never an error
    const { ctx, target, env } = setup([]);
    paintElement(target, { id: 'u', kind: 'shape', z: 'a0', w: 10, h: 10, data: { shape: 'hexagon' } }, bounds, 'full', env);
    expect((ctx.of('stroke')[0]!.args[0] as FakePath).ops[0]![0]).toBe('rect');
  });

  it('falls back to the theme foreground for a hostile colour and never throws on a sizeless shape', () => {
    const { ctx, target, env, get } = setup([shape('r', 0, 0, { style: { stroke: 'url(javascript:x)' } })]);
    paintElement(target, get('r'), bounds, 'full', env);
    expect(ctx.of('stroke')[0]!.strokeStyle).toBe(colors.fg);
    const sizeless: CanvasElement = { id: 'z', kind: 'shape', z: 'a0' };
    expect(paintElement(target, sizeless, bounds, 'full', env)).toBe(false);
  });
});

describe('connectors', () => {
  it('draws the resolved line and an arrowhead at the end', () => {
    const { ctx, target, env, get } = setup([connector('c', { pointA: [0, 0], pointB: [100, 0], style: { sw: 2 } })]);
    paintElement(target, get('c'), bounds, 'full', env);
    expect(ctx.of('moveTo')[0]!.args).toEqual([0, 0]);
    expect(ctx.of('lineTo')[0]!.args).toEqual([100, 0]);
    expect(ctx.of('stroke')).toHaveLength(1);
    const head = ctx.calls.filter((c) => c.op === 'moveTo' || c.op === 'lineTo').slice(2);
    expect(head[0]!.args).toEqual([100, 0]);
    expect(ctx.of('fill')).toHaveLength(1);
    expect(ctx.of('closePath')).toHaveLength(1);
  });

  it('follows a bound target through the lookup', () => {
    const { ctx, target, env, get, store } = setup([shape('a', 0, 0, { style: { sw: 0 } }), shape('b', 300, 0, { style: { sw: 0 } }), connector('c', { bindA: { id: 'a', a: 'r' }, bindB: { id: 'b', a: 'l' } })]);
    paintElement(target, get('c'), bounds, 'full', env);
    expect(ctx.of('moveTo')[0]!.args).toEqual([80, 30]);
    expect(ctx.of('lineTo')[0]!.args).toEqual([300, 30]);
    ctx.reset();
    store.move(['b'], 0, 100);
    paintElement(target, get('c'), bounds, 'full', env);
    expect(ctx.of('lineTo')[0]!.args).toEqual([300, 130]);
  });

  it('draws a zero-length connector without an arrowhead', () => {
    const { ctx, target, env, get } = setup([connector('c', { pointA: [5, 5], pointB: [5, 5] })]);
    paintElement(target, get('c'), bounds, 'full', env);
    expect(ctx.of('fill')).toHaveLength(0);
  });
});

describe('frames and images', () => {
  it('draws a dashed outline and the label above it', () => {
    const { ctx, target, env, get } = setup([frame('f', 10, 10, 200, 100, { style: { title: '  My   frame ' } })]);
    paintElement(target, get('f'), bounds, 'full', env);
    expect(ctx.of('strokeRect')[0]!.args).toEqual([0, 0, 200, 100]);
    expect(ctx.of('setLineDash').map((c) => c.args[0])).toEqual([[6, 4], []]);
    expect(ctx.of('fillText')[0]!.args).toEqual(['My frame', 0, -8]);
  });

  it('draws a frame without a title and without a label', () => {
    const { ctx, target, env, get } = setup([frame('f', 0, 0, 50, 50, { style: {} })]);
    paintElement(target, get('f'), bounds, 'full', env);
    expect(ctx.of('fillText')).toHaveLength(0);
  });

  it('draws the bitmap when the resolver has it and a quiet placeholder while it loads', () => {
    const sha = 'a'.repeat(64);
    const { ctx, target, env, get } = setup([{ id: 'i', kind: 'image', w: 40, h: 30, data: { sha } }]);
    const bitmap = { bitmap: true };
    const seen: string[] = [];
    let ready = false;
    const resolving: PaintEnv = { ...env, images: (s) => (seen.push(s), ready ? bitmap : undefined) };
    paintElement(target, get('i'), bounds, 'full', resolving);
    expect(ctx.of('drawImage')).toHaveLength(0);
    expect(ctx.of('strokeRect')).toHaveLength(1); // the dashed placeholder
    ctx.reset();
    ready = true;
    paintElement(target, get('i'), bounds, 'full', resolving);
    expect(ctx.of('drawImage')[0]!.args).toEqual([bitmap, 0, 0, 40, 30]);
    expect(seen).toEqual([sha, sha]);
  });

  it('draws the placeholder for an image with no resolver or no SHA', () => {
    const { ctx, target, env } = setup([]);
    const el: CanvasElement = { id: 'i', kind: 'image', z: 'a0', w: 10, h: 10, data: {} };
    expect(paintElement(target, el, bounds, 'full', env)).toBe(true);
    expect(ctx.of('drawImage')).toHaveLength(0);
  });
});

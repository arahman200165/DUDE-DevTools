import { describe, expect, it } from 'vitest';
import { HANDLE_PX } from '../interaction/box.js';
import type { OverlayModel } from '../interaction/types.js';
import { RecordingContext } from './__fixtures__/recording-context.js';
import type { ThemeColors } from './element-painters.js';
import { paintInteractionOverlay } from './overlay-painter.js';

const colors: ThemeColors = { fg: 'F', muted: 'M', accent: 'ACCENT', bg: 'BG', surface: 'S', border: 'B' };
const cam = { tx: 10, ty: 20, zoom: 2 };
const empty = (): OverlayModel => ({ outlines: [], guides: [] });
const paint = (model: OverlayModel, dpr = 1): RecordingContext => {
  const ctx = new RecordingContext();
  paintInteractionOverlay(ctx, cam, dpr, { width: 800, height: 600 }, model, colors);
  return ctx;
};

describe('the interaction overlay', () => {
  it('draws nothing for nothing, and never uses a colour that is not a theme colour', () => {
    expect(paint(empty()).of('stroke')).toHaveLength(0);
    const m: OverlayModel = {
      outlines: [{ bounds: { x0: 0, y0: 0, x1: 50, y1: 40 } }],
      frame: { box: { cx: 25, cy: 20, w: 50, h: 40, angle: 0 }, handles: [{ id: 'nw', at: [0, 0] }, { id: 'rotate', at: [25, -12] }], resizable: true, rotatable: true, kind: 'mouse' },
      guides: [{ axis: 'x', at: 100, from: 0, to: 200 }],
      marquee: { x0: 0, y0: 0, x1: 5, y1: 5 },
      draft: { kind: 'box', shape: 'ellipse', from: [0, 0], to: [30, 30] },
    };
    const ctx = paint(m);
    const styles = new Set(ctx.calls.flatMap((c) => [c.strokeStyle, c.fillStyle]));
    for (const s of styles) expect(['ACCENT', 'BG', '#000000']).toContain(s);
  });

  it('draws in screen space: the camera and the pixel ratio applied', () => {
    const ctx = paint({ ...empty(), outlines: [{ bounds: { x0: 0, y0: 0, x1: 50, y1: 40 } }] }, 2);
    expect(ctx.of('setTransform')[0]!.args).toEqual([2, 0, 0, 2, 0, 0]);
    const moves = ctx.of('moveTo');
    expect(moves[0]!.args).toEqual([10, 20]); // world (0, 0) at zoom 2 plus the camera offset
    expect(ctx.of('lineTo')[0]!.args).toEqual([110, 20]);
    const last = ctx.calls.filter((c) => c.op === 'setTransform').at(-1)!;
    expect(last.args).toEqual([1, 0, 0, 1, 0, 0]);
  });

  it('draws each handle at a size that depends on the pointer', () => {
    const handles = [{ id: 'se' as const, at: [100, 100] as [number, number] }];
    const sizeFor = (kind: 'mouse' | 'touch'): number => {
      const ctx = paint({ ...empty(), outlines: [{ bounds: { x0: 0, y0: 0, x1: 100, y1: 100 } }], frame: { box: { cx: 50, cy: 50, w: 100, h: 100, angle: 0 }, handles, resizable: true, rotatable: false, kind } });
      const xs = ctx.of('lineTo').slice(-3).map((c) => c.args[0] as number).concat(ctx.of('moveTo').at(-1)!.args[0] as number);
      return Math.max(...xs) - Math.min(...xs);
    };
    expect(sizeFor('mouse')).toBeCloseTo(HANDLE_PX.mouse.draw, 6);
    expect(sizeFor('touch')).toBeCloseTo(HANDLE_PX.touch.draw, 6);
    expect(sizeFor('touch')).toBeGreaterThan(sizeFor('mouse'));
  });

  it('draws the rotation handle as a polygon on a stem from the top edge, with no arc call', () => {
    const ctx = paint({ ...empty(), frame: { box: { cx: 50, cy: 50, w: 100, h: 100, angle: 0 }, handles: [{ id: 'rotate', at: [50, -12] }], resizable: false, rotatable: true, kind: 'mouse' } });
    expect(ctx.of('arc')).toHaveLength(0);
    expect(ctx.of('lineTo').length).toBeGreaterThan(15);
    expect(ctx.of('stroke').length).toBeGreaterThanOrEqual(2); // the stem and the ring
    expect(ctx.of('fill')).toHaveLength(1);
  });

  it('dashes the guides, the marquee and the rubber band, and tints the marquee with alpha, not a colour', () => {
    const ctx = paint({ ...empty(), guides: [{ axis: 'y', at: 5, from: 0, to: 10 }], marquee: { x0: 0, y0: 0, x1: 10, y1: 10 } });
    const fill = ctx.of('fill');
    expect(fill).toHaveLength(1);
    expect(fill[0]!.alpha).toBeLessThan(0.5);
    expect(fill[0]!.fillStyle).toBe('ACCENT');
    expect(ctx.of('setLineDash').some((c) => (c.args[0] as number[]).length > 0)).toBe(true);
    const dashEnd = ctx.of('setLineDash').at(-1)!.args[0] as number[];
    expect(dashEnd).toEqual([]);
  });

  it('highlights the elements a connector would bind to', () => {
    const ctx = paint({ ...empty(), draft: { kind: 'connector', from: [0, 0], to: [90, 90], fromTarget: { x0: 0, y0: 0, x1: 20, y1: 20 }, toTarget: { x0: 80, y0: 80, x1: 100, y1: 100 } } });
    expect(ctx.of('stroke')).toHaveLength(3); // two targets and the line
  });

  it('draws a stronger ring on the element the keyboard focus is on', () => {
    const plain = paint({ ...empty(), outlines: [{ bounds: { x0: 0, y0: 0, x1: 1, y1: 1 } }] }).of('stroke')[0]!.lineWidth;
    const focused = paint({ ...empty(), outlines: [{ bounds: { x0: 0, y0: 0, x1: 1, y1: 1 } }], focusId: 'a' }).of('stroke')[0]!.lineWidth;
    expect(focused).toBeGreaterThan(plain);
  });

  it('outlines a rotated box through its four corners and a line through its two ends', () => {
    const ctx = paint({ ...empty(), outlines: [{ box: { cx: 0, cy: 0, w: 20, h: 10, angle: Math.PI / 2 } }, { line: [[0, 0], [10, 10]] }] });
    expect(ctx.of('moveTo')).toHaveLength(2);
    expect(ctx.of('lineTo')).toHaveLength(4); // three for the box, one for the line
    expect(ctx.of('closePath')).toHaveLength(1);
  });
});

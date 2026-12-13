import { describe, expect, it } from 'vitest';
import {
  BRIDGE_CANVAS_ZOOM_MAX,
  BRIDGE_CANVAS_ZOOM_MIN,
  BRIDGE_INK_CANCEL_REASONS,
  BRIDGE_INK_MAX_POINTS,
  BRIDGE_PROTOCOL_VERSION,
  encodeToEditor,
  encodeToNative,
  parseToEditor,
  parseToNative,
  type ToEditorMessage,
  type ToNativeMessage,
} from './bridge.js';

/** Milestone 992 part B: the canvas ink messages (rect and camera, screen-space stroke with the pen-down snapshot, acknowledge and cancel). */
const frame = (message: Record<string, unknown>): string => JSON.stringify({ v: BRIDGE_PROTOCOL_VERSION, ...message });

const stroke = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  type: 'canvas-ink-stroke', strokeId: 's1', tool: 'pen', brush: 'pressure-pen', size: 2.4, startTime: 1_765_000_000_000, count: 3,
  x: [10, 11, 12.5], y: [20, 21, 22], t: [0, 8, 16], pressure: [0.1, 0.5, 0.4], tilt: [0, 0.2, 0.3], orientation: [0, 1, 2],
  viewLeft: 0, viewTop: 56, viewWidth: 400, viewHeight: 700, pixelRatio: 2.625, tx: -120.5, ty: 40, zoom: 1.5, ...over,
});
const rect = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ type: 'canvas-ink-rect', visible: true, x: 0, y: 56, width: 400, height: 700, scale: 2.625, tx: -120.5, ty: 40, zoom: 1.5, ...over });

describe('canvas ink bridge messages', () => {
  it('keeps protocol 2 (the new types are additive)', () => {
    expect(BRIDGE_PROTOCOL_VERSION).toBe(2);
  });

  it('round-trips the four messages through their encoders', () => {
    const s = stroke() as unknown as ToEditorMessage;
    const encoded = encodeToEditor(s);
    expect(encoded.ok).toBe(true);
    if (encoded.ok) expect(parseToEditor(encoded.frame)).toEqual({ ok: true, message: s });
    for (const message of [rect(), { type: 'canvas-ink-ack', strokeId: 'a' }, { type: 'canvas-ink-cancel', strokeId: 'a', reason: 'gesture' }] as unknown as ToNativeMessage[]) {
      const out = encodeToNative(message);
      expect(out.ok, message.type).toBe(true);
    }
  });

  it('accepts the zoom range 0.1 to 8 at its ends and refuses beyond them', () => {
    for (const zoom of [BRIDGE_CANVAS_ZOOM_MIN, 1, BRIDGE_CANVAS_ZOOM_MAX]) {
      expect(parseToNative(frame(rect({ zoom }))).ok, `rect ${zoom}`).toBe(true);
      expect(parseToEditor(frame(stroke({ zoom }))).ok, `stroke ${zoom}`).toBe(true);
    }
    for (const zoom of [0, 0.0999, 8.0001, -1, 1e9, Number.NaN, '2', null]) {
      expect(parseToNative(frame(rect({ zoom }))).ok, `rect ${String(zoom)}`).toBe(false);
      expect(parseToEditor(frame(stroke({ zoom }))).ok, `stroke ${String(zoom)}`).toBe(false);
    }
  });

  it('refuses a hostile camera, rect and pixel ratio field by field', () => {
    const badRect: Array<Record<string, unknown>> = [
      { width: -1 }, { height: -0.5 }, { x: 1e9 }, { y: Number.POSITIVE_INFINITY }, { scale: 0 }, { scale: 9 }, { scale: -2 }, { tx: 1e8 }, { ty: -1e8 }, { visible: 'yes' }, { extra: 1 },
    ];
    for (const over of badRect) expect(parseToNative(frame(rect(over))).ok, JSON.stringify(over)).toBe(false);
    const badStroke: Array<Record<string, unknown>> = [
      { viewWidth: 0 }, { viewHeight: -4 }, { viewLeft: 1e9 }, { pixelRatio: 0 }, { pixelRatio: 99 }, { tx: 1e8 }, { ty: Number.NaN }, { size: 0.01 }, { size: 641 }, { size: Number.NaN },
      { count: 0 }, { count: BRIDGE_INK_MAX_POINTS + 1 }, { count: 4 }, { tool: 'eraser' }, { brush: 'chalk' }, { color: 'red' }, { strokeId: '' }, { extra: true },
    ];
    for (const over of badStroke) expect(parseToEditor(frame(stroke(over))).ok, JSON.stringify(over)).toBe(false);
  });

  it('refuses a missing snapshot field and a column of the wrong length', () => {
    for (const name of ['viewLeft', 'viewTop', 'viewWidth', 'viewHeight', 'pixelRatio', 'tx', 'ty', 'zoom']) {
      const { [name]: _gone, ...rest } = stroke() as Record<string, unknown>;
      expect(parseToEditor(frame(rest)).ok, name).toBe(false);
    }
    expect(parseToEditor(frame(stroke({ x: [1, 2] }))).ok).toBe(false);
    expect(parseToEditor(frame(stroke({ t: [0, 8, 4] }))).ok).toBe(false);
  });

  it('refuses an oversize point array (at the point cap plus one) before it is trusted', () => {
    const n = BRIDGE_INK_MAX_POINTS + 1;
    const column = (v: number): number[] => Array.from({ length: n }, () => v);
    const result = parseToEditor(frame(stroke({ count: n, x: column(1), y: column(1), t: column(0), pressure: column(0.5), tilt: column(0), orientation: column(0) })));
    expect(result.ok).toBe(false);
  });

  it('refuses a canvas message of the wrong direction and keeps the note messages apart', () => {
    expect(parseToNative(frame(stroke())).ok).toBe(false);
    expect(parseToEditor(frame(rect())).ok).toBe(false);
    expect(parseToEditor(frame({ type: 'canvas-ink-ack', strokeId: 'a' })).ok).toBe(false);
    // a note container message does not accept the canvas fields and the other way round
    expect(parseToEditor(frame({ ...stroke(), type: 'ink-stroke-columns', blockId: 'b' })).ok).toBe(false);
    expect(parseToEditor(frame({ ...stroke(), blockId: 'b' })).ok).toBe(false);
  });

  it('takes only the closed cancel reasons and the stroke id', () => {
    for (const reason of BRIDGE_INK_CANCEL_REASONS) expect(parseToNative(frame({ type: 'canvas-ink-cancel', strokeId: 'a', reason })).ok, reason).toBe(true);
    expect(parseToNative(frame({ type: 'canvas-ink-cancel', strokeId: 'a', reason: 'because' })).ok).toBe(false);
    expect(parseToNative(frame({ type: 'canvas-ink-cancel', reason: 'gesture' })).ok).toBe(false);
    expect(parseToNative(frame({ type: 'canvas-ink-ack', strokeId: 'a', blockId: 'b' })).ok).toBe(false);
  });
});

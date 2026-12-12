import * as Y from 'yjs';
import { describe, expect, it, vi } from 'vitest';
import { CANVAS_CONVERT_MESSAGES, CANVAS_FLOW_MESSAGES, CONVERT_LIMITS, canvasInkSelection, convertCanvasInkToText, convertSelectedInk, estimateTextBox, planCanvasConvert, type CanvasRecognitionInput, type CanvasRecognizer, type RecognizeFn } from './convert-to-text.js';
import { readRecognition, recognitionKeyOf } from './canvas-ink-recognition.js';
import { CanvasHistory } from './interaction/history.js';
import { CanvasStore } from './store.js';

const word = (id: string, x0: number, y: number, startTime: number): Parameters<CanvasStore['addInk']>[0] => ({
  id,
  tool: 'pen',
  brush: 'marker',
  size: 3,
  color: 'auto',
  startTime,
  points: Array.from({ length: 12 }, (_, i) => ({ x: x0 + i * 4, y: y + Math.sin(i) * 5, t: i * 6, pressure: 0.5, tilt: 0, orientation: 0 })),
});

const scene = (): { store: CanvasStore; history: CanvasHistory } => {
  let n = 0;
  const store = new CanvasStore(new Y.Doc(), { newId: () => `x${++n}` });
  store.addInk(word('b', 200, 100, 2000));
  store.addInk(word('a', 100, 100, 1000));
  store.addInk(word('c', 100, 400, 3000));
  store.addMany([{ id: 'sh', kind: 'shape', transform: [0, 0], w: 50, h: 50 }]);
  return { store, history: new CanvasHistory(store) };
};

/** A fake engine: reads strokes in drawing order and answers one line per stroke group it is told about. */
const fake = (lines: (input: CanvasRecognitionInput) => { text: string; strokeIds?: string[] }[]): RecognizeFn & { calls: CanvasRecognitionInput[] } => {
  const calls: CanvasRecognitionInput[] = [];
  const fn = (async (input: CanvasRecognitionInput) => {
    calls.push(input);
    return { lines: lines(input) };
  }) as RecognizeFn & { calls: CanvasRecognitionInput[] };
  fn.calls = calls;
  return fn;
};

describe('the selection an engine reads', () => {
  it('orders the strokes by when they were drawn and gives coordinates relative to the selection', () => {
    const { store } = scene();
    const sel = canvasInkSelection(store, ['b', 'a', 'sh', 'missing', 'a'])!;
    expect(sel.ids).toEqual(['a', 'b']); // drawing order, de-duplicated, ink only
    expect(sel.input.strokes.map((s) => s.id)).toEqual(['a', 'b']);
    const minX = Math.min(...sel.input.strokes.flatMap((s) => s.x));
    expect(minX).toBeCloseTo(CONVERT_LIMITS.pad, 5);
    expect(sel.input.width).toBeGreaterThan(sel.input.height);
    for (const s of sel.input.strokes) {
      expect(s.x).toHaveLength(s.y.length);
      expect(s.t).toHaveLength(s.x.length);
      expect(s.pressure).toHaveLength(s.x.length);
      expect(s.t[0]).toBe(0);
    }
    expect(sel.origin[0]).toBeCloseTo(sel.bounds.x0 + 1.5 - CONVERT_LIMITS.pad, 0); // the brush widens the bounds by half its size
  });

  it('applies a stroke transform (a moved stroke recognises where it is now)', () => {
    const { store } = scene();
    store.move(['a'], 500, 0);
    const sel = canvasInkSelection(store, ['a', 'b'])!;
    // b is now first by position but order is by time: a stays first; both are relative to the new union
    const a = sel.input.strokes.find((s) => s.id === 'a')!;
    const b = sel.input.strokes.find((s) => s.id === 'b')!;
    expect(Math.min(...a.x)).toBeGreaterThan(Math.min(...b.x) + 300);
  });

  it('is undefined with no readable ink', () => {
    const { store } = scene();
    expect(canvasInkSelection(store, ['sh'])).toBeUndefined();
    expect(canvasInkSelection(store, [])).toBeUndefined();
  });
});

describe('planning', () => {
  it('refuses with a reason before a selection, before recognition, for empty text and for ink the engine did not cover', () => {
    const { store } = scene();
    expect(planCanvasConvert(store, [], undefined)).toMatchObject({ available: false, reason: 'no-selection' });
    expect(planCanvasConvert(store, ['a', 'b'], undefined)).toMatchObject({ available: false, reason: 'not-recognized', message: CANVAS_CONVERT_MESSAGES['not-recognized'] });
    expect(planCanvasConvert(store, ['a', 'b'], [{ text: '  \n ' }])).toMatchObject({ available: false, reason: 'empty-text' });
    expect(planCanvasConvert(store, ['a', 'b'], [{ text: 'hello', strokeIds: ['a'] }])).toMatchObject({ available: false, reason: 'unreadable' });
  });

  it('joins the lines with single spaces into one paragraph, as notes do', () => {
    const { store } = scene();
    const plan = planCanvasConvert(store, ['a', 'b'], [{ text: 'hello  there', strokeIds: ['a'] }, { text: '\u0007world\n', strokeIds: ['b'] }]);
    expect(plan.available).toBe(true);
    expect(plan.text).toBe('hello there world');
    expect(plan.inkIds).toEqual(['a', 'b']);
  });

  it('trusts an engine that names no strokes', () => {
    const { store } = scene();
    expect(planCanvasConvert(store, ['a', 'b'], [{ text: 'hi' }]).available).toBe(true);
  });
});

describe('converting', () => {
  it('creates a text element at the selection bounds and keeps the ink by default (one undo step)', async () => {
    const { store, history } = scene();
    const recognise = fake((input) => [{ text: 'hello world', strokeIds: input.strokes.map((s) => s.id) }]);
    const sel = canvasInkSelection(store, ['a', 'b'])!;
    const reply = await recognise(sel.input, new AbortController().signal);
    const plan = planCanvasConvert(store, sel.ids, reply.lines);
    const r = convertCanvasInkToText(store, history, { plan, newId: () => 'txt' });
    expect(r).toMatchObject({ ok: true, textId: 'txt', text: 'hello world', replaced: 0 });
    const el = store.get('txt')!;
    expect(el.kind).toBe('text');
    expect(store.text('txt')).toBe('hello world');
    expect(el.transform).toEqual([1, 0, 0, 1, sel.bounds.x0, sel.bounds.y0]);
    expect(el.w).toBeGreaterThanOrEqual(CONVERT_LIMITS.minTextWidth);
    expect(store.has('a') && store.has('b')).toBe(true);
    expect(history.undoDepth).toBe(1);
    history.undo();
    expect(store.has('txt')).toBe(false);
    expect(store.has('a') && store.has('b')).toBe(true);
  });

  it('replace removes the ink in the same undo step', () => {
    const { store, history } = scene();
    const plan = planCanvasConvert(store, ['a', 'b'], [{ text: 'hello world' }]);
    const r = convertCanvasInkToText(store, history, { plan, replace: true, newId: () => 'txt' });
    expect(r).toMatchObject({ ok: true, replaced: 2 });
    expect(store.has('a') || store.has('b')).toBe(false);
    expect(store.has('c')).toBe(true);
    expect(history.undoDepth).toBe(1);
    history.undo();
    expect(store.has('a') && store.has('b') && !store.has('txt')).toBe(true);
  });

  it('puts the text in the frame that holds the selection', () => {
    const { store, history } = scene();
    store.add({ id: 'fr', kind: 'frame', transform: [0, 0], w: 600, h: 300, style: { title: 'f' } });
    const plan = planCanvasConvert(store, ['a', 'b'], [{ text: 'hello' }]);
    convertCanvasInkToText(store, history, { plan, newId: () => 'txt' });
    expect(store.get('txt')!.parent).toBe('fr');
  });

  it('a plan that is not available writes nothing and says why', () => {
    const { store, history } = scene();
    const plan = planCanvasConvert(store, ['a'], undefined);
    expect(convertCanvasInkToText(store, history, { plan, newId: () => 'txt' })).toMatchObject({ ok: false, reason: 'not-recognized' });
    expect(history.undoDepth).toBe(0);
  });

  it('a store refusal (a full canvas) writes nothing and reads Continue in a new canvas', () => {
    const { store, history } = scene();
    const plan = planCanvasConvert(store, ['a'], [{ text: 'x' }]);
    vi.spyOn(store, 'add').mockImplementation(() => {
      throw Object.assign(new Error('full'), { code: 'too-many-elements' });
    });
    const r = convertCanvasInkToText(store, history, { plan, replace: true, newId: () => 'txt' });
    expect(r.ok).toBe(false);
    expect(store.has('a')).toBe(true);
  });

  it('estimates a box from the text and the selection width', () => {
    expect(estimateTextBox('hi', 10).w).toBe(CONVERT_LIMITS.minTextWidth);
    expect(estimateTextBox('hi', 5000).w).toBe(CONVERT_LIMITS.maxTextWidth);
    const long = estimateTextBox('x'.repeat(400), 200);
    expect(long.h).toBeGreaterThan(estimateTextBox('x', 200).h);
  });
});

describe('recognition never starts by itself', () => {
  it('planning and selecting do not call the engine; only an explicit call does', async () => {
    const { store } = scene();
    const recognise = fake(() => [{ text: 'x' }]);
    canvasInkSelection(store, ['a', 'b']);
    planCanvasConvert(store, ['a', 'b'], undefined);
    expect(recognise.calls).toHaveLength(0);
    await recognise(canvasInkSelection(store, ['a'])!.input, new AbortController().signal);
    expect(recognise.calls).toHaveLength(1);
  });
});

const engine = (reply: (input: CanvasRecognitionInput) => { text: string; strokeIds?: string[] }[], over: Partial<CanvasRecognizer> = {}): CanvasRecognizer & { calls: CanvasRecognitionInput[] } => {
  const calls: CanvasRecognitionInput[] = [];
  return {
    id: 'fake-engine',
    version: '1',
    language: 'en',
    source: 'device',
    available: async () => 'ready',
    recognize: async (input) => {
      calls.push(input);
      return { lines: reply(input) };
    },
    ...over,
    calls,
  };
};

describe('the whole action with a fake recogniser', () => {
  it('asks the engine once for a selection, keeps a record, converts, and does not ask again for the same ink', async () => {
    const { store, history } = scene();
    const fakeEngine = engine((i) => [{ text: 'hello world', strokeIds: i.strokes.map((s) => s.id) }]);
    let n = 0;
    const r = await convertSelectedInk(store, history, { ids: ['a', 'b'], recognizer: fakeEngine, newId: () => `t${++n}` });
    expect(r).toMatchObject({ ok: true, text: 'hello world' });
    expect(fakeEngine.calls).toHaveLength(1);
    const key = recognitionKeyOf(['a', 'b'].map((id) => store.get(id)!));
    expect(readRecognition(store.doc, key)).toMatchObject({ engine: 'fake-engine', lines: [{ text: 'hello world' }] });
    const again = await convertSelectedInk(store, history, { ids: ['b', 'a'], recognizer: fakeEngine, newId: () => `t${++n}` });
    expect(again.ok).toBe(true);
    expect(fakeEngine.calls).toHaveLength(1); // the record was reused
    expect(store.has('t1') && store.has('t2')).toBe(true);
    // the ink stays, and each conversion is one undo step
    expect(store.has('a') && store.has('b')).toBe(true);
    expect(history.undoDepth).toBe(2);
  });

  it('changed ink is read again; a record of another engine version is not used', async () => {
    const { store, history } = scene();
    const e1 = engine(() => [{ text: 'one' }]);
    await convertSelectedInk(store, history, { ids: ['a'], recognizer: e1, newId: () => 't1' });
    store.move(['a'], 5, 5);
    await convertSelectedInk(store, history, { ids: ['a'], recognizer: e1, newId: () => 't2' });
    expect(e1.calls).toHaveLength(2);
    const e2 = engine(() => [{ text: 'two' }], { version: '2' });
    await convertSelectedInk(store, history, { ids: ['a'], recognizer: e2, newId: () => 't3' });
    expect(e2.calls).toHaveLength(1);
  });

  it('replace deletes the ink in the same undo step', async () => {
    const { store, history } = scene();
    const r = await convertSelectedInk(store, history, { ids: ['a', 'b'], recognizer: engine(() => [{ text: 'hi' }]), replace: true, newId: () => 't' });
    expect(r).toMatchObject({ ok: true, replaced: 2 });
    expect(store.has('a')).toBe(false);
    expect(history.undoDepth).toBe(1);
  });

  it('never asks the engine without an explicit call, and with no engine says so and writes nothing', async () => {
    const { store, history } = scene();
    const e = engine(() => [{ text: 'x' }]);
    canvasInkSelection(store, ['a']);
    expect(e.calls).toHaveLength(0);
    const none = await convertSelectedInk(store, history, { ids: ['a'], recognizer: null, newId: () => 't' });
    expect(none).toMatchObject({ ok: false, reason: 'no-engine', message: CANVAS_FLOW_MESSAGES['no-engine'] });
    expect(history.undoDepth).toBe(0);
  });

  it('an unavailable or failing engine leaves the canvas as it was', async () => {
    const { store, history } = scene();
    const down = engine(() => [], { available: async () => 'unavailable' });
    expect(await convertSelectedInk(store, history, { ids: ['a'], recognizer: down, newId: () => 't' })).toMatchObject({ ok: false, reason: 'engine-unavailable' });
    expect(down.calls).toHaveLength(0);
    const consent = engine(() => [{ text: 'x' }], { available: async () => 'needs-consent' });
    expect(await convertSelectedInk(store, history, { ids: ['a'], recognizer: consent, newId: () => 't' })).toMatchObject({ ok: false, reason: 'engine-unavailable', message: CANVAS_FLOW_MESSAGES['engine-consent'] });
    expect(consent.calls).toHaveLength(0); // a recogniser that needs consent is never started from here
    const broken = engine(() => [], {
      recognize: async () => {
        throw new Error('boom');
      },
    });
    expect(await convertSelectedInk(store, history, { ids: ['a'], recognizer: broken, newId: () => 't' })).toMatchObject({ ok: false, reason: 'engine-failed' });
    const abort = new AbortController();
    const slow = engine(() => [], {
      recognize: async () => {
        abort.abort();
        return { lines: [{ text: 'late' }] };
      },
    });
    expect(await convertSelectedInk(store, history, { ids: ['a'], recognizer: slow, newId: () => 't', signal: abort.signal })).toMatchObject({ ok: false, reason: 'aborted' });
    expect(history.undoDepth).toBe(0);
    expect(store.list().some((e) => e.kind === 'text')).toBe(false);
  });

  it('ink edited while the engine works is not converted from stale text', async () => {
    const { store, history } = scene();
    const e = engine(() => [{ text: 'stale' }], {
      recognize: async () => {
        store.move(['a'], 50, 0);
        return { lines: [{ text: 'stale' }] };
      },
    });
    const r = await convertSelectedInk(store, history, { ids: ['a'], recognizer: e, newId: () => 't' });
    expect(r).toMatchObject({ ok: false });
    expect(store.list().some((x) => x.kind === 'text')).toBe(false);
  });

  it('a selection with no ink says so', async () => {
    const { store, history } = scene();
    expect(await convertSelectedInk(store, history, { ids: ['sh'], recognizer: engine(() => []), newId: () => 't' })).toMatchObject({ ok: false, reason: 'no-selection' });
  });
});

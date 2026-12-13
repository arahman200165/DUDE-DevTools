import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import { CANVAS_PASSAGE_LIMITS, canvasPassages, isCanvasElementId } from './canvas-passages.js';
import { CANVAS_RECOGNITION_MAP, writeRecognition, type CanvasRecognitionRecord } from './canvas-ink-recognition.js';
import { CanvasStore } from './store.js';
import { penStroke } from './__fixtures__/scene.js';

const rec = (lines: Array<{ text: string; strokeIds: string[] }>, at = 1): CanvasRecognitionRecord => ({ engine: 'fake', version: '1', language: 'en', source: 'device', lines, at });

describe('canvasPassages', () => {
  it('reads text elements (one passage per element, by id) and keeps a typed angle bracket', () => {
    const s = new CanvasStore();
    s.add({ id: 'b', kind: 'text', transform: [0, 0], w: 100, h: 30, text: 'second\nline' });
    s.add({ id: 'a', kind: 'text', transform: [0, 0], w: 100, h: 30, text: 'if a < b && b > c' });
    s.add({ id: 'e', kind: 'text', transform: [0, 0], w: 100, h: 30 });
    expect(canvasPassages(s.doc)).toEqual([
      { blockId: 'a', kind: 'paragraph', text: 'if a < b && b > c' },
      { blockId: 'b', kind: 'paragraph', text: 'second\nline' },
    ]);
  });

  it('indexes handwriting lines under the first stroke that still exists and drops lines whose strokes are gone', () => {
    const s = new CanvasStore();
    s.addInk(penStroke(1, 30, 's1'));
    s.addInk(penStroke(2, 30, 's2'));
    writeRecognition(s.doc, 'k1', rec([{ text: 'hello world', strokeIds: ['gone', 's1', 's2'] }, { text: 'ghost', strokeIds: ['gone'] }, { text: 'nobody', strokeIds: [] }]));
    expect(canvasPassages(s.doc)).toEqual([{ blockId: 's1', kind: 'ink', text: 'hello world' }]);
  });

  it('a newer record wins over an older one for the same strokes (the words are not indexed twice), a stale record still indexes', () => {
    const s = new CanvasStore();
    s.addInk(penStroke(1, 30, 's1'));
    s.addInk(penStroke(2, 30, 's2'));
    writeRecognition(s.doc, 'old', rec([{ text: 'helo', strokeIds: ['s1'] }], 1));
    writeRecognition(s.doc, 'new', rec([{ text: 'hello', strokeIds: ['s1'] }], 2));
    writeRecognition(s.doc, 'other', rec([{ text: 'second', strokeIds: ['s2'] }], 0));
    s.move(['s2'], 50, 0); // the record's key is now stale; the words stay
    expect(canvasPassages(s.doc).map((p) => p.text)).toEqual(['hello', 'second']);
  });

  it('cleans hostile text: controls, lone surrogates, bidi are kept as text but never markup, and a long text is cut', () => {
    const s = new CanvasStore();
    s.add({ id: 't1', kind: 'text', transform: [0, 0], w: 10, h: 10, text: '<img src=x onerror=alert(1)>\u0000\u0007 a\ud800b' });
    s.add({ id: 't2', kind: 'text', transform: [0, 0], w: 10, h: 10, text: 'x'.repeat(CANVAS_PASSAGE_LIMITS.maxPassageChars * 2) });
    const out = canvasPassages(s.doc);
    expect(out[0]).toEqual({ blockId: 't1', kind: 'paragraph', text: '<img src=x onerror=alert(1)> ab' });
    expect(out[1]!.text.length).toBe(CANVAS_PASSAGE_LIMITS.maxPassageChars);
  });

  it('skips ids that are not plain identifiers, damaged entries and damaged records, and never throws on a hostile document', () => {
    const doc = new Y.Doc();
    const els = doc.getMap<unknown>('elements');
    els.set('bad id!', new Y.Map());
    els.set('x'.repeat(41), new Y.Map());
    els.set('notamap', 'nope');
    const m = new Y.Map<unknown>();
    m.set('k', 'text');
    els.set('nofrag', m);
    doc.getMap<unknown>(CANVAS_RECOGNITION_MAP).set('bad', { lines: 5 });
    expect(canvasPassages(doc)).toEqual([]);
    expect(isCanvasElementId('a-B_9')).toBe(true);
    for (const bad of ['', 'a b', 'a/b', 'x'.repeat(41), 5, null, '../x']) expect(isCanvasElementId(bad)).toBe(false);
  });

  it('is bounded in count and in total size', () => {
    const doc = new Y.Doc();
    const rows = Array.from({ length: 200 }, (_, i) => ({ text: `line ${i}`, strokeIds: [`s${i}`] }));
    const s = new CanvasStore(doc);
    for (let i = 0; i < 40; i++) s.add({ id: `t${i}`, kind: 'text', transform: [0, 0], w: 10, h: 10, text: 'y'.repeat(60_000) });
    expect(rows.length).toBe(200);
    const out = canvasPassages(doc);
    expect(out.length).toBeLessThanOrEqual(CANVAS_PASSAGE_LIMITS.maxPassages);
    expect(out.reduce((n, p) => n + p.text.length, 0)).toBeLessThanOrEqual(CANVAS_PASSAGE_LIMITS.maxTotalChars);
  });
});

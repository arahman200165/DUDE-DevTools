import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import { CANVAS_RECOGNITION_LIMITS, CANVAS_RECOGNITION_MAP, boundRecognitionLines, readRecognition, recognitionKeyOf, writeRecognition, type CanvasRecognitionRecord } from './canvas-ink-recognition.js';
import { CanvasHistory } from './interaction/history.js';
import { CanvasStore } from './store.js';
import { penStroke } from './__fixtures__/scene.js';

const rec = (text: string, at = 1): CanvasRecognitionRecord => ({ engine: 'fake', version: '1', language: 'en', source: 'device', lines: [{ text, strokeIds: ['a'] }], at });

describe('canvas recognition records', () => {
  it('a key follows the ink: same selection same key; a changed or moved stroke, another order or another set differ', () => {
    const s = new CanvasStore();
    s.addInk(penStroke(1, 30, 'a'));
    s.addInk(penStroke(2, 30, 'b'));
    const a = s.get('a')!;
    const b = s.get('b')!;
    const key = recognitionKeyOf([a, b]);
    expect(key).toMatch(/^[0-9a-f]{16}$/);
    expect(recognitionKeyOf([a, b])).toBe(key);
    expect(recognitionKeyOf([b, a])).not.toBe(key);
    expect(recognitionKeyOf([a])).not.toBe(key);
    s.move(['a'], 10, 0);
    expect(recognitionKeyOf([s.get('a')!, b])).not.toBe(key);
  });

  it('round trips a record and reads an absent or damaged one as undefined', () => {
    const doc = new Y.Doc();
    writeRecognition(doc, 'k1', rec('hello'));
    expect(readRecognition(doc, 'k1')?.lines[0]?.text).toBe('hello');
    expect(readRecognition(doc, 'missing')).toBeUndefined();
    const map = doc.getMap<unknown>(CANVAS_RECOGNITION_MAP);
    map.set('bad1', { engine: 'x' });
    map.set('bad2', { ...rec('x'), lines: [{ text: 'y'.repeat(CANVAS_RECOGNITION_LIMITS.maxLineChars + 1), strokeIds: [] }] });
    map.set('bad3', { ...rec('x'), source: 'cloud' });
    map.set('bad4', 'not an object');
    for (const k of ['bad1', 'bad2', 'bad3', 'bad4']) expect(readRecognition(doc, k)).toBeUndefined();
  });

  it('is bounded: the oldest records go past the limit, the new one stays', () => {
    const doc = new Y.Doc();
    for (let i = 0; i < CANVAS_RECOGNITION_LIMITS.maxRecords + 10; i++) writeRecognition(doc, `k${i}`, rec(`t${i}`, i));
    const map = doc.getMap<unknown>(CANVAS_RECOGNITION_MAP);
    expect(map.size).toBe(CANVAS_RECOGNITION_LIMITS.maxRecords);
    expect(readRecognition(doc, `k${CANVAS_RECOGNITION_LIMITS.maxRecords + 9}`)).toBeDefined();
    expect(readRecognition(doc, 'k0')).toBeUndefined();
  });

  it('writing a record is not an undoable edit and leaves the history alone', () => {
    const s = new CanvasStore();
    const h = new CanvasHistory(s);
    h.clear();
    writeRecognition(s.doc, 'k', rec('x'));
    expect(h.undoDepth).toBe(0);
  });

  it('bounds and cleans an engine answer: control characters, blanks, line and total length, unknown or duplicate stroke ids', () => {
    const known = new Set(['a', 'b']);
    const lines = boundRecognitionLines(
      [
        { text: '  he\u0007llo \n world ', strokeIds: ['a', 'a', 'zzz', 'b'] },
        { text: '   ' },
        { text: 'x'.repeat(5000), strokeIds: [] },
      ],
      known,
    );
    expect(lines[0]).toEqual({ text: 'he llo world', strokeIds: ['a', 'b'] });
    expect(lines).toHaveLength(2);
    expect(lines[1]!.text.length).toBe(CANVAS_RECOGNITION_LIMITS.maxLineChars);
    const many = boundRecognitionLines(Array.from({ length: 500 }, () => ({ text: 'word '.repeat(100) })), known);
    expect(many.length).toBeLessThanOrEqual(CANVAS_RECOGNITION_LIMITS.maxLines);
    expect(many.reduce((n, l) => n + l.text.length, 0)).toBeLessThanOrEqual(CANVAS_RECOGNITION_LIMITS.maxTotalChars);
  });
});

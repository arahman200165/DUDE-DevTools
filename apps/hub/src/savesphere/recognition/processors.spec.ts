import { describe, expect, it } from 'vitest';
import {
  KNOWN_PROCESSORS, MAX_PAGE_TEXT_CHARS, MAX_REGIONS_PER_PAGE, RECOGNITION_PIPELINE_VERSION, clampConfidence, clipVersion, meanConfidence, normalizeConfidence, pageState, processorId, processorIdentity,
  recognitionParamsHash, sanitizePageRecognition,
} from './processors.js';

describe('processors: stable ids, versions and provenance (Milestone 983)', () => {
  it('names the known processors with stable ids of the form family.engine', () => {
    expect(KNOWN_PROCESSORS.map((p) => p.id)).toEqual(['ocr.tesseract', 'ink.windows-ink', 'ink.tesseract']);
    for (const p of KNOWN_PROCESSORS) expect(p.id).toBe(processorId(p.family, p.engine));
    expect(processorIdentity('ocr.tesseract', '7.0.0')).toBe('ocr.tesseract@7.0.0');
    expect(clipVersion('v'.repeat(40))).toHaveLength(32);
  });

  it('hashes the parameters independent of key order and changes with any parameter', () => {
    const a = recognitionParamsHash({ language: 'en', threshold: 0.6, pipeline: RECOGNITION_PIPELINE_VERSION });
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(recognitionParamsHash({ pipeline: RECOGNITION_PIPELINE_VERSION, threshold: 0.6, language: 'en' })).toBe(a);
    expect(recognitionParamsHash({ language: 'en', threshold: 0.7, pipeline: RECOGNITION_PIPELINE_VERSION })).not.toBe(a);
    expect(recognitionParamsHash({ language: 'en', threshold: 0.6, pipeline: '2' })).not.toBe(a);
  });
});

describe('confidence', () => {
  it('clamps to 0 to 1 and reads percentages', () => {
    expect([clampConfidence(0.5), clampConfidence(-1), clampConfidence(7), clampConfidence(NaN), clampConfidence('x')]).toEqual([0.5, 0, 1, null, null]);
    expect([normalizeConfidence(87), normalizeConfidence(0.87), normalizeConfidence(100), normalizeConfidence(250), normalizeConfidence(undefined)]).toEqual([0.87, 0.87, 1, 1, null]);
    expect(meanConfidence([0.5, null, 1])).toBe(0.75);
    expect(meanConfidence([null])).toBeNull();
  });

  it('classifies a page as empty, low confidence or recognized against the owner threshold', () => {
    expect(pageState({ text: ' \n ', confidence: 0.9 }, 0.6)).toBe('empty');
    expect(pageState({ text: 'ab', confidence: 0.9 }, 0.6)).toBe('empty');
    expect(pageState({ text: 'hello world', confidence: 0.59 }, 0.6)).toBe('low-confidence');
    expect(pageState({ text: 'hello world', confidence: 0.6 }, 0.6)).toBe('recognized');
    expect(pageState({ text: 'hello world', confidence: null }, 0.6)).toBe('recognized');
  });

  it('bounds whatever an engine returns: cleans text, clamps confidence, drops bad regions and caps the count', () => {
    const many = Array.from({ length: MAX_REGIONS_PER_PAGE + 10 }, () => ({ kind: 'word' as const, box: { x: 0, y: 0, w: 0.1, h: 0.1 }, confidence: 0.5 }));
    const cleaned = sanitizePageRecognition({
      page: 2, text: 'a\u0000b\u0007c', confidence: 4,
      regions: [
        { kind: 'line', box: { x: -1, y: 0.5, w: 2, h: 0.1 }, confidence: 0.9 },
        { kind: 'word', box: { x: 0, y: 0, w: 0.1, h: 0.1 }, confidence: Number.NaN },
        { kind: 'bogus' as 'word', box: { x: 0, y: 0, w: 0.1, h: 0.1 }, confidence: 0.5 },
        ...many,
      ],
    });
    expect(cleaned.text).toBe('a b c');
    expect(cleaned.confidence).toBe(1);
    expect(cleaned.regions).toHaveLength(MAX_REGIONS_PER_PAGE);
    expect(cleaned.regions[0]).toEqual({ kind: 'line', box: { x: 0, y: 0.5, w: 1, h: 0.1 }, confidence: 0.9 });
    expect(sanitizePageRecognition({ page: -3, text: 'x'.repeat(MAX_PAGE_TEXT_CHARS + 5), confidence: null, regions: [] })).toMatchObject({ page: 0, confidence: null });
    expect(sanitizePageRecognition({ page: 1, text: 'x'.repeat(MAX_PAGE_TEXT_CHARS + 5), confidence: null, regions: [] }).text).toHaveLength(MAX_PAGE_TEXT_CHARS);
  });
});

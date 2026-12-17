import { describe, expect, it } from 'vitest';
import { REPLICA_PASSAGE_KINDS, REPLICA_PASSAGE_LIMITS, aiArtifactIdOf, boundReplicaPassages, ocrArtifactIdOf, passageAnchor, passageJump, passageWhereLabel, transcriptMoment } from './derived-passages.js';
import type { ReplicaPassage } from './derived-passages.js';

const passage = (text: string, blockId = 'p1.art', kind: ReplicaPassage['kind'] = 'ocr'): ReplicaPassage => ({ kind, blockId, text, page: 1, attachmentId: null });

describe('passage anchors (PD-232)', () => {
  it('reads the page of an ocr passage (from 1) and of an image (0)', () => {
    expect(passageAnchor('ocr', 'p4.0198a3-b')).toEqual({ kind: 'ocr', page: 4, annotationId: null });
    expect(passageAnchor('ocr', 'img.0198a3-b')).toEqual({ kind: 'ocr', page: 0, annotationId: null });
    expect(ocrArtifactIdOf('p4.0198a3-b')).toBe('0198a3-b');
    expect(ocrArtifactIdOf('img.x')).toBe('x');
  });

  it('reads an annotation page from its zero-based index and names the annotation (null for a page of ink)', () => {
    expect(passageAnchor('annotation', 'p3.c2')).toEqual({ kind: 'annotation', page: 4, annotationId: 'c2' });
    expect(passageAnchor('annotation', 'p0.ink')).toEqual({ kind: 'annotation', page: 1, annotationId: null });
  });

  it('refuses malformed IDs, other kinds and out-of-range pages', () => {
    for (const [kind, id] of [['ocr', 'p0.a'], ['ocr', 'p03.a'], ['ocr', 'p4.'], ['ocr', 'p4.a b'], ['ocr', 'x'], ['annotation', 'p10000.a'], ['annotation', 'p03.a'], ['paragraph', 'p1.a'], ['ink', 'abc'], ['snapshot', 'p1.a']] as const) {
      expect(passageAnchor(kind, id), `${kind} ${id}`).toBeNull();
    }
  });

  it('words the label of a result row and its jump', () => {
    expect(passageWhereLabel('ocr', 'p4.a')).toBe('a scan, page 4');
    expect(passageWhereLabel('ocr', 'img.a')).toBe('a scan');
    expect(passageWhereLabel('annotation', 'p1.c1')).toBe('an annotation, page 2');
    expect(passageWhereLabel('ink', 'blk')).toBe('handwriting');
    expect(passageWhereLabel('paragraph', 'blk')).toBeNull();
    expect(passageWhereLabel('ocr', 'weird')).toBe('a scan');
    expect(passageJump('annotation', 'p1.c1', 'att')).toEqual({ attachmentId: 'att', page: 2, annotationId: 'c1' });
    expect(passageJump('ocr', 'p9.a', undefined)).toEqual({ attachmentId: null, page: 9, annotationId: null });
    expect(passageJump('paragraph', 'blk', 'att')).toBeNull();
  });
});

describe('transcript and summary passages (PD-254)', () => {
  it('reads a transcript start time in whole seconds and a summary anchor', () => {
    expect(passageAnchor('transcript', 't0.art-1')).toEqual({ kind: 'transcript', page: 0, annotationId: null, startSeconds: 0 });
    expect(passageAnchor('transcript', 't3725.art-1')).toEqual({ kind: 'transcript', page: 0, annotationId: null, startSeconds: 3725 });
    expect(passageAnchor('summary', 's.art-1')).toEqual({ kind: 'summary', page: 0, annotationId: null });
    expect(aiArtifactIdOf('t12.art-1')).toBe('art-1');
    expect(aiArtifactIdOf('s.art-1')).toBe('art-1');
    for (const [kind, id] of [['transcript', 't01.a'], ['transcript', 't.a'], ['transcript', 't1'], ['transcript', 'p1.a'], ['summary', 's.'], ['summary', 'x.a'], ['proposal', 's.a'], ['thread', 't1.a'], ['embedding', 's.a']] as const) {
      expect(passageAnchor(kind, id), `${kind} ${id}`).toBeNull();
    }
    expect(passageWhereLabel('transcript', 't125.a')).toBe('a transcript, at 2:05');
    expect(passageWhereLabel('summary', 's.a')).toBe('a summary');
    expect(REPLICA_PASSAGE_KINDS).toEqual(['ocr', 'annotation', 'transcript', 'summary']);
  });
});

describe('transcript passage moments (Milestone 1030)', () => {
  it('reads the optional end second and gives the moment in milliseconds', () => {
    expect(passageAnchor('transcript', 't65-98.art-1')).toEqual({ kind: 'transcript', page: 0, annotationId: null, startSeconds: 65, endSeconds: 98 });
    expect(transcriptMoment('transcript', 't65-98.art-1')).toEqual({ startMs: 65_000, endMs: 98_000 });
    expect(transcriptMoment('transcript', 't65.art-1')).toEqual({ startMs: 65_000, endMs: null });
    expect(aiArtifactIdOf('t65-98.art-1')).toBe('art-1');
    expect(passageWhereLabel('transcript', 't65-98.a')).toBe('a transcript, at 1:05');
  });
  it('refuses an end before the start, a leading zero and a non-transcript kind', () => {
    for (const id of ['t65-64.a', 't65-064.a', 't65-.a', 't-5.a', 't65-98-1.a']) expect(passageAnchor('transcript', id), id).toBeNull();
    expect(transcriptMoment('ocr', 't65-98.a')).toBeNull();
    expect(transcriptMoment('summary', 's.a')).toBeNull();
    expect(transcriptMoment('transcript', 'junk')).toBeNull();
  });
});

describe('bounding the fed passages', () => {
  it('keeps whole passages in order up to the passage count and says it truncated', () => {
    const many = Array.from({ length: REPLICA_PASSAGE_LIMITS.maxPassages + 5 }, (_, i) => passage(`t${i}`));
    const out = boundReplicaPassages(many);
    expect(out.passages).toHaveLength(REPLICA_PASSAGE_LIMITS.maxPassages);
    expect(out.truncated).toBe(true);
    expect(out.passages[0]!.text).toBe('t0');
  });

  it('stops before the passage that would pass the character ceiling', () => {
    const big = 'x'.repeat(REPLICA_PASSAGE_LIMITS.maxPassageChars);
    const n = Math.floor(REPLICA_PASSAGE_LIMITS.maxChars / big.length);
    const out = boundReplicaPassages(Array.from({ length: n + 3 }, () => passage(big)));
    expect(out.passages).toHaveLength(n);
    expect(out.truncated).toBe(true);
  });

  it('drops a malformed passage (unknown kind, empty or oversized text, long ID) without stopping', () => {
    const out = boundReplicaPassages([
      { ...passage('a'), kind: 'snapshot' as never }, passage(''), passage('y'.repeat(REPLICA_PASSAGE_LIMITS.maxPassageChars + 1)), passage('ok', 'p'.repeat(65)), passage('fine'),
    ]);
    expect(out.passages.map((p) => p.text)).toEqual(['fine']);
    expect(out.truncated).toBe(true);
    expect(boundReplicaPassages([passage('one')])).toEqual({ passages: [passage('one')], truncated: false });
  });
});

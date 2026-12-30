import { describe, expect, it } from 'vitest';
import { COMMENT_ANCHOR_LIMITS, parseCommentAnchor } from './anchors.js';

const quad = [0, 0, 1, 0, 0, 1, 1, 1];

describe('parseCommentAnchor', () => {
  it('reads each kind, keeping only the known fields and the PDF quote apart', () => {
    for (const anchor of [
      { kind: 'item' }, { kind: 'text', from: 'AAEC', to: 'AwQ=' }, { kind: 'ink', blockId: 'b1', rect: { x: -1, y: 2, width: 0, height: 4 } },
      { kind: 'canvas', elementId: 'el_1' }, { kind: 'canvas', point: { x: 1.5, y: -2 } },
    ]) expect(parseCommentAnchor(anchor)).toEqual({ anchor, quote: '' });
    expect(parseCommentAnchor({ kind: 'pdf', attachmentId: 'a', page: 0, quads: [quad], quote: 'words' }))
      .toEqual({ anchor: { kind: 'pdf', attachmentId: 'a', page: 0, quads: [quad] }, quote: 'words' });
  });

  it('refuses anything else, unknown fields and values past the bounds', () => {
    const pdf = { kind: 'pdf', attachmentId: 'a', page: 0, quads: [quad] };
    for (const bad of [
      null, [], 'item', { kind: 'page' }, { kind: 'item', quote: 'x' }, { kind: 'text', from: 'AAAA' }, { kind: 'text', from: '', to: 'AAAA' }, { kind: 'text', from: 'a'.repeat(257), to: 'AAAA' },
      { kind: 'text', from: 'AAAA', to: 'AAAA', quote: 'x' }, { ...pdf, page: -1 }, { ...pdf, page: COMMENT_ANCHOR_LIMITS.maxPageIndex + 1 }, { ...pdf, quads: [] }, { ...pdf, quads: [quad.slice(1)] },
      { ...pdf, quads: Array.from({ length: 65 }, () => quad) }, { ...pdf, quads: [[...quad.slice(1), Number.NaN]] }, { ...pdf, quote: 'x'.repeat(2001) }, { ...pdf, attachmentId: 'a/b' },
      { kind: 'ink', blockId: 'b', rect: { x: 0, y: 0, width: -1, height: 0 } }, { kind: 'ink', blockId: 'b', rect: { x: 0, y: 0, width: 1 } }, { kind: 'canvas' }, { kind: 'canvas', elementId: 'a', point: { x: 0, y: 0 } },
      { kind: 'canvas', point: { x: Number.POSITIVE_INFINITY, y: 0 } },
    ]) expect(parseCommentAnchor(bad), JSON.stringify(bad)).toBeNull();
  });
});

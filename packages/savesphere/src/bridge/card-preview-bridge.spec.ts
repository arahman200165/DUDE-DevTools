import { describe, expect, it } from 'vitest';
import { BRIDGE_CARD_LIMITS, BRIDGE_CARD_STATES, BRIDGE_PROTOCOL_VERSION, encodeToEditor, encodeToNative, parseToEditor, parseToNative, type ToEditorMessage, type ToNativeMessage } from './bridge.js';

/** Milestone 993: the card preview pair. `card-preview-request` goes to native (by item ID), `card-preview-response` comes back with bounded content only. */
const frame = (message: Record<string, unknown>): string => JSON.stringify({ v: BRIDGE_PROTOCOL_VERSION, ...message });
const SHA = 'b'.repeat(64);
const request = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ type: 'card-preview-request', requestId: 'r1', itemId: 'item-1', ...over });
const response = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ type: 'card-preview-response', requestId: 'r1', itemId: 'item-1', state: 'ready', title: 'Plan', itemType: 'note', tags: ['a'], text: 'Hello', ...over });

describe('card preview bridge messages (Milestone 993, PD-234)', () => {
  it('keeps protocol 2 (the pair is additive) and has no vault state on the wire', () => {
    expect(BRIDGE_PROTOCOL_VERSION).toBe(2);
    expect(BRIDGE_CARD_STATES).toEqual(['ready', 'trashed', 'tombstone', 'unavailable']);
    expect(parseToEditor(frame(response({ state: 'vault-locked' }))).ok).toBe(false);
    expect(parseToEditor(frame(response({ state: 'loading' }))).ok).toBe(false);
  });

  it('round-trips through the encoders and goes one way only', () => {
    const asked = encodeToNative(request() as unknown as ToNativeMessage);
    expect(asked.ok).toBe(true);
    const answered = encodeToEditor(response() as unknown as ToEditorMessage);
    expect(answered.ok).toBe(true);
    if (answered.ok) expect(parseToEditor(answered.frame)).toEqual({ ok: true, message: response() });
    expect(parseToEditor(frame(request())).ok).toBe(false);
    expect(parseToNative(frame(response())).ok).toBe(false);
  });

  it('accepts a request only with an id pair and nothing else', () => {
    expect(parseToNative(frame(request())).ok).toBe(true);
    for (const bad of [request({ itemId: '' }), request({ itemId: 'x'.repeat(129) }), request({ requestId: 7 }), request({ extra: 1 }), request({ vault: true }), request({ itemId: undefined })]) {
      expect(parseToNative(frame(bad)).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it('accepts a ready answer with text, or with a thumbnail, never both', () => {
    expect(parseToEditor(frame(response())).ok).toBe(true);
    expect(parseToEditor(frame(response({ text: undefined, thumbKind: 'image', thumbSha256: SHA, itemType: 'file' }))).ok).toBe(true);
    expect(parseToEditor(frame(response({ text: undefined, thumbKind: 'pdf-page', thumbSha256: SHA, itemType: 'file' }))).ok).toBe(true);
    expect(parseToEditor(frame(response({ thumbKind: 'image', thumbSha256: SHA }))).ok).toBe(false);
    expect(parseToEditor(frame(response({ text: undefined, thumbKind: 'image' }))).ok).toBe(false);
    expect(parseToEditor(frame(response({ text: undefined, thumbSha256: SHA }))).ok).toBe(false);
    expect(parseToEditor(frame(response({ text: undefined, thumbKind: 'image', thumbSha256: 'B'.repeat(64) }))).ok).toBe(false);
    expect(parseToEditor(frame(response({ text: undefined, thumbKind: 'svg', thumbSha256: SHA }))).ok).toBe(false);
  });

  it('a trashed answer carries the words but no body or thumbnail; a tombstone and an unavailable answer carry nothing', () => {
    expect(parseToEditor(frame(response({ state: 'trashed', text: undefined }))).ok).toBe(true);
    expect(parseToEditor(frame(response({ state: 'trashed' }))).ok).toBe(false);
    for (const state of ['tombstone', 'unavailable']) {
      expect(parseToEditor(frame({ type: 'card-preview-response', requestId: 'r1', itemId: 'i', state })).ok, state).toBe(true);
      expect(parseToEditor(frame(response({ state, text: undefined, tags: undefined }))).ok, `${state} with a title`).toBe(false);
      expect(parseToEditor(frame({ type: 'card-preview-response', requestId: 'r1', itemId: 'i', state, text: 'secret' })).ok, `${state} with text`).toBe(false);
    }
  });

  it('holds the bounds exactly: title 200, three tags of 64, text 300', () => {
    const L = BRIDGE_CARD_LIMITS;
    expect(parseToEditor(frame(response({ title: 'x'.repeat(L.titleChars) }))).ok).toBe(true);
    expect(parseToEditor(frame(response({ title: 'x'.repeat(L.titleChars + 1) }))).ok).toBe(false);
    expect(parseToEditor(frame(response({ tags: ['a', 'b', 'c'] }))).ok).toBe(true);
    expect(parseToEditor(frame(response({ tags: ['a', 'b', 'c', 'd'] }))).ok).toBe(false);
    expect(parseToEditor(frame(response({ tags: ['t'.repeat(L.tagChars)] }))).ok).toBe(true);
    expect(parseToEditor(frame(response({ tags: ['t'.repeat(L.tagChars + 1)] }))).ok).toBe(false);
    expect(parseToEditor(frame(response({ tags: [''] }))).ok).toBe(false);
    expect(parseToEditor(frame(response({ tags: [1] }))).ok).toBe(false);
    expect(parseToEditor(frame(response({ text: 'x'.repeat(L.textChars) }))).ok).toBe(true);
    expect(parseToEditor(frame(response({ text: 'x'.repeat(L.textChars + 1) }))).ok).toBe(false);
  });

  it('refuses an unknown item type, a missing title or type on a ready answer, and undeclared fields (a document or a vault flag)', () => {
    expect(parseToEditor(frame(response({ itemType: 'credential' }))).ok).toBe(false);
    expect(parseToEditor(frame(response({ itemType: 'secure-note' }))).ok).toBe(false);
    expect(parseToEditor(frame(response({ title: undefined }))).ok).toBe(false);
    expect(parseToEditor(frame(response({ itemType: undefined }))).ok).toBe(false);
    expect(parseToEditor(frame(response({ stateBase64: 'AAAA' }))).ok).toBe(false);
    expect(parseToEditor(frame(response({ vault: true }))).ok).toBe(false);
    expect(parseToEditor(frame(response({ passages: [] }))).ok).toBe(false);
  });
});

import { describe, expect, it, vi } from 'vitest';
import { CardPreviewCache } from '@dude-devtools/savesphere-canvas';
import { createBridgeCardPreviewSource, previewFromResponse, type CardPreviewRequestMessage, type CardPreviewResponseMessage } from './canvas-card-preview.js';

const SHA = 'e'.repeat(64);
const ready = (requestId: string, over: Partial<CardPreviewResponseMessage> = {}): CardPreviewResponseMessage => ({ type: 'card-preview-response', requestId, itemId: 'n1', state: 'ready', title: 'Plan', itemType: 'note', tags: ['a'], text: 'Hello', ...over });

function setup(timeoutMs = 1000) {
  const sent: CardPreviewRequestMessage[] = [];
  let sendResult = true;
  const timers: Array<{ fn: () => void; ms: number; done: boolean }> = [];
  const source = createBridgeCardPreviewSource({
    send: (m) => { sent.push(m); return sendResult; },
    timeoutMs,
    newId: (() => { let n = 0; return () => `r${++n}`; })(),
    setTimeout: (fn, ms) => { const t = { fn, ms, done: false }; timers.push(t); return t; },
    clearTimeout: (h) => { (h as { done: boolean }).done = true; },
  });
  return { source, sent, timers, setSend: (v: boolean) => { sendResult = v; } };
}

describe('card previews over the bridge (Milestone 993, PD-234)', () => {
  it('sends one request by item id and rebuilds the answer as an ordinary preview', async () => {
    const { source, sent } = setup();
    const pending = source.get('n1');
    expect(sent).toEqual([{ type: 'card-preview-request', requestId: 'r1', itemId: 'n1' }]);
    source.receive(ready('r1'));
    expect(await pending).toEqual({ itemId: 'n1', state: 'ready', title: 'Plan', type: 'note', tags: ['a'], text: 'Hello' });
  });

  it('rebuilds a thumbnail reference and the other states', () => {
    expect(previewFromResponse(ready('r', { text: undefined, thumbKind: 'image', thumbSha256: SHA, itemType: 'file' })).thumb).toEqual({ kind: 'image', sha256: SHA });
    expect(previewFromResponse(ready('r', { text: undefined, thumbKind: 'pdf-page', thumbSha256: SHA, itemType: 'file' })).thumb).toEqual({ kind: 'pdf-page', sha256: SHA, page: 0 });
    expect(previewFromResponse(ready('r', { state: 'trashed', text: undefined }))).toMatchObject({ state: 'trashed', title: 'Plan' });
    expect(previewFromResponse({ type: 'card-preview-response', requestId: 'r', itemId: 'n1', state: 'tombstone' })).toMatchObject({ state: 'tombstone', title: '', tags: [] });
    expect(previewFromResponse({ type: 'card-preview-response', requestId: 'r', itemId: 'n1', state: 'unavailable' }).state).toBe('unavailable');
  });

  it('an answer for another item than the one asked is never taken', async () => {
    const { source } = setup();
    const pending = source.get('n1');
    source.receive(ready('r1', { itemId: 'other', title: 'Someone else' }));
    const preview = await pending;
    expect(preview.state).toBe('unavailable');
    expect(preview.title).toBe('');
  });

  it('a request that cannot be sent, that throws, that is aborted or that times out ends unavailable, never hangs', async () => {
    const a = setup();
    a.setSend(false);
    expect((await a.source.get('n1')).state).toBe('unavailable');
    const throwing = createBridgeCardPreviewSource({ send: () => { throw new Error('webview gone'); } });
    expect((await throwing.get('n1')).state).toBe('unavailable');
    const b = setup();
    const controller = new AbortController();
    const pending = b.source.get('n1', controller.signal);
    controller.abort();
    expect((await pending).state).toBe('unavailable');
    const c = setup(500);
    const waiting = c.source.get('n1');
    expect(c.timers[0]!.ms).toBe(500);
    c.timers[0]!.fn();
    expect((await waiting).state).toBe('unavailable');
    const already = new AbortController();
    already.abort();
    expect((await setup().source.get('n1', already.signal)).state).toBe('unavailable');
  });

  it('an unasked response (native says the item changed) calls the subscribers of that item only', () => {
    const { source } = setup();
    const a = vi.fn();
    const b = vi.fn();
    const stop = source.subscribe('n1', a);
    source.subscribe('n2', b);
    source.receive(ready('push-1'));
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
    stop();
    source.receive(ready('push-2'));
    expect(a).toHaveBeenCalledTimes(1);
  });

  it('dispose ends every waiting read and refuses more', async () => {
    const { source, sent } = setup();
    const pending = source.get('n1');
    source.dispose();
    expect((await pending).state).toBe('unavailable');
    expect((await source.get('n1')).state).toBe('unavailable');
    expect(sent).toHaveLength(1);
  });

  it('through the cache: a vault card is never requested, and an oversized answer is bounded by the cache', async () => {
    const { source, sent } = setup();
    const cache = new CardPreviewCache(source);
    expect(cache.peekCard({ kind: 'card', data: { item: 'v1', vault: true } })).toMatchObject({ state: 'vault-locked', title: 'Vault item' });
    await Promise.resolve();
    expect(sent).toEqual([]);
    cache.peek('n1');
    await Promise.resolve();
    source.receive(ready('r1', { title: 'x'.repeat(5000), text: 'y'.repeat(5000) }));
    await new Promise((r) => setTimeout(r, 0));
    const shown = cache.peek('n1');
    expect(shown.title.length).toBeLessThanOrEqual(200);
    expect((shown.text ?? '').length).toBeLessThanOrEqual(300);
    cache.dispose();
  });
});

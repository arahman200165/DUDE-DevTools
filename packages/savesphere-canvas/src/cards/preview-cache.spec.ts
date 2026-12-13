import { describe, expect, it, vi } from 'vitest';
import { cardData, type CardPreview, type CardPreviewSource } from './card-model.js';
import { CARD_CACHE_DEFAULT_SIZE, CardPreviewCache } from './preview-cache.js';

const ready = (id: string, title = `Title ${id}`): CardPreview => ({ itemId: id, state: 'ready', title, type: 'note', tags: [] });
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

interface FakeSource extends CardPreviewSource {
  answers: Map<string, CardPreview | Error>;
  gets: string[];
  subs: Map<string, Set<() => void>>;
  holds: Map<string, () => void>;
  change(id: string): void;
  hold(id: string): void;
  aborted: string[];
}

function fakeSource(): FakeSource {
  const s: FakeSource = {
    answers: new Map(), gets: [], subs: new Map(), holds: new Map(), aborted: [],
    async get(id, signal) {
      s.gets.push(id);
      signal?.addEventListener('abort', () => s.aborted.push(id));
      const gate = s.holds.get(id);
      if (gate !== undefined) await new Promise<void>((r) => s.holds.set(id, r));
      const a = s.answers.get(id) ?? ready(id);
      if (a instanceof Error) throw a;
      return a;
    },
    subscribe(id, cb) {
      const set = s.subs.get(id) ?? new Set();
      set.add(cb);
      s.subs.set(id, set);
      return () => set.delete(cb);
    },
    change(id) { for (const cb of [...(s.subs.get(id) ?? [])]) cb(); },
    hold(id) { s.holds.set(id, () => undefined); },
  };
  return s;
}

describe('CardPreviewCache', () => {
  it('answers loading at once, then the bounded preview, and tells listeners', async () => {
    const src = fakeSource();
    const cache = new CardPreviewCache(src);
    const heard: string[] = [];
    cache.onChange((id) => heard.push(id));
    expect(cache.peek('a').state).toBe('loading');
    await tick();
    expect(cache.peek('a')).toMatchObject({ state: 'ready', title: 'Title a' });
    expect(heard).toEqual(['a']);
    expect(src.gets).toEqual(['a']);
  });

  it('reads an item once however often it is asked', async () => {
    const src = fakeSource();
    const cache = new CardPreviewCache(src);
    for (let i = 0; i < 5; i++) cache.peek('a');
    await tick();
    for (let i = 0; i < 5; i++) cache.peek('a');
    expect(src.gets).toEqual(['a']);
  });

  it('is a least-recently-used cache of 500 by default and closes the subscription of an evicted item', async () => {
    expect(CARD_CACHE_DEFAULT_SIZE).toBe(500);
    const src = fakeSource();
    const cache = new CardPreviewCache(src, { size: 3 });
    for (const id of ['a', 'b', 'c']) cache.peek(id);
    await tick();
    cache.peek('a'); // a is now the most recent
    cache.peek('d'); // evicts b
    expect(cache.keys()).toEqual(['c', 'a', 'd']);
    expect(src.subs.get('b')!.size).toBe(0);
    expect(src.subs.get('a')!.size).toBe(1);
    expect(cache.count).toBe(3);
  });

  it('holds 500 and evicts the 501st', async () => {
    const src = fakeSource();
    const cache = new CardPreviewCache(src, { concurrency: 50 });
    for (let i = 0; i < 501; i++) cache.peek(`i${i}`);
    expect(cache.count).toBe(500);
    expect(cache.has('i0')).toBe(false);
    expect(cache.has('i500')).toBe(true);
    cache.dispose();
  });

  it('invalidates on a change notification: keeps showing the held preview, reads again, and drops a stale answer', async () => {
    const src = fakeSource();
    const cache = new CardPreviewCache(src);
    cache.peek('a');
    await tick();
    src.answers.set('a', ready('a', 'Renamed'));
    src.change('a');
    expect(cache.peek('a').title).toBe('Title a');
    await tick();
    expect(cache.peek('a').title).toBe('Renamed');
    expect(src.gets).toEqual(['a', 'a']);

    // two overlapping reads: the older answer never replaces the newer
    const slow = fakeSource();
    const c2 = new CardPreviewCache(slow);
    const answers: Array<() => void> = [];
    slow.get = vi.fn((id: string) => new Promise<CardPreview>((resolve) => { answers.push(() => resolve(ready(id, `v${answers.length}`))); }));
    c2.peek('a');
    await tick();
    slow.change('a');
    await tick();
    expect(answers).toHaveLength(2);
    answers[1]!();
    await tick();
    answers[0]!();
    await tick();
    expect(c2.peek('a').title).toBe('v2');
  });

  it('turns a throwing or malformed source into unavailable, never throws', async () => {
    const src = fakeSource();
    src.answers.set('boom', new Error('network down'));
    src.answers.set('junk', { nonsense: true } as unknown as CardPreview);
    const cache = new CardPreviewCache(src);
    cache.peek('boom');
    cache.peek('junk');
    await tick();
    expect(cache.peek('boom').state).toBe('unavailable');
    expect(cache.peek('junk').state).toBe('unavailable');
    const throwing: CardPreviewSource = { get: () => { throw new Error('sync'); }, subscribe: () => { throw new Error('sub'); } };
    const c = new CardPreviewCache(throwing);
    expect(c.peek('x').state).toBe('unavailable');
  });

  it('keeps at most the concurrency in flight, newest request first', async () => {
    let inFlight = 0;
    let peak = 0;
    const order: string[] = [];
    const releases: Array<() => void> = [];
    const src: CardPreviewSource = {
      get: (id) => new Promise((resolve) => {
        inFlight += 1; peak = Math.max(peak, inFlight); order.push(id);
        releases.push(() => { inFlight -= 1; resolve(ready(id)); });
      }),
      subscribe: () => () => undefined,
    };
    const cache = new CardPreviewCache(src, { concurrency: 2 });
    for (const id of ['a', 'b', 'c', 'd']) cache.peek(id);
    expect(order).toEqual(['a', 'b']); // the first two start at once; c and d wait
    releases.shift()!();
    await tick();
    expect(order).toEqual(['a', 'b', 'd']); // the newest waiting request goes next
    expect(peak).toBe(2);
  });

  it('never asks the source about a vault card, and answers Vault item itself', async () => {
    const src = fakeSource();
    const cache = new CardPreviewCache(src);
    const p = cache.peekCard({ kind: 'card', data: cardData('v1', true) });
    expect(p).toMatchObject({ state: 'vault-locked', title: 'Vault item', tags: [] });
    expect(p.text).toBeUndefined();
    await tick();
    expect(src.gets).toEqual([]);
    expect(cache.has('v1')).toBe(false);
    expect(cache.peekCard({ kind: 'card', data: {} }).state).toBe('unavailable');
  });

  it('strips what a source answers for an item that turns out to be a vault item', async () => {
    const src = fakeSource();
    src.answers.set('v2', { itemId: 'v2', state: 'vault-locked', title: 'Bank login', type: 'note', tags: ['x'], text: 'password' });
    const cache = new CardPreviewCache(src);
    cache.peek('v2');
    await tick();
    expect(cache.peek('v2')).toEqual({ itemId: 'v2', state: 'vault-locked', title: '', type: null, tags: [] });
  });

  it('forgets, clears and disposes without leaving subscriptions or answers behind', async () => {
    const src = fakeSource();
    const cache = new CardPreviewCache(src);
    cache.peek('a');
    cache.peek('b');
    await tick();
    cache.forget('a');
    expect(src.subs.get('a')!.size).toBe(0);
    cache.clear();
    expect(cache.count).toBe(0);
    expect(src.subs.get('b')!.size).toBe(0);
    cache.peek('c');
    cache.dispose();
    expect(cache.peek('c').state).toBe('unavailable');
    const heard = vi.fn();
    cache.onChange(heard);
    await tick();
    expect(heard).not.toHaveBeenCalled();
  });

  it('aborts the read of an item that is invalidated or forgotten', async () => {
    const src = fakeSource();
    src.hold('a');
    const cache = new CardPreviewCache(src);
    cache.peek('a');
    await tick();
    cache.forget('a');
    expect(src.aborted).toEqual(['a']);
  });
});

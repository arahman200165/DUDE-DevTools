// @vitest-environment jsdom
/**
 * Canvas cards and the vault, as a chain (32-SS4, Milestone 995, PD-138, PD-234): the cases the Hub's vault-leak suite cannot see because they happen in the client. A card to a vault item stores the ID only;
 * it renders "Vault item" and nothing else whatever the source answers; the cache never reads it; copy and paste keeps the marker and no content; no passage is derived from a card; and an item that moves into
 * the vault AFTER a card exists stops showing its title on the next change notification (the ordinary routes no longer know it, so the card reads as a deleted item, never as the vault item: the Hub gives
 * a client no way to tell the two apart, by design).
 */
import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import { canvasPassages } from '../canvas-passages.js';
import { canvasMirrorSidecar, canvasSnapshot, canvasToSvg } from '../export-svg.js';
import { parseClipboard, planPaste, serializeSelection, stringifyClipboard } from '../interaction/clipboard.js';
import { canvasCardItemIds } from '../cards/card-links.js';
import { CardPreviewCache } from '../cards/preview-cache.js';
import { cardData, CARD_WORDS, type CardPreview, type CardPreviewSource } from '../cards/card-model.js';
import { CanvasStore } from '../store.js';
import type { CanvasElement } from '../types.js';
import { bindCardCache, fillCard } from './card-dom.js';
import type { ThemeColors } from './element-painters.js';

const colors: ThemeColors = { fg: 'red', muted: 'gray', accent: 'blue', bg: 'black', surface: 'green', border: 'orange' };
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const SECRET = 'Bank login: hunter2';

/** A source that behaves like the web port: an item the ordinary routes know is `ready`; one they do not (a vault item, or deleted) is a tombstone. A hostile source ignores that and answers the secret for everything. */
function source(known: Map<string, CardPreview>, hostile = false) {
  const gets: string[] = [];
  const listeners = new Map<string, Set<() => void>>();
  const src: CardPreviewSource = {
    async get(id) {
      gets.push(id);
      if (hostile) return { itemId: id, state: 'ready', title: SECRET, type: 'note', tags: ['password'], text: SECRET };
      return known.get(id) ?? { itemId: id, state: 'tombstone', title: '', type: null, tags: [] };
    },
    subscribe(id, cb) {
      (listeners.get(id) ?? listeners.set(id, new Set()).get(id)!).add(cb);
      return () => listeners.get(id)?.delete(cb);
    },
  };
  return { src, gets, changed: (id: string) => [...(listeners.get(id) ?? [])].forEach((cb) => cb()) };
}
const ready = (id: string, title: string): CardPreview => ({ itemId: id, state: 'ready', title, type: 'note', tags: ['t'], text: `${title} body` });
const render = (el: CanvasElement, cache: CardPreviewCache, store: CanvasStore): HTMLElement => {
  const node = document.createElement('div');
  fillCard(node, el, { colors, store }, { cache, open: () => undefined });
  return node;
};

describe('a card to a vault item stores the ID only', () => {
  it('the stored element has the ID and the marker, nothing else, and nothing of it is derived into a passage, a link or a sidecar title', () => {
    const s = new CanvasStore();
    s.addMany([
      { id: 'v', kind: 'card', transform: [0, 0], w: 200, h: 100, data: cardData('vault-1', true) },
      { id: 'o', kind: 'card', transform: [0, 200], w: 200, h: 100, data: cardData('note-1') },
      { id: 'tx', kind: 'text', transform: [0, 400], w: 200, h: 40, text: 'plain words' },
    ]);
    expect(s.get('v')!.data).toEqual({ item: 'vault-1', vault: true });
    expect(JSON.stringify(s.get('v'))).not.toMatch(/title|snippet|tags|text|preview/);
    expect(canvasCardItemIds(s.doc)).toEqual(['note-1']);
    expect(canvasPassages(s.doc).map((p) => p.blockId)).toEqual(['tx']); // a card makes no passage
    const side = JSON.stringify(canvasMirrorSidecar(canvasSnapshot(s)));
    expect(side).not.toContain('vault-1');
    expect(side).toContain('"vault":true');
  });

  it('copy and paste keeps the marker and the ID, never a title; the paste in another canvas is still a vault card', () => {
    const a = new CanvasStore();
    a.addMany([{ id: 'v', kind: 'card', transform: [0, 0], w: 200, h: 100, data: cardData('vault-1', true) }]);
    const payload = serializeSelection(a, ['v']);
    expect(JSON.stringify(payload)).not.toMatch(/title|snippet|tags|preview/);
    const parsed = parseClipboard(stringifyClipboard(payload));
    expect(parsed.ok).toBe(true);
    const b = new CanvasStore();
    let n = 0;
    b.addMany(planPaste((parsed as { ok: true; payload: typeof payload }).payload, { delta: [10, 10], newId: () => `p${n++}` }));
    expect(b.get('p0')!.data).toEqual({ item: 'vault-1', vault: true });
    expect(canvasCardItemIds(b.doc)).toEqual([]);
  });
});

describe('what a vault card shows, whatever a source says', () => {
  it('a hostile source that answers the secret for every item never reaches a vault card (the DOM, its attributes and its label), and is never even asked', async () => {
    const s = new CanvasStore();
    const h = source(new Map(), true);
    const cache = new CardPreviewCache(h.src);
    const el: CanvasElement = { id: 'v', kind: 'card', z: 'a0', w: 300, h: 400, data: cardData('vault-1', true) };
    const node = render(el, cache, s);
    await tick();
    const again = render(el, cache, s);
    for (const n of [node, again]) {
      expect(n.textContent).toBe(CARD_WORDS.vault);
      expect(n.outerHTML).not.toContain('hunter2');
      expect(n.outerHTML).not.toContain('Bank');
      expect(n.outerHTML).not.toContain('vault-1');
      expect(n.querySelector('button')).toBeNull();
    }
    expect(h.gets).toEqual([]);
    expect(cache.has('vault-1')).toBe(false);
  });

  it('the SVG export of the same card never asks a resolver, and says Vault item', () => {
    const s = new CanvasStore();
    s.addMany([{ id: 'v', kind: 'card', transform: [0, 0], w: 200, h: 100, data: cardData('vault-1', true) }]);
    const asked: string[] = [];
    const svg = canvasToSvg(canvasSnapshot(s), { cardPreview: (id) => (asked.push(id), { state: 'ready', title: SECRET, type: 'note' }), cardTitle: (id) => (asked.push(id), SECRET) });
    expect(asked).toEqual([]);
    expect(svg).toContain(CARD_WORDS.vault);
    expect(svg).not.toContain('hunter2');
    expect(svg).not.toContain('vault-1');
  });
});

describe('an item that moves into the vault after a card exists', () => {
  it('its title is on the card while the item is ordinary, and gone on the next change: the card then reads as a deleted item (the ordinary routes know no such item), with no title, tag or text left in the DOM', async () => {
    const known = new Map<string, CardPreview>([['n1', ready('n1', SECRET)]]);
    const h = source(known);
    const cache = new CardPreviewCache(h.src);
    const store = new CanvasStore();
    store.addMany([{ id: 'k', kind: 'card', transform: [0, 0], w: 280, h: 200, data: cardData('n1') }]);
    const dirty: string[][] = [];
    const off = bindCardCache(store, cache, (ids) => dirty.push([...ids]));
    const el = store.get('k')!;
    cache.peek('n1');
    await tick();
    expect(render(el, cache, store).textContent).toContain(SECRET);
    // the item moves into the vault: the ordinary routes forget it, the replica or the Hub tells the client it changed
    known.delete('n1');
    h.changed('n1');
    await tick();
    expect(dirty.at(-1)).toEqual(['k']);
    cache.peek('n1');
    await tick();
    const after = render(el, cache, store);
    expect(after.textContent).toBe(CARD_WORDS.deleted);
    expect(after.outerHTML).not.toContain('hunter2');
    expect(after.outerHTML).not.toContain('Bank');
    off();
  });

  it('the same card re-made as a vault card (the marker a client sets when the card is made from an unlocked vault) reads Vault item', () => {
    const s = new CanvasStore();
    s.addMany([{ id: 'k', kind: 'card', transform: [0, 0], w: 280, h: 200, data: cardData('n1') }]);
    s.setData('k', { vault: true });
    expect(s.get('k')!.data).toEqual({ item: 'n1', vault: true });
    const cache = new CardPreviewCache(source(new Map([['n1', ready('n1', SECRET)]])).src);
    expect(render(s.get('k')!, cache, s).textContent).toBe(CARD_WORDS.vault);
    expect(canvasCardItemIds(s.doc)).toEqual([]); // and its link goes with the marker
  });

  it('a Yjs update that flips the marker on one replica reaches another: the card there reads Vault item and drops out of the link set', () => {
    const a = new CanvasStore();
    a.addMany([{ id: 'k', kind: 'card', transform: [0, 0], w: 280, h: 200, data: cardData('n1') }]);
    const b = new CanvasStore();
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
    expect(canvasCardItemIds(b.doc)).toEqual(['n1']);
    a.setData('k', { vault: true });
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
    expect(canvasCardItemIds(b.doc)).toEqual([]);
    expect(b.get('k')!.data).toEqual({ item: 'n1', vault: true });
  });
});

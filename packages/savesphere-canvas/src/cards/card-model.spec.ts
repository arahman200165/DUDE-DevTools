import { describe, expect, it } from 'vitest';
import {
  CARD_LAYOUT,
  CARD_PREVIEW_LIMITS,
  CARD_STATES,
  CARD_WORDS,
  cardAccessibleName,
  cardData,
  cardIsVault,
  cardItemId,
  cardLineBudget,
  cardLines,
  cardOffersRestore,
  cardOpensItem,
  cardSubtitle,
  cardTitleText,
  clipText,
  emptyPreview,
  legacyCardTitle,
  sanitizeCardPreview,
} from './card-model.js';

describe('the card data', () => {
  it('stores only the item ID, and the vault marker for a vault item', () => {
    expect(cardData('item-1')).toEqual({ item: 'item-1' });
    expect(cardData('v-1', true)).toEqual({ item: 'v-1', vault: true });
    expect(cardItemId({ kind: 'card', data: cardData('item-1') })).toBe('item-1');
    expect(cardIsVault({ kind: 'card', data: cardData('v-1', true) })).toBe(true);
    expect(cardIsVault({ kind: 'card', data: cardData('item-1') })).toBe(false);
  });

  it('refuses a malformed ID, a non-card and damaged data', () => {
    expect(cardItemId({ kind: 'shape', data: { item: 'x' } })).toBeUndefined();
    expect(cardItemId({ kind: 'card' })).toBeUndefined();
    expect(cardItemId({ kind: 'card', data: { item: 5 } })).toBeUndefined();
    expect(cardItemId({ kind: 'card', data: { item: '' } })).toBeUndefined();
    expect(cardItemId({ kind: 'card', data: { item: 'a b' } })).toBeUndefined();
    expect(cardItemId({ kind: 'card', data: { item: 'x'.repeat(129) } })).toBeUndefined();
    expect(cardItemId({ kind: 'card', data: new Uint8Array(3) })).toBeUndefined();
    expect(cardIsVault({ kind: 'card', data: { item: 'a', vault: 'true' } })).toBe(false);
  });

  it('reads a stored title of an older card, bounded', () => {
    expect(legacyCardTitle({ kind: 'card', data: { item: 'a', title: '  Old   title ' } })).toBe('Old title');
    expect(legacyCardTitle({ kind: 'card', data: { item: 'a', title: 'T'.repeat(500) } })).toHaveLength(CARD_PREVIEW_LIMITS.titleChars);
    expect(legacyCardTitle({ kind: 'card', data: { item: 'a' } })).toBe('');
  });
});

describe('sanitizing a preview (whatever a source returns)', () => {
  it('bounds title, tags and text', () => {
    const p = sanitizeCardPreview('i1', {
      state: 'ready', title: ` ${'T'.repeat(500)}\n`, type: 'note', tags: ['a', 'b', 'a', 'c', 'd', 5, 'x'.repeat(100)], text: `${'line\n'.repeat(200)}`,
    });
    expect(p.state).toBe('ready');
    expect(Array.from(p.title).length).toBe(CARD_PREVIEW_LIMITS.titleChars);
    expect(p.tags).toEqual(['a', 'b', 'c']);
    expect(Array.from(p.text!).length).toBeLessThanOrEqual(CARD_PREVIEW_LIMITS.textChars);
  });

  it('keeps a thumbnail reference only when well formed, and then drops the text', () => {
    const sha = 'ab'.repeat(32);
    expect(sanitizeCardPreview('i', { state: 'ready', title: 't', type: 'file', thumb: { kind: 'image', sha256: sha }, text: 'x' })).toMatchObject({ thumb: { kind: 'image', sha256: sha } });
    expect(sanitizeCardPreview('i', { state: 'ready', title: 't', type: 'file', thumb: { kind: 'image', sha256: sha }, text: 'x' }).text).toBeUndefined();
    expect(sanitizeCardPreview('i', { state: 'ready', title: 't', type: 'file', thumb: { kind: 'pdf-page', sha256: sha, page: 7 } }).thumb).toEqual({ kind: 'pdf-page', sha256: sha, page: 0 });
    const bad = sanitizeCardPreview('i', { state: 'ready', title: 't', type: 'file', thumb: { kind: 'image', sha256: 'NOPE' }, text: 'kept' });
    expect(bad.thumb).toBeUndefined();
    expect(bad.text).toBe('kept');
    expect(sanitizeCardPreview('i', { state: 'ready', title: 't', thumb: { kind: 'svg', sha256: sha } }).thumb).toBeUndefined();
  });

  it('strips every state that cannot show content, so a source can never put a vault title on a card', () => {
    for (const state of ['tombstone', 'vault-locked', 'loading', 'unavailable'] as const) {
      const p = sanitizeCardPreview('i', { state, title: 'SECRET TITLE', type: 'note', tags: ['secret'], text: 'secret text', thumb: { kind: 'image', sha256: 'ab'.repeat(32) } });
      expect(p).toEqual(emptyPreview('i', state));
    }
  });

  it('reads anything malformed as unavailable, and an own-property check blocks prototype tricks', () => {
    for (const raw of [null, undefined, 5, 'x', [], { state: 'bogus' }, { title: 't' }, { state: 7 }]) expect(sanitizeCardPreview('i', raw).state).toBe('unavailable');
    const proto = Object.create({ state: 'ready', title: 'inherited' }) as unknown;
    expect(sanitizeCardPreview('i', proto).state).toBe('unavailable');
  });

  it('knows the six states', () => {
    expect([...CARD_STATES]).toEqual(['ready', 'loading', 'tombstone', 'trashed', 'vault-locked', 'unavailable']);
  });

  it('removes control and bidi override characters', () => {
    const p = sanitizeCardPreview('i', { state: 'ready', title: 'a\u0000b‮c', type: null, text: 'x y\u0007z' });
    expect(p.title).toBe('abc');
    expect(p.text).toBe('xyz');
  });
});

describe('card lines', () => {
  const text = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n');

  it('shows more lines on a larger card, and none on a small one', () => {
    expect(cardLines(text, 40)).toEqual([]);
    const small = cardLines(text, 120);
    const large = cardLines(text, 400);
    expect(small.length).toBeGreaterThan(0);
    expect(large.length).toBeGreaterThan(small.length);
    expect(large.slice(0, small.length)).toEqual(small);
    expect(cardLines(text, 100000).length).toBeLessThanOrEqual(CARD_LAYOUT.maxLines);
  });

  it('gives a tag row its room', () => {
    expect(cardLineBudget(200, true)).toBeLessThan(cardLineBudget(200, false));
    expect(cardLineBudget(200, false) - cardLineBudget(200, true)).toBeLessThanOrEqual(2);
  });

  it('is the budget formula exactly', () => {
    expect(cardLineBudget(160)).toBe(Math.floor((160 - 20 - 22) / 16));
    expect(cardLineBudget(0)).toBe(0);
    expect(cardLineBudget(Number.NaN)).toBe(0);
    expect(cardLineBudget(-5)).toBe(0);
  });

  it('is empty without text and is bounded by the 300 character preview', () => {
    expect(cardLines(undefined, 400)).toEqual([]);
    expect(cardLines('', 400)).toEqual([]);
    expect(cardLines('x'.repeat(5000), 400).join('').length).toBeLessThanOrEqual(CARD_PREVIEW_LIMITS.textChars);
    expect(clipText('a\n\n\n b \n')).toBe('a\nb');
  });
});

describe('what a card says in each state', () => {
  it('uses the words of the plan', () => {
    expect(cardTitleText({ state: 'vault-locked', title: 'ignored' })).toBe('Vault item');
    expect(cardTitleText({ state: 'tombstone', title: 'ignored' })).toBe('Item deleted');
    expect(cardTitleText({ state: 'trashed', title: 'Old plan' })).toBe('Item deleted');
    expect(cardSubtitle({ state: 'trashed', title: 'Old plan' })).toBe('Old plan');
    expect(cardSubtitle({ state: 'ready', title: 'Old plan' })).toBe('');
    expect(cardTitleText({ state: 'ready', title: '' })).toBe(CARD_WORDS.untitled);
    expect(cardTitleText({ state: 'unavailable', title: '' })).toBe('Item unavailable');
    expect(cardAccessibleName({ state: 'ready', title: 'Plan', type: 'note' })).toBe('Note: Plan');
    expect(cardAccessibleName({ state: 'trashed', title: 'Plan', type: 'note' })).toBe('Item deleted: Plan');
    expect(cardAccessibleName({ state: 'vault-locked', title: '', type: null })).toBe('Vault item');
  });

  it('opens only an existing item; offers Restore only from the trash', () => {
    for (const s of CARD_STATES) expect(cardOpensItem(s)).toBe(s === 'ready');
    for (const s of CARD_STATES) expect(cardOffersRestore(s)).toBe(s === 'trashed');
  });
});

import { describe, expect, it } from 'vitest';
import { TAGS_PER_ITEM_MAX, TAG_NAME_MAX_LENGTH, TITLE_MAX_LENGTH } from './limits.js';
import { ITEM_BASE_KINDS, ITEM_TYPES, LINK_KINDS, NOTE_LIKE_ITEM_TYPES, SYSTEM_LINK_KINDS, VAULT_ITEM_TYPES, isItemBaseKind, isItemType, isValidCollectionName, isLinkKind, isNoteLikeItemType, isVaultItemType, normalizeTagName, validateItemMeta, type ItemMeta } from './item.js';

const COLLECTION = '01890000-0000-7000-8000-000000000001';
const meta = (patch: Partial<ItemMeta> = {}): ItemMeta => ({ type: 'note', title: 'T', pinned: false, archived: false, needsReview: false, trashedAt: null, collectionIds: [], tags: [], ...patch });

describe('item types', () => {
  it('are the nine base kinds (PD-182 added bookmark, PD-218 canvas, PD-243 task, journal, flashcard, person and event), with three vault-only types', () => {
    expect([...ITEM_TYPES]).toEqual(['note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event', 'secure-note', 'credential', 'id-record']);
    expect([...ITEM_BASE_KINDS]).toEqual(ITEM_TYPES.filter((type) => !isVaultItemType(type)));
    expect([...NOTE_LIKE_ITEM_TYPES]).toEqual(['note', 'task', 'journal', 'flashcard', 'person', 'event']);
    expect(isItemBaseKind('task')).toBe(true);
    expect(isItemBaseKind('credential')).toBe(false);
    expect(isNoteLikeItemType('flashcard')).toBe(true);
    expect(isNoteLikeItemType('bookmark')).toBe(false);
    expect(isItemType('event')).toBe(true);
    expect(isVaultItemType('event')).toBe(false);
    expect(isItemType('canvas')).toBe(true);
    expect(isVaultItemType('canvas')).toBe(false);
    expect([...VAULT_ITEM_TYPES]).toEqual(['secure-note', 'credential', 'id-record']);
    expect(isItemType('note')).toBe(true);
    expect(isItemType('bookmark')).toBe(true);
    expect(isItemType('folder')).toBe(false);
    expect(isVaultItemType('bookmark')).toBe(false);
    expect(isVaultItemType('credential')).toBe(true);
    expect(isVaultItemType('note')).toBe(false);
  });

  it('keep a closed link-kind set that includes conflict-of', () => {
    expect([...LINK_KINDS]).toEqual(['wikilink', 'related', 'source', 'conflict-of', 'derived-from', 'property']);
    expect(isLinkKind('conflict-of')).toBe(true);
    expect(isLinkKind('property')).toBe(true);
    expect(SYSTEM_LINK_KINDS).toContain('property'); // a relation property writes it, never the owner directly
    expect(isLinkKind('embeds')).toBe(false);
  });
});

describe('normalizeTagName', () => {
  it('trims, lowercases, collapses whitespace and drops one leading #', () => {
    expect(normalizeTagName('  #Reading   List ')).toBe('reading list');
    expect(normalizeTagName('Café')).toBe('café');
  });

  it('rejects empty, too long and comma or control names', () => {
    expect(normalizeTagName('  #  ')).toBeNull();
    expect(normalizeTagName('a'.repeat(TAG_NAME_MAX_LENGTH + 1))).toBeNull();
    expect(normalizeTagName('a,b')).toBeNull();
    expect(normalizeTagName('a\u0001b')).toBeNull();
    expect(normalizeTagName('a\nb')).toBe('a b');
  });
});

describe('validateItemMeta', () => {
  it('accepts a normal record', () => {
    expect(validateItemMeta(meta({ tags: ['a'], collectionIds: [COLLECTION] }))).toEqual([]);
  });

  it('names the fields that break a limit', () => {
    const tags = Array.from({ length: TAGS_PER_ITEM_MAX + 1 }, (_, i) => 't' + i);
    expect(validateItemMeta(meta({ title: 'x'.repeat(TITLE_MAX_LENGTH + 1), tags, collectionIds: ['not-an-id'] }))).toEqual(['title', 'tags', 'collectionIds']);
    expect(validateItemMeta(meta({ tags: ['Upper'] }))).toEqual(['tags']);
  });
});

describe('collection names', () => {
  it('refuse a blank name and a NUL (SQLite stops measuring at a NUL, so such a name reached the table check as a raw database error: found by the Milestone 1034 apply fuzz)', () => {
    expect([isValidCollectionName('Recipes'), isValidCollectionName('  a  ')]).toEqual([true, true]);
    expect([isValidCollectionName(''), isValidCollectionName('   '), isValidCollectionName('\u0000'), isValidCollectionName('\u0000\u0001x'), isValidCollectionName('a\u0000b'), isValidCollectionName(7)]).toEqual([false, false, false, false, false, false]);
  });
});

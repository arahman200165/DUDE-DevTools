import { describe, expect, it } from 'vitest';
import { PALETTE_SEARCH_LIMIT, paletteEntries } from './searches-palette-model';
import { searchEntries } from './searches-model';
import { savedSearch } from './testing/searches-fixtures';

const entries = searchEntries(
  [savedSearch('a', { name: 'Weekly review', position: 0 }), savedSearch('b', { name: 'Reading list', position: 1, smartCollectionOf: 'c1' }), savedSearch('c', { name: 'Weekly goals', position: 2 })],
  (id) => (id === 'c1' ? 'Reading queue' : null),
);

describe('palette entries for saved searches and smart collections', () => {
  it('matches every typed word against the name, case folded, in the owner order', () => {
    expect(paletteEntries(entries, 'weekly').map((e) => e.id)).toEqual(['savesphere:search:a', 'savesphere:search:c']);
    expect(paletteEntries(entries, 'WEEKLY rev').map((e) => e.id)).toEqual(['savesphere:search:a']);
    expect(paletteEntries(entries, 'nothing like it')).toEqual([]);
    expect(paletteEntries(entries, '   ')).toEqual([]);
  });

  it('says smart in the title and opens the collection members; a saved search says it re-runs', () => {
    const smart = paletteEntries(entries, 'reading')[0]!;
    expect(smart.title).toBe('Smart collection: Reading queue');
    expect(smart.target).toEqual({ kind: 'smart', collectionId: 'c1' });
    // the search's own name matches too
    expect(paletteEntries(entries, 'reading list')[0]!.id).toBe('savesphere:smart:c1');
    const saved = paletteEntries(entries, 'weekly review')[0]!;
    expect(saved.title).toBe('Saved search: Weekly review');
    expect(saved.target).toEqual({ kind: 'saved', id: 'a' });
    expect(saved.description).toContain('again');
  });

  it('lists at most five', () => {
    const many = searchEntries(Array.from({ length: 9 }, (_, i) => savedSearch(`s${i}`, { name: `Alpha ${i}`, position: i })), () => null);
    expect(paletteEntries(many, 'alpha')).toHaveLength(PALETTE_SEARCH_LIMIT);
  });
});

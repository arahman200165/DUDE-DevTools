import type { SearchEntry } from './searches-model';

/** How many saved searches and smart collections the palette lists for one typed text (the rail lists them all). */
export const PALETTE_SEARCH_LIMIT = 5;

export interface SearchPaletteEntry {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly keywords: readonly string[];
  readonly target: { readonly kind: 'saved'; readonly id: string } | { readonly kind: 'smart'; readonly collectionId: string };
}

const fold = (text: string): string => text.toLocaleLowerCase('en-US');

/**
 * The saved searches and smart collections whose name contains every word of the typed text (case folded), in the owner's order, at most `PALETTE_SEARCH_LIMIT`. A smart collection says so in its title and
 * description (not by icon alone); a saved search says it re-runs when opened. Pure: the entries come from the store, never from the Hub here.
 */
export function paletteEntries(entries: readonly SearchEntry[], query: string): SearchPaletteEntry[] {
  const words = fold(query).split(/\s+/).filter((word) => word !== '');
  if (words.length === 0) return [];
  const out: SearchPaletteEntry[] = [];
  for (const entry of entries) {
    const name = fold(entry.label);
    const alt = fold(entry.search.name);
    if (!words.every((word) => name.includes(word) || alt.includes(word))) continue;
    out.push(
      entry.smart
        ? {
            id: `savesphere:smart:${entry.search.smartCollectionOf as string}`,
            title: `Smart collection: ${entry.label}`,
            description: 'Opens the members of this smart collection (read-only)',
            keywords: ['smart', 'collection', 'saved', 'search', 'savesphere'],
            target: { kind: 'smart', collectionId: entry.search.smartCollectionOf as string },
          }
        : {
            id: `savesphere:search:${entry.search.id}`,
            title: `Saved search: ${entry.label}`,
            description: 'Runs this saved search again',
            keywords: ['saved', 'search', 'query', 'savesphere'],
            target: { kind: 'saved', id: entry.search.id },
          },
    );
    if (out.length >= PALETTE_SEARCH_LIMIT) break;
  }
  return out;
}


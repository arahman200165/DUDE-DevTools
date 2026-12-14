import { Injector } from '@angular/core';
import { Router } from '@angular/router';
import type { PaletteCommand } from '../../../shared/models/command-source.model';
import { paletteEntries } from './searches-palette-model';
import { SaveSphereSearchesStore } from './searches.store';

/** How long a list read for the palette stays fresh: typing in the palette must not ask the Hub for the list on every pause. */
export const PALETTE_LIST_TTL_MS = 30_000;

let lastRead = 0;

/**
 * The lazy half of the palette's saved-search entries (32-SS5, Milestone 1013; PD-246). The eager `SaveSphereSearchesCommandSource` (in `core/savesphere/`) imports this module only when the owner has typed a
 * searchable text and `SAVESPHERE.available` is true, so none of this is in the initial bundle and nothing is read on startup. The list is read through the store (at most once per 30 seconds); a Hub that does not
 * answer, or a host with no saved searches, yields no entries and no error (the palette treats an optional extra as optional). Choosing an entry opens the saved search (it re-runs) or the smart collection's members
 * on the library page.
 */
export async function savedSearchCommands(injector: Injector, query: string, signal: AbortSignal): Promise<readonly PaletteCommand[]> {
  const store = injector.get(SaveSphereSearchesStore);
  if (!store.available) return [];
  const now = Date.now();
  if (store.status() === 'idle' || store.status() === 'error' || now - lastRead > PALETTE_LIST_TTL_MS) {
    lastRead = now;
    await store.load({ silent: true });
  }
  if (signal.aborted || store.status() !== 'loaded') return [];
  const router = injector.get(Router);
  return paletteEntries(store.entries(), query).map((entry): PaletteCommand => ({
    id: entry.id,
    kind: 'savesphere',
    title: entry.title,
    description: entry.description,
    keywords: entry.keywords,
    execute: async () => {
      store.open(entry.target);
      await router.navigate(['/savesphere']);
    },
  }));
}

/** For specs: forget when the list was last read. */
export const resetPaletteListClock = (): void => {
  lastRead = 0;
};

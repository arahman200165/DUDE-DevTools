import { Injectable, Provider, inject, Injector } from '@angular/core';
import { COMMAND_SOURCE, CommandSource, PaletteCommand } from '../../shared/models/command-source.model';
import { normalizeSearchQuery } from './savesphere-search';
import { SAVESPHERE } from './savesphere.token';

/**
 * Command Palette source for saved searches and smart collections (32-SS5, Milestone 1013, PD-246): the second asynchronous provider of the palette. It has no static commands and reads nothing on startup. Only
 * when the owner has typed a searchable text AND `SAVESPHERE.available` is true does it import the lazy module under `shell/savesphere/searches/` (the store, the matching and the open action) and ask it for the
 * entries whose name matches. A Hub that does not answer, or a lazy chunk that will not load, contributes nothing and no error (a rejection counts as no results in the palette). Keeping the code lazy keeps the
 * initial bundle at the size of this one small class (PD-262).
 */
@Injectable()
export class SaveSphereSearchesCommandSource implements CommandSource {
  private readonly port = inject(SAVESPHERE);
  private readonly injector = inject(Injector);

  commands(): readonly PaletteCommand[] {
    return [];
  }

  async searchCommands(query: string, signal: AbortSignal): Promise<readonly PaletteCommand[]> {
    if (!this.port.available || normalizeSearchQuery(query) === null) return [];
    const { savedSearchCommands } = await import('../../shell/savesphere/searches/searches-palette');
    if (signal.aborted) return [];
    return savedSearchCommands(this.injector, query, signal);
  }
}

export const SAVESPHERE_SEARCHES_COMMAND_SOURCE_PROVIDERS: Provider[] = [
  SaveSphereSearchesCommandSource,
  { provide: COMMAND_SOURCE, useExisting: SaveSphereSearchesCommandSource, multi: true },
];

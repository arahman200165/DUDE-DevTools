import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { CommandSource, PaletteCommand } from '../../shared/models/command-source.model';
import { openItemOf } from './savesphere-reminders-command-source';
import { SAVESPHERE } from './savesphere.token';

/**
 * Command Palette source for the graph (32-SS5, Milestone 1020, PD-251): `Open graph` (the lazy global graph route) and, on the page of an item, `Show local graph` (opens that item with its graph section open). They
 * exist only where the graph route is (Hub web, and a desktop whose replica answers it), reach no code of the lazy graph chunks or the layout Worker, read nothing on startup and keep nothing: the open item is read from the router URL
 * when the palette lists its commands. Nothing here writes: the graph is read only.
 */
@Injectable()
export class SaveSphereGraphCommandSource implements CommandSource {
  private readonly port = inject(SAVESPHERE);
  private readonly router = inject(Router);

  commands(): readonly PaletteCommand[] {
    if (!this.port.available || (!this.port.capabilities.inbox && this.port.capabilities.graphLocal !== true)) return [];
    const commands: PaletteCommand[] = [
      {
        id: 'savesphere:open-graph', kind: 'savesphere', title: 'Open graph', keywords: ['graph', 'links', 'network', 'connections', 'map', 'backlinks', 'savesphere'],
        description: 'See every item and the links between them, filtered by type, tag, collection and date',
        execute: async () => void (await this.router.navigate(['/savesphere/graph'])),
      },
    ];
    const itemId = openItemOf(this.router.url);
    if (itemId !== null) {
      commands.push({
        id: 'savesphere:show-local-graph', kind: 'savesphere', title: 'Show local graph', keywords: ['graph', 'links', 'neighbors', 'connections', 'backlinks', 'local', 'savesphere'],
        description: 'Shows the items linked to this one, one to three links away',
        execute: async () => void (await this.router.navigate(['/savesphere', itemId], { queryParams: { graph: Date.now().toString(36) } })),
      });
    }
    return commands;
  }
}

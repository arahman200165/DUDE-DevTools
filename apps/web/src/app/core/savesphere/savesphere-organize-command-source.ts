import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { CommandSource, PaletteCommand } from '../../shared/models/command-source.model';
import { PLATFORM_BRIDGE } from '../platform/platform-bridge.adapter';
import { openItemOf } from './savesphere-reminders-command-source';
import { SAVESPHERE } from './savesphere.token';

/**
 * Command Palette source for AI organization (32-SS5, Milestone 1032, PD-257): on the page of an item, `Organize this item with AI` opens that item with a one-time `organize` token, which its "AI organization"
 * section turns into a request for a fresh proposal (it only queues the job; nothing is applied without a click on Accept). It exists only where the Hub's own routes can be called (Hub web, or a desktop with the owner bridge), reaches no code
 * of the lazy section, reads nothing on startup and keeps nothing: the open item is read from the router URL when the palette lists its commands.
 */
@Injectable()
export class SaveSphereOrganizeCommandSource implements CommandSource {
  private readonly port = inject(SAVESPHERE);
  private readonly router = inject(Router);
  private readonly bridge = inject(PLATFORM_BRIDGE);

  commands(): readonly PaletteCommand[] {
    if (!this.port.available || !(this.port.capabilities.inbox || this.bridge.get()?.owner !== undefined)) return [];
    const itemId = openItemOf(this.router.url);
    if (itemId === null) return [];
    return [
      {
        id: 'savesphere:organize-item', kind: 'savesphere', title: 'Organize this item with AI', keywords: ['organize', 'ai', 'suggest', 'tags', 'title', 'notebook', 'file', 'savesphere'],
        description: 'Asks the AI for suggested changes to this item; nothing changes until you accept',
        execute: async () => void (await this.router.navigate(['/savesphere', itemId], { queryParams: { organize: Date.now().toString(36) } })),
      },
    ];
  }
}

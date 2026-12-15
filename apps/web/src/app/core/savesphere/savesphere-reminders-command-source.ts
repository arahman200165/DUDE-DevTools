import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { COMMAND_SOURCE, CommandSource, PaletteCommand } from '../../shared/models/command-source.model';
import { SAVESPHERE } from './savesphere.token';

/** The item the owner is looking at: `/savesphere/<uuid>`, with an optional query, fragment or sub-route. Any other page of SaveSphere has no "this". */
const ITEM_URL = /^\/savesphere\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/?#]|$)/i;

/** The id of the open SaveSphere item in a router URL, or null. Exported for the spec. */
export const openItemOf = (url: string): string | null => ITEM_URL.exec(url)?.[1] ?? null;

/**
 * Command Palette source for reminders (32-SS5, Milestone 1016, PD-248): `Reminders` (the lazy reminders page) and, on the page of an item, `Remind me about this…` (opens that item with the "Remind me..."
 * form). They exist only where the inbox does (Hub web, where the reminders routes are), reach no code of the lazy reminders chunks, read nothing on startup and keep nothing: the open item is read from the
 * router URL when the palette lists its commands.
 */
@Injectable()
export class SaveSphereRemindersCommandSource implements CommandSource {
  private readonly port = inject(SAVESPHERE);
  private readonly router = inject(Router);

  commands(): readonly PaletteCommand[] {
    if (!this.port.available || this.port.capabilities.structure !== true) return [];
    const commands: PaletteCommand[] = [];
    const itemId = openItemOf(this.router.url);
    if (itemId !== null) {
      commands.push({
        id: 'savesphere:remind-me', kind: 'savesphere', title: 'Remind me about this…', keywords: ['reminder', 'remind', 'alarm', 'snooze', 'later', 'savesphere'],
        description: 'Adds a reminder to the item you have open, with presets or a date and time',
        execute: async () => void (await this.router.navigate(['/savesphere', itemId], { queryParams: { remind: Date.now().toString(36) } })),
      });
    }
    commands.push({
      id: 'savesphere:reminders', kind: 'savesphere', title: 'Reminders', keywords: ['reminder', 'remind', 'due', 'snooze', 'dismiss', 'alarm', 'savesphere'],
      description: 'Reminders that are due now and the ones coming up, with snooze and dismiss',
      execute: async () => void (await this.router.navigate(['/savesphere/reminders'])),
    });
    return commands;
  }
}

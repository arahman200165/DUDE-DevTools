import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { CommandSource, PaletteCommand } from '../../shared/models/command-source.model';
import { openItemOf } from './savesphere-reminders-command-source';
import { SAVESPHERE } from './savesphere.token';

/**
 * Command Palette source for the Copilot (32-SS5, Milestone 1036, PD-258): `Ask SaveSphere` opens the lazy `/savesphere/ask` page, and on the page of an item (Hub web, `capabilities.inbox`) `Ask about this item` opens that
 * item with a one-time `ask` token, which opens its "Ask about this item" section. `Ask SaveSphere` is also listed where SaveSphere exists but the Hub's owner session does not (the desktop app): the page then explains
 * that the Copilot needs the Hub. From Milestone 1037 the page of an item (Hub web) also offers `Summarize this item` (a one-time `summarize` token opens its Summary section, which only reads the stored summary) and
 * `Show related items` (a `related` token opens Related items). The source reaches no code of the lazy chunks, reads nothing on startup and keeps nothing: the open item is read from the router URL when the palette lists its commands.
 */
@Injectable()
export class SaveSphereAskCommandSource implements CommandSource {
  private readonly port = inject(SAVESPHERE);
  private readonly router = inject(Router);

  commands(): readonly PaletteCommand[] {
    if (!this.port.available) return [];
    const commands: PaletteCommand[] = [
      {
        id: 'savesphere:ask', kind: 'savesphere', title: 'Ask SaveSphere', keywords: ['ask', 'copilot', 'question', 'chat', 'answer', 'ai', 'notes', 'search', 'savesphere'],
        description: 'Ask a question of your own notes; every claim in the answer shows the item it came from',
        execute: async () => void (await this.router.navigate(['/savesphere/ask'])),
      },
    ];
    const itemId = this.port.capabilities.inbox ? openItemOf(this.router.url) : null;
    if (itemId !== null) {
      commands.push({
        id: 'savesphere:ask-item', kind: 'savesphere', title: 'Ask about this item', keywords: ['ask', 'copilot', 'question', 'this', 'item', 'note', 'ai', 'savesphere'],
        description: 'Ask a question about this item and the items it links to',
        execute: async () => void (await this.router.navigate(['/savesphere', itemId], { queryParams: { ask: Date.now().toString(36) } })),
      });
      commands.push({
        id: 'savesphere:summarize-item', kind: 'savesphere', title: 'Summarize this item', keywords: ['summarize', 'summary', 'tldr', 'recap', 'this', 'item', 'note', 'ai', 'savesphere'],
        description: 'Opens the Summary section of this item; a summary is made only when you press Generate',
        execute: async () => void (await this.router.navigate(['/savesphere', itemId], { queryParams: { summarize: Date.now().toString(36) } })),
      });
      commands.push({
        id: 'savesphere:related-items', kind: 'savesphere', title: 'Show related items', keywords: ['related', 'similar', 'links', 'backlinks', 'neighbours', 'neighbors', 'this', 'item', 'savesphere'],
        description: 'Lists the items this item links to, the items that link to it and similar items',
        execute: async () => void (await this.router.navigate(['/savesphere', itemId], { queryParams: { related: Date.now().toString(36) } })),
      });
    }
    return commands;
  }
}

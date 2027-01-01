import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { CommandSource, PaletteCommand } from '../../shared/models/command-source.model';
import { PLATFORM_BRIDGE } from '../platform/platform-bridge.adapter';
import { openItemOf } from './savesphere-reminders-command-source';
import { SAVESPHERE } from './savesphere.token';

/**
 * Command Palette source for the Copilot (32-SS5, Milestone 1036, PD-258): `Ask SaveSphere` opens the lazy `/savesphere/ask` page, and on the page of an item (Hub web, or a desktop with the owner bridge) `Ask about this item` opens that
 * item with a one-time `ask` token, which opens its "Ask about this item" section. `Ask SaveSphere` is listed wherever SaveSphere exists: a desktop asks through its owner bridge (32-SS6, Milestone 1099). From Milestone 1037 the page of an item (Hub web) also offers `Summarize this item` (a one-time `summarize` token opens its Summary section, which only reads the stored summary) and
 * `Show related items` (a `related` token opens Related items). The source reaches no code of the lazy chunks, reads nothing on startup and keeps nothing: the open item is read from the router URL when the palette lists its commands.
 */
@Injectable()
export class SaveSphereAskCommandSource implements CommandSource {
  private readonly port = inject(SAVESPHERE);
  private readonly router = inject(Router);
  private readonly bridge = inject(PLATFORM_BRIDGE);

  commands(): readonly PaletteCommand[] {
    if (!this.port.available) return [];
    const router = this.router;
    const command = (id: string, title: string, keywords: string[], description: string, to: string[], param?: string): PaletteCommand => ({
      id: `savesphere:${id}`, kind: 'savesphere', title, keywords: [...keywords, 'ai', 'savesphere'], description,
      execute: async () => void (await (param === undefined ? router.navigate(to) : router.navigate(to, { queryParams: { [param]: Date.now().toString(36) } }))),
    });
    const commands = [command('ask', 'Ask SaveSphere', ['ask', 'copilot', 'question', 'chat', 'answer', 'notes', 'search'], 'Ask a question of your own notes; every claim in the answer shows the item it came from', ['/savesphere/ask'])];
    const itemId = this.port.capabilities.inbox || this.bridge.get()?.owner !== undefined ? openItemOf(this.router.url) : null;
    if (itemId !== null) {
      const to = ['/savesphere', itemId];
      commands.push(
        command('ask-item', 'Ask about this item', ['ask', 'copilot', 'question', 'this', 'item', 'note'], 'Ask a question about this item and the items it links to', to, 'ask'),
        command('summarize-item', 'Summarize this item', ['summarize', 'summary', 'tldr', 'recap', 'this', 'item', 'note'], 'Opens the Summary section of this item; a summary is made only when you press Generate', to, 'summarize'),
        command('related-items', 'Show related items', ['related', 'similar', 'links', 'backlinks', 'this', 'item'], 'Lists the items this item links to, the items that link to it and similar items', to, 'related'),
      );
    }
    return commands;
  }
}

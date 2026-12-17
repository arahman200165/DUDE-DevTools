import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { CommandSource, PaletteCommand } from '../../shared/models/command-source.model';
import { SAVESPHERE } from './savesphere.token';

/**
 * Command Palette source for AI processing (32-SS5, Milestone 1027): `SaveSphere: Processing` opens the lazy `/savesphere/processing` page (the Hub's background AI queue, pause and cancel). Hub web only, like the
 * route (it needs the owner session); it reaches no code of the lazy page, reads nothing on startup and keeps nothing.
 */
@Injectable()
export class SaveSphereProcessingCommandSource implements CommandSource {
  private readonly port = inject(SAVESPHERE);
  private readonly router = inject(Router);

  commands(): readonly PaletteCommand[] {
    if (!this.port.available || !this.port.capabilities.inbox) return [];
    return [
      {
        id: 'savesphere:processing', kind: 'savesphere', title: 'SaveSphere: Processing', keywords: ['processing', 'ai', 'queue', 'embeddings', 'transcription', 'summaries', 'pause', 'resume', 'background', 'savesphere'],
        description: 'See the background AI work on your Hub, pause or resume it and cancel queued jobs',
        execute: async () => void (await this.router.navigate(['/savesphere/processing'])),
      },
    ];
  }
}

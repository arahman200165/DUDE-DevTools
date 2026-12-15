import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { CommandSource, PaletteCommand } from '../../shared/models/command-source.model';
import { openItemOf } from './savesphere-reminders-command-source';
import { SAVESPHERE } from './savesphere.token';

/**
 * Command Palette source for flashcards (32-SS5, Milestone 1018, PD-250): `Review flashcards` (the lazy review route) and, on the page of an item, `Make flashcards from this note` (opens that item with the "Make
 * flashcards" panel, a two-step preview that changes nothing until confirmed). They exist only where the inbox does (Hub web, where the review route is), reach no code of the lazy review chunks, read nothing
 * on startup and keep nothing: the open item is read from the router URL when the palette lists its commands.
 */
@Injectable()
export class SaveSphereReviewCommandSource implements CommandSource {
  private readonly port = inject(SAVESPHERE);
  private readonly router = inject(Router);

  commands(): readonly PaletteCommand[] {
    if (!this.port.available || this.port.capabilities.structure !== true) return [];
    const commands: PaletteCommand[] = [];
    const itemId = openItemOf(this.router.url);
    if (itemId !== null) {
      commands.push({
        id: 'savesphere:make-flashcards', kind: 'savesphere', title: 'Make flashcards from this note', keywords: ['flashcard', 'flashcards', 'cards', 'cloze', 'anki', 'study', 'deck', 'savesphere'],
        description: 'Shows the cards this note would make (Q:/A: lines and cloze deletions) and makes them only when you confirm',
        execute: async () => void (await this.router.navigate(['/savesphere', itemId], { queryParams: { cards: Date.now().toString(36) } })),
      });
    }
    commands.push({
      id: 'savesphere:review-flashcards', kind: 'savesphere', title: 'Review flashcards', keywords: ['flashcard', 'flashcards', 'cards', 'study', 'review', 'spaced', 'repetition', 'deck', 'savesphere'],
      description: 'Study the cards that are due today, with the four ratings on the keys 1 to 4',
      execute: async () => void (await this.router.navigate(['/savesphere/review'])),
    });
    return commands;
  }
}

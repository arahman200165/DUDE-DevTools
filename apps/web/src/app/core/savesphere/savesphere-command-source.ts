import { Injectable, Provider, inject } from '@angular/core';
import { COMMAND_SOURCE, CommandSource, PaletteCommand } from '../../shared/models/command-source.model';
import { CanvasCardAdderRegistry } from './canvas/canvas-card-adder';
import { SaveSphereNavigator } from './savesphere-navigator';
import { normalizeSearchQuery } from './savesphere-search';
import { TYPE_LABELS, formatRelativeTime, itemTitle } from './savesphere-view-model';
import { SaveSphereJournalCommandSource } from './savesphere-journal-command-source';
import { SaveSphereRemindersCommandSource } from './savesphere-reminders-command-source';
import { SaveSphereAskCommandSource } from './savesphere-ask-command-source';
import { SaveSphereOrganizeCommandSource } from './savesphere-organize-command-source';
import { SaveSphereReviewCommandSource } from './savesphere-review-command-source';
import { SaveSphereGraphCommandSource } from './savesphere-graph-command-source';
import { SaveSphereProcessingCommandSource } from './savesphere-processing-command-source';
import { SaveSphereSearchesCommandSource } from './savesphere-searches-command-source';
import { SaveSphereTasksCommandSource } from './savesphere-tasks-command-source';
import { SAVESPHERE } from './savesphere.token';

/** How many matching notes the palette lists (the full results are on the library page). */
export const PALETTE_NOTE_LIMIT = 8;

/**
 * Command Palette source for SaveSphere (32-SS2, exception #15): five static commands (plus Capture to SaveSphere… where the inbox exists, Milestone 899) and, as the first user of the palette's asynchronous path
 * (`CommandSource.searchCommands`), the notes that match what is typed. Both exist only where `SAVESPHERE.available` is true (Hub web today), so the palette
 * on Pages, standalone web and a desktop without the replica shows nothing of it. Static commands name shell routes only (never a tool id) and run on Enter
 * or click; nothing here opens the Hub on its own or keeps the query (it goes to the port's `search` and nowhere else).
 */
@Injectable()
export class SaveSphereCommandSource implements CommandSource {
  private readonly port = inject(SAVESPHERE);
  private readonly navigator = inject(SaveSphereNavigator);
  private readonly canvasCards = inject(CanvasCardAdderRegistry);

  commands(): readonly PaletteCommand[] {
    if (!this.port.available) return [];
    const command = (id: string, title: string, keywords: readonly string[], execute: () => Promise<void>, description?: string): PaletteCommand => ({
      id: `savesphere:${id}`, kind: 'savesphere', title, keywords, ...(description === undefined ? {} : { description }), execute,
    });
    const capture = this.port.capabilities.inbox
      ? [command('capture', 'Capture to SaveSphere…', ['save', 'inbox', 'clip', 'bookmark', 'link', 'add', 'quick', 'savesphere'], () => this.navigator.openCapture(), 'Saves text, a link or files to your SaveSphere inbox')]
      : [];
    // Only while a canvas is open (Milestone 993): the command opens that canvas's own "Add item card" picker
    const adder = this.canvasCards.adder();
    const addCard = adder === null ? [] : [command('add-item-card', 'Add item card to canvas', ['canvas', 'card', 'item', 'note', 'file', 'savesphere', 'link'], async () => adder.openPicker(), 'Opens the item picker of the canvas you are on')];
    // Hub web only (Milestone 994): a canvas is created on the Hub, so the entry is absent where the port has no `createCanvas`.
    const newCanvas = this.port.createCanvas === undefined ? [] : [command('new-canvas', 'New canvas', ['create', 'add', 'draw', 'whiteboard', 'infinite', 'savesphere', 'canvas'], () => this.navigator.createCanvas(), 'Creates an empty canvas in SaveSphere and opens it')];
    return [
      command('new-note', 'New note', ['create', 'add', 'write', 'savesphere', 'notes'], () => this.navigator.createNote(), 'Creates an empty note in SaveSphere and opens it'),
      ...newCanvas,
      command('open', 'Open SaveSphere', ['notes', 'knowledge', 'library', 'notebook'], () => this.navigator.openLibrary()),
      command('search', 'Search notes…', ['find', 'notes', 'savesphere', 'query'], () => this.navigator.openLibrary({}, { focusSearch: true })),
      command('needs-review', 'Needs review', ['conflict', 'conflicts', 'copies', 'savesphere', 'review'], () => this.navigator.openLibrary()),
      command('trash', 'Trash', ['deleted', 'restore', 'purge', 'savesphere', 'notes'], () => this.navigator.openLibrary({ view: 'trash' })),
      ...capture,
      ...addCard,
    ];
  }

  /** Notes matching the typed text (title and body search on the Hub), one command each, led by "Search notes for ..." which runs the query on the library page. */
  async searchCommands(query: string, signal: AbortSignal): Promise<readonly PaletteCommand[]> {
    if (!this.port.available) return [];
    const text = normalizeSearchQuery(query);
    if (text === null) return [];
    const response = await this.port.search(text, { limit: PALETTE_NOTE_LIMIT });
    // The port call itself cannot be cancelled; a superseded query's answer is simply not shown.
    if (signal.aborted) return [];
    const now = Date.now();
    const notes: PaletteCommand[] = response.results.map((hit) => ({
      id: `savesphere:item:${hit.item.id}`,
      kind: 'savesphere' as const,
      title: itemTitle(hit.item),
      description: `${TYPE_LABELS[hit.item.type]} · updated ${formatRelativeTime(hit.item.updatedAt, now)}`,
      execute: () => (hit.item.type === 'canvas' ? this.navigator.openCanvas(hit.item.id) : this.navigator.openItem(hit.item.id)),
    }));
    return [
      {
        id: 'savesphere:search-for',
        kind: 'savesphere',
        title: `Search notes for “${text}”`,
        execute: () => this.navigator.openLibrary({}, { search: text }),
      },
      ...notes,
    ];
  }
}

export const SAVESPHERE_COMMAND_SOURCE_PROVIDERS: Provider[] = [
  SaveSphereCommandSource,
  { provide: COMMAND_SOURCE, useExisting: SaveSphereCommandSource, multi: true },
  // Saved searches and smart collections (32-SS5, Milestone 1013): its entries come from a lazy chunk, only for a typed text.
  SaveSphereSearchesCommandSource,
  { provide: COMMAND_SOURCE, useExisting: SaveSphereSearchesCommandSource, multi: true },
  // Tasks (Milestone 1015): three static entries, no code from the lazy Agenda chunk and nothing read on startup.
  SaveSphereTasksCommandSource,
  { provide: COMMAND_SOURCE, useExisting: SaveSphereTasksCommandSource, multi: true },
  // Reminders (Milestone 1016): static entries, no code from the lazy reminders chunks and nothing read on startup.
  SaveSphereRemindersCommandSource,
  { provide: COMMAND_SOURCE, useExisting: SaveSphereRemindersCommandSource, multi: true },
  // The journal (Milestone 1017): static entries that navigate to the lazy journal route; the date is worked out only when one runs.
  SaveSphereJournalCommandSource,
  { provide: COMMAND_SOURCE, useExisting: SaveSphereJournalCommandSource, multi: true },
  // Flashcards (Milestone 1018): static entries that navigate to the lazy review route or the note's panel; nothing is read on startup.
  SaveSphereReviewCommandSource,
  { provide: COMMAND_SOURCE, useExisting: SaveSphereReviewCommandSource, multi: true },
  // The graph (Milestone 1020): static entries that navigate to the lazy graph route or the item's graph section; nothing is read on startup.
  SaveSphereGraphCommandSource,
  { provide: COMMAND_SOURCE, useExisting: SaveSphereGraphCommandSource, multi: true },
  // AI organization (Milestone 1032): one entry on the page of an item; it navigates with a one-time token and reads nothing on startup.
  SaveSphereOrganizeCommandSource,
  { provide: COMMAND_SOURCE, useExisting: SaveSphereOrganizeCommandSource, multi: true },
  // The Copilot (Milestone 1036): `Ask SaveSphere` (a static entry that navigates to the lazy route) and, on an item page, `Ask about this item` with a one-time token; nothing is read on startup.
  SaveSphereAskCommandSource,
  { provide: COMMAND_SOURCE, useExisting: SaveSphereAskCommandSource, multi: true },
  // AI processing (Milestone 1027): one static entry that navigates to the lazy processing route; nothing is read on startup.
  SaveSphereProcessingCommandSource,
  { provide: COMMAND_SOURCE, useExisting: SaveSphereProcessingCommandSource, multi: true },
];

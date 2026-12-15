import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { isJournalPeriod, isLocalDate, journalKeyDate, localDateOf, shiftJournalDate, type JournalPeriod } from '@dude-devtools/savesphere';
import { CommandSource, PaletteCommand } from '../../shared/models/command-source.model';
import { SAVESPHERE } from './savesphere.token';

const JOURNAL_URL = /^\/savesphere\/journal\/(day|week)\/(\d{4}-\d{2}-\d{2})(?:[/?#]|$)/;

/** The journal entry a router URL shows (`/savesphere/journal/<period>/<date>`), or null on any other URL (including the bare journal route, which shows today). Exported for the spec. */
export function journalEntryOf(url: string): { readonly period: JournalPeriod; readonly date: string } | null {
  const match = JOURNAL_URL.exec(url);
  if (match === null || !isJournalPeriod(match[1]) || !isLocalDate(match[2])) return null;
  return { period: match[1], date: journalKeyDate(match[1], match[2]) };
}

const browserToday = (now: Date): string => {
  let zone = 'UTC';
  try {
    zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch { /* an environment without Intl zones reads as UTC */ }
  return localDateOf(now.toISOString(), zone);
};

/**
 * Command Palette source for the journal (32-SS5, Milestone 1017, PD-249): `Today` (opens or creates today's entry), `Journal`, `Previous journal entry` and `Next journal entry`. They exist only where the inbox
 * does (Hub web, where the journal route is), reach no code of the lazy journal chunks, read nothing on startup and keep nothing: the date is worked out when a command runs, and the entry the previous and next
 * commands move from is read from the router URL (today's day entry when the journal is not open).
 */
@Injectable()
export class SaveSphereJournalCommandSource implements CommandSource {
  private readonly port = inject(SAVESPHERE);
  private readonly router = inject(Router);

  commands(): readonly PaletteCommand[] {
    if (!this.port.available || this.port.capabilities.structure !== true) return [];
    const keywords = ['journal', 'diary', 'daily', 'day', 'note', 'savesphere'];
    const step = (delta: -1 | 1) => async (): Promise<void> => {
      const from = journalEntryOf(this.router.url) ?? { period: 'day' as const, date: browserToday(new Date()) };
      await this.router.navigate(['/savesphere/journal', from.period, shiftJournalDate(from.date, from.period, delta)]);
    };
    return [
      {
        id: 'savesphere:journal-today', kind: 'savesphere', title: 'Today', keywords: [...keywords, 'today'], description: "Opens today's journal entry, creating it if it does not exist yet",
        execute: async () => void (await this.router.navigate(['/savesphere/journal', 'day', browserToday(new Date())])),
      },
      {
        id: 'savesphere:journal', kind: 'savesphere', title: 'Journal', keywords, description: 'The journal: daily and weekly entries, a calendar and earlier years on this day',
        execute: async () => void (await this.router.navigate(['/savesphere/journal'])),
      },
      { id: 'savesphere:journal-previous', kind: 'savesphere', title: 'Previous journal entry', keywords: [...keywords, 'yesterday', 'back'], description: 'Opens the journal entry before the one you have open', execute: step(-1) },
      { id: 'savesphere:journal-next', kind: 'savesphere', title: 'Next journal entry', keywords: [...keywords, 'tomorrow', 'forward'], description: 'Opens the journal entry after the one you have open', execute: step(1) },
    ];
  }
}

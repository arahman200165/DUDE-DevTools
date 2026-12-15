import type { SaveSphereJournalEntry, SaveSphereJournalOnThisDayEntry, SaveSphereJournalOpenResponse } from '@dude-devtools/contracts/hub';
import type { JournalPeriod } from '@dude-devtools/savesphere';

/**
 * The journal port (32-SS5, Milestone 1017; PD-249): open or create the entry of a day or an ISO week, list the entries of a date range (the calendar's dots) and the day entries of prior years on today's month and
 * day, over the typed `saveSphereOpenJournalEntry` family of api-client methods with the credential taken out (the owner cookie plus CSRF on Hub web). A sibling of `SAVESPHERE_REMINDERS_PORT`, kept under
 * `/savesphere`'s lazy `journal/` folder so nothing here reaches the eager bundle (PD-262). Hub web answers live and a desktop answers from its replica (`desktop-journal.adapter.ts`); every other host rejects with a `SaveSphereError` of kind `unavailable`. Every method rejects with a
 * `SaveSphereError`. Only dates and an item id travel: no title or content.
 */
export interface SaveSphereJournalPort {
  readonly kind: 'hub-web' | 'desktop' | 'unavailable';
  readonly available: boolean;
  /** The entry of the day (or of the ISO week holding `localDate`); the Hub creates it, or restores it from the trash, when it is missing. Idempotent: the entry id is deterministic. */
  open(period: JournalPeriod, localDate: string): Promise<SaveSphereJournalOpenResponse>;
  /** The live entries whose key date is in `from`..`to` (at most 400 days). */
  entries(from: string, to: string): Promise<readonly SaveSphereJournalEntry[]>;
  /** The day entries of prior years that fall on `today`'s month and day, the most recent year first. */
  onThisDay(today: string, maxYears?: number): Promise<readonly SaveSphereJournalOnThisDayEntry[]>;
}

export const JOURNAL_NEEDS_HUB = 'The journal needs the Hub: open DUDE-DevTools from your Hub in a browser.';

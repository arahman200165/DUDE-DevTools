/**
 * The static routes of the Android structure screens (32-SS5, Milestone 1021). Each is a file under `app/savesphere/` that sorts before `[id].tsx`; none carries content. The journal route takes an optional
 * `period` and `date` (a real period and a real calendar date, read by `resolveTarget`), nothing else.
 */
export const AGENDA_ROUTE = '/savesphere/agenda';
export const JOURNAL_ROUTE = '/savesphere/journal';
export const REVIEW_ROUTE = '/savesphere/review';
export const VIEWS_ROUTE = '/savesphere/views';

export interface StructureEntry { readonly testID: string; readonly title: string; readonly hint: string; readonly route: string }

/** The entries of the SaveSphere home, in order. */
export const STRUCTURE_ENTRIES: readonly StructureEntry[] = [
  { testID: 'agenda-entry', title: 'Agenda', hint: 'Tasks by day: complete, skip and add', route: AGENDA_ROUTE },
  { testID: 'journal-entry', title: 'Journal', hint: 'Open or create a day or week entry', route: JOURNAL_ROUTE },
  { testID: 'review-entry', title: 'Review', hint: 'Review flashcards, works offline', route: REVIEW_ROUTE },
  { testID: 'views-entry', title: 'Views', hint: 'Saved views and searches', route: VIEWS_ROUTE },
];

export const journalRoute = (period: 'day' | 'week', date: string): string => `${JOURNAL_ROUTE}?period=${period}&date=${date}`;

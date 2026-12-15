import type { SaveSphereDeck } from '@dude-devtools/contracts/hub';
import { deckCountsText } from '../review/review-model';
import { formatDue, isTaskOverdue, type TaskView } from '../tasks/tasks-model';

/**
 * The pure view-models of the Home Agenda and Cards panels and the reminders bell (32-SS5, Milestone 1023; PD-246, PD-248, PD-250). No signal, no port, no clock of its own (`now` and the zone are passed in), so every
 * count and sentence here is testable without a component. A title or a deck name is data: it is returned as a field and shown in its own element, never put inside a sentence.
 */

/** How many task rows the Agenda panel shows, and how many decks the Cards panel shows. */
export const AGENDA_PANEL_ROWS = 5;
export const CARDS_PANEL_DECKS = 3;
/** How often a visible panel (and the bell) reads again, besides on window focus. */
export const HOME_REFRESH_MS = 60_000;
/** The bell's badge stops counting here ("99+"). */
export const BELL_BADGE_MAX = 99;

export const AGENDA_PANEL_EMPTY = 'Nothing is due today and nothing is overdue.';
export const CARDS_PANEL_NO_DECKS = 'No decks yet. Open a note and choose “Make flashcards…” to make cards.';
export const CARDS_PANEL_CAUGHT_UP = 'All caught up. No cards are due today.';
export const REMINDERS_PANEL_EMPTY = 'No reminders are due, and none come up in the next seven days.';
export const REMINDERS_PANEL_UNAVAILABLE = 'Reminders are available on the web page your Hub serves and on a desktop with SaveSphere enabled.';
export const AGENDA_PANEL_UNAVAILABLE = 'The Agenda is available on the web page your Hub serves and on a desktop with SaveSphere enabled.';
export const CARDS_PANEL_UNAVAILABLE = 'Flashcards are available on the web page your Hub serves and on a desktop with SaveSphere enabled.';

// ---- Agenda ----------------------------------------------------------------------------------------------------------------------------------------

export interface AgendaPanelRow {
  readonly id: string;
  readonly title: string;
  /** "Today 5:00 PM", "Mon, Dec 21", or null for no due. */
  readonly dueText: string | null;
  readonly overdue: boolean;
}

export interface AgendaPanelInput {
  readonly status: 'idle' | 'loading' | 'loaded' | 'error';
  readonly overdue: readonly TaskView[];
  readonly today: readonly TaskView[];
  /** The Hub had more than one page of that bucket: its count is "at least". */
  readonly overdueMore: boolean;
  readonly todayMore: boolean;
  readonly errorMessage: string | null;
}

export interface AgendaPanelView {
  readonly state: 'loading' | 'empty' | 'rows' | 'error';
  readonly overdueCount: number;
  readonly todayCount: number;
  /** "2 overdue · 3 due today" ("50+ overdue" when the first page was full). */
  readonly countLabel: string;
  /** Overdue tasks first (oldest due first), then today's, at most `AGENDA_PANEL_ROWS`. */
  readonly rows: readonly AgendaPanelRow[];
  /** Open tasks beyond the rows shown. */
  readonly hiddenCount: number;
  readonly message: string;
}

const countText = (n: number, more: boolean): string => `${n}${more ? '+' : ''}`;

export function agendaPanelView(input: AgendaPanelInput, now: string, tz: string, limit = AGENDA_PANEL_ROWS): AgendaPanelView {
  const overdueCount = input.overdue.length;
  const todayCount = input.today.length;
  const none = { overdueCount, todayCount, countLabel: '', rows: [] as readonly AgendaPanelRow[], hiddenCount: 0 };
  if (input.status === 'error' && overdueCount + todayCount === 0) return { ...none, state: 'error', message: input.errorMessage ?? 'The Agenda could not be loaded.' };
  if (input.status !== 'loaded' && overdueCount + todayCount === 0) return { ...none, state: 'loading', message: '' };
  if (overdueCount + todayCount === 0) return { ...none, state: 'empty', message: AGENDA_PANEL_EMPTY };
  const rows: AgendaPanelRow[] = [
    ...input.overdue.map((task) => ({ task, overdue: true })),
    ...input.today.map((task) => ({ task, overdue: isTaskOverdue(task, now, tz) })),
  ]
    .slice(0, limit)
    .map(({ task, overdue }) => ({ id: task.id, title: task.title, dueText: formatDue(task.due, now, tz), overdue }));
  const parts = [overdueCount > 0 || input.overdueMore ? `${countText(overdueCount, input.overdueMore)} overdue` : null, `${countText(todayCount, input.todayMore)} due today`].filter((part) => part !== null);
  return { state: 'rows', overdueCount, todayCount, countLabel: parts.join(' · '), rows, hiddenCount: Math.max(0, overdueCount + todayCount - rows.length), message: '' };
}

// ---- Cards -----------------------------------------------------------------------------------------------------------------------------------------

export interface CardsPanelRow {
  readonly id: string;
  readonly name: string;
  readonly counts: string;
  /** What today's queue holds under the daily limits: the number on the Review button. */
  readonly queue: number;
}

export interface CardsPanelInput {
  readonly status: 'idle' | 'loading' | 'ready' | 'error';
  readonly decks: readonly SaveSphereDeck[];
  readonly errorMessage: string | null;
}

export interface CardsPanelView {
  readonly state: 'loading' | 'empty' | 'caught-up' | 'rows' | 'error';
  /** Cards in today's queue over every deck (sub-decks are counted in their parent, so only top-level decks are summed). */
  readonly queueTotal: number;
  readonly rows: readonly CardsPanelRow[];
  readonly hiddenCount: number;
  readonly message: string;
}

/** Decks with something to study today, the biggest queue first, at most `limit`. A streak is not shown: it needs the review log, and this panel reads only the deck counts. */
export function cardsPanelView(input: CardsPanelInput, limit = CARDS_PANEL_DECKS): CardsPanelView {
  const none = { queueTotal: 0, rows: [] as readonly CardsPanelRow[], hiddenCount: 0 };
  if (input.status === 'error' && input.decks.length === 0) return { ...none, state: 'error', message: input.errorMessage ?? 'The decks could not be loaded.' };
  if (input.status !== 'ready' && input.decks.length === 0) return { ...none, state: 'loading', message: '' };
  if (input.decks.length === 0) return { ...none, state: 'empty', message: CARDS_PANEL_NO_DECKS };
  const queueTotal = input.decks.filter((deck) => deck.parentId === null).reduce((sum, deck) => sum + deck.queue, 0);
  const due = input.decks.filter((deck) => deck.queue > 0).sort((a, b) => b.queue - a.queue || a.name.localeCompare(b.name));
  if (due.length === 0) return { ...none, state: 'caught-up', message: CARDS_PANEL_CAUGHT_UP };
  const rows = due.slice(0, limit).map((deck) => ({ id: deck.id, name: deck.name, counts: deckCountsText(deck), queue: deck.queue }));
  return { state: 'rows', queueTotal, rows, hiddenCount: due.length - rows.length, message: '' };
}

// ---- The bell --------------------------------------------------------------------------------------------------------------------------------------

export const bellBadge = (count: number): string => (count > BELL_BADGE_MAX ? `${BELL_BADGE_MAX}+` : String(count));

/** The button's accessible name: the count is part of it, so it is heard and not only seen. */
export const bellLabel = (count: number): string => (count === 0 ? 'Reminders' : `Reminders, ${count} due`);

/** What a screen reader hears when the count changes. It carries a count and never a title. */
export const bellAnnouncement = (count: number): string => (count === 0 ? '' : count === 1 ? '1 reminder is due.' : `${count} reminders are due.`);

// ---- Reminders (the Home panel and the bell read the same lists) -------------------------------------------------------------------------------------

export const REMINDERS_PANEL_ROWS = 5;
/** The bell's list shows this many due reminders; the rest are one click away on the Reminders page. */
export const BELL_LIST_MAX = 20;

export interface RemindersPanelInput<T> {
  readonly status: 'idle' | 'loading' | 'loaded' | 'error';
  /** Due now: the portable `dueReminders` over the overview, so quiet hours and unexpired snoozes are already applied. */
  readonly dueNow: readonly T[];
  readonly comingUp: readonly T[];
  readonly errorMessage: string | null;
}

export interface RemindersPanelView<T> {
  readonly state: 'loading' | 'empty' | 'rows' | 'error';
  readonly dueCount: number;
  readonly upcomingCount: number;
  readonly rows: readonly T[];
  readonly hiddenCount: number;
  /** "3 due now · 2 coming up". */
  readonly countLabel: string;
  readonly message: string;
}

export function remindersPanelView<T>(input: RemindersPanelInput<T>, limit = REMINDERS_PANEL_ROWS): RemindersPanelView<T> {
  const dueCount = input.dueNow.length;
  const upcomingCount = input.comingUp.length;
  const none = { dueCount, upcomingCount, rows: [] as readonly T[], hiddenCount: 0, countLabel: '' };
  if (input.status === 'error' && dueCount + upcomingCount === 0) return { ...none, state: 'error', message: input.errorMessage ?? 'Reminders could not be loaded.' };
  if (input.status !== 'loaded' && dueCount + upcomingCount === 0) return { ...none, state: 'loading', message: '' };
  if (dueCount + upcomingCount === 0) return { ...none, state: 'empty', message: REMINDERS_PANEL_EMPTY };
  const rows = input.dueNow.slice(0, limit);
  return { state: 'rows', dueCount, upcomingCount, rows, hiddenCount: dueCount - rows.length, countLabel: `${dueCount} due now · ${upcomingCount} coming up`, message: '' };
}

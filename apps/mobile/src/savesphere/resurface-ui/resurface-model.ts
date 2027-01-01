import type { ResurfaceAction, ResurfaceEmptyReason, ResurfaceRule } from '@dude-devtools/savesphere/resurface/model';

/** The words and groups of the Android Resurfaced screen (32-SS6, Milestone 1108). Every sentence is fixed; a title is data, shown in its own element. */
export const RULE_ORDER: readonly ResurfaceRule[] = ['reminders', 'cards', 'linked', 'on-this-day', 'stale'];
export const RULE_TITLES: Readonly<Record<ResurfaceRule, string>> = {
  reminders: 'Reminders due', cards: 'Flashcards due', linked: 'Linked from today', 'on-this-day': 'On this day', stale: 'Not opened for a while',
};
export const EMPTY_TEXT: Readonly<Record<ResurfaceEmptyReason, string>> = {
  'all-rules-off': 'Every resurfacing rule is turned off.',
  'nothing-due': 'Nothing to bring back today.',
  'all-dismissed': 'Everything that would resurface was dismissed or snoozed.',
  'no-data': 'There is nothing to resurface yet.',
};
export const ACTION_NOTICE: Readonly<Record<ResurfaceAction, string>> = {
  dismiss: 'Dismissed. It will not come back for 30 days.', snooze: 'Snoozed.', never: 'It will not be resurfaced again.',
};
/** What this phone's list does not do, said on the screen. */
export const PHONE_RULES_NOTE = 'Worked out on this phone from its own copy, with the default daily limits. "Not opened" here means not changed, and linked items are listed on your Hub.';

const DAY_MS = 86_400_000;
export const SNOOZE_CHOICES = [{ id: 'day', label: 'Snooze 1 day', days: 1 }, { id: 'week', label: 'Snooze 1 week', days: 7 }] as const;
export const snoozeUntil = (days: number, now: Date): string => new Date(now.getTime() + days * DAY_MS).toISOString();

export interface ResurfaceRow { readonly itemId: string; readonly title: string; readonly type: string; readonly rule: ResurfaceRule; readonly reason: string }
export interface ResurfaceList { readonly rows: readonly ResurfaceRow[]; readonly empty: ResurfaceEmptyReason | null; readonly cut: number }

export const groupRows = (rows: readonly ResurfaceRow[]): ReadonlyArray<{ readonly rule: ResurfaceRule; readonly title: string; readonly rows: readonly ResurfaceRow[] }> =>
  RULE_ORDER.map(rule => ({ rule, title: RULE_TITLES[rule], rows: rows.filter(row => row.rule === rule) })).filter(group => group.rows.length > 0);

export const cutText = (cut: number): string => (cut > 0 ? `${cut} more held back by the daily limits.` : '');

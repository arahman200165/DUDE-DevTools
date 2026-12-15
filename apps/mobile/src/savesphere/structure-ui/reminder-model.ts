import type { SaveSphereReminder } from '@dude-devtools/contracts/hub';
import { zonedDateTimeToInstant } from '@dude-devtools/savesphere/task';
import { formatDue, localToday } from './agenda-model';

/**
 * Pure view-models of the reminders listed on an item (32-SS5, Milestone 1021; PD-248) and of the due-reminders list on the SaveSphere home (Milestone 1023, the Android twin of the web bell). Android lists, snoozes and
 * dismisses the reminders the replica holds; the local alarms and the notification channel are Milestone 1040 and are NOT built here.
 */

export const KIND_WORDS: Readonly<Record<SaveSphereReminder['kind'], string>> = { due: 'At the due time', before: 'Before the due time', custom: 'Custom reminder' };
export const STATE_WORDS: Readonly<Record<SaveSphereReminder['state'], string>> = { pending: 'Waiting', fired: 'Fired', snoozed: 'Snoozed', dismissed: 'Dismissed' };

export interface ReminderRowModel {
  readonly id: string;
  readonly kind: string;
  readonly state: string;
  readonly when: string;
  readonly accessibilityLabel: string;
  readonly canSnooze: boolean;
  readonly canDismiss: boolean;
  /** A reminder that comes from the task's due date follows the task: it can be dismissed, never deleted. */
  readonly canDelete: boolean;
}

/** The effective instant a reminder shows: the snooze end while snoozed, else its own time. */
export const effectiveAt = (reminder: Pick<SaveSphereReminder, 'at' | 'state' | 'snoozedUntil'>): string => (reminder.state === 'snoozed' && reminder.snoozedUntil !== null ? reminder.snoozedUntil : reminder.at);

export function reminderRows(reminders: readonly SaveSphereReminder[], now: string, tz: string): readonly ReminderRowModel[] {
  return reminders.map(reminder => {
    const when = formatDue(effectiveAt(reminder), now, tz) ?? reminder.at;
    const open = reminder.state !== 'dismissed';
    const kind = KIND_WORDS[reminder.kind];
    const state = STATE_WORDS[reminder.state];
    return { id: reminder.id, kind, state, when, accessibilityLabel: `${kind}, ${when}. ${state}`, canSnooze: open, canDismiss: open, canDelete: reminder.kind === 'custom' };
  });
}

export interface SnoozeChoice { readonly id: string; readonly label: string; readonly until: string }

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const addDays = (date: string, n: number): string => new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) + n * DAY_MS).toISOString().slice(0, 10);

/** The snooze presets: in an hour, in three hours, tomorrow at 09:00 and next week at 09:00 (the owner's zone). */
export function snoozeChoices(now: string, tz: string): readonly SnoozeChoice[] {
  const ms = Date.parse(now);
  const today = localToday(now, tz);
  const out: SnoozeChoice[] = [
    { id: '1h', label: 'In 1 hour', until: new Date(ms + HOUR_MS).toISOString() },
    { id: '3h', label: 'In 3 hours', until: new Date(ms + 3 * HOUR_MS).toISOString() },
  ];
  const tomorrow = zonedDateTimeToInstant(addDays(today, 1), '09:00', tz);
  if (tomorrow !== null) out.push({ id: 'tomorrow', label: 'Tomorrow morning', until: tomorrow });
  const nextWeek = zonedDateTimeToInstant(addDays(today, 7), '09:00', tz);
  if (nextWeek !== null) out.push({ id: 'week', label: 'Next week', until: nextWeek });
  return out;
}

// ---- The due-reminders list of the SaveSphere home (Milestone 1023) -------------------------------------------------------------------------------

/** How many due reminders the home lists; the rest are one Snooze or Dismiss away. */
export const DUE_LIST_MAX = 20;
/** How often the home reads the due reminders again while the app is in the foreground (PD-096: nothing runs in the background). */
export const DUE_REFRESH_MS = 60_000;
const MINUTE_MS = 60_000;

export interface DueReminderRowModel {
  readonly id: string;
  readonly itemId: string;
  /** The item's title as DATA (shown in its own element); 'Untitled item' when it has none or is gone. */
  readonly title: string;
  readonly when: string;
  readonly accessibilityLabel: string;
}

/** What `dueReminders()` returned (pending or snoozed, their time passed, outside quiet hours, on items not in the trash) as rows with the item titles, oldest first, at most `DUE_LIST_MAX`. */
export function dueReminderRows(reminders: readonly SaveSphereReminder[], titles: ReadonlyMap<string, string | null>, now: string, tz: string): readonly DueReminderRowModel[] {
  return reminders.slice(0, DUE_LIST_MAX).map(reminder => {
    const title = (titles.get(reminder.itemId) ?? '').trim() === '' ? 'Untitled item' : (titles.get(reminder.itemId) as string);
    const when = formatDue(effectiveAt(reminder), now, tz) ?? reminder.at;
    return { id: reminder.id, itemId: reminder.itemId, title, when, accessibilityLabel: `Reminder for ${title}, due ${when}` };
  });
}

export const dueBadge = (count: number): string => (count > 99 ? '99+' : String(count));

/** The heading and the spoken summary: a count, never a title. */
export const dueSummary = (count: number): string => (count === 0 ? 'No reminders are due.' : count === 1 ? '1 reminder is due.' : `${count} reminders are due.`);

/** The three snoozes of the bell: 10 minutes and 1 hour from now, and tomorrow at 09:00 in the owner's zone (a day from now where that time does not exist). */
export function bellSnoozeChoices(now: string, tz: string): readonly SnoozeChoice[] {
  const ms = Date.parse(now);
  const tomorrow = zonedDateTimeToInstant(addDays(localToday(now, tz), 1), '09:00', tz) ?? new Date(ms + DAY_MS).toISOString();
  return [
    { id: '10m', label: 'In 10 minutes', until: new Date(ms + 10 * MINUTE_MS).toISOString() },
    { id: '1h', label: 'In 1 hour', until: new Date(ms + HOUR_MS).toISOString() },
    { id: 'tomorrow', label: 'Tomorrow morning', until: tomorrow },
  ];
}

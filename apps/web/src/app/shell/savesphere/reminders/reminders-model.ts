import type { SaveSphereReminder, SaveSphereReminderSettings, SaveSphereReminderSettingsUpdate } from '@dude-devtools/contracts/hub';
import { isValidTimeZone } from '@dude-devtools/persistence';
import { zonedDateTimeToInstant, type Reminder, type ReminderState } from '@dude-devtools/savesphere';
import { formatDue, inputsFromDue } from '../tasks/tasks-model';

/**
 * The pure rules of reminders on the web (32-SS5, Milestone 1016; PD-248): a reminder as the panel shows it, the presets of "Remind me...", the snooze choices, the time-zone check, and the settings form. A
 * reminder's instant is ALWAYS absolute UTC; the owner's time zone only decides how a local time the owner types becomes an instant (`zonedDateTimeToInstant`, DST-safe) and how an instant is shown. No signal,
 * no Hub, no clock of its own (`now` and the zone are passed in).
 */

export const REMINDER_LIMIT_PER_ITEM = 10;
export const FIRED_TWICE_NOTE = 'A reminder that fired on one device may fire again on another until the next sync. Snoozing or dismissing it on one device reaches the others at the next sync.';
export const REMINDER_MORNING = '09:00';

export const STATE_LABELS: Readonly<Record<ReminderState, string>> = { pending: 'Pending', fired: 'Fired', snoozed: 'Snoozed', dismissed: 'Dismissed' };

const MINUTE = 60_000;
const DAY_MS = 86_400_000;
const utcOf = (date: string): number => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));
const addDays = (date: string, n: number): string => new Date(utcOf(date) + n * DAY_MS).toISOString().slice(0, 10);
/** 0 = Monday ... 6 = Sunday. */
const weekdayIndex = (date: string): number => (new Date(utcOf(date)).getUTCDay() + 6) % 7;
const pad = (n: number): string => String(n).padStart(2, '0');

// ---- A reminder as shown --------------------------------------------------------------------------------------------------------------------------

export interface ReminderView {
  readonly id: string;
  readonly itemId: string;
  readonly kind: SaveSphereReminder['kind'];
  readonly custom: boolean;
  readonly state: ReminderState;
  readonly stateLabel: string;
  /** What it is: "At the due time", "1 hour before the due time", "Reminder". */
  readonly kindLabel: string;
  readonly at: string;
  /** When it fires, or until when it is snoozed, in words in the owner's zone. */
  readonly whenLabel: string;
  readonly snoozedUntil: string | null;
  /** Pending or snoozed: it can still fire (snooze and dismiss apply). */
  readonly active: boolean;
}

/** The offset in minutes a derived reminder carries in its id (`rem:<itemId>:<kind>:<offset>`), or null. */
export function offsetOfId(id: string): number | null {
  const match = /^rem:.+:(?:due|before):(\d+)$/.exec(id);
  return match === null ? null : Number(match[1]);
}

export function formatOffset(minutes: number): string {
  if (minutes === 0) return 'At the due time';
  const unit = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'} before the due time`;
  if (minutes % 10_080 === 0) return unit(minutes / 10_080, 'week');
  if (minutes % 1_440 === 0) return unit(minutes / 1_440, 'day');
  if (minutes % 60 === 0) return unit(minutes / 60, 'hour');
  return unit(minutes, 'minute');
}

export function toReminderView(reminder: SaveSphereReminder, now: string, tz: string): ReminderView {
  const offset = offsetOfId(reminder.id);
  const kindLabel = reminder.kind === 'custom' ? 'Reminder' : formatOffset(reminder.kind === 'due' ? 0 : (offset ?? 0));
  const shown = reminder.state === 'snoozed' && reminder.snoozedUntil !== null ? reminder.snoozedUntil : reminder.at;
  return {
    id: reminder.id,
    itemId: reminder.itemId,
    kind: reminder.kind,
    custom: reminder.kind === 'custom',
    state: reminder.state,
    stateLabel: STATE_LABELS[reminder.state],
    kindLabel,
    at: reminder.at,
    whenLabel: formatDue(shown, now, tz) ?? 'Unknown time',
    snoozedUntil: reminder.snoozedUntil,
    active: reminder.state === 'pending' || reminder.state === 'snoozed',
  };
}

/** The portable reminder (an absent snooze is `undefined`, not null) for `dueReminders` and the rest of the engine. */
export function toPortableReminder(reminder: SaveSphereReminder): Reminder {
  const { snoozedUntil, ...rest } = reminder;
  return snoozedUntil === null ? { ...rest } : { ...rest, snoozedUntil };
}

// ---- Presets and snooze ---------------------------------------------------------------------------------------------------------------------------

export type PresetId = 'later-today' | 'tomorrow-morning' | 'next-week';
export interface ReminderPreset { readonly id: PresetId; readonly label: string; /** The absolute UTC instant, or null when the preset does not apply right now (it is evening). */ readonly at: string | null }

const localNow = (now: string, tz: string): { date: string; minutes: number } => {
  const inputs = inputsFromDue(now, tz);
  return { date: inputs.date, minutes: Number(inputs.time.slice(0, 2)) * 60 + Number(inputs.time.slice(3, 5)) };
};

const atLocal = (date: string, time: string, tz: string): string | null => zonedDateTimeToInstant(date, time, tz);

/** Three hours from now, on the next full hour of the owner's clock, and only if that is still today. */
export function laterToday(now: string, tz: string): string | null {
  const local = localNow(now, tz);
  const hour = Math.ceil((local.minutes + 180) / 60);
  return hour > 23 ? null : atLocal(local.date, `${pad(hour)}:00`, tz);
}

export const tomorrowMorning = (now: string, tz: string): string | null => atLocal(addDays(localNow(now, tz).date, 1), REMINDER_MORNING, tz);

/** The coming Monday (never today) at 09:00. */
export function nextWeek(now: string, tz: string): string | null {
  const date = localNow(now, tz).date;
  return atLocal(addDays(date, 7 - weekdayIndex(date)), REMINDER_MORNING, tz);
}

export function reminderPresets(now: string, tz: string): readonly ReminderPreset[] {
  return [
    { id: 'later-today', label: 'Later today', at: laterToday(now, tz) },
    { id: 'tomorrow-morning', label: 'Tomorrow morning', at: tomorrowMorning(now, tz) },
    { id: 'next-week', label: 'Next week', at: nextWeek(now, tz) },
  ];
}

export type SnoozeChoice = '10-minutes' | '1-hour' | 'tomorrow';
export const SNOOZE_CHOICES: ReadonlyArray<{ readonly id: SnoozeChoice; readonly label: string }> = [
  { id: '10-minutes', label: '10 minutes' }, { id: '1-hour', label: '1 hour' }, { id: 'tomorrow', label: 'Tomorrow' },
];

/** The first choice follows the owner's snooze default (notification preferences, Milestone 1039; 10 minutes until they choose another). Its id stays `10-minutes`. */
export function snoozeChoices(defaultMinutes: number = DEFAULT_SNOOZE_MINUTES): ReadonlyArray<{ readonly id: SnoozeChoice; readonly label: string }> {
  const minutes = Number.isInteger(defaultMinutes) && defaultMinutes >= 1 ? defaultMinutes : DEFAULT_SNOOZE_MINUTES;
  return [{ id: '10-minutes', label: `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}` }, ...SNOOZE_CHOICES.slice(1)];
}
export const DEFAULT_SNOOZE_MINUTES = 10;

/** The instant a snooze choice ends: the default snooze (10 minutes unless the owner chose another) or an hour from now, or tomorrow at 09:00 in the owner's zone. */
export function snoozeUntil(choice: SnoozeChoice, now: string, tz: string, defaultMinutes: number = DEFAULT_SNOOZE_MINUTES): string {
  const nowMs = Date.parse(now);
  if (choice === '10-minutes') return new Date(nowMs + (Number.isInteger(defaultMinutes) && defaultMinutes >= 1 ? defaultMinutes : DEFAULT_SNOOZE_MINUTES) * MINUTE).toISOString();
  if (choice === '1-hour') return new Date(nowMs + 60 * MINUTE).toISOString();
  return tomorrowMorning(now, tz) ?? new Date(nowMs + DAY_MS).toISOString();
}

export interface PickedTime { readonly at: string | null; readonly error: string | null }

/** The instant of a date and a time the owner typed (the date-time inputs, read in the owner's zone), which must be in the future. */
export function pickedInstant(date: string, time: string, now: string, tz: string): PickedTime {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return { at: null, error: 'Pick a date and a time.' };
  const at = atLocal(date, time, tz);
  if (at === null) return { at: null, error: 'That is not a real date and time.' };
  return Date.parse(at) <= Date.parse(now) ? { at: null, error: 'Pick a time in the future.' } : { at, error: null };
}

/** The date and the `HH:mm` of an instant in the owner's zone, for a date-time input. */
export const inputsOfInstant = (at: string, tz: string): { date: string; time: string } => inputsFromDue(at, tz);

// ---- The time zone --------------------------------------------------------------------------------------------------------------------------------

/** Whether to offer rescheduling: the browser's zone differs from the owner's stored zone (both real zones). */
export const zoneDiffers = (browserTz: string, ownerTz: string | null): boolean => ownerTz !== null && browserTz !== ownerTz && isValidTimeZone(browserTz) && isValidTimeZone(ownerTz);

export type ZoneChange = 'first-seen' | 'changed' | 'same';

/** Compares the zone the browser reports now with the last one this browser remembered. The first sight of a zone only remembers it; a change is reported once and then remembered. */
export function detectZoneChange(current: string, lastSeen: string): ZoneChange {
  if (lastSeen === '') return 'first-seen';
  return current === lastSeen ? 'same' : 'changed';
}

// ---- Settings form --------------------------------------------------------------------------------------------------------------------------------

export const OFFSET_CHOICES: ReadonlyArray<{ readonly minutes: number; readonly label: string }> = [0, 5, 10, 15, 30, 60, 120, 1_440, 2_880, 10_080].map((minutes) => ({ minutes, label: formatOffset(minutes) }));

export interface SettingsForm {
  readonly offsets: readonly number[];
  readonly quietEnabled: boolean;
  readonly quietStart: string;
  readonly quietEnd: string;
  readonly timeZone: string;
}

export const DEFAULT_QUIET = { start: '22:00', end: '07:00' } as const;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export function formFromSettings(settings: SaveSphereReminderSettings): SettingsForm {
  const quiet = settings.quietHours;
  return {
    offsets: [...settings.defaultOffsetsMinutes].sort((a, b) => a - b),
    quietEnabled: quiet !== null,
    quietStart: quiet?.start ?? DEFAULT_QUIET.start,
    quietEnd: quiet?.end ?? DEFAULT_QUIET.end,
    timeZone: settings.ownerTimeZone,
  };
}

export function toggleOffset(offsets: readonly number[], minutes: number): readonly number[] {
  if (offsets.includes(minutes)) return offsets.filter((o) => o !== minutes);
  return [...offsets, minutes].sort((a, b) => a - b).slice(0, REMINDER_LIMIT_PER_ITEM);
}

/** The first problem with the form as a fixed sentence, or null. */
export function settingsProblem(form: SettingsForm): string | null {
  if (form.offsets.length > REMINDER_LIMIT_PER_ITEM) return `Choose at most ${REMINDER_LIMIT_PER_ITEM} reminder times.`;
  if (!isValidTimeZone(form.timeZone.trim())) return 'Enter a time zone name such as Europe/Paris or America/New_York.';
  if (form.quietEnabled) {
    if (!HHMM.test(form.quietStart) || !HHMM.test(form.quietEnd)) return 'Enter the quiet hours as times, for example 22:00 and 07:00.';
    if (form.quietStart === form.quietEnd) return 'The quiet hours start and end at the same time, so they would never be quiet. Pick two different times.';
  }
  return null;
}

/** The update the Hub receives for the form (all three settings, so the stored value is exactly what the form shows). Quiet hours are read in the owner's zone. */
export function updateFromForm(form: SettingsForm): SaveSphereReminderSettingsUpdate {
  const tz = form.timeZone.trim();
  return {
    defaultOffsetsMinutes: [...form.offsets],
    ownerTimeZone: tz,
    quietHours: form.quietEnabled ? { start: form.quietStart, end: form.quietEnd, tz } : null,
  };
}

export const sameForm = (a: SettingsForm, b: SettingsForm): boolean =>
  a.offsets.length === b.offsets.length && a.offsets.every((o, i) => o === b.offsets[i]) && a.quietEnabled === b.quietEnabled && a.timeZone.trim() === b.timeZone.trim()
  && (!a.quietEnabled || (a.quietStart === b.quietStart && a.quietEnd === b.quietEnd));

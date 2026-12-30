/**
 * The notification model (32-SS5, Milestone 1039; PD-260, PD-263, PD-264): the closed channels and kinds, the owner's preferences and their strict parser. Pure data and rules: no I/O, no clock, no host global
 * beyond `Intl` (a time zone is read by the delivery rules in `delivery.ts`). Milestones 1040 (desktop toasts, Android alarms) and 1041 (the email digest) build their senders on this model; none of them adds a rule here.
 *
 * Nothing in this folder ever carries item content. A notification is a COUNT and a deep link by id (`payload.ts`); the vault never produces one (`collect.ts`).
 *
 * **Defaults** (`defaultNotifyPreferences`): `pauseAll` off; in-app on for every kind (it is the bell and the Home panels, never an interruption); the desktop toast and the Android notification on for `reminder` and `task`
 * (a due time is what the owner asked to be told about) but off for `cards` and `review` (a daily nudge is the owner's choice to turn into an interruption); the email digest off (it also needs a connected mail account and
 * a send scope, Milestone 1041); quiet hours off (22:00 to 07:00 once on); snooze 10 minutes (the reminder default of the bell); the digest schedule daily at 08:00 and, for a weekly one, Monday.
 */

export const NOTIFY_CHANNELS = ['in-app', 'desktop-toast', 'android-notification', 'email-digest'] as const;
export type NotifyChannel = (typeof NOTIFY_CHANNELS)[number];

export const NOTIFY_KINDS = ['reminder', 'task', 'cards', 'review'] as const;
export type NotifyKind = (typeof NOTIFY_KINDS)[number];

export const DIGEST_CADENCES = ['daily', 'weekly'] as const;
export type DigestCadence = (typeof DIGEST_CADENCES)[number];

export const isNotifyChannel = (value: unknown): value is NotifyChannel => typeof value === 'string' && (NOTIFY_CHANNELS as readonly string[]).includes(value);
export const isNotifyKind = (value: unknown): value is NotifyKind => typeof value === 'string' && (NOTIFY_KINDS as readonly string[]).includes(value);

/** The snooze default, in whole minutes: one minute to one day. */
export const NOTIFY_SNOOZE_MINUTES = { min: 1, max: 1440, default: 10 } as const;

export interface NotifyChannelPreferences {
  enabled: boolean;
  kinds: Record<NotifyKind, boolean>;
}

export interface NotifyQuietHours {
  enabled: boolean;
  /** `HH:MM`, local time (the owner's or the device's zone, the caller passes it). */
  start: string;
  /** `HH:MM`. A window may span midnight; equal start and end mean none. */
  end: string;
}

/** The digest schedule. Data only here: Milestone 1041 builds the sender. */
export interface NotifyDigestSchedule {
  enabled: boolean;
  cadence: DigestCadence;
  /** `HH:MM`, local time. */
  time: string;
  /** ISO weekday for a weekly digest: 1 Monday to 7 Sunday. */
  weekday: number;
}

/** What guests do in what the owner shares (32-SS6, Milestone 1079, PD-279): whether it reaches the bell and the email digest. It has no toast or Android channel. */
export interface NotifyGuestActivity {
  bell: boolean;
  digest: boolean;
}

export interface NotifyPreferences {
  /** The global switch: nothing is delivered on any channel while it is on, and the bell says "Notifications are paused". */
  pauseAll: boolean;
  channels: Record<NotifyChannel, NotifyChannelPreferences>;
  quietHours: NotifyQuietHours;
  snoozeDefaultMinutes: number;
  digest: NotifyDigestSchedule;
  guestActivity: NotifyGuestActivity;
}

const kindsOf = (value: boolean | Readonly<Record<NotifyKind, boolean>>): Record<NotifyKind, boolean> =>
  typeof value === 'boolean' ? { reminder: value, task: value, cards: value, review: value } : { ...value };

export function defaultNotifyPreferences(): NotifyPreferences {
  return {
    pauseAll: false,
    channels: {
      'in-app': { enabled: true, kinds: kindsOf(true) },
      'desktop-toast': { enabled: true, kinds: kindsOf({ reminder: true, task: true, cards: false, review: false }) },
      'android-notification': { enabled: true, kinds: kindsOf({ reminder: true, task: true, cards: false, review: false }) },
      'email-digest': { enabled: false, kinds: kindsOf(true) },
    },
    quietHours: { enabled: false, start: '22:00', end: '07:00' },
    snoozeDefaultMinutes: NOTIFY_SNOOZE_MINUTES.default,
    digest: { enabled: false, cadence: 'daily', time: '08:00', weekday: 1 },
    guestActivity: { bell: true, digest: true },
  };
}

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const isNotifyTime = (value: unknown): value is string => typeof value === 'string' && HHMM.test(value);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (record: Record<string, unknown>, key: string): unknown => (Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined);
const bool = (value: unknown, fallback: boolean): boolean => (typeof value === 'boolean' ? value : fallback);
const time = (value: unknown, fallback: string): string => (isNotifyTime(value) ? value : fallback);

function clampSnooze(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(NOTIFY_SNOOZE_MINUTES.max, Math.max(NOTIFY_SNOOZE_MINUTES.min, Math.round(value)));
}

/**
 * Reads a stored or submitted preferences document. TOTAL and closed: it never throws, an unknown key at any level is dropped, a value of the wrong type or outside its range falls back to the default of that one
 * field (the rest of the document is kept), and a non-object is the defaults. The result is always a fresh, complete `NotifyPreferences`, so a caller never has to check a field.
 */
export function parseNotifyPreferences(raw: unknown): NotifyPreferences {
  const out = defaultNotifyPreferences();
  if (!isRecord(raw)) return out;
  out.pauseAll = bool(own(raw, 'pauseAll'), out.pauseAll);
  const channels = own(raw, 'channels');
  if (isRecord(channels)) {
    for (const channel of NOTIFY_CHANNELS) {
      const entry = own(channels, channel);
      if (!isRecord(entry)) continue;
      out.channels[channel].enabled = bool(own(entry, 'enabled'), out.channels[channel].enabled);
      const kinds = own(entry, 'kinds');
      if (isRecord(kinds)) for (const kind of NOTIFY_KINDS) out.channels[channel].kinds[kind] = bool(own(kinds, kind), out.channels[channel].kinds[kind]);
    }
  }
  const quiet = own(raw, 'quietHours');
  if (isRecord(quiet)) {
    out.quietHours = { enabled: bool(own(quiet, 'enabled'), out.quietHours.enabled), start: time(own(quiet, 'start'), out.quietHours.start), end: time(own(quiet, 'end'), out.quietHours.end) };
  }
  out.snoozeDefaultMinutes = clampSnooze(own(raw, 'snoozeDefaultMinutes'), out.snoozeDefaultMinutes);
  const guests = own(raw, 'guestActivity');
  if (isRecord(guests)) out.guestActivity = { bell: bool(own(guests, 'bell'), out.guestActivity.bell), digest: bool(own(guests, 'digest'), out.guestActivity.digest) };
  const digest = own(raw, 'digest');
  if (isRecord(digest)) {
    const cadence = own(digest, 'cadence');
    const weekday = own(digest, 'weekday');
    out.digest = {
      enabled: bool(own(digest, 'enabled'), out.digest.enabled),
      cadence: (DIGEST_CADENCES as readonly unknown[]).includes(cadence) ? (cadence as DigestCadence) : out.digest.cadence,
      time: time(own(digest, 'time'), out.digest.time),
      weekday: typeof weekday === 'number' && Number.isInteger(weekday) && weekday >= 1 && weekday <= 7 ? weekday : out.digest.weekday,
    };
  }
  return out;
}

/** A stable JSON text of the preferences (the keys are written in a fixed order), the form stored in the Hub `settings` row and the `savesphere.notify:preferences` key. */
export const encodeNotifyPreferences = (prefs: NotifyPreferences): string => JSON.stringify(parseNotifyPreferences(prefs));

/** Reads the stored text (or anything else): bad JSON is the defaults. */
export function decodeNotifyPreferences(text: unknown): NotifyPreferences {
  if (typeof text !== 'string') return parseNotifyPreferences(text);
  try {
    return parseNotifyPreferences(JSON.parse(text) as unknown);
  } catch {
    return defaultNotifyPreferences();
  }
}

export const notifyPreferencesEqual = (a: NotifyPreferences, b: NotifyPreferences): boolean => encodeNotifyPreferences(a) === encodeNotifyPreferences(b);

/** What the settings key `savesphere.notify:preferences` is called, and the Hub `settings` row that holds the owner's copy. */
export const NOTIFY_SETTING_KEY = 'savesphere.notify:preferences';
export const NOTIFY_SETTINGS_ROW = 'notify';

import { NOTIFY_CHANNELS, NOTIFY_KINDS, NOTIFY_LIST_PATH, NOTIFY_SNOOZE_MINUTES, buildNotificationPayload, filterCountsByPreferences } from '@dude-devtools/savesphere';
import type { NotifyAllCounts, NotifyChannel, NotifyKind, NotifyPreferences } from '@dude-devtools/savesphere';

/**
 * The pure model of the notification settings and the bell's summary (32-SS5, Milestone 1039; PD-260). No signal, no port and no clock of its own (`now` and the zone are passed), so every sentence and number is
 * testable without a component. Every sentence here is FIXED: no Hub or item text is interpolated, and a notification's own text is built only by `buildNotificationPayload`. The copy that changes as the next milestones
 * land (the desktop toast and Android notification in Milestone 1040, the email digest in 1041, now live) is in `CHANNEL_COPY` below, so a later milestone edits one table.
 */

export type NotifyHost = 'hub-web' | 'desktop' | 'other';

export const CHANNEL_LABELS: Readonly<Record<NotifyChannel, string>> = {
  'in-app': 'In the app (Home panels and the bell)',
  'desktop-toast': 'Desktop notifications (Windows toasts)',
  'android-notification': 'Android notifications',
  'email-digest': 'Email digest',
};

export const KIND_LABELS: Readonly<Record<NotifyKind, string>> = {
  reminder: 'Reminders',
  task: 'Tasks due',
  cards: 'Flashcards due',
  review: 'Items to review',
};

/** What each channel does, and where it is available. `{host}` ones say "not on this device" rather than hiding the row. */
export const CHANNEL_COPY: Readonly<Record<NotifyChannel, { readonly about: string; readonly hosts: readonly NotifyHost[]; readonly elsewhere: string | null; readonly pending: string | null }>> = {
  'in-app': { about: 'Counts in the Home panels and the bell. Quiet hours never apply here, because nothing interrupts you.', hosts: ['hub-web', 'desktop', 'other'], elsewhere: null, pending: null },
  'desktop-toast': {
    about: 'A Windows notification from the DUDE-DevTools desktop app while it is running. It says how many things are due and never shows a title. Nothing is shown while the app is closed; the bell shows what is due the next time it starts.',
    hosts: ['desktop'], elsewhere: 'Only in the Windows desktop app. This setting is kept and the desktop app follows it through settings sync.', pending: null,
  },
  'android-notification': {
    about: 'A notification on your Android phone, scheduled on the phone from your synced reminders. It says how many reminders are due and never shows a title. Timing is approximate unless you allow exact timing on the phone, and nothing arrives while the Android app is force-stopped; the bell shows what is overdue.',
    hosts: [], elsewhere: 'Only on the Android app. This setting is kept and the phone follows it through settings sync. Turning on notifications and exact timing is done on the phone (Settings > SaveSphere > Reminder notifications).', pending: null,
  },
  'email-digest': {
    about: 'A daily or weekly email your Hub sends from your own Gmail or Microsoft 365 account, to that same account. It has counts only and one link to your Hub: no titles and no excerpts. Choose the account and the schedule in the Email digest section below.',
    hosts: ['hub-web'], elsewhere: 'Sent by your Hub. Set it up from the web page your Hub serves; the kinds chosen here follow you through settings sync.', pending: null,
  },
};

export const NOTIFY_PAUSED_TEXT = 'Notifications are paused';
export const NOTIFY_PAUSED_HINT = 'Pause is on: nothing is counted, shown or sent on any channel. Turn it off in Settings.';
export const NOTIFY_PRIVACY_NOTE = 'Notifications never contain the title or text of a note, task or card: only how many things are due. A lock screen shows only the app name.';
export const NOTIFY_QUIET_NOTE = 'During quiet hours a desktop, Android or email notification waits until the window ends. Nothing is dropped, and the in-app counts are never held back.';
export const NOTIFY_UNAVAILABLE = 'Notification settings are available on the web page your Hub serves and on a desktop with SaveSphere enabled.';
export const NOTIFY_LOCAL_ONLY_NOTE = 'These settings are saved on this computer and follow you to your other devices through settings sync.';
export const NOTIFY_PREVIEW_NOTE = 'This is a preview. Nothing was sent.';
/** What a test preview says about delivery, one fixed sentence per closed reason. */
export const DELIVERY_REASON_TEXT: Readonly<Record<'ok' | 'paused' | 'channel-off' | 'kind-off' | 'digest-off' | 'quiet-hours', string>> = {
  ok: 'With your settings this would be delivered now.',
  paused: 'With your settings this would not be delivered: notifications are paused.',
  'channel-off': 'With your settings this would not be delivered: this channel is off.',
  'kind-off': 'With your settings this would not be delivered: this kind of notification is off on this channel.',
  'digest-off': 'With your settings this would not be delivered: the digest schedule is off.',
  'quiet-hours': 'With your settings this would wait until quiet hours end.',
};
export const SETTINGS_PATH = '/settings/savesphere';

/** Said when the operating system refused a desktop notification (unsupported, switched off or failed): nothing is lost, the bell has it (Milestone 1040). */
export const TOAST_BLOCKED_TEXT = 'Desktop notifications are blocked by the system; reminders still appear in the bell.';
export const TOAST_BLOCKED_HINT = 'Turn them on for DUDE-DevTools in Windows Settings > System > Notifications.';

export interface ToastStatusLine {
  readonly blocked: boolean;
  readonly text: string;
  /** A second fixed sentence (what to do, or when the last one was shown). */
  readonly detail: string | null;
}

/**
 * The line under the desktop notification row, from the Agent's counters (`savesphere.notify.status`): counts and a time only, never a notification's text. Null until the Agent has attempted a toast, so a desktop
 * that has not shown one says nothing it cannot know.
 */
export function toastStatusLine(status: { supported: boolean; deniedCount: number; lastFiredAt?: string } | null, locale?: string): ToastStatusLine | null {
  if (status === null) return null;
  const refused = status.deniedCount > 0 ? `${status.deniedCount} ${status.deniedCount === 1 ? 'notification was' : 'notifications were'} refused since the app started.` : null;
  if (!status.supported) return { blocked: true, text: TOAST_BLOCKED_TEXT, detail: refused === null ? TOAST_BLOCKED_HINT : `${refused} ${TOAST_BLOCKED_HINT}` };
  const at = status.lastFiredAt === undefined ? null : new Date(status.lastFiredAt);
  if (at === null || Number.isNaN(at.getTime())) return refused === null ? null : { blocked: false, text: 'Desktop notifications work again.', detail: refused };
  return { blocked: false, text: `The last desktop notification was shown ${new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(at)}.`, detail: refused };
}

export interface ChannelRowView {
  readonly channel: NotifyChannel;
  readonly label: string;
  readonly about: string;
  /** True where this client can deliver on the channel itself. */
  readonly here: boolean;
  /** A sentence when the channel is not delivered by this client (or not yet), else null. */
  readonly note: string | null;
}

export function channelRows(host: NotifyHost): ChannelRowView[] {
  return NOTIFY_CHANNELS.map((channel) => {
    const copy = CHANNEL_COPY[channel];
    const here = copy.hosts.includes(host) && copy.pending === null;
    const note = copy.hosts.includes(host) ? copy.pending : copy.elsewhere ?? copy.pending;
    return { channel, label: CHANNEL_LABELS[channel], about: copy.about, here, note };
  });
}

export const SNOOZE_BOUNDS = NOTIFY_SNOOZE_MINUTES;

/** A whole number of minutes from a text box, clamped to the bounds; an unreadable box keeps `fallback`. */
export function snoozeFromInput(text: string, fallback: number): number {
  const n = Number(text);
  if (text.trim() === '' || !Number.isFinite(n)) return fallback;
  return Math.min(SNOOZE_BOUNDS.max, Math.max(SNOOZE_BOUNDS.min, Math.round(n)));
}

export const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;

/** One summary row of the bell: a count with the fixed sentence of its kind and the list it opens. */
export interface BellSummaryRow {
  readonly kind: NotifyKind;
  readonly count: number;
  readonly text: string;
  readonly path: string;
}

export interface BellModel {
  readonly paused: boolean;
  /** The reminders the bell may list (the in-app channel allows the kind and notifications are not paused). */
  readonly showReminders: boolean;
  readonly reminderCount: number;
  /** Tasks, flashcards and items to review, only those with a count and allowed in-app. */
  readonly summary: readonly BellSummaryRow[];
  readonly total: number;
  readonly label: string;
  /** A count sentence for a screen reader, or '' when nothing is due. */
  readonly announcement: string;
}

/**
 * The bell's content from the counts its stores hold and the preferences. The in-app channel ignores quiet hours but honours the pause and the per-kind switches (`filterCountsByPreferences`). The label and the
 * announcement come from the content-free payload builder, so a title cannot reach a screen reader.
 */
export function bellModel(prefs: NotifyPreferences, counts: Partial<NotifyAllCounts>, now: string, tz: string): BellModel {
  const filtered = filterCountsByPreferences(prefs, 'in-app', counts, now, tz);
  const allowed = filtered.counts;
  const total = NOTIFY_KINDS.reduce((sum, kind) => sum + allowed[kind], 0);
  const payload = buildNotificationPayload({ channel: 'in-app', counts: allowed });
  const summary: BellSummaryRow[] = (['task', 'cards', 'review'] as const)
    .filter((kind) => allowed[kind] > 0)
    .map((kind) => ({ kind, count: allowed[kind], text: buildNotificationPayload({ channel: 'in-app', counts: { [kind]: allowed[kind] } })!.text, path: NOTIFY_LIST_PATH[kind] }));
  const onlyReminders = payload !== null && payload.kind === 'reminder';
  return {
    paused: prefs.pauseAll,
    showReminders: !prefs.pauseAll && filtered.reasons.reminder === 'ok',
    reminderCount: allowed.reminder,
    summary,
    total,
    label: total === 0 ? 'Reminders' : onlyReminders ? `Reminders, ${total} due` : `Notifications, ${total} need your attention`,
    announcement: payload === null ? '' : `${payload.text}.`,
  };
}

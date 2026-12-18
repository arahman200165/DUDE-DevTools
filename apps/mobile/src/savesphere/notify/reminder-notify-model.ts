import type { AlarmStatus } from './alarm-native';

/**
 * The words of Settings > SaveSphere > Reminder notifications on Android (32-SS5, Milestone 1040; PD-260, spike 1004). Pure: the screen only renders what this returns. Every sentence is fixed text with a number in it;
 * there is no title, text or property of an item anywhere, and the lateness of the inexact tier and the force-stop limit are stated, not hidden.
 */

export const INEXACT_TIMING_TEXT = 'Timing: approximate. A reminder can arrive late, by up to about three quarters of the time that was left when it was set (about 45 seconds for a one-minute lead, much longer for a reminder set hours ahead).';
export const EXACT_TIMING_TEXT = 'Timing: exact, to the minute. You allowed this in Android\'s Alarms & reminders settings.';
export const FORCE_STOP_TEXT = 'If you force-stop the app, or your phone\'s battery saver puts it to sleep, no reminder arrives until you open it again. Reminders you missed show in the bell as overdue; none is lost.';
export const PRIVACY_TEXT = 'A notification says only how many reminders are due, never a title, and a locked screen shows only the app name. Pause, quiet hours and which reminders notify follow your notification settings, which reach this phone through settings sync.';
export const PERMISSION_BUTTON = 'Turn on reminder notifications';
export const EXACT_SWITCH_ON = 'Exact timing is on';
export const EXACT_SWITCH_OFF = 'Use exact timing';

export interface ReminderNotifyView {
  readonly headline: string;
  readonly headlineTone: 'ok' | 'warn';
  /** The permission button is offered (notifications are off). */
  readonly showPermissionButton: boolean;
  readonly timing: string;
  /** The exact-timing control: what it says and what pressing it does. */
  readonly exact: { readonly label: string; readonly action: 'enable' | 'disable'; readonly note: string | null } | null;
  readonly denied: string | null;
  readonly lines: readonly string[];
}

const reminders = (n: number): string => `${n} ${n === 1 ? 'reminder' : 'reminders'}`;

/** `overdue` is the number of reminders that are due now (the bell's count). `status` is null while the module has not answered (or is absent). */
export function describeReminderNotifications(status: AlarmStatus | null, overdue: number): ReminderNotifyView {
  if (status === null) {
    return { headline: `Reminder notifications are not available in this build. Reminders appear in the bell, ${overdue} overdue.`, headlineTone: 'warn', showPermissionButton: false, timing: '', exact: null, denied: null, lines: [FORCE_STOP_TEXT] };
  }
  const exactActive = status.tier === 'exact';
  const exactLimited = status.exactOptIn && !status.exactAvailable;
  const headline = status.notificationsAllowed
    ? 'Reminder notifications are on.'
    : `Notifications are off; reminders appear in the bell, ${overdue} overdue.`;
  const exact = {
    label: status.exactOptIn ? EXACT_SWITCH_ON : EXACT_SWITCH_OFF,
    action: status.exactOptIn ? 'disable' as const : 'enable' as const,
    note: exactLimited ? 'Exact timing is chosen but Android has not allowed it for this app. Turn on "Alarms & reminders" for DUDE-DevTools; until then reminders use approximate timing.' : null,
  };
  const denied = status.deniedCount > 0 ? `Android blocked ${reminders(status.deniedCount)} from notifying since this count was last cleared.` : null;
  return {
    headline, headlineTone: status.notificationsAllowed ? 'ok' : 'warn', showPermissionButton: !status.notificationsAllowed,
    timing: exactActive ? EXACT_TIMING_TEXT : INEXACT_TIMING_TEXT, exact, denied, lines: [FORCE_STOP_TEXT, PRIVACY_TEXT],
  };
}

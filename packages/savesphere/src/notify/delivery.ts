import { inQuietHours, quietHoursEndMs } from '../reminder.js';
import type { QuietHours } from '../reminder.js';
import { isNotifyChannel, isNotifyKind } from './model.js';
import type { NotifyChannel, NotifyKind, NotifyPreferences } from './model.js';

/**
 * Whether a notification of one kind may be delivered on one channel right now (32-SS5, Milestone 1039; PD-260). Pure: the clock and the zone are arguments.
 *
 * Order of the rules, the first that applies decides: `paused` (the global switch), `channel-off`, `kind-off`, `digest-off` (the email digest schedule is off, Milestone 1041 sends only on its schedule), then quiet hours.
 * **Quiet hours apply to the desktop toast, the Android notification and the email digest and NEVER to the in-app channel** (the bell and the Home panels are read when the owner looks, they do not interrupt). A
 * delivery inside quiet hours is DEFERRED to the end of the window, never dropped: `deferUntil` is that instant.
 */

export const NOTIFY_DECISION_REASONS = ['ok', 'paused', 'channel-off', 'kind-off', 'digest-off', 'quiet-hours'] as const;
export type NotifyDecisionReason = (typeof NOTIFY_DECISION_REASONS)[number];

export interface NotifyDecision {
  deliver: boolean;
  /** Present only for `quiet-hours`: the first instant outside the window. */
  deferUntil?: Date;
  reason: NotifyDecisionReason;
}

export type NotifyInstant = Date | number | string;

const msOf = (now: NotifyInstant): number => (now instanceof Date ? now.getTime() : typeof now === 'number' ? now : Date.parse(now));

/** The host's IANA zone, the default when a caller names none. */
export function hostTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

const quietOf = (prefs: NotifyPreferences, tz: string): QuietHours | undefined =>
  prefs.quietHours.enabled ? { start: prefs.quietHours.start, end: prefs.quietHours.end, tz } : undefined;

/**
 * True when `now` is inside the owner's quiet window, read as local wall time in `tz` (so a DST change never moves the window), across midnight when the window does. `false` when quiet hours are off, start equals end,
 * or the instant is unreadable. This is the window only: `decideDelivery` decides which channels it applies to.
 */
export function isInQuietHours(prefs: NotifyPreferences, now: NotifyInstant, tz: string = hostTimeZone()): boolean {
  return inQuietHours(msOf(now), quietOf(prefs, tz));
}

export function decideDelivery(prefs: NotifyPreferences, channel: NotifyChannel, kind: NotifyKind, now: NotifyInstant, tz: string = hostTimeZone()): NotifyDecision {
  if (prefs.pauseAll) return { deliver: false, reason: 'paused' };
  if (!isNotifyChannel(channel) || !isNotifyKind(kind)) return { deliver: false, reason: !isNotifyChannel(channel) ? 'channel-off' : 'kind-off' };
  const entry = prefs.channels[channel];
  if (!entry.enabled) return { deliver: false, reason: 'channel-off' };
  if (!entry.kinds[kind]) return { deliver: false, reason: 'kind-off' };
  if (channel === 'email-digest' && !prefs.digest.enabled) return { deliver: false, reason: 'digest-off' };
  if (channel !== 'in-app') {
    const ms = msOf(now);
    const quiet = quietOf(prefs, tz);
    if (inQuietHours(ms, quiet)) return { deliver: false, deferUntil: new Date(quietHoursEndMs(ms, quiet)), reason: 'quiet-hours' };
  }
  return { deliver: true, reason: 'ok' };
}

/** `decideDelivery(...).deliver`. */
export const channelAllows = (prefs: NotifyPreferences, channel: NotifyChannel, kind: NotifyKind, now: NotifyInstant, tz?: string): boolean => decideDelivery(prefs, channel, kind, now, tz).deliver;

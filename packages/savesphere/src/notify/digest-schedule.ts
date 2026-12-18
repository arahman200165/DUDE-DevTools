import { localDateOf } from '../journal.js';
import { zonedDateTimeToInstant } from '../task.js';
import type { NotifyPreferences } from './model.js';

/**
 * When the email digest is next due (32-SS5, Milestone 1041; PD-260). Pure: the clock, the zone and the baseline are arguments, no I/O.
 *
 * A digest has SLOTS: with a daily cadence one per local calendar day at `digest.time`, with a weekly one a slot only on the ISO weekday `digest.weekday`. Times are read as WALL time in `tz`, so a DST change never moves a
 * slot (a time in a spring-forward gap resolves to the first instant after the gap, one that occurs twice to its first occurrence: `zonedDateTimeToInstant`).
 *
 * `since` is the BASELINE: the instant of the last send, or, when nothing has been sent yet, the instant the schedule was last turned on or changed (the caller stores it; a schedule turned on at 09:00 does not send for
 * the 08:00 slot that had already passed). The answer is the earliest slot strictly after `since`:
 * - at or before `now`: the digest is DUE. A Hub that was down across several slots finds the same earliest slot, sends ONCE and stores the send instant as the new baseline, so the next answer is the first slot after
 *   that instant: **at most one catch-up, never one per missed slot**;
 * - after `now`: the next scheduled send.
 * `null` when the schedule is off. This function does not read quiet hours, the pause switch or the channel switches (`decideDelivery('email-digest')` and `collectDueCounts` do: a digest that falls inside quiet hours is
 * deferred to the window's end by the sender, not dropped, and one that finds nothing due is not sent).
 */

const DAY_MS = 86_400_000;
/** The scan never looks back further than this: a weekly slot is always inside it, so an older baseline still finds a missed slot. */
const SCAN_BACK_DAYS = 9;
const SCAN_FORWARD_DAYS = 9;

const msOf = (value: string | number | Date): number => (value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value));

/** ISO weekday of a `YYYY-MM-DD` date: 1 Monday to 7 Sunday. */
function isoWeekdayOf(date: string): number {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
}

const shiftDate = (date: string, days: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** The slot instants (epoch ms, ascending) of the schedule between two local dates, inclusive. */
export function digestSlots(prefs: NotifyPreferences, tz: string, fromDate: string, toDate: string): number[] {
  const out: number[] = [];
  for (let date = fromDate, guard = 0; date <= toDate && guard < 64; date = shiftDate(date, 1), guard += 1) {
    if (prefs.digest.cadence === 'weekly' && isoWeekdayOf(date) !== prefs.digest.weekday) continue;
    const instant = zonedDateTimeToInstant(date, prefs.digest.time, tz);
    if (instant !== null) out.push(Date.parse(instant));
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

export function nextDigestAt(prefs: NotifyPreferences, tz: string, since: string | number | Date, now: string | number | Date): Date | null {
  if (!prefs.digest.enabled) return null;
  const nowMs = msOf(now);
  let sinceMs = msOf(since);
  if (Number.isNaN(nowMs)) return null;
  // An unreadable baseline is treated as "now": nothing is due, the next slot after now is answered (the caller then stores a real baseline).
  if (Number.isNaN(sinceMs)) sinceMs = nowMs;
  const todayLocal = localDateOf(nowMs, tz);
  const sinceLocal = localDateOf(Math.min(sinceMs, nowMs), tz);
  const oldest = shiftDate(todayLocal, -SCAN_BACK_DAYS);
  const from = shiftDate(sinceLocal > oldest ? sinceLocal : oldest, -1);
  const slots = digestSlots(prefs, tz, from, shiftDate(todayLocal, SCAN_FORWARD_DAYS));
  // A baseline older than the scan window has certainly missed a slot (the window holds at least one of any cadence): the earliest slot the scan sees stands for it.
  const baseline = sinceLocal < oldest ? Number.NEGATIVE_INFINITY : sinceMs;
  const next = slots.find((slot) => slot > baseline);
  return next === undefined ? null : new Date(next);
}

/** True when the digest is due at `now` for this baseline (`nextDigestAt` is at or before `now`). */
export function digestDue(prefs: NotifyPreferences, tz: string, since: string | number | Date, now: string | number | Date): boolean {
  const next = nextDigestAt(prefs, tz, since, now);
  return next !== null && next.getTime() <= msOf(now);
}

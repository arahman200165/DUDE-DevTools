import { bucketOf, defaultLocalDateOf } from '@dude-devtools/savesphere/task';
import { DEFAULT_ALL_DAY_TIME, effectiveInstantMs, deliverAt, dueInstantOf } from '@dude-devtools/savesphere/reminder';
import type { QuietHours, Reminder, ReminderState } from '@dude-devtools/savesphere/reminder';
import { decideDelivery } from '@dude-devtools/savesphere/notify/delivery';
import type { NotifyPreferences } from '@dude-devtools/savesphere/notify/model';

/**
 * The plan of the Android reminder alarms (32-SS5, Milestone 1040; PD-260, PD-264). Pure: the clock, the zone, the preferences and the rows are arguments. It decides WHICH reminders are armed with the operating system
 * and AT WHICH INSTANT, and which are already due, with the portable rules only (`deliverAt` and the reminder quiet window, `decideDelivery` for the `android-notification` channel: pause, channel, kind and the notify quiet
 * hours, which DEFER and never drop). Content never leaves this file: the output is ids and instants (and the item ids a deep link may name).
 *
 * The Kotlin twin (`ReminderPlanner` in `modules/dude-devtools-alarms`) re-runs the same rules at boot from the same local rows; `alarm-golden.spec.ts` and the checked-in `planner-golden.json` fail if the two drift.
 *
 * **Never planned:** a reminder whose item is not a live, unarchived, unconflicted, non-vault item (the replica holds no vault item, and a vault type is refused anyway); a fired or dismissed reminder; a reminder a channel
 * rule blocks (it stays pending and shows in the bell).
 *
 * **Tasks, cards and review** (32-SS6, Milestone 1109, PD-290) are planned here only (`planNudges`): an alarm carries a kind, a count and at most one item id, and the module shows exactly that without recounting. The replica changes
 * only while the app is on screen (PD-096), which is when the plan is made again.
 */

/** The nearest reminders armed at one time. Android allows many alarms, but the inexact quota under Doze is a handful per hour (`allow_while_idle_compat_quota=7`), and a reminder that is not armed is re-planned at the next start or sync. */
export const ALARM_ARM_CAP = 64;
export const ALARM_CHANNEL = 'android-notification' as const;

/** A reminder joined with the item it is on (the local replica read). */
export interface ArmableReminder {
  readonly id: string;
  readonly itemId: string;
  readonly itemType: string;
  readonly kind: Reminder['kind'];
  readonly at: string;
  readonly state: ReminderState;
  readonly snoozedUntil: string | null;
  readonly trashedAt: string | null;
  readonly archived: boolean;
  readonly conflictOf: string | null;
}

export interface AlarmEntry { readonly id: string; readonly at: string }

export interface AlarmPlan {
  /** The alarms to arm, soonest first, at most `ALARM_ARM_CAP`. */
  readonly arm: readonly AlarmEntry[];
  /** Reminders whose delivery instant has passed and that a channel may show now, soonest first. */
  readonly dueIds: readonly string[];
  /** The items of those reminders (the deep link names one only when exactly one reminder is due). */
  readonly dueItemIds: readonly string[];
  /** Pending or snoozed reminders a preference stops on this channel (paused, channel or kind off). */
  readonly blocked: number;
}

export interface AlarmPlanInput {
  readonly reminders: readonly ArmableReminder[];
  readonly prefs: NotifyPreferences;
  /** An ISO instant. */
  readonly now: string;
  /** The device zone: where the notify quiet hours are read. */
  readonly tz: string;
  /** The reminder settings' own quiet window (none on Android until the owner's settings are synced). */
  readonly reminderQuietHours?: QuietHours;
  readonly cap?: number;
}

/** Whether a reminder may ever produce an alarm or a notification (PD-264). */
export function isArmable(row: ArmableReminder): boolean {
  return row.trashedAt === null && !row.archived && row.conflictOf === null && !row.itemType.startsWith('vault') && (row.state === 'pending' || row.state === 'snoozed');
}

const MAX_DEFERRALS = 4;

/** The instant a reminder is delivered on the Android channel, or `null` when a preference blocks it. Quiet hours move it to the end of the window (repeatedly, for windows that touch each other). */
export function androidDeliveryMs(row: ArmableReminder, prefs: NotifyPreferences, tz: string, reminderQuietHours?: QuietHours): number | null {
  const reminder: Reminder = { id: row.id, itemId: row.itemId, kind: row.kind, at: row.at, state: row.state, ...(row.snoozedUntil === null ? {} : { snoozedUntil: row.snoozedUntil }), updatedAt: row.at };
  if (Number.isNaN(effectiveInstantMs(reminder))) return null;
  const base = deliverAt(reminder, reminderQuietHours);
  if (base === null) return null;
  let ms = Date.parse(base);
  for (let i = 0; i < MAX_DEFERRALS; i++) {
    const decision = decideDelivery(prefs, ALARM_CHANNEL, 'reminder', ms, tz);
    if (decision.deliver) return ms;
    if (decision.reason !== 'quiet-hours' || decision.deferUntil === undefined || decision.deferUntil.getTime() <= ms) return null;
    ms = decision.deferUntil.getTime();
  }
  return null;
}

export function planAlarms(input: AlarmPlanInput): AlarmPlan {
  const nowMs = Date.parse(input.now);
  const cap = Math.max(0, Math.min(ALARM_ARM_CAP, Math.trunc(input.cap ?? ALARM_ARM_CAP)));
  const planned: Array<{ row: ArmableReminder; ms: number }> = [];
  let blocked = 0;
  if (!Number.isNaN(nowMs)) {
    for (const row of input.reminders) {
      if (!isArmable(row)) continue;
      let ms = androidDeliveryMs(row, input.prefs, input.tz, input.reminderQuietHours);
      if (ms === null) { blocked++; continue; }
      if (ms <= nowMs) {
        // Already past: it is shown now unless `now` itself is inside the quiet window, in which case it waits for the window's end (deferred, never dropped).
        const now = decideDelivery(input.prefs, ALARM_CHANNEL, 'reminder', nowMs, input.tz);
        if (!now.deliver) {
          if (now.reason !== 'quiet-hours' || now.deferUntil === undefined) { blocked++; continue; }
          ms = now.deferUntil.getTime();
        }
      }
      planned.push({ row, ms });
    }
  }
  const order = (a: { row: ArmableReminder; ms: number }, b: { row: ArmableReminder; ms: number }): number => a.ms - b.ms || (a.row.id < b.row.id ? -1 : a.row.id > b.row.id ? 1 : 0);
  planned.sort(order);
  const due = planned.filter((p) => p.ms <= nowMs);
  const future = planned.filter((p) => p.ms > nowMs);
  return {
    arm: future.slice(0, cap).map((p) => ({ id: p.row.id, at: new Date(p.ms).toISOString() })),
    dueIds: due.map((p) => p.row.id),
    dueItemIds: due.map((p) => p.row.itemId),
    blocked,
  };
}

/** What the local replica holds that can come due, besides reminders: ids and instants only. */
export interface ArmableDue {
  readonly tasks: ReadonlyArray<{ readonly itemId: string; readonly due: string }>;
  readonly cards: ReadonlyArray<{ readonly itemId: string; readonly due: string }>;
}

export type NudgeKind = 'task' | 'cards' | 'review';
/** One alarm for a kind: at `at` there are `count` things of it due; `itemId` only when the notification may open that one item. */
export interface Nudge { readonly id: string; readonly at: string; readonly kind: NudgeKind; readonly count: number; readonly itemId: string | null }

/** The next instants armed per kind. A later one is planned at the next start or sync. */
export const NUDGES_PER_KIND = 8;

export interface NudgePlanInput {
  readonly due: ArmableDue;
  /** The resurfacing candidates of `atMs` (the next local midnight): they come due together then. */
  readonly review: { readonly atMs: number; readonly itemIds: readonly string[] } | null;
  readonly prefs: NotifyPreferences;
  readonly now: string;
  readonly tz: string;
}

/** The next local midnight after `nowMs` in `tz`. */
export function nextLocalMidnightMs(nowMs: number, tz: string): number {
  const today = defaultLocalDateOf(new Date(nowMs).toISOString(), tz);
  const next = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return dueInstantOf(next, tz, '00:00') ?? nowMs + 86_400_000;
}

/**
 * When an open task is announced, or null for an unreadable value. A date-only due is announced at the portable all-day time (09:00, the time an all-day task is reminded at), so nothing rings at
 * midnight; a timed due counts from the start of its local due day (the portable `bucketOf` says `today` from then). The owner's own all-day time is not synced to the phone.
 */
function taskDueMs(due: string, now: string, tz: string): number | null {
  if (bucketOf({ status: 'todo', due }, now, tz) === 'no-date') return null;
  return due.length === 10 ? dueInstantOf(due, tz, DEFAULT_ALL_DAY_TIME) : dueInstantOf(defaultLocalDateOf(due, tz), tz, '00:00');
}

export function planNudges(input: NudgePlanInput): Nudge[] {
  const nowMs = Date.parse(input.now);
  if (Number.isNaN(nowMs)) return [];
  const task: Array<{ itemId: string; ms: number }> = [];
  for (const row of input.due.tasks) {
    const ms = taskDueMs(row.due, input.now, input.tz);
    if (ms !== null) task.push({ itemId: row.itemId, ms });
  }
  const cards = input.due.cards.map((row) => ({ itemId: row.itemId, ms: Date.parse(row.due) })).filter((row) => !Number.isNaN(row.ms));
  const review = input.review === null ? [] : [...new Set(input.review.itemIds)].map((itemId) => ({ itemId, ms: input.review!.atMs }));

  const out: Nudge[] = [];
  for (const [kind, rows] of [['task', task], ['cards', cards], ['review', review]] as const) {
    const sorted = [...rows].sort((a, b) => a.ms - b.ms);
    const instants: number[] = [];
    for (const row of sorted) {
      // Quiet hours defer to the end of the window, so several due instants can share one alarm; a thing whose window has not ended yet is still announced then.
      const decision = decideDelivery(input.prefs, ALARM_CHANNEL, kind, row.ms, input.tz);
      const at = decision.deliver ? row.ms : decision.deferUntil?.getTime();
      if (at === undefined) break;
      if (at <= nowMs || instants.at(-1) === at) continue;
      if (instants.length === NUDGES_PER_KIND) break;
      instants.push(at);
    }
    for (const at of instants) {
      const due = sorted.filter((row) => row.ms <= at);
      out.push({ id: `due:${kind}:${at}`, at: new Date(at).toISOString(), kind, count: due.length, itemId: due.length === 1 && kind !== 'cards' ? due[0]!.itemId : null });
    }
  }
  return out;
}

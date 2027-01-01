import { decodeNotifyPreferences, parseNotifyPreferences } from '@dude-devtools/savesphere/notify/model';
import type { NotifyPreferences } from '@dude-devtools/savesphere/notify/model';
import { nextLocalMidnightMs, planAlarms, planNudges } from './alarm-plan';
import type { AlarmPlan, ArmableDue, ArmableReminder, Nudge } from './alarm-plan';
import type { AlarmNativePort, AlarmStatus, ArmReport } from './alarm-native';

/**
 * The foreground half of the Android reminder alarms (32-SS5, Milestone 1040; PD-260, PD-096). When the app starts, returns to the foreground or the replica changes (a sync round, a local edit), it plans the alarms
 * from the replica with the portable rules (`planAlarms`, `planNudges`) and hands the module a bounded `[{id, at}]` of reminders and `[{id, at, kind, count, itemId}]` of tasks, cards and review. **Content never crosses the bridge, only ids, instants, kind words and counts.** Nothing runs in the background and
 * nothing syncs here: the receivers of the module re-read the same local rows themselves when an alarm fires or the device boots (no network I/O).
 */

export interface ReminderAlarmDeps {
  readonly native: AlarmNativePort;
  /** The armable reminders (the replica's `armableReminders()`). */
  readonly reminders: () => Promise<readonly ArmableReminder[]>;
  /** The open tasks and the cards that can come due (the replica's `armableDue()`). */
  readonly due: () => Promise<ArmableDue>;
  /** The item ids the resurfacing engine offers for review at `atIso`. Read only when review notifications are on. */
  readonly review: (atIso: string, tz: string) => Promise<readonly string[]>;
  /** The stored `savesphere.notify:preferences` value (any shape; read through the closed parser). */
  readonly preferences: () => Promise<unknown>;
  readonly now: () => Date;
  readonly timeZone: () => string;
}

export interface RearmResult { readonly plan: AlarmPlan; readonly nudges: readonly Nudge[]; readonly report: ArmReport; readonly status: AlarmStatus }

/** The notify preferences as a settings value: the document itself, or its JSON text (both forms exist in the wild); anything else is the defaults. */
export function readPreferences(value: unknown): NotifyPreferences {
  return typeof value === 'string' ? decodeNotifyPreferences(value) : parseNotifyPreferences(value);
}

export function createReminderAlarms(deps: ReminderAlarmDeps) {
  let flight: Promise<RearmResult | null> | null = null;
  let again = false;
  let override: boolean | undefined;

  async function once(): Promise<RearmResult | null> {
    try {
      const before = deps.native.status();
      const prefs = readPreferences(await deps.preferences());
      const now = deps.now().toISOString();
      const tz = deps.timeZone();
      const plan = planAlarms({ reminders: await deps.reminders(), prefs, now, tz });
      let review: { atMs: number; itemIds: readonly string[] } | null = null;
      const channel = prefs.channels['android-notification'];
      if (!prefs.pauseAll && channel.enabled && channel.kinds.review) {
        const atMs = nextLocalMidnightMs(Date.parse(now), tz);
        // A resurfacing read that fails leaves review out; reminders, tasks and cards are still armed.
        try { review = { atMs, itemIds: await deps.review(new Date(atMs).toISOString(), tz) }; } catch { review = null; }
      }
      const nudges = planNudges({ due: await deps.due(), review, prefs, now, tz });
      const exactOptIn = override ?? before.exactOptIn;
      override = undefined;
      const report = deps.native.arm(JSON.stringify(plan.arm), exactOptIn, JSON.stringify(nudges));
      return { plan, nudges, report, status: deps.native.status() };
    } catch {
      // A plan that could not be made leaves the alarms as they were; the receivers re-read the same rows when one fires.
      return null;
    }
  }

  return {
    /** Plans and arms; concurrent calls are folded into one run followed by one more. `exactOptIn` records the owner's choice (undefined keeps it). */
    rearm(options: { exactOptIn?: boolean } = {}): Promise<RearmResult | null> {
      if (options.exactOptIn !== undefined) override = options.exactOptIn;
      if (flight !== null) { again = true; return flight; }
      flight = (async () => {
        let result = await once();
        while (again) { again = false; result = await once(); }
        return result;
      })().finally(() => { flight = null; });
      return flight;
    },
  };
}

export type ReminderAlarms = ReturnType<typeof createReminderAlarms>;

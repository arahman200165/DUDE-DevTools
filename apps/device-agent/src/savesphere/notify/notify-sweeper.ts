import { DEFAULT_ALL_DAY_TIME, buildNotificationPayload, collectDueCounts, dueInstantOf, hostTimeZone, localDateOf } from '@dude-devtools/savesphere';
import type { NotifyPreferences } from '@dude-devtools/savesphere';
import type { NotifyReportEvent, SaveSphereNotifyStatus, SaveSphereToastRequest } from '@dude-devtools/contracts';
import { dueIdsOf, nextReminderMs } from './notify-snapshot.js';
import type { NotifySnapshot } from './notify-snapshot.js';

/**
 * The desktop reminder sweeper (32-SS5, Milestone 1040, PD-260, PD-264): a small scheduler in the resident Agent that computes what is due from the replica and asks Electron main to raise ONE content-free toast.
 *
 * - **What it decides.** Each sweep reads a snapshot (ids, types, flags, instants; no title), runs the portable `collectDueCounts` for the `desktop-toast` channel with the owner's preferences (the pause, the channel and
 *   kind switches and quiet hours all come from `decideDelivery` inside it) and builds the payload ONLY with `buildNotificationPayload`. The toast request is the fixed title, one of the closed sentences with a count, and a
 *   path link; there is no field a title could travel in (the sentinel spec runs a replica full of sentinel titles through this very path).
 * - **When.** Timer-driven, never polling: the next wake is the earliest of the next reminder or card due instant, today's 09:00 (a task's date-only due is counted from then, as on Android), the next local midnight and the end of quiet hours when
 *   something was deferred, capped at 15 minutes so a missed signal costs at most that. It also recomputes when the replica changes or finishes a sync, when a desktop connects, when preferences may have changed and
 *   when the machine resumes (`resume` report from main). A timer that fires late (suspend, a clock jump either way) is just a sweep: nothing is remembered about elapsed time.
 * - **Idempotent.** Each due thing has a key (reminder id and its due instant, task and due, card and due); a toast goes out only when a delivered kind has a key that was not announced before, and every key of the
 *   delivered kinds is then remembered (bounded). Nothing is ever dropped by quiet hours or the pause: those keys stay unannounced and are announced when allowed. The memory is kept in the Device State Store
 *   (`meta`, Milestone 1102), so an Agent restart does not announce the same batch again. No store migration. With no desktop connected there is nobody to raise the toast, so nothing is remembered and the next sweep tries again.
 * - **Reports.** Main says what happened (`shown`, `denied` when the system could not show it, `resume`). Shown toasts and denials are counted and reported to the Hub's
 *   audit (`notification-shown`, `permission-denied`) with the device credential, retried later while the Hub is unreachable; `savesphere.notify.status` shows the denials too.
 * - **With the Agent not running nothing fires** (there is no OS-level scheduler): the bell shows what is due the next time the app starts.
 */

export const NOTIFY_MAX_SLEEP_MS = 15 * 60_000;
export const NOTIFY_MIN_SLEEP_MS = 1_000;
export const NOTIFY_RECOMPUTE_DEBOUNCE_MS = 1_500;
export const NOTIFY_REMEMBER_MAX = 4_000;
export const NOTIFY_REPORT_RETRY_MS = 15 * 60_000;

export interface NotifyTimers {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: NotifyTimers = {
  set: (callback, ms) => { const t = setTimeout(callback, ms); t.unref(); return t; },
  clear: (handle) => { clearTimeout(handle as NodeJS.Timeout); },
};

export interface NotifySweeperDeps {
  /** The replica's snapshot for `nowIso`, or null when no SaveSphere replica is open on this device. */
  read(nowIso: string): NotifySnapshot | null;
  /** The owner's preferences as this device holds them (the defaults when none). Read on every sweep. */
  preferences(): NotifyPreferences;
  now(): Date;
  /** The zone of "today" and of quiet hours; the machine's zone by default. */
  timeZone?(): string;
  /** Pushes one toast request to the connected desktops; true when at least one connection took it. */
  emit(toast: SaveSphereToastRequest): boolean;
  /** Records the count of refused toasts with the Hub; resolves true when recorded. Absent or false: the count stays local. */
  report?(event: 'notification-shown' | 'permission-denied', count: number): Promise<boolean>;
  timers?: NotifyTimers;
  /** Where the announced keys are kept, so an Agent restart does not announce a due batch again (Milestone 1102). Keys are ids and instants only. */
  memory?: { load(): readonly string[]; save(keys: readonly string[]): void };
}

export interface SweepResult {
  /** A toast request was handed to a desktop. */
  fired: boolean;
  /** The toast that was handed over. */
  toast?: SaveSphereToastRequest;
  /** When the next sweep is armed for (epoch ms). */
  nextAt: number;
}

export interface NotifySweeper {
  start(): void;
  stop(): void;
  /** The replica changed, a sync finished, a desktop connected or the preferences may have changed: sweep soon (debounced). */
  recompute(): void;
  /** Main's report of what it did with a toast, or that the machine resumed. */
  report(event: NotifyReportEvent): void;
  status(): SaveSphereNotifyStatus;
  /** One sweep now; also what the timer runs. */
  sweep(): SweepResult;
}

function nextLocalMidnightMs(nowMs: number, tz: string): number {
  const today = localDateOf(nowMs, tz);
  const next = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return dueInstantOf(next, tz, '00:00') ?? nowMs + NOTIFY_MAX_SLEEP_MS;
}

export function createNotifySweeper(deps: NotifySweeperDeps): NotifySweeper {
  const timers = deps.timers ?? realTimers;
  const zone = (): string => deps.timeZone?.() ?? hostTimeZone();
  const announced = new Set<string>(deps.memory?.load().slice(-NOTIFY_REMEMBER_MAX));
  let started = false;
  let handle: unknown = null;
  let armedFor = Number.POSITIVE_INFINITY;
  let supported = true;
  let deniedCount = 0;
  const unreported = { 'notification-shown': 0, 'permission-denied': 0 };
  let lastReportTry = 0;
  let lastFiredAt: string | undefined;
  let reporting = false;

  const remember = (keys: readonly string[]): void => {
    for (const key of keys) {
      announced.delete(key);
      announced.add(key);
    }
    while (announced.size > NOTIFY_REMEMBER_MAX) announced.delete(announced.values().next().value as string);
    // Written only when a toast goes out; a store that cannot take it costs one repeat after a restart.
    try { deps.memory?.save([...announced]); } catch { /* kept in memory */ }
  };

  function arm(at: number, force = false): void {
    if (!started) return;
    const nowMs = deps.now().getTime();
    const target = Math.min(Math.max(at, nowMs + NOTIFY_MIN_SLEEP_MS), nowMs + NOTIFY_MAX_SLEEP_MS);
    if (handle !== null) {
      // An earlier request wins; a later one never pushes an armed sweep out.
      if (!force && target >= armedFor) return;
      timers.clear(handle);
    }
    armedFor = target;
    handle = timers.set(() => { handle = null; armedFor = Number.POSITIVE_INFINITY; try { sweep(); } catch { arm(deps.now().getTime() + NOTIFY_MAX_SLEEP_MS); } }, target - nowMs);
  }

  function tryReport(nowMs: number): void {
    const event = unreported['permission-denied'] > 0 ? 'permission-denied' : 'notification-shown';
    if (reporting || unreported[event] === 0 || deps.report === undefined || nowMs - lastReportTry < NOTIFY_REPORT_RETRY_MS) return;
    lastReportTry = nowMs;
    reporting = true;
    const count = unreported[event];
    void deps.report(event, count).then((done) => { if (done) unreported[event] = Math.max(0, unreported[event] - count); }).catch(() => undefined).finally(() => { reporting = false; });
  }

  function sweep(): SweepResult {
    const date = deps.now();
    const nowMs = date.getTime();
    const nowIso = date.toISOString();
    const tz = zone();
    const read = deps.read(nowIso);
    if (read === null) {
      const nextAt = nowMs + NOTIFY_MAX_SLEEP_MS;
      arm(nextAt);
      return { fired: false, nextAt };
    }
    // A date-only task due today counts from the all-day time, not from midnight: left out of the count AND the keys until then, so it is still new at 09:00.
    const today = localDateOf(nowMs, tz);
    const allDayAt = dueInstantOf(today, tz, DEFAULT_ALL_DAY_TIME);
    const early = allDayAt !== null && nowMs < allDayAt;
    const snapshot: NotifySnapshot = early ? { ...read, tasks: read.tasks.filter((task) => task.due !== today) } : read;
    const prefs = deps.preferences();
    const due = collectDueCounts({
      now: nowIso, tz, items: snapshot.items, reminders: snapshot.reminders, tasks: snapshot.tasks, cardState: snapshot.cardState, resurfaceCandidates: [], prefs, channel: 'desktop-toast',
    });
    const ids = dueIdsOf(snapshot, nowIso, tz);

    let result: SweepResult = { fired: false, nextAt: 0 };
    const delivered = (['reminder', 'task', 'cards', 'review'] as const).filter((kind) => due.counts[kind] > 0);
    const fresh = delivered.some((kind) => ids.keys[kind].some((key) => !announced.has(key)));
    if (fresh) {
      const payload = buildNotificationPayload({ channel: 'desktop-toast', counts: due.counts, ids: ids.itemIds });
      if (payload !== null) {
        const toast: SaveSphereToastRequest = { kind: payload.kind, count: payload.count, title: payload.title, text: payload.text, deepLink: payload.deepLink };
        if (deps.emit(toast)) {
          for (const kind of delivered) remember(ids.keys[kind]);
          result = { fired: true, toast, nextAt: 0 };
        }
      }
    }

    // The next wake: a reminder or card coming due, local midnight (tasks), the end of quiet hours when something was deferred; never later than the cap. A toast nobody could take is retried at the cap.
    const candidates: number[] = [nowMs + NOTIFY_MAX_SLEEP_MS, nextLocalMidnightMs(nowMs, tz)];
    if (early) candidates.push(allDayAt);
    const reminderAt = nextReminderMs(snapshot, nowMs);
    if (reminderAt !== null) candidates.push(reminderAt);
    if (snapshot.nextCardDueMs !== null && snapshot.nextCardDueMs > nowMs) candidates.push(snapshot.nextCardDueMs);
    if (due.deferUntil !== undefined && due.deferUntil.getTime() > nowMs) candidates.push(due.deferUntil.getTime());
    const nextAt = Math.min(...candidates);
    arm(nextAt);
    tryReport(nowMs);
    return { ...result, nextAt };
  }

  return {
    start() {
      if (started) return;
      started = true;
      arm(deps.now().getTime() + NOTIFY_RECOMPUTE_DEBOUNCE_MS);
    },
    stop() {
      started = false;
      if (handle !== null) timers.clear(handle);
      handle = null;
      armedFor = Number.POSITIVE_INFINITY;
    },
    recompute() {
      arm(deps.now().getTime() + NOTIFY_RECOMPUTE_DEBOUNCE_MS);
    },
    report(event) {
      const nowMs = deps.now().getTime();
      if (event === 'shown') {
        supported = true;
        lastFiredAt = deps.now().toISOString();
        unreported['notification-shown'] += 1;
        tryReport(nowMs);
      } else if (event === 'denied') {
        supported = false;
        deniedCount += 1;
        unreported['permission-denied'] += 1;
        lastReportTry = 0;
        tryReport(nowMs);
      } else {
        // The machine woke: the armed timer may be hours late or early, so recompute at once.
        arm(nowMs + NOTIFY_MIN_SLEEP_MS, true);
      }
    },
    status() {
      return { desktopToast: { supported, deniedCount, ...(lastFiredAt === undefined ? {} : { lastFiredAt }) } };
    },
    sweep,
  };
}

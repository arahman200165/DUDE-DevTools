import type { SaveSphereReminderSettings } from '@dude-devtools/contracts/hub';
import { mapLimit } from '../properties/map-limit';
import { mapRemindersError } from './reminders-errors';
import type { SaveSphereRemindersPort } from './reminders.port';
import { needsHub, runOnDesktop, type DesktopStructureHost } from '../desktop-structure';

export const REMINDERS_DESKTOP_NEEDS_HUB = 'Reminder settings and recalculating after a time-zone change need the Hub: open DUDE-DevTools from your Hub in a browser.';

const TITLE_CONCURRENCY = 6;

/** The settings a replica applies (it is not sent the owner's): the default due reminder, no quiet hours, and the zone this computer is in. */
const settingsOfThisDevice = (timeZone: string): SaveSphereReminderSettings => ({ defaultOffsetsMinutes: [0], quietHours: null, ownerTimeZone: timeZone });

/**
 * Desktop reminders adapter (32-SS5, Milestone 1021): the reminders port answered from the Agent-owned replica, so listing, creating a custom reminder, snoozing, dismissing and deleting work with no Hub (each is one
 * outbox operation; the Hub's last-writer-wins merge settles it when the device syncs). A reminder that comes from a task's due date is derived on the device too and follows the task. What has no replica operation
 * rejects with one fixed sentence: changing a reminder's time, the settings (the replica applies the defaults, and the zone prompt never shows because the owner zone is this computer's) and the time-zone recalculation. No
 * title or content is sent anywhere; the replica only answers this window.
 */
export function createDesktopReminders(host: DesktopStructureHost, timeZone: () => string): SaveSphereRemindersPort {
  const run = async <T>(call: Promise<T>): Promise<T> => {
    try {
      return await call;
    } catch (error) {
      throw mapRemindersError(error);
    }
  };
  return {
    kind: 'desktop',
    get available(): boolean {
      return host.available;
    },
    forItem: (itemId) => run(runOnDesktop(host, (b) => b.listReminders?.({ itemId })).then((r) => r.reminders.slice(0, 50))),
    upTo: (to) => run(runOnDesktop(host, (b) => b.listReminders?.({})).then((r) => r.reminders.filter((reminder) => reminder.at <= to).slice(0, 200))),
    create: (itemId, at) => run(runOnDesktop(host, (b) => b.createReminder?.({ itemId, at })).then((r) => r.reminder)),
    update: (id, body) => {
      // A custom reminder's time cannot be edited on a device (no replica operation): snooze or dismiss it, or delete it and make a new one.
      if (body.at !== undefined || body.state === undefined) return needsHub(REMINDERS_DESKTOP_NEEDS_HUB)();
      const state = body.state;
      return run(runOnDesktop(host, (b) => b.updateReminder?.({ id, state, ...(body.snoozedUntil === undefined ? {} : { snoozedUntil: body.snoozedUntil }) })).then((r) => r.reminder));
    },
    remove: (id) => run(runOnDesktop(host, (b) => b.deleteReminder?.({ id })).then(() => undefined)),
    reschedule: needsHub(REMINDERS_DESKTOP_NEEDS_HUB),
    settings: () => Promise.resolve(settingsOfThisDevice(timeZone())),
    updateSettings: needsHub(REMINDERS_DESKTOP_NEEDS_HUB),
    titles: (ids) =>
      run(
        (async () => {
          const found = await mapLimit([...new Set(ids)], TITLE_CONCURRENCY, async (id) => {
            try {
              return [id, (await runOnDesktop(host, (b) => b.getItem({ itemId: id })))?.title ?? null] as const;
            } catch {
              return null;
            }
          });
          return new Map(found.filter((entry): entry is readonly [string, string] => entry !== null && entry[1] !== null));
        })(),
      ),
  };
}

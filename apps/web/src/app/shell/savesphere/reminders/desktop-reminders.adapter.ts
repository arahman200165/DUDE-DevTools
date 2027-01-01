import type { SaveSphereReminderSettings } from '@dude-devtools/contracts/hub';
import { mapLimit } from '../properties/map-limit';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { createDesktopOwnerStructure } from '../desktop-owner-structure';
import { mapRemindersError } from './reminders-errors';
import type { SaveSphereRemindersPort } from './reminders.port';
import { needsHub, runOnDesktop, type DesktopStructureHost } from '../desktop-structure';

export const REMINDERS_DESKTOP_NEEDS_HUB = 'Changing the time of a reminder needs the Hub: open DUDE-DevTools from your Hub in a browser.';

export const REMINDERS_DEFAULTS_SHOWN = 'These are this computer\'s defaults, not your Hub settings, because the Hub could not be read. Sign in, then open this screen again before saving.';

const TITLE_CONCURRENCY = 6;

/** What the screens show when the owner's settings cannot be read: the defaults, in the zone this computer is in (so no time-zone prompt shows). */
const settingsOfThisDevice = (timeZone: string): SaveSphereReminderSettings => ({ defaultOffsetsMinutes: [0], quietHours: null, ownerTimeZone: timeZone });

/**
 * Desktop reminders adapter (32-SS5, Milestone 1021): the reminders port answered from the Agent-owned replica, so listing, creating a custom reminder, snoozing, dismissing and deleting work with no Hub (each is one
 * outbox operation; the Hub's last-writer-wins merge settles it when the device syncs). A reminder that comes from a task's due date is derived on the device too and follows the task. The settings and the time-zone
 * recalculation go to the Hub over the owner bridge (32-SS6, Milestone 1102); signed out or offline the settings read as this computer's defaults. Changing a reminder's time still needs Hub web. No title or
 * content is sent anywhere else.
 */
export function createDesktopReminders(host: DesktopStructureHost, timeZone: () => string): SaveSphereRemindersPort {
  const run = async <T>(call: Promise<T>): Promise<T> => {
    try {
      return await call;
    } catch (error) {
      throw mapRemindersError(error);
    }
  };
  const hub = createDesktopOwnerStructure(host, mapRemindersError);
  // True while the settings shown are this computer's defaults: saving them would overwrite the owner's real ones.
  let shownDefaults = false;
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
    reschedule: (body) => run(hub.write('reminders.reschedule', { body })),
    settings: () =>
      run(
        hub.read(
          async () => {
            const settings = await hub.call('reminders.settings', {});
            shownDefaults = false;
            return settings;
          },
          async () => {
            shownDefaults = true;
            return settingsOfThisDevice(timeZone());
          },
        ),
      ),
    updateSettings: (body) =>
      shownDefaults
        ? Promise.reject(new SaveSphereError('unreachable', REMINDERS_DEFAULTS_SHOWN))
        : run(hub.write('reminders.updateSettings', { body })),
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

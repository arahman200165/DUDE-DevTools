import { builtinBodyTemplate } from '@dude-devtools/savesphere';
import { localToItem } from '../../../core/savesphere/savesphere-replica-map';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapTasksError } from '../tasks/tasks-errors';
import type { SaveSphereJournalPort } from './journal.port';
import { runOnDesktop, type DesktopStructureHost } from '../desktop-structure';

/**
 * Desktop journal adapter (32-SS5, Milestone 1021): the journal port answered from the Agent-owned replica. Opening a day or a week writes the entry locally with the Hub's deterministic id and one outbox operation, so
 * "Today's journal" works offline; the Hub merges two devices that each opened the same day into one entry. The replica needs the owner key the Hub told this device at its first sync: before that, `open` refuses
 * with `not-synced` (a fixed sentence says to sync once). The calendar and "On this day" read the entries this device holds. Only dates and an item id cross the bridge.
 */
/** The key date of an entry as this device holds it (a week's entry is keyed by its Monday), else the requested date. */
async function keyDateOf(host: DesktopStructureHost, itemId: string, requested: string): Promise<string> {
  try {
    const values = await runOnDesktop(host, (b) => b.listItemProperties?.({ itemIds: [itemId] }));
    const date = values.find((entry) => entry.propertyId === 'builtin:journal:date')?.value;
    return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(date) ? date.slice(0, 10) : requested;
  } catch {
    return requested;
  }
}

export function createDesktopJournal(host: DesktopStructureHost): SaveSphereJournalPort {
  const run = async <T>(call: Promise<T>): Promise<T> => {
    try {
      return await call;
    } catch (error) {
      throw mapTasksError(error);
    }
  };
  return {
    kind: 'desktop',
    get available(): boolean {
      return host.available;
    },
    open: (period, localDate) =>
      run(
        (async () => {
          const opened = await runOnDesktop(host, (b) => b.openJournal?.({ period, localDate }));
          const item = await runOnDesktop(host, (b) => b.getItem({ itemId: opened.itemId }));
          if (item === null) throw new SaveSphereError('not-found', 'That journal entry is not on this device.', 'not-found');
          // The type's own template when the replica holds one (the owner's edit), else the built-in one, as the Hub answers.
          const types = await runOnDesktop(host, (b) => b.listItemTypes?.({})).catch(() => []);
          const template = types.find((type) => type.id === 'builtin:journal')?.bodyTemplate ?? builtinBodyTemplate('builtin:journal');
          // A week's entry is keyed by its Monday: the replica's item id is the same one the Hub derives, and the key date is the requested one or that Monday.
          return { item: localToItem(item), period, localDate: await keyDateOf(host, opened.itemId, localDate), created: opened.created, restored: opened.restored, template };
        })(),
      ),
    entries: (from, to) => run(runOnDesktop(host, (b) => b.listJournalEntries?.({ from, to })).then((r) => r.entries)),
    onThisDay: (today, maxYears) => run(runOnDesktop(host, (b) => b.journalOnThisDay?.({ today, ...(maxYears === undefined ? {} : { maxYears }) })).then((r) => r.entries)),
  };
}

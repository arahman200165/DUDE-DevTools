import type { SaveSphereResurfaceResponse, SaveSphereResurfaceSettings } from '@dude-devtools/contracts/hub';
import {
  computeResurfacing, decodeResurfaceSettings, defaultResurfaceSettings, encodeResurfaceSettings,
} from '@dude-devtools/savesphere';
import { toPortableReminder } from '../reminders/reminders-model';
import { needsHub, runOnDesktop, type DesktopStructureHost } from '../desktop-structure';
import { RESURFACE_SETTINGS_NEED_HUB, type SaveSphereResurfacePort } from './resurface.port';

const ITEM_READ_LIMIT = 500;

/**
 * Desktop resurfacing adapter (32-SS5, Milestone 1038, PD-259): the same portable engine (`computeResurfacing`) over what this computer's replica holds. Exactly what holds here: the reminders rule (due reminders), the cards
 * rule (cards due now), on-this-day (note creation dates) and the stale rule (the 500 least recently changed notes). NOT here: the linked rule (the replica answers links one item at a time and the journal and open tasks
 * are not read in bulk), the optional re-rank (Hub-only, vectors live on the Hub) and the settings (defaults apply; changing them needs the Hub). A dismiss, snooze or "never" is stored on this device and sent to the Hub
 * with the next sync (Milestone 1080), so it reads the same everywhere.
 */
export function createDesktopResurface(host: DesktopStructureHost, timeZone: () => string, now: () => Date = () => new Date()): SaveSphereResurfacePort {
  const settingsView = (): SaveSphereResurfaceSettings => encodeResurfaceSettings(defaultResurfaceSettings()) as SaveSphereResurfaceSettings;
  async function list(mode: 'home' | 'review'): Promise<SaveSphereResurfaceResponse> {
    const stamp = now().toISOString();
    const tz = timeZone();
    const [items, due, queue] = await Promise.all([
      runOnDesktop(host, (b) => b.listItems({ filter: { archived: false, trashed: false, sort: 'updated', direction: 'asc', limit: ITEM_READ_LIMIT } })),
      runOnDesktop(host, (b) => b.dueReminders?.()),
      runOnDesktop(host, (b) => b.cardQueue?.({ tz })),
    ]);
    const result = computeResurfacing({
      now: stamp, tz,
      items: items.map((i) => ({ id: i.id, type: i.type, title: i.title, archived: i.archived, trashedAt: i.trashedAt, createdAt: i.createdAt, updatedAt: i.updatedAt })),
      links: [], tasks: [], journalEntries: [], activity: [],
      reminders: due.reminders.map(toPortableReminder),
      cardState: queue.queue.filter((card) => card.state !== 'new').map((card) => ({ itemId: card.itemId, state: card.state, due: card.due })),
      settings: decodeResurfaceSettings(settingsView()),
      dismissals: Object.fromEntries(items.flatMap((i) => (i.resurface === undefined ? [] : [[i.id, i.resurface]]))),
      ignoreCaps: mode === 'review',
    });
    const byId = new Map(items.map((i) => [i.id, i]));
    return {
      mode, emptyReasons: result.emptyReasons, counts: result.counts, rerank: 'off', timeZone: tz, generatedAt: stamp,
      candidates: result.candidates.flatMap((c) => {
        const item = byId.get(c.itemId);
        return item === undefined ? [] : [{ itemId: c.itemId, title: item.title, type: item.type, rule: c.rule, reason: c.reason, rank: c.rank }];
      }),
    } as SaveSphereResurfaceResponse;
  }

  return {
    kind: 'desktop',
    get available(): boolean {
      return host.available;
    },
    list,
    settings: () => Promise.resolve(settingsView()),
    updateSettings: needsHub(RESURFACE_SETTINGS_NEED_HUB),
    act: (itemId, action, until) => runOnDesktop(host, (b) => b.setResurface?.({ itemId, action, ...(action === 'snooze' && until !== undefined ? { until } : {}) })),
    undo: (itemId) => runOnDesktop(host, (b) => b.setResurface?.({ itemId, action: 'undo' })),
  };
}

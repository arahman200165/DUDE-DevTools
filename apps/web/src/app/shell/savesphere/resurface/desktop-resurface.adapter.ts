import type { SaveSphereResurfaceResponse, SaveSphereResurfaceSettings } from '@dude-devtools/contracts/hub';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import {
  applyResurfaceAction, computeResurfacing, decodeResurfaceSettings, defaultResurfaceSettings, encodeResurfaceSettings, parseResurface,
  type ResurfaceAttr,
} from '@dude-devtools/savesphere';
import { toPortableReminder } from '../reminders/reminders-model';
import { needsHub, runOnDesktop, type DesktopStructureHost } from '../desktop-structure';
import { RESURFACE_SETTINGS_NEED_HUB, type SaveSphereResurfacePort } from './resurface.port';

const ITEM_READ_LIMIT = 500;

/**
 * Desktop resurfacing adapter (32-SS5, Milestone 1038, PD-259): the same portable engine (`computeResurfacing`) over what this computer's replica holds. Exactly what holds here: the reminders rule (due reminders), the cards
 * rule (cards due now), on-this-day (note creation dates) and the stale rule (the 500 least recently changed notes). NOT here: the linked rule (the replica answers links one item at a time and the journal and open tasks
 * are not read in bulk), the optional re-rank (Hub-only, vectors live on the Hub), the Hub's stored dismiss/snooze/never (the replica schema does not carry the attribute yet), and the settings (defaults apply; changing them
 * needs the Hub). A choice made here is kept in memory for this window only. Nothing is sent anywhere; the replica only answers this window.
 */
export function createDesktopResurface(host: DesktopStructureHost, timeZone: () => string, now: () => Date = () => new Date()): SaveSphereResurfacePort {
  const choices = new Map<string, ResurfaceAttr>();
  const settingsView = (): SaveSphereResurfaceSettings => encodeResurfaceSettings(defaultResurfaceSettings()) as SaveSphereResurfaceSettings;
  const nothing = (what: string): Promise<never> => Promise.reject(new SaveSphereError('unavailable', what));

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
      dismissals: Object.fromEntries(choices),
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

  const outcome = (itemId: string, changed: boolean): { itemId: string; changed: boolean; resurface: ResurfaceAttr } => ({ itemId, changed, resurface: choices.get(itemId) ?? {} });

  return {
    kind: 'desktop',
    get available(): boolean {
      return host.available;
    },
    list,
    settings: () => Promise.resolve(settingsView()),
    updateSettings: needsHub(RESURFACE_SETTINGS_NEED_HUB),
    act: (itemId, action, until) => {
      const next = applyResurfaceAction(choices.get(itemId), { action, until }, now().toISOString());
      if (!next.ok) return nothing('Pick a date after today and within a year.');
      choices.set(itemId, next.attr);
      return Promise.resolve(outcome(itemId, true));
    },
    undo: (itemId) => {
      const had = parseResurface(choices.get(itemId));
      choices.delete(itemId);
      return Promise.resolve(outcome(itemId, Object.keys(had).length > 0));
    },
  };
}

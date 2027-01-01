import { computeResurfacing } from '@dude-devtools/savesphere/resurface/engine';
import { defaultResurfaceSettings } from '@dude-devtools/savesphere/resurface/model';
import type { ResurfaceAction } from '@dude-devtools/savesphere/resurface/model';
import type { MobileReplica } from '../replica';
import type { ReplicaItem } from '../types';
import type { ResurfaceList } from './resurface-model';

/**
 * Resurfacing on the phone (32-SS6, Milestone 1108; PD-259, PD-290): the portable engine over what this replica holds, the twin of the desktop adapter. No Hub call: the Hub's routes are not on the phone
 * allowlist and none is needed. As on desktop there is no linked rule, no re-rank and no settings (the defaults apply); a choice is written to the replica and queued (`ownerEdits.setResurface`).
 */
export type ReplicaForResurface = Pick<MobileReplica, 'listItems' | 'getItem' | 'structureReads' | 'ownerEdits'>;

const ITEM_READ_LIMIT = 500;

export interface ResurfacePort {
  list(input: { readonly mode: 'home' | 'review'; readonly now: string; readonly tz: string }): Promise<ResurfaceList>;
  act(itemId: string, action: ResurfaceAction, until?: string): Promise<void>;
  undo(itemId: string): Promise<void>;
}

export function createResurfacePort(replica: ReplicaForResurface): ResurfacePort {
  return {
    async list({ mode, now, tz }) {
      const [recent, due, queue] = await Promise.all([
        replica.listItems({ archived: false, trashed: false, sort: 'updated', direction: 'asc', limit: ITEM_READ_LIMIT }),
        replica.structureReads.dueReminders(),
        replica.structureReads.cardQueue({ tz }),
      ]);
      const byId = new Map<string, ReplicaItem>(recent.map(item => [item.id, item]));
      const cards = queue.queue.filter(card => card.state !== 'new');
      // A reminder or card may belong to an item past the read limit; the engine only ranks items it was given.
      for (const id of new Set([...due.reminders.map(reminder => reminder.itemId), ...cards.map(card => card.itemId)])) {
        const item = byId.has(id) ? null : await replica.getItem(id);
        if (item !== null) byId.set(id, item);
      }
      const result = computeResurfacing({
        now, tz,
        items: [...byId.values()].filter(item => item.conflictOf === null).map(item => ({ id: item.id, type: item.type, title: item.title, archived: item.archived, trashedAt: item.trashedAt, createdAt: item.createdAt, updatedAt: item.updatedAt, resurface: item.resurface ?? null })),
        links: [], tasks: [], journalEntries: [], activity: [],
        reminders: due.reminders.map(({ snoozedUntil, ...rest }) => (snoozedUntil === null ? rest : { ...rest, snoozedUntil })),
        cardState: cards.map(card => ({ itemId: card.itemId, state: card.state, due: card.due })),
        settings: defaultResurfaceSettings(),
        ignoreCaps: mode === 'review',
      });
      return {
        rows: result.candidates.flatMap(candidate => {
          const item = byId.get(candidate.itemId);
          return item === undefined ? [] : [{ itemId: item.id, title: item.title, type: item.type, rule: candidate.rule, reason: candidate.reason }];
        }),
        empty: result.emptyReasons[0] ?? null,
        cut: mode === 'home' ? Object.values(result.counts).reduce((sum, count) => sum + count.cut, 0) : 0,
      };
    },
    async act(itemId, action, until) { await replica.ownerEdits.setResurface(itemId, action, until); },
    async undo(itemId) { await replica.ownerEdits.setResurface(itemId, 'undo'); },
  };
}

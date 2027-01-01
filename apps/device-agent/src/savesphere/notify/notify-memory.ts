import { getMeta, setMeta } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import type { NotifySweeperDeps } from './notify-sweeper.js';

/** The announced toast keys in the Device State Store's `meta` table (32-SS6, Milestone 1102): device-local, never synced. A damaged row reads as nothing announced. */
const KEY = 'notify_announced';

export function announcedMemory(db: Db): NonNullable<NotifySweeperDeps['memory']> {
  return {
    load() {
      try {
        const value: unknown = JSON.parse(getMeta(db, KEY) ?? '[]');
        return Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string') : [];
      } catch {
        return [];
      }
    },
    save: (keys) => setMeta(db, KEY, JSON.stringify(keys)),
  };
}

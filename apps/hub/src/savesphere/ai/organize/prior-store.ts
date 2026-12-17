import { EMPTY_PRIOR, reducePrior } from '@dude-devtools/savesphere';
import type { OrganizePrior, PriorEntry, PriorEvent, PriorKind } from '@dude-devtools/savesphere';
import { commit, iso } from '../../context.js';
import type { SaveSphereContext } from '../../context.js';

/**
 * The learning prior (32-SS5, Milestone 1032, PD-257): the owner's accept and reject history as counters per tag name and per destination, in `ai_organize_prior` (migration 0035). Hub-local: it is read by the Hub to
 * nudge a confidence by at most 0.05 and to drop a tag the owner said never to suggest, and it is NEVER an input to a provider (no prompt, request, ledger row or audit event carries a counter or a name from it).
 */
export interface PriorStore {
  load(): OrganizePrior;
  /** Counts the events (a tag name or a collection id each) and persists the touched counters; the least-used entries past the per-kind ceiling are dropped (a `never` is kept). */
  record(events: readonly PriorEvent[], at: number): void;
}

interface Raw { kind: string; key: string; accepted: number; rejected: number; never: number }
const entryOf = (raw: Raw): PriorEntry => ({ key: raw.key, accepted: Number(raw.accepted), rejected: Number(raw.rejected), never: raw.never === 1 });

export function createPriorStore(ctx: SaveSphereContext): PriorStore {
  const { db } = ctx;
  const read = (kind: PriorKind): PriorEntry[] => (db.prepare('SELECT kind, key, accepted, rejected, never FROM ai_organize_prior WHERE kind = ? ORDER BY key').all(kind) as unknown as Raw[]).map(entryOf);
  return {
    load: () => {
      const tags = read('tag');
      const destinations = read('destination');
      return tags.length === 0 && destinations.length === 0 ? EMPTY_PRIOR : { tags, destinations };
    },
    record(events, at) {
      if (events.length === 0) return;
      commit(ctx, () => {
        const prior: OrganizePrior = { tags: read('tag'), destinations: read('destination') };
        const next = reducePrior(prior, events);
        const stamp = iso(at);
        const upsert = db.prepare(
          `INSERT INTO ai_organize_prior(kind, key, accepted, rejected, never, updated_at) VALUES(?, ?, ?, ?, ?, ?)
           ON CONFLICT(kind, key) DO UPDATE SET accepted = excluded.accepted, rejected = excluded.rejected, never = excluded.never, updated_at = excluded.updated_at`,
        );
        const touched = new Set(events.map((event) => `${event.kind}\u0000${event.key}`));
        for (const [kind, entries] of [['tag', next.tags], ['destination', next.destinations]] as const) {
          for (const entry of entries) if (touched.has(`${kind}\u0000${entry.key}`)) upsert.run(kind, entry.key.slice(0, 128), entry.accepted, entry.rejected, entry.never ? 1 : 0, stamp);
          // Entries the reducer dropped (the per-kind ceiling) leave the table.
          const keep = new Set(entries.map((entry) => entry.key));
          for (const old of (kind === 'tag' ? prior.tags : prior.destinations)) if (!keep.has(old.key)) db.prepare('DELETE FROM ai_organize_prior WHERE kind = ? AND key = ?').run(kind, old.key);
        }
      });
    },
  };
}

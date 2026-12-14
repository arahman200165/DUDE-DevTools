import type { SaveSphereCardReview, SaveSphereCardState } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import { toCardRecord, toReviewRecord } from './cards-service.js';

/**
 * The flashcard rows of the replica feed (32-SS5, Milestone 1018, PD-250): what `POST /replica/entities` answers for the kinds `card-review` and `card-state`. A row that exists AND whose item is live (not trashed) and
 * one a replica may hold (the caller's `replicable`, which a vault id never satisfies) is returned in the contract shape; an unknown id, a trashed or foreign item is `missing`, which tells the replica to drop its copy.
 * A `card-state` id is `<itemId>:<ordinal>` (split at the last colon: an item id has none).
 */
const CARD_COLUMNS = 's.item_id AS item_id, s.ordinal AS ordinal, s.card_key AS card_key, s.kind AS kind, s.due AS due, s.stability AS stability, s.difficulty AS difficulty, s.elapsed_days AS elapsed_days, s.scheduled_days AS scheduled_days, s.learning_step AS learning_step, s.reps AS reps, s.lapses AS lapses, s.state AS state, s.last_review AS last_review, s.updated_at AS updated_at, s.revision AS revision';

export function loadCardReviews(db: Db, ids: readonly string[], replicable: (itemId: string) => boolean): { found: SaveSphereCardReview[]; missing: string[] } {
  const stmt = db.prepare('SELECT r.id AS id, r.item_id AS item_id, r.ordinal AS ordinal, r.kind AS kind, r.rating AS rating, r.reviewed_at AS reviewed_at, r.duration_ms AS duration_ms, r.state_before AS state_before, r.target_id AS target_id FROM card_reviews r JOIN items i ON i.id = r.item_id WHERE r.id = ? AND i.trashed_at IS NULL');
  const found: SaveSphereCardReview[] = [];
  const missing: string[] = [];
  for (const id of ids) {
    const row = stmt.get(id) as Parameters<typeof toReviewRecord>[0] | undefined;
    if (row === undefined || !replicable(row.item_id)) missing.push(id); else found.push(toReviewRecord(row));
  }
  return { found, missing };
}

export function loadCardStates(db: Db, ids: readonly string[], replicable: (itemId: string) => boolean): { found: SaveSphereCardState[]; missing: string[] } {
  const stmt = db.prepare(`SELECT ${CARD_COLUMNS} FROM card_state s JOIN items i ON i.id = s.item_id WHERE s.item_id = ? AND s.ordinal = ? AND i.trashed_at IS NULL`);
  const found: SaveSphereCardState[] = [];
  const missing: string[] = [];
  for (const id of ids) {
    const cut = id.lastIndexOf(':');
    const ordinal = cut < 0 ? Number.NaN : Number(id.slice(cut + 1));
    const row = cut < 0 || !Number.isInteger(ordinal) ? undefined : stmt.get(id.slice(0, cut), ordinal) as Parameters<typeof toCardRecord>[0] | undefined;
    if (row === undefined || !replicable(row.item_id)) missing.push(id); else found.push(toCardRecord(row));
  }
  return { found, missing };
}

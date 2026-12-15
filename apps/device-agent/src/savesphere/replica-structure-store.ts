import { mergeReminder } from '@dude-devtools/savesphere';
import type { ItemPropertyValue, PropertyKind, Reminder } from '@dude-devtools/savesphere';
import { builtinPropertyDefSeed, isPropertyKind, propertyValueColumns, propertyValueFromColumns } from '@dude-devtools/savesphere';
import { createScheduler, replayCardState } from '@dude-devtools/savesphere-srs';
import type { LogEntry, Scheduler } from '@dude-devtools/savesphere-srs';
import { allRows, getRow } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import type { SaveSphereCardReview, SaveSphereCardState, SaveSphereReminder, SaveSphereTaskCompletion } from '@dude-devtools/contracts/hub';
import type { ReplicaContext } from './replica-context.js';
import { isoNow, itemRow } from './replica-context.js';
import type { ReplicaEntities, ReplicaEntityRef } from './replica-types.js';

/**
 * The task completion log, reminders and flashcards on the replica (32-SS5, Milestone 1021, replica version 6; PD-247 to PD-250). Four feed kinds arrive through the same feed and entity reads as every other kind:
 *
 * - `task-completion`: the append-only completion log, a UNION by id (`INSERT OR IGNORE`); a `delete` is an undo on another replica (the row goes), and the newest 1,000 per task are kept like the Hub keeps them.
 * - `reminder`: last writer wins by `updatedAt` through the portable `mergeReminder`, so a replica that merges two versions in any order reaches the Hub's row.
 * - `card-review`: the append-only review log, a union by id; an undo is a compensating row.
 * - `card-state`: gives a card its existence, kind and key. The scheduling columns are NEVER taken from the Hub when the log can say it: after a page, every card the page touched is recomputed by `replayCardState` over the merged log
 *   (the function the Hub runs), so replicas that hold the same union hold the same state.
 *
 * A row for an item this replica does not hold is dropped (a vault item is never held). A row this device made and the Hub has not acknowledged (`local = 1`) is never removed by the feed. A body that fails the table's CHECKs is skipped,
 * never thrown: one bad row cannot wedge the cursor.
 */

export type LogKind = 'task-completion' | 'reminder' | 'card-review' | 'card-state';
export const LOG_KINDS: readonly LogKind[] = ['task-completion', 'reminder', 'card-review', 'card-state'];

export interface LogChanges {
  live: Record<LogKind, Set<string>>;
  dead: Record<LogKind, Set<string>>;
}

export function emptyLogChanges(): LogChanges {
  const sets = (): Record<LogKind, Set<string>> => ({ 'task-completion': new Set(), reminder: new Set(), 'card-review': new Set(), 'card-state': new Set() });
  return { live: sets(), dead: sets() };
}

const REF_ID = /^[A-Za-z0-9_:-]{1,129}$/;

/** `<itemId>:<ordinal>`, split at the last colon (an item id has none), or null. */
export function parseCardKey(id: string): { itemId: string; ordinal: number } | null {
  const cut = id.lastIndexOf(':');
  const ordinal = cut < 1 ? Number.NaN : Number(id.slice(cut + 1));
  return Number.isInteger(ordinal) && ordinal >= 0 && ordinal <= 98 && /^[A-Za-z0-9_-]{1,64}$/.test(id.slice(0, cut)) ? { itemId: id.slice(0, cut), ordinal } : null;
}

export function noteLogEntry(changes: LogChanges, kind: LogKind, id: string, op: 'upsert' | 'delete'): void {
  if (!REF_ID.test(id) || (kind === 'card-state' && parseCardKey(id) === null)) return;
  if (op === 'delete') { changes.live[kind].delete(id); changes.dead[kind].add(id); } else { changes.dead[kind].delete(id); changes.live[kind].add(id); }
}

export function logRefs(changes: LogChanges, itemDeletes: ReadonlySet<string>): ReplicaEntityRef[] {
  const out: ReplicaEntityRef[] = [];
  for (const kind of LOG_KINDS) {
    for (const id of changes.live[kind]) {
      if (kind === 'card-state' && itemDeletes.has(parseCardKey(id)?.itemId ?? '')) continue;
      out.push({ kind, id });
    }
  }
  return out;
}

// ---- The scheduler and the replay --------------------------------------------------------------------------------------------------------------------

let scheduler: Scheduler | undefined;
/** The one deterministic FSRS-6 scheduler (no fuzz, no clock): the Hub's and the planners' too. */
export const cardScheduler = (): Scheduler => (scheduler ??= createScheduler());

export const cardIdOf = (itemId: string, ordinal: number): string => `${itemId}:${ordinal}`;

export interface ReviewRow {
  id: string; item_id: string; ordinal: number; kind: 'review' | 'undo'; rating: number | null; reviewed_at: string; duration_ms: number; state_before: string | null; target_id: string | null; local: number;
}
export const REVIEW_COLUMNS = 'id, item_id, ordinal, kind, rating, reviewed_at, duration_ms, state_before, target_id, local';

export interface CardRow {
  item_id: string; ordinal: number; card_key: string | null; kind: 'basic' | 'reversed' | 'cloze'; due: string; stability: number; difficulty: number; elapsed_days: number; scheduled_days: number;
  learning_step: number; reps: number; lapses: number; state: 'new' | 'learning' | 'review' | 'relearning'; last_review: string | null; updated_at: string; revision: number;
}
export const CARD_COLUMNS = 'item_id, ordinal, card_key, kind, due, stability, difficulty, elapsed_days, scheduled_days, learning_step, reps, lapses, state, last_review, updated_at, revision';

export const cardRow = (db: Db, itemId: string, ordinal: number): CardRow | undefined =>
  getRow<CardRow>(db.prepare(`SELECT ${CARD_COLUMNS} FROM card_state WHERE item_id = ? AND ordinal = ?`), itemId, ordinal);

export const reviewRows = (db: Db, itemId: string, ordinal: number): ReviewRow[] =>
  allRows<ReviewRow>(db.prepare(`SELECT ${REVIEW_COLUMNS} FROM card_reviews WHERE item_id = ? AND ordinal = ? ORDER BY reviewed_at, id`), itemId, ordinal);

const parseJson = <T>(text: string | null): T | null => {
  if (text === null) return null;
  try { return JSON.parse(text) as T; } catch { return null; }
};

/** The card's whole log as portable entries, in the total order: the Hub's `loadLog`. */
export function logEntriesOf(db: Db, itemId: string, ordinal: number): LogEntry[] {
  const cardId = cardIdOf(itemId, ordinal);
  const placeholder = cardScheduler().newCardState(createdAtOf(db, itemId));
  return reviewRows(db, itemId, ordinal).map((row): LogEntry => row.kind === 'undo'
    ? { id: row.id, cardId, kind: 'undo', targetId: row.target_id as string, at: row.reviewed_at }
    : {
      id: row.id, cardId, kind: 'review', rating: row.rating as 1 | 2 | 3 | 4, at: row.reviewed_at, durationMs: row.duration_ms,
      stateBefore: (() => {
        const before = parseJson<Record<string, unknown> & { lastReview?: string | null }>(row.state_before);
        if (before === null) return placeholder;
        const { lastReview, ...rest } = before;
        return { ...rest, ...(lastReview === null || lastReview === undefined ? {} : { lastReview }) } as unknown as typeof placeholder;
      })(),
    });
}

export const createdAtOf = (db: Db, itemId: string): string => getRow<{ created_at: string }>(db.prepare('SELECT created_at FROM items WHERE item_id = ?'), itemId)?.created_at ?? new Date(0).toISOString();

/**
 * Replays the card's merged log and stores the state when it changed. Returns whether a card row exists and changed. A card with no review row at all keeps what the Hub fed, except when `emptyLogIsNew` says the log was
 * emptied by a rollback (a refused review): then the replay of the empty log (a new card) is the state, so a refused first review does not leave the optimistic one behind.
 */
export function recomputeCard(ctx: ReplicaContext, itemId: string, ordinal: number, emptyLogIsNew = false): boolean {
  const { db } = ctx;
  const row = cardRow(db, itemId, ordinal);
  if (row === undefined) return false;
  if (!emptyLogIsNew && getRow(db.prepare('SELECT 1 AS x FROM card_reviews WHERE item_id = ? AND ordinal = ? LIMIT 1'), itemId, ordinal) === undefined) return false;
  const state = replayCardState(cardIdOf(itemId, ordinal), logEntriesOf(db, itemId, ordinal), { now: createdAtOf(db, itemId), scheduler: cardScheduler() });
  const same = row.due === state.due && row.stability === state.stability && row.difficulty === state.difficulty && row.elapsed_days === state.elapsedDays && row.scheduled_days === state.scheduledDays
    && row.learning_step === state.learningStep && row.reps === state.reps && row.lapses === state.lapses && row.state === state.state && (row.last_review ?? null) === (state.lastReview ?? null);
  if (same) return false;
  db.prepare(
    `UPDATE card_state SET due = ?, stability = ?, difficulty = ?, elapsed_days = ?, scheduled_days = ?, learning_step = ?, reps = ?, lapses = ?, state = ?, last_review = ?, updated_at = ? WHERE item_id = ? AND ordinal = ?`,
  ).run(state.due, state.stability, state.difficulty, state.elapsedDays, state.scheduledDays, state.learningStep, state.reps, state.lapses, state.state, state.lastReview ?? null, isoNow(ctx), itemId, ordinal);
  return true;
}

// ---- Property values (the local half of an optimistic edit) --------------------------------------------------------------------------------------------

export interface StoredProperty { value: ItemPropertyValue; revision: number; updatedAt: string; kind: PropertyKind }

export function readStoredProperty(db: Db, itemId: string, propertyId: string): StoredProperty | undefined {
  const r = getRow<{ value_text: string | null; value_number: number | null; value_bool: 0 | 1 | null; value_date: string | null; value_json: string | null; revision: number; updated_at: string }>(
    db.prepare('SELECT value_text, value_number, value_bool, value_date, value_json, revision, updated_at FROM item_properties WHERE item_id = ? AND property_id = ?'), itemId, propertyId,
  );
  const kind = r === undefined ? undefined : propertyDefOf(db, propertyId)?.kind;
  if (r === undefined || kind === undefined) return undefined;
  const value = propertyValueFromColumns(kind, { valueText: r.value_text, valueNumber: r.value_number, valueBool: r.value_bool, valueDate: r.value_date, valueJson: r.value_json });
  return value === null ? undefined : { value, revision: r.revision, updatedAt: r.updated_at, kind };
}

export interface PropertyDefInfo { kind: PropertyKind; config: Record<string, unknown>; typeId: string; deleted: boolean }

/** The definition of a property as this device knows it: its row, else the built-in seed (the Hub announces the seeds through the feed, but a fresh replica may not have had them yet). */
export function propertyDefOf(db: Db, propertyId: string): PropertyDefInfo | undefined {
  const r = getRow<{ kind: string; type_id: string; deleted_at: string | null; config: string }>(db.prepare('SELECT kind, type_id, deleted_at, config FROM property_defs WHERE id = ?'), propertyId);
  if (r !== undefined) return isPropertyKind(r.kind) ? { kind: r.kind, typeId: r.type_id, deleted: r.deleted_at !== null, config: parseJson<Record<string, unknown>>(r.config) ?? {} } : undefined;
  const seed = builtinPropertyDefSeed(propertyId);
  return seed === undefined || !isPropertyKind(seed.kind) ? undefined : { kind: seed.kind, typeId: seed.typeId, deleted: false, config: seed.config as Record<string, unknown> };
}

/** Writes (value) or deletes (null) the stored row. The revision is whatever the caller says: only the Hub moves it. */
export function writeStoredProperty(db: Db, itemId: string, propertyId: string, kind: PropertyKind, value: ItemPropertyValue | null, revision: number, updatedAt: string): void {
  if (value === null) { db.prepare('DELETE FROM item_properties WHERE item_id = ? AND property_id = ?').run(itemId, propertyId); return; }
  const c = propertyValueColumns(kind, value);
  db.prepare(
    `INSERT OR REPLACE INTO item_properties(item_id, property_id, value_text, value_number, value_bool, value_date, value_json, base, revision, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(itemId, propertyId, c.valueText, c.valueNumber, c.valueBool, c.valueDate, c.valueJson, JSON.stringify(value), Math.max(1, revision), updatedAt);
}

export interface PendingProperty { base: ItemPropertyValue | null; baseRevision: number }

export function readPending(db: Db, itemId: string, propertyId: string): PendingProperty | undefined {
  const r = getRow<{ base_json: string | null; base_revision: number }>(db.prepare('SELECT base_json, base_revision FROM property_pending WHERE item_id = ? AND property_id = ?'), itemId, propertyId);
  return r === undefined ? undefined : { base: parseJson<ItemPropertyValue>(r.base_json), baseRevision: r.base_revision };
}

export function writePending(db: Db, itemId: string, propertyId: string, pending: PendingProperty): void {
  db.prepare('INSERT OR REPLACE INTO property_pending(item_id, property_id, base_json, base_revision) VALUES(?, ?, ?, ?)')
    .run(itemId, propertyId, pending.base === null ? null : JSON.stringify(pending.base), pending.baseRevision);
}

export const clearPending = (db: Db, itemId: string, propertyId: string): void => { db.prepare('DELETE FROM property_pending WHERE item_id = ? AND property_id = ?').run(itemId, propertyId); };

// ---- Rows as the contract shapes ------------------------------------------------------------------------------------------------------------------------

export interface ReminderRow { id: string; item_id: string; kind: Reminder['kind']; at: string; state: Reminder['state']; snoozed_until: string | null; updated_at: string; local: number; withdrawn: number; prior_json: string | null }
export const REMINDER_COLUMNS = 'id, item_id, kind, at, state, snoozed_until, updated_at, local, withdrawn, prior_json';

export const toReminder = (r: ReminderRow): Reminder => ({ id: r.id, itemId: r.item_id, kind: r.kind, at: r.at, state: r.state, ...(r.snoozed_until === null ? {} : { snoozedUntil: r.snoozed_until }), updatedAt: r.updated_at });
export const toReminderRecord = (r: ReminderRow): SaveSphereReminder => ({ id: r.id, itemId: r.item_id, kind: r.kind, at: r.at, state: r.state, snoozedUntil: r.snoozed_until, updatedAt: r.updated_at });
export const reminderRow = (db: Db, id: string): ReminderRow | undefined => getRow<ReminderRow>(db.prepare(`SELECT ${REMINDER_COLUMNS} FROM reminders WHERE id = ?`), id);

export function writeReminder(db: Db, r: Reminder, flags: { local: number; withdrawn: number; prior: string | null }): void {
  db.prepare(
    `INSERT INTO reminders(id, item_id, kind, at, state, snoozed_until, updated_at, local, withdrawn, prior_json) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET item_id = excluded.item_id, kind = excluded.kind, at = excluded.at, state = excluded.state, snoozed_until = excluded.snoozed_until, updated_at = excluded.updated_at,
       local = excluded.local, withdrawn = excluded.withdrawn, prior_json = excluded.prior_json`,
  ).run(r.id, r.itemId, r.kind, r.at, r.state, r.snoozedUntil ?? null, r.updatedAt, flags.local, flags.withdrawn, flags.prior);
}

export interface CompletionRow { id: string; task_id: string; completed_at: string; satisfied_due: string | null; local: number; withdrawn: number; prior_json: string | null }
export const toCompletionRecord = (r: CompletionRow): SaveSphereTaskCompletion => ({ id: r.id, taskId: r.task_id, completedAt: r.completed_at, satisfiedDue: r.satisfied_due });

export const TASK_LOG_KEEP = 1000;

function pruneCompletionLog(db: Db, taskId: string): void {
  db.prepare(
    `DELETE FROM task_completions WHERE task_id = ? AND local = 0 AND id NOT IN (SELECT id FROM task_completions WHERE task_id = ? ORDER BY completed_at DESC, id DESC LIMIT ?)`,
  ).run(taskId, taskId, TASK_LOG_KEEP);
}

// ---- Apply ----------------------------------------------------------------------------------------------------------------------------------------------

export interface LogApplied {
  tombstones: number;
  /** Items whose rows changed (the caller emits them as changed items). */
  itemIds: string[];
}

const heldItem = (ctx: ReplicaContext, itemId: string): boolean => itemRow(ctx.db, itemId) !== undefined;

/** Applies the log part of a feed page inside the page's transaction. `entities` holds the bodies `logRefs` asked for. */
export function applyLogs(ctx: ReplicaContext, changes: LogChanges, entities: ReplicaEntities): LogApplied {
  const { db } = ctx;
  const itemIds = new Set<string>();
  const cards = new Map<string, { itemId: string; ordinal: number }>();
  const touchCard = (itemId: string, ordinal: number): void => { cards.set(cardIdOf(itemId, ordinal), { itemId, ordinal }); };
  let tombstones = 0;

  for (const id of changes.dead['task-completion']) {
    tombstones++;
    const row = getRow<{ task_id: string }>(db.prepare('SELECT task_id FROM task_completions WHERE id = ? AND local = 0'), id);
    if (row === undefined) continue;
    db.prepare('DELETE FROM task_completions WHERE id = ?').run(id);
    itemIds.add(row.task_id);
  }
  for (const id of changes.dead.reminder) {
    tombstones++;
    const row = getRow<{ item_id: string }>(db.prepare('SELECT item_id FROM reminders WHERE id = ? AND local = 0'), id);
    if (row === undefined) continue;
    db.prepare('DELETE FROM reminders WHERE id = ?').run(id);
    itemIds.add(row.item_id);
  }
  for (const id of changes.dead['card-review']) {
    tombstones++;
    const row = getRow<{ item_id: string; ordinal: number }>(db.prepare('SELECT item_id, ordinal FROM card_reviews WHERE id = ? AND local = 0'), id);
    if (row === undefined) continue;
    db.prepare('DELETE FROM card_reviews WHERE id = ?').run(id);
    touchCard(row.item_id, row.ordinal);
    itemIds.add(row.item_id);
  }
  for (const id of changes.dead['card-state']) {
    tombstones++;
    const key = parseCardKey(id);
    if (key === null) continue;
    db.prepare('DELETE FROM card_state WHERE item_id = ? AND ordinal = ?').run(key.itemId, key.ordinal);
    itemIds.add(key.itemId);
  }

  const each = <T>(rows: readonly T[] | undefined, write: (row: T) => void): void => {
    for (const row of rows ?? []) {
      try { write(row); } catch { /* a malformed row is ignored, never thrown */ }
    }
  };

  each(entities.taskCompletions, (c) => {
    if (!changes.live['task-completion'].has(c.id) || !heldItem(ctx, c.taskId)) return;
    db.prepare('INSERT OR IGNORE INTO task_completions(id, task_id, completed_at, satisfied_due) VALUES(?, ?, ?, ?)').run(c.id, c.taskId, c.completedAt, c.satisfiedDue);
    pruneCompletionLog(db, c.taskId);
    itemIds.add(c.taskId);
  });

  each(entities.reminders, (incoming) => {
    if (!changes.live.reminder.has(incoming.id) || !heldItem(ctx, incoming.itemId)) return;
    const have = reminderRow(db, incoming.id);
    const theirs: Reminder = { id: incoming.id, itemId: incoming.itemId, kind: incoming.kind, at: incoming.at, state: incoming.state, ...(incoming.snoozedUntil === null ? {} : { snoozedUntil: incoming.snoozedUntil }), updatedAt: incoming.updatedAt };
    if (have === undefined) writeReminder(db, theirs, { local: 0, withdrawn: 0, prior: null });
    else {
      const merged = mergeReminder(toReminder(have), theirs);
      // An unacknowledged local edit keeps its flags; the Hub's version becomes the row a refusal falls back to.
      const prior = have.prior_json === null ? null : JSON.stringify(mergeReminder(JSON.parse(have.prior_json) as Reminder, theirs));
      writeReminder(db, merged, { local: have.local, withdrawn: have.withdrawn, prior });
    }
    itemIds.add(incoming.itemId);
  });

  each(entities.cardStates, (s) => {
    if (!changes.live['card-state'].has(cardIdOf(s.itemId, s.ordinal)) || !heldItem(ctx, s.itemId)) return;
    const have = cardRow(db, s.itemId, s.ordinal);
    if (have === undefined) {
      db.prepare(
        `INSERT INTO card_state(item_id, ordinal, card_key, kind, due, stability, difficulty, elapsed_days, scheduled_days, learning_step, reps, lapses, state, last_review, updated_at, revision) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(s.itemId, s.ordinal, s.cardKey, s.kind, s.due, s.stability, s.difficulty, s.elapsedDays, s.scheduledDays, s.learningStep, s.reps, s.lapses, s.state, s.lastReview, s.updatedAt, s.revision);
    } else {
      db.prepare('UPDATE card_state SET card_key = ?, kind = ?, revision = MAX(revision, ?) WHERE item_id = ? AND ordinal = ?').run(s.cardKey, s.kind, s.revision, s.itemId, s.ordinal);
      // The served scheduling is used only while the log has nothing to say (the recompute below keeps the replayed state otherwise).
      if (getRow(db.prepare('SELECT 1 AS x FROM card_reviews WHERE item_id = ? AND ordinal = ? LIMIT 1'), s.itemId, s.ordinal) === undefined) {
        db.prepare(
          'UPDATE card_state SET due = ?, stability = ?, difficulty = ?, elapsed_days = ?, scheduled_days = ?, learning_step = ?, reps = ?, lapses = ?, state = ?, last_review = ?, updated_at = ? WHERE item_id = ? AND ordinal = ?',
        ).run(s.due, s.stability, s.difficulty, s.elapsedDays, s.scheduledDays, s.learningStep, s.reps, s.lapses, s.state, s.lastReview, s.updatedAt, s.itemId, s.ordinal);
      }
    }
    touchCard(s.itemId, s.ordinal);
    itemIds.add(s.itemId);
  });

  each(entities.cardReviews, (r: SaveSphereCardReview) => {
    if (!changes.live['card-review'].has(r.id) || !heldItem(ctx, r.itemId)) return;
    db.prepare(
      'INSERT OR IGNORE INTO card_reviews(id, item_id, ordinal, kind, rating, reviewed_at, duration_ms, state_before, target_id) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(r.id, r.itemId, r.ordinal, r.kind, r.rating, r.reviewedAt, r.durationMs, r.stateBefore === null ? null : JSON.stringify(r.stateBefore), r.targetId);
    touchCard(r.itemId, r.ordinal);
    itemIds.add(r.itemId);
  });

  for (const { itemId, ordinal } of cards.values()) recomputeCard(ctx, itemId, ordinal);
  return { tombstones, itemIds: [...itemIds] };
}

/** What an item purge removes (the replica has no foreign keys). */
export function onItemRemovedLogs(db: Db, itemId: string): void {
  db.prepare('DELETE FROM task_completions WHERE task_id = ?').run(itemId);
  for (const table of ['reminders', 'card_state', 'card_reviews', 'property_pending']) db.prepare(`DELETE FROM ${table} WHERE item_id = ?`).run(itemId);
}

export type { SaveSphereCardState };

// ---- The task as its stored properties ---------------------------------------------------------------------------------------------------------------

export const TASK_PROPS = { status: 'builtin:task:status', due: 'builtin:task:due', completedAt: 'builtin:task:completed_at', recurrence: 'builtin:task:recurrence', priority: 'builtin:task:priority' } as const;

export interface LocalTask { id: string; status: 'todo' | 'doing' | 'done' | 'cancelled'; due: string | null; completedAt: string | null; recurrence: string | null; priority: string | null }

const asText = (value: ItemPropertyValue | undefined): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** The task fields a completion, an agenda row and the reminder derivation read: the stored values (the optimistic ones included), a missing status being `todo`. */
export function readLocalTask(db: Db, taskId: string): LocalTask {
  const status = asText(readStoredProperty(db, taskId, TASK_PROPS.status)?.value);
  return {
    id: taskId,
    status: status === 'doing' || status === 'done' || status === 'cancelled' ? status : 'todo',
    due: asText(readStoredProperty(db, taskId, TASK_PROPS.due)?.value),
    completedAt: asText(readStoredProperty(db, taskId, TASK_PROPS.completedAt)?.value),
    recurrence: asText(readStoredProperty(db, taskId, TASK_PROPS.recurrence)?.value),
    priority: asText(readStoredProperty(db, taskId, TASK_PROPS.priority)?.value),
  };
}

/** Records what the Hub holds for a property before the first unacknowledged local edit of it, then writes the optimistic value (the stored revision is kept: only the Hub moves it). */
export function writeOptimistic(db: Db, itemId: string, propertyId: string, kind: PropertyKind, value: ItemPropertyValue | null, now: string): void {
  const stored = readStoredProperty(db, itemId, propertyId);
  if (readPending(db, itemId, propertyId) === undefined) writePending(db, itemId, propertyId, { base: stored?.value ?? null, baseRevision: stored?.revision ?? 0 });
  writeStoredProperty(db, itemId, propertyId, kind, value, stored?.revision ?? 0, now);
}

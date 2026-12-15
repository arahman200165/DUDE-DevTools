import type { SaveSphereCardReview, SaveSphereCardState, SaveSphereReminder, SaveSphereTaskCompletion } from '@dude-devtools/contracts/hub';
import { mergeReminder } from '@dude-devtools/savesphere/reminder';
import type { Reminder } from '@dude-devtools/savesphere/reminder';
import { isPropertyKind, propertyValueColumns, propertyValueFromColumns } from '@dude-devtools/savesphere/structure';
import type { ItemPropertyValue, PropertyKind } from '@dude-devtools/savesphere/structure';
import { builtinPropertyDefSeed } from '@dude-devtools/savesphere/structure-builtins';
import { createScheduler, replayCardState } from '@dude-devtools/savesphere-srs';
import type { LogEntry, Scheduler } from '@dude-devtools/savesphere-srs';
import type { SqlConnection } from '../storage/sql';
import type { ReplicaContext } from './context';
import { isoNow, itemRow } from './context';
import type { LogEntityKind, ReplicaEntities, ReplicaEntityRef } from './types';

/**
 * The task completion log, reminders and flashcards on the Android replica (32-SS5, Milestone 1021, schema version 7; PD-247 to PD-250): the twin of `apps/device-agent/src/savesphere/replica-structure-store.ts`, with the same
 * tables, the same rules and the same functions over the async SQL port, so a desktop replica and an Android replica that hold the same feed hold the same rows. Four feed kinds arrive through the same feed and entity reads
 * as every other kind:
 *
 * - `task-completion`: the append-only completion log, a UNION by id (`INSERT OR IGNORE`); a `delete` is an undo on another replica (the row goes), and the newest 1,000 per task are kept like the Hub keeps them.
 * - `reminder`: last writer wins by `updatedAt` through the portable `mergeReminder`, so a replica that merges two versions in any order reaches the Hub's row.
 * - `card-review`: the append-only review log, a union by id; an undo is a compensating row.
 * - `card-state`: gives a card its existence, kind and key. The scheduling columns are NEVER taken from the Hub when the log can say it: after a page, every card the page touched is recomputed by `replayCardState` over the merged
 *   log (the function the Hub runs), so replicas that hold the same union hold the same state.
 *
 * A row for an item this replica does not hold is dropped (a vault item is never held). A row this device made and the Hub has not acknowledged (`local = 1`) is never removed by the feed. A body that fails the table's CHECKs
 * is skipped, never thrown: one bad row cannot wedge the cursor. Every function takes the connection of the caller's transaction.
 */

export type LogKind = LogEntityKind;
export const LOG_KINDS: readonly LogKind[] = ['task-completion', 'reminder', 'card-review', 'card-state'];
export const isLogKind = (kind: string): kind is LogKind => (LOG_KINDS as readonly string[]).includes(kind);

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

export const cardRow = async (c: SqlConnection, itemId: string, ordinal: number): Promise<CardRow | null> =>
  c.first<CardRow>(`SELECT ${CARD_COLUMNS} FROM card_state WHERE item_id = ? AND ordinal = ?`, itemId, ordinal);

export const reviewRows = (c: SqlConnection, itemId: string, ordinal: number): Promise<ReviewRow[]> =>
  c.all<ReviewRow>(`SELECT ${REVIEW_COLUMNS} FROM card_reviews WHERE item_id = ? AND ordinal = ? ORDER BY reviewed_at, id`, itemId, ordinal);

const parseJson = <T>(text: string | null): T | null => {
  if (text === null) return null;
  try { return JSON.parse(text) as T; } catch { return null; }
};

export const createdAtOf = async (c: SqlConnection, itemId: string): Promise<string> =>
  (await c.first<{ created_at: string }>('SELECT created_at FROM items WHERE item_id = ?', itemId))?.created_at ?? new Date(0).toISOString();

/** The card's whole log as portable entries, in the total order: the Hub's `loadLog`. */
export async function logEntriesOf(c: SqlConnection, itemId: string, ordinal: number): Promise<LogEntry[]> {
  const cardId = cardIdOf(itemId, ordinal);
  const placeholder = cardScheduler().newCardState(await createdAtOf(c, itemId));
  return (await reviewRows(c, itemId, ordinal)).map((row): LogEntry => row.kind === 'undo'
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

/**
 * Replays the card's merged log and stores the state when it changed. Returns whether a card row exists and changed. A card with no review row at all keeps what the Hub fed, except when `emptyLogIsNew` says the log was
 * emptied by a rollback (a refused review): then the replay of the empty log (a new card) is the state, so a refused first review does not leave the optimistic one behind.
 */
export async function recomputeCard(c: SqlConnection, ctx: ReplicaContext, itemId: string, ordinal: number, emptyLogIsNew = false): Promise<boolean> {
  const row = await cardRow(c, itemId, ordinal);
  if (row === null) return false;
  if (!emptyLogIsNew && await c.first('SELECT 1 AS x FROM card_reviews WHERE item_id = ? AND ordinal = ? LIMIT 1', itemId, ordinal) === null) return false;
  const state = replayCardState(cardIdOf(itemId, ordinal), await logEntriesOf(c, itemId, ordinal), { now: await createdAtOf(c, itemId), scheduler: cardScheduler() });
  const same = row.due === state.due && row.stability === state.stability && row.difficulty === state.difficulty && row.elapsed_days === state.elapsedDays && row.scheduled_days === state.scheduledDays
    && row.learning_step === state.learningStep && row.reps === state.reps && row.lapses === state.lapses && row.state === state.state && (row.last_review ?? null) === (state.lastReview ?? null);
  if (same) return false;
  await c.run(
    `UPDATE card_state SET due = ?, stability = ?, difficulty = ?, elapsed_days = ?, scheduled_days = ?, learning_step = ?, reps = ?, lapses = ?, state = ?, last_review = ?, updated_at = ? WHERE item_id = ? AND ordinal = ?`,
    state.due, state.stability, state.difficulty, state.elapsedDays, state.scheduledDays, state.learningStep, state.reps, state.lapses, state.state, state.lastReview ?? null, isoNow(ctx), itemId, ordinal,
  );
  return true;
}

// ---- Property values (the local half of an optimistic edit) --------------------------------------------------------------------------------------------

export interface StoredProperty { value: ItemPropertyValue; revision: number; updatedAt: string; kind: PropertyKind }

export interface PropertyDefInfo { kind: PropertyKind; config: Record<string, unknown>; typeId: string; deleted: boolean }

/** The definition of a property as this device knows it: its row, else the built-in seed (the Hub announces the seeds through the feed, but a fresh replica may not have had them yet). */
export async function propertyDefOf(c: SqlConnection, propertyId: string): Promise<PropertyDefInfo | undefined> {
  const r = await c.first<{ kind: string; type_id: string; deleted_at: string | null; config: string }>('SELECT kind, type_id, deleted_at, config FROM property_defs WHERE id = ?', propertyId);
  if (r !== null) return isPropertyKind(r.kind) ? { kind: r.kind, typeId: r.type_id, deleted: r.deleted_at !== null, config: parseJson<Record<string, unknown>>(r.config) ?? {} } : undefined;
  const seed = builtinPropertyDefSeed(propertyId);
  return seed === undefined || !isPropertyKind(seed.kind) ? undefined : { kind: seed.kind, typeId: seed.typeId, deleted: false, config: seed.config as Record<string, unknown> };
}

export async function readStoredProperty(c: SqlConnection, itemId: string, propertyId: string): Promise<StoredProperty | undefined> {
  const r = await c.first<{ value_text: string | null; value_number: number | null; value_bool: 0 | 1 | null; value_date: string | null; value_json: string | null; revision: number; updated_at: string }>(
    'SELECT value_text, value_number, value_bool, value_date, value_json, revision, updated_at FROM item_properties WHERE item_id = ? AND property_id = ?', itemId, propertyId,
  );
  const kind = r === null ? undefined : (await propertyDefOf(c, propertyId))?.kind;
  if (r === null || kind === undefined) return undefined;
  const value = propertyValueFromColumns(kind, { valueText: r.value_text, valueNumber: r.value_number, valueBool: r.value_bool, valueDate: r.value_date, valueJson: r.value_json });
  return value === null ? undefined : { value, revision: r.revision, updatedAt: r.updated_at, kind };
}

/** Writes (value) or deletes (null) the stored row. The revision is whatever the caller says: only the Hub moves it. */
export async function writeStoredProperty(c: SqlConnection, itemId: string, propertyId: string, kind: PropertyKind, value: ItemPropertyValue | null, revision: number, updatedAt: string): Promise<void> {
  if (value === null) { await c.run('DELETE FROM item_properties WHERE item_id = ? AND property_id = ?', itemId, propertyId); return; }
  const col = propertyValueColumns(kind, value);
  await c.run(
    `INSERT OR REPLACE INTO item_properties(item_id, property_id, value_text, value_number, value_bool, value_date, value_json, base, revision, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    itemId, propertyId, col.valueText, col.valueNumber, col.valueBool, col.valueDate, col.valueJson, JSON.stringify(value), Math.max(1, revision), updatedAt,
  );
}

export interface PendingProperty { base: ItemPropertyValue | null; baseRevision: number }

export async function readPending(c: SqlConnection, itemId: string, propertyId: string): Promise<PendingProperty | undefined> {
  const r = await c.first<{ base_json: string | null; base_revision: number }>('SELECT base_json, base_revision FROM property_pending WHERE item_id = ? AND property_id = ?', itemId, propertyId);
  return r === null ? undefined : { base: parseJson<ItemPropertyValue>(r.base_json), baseRevision: r.base_revision };
}

export async function writePending(c: SqlConnection, itemId: string, propertyId: string, pending: PendingProperty): Promise<void> {
  await c.run('INSERT OR REPLACE INTO property_pending(item_id, property_id, base_json, base_revision) VALUES(?, ?, ?, ?)', itemId, propertyId, pending.base === null ? null : JSON.stringify(pending.base), pending.baseRevision);
}

export const clearPending = (c: SqlConnection, itemId: string, propertyId: string): Promise<void> => c.run('DELETE FROM property_pending WHERE item_id = ? AND property_id = ?', itemId, propertyId);

// ---- Rows as the contract shapes ------------------------------------------------------------------------------------------------------------------------

export interface ReminderRow { id: string; item_id: string; kind: Reminder['kind']; at: string; state: Reminder['state']; snoozed_until: string | null; updated_at: string; local: number; withdrawn: number; prior_json: string | null }
export const REMINDER_COLUMNS = 'id, item_id, kind, at, state, snoozed_until, updated_at, local, withdrawn, prior_json';

export const toReminder = (r: ReminderRow): Reminder => ({ id: r.id, itemId: r.item_id, kind: r.kind, at: r.at, state: r.state, ...(r.snoozed_until === null ? {} : { snoozedUntil: r.snoozed_until }), updatedAt: r.updated_at });
export const toReminderRecord = (r: ReminderRow): SaveSphereReminder => ({ id: r.id, itemId: r.item_id, kind: r.kind, at: r.at, state: r.state, snoozedUntil: r.snoozed_until, updatedAt: r.updated_at });
export const reminderRow = async (c: SqlConnection, id: string): Promise<ReminderRow | null> => c.first<ReminderRow>(`SELECT ${REMINDER_COLUMNS} FROM reminders WHERE id = ?`, id);

export async function writeReminder(c: SqlConnection, r: Reminder, flags: { local: number; withdrawn: number; prior: string | null }): Promise<void> {
  await c.run(
    `INSERT INTO reminders(id, item_id, kind, at, state, snoozed_until, updated_at, local, withdrawn, prior_json) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET item_id = excluded.item_id, kind = excluded.kind, at = excluded.at, state = excluded.state, snoozed_until = excluded.snoozed_until, updated_at = excluded.updated_at,
       local = excluded.local, withdrawn = excluded.withdrawn, prior_json = excluded.prior_json`,
    r.id, r.itemId, r.kind, r.at, r.state, r.snoozedUntil ?? null, r.updatedAt, flags.local, flags.withdrawn, flags.prior,
  );
}

export interface CompletionRow { id: string; task_id: string; completed_at: string; satisfied_due: string | null; local: number; withdrawn: number; prior_json: string | null }
export const COMPLETION_COLUMNS = 'id, task_id, completed_at, satisfied_due, local, withdrawn, prior_json';
export const toCompletionRecord = (r: CompletionRow): SaveSphereTaskCompletion => ({ id: r.id, taskId: r.task_id, completedAt: r.completed_at, satisfiedDue: r.satisfied_due });

export const TASK_LOG_KEEP = 1000;

async function pruneCompletionLog(c: SqlConnection, taskId: string): Promise<void> {
  await c.run(
    `DELETE FROM task_completions WHERE task_id = ? AND local = 0 AND id NOT IN (SELECT id FROM task_completions WHERE task_id = ? ORDER BY completed_at DESC, id DESC LIMIT ?)`,
    taskId, taskId, TASK_LOG_KEEP,
  );
}

// ---- Apply ----------------------------------------------------------------------------------------------------------------------------------------------

export interface LogApplied {
  tombstones: number;
  /** Items whose rows changed (the caller emits them as changed items). */
  itemIds: string[];
}

const heldItem = async (c: SqlConnection, itemId: string): Promise<boolean> => (await itemRow(c, itemId)) !== null;

/** Applies the log part of a feed page inside the page's transaction. `entities` holds the bodies `logRefs` asked for. */
export async function applyLogs(c: SqlConnection, ctx: ReplicaContext, changes: LogChanges, entities: ReplicaEntities): Promise<LogApplied> {
  const itemIds = new Set<string>();
  const cards = new Map<string, { itemId: string; ordinal: number }>();
  const touchCard = (itemId: string, ordinal: number): void => { cards.set(cardIdOf(itemId, ordinal), { itemId, ordinal }); };
  let tombstones = 0;

  for (const id of changes.dead['task-completion']) {
    tombstones++;
    const row = await c.first<{ task_id: string }>('SELECT task_id FROM task_completions WHERE id = ? AND local = 0', id);
    if (row === null) continue;
    await c.run('DELETE FROM task_completions WHERE id = ?', id);
    itemIds.add(row.task_id);
  }
  for (const id of changes.dead.reminder) {
    tombstones++;
    const row = await c.first<{ item_id: string }>('SELECT item_id FROM reminders WHERE id = ? AND local = 0', id);
    if (row === null) continue;
    await c.run('DELETE FROM reminders WHERE id = ?', id);
    itemIds.add(row.item_id);
  }
  for (const id of changes.dead['card-review']) {
    tombstones++;
    const row = await c.first<{ item_id: string; ordinal: number }>('SELECT item_id, ordinal FROM card_reviews WHERE id = ? AND local = 0', id);
    if (row === null) continue;
    await c.run('DELETE FROM card_reviews WHERE id = ?', id);
    touchCard(row.item_id, row.ordinal);
    itemIds.add(row.item_id);
  }
  for (const id of changes.dead['card-state']) {
    tombstones++;
    const key = parseCardKey(id);
    if (key === null) continue;
    await c.run('DELETE FROM card_state WHERE item_id = ? AND ordinal = ?', key.itemId, key.ordinal);
    itemIds.add(key.itemId);
  }

  const each = async <T>(rows: readonly T[] | undefined, write: (row: T) => Promise<void>): Promise<void> => {
    for (const row of rows ?? []) {
      try { await write(row); } catch { /* a malformed row is ignored, never thrown */ }
    }
  };

  await each(entities.taskCompletions, async (completion) => {
    if (!changes.live['task-completion'].has(completion.id) || !await heldItem(c, completion.taskId)) return;
    await c.run('INSERT OR IGNORE INTO task_completions(id, task_id, completed_at, satisfied_due) VALUES(?, ?, ?, ?)', completion.id, completion.taskId, completion.completedAt, completion.satisfiedDue);
    await pruneCompletionLog(c, completion.taskId);
    itemIds.add(completion.taskId);
  });

  await each(entities.reminders, async (incoming) => {
    if (!changes.live.reminder.has(incoming.id) || !await heldItem(c, incoming.itemId)) return;
    const have = await reminderRow(c, incoming.id);
    const theirs: Reminder = { id: incoming.id, itemId: incoming.itemId, kind: incoming.kind, at: incoming.at, state: incoming.state, ...(incoming.snoozedUntil === null ? {} : { snoozedUntil: incoming.snoozedUntil }), updatedAt: incoming.updatedAt };
    if (have === null) await writeReminder(c, theirs, { local: 0, withdrawn: 0, prior: null });
    else {
      const merged = mergeReminder(toReminder(have), theirs);
      // An unacknowledged local edit keeps its flags; the Hub's version becomes the row a refusal falls back to.
      const prior = have.prior_json === null ? null : JSON.stringify(mergeReminder(JSON.parse(have.prior_json) as Reminder, theirs));
      await writeReminder(c, merged, { local: have.local, withdrawn: have.withdrawn, prior });
    }
    itemIds.add(incoming.itemId);
  });

  await each(entities.cardStates, async (s: SaveSphereCardState) => {
    if (!changes.live['card-state'].has(cardIdOf(s.itemId, s.ordinal)) || !await heldItem(c, s.itemId)) return;
    const have = await cardRow(c, s.itemId, s.ordinal);
    if (have === null) {
      await c.run(
        `INSERT INTO card_state(item_id, ordinal, card_key, kind, due, stability, difficulty, elapsed_days, scheduled_days, learning_step, reps, lapses, state, last_review, updated_at, revision) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        s.itemId, s.ordinal, s.cardKey, s.kind, s.due, s.stability, s.difficulty, s.elapsedDays, s.scheduledDays, s.learningStep, s.reps, s.lapses, s.state, s.lastReview, s.updatedAt, s.revision,
      );
    } else {
      await c.run('UPDATE card_state SET card_key = ?, kind = ?, revision = MAX(revision, ?) WHERE item_id = ? AND ordinal = ?', s.cardKey, s.kind, s.revision, s.itemId, s.ordinal);
      // The served scheduling is used only while the log has nothing to say (the recompute below keeps the replayed state otherwise).
      if (await c.first('SELECT 1 AS x FROM card_reviews WHERE item_id = ? AND ordinal = ? LIMIT 1', s.itemId, s.ordinal) === null) {
        await c.run(
          'UPDATE card_state SET due = ?, stability = ?, difficulty = ?, elapsed_days = ?, scheduled_days = ?, learning_step = ?, reps = ?, lapses = ?, state = ?, last_review = ?, updated_at = ? WHERE item_id = ? AND ordinal = ?',
          s.due, s.stability, s.difficulty, s.elapsedDays, s.scheduledDays, s.learningStep, s.reps, s.lapses, s.state, s.lastReview, s.updatedAt, s.itemId, s.ordinal,
        );
      }
    }
    touchCard(s.itemId, s.ordinal);
    itemIds.add(s.itemId);
  });

  await each(entities.cardReviews, async (r: SaveSphereCardReview) => {
    if (!changes.live['card-review'].has(r.id) || !await heldItem(c, r.itemId)) return;
    await c.run(
      'INSERT OR IGNORE INTO card_reviews(id, item_id, ordinal, kind, rating, reviewed_at, duration_ms, state_before, target_id) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)',
      r.id, r.itemId, r.ordinal, r.kind, r.rating, r.reviewedAt, r.durationMs, r.stateBefore === null ? null : JSON.stringify(r.stateBefore), r.targetId,
    );
    touchCard(r.itemId, r.ordinal);
    itemIds.add(r.itemId);
  });

  for (const { itemId, ordinal } of cards.values()) await recomputeCard(c, ctx, itemId, ordinal);
  return { tombstones, itemIds: [...itemIds] };
}

/** What an item purge removes (the replica has no foreign keys). */
export async function onItemRemovedLogs(c: SqlConnection, itemId: string): Promise<void> {
  await c.run('DELETE FROM task_completions WHERE task_id = ?', itemId);
  for (const table of ['reminders', 'card_state', 'card_reviews', 'property_pending']) await c.run(`DELETE FROM ${table} WHERE item_id = ?`, itemId);
}

// ---- The task as its stored properties ---------------------------------------------------------------------------------------------------------------

export const TASK_PROPS = { status: 'builtin:task:status', due: 'builtin:task:due', completedAt: 'builtin:task:completed_at', recurrence: 'builtin:task:recurrence', priority: 'builtin:task:priority' } as const;

export interface LocalTask { id: string; status: 'todo' | 'doing' | 'done' | 'cancelled'; due: string | null; completedAt: string | null; recurrence: string | null; priority: string | null }

const asText = (value: ItemPropertyValue | undefined): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** The task fields a completion, an agenda row and the reminder derivation read: the stored values (the optimistic ones included), a missing status being `todo`. */
export async function readLocalTask(c: SqlConnection, taskId: string): Promise<LocalTask> {
  const status = asText((await readStoredProperty(c, taskId, TASK_PROPS.status))?.value);
  return {
    id: taskId,
    status: status === 'doing' || status === 'done' || status === 'cancelled' ? status : 'todo',
    due: asText((await readStoredProperty(c, taskId, TASK_PROPS.due))?.value),
    completedAt: asText((await readStoredProperty(c, taskId, TASK_PROPS.completedAt))?.value),
    recurrence: asText((await readStoredProperty(c, taskId, TASK_PROPS.recurrence))?.value),
    priority: asText((await readStoredProperty(c, taskId, TASK_PROPS.priority))?.value),
  };
}

/** Records what the Hub holds for a property before the first unacknowledged local edit of it, then writes the optimistic value (the stored revision is kept: only the Hub moves it). */
export async function writeOptimistic(c: SqlConnection, itemId: string, propertyId: string, kind: PropertyKind, value: ItemPropertyValue | null, now: string): Promise<void> {
  const stored = await readStoredProperty(c, itemId, propertyId);
  if (await readPending(c, itemId, propertyId) === undefined) await writePending(c, itemId, propertyId, { base: stored?.value ?? null, baseRevision: stored?.revision ?? 0 });
  await writeStoredProperty(c, itemId, propertyId, kind, value, stored?.revision ?? 0, now);
}

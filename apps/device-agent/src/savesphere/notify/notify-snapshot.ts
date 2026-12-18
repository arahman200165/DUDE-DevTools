import { bucketOf, dueReminders, effectiveInstantMs, notifiableItemIds } from '@dude-devtools/savesphere';
import type { CollectItem, CollectTask, Reminder, ResurfaceCardState } from '@dude-devtools/savesphere';
import { allRows } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import type { NotifyKind } from '@dude-devtools/savesphere';
import { readStoredProperty, TASK_PROPS, toReminder, REMINDER_COLUMNS } from '../replica-structure-store.js';
import type { ReminderRow } from '../replica-structure-store.js';

/**
 * What the reminder sweeper reads from `savesphere-replica.db` (32-SS5, Milestone 1040, PD-260, PD-264). READ-ONLY and numbers-and-ids only: it selects the columns the portable due rules need (ids, types, flags,
 * instants, states) and **never a title, a body or a property value other than a task's status and due**. The ids stay inside the Agent: only counts (and, for exactly one item, that item's id in the link path) leave
 * it, through `buildNotificationPayload`.
 *
 * The replica never holds a vault item (the vault does not sync, PD-264) and the portable `collectDueCounts` drops a vault type, trashed, archived and shared items and any id it cannot find among the items anyway, so
 * a reminder on an item that was later moved to the vault or trashed is dropped by both.
 */

export interface NotifySnapshot {
  items: CollectItem[];
  /** Pending and snoozed reminders (a fired or dismissed one is never due). */
  reminders: Reminder[];
  /** Open tasks that have a due value. */
  tasks: CollectTask[];
  /** Cards that are not new and are due at or before `now`. */
  cardState: ResurfaceCardState[];
  /** The earliest instant after `now` at which a card becomes due, or null. */
  nextCardDueMs: number | null;
}

interface ItemMini { item_id: string; type: string; archived: number; trashed_at: string | null }

export function readNotifySnapshot(db: Db, nowIso: string): NotifySnapshot {
  const reminderRows = allRows<ReminderRow>(db.prepare(`SELECT ${REMINDER_COLUMNS} FROM reminders WHERE withdrawn = 0 AND state IN ('pending', 'snoozed') ORDER BY at, id LIMIT 5000`));
  const cardRows = allRows<{ item_id: string; state: ResurfaceCardState['state']; due: string }>(db.prepare(`SELECT item_id, state, due FROM card_state WHERE state <> 'new' AND due <= ? LIMIT 20000`), nowIso);
  const nextCard = allRows<{ due: string }>(db.prepare(`SELECT due FROM card_state WHERE state <> 'new' AND due > ? ORDER BY due LIMIT 1`), nowIso)[0]?.due;
  const taskIds = allRows<{ item_id: string }>(db.prepare(`SELECT item_id FROM items WHERE type = 'task' AND trashed_at IS NULL AND conflict_of IS NULL LIMIT 20000`)).map((r) => r.item_id);

  const tasks: CollectTask[] = [];
  for (const id of taskIds) {
    const due = readStoredProperty(db, id, TASK_PROPS.due)?.value;
    if (typeof due !== 'string' || due === '') continue;
    const status = readStoredProperty(db, id, TASK_PROPS.status)?.value;
    tasks.push({ itemId: id, status: typeof status === 'string' && status !== '' ? status : 'todo', due });
  }

  const wanted = new Set<string>([...reminderRows.map((r) => r.item_id), ...cardRows.map((r) => r.item_id), ...tasks.map((t) => t.itemId)]);
  const items: CollectItem[] = [];
  const all = [...wanted];
  for (let at = 0; at < all.length; at += 400) {
    const ids = all.slice(at, at + 400);
    for (const row of allRows<ItemMini>(db.prepare(`SELECT item_id, type, archived, trashed_at FROM items WHERE conflict_of IS NULL AND item_id IN (${ids.map(() => '?').join(', ')})`), ...ids)) {
      items.push({ id: row.item_id, type: row.type, archived: row.archived === 1, trashedAt: row.trashed_at });
    }
  }
  const nextCardDueMs = nextCard === undefined ? null : Date.parse(nextCard);
  return {
    items, reminders: reminderRows.map(toReminder), tasks, cardState: cardRows.map((r) => ({ itemId: r.item_id, state: r.state, due: r.due })),
    nextCardDueMs: nextCardDueMs !== null && Number.isFinite(nextCardDueMs) ? nextCardDueMs : null,
  };
}

const OPEN_TASK: ReadonlySet<string> = new Set(['todo', 'doing']);

export interface DueIds {
  /** One key per due thing: a reminder (its id and the instant it came due, so a re-snoozed one is announced again), a task (item and due), a card (item and due). Only ever compared, never sent. */
  keys: Record<NotifyKind, string[]>;
  /** The distinct item ids per kind, used only to link straight to the one item when exactly one thing is due. */
  itemIds: Record<NotifyKind, string[]>;
}

/**
 * What is due, by the same predicates `collectDueCounts` uses, as keys to remember what was already announced (a spec pins that the key counts agree with the portable counts). They never leave the Agent. `review` has no
 * source on the desktop (the replica carries no resurfacing attributes), so it is always empty.
 */
export function dueIdsOf(snapshot: NotifySnapshot, nowIso: string, tz: string): DueIds {
  const eligible = notifiableItemIds(snapshot.items);
  const nowMs = Date.parse(nowIso);
  const keys: Record<NotifyKind, string[]> = { reminder: [], task: [], cards: [], review: [] };
  const itemIds: Record<NotifyKind, string[]> = { reminder: [], task: [], cards: [], review: [] };
  if (Number.isNaN(nowMs)) return { keys, itemIds };
  const dueNow = dueReminders(snapshot.reminders.filter((r) => eligible.has(r.itemId)), nowIso);
  keys.reminder = dueNow.map((r) => `${r.id}@${effectiveInstantMs(r)}`);
  itemIds.reminder = [...new Set(dueNow.map((r) => r.itemId))];
  const tasks = snapshot.tasks.filter((t) => {
    if (!eligible.has(t.itemId) || !OPEN_TASK.has(t.status)) return false;
    const bucket = bucketOf({ status: t.status as 'todo' | 'doing', due: t.due }, nowIso, tz);
    return bucket === 'overdue' || bucket === 'today';
  });
  keys.task = tasks.map((t) => `${t.itemId}@${t.due}`);
  itemIds.task = [...new Set(tasks.map((t) => t.itemId))];
  const cards = snapshot.cardState.filter((c) => eligible.has(c.itemId) && c.state !== 'new' && Date.parse(c.due) <= nowMs);
  keys.cards = cards.map((c) => `${c.itemId}@${c.due}`);
  itemIds.cards = [...new Set(cards.map((c) => c.itemId))];
  return { keys, itemIds };
}

/** The earliest instant after `nowMs` at which a pending or snoozed reminder of an eligible item comes due, or null. */
export function nextReminderMs(snapshot: NotifySnapshot, nowMs: number): number | null {
  const eligible = notifiableItemIds(snapshot.items);
  let best: number | null = null;
  for (const r of snapshot.reminders) {
    if (!eligible.has(r.itemId)) continue;
    const ms = effectiveInstantMs(r);
    if (Number.isFinite(ms) && ms > nowMs && (best === null || ms < best)) best = ms;
  }
  return best;
}

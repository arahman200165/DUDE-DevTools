import { isVaultItemType } from '../item.js';
import { dueReminders } from '../reminder.js';
import type { QuietHours, Reminder } from '../reminder.js';
import { resurfaceSuppression } from '../resurface/model.js';
import type { ResurfaceAttr } from '../resurface/model.js';
import type { ResurfaceCandidate, ResurfaceCardState } from '../resurface/engine.js';
import { bucketOf } from '../task.js';
import type { TaskStatus } from '../task.js';
import { decideDelivery } from './delivery.js';
import type { NotifyDecisionReason } from './delivery.js';
import { NOTIFY_KINDS, isNotifyChannel } from './model.js';
import type { NotifyChannel, NotifyKind, NotifyPreferences } from './model.js';
import { normalizeNotifyCounts } from './payload.js';
import type { NotifyAllCounts } from './payload.js';

/**
 * What is due, as COUNTS (32-SS5, Milestone 1039; PD-260, PD-264). Reuses the existing rules: `dueReminders` (reminders, Milestone 1016), `bucketOf` (tasks, Milestone 1015), the card state's `due` (flashcards, Milestone
 * 1018) and the Resurfaced candidates (Milestone 1038); nothing is recomputed here. The result is numbers only: no title, id or text comes out.
 *
 * **What is never counted** (an item is checked against `items` by id): the vault (a vault type or `vault: true`; an id that is not in `items` is dropped too, because the engine cannot prove it is not the vault), the
 * trash, archived items, and anything the owner dismissed, snoozed or marked never-resurface. A reminder on an item that was later moved to the vault is dropped with the item. A reminder that was snoozed (until its
 * instant) or dismissed is not due (`dueReminders`).
 *
 * `review` counts items the Resurfaced engine offers under the rules `linked`, `on-this-day` and `stale`; the `reminders` and `cards` rules are not counted again (they ARE the reminder and cards counts).
 */

export interface CollectItem {
  id: string;
  type: string;
  archived: boolean;
  trashedAt: string | null;
  vault?: boolean;
  shared?: boolean;
  resurface?: ResurfaceAttr | null;
}

export interface CollectTask { itemId: string; status: TaskStatus | string; due: string | null }

export interface CollectDueInput {
  /** An ISO instant. */
  now: string;
  /** The owner's IANA zone: where "due today" and the quiet window are read. */
  tz: string;
  items: readonly CollectItem[];
  reminders: readonly Reminder[];
  tasks: readonly CollectTask[];
  cardState: readonly ResurfaceCardState[];
  /** The result of `computeResurfacing` (its candidates). */
  resurfaceCandidates: readonly ResurfaceCandidate[];
  prefs: NotifyPreferences;
  /** The channel the counts are for; default the in-app channel. */
  channel?: NotifyChannel;
  /** The reminder settings' own quiet hours (Milestone 1016), applied to the reminder count. */
  reminderQuietHours?: QuietHours;
}

export interface DueCounts {
  /** What the channel may show or send right now: each kind is its raw count, or 0 where the preferences, the pause or quiet hours stop it. */
  counts: NotifyAllCounts;
  /** Everything that is due, before the preferences. */
  raw: NotifyAllCounts;
  /** The decision per kind. */
  reasons: Record<NotifyKind, NotifyDecisionReason>;
  /** Present when quiet hours deferred at least one kind: the instant to try again. */
  deferUntil?: Date;
}

const zeros = (): NotifyAllCounts => ({ reminder: 0, task: 0, cards: 0, review: 0 });
const OPEN_TASK: ReadonlySet<string> = new Set(['todo', 'doing']);
const REVIEW_RULES: ReadonlySet<string> = new Set(['linked', 'on-this-day', 'stale']);

/** The item ids that may produce a notification at all: not the vault, not trashed or archived, not shared. */
export function notifiableItemIds(items: readonly CollectItem[]): Set<string> {
  const ids = new Set<string>();
  for (const item of items) {
    if (item.vault === true || item.shared === true || isVaultItemType(item.type) || item.archived || item.trashedAt !== null) continue;
    ids.add(item.id);
  }
  return ids;
}

export function collectDueCounts(input: CollectDueInput): DueCounts {
  const raw = zeros();
  const nowMs = Date.parse(input.now);
  if (!Number.isNaN(nowMs)) {
    const eligible = notifiableItemIds(input.items);
    const byId = new Map(input.items.map((item) => [item.id, item]));

    raw.reminder = dueReminders(input.reminders.filter((r) => eligible.has(r.itemId)), input.now, input.reminderQuietHours).length;

    raw.task = input.tasks.filter((t) => {
      if (!eligible.has(t.itemId) || !OPEN_TASK.has(t.status)) return false;
      const bucket = bucketOf({ status: t.status as TaskStatus, due: t.due }, input.now, input.tz);
      return bucket === 'overdue' || bucket === 'today';
    }).length;

    raw.cards = input.cardState.filter((c) => eligible.has(c.itemId) && c.state !== 'new' && Date.parse(c.due) <= nowMs).length;

    const review = new Set<string>();
    for (const candidate of input.resurfaceCandidates) {
      if (!REVIEW_RULES.has(candidate.rule) || !eligible.has(candidate.itemId)) continue;
      if (resurfaceSuppression(byId.get(candidate.itemId)?.resurface, input.now) !== null) continue;
      review.add(candidate.itemId);
    }
    raw.review = review.size;
  }

  const filtered = filterCountsByPreferences(input.prefs, isNotifyChannel(input.channel) ? input.channel : 'in-app', raw, input.now, input.tz);
  return { counts: filtered.counts, raw, reasons: filtered.reasons, ...(filtered.deferUntil === undefined ? {} : { deferUntil: filtered.deferUntil }) };
}

export interface FilteredCounts {
  counts: NotifyAllCounts;
  reasons: Record<NotifyKind, NotifyDecisionReason>;
  deferUntil?: Date;
}

/**
 * Keeps the counts of the kinds a channel may deliver now and zeroes the rest (`decideDelivery` per kind: pause, channel, kind, digest schedule, quiet hours). The bell calls it for `in-app` over the counts its stores
 * hold; a sender calls it for its own channel. Unreadable counts read as 0 (`normalizeNotifyCounts`).
 */
export function filterCountsByPreferences(prefs: NotifyPreferences, channel: NotifyChannel, rawCounts: unknown, now: string | number | Date, tz?: string): FilteredCounts {
  const raw = normalizeNotifyCounts(rawCounts);
  const counts = zeros();
  const reasons = {} as Record<NotifyKind, NotifyDecisionReason>;
  let deferUntil: Date | undefined;
  for (const kind of NOTIFY_KINDS) {
    const decision = decideDelivery(prefs, channel, kind, now, tz);
    reasons[kind] = decision.reason;
    if (decision.deliver) counts[kind] = raw[kind];
    else if (decision.deferUntil !== undefined && raw[kind] > 0 && (deferUntil === undefined || decision.deferUntil < deferUntil)) deferUntil = decision.deferUntil;
  }
  return { counts, reasons, ...(deferUntil === undefined ? {} : { deferUntil }) };
}

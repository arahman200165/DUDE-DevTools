import type { InboxReason } from './capture.js';

/**
 * The inbox fields of an item and the pure rules that move them (32-SS3, Milestone 894, PD-183, PD-185). `inboxAt` set means untriaged; `inboxReason` is only ever set with it;
 * `snoozedUntil` hides an item from the inbox LIST until that instant (the list applies it, no job clears it). All three are last-writer-wins metadata fields.
 */
export interface InboxState {
  inboxAt: string | null;
  inboxReason: InboxReason | null;
  snoozedUntil: string | null;
}

export const NOT_IN_INBOX: InboxState = { inboxAt: null, inboxReason: null, snoozedUntil: null };

/**
 * The actions that leave the inbox (PD-183): filing into a notebook or collection, adding a tag, archiving, trashing, and pressing Done. Bulk forms exist for every one.
 */
export const INBOX_TRIAGE_ACTIONS = ['file', 'tag', 'archive', 'trash', 'done'] as const;
export type InboxTriageAction = (typeof INBOX_TRIAGE_ACTIONS)[number];

export function isInboxTriageAction(value: unknown): value is InboxTriageAction {
  return typeof value === 'string' && (INBOX_TRIAGE_ACTIONS as readonly string[]).includes(value);
}

/**
 * An item (new, or one a later capture matched) enters or re-enters the inbox at `at` for `reason`. Any snooze ends: whatever the owner postponed has come back.
 */
export function enterInbox(state: InboxState, reason: InboxReason, at: string): InboxState {
  void state;
  return { inboxAt: at, inboxReason: reason, snoozedUntil: null };
}

/** A triage action leaves the inbox. The snooze goes with it (an item that is not untriaged has nothing to hide). */
export function leaveInbox(state: InboxState): InboxState {
  void state;
  return NOT_IN_INBOX;
}

/** Snooze hides an untriaged item until `until`; an item that is not in the inbox has nothing to snooze and is returned unchanged. */
export function snoozeInbox(state: InboxState, until: string): InboxState {
  return state.inboxAt === null ? state : { ...state, snoozedUntil: until };
}

/** Whether the inbox list shows the item at `now` (ISO-8601 UTC strings compare chronologically): untriaged and not snoozed past `now`. */
export function isShownInInbox(state: InboxState, now: string): boolean {
  return state.inboxAt !== null && (state.snoozedUntil === null || state.snoozedUntil <= now);
}

/** Whether the item carries the duplicate badge of PD-185. */
export const hasDuplicateBadge = (state: InboxState): boolean => state.inboxAt !== null && state.inboxReason === 'duplicate';

// ---- The inbox LIST, as every replica and the Hub read it (32-SS5, Milestone 1022, PD-261) ---------------------------------------------------------------------

/** The tabs of the inbox (PD-183, PD-185): everything shown now, the items that need review, and the items a later capture matched. */
export const INBOX_TABS = ['all', 'needs-review', 'duplicates'] as const;
export type InboxTab = (typeof INBOX_TABS)[number];

/** `hide` (the default) leaves out the items a snooze still hides, `show` lists them with the others and `only` lists just them. */
export const INBOX_SNOOZE_FILTERS = ['hide', 'show', 'only'] as const;
export type InboxSnoozeFilter = (typeof INBOX_SNOOZE_FILTERS)[number];

/** The ceilings the Hub applies to the inbox (a replica and the web page repeat them, and a spec keeps them equal). */
export const INBOX_BULK_MAX = 200;
export const INBOX_PAGE_DEFAULT = 50;
export const INBOX_PAGE_MAX = 200;
export const INBOX_TAGS_MAX = 20;
export const INBOX_SNOOZE_MAX_MS = 366 * 24 * 3600_000;

/** The fields of an item the inbox rules read. */
export interface InboxMember extends InboxState {
  trashedAt: string | null;
  /** PD-159: the item was edited after it was deleted elsewhere. It stays in the trash and waits in the inbox with reason `needs-review`. */
  deletedEdit: boolean;
}

/** Whether the item is in the inbox at all, snoozed or not: `inboxAt` set, and not in the trash unless it is a deleted-edit item. (A vault item is never an `items` row on a replica, so it never is.) */
export const isInboxMember = (item: InboxMember): boolean => item.inboxAt !== null && (item.trashedAt === null || item.deletedEdit);

export function matchesInboxTab(state: InboxState, tab: InboxTab): boolean {
  if (tab === 'needs-review') return state.inboxReason === 'needs-review';
  if (tab === 'duplicates') return state.inboxReason === 'duplicate';
  return true;
}

/** Whether the snooze filter lists the item at `now` (ISO-8601 UTC strings compare chronologically). */
export function matchesSnoozeFilter(state: InboxState, filter: InboxSnoozeFilter, now: string): boolean {
  if (filter === 'show') return true;
  const hidden = state.snoozedUntil !== null && state.snoozedUntil > now;
  return filter === 'only' ? hidden : !hidden;
}

/** Newest first by when the item ENTERED the inbox, then by id (the keyset order of the Hub's list and of every replica's). */
export const compareInbox = (a: { inboxAt: string; id: string }, b: { inboxAt: string; id: string }): number =>
  a.inboxAt === b.inboxAt ? (a.id < b.id ? 1 : a.id > b.id ? -1 : 0) : a.inboxAt < b.inboxAt ? 1 : -1;

export interface InboxCounts {
  /** Shown now: the badge and the All tab. */
  total: number;
  needsReview: number;
  duplicates: number;
  /** Hidden by a snooze that has not ended. */
  snoozed: number;
  /** The earliest `snoozedUntil` still in the future (a client asks again then: nothing clears a snooze, the list applies it). */
  nextWakeAt: string | null;
}

export const EMPTY_INBOX_COUNTS: InboxCounts = { total: 0, needsReview: 0, duplicates: 0, snoozed: 0, nextWakeAt: null };

/** The counts of the inbox at `now`, over any iterable of items (members only are counted). */
export function countInbox(items: Iterable<InboxMember>, now: string): InboxCounts {
  const out = { ...EMPTY_INBOX_COUNTS };
  for (const item of items) {
    if (!isInboxMember(item)) continue;
    if (matchesSnoozeFilter(item, 'hide', now)) {
      out.total++;
      if (item.inboxReason === 'needs-review') out.needsReview++;
      else if (item.inboxReason === 'duplicate') out.duplicates++;
    } else {
      out.snoozed++;
      const until = item.snoozedUntil as string;
      if (out.nextWakeAt === null || until < out.nextWakeAt) out.nextWakeAt = until;
    }
  }
  return out;
}

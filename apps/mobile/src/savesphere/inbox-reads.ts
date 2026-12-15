import { INBOX_PAGE_DEFAULT, INBOX_PAGE_MAX } from '@dude-devtools/savesphere/inbox';
import type { InboxCounts, InboxSnoozeFilter, InboxTab } from '@dude-devtools/savesphere/inbox';
import type { ItemRow, ReplicaContext } from './context';
import { ITEM_COLUMNS, hydrateItems, isoNow } from './context';
import { getBookmark } from './query';
import { ReplicaError } from './types';
import type { ReplicaBookmark, ReplicaItem } from './types';

/**
 * The inbox LIST and counts over this phone's rows (32-SS5, Milestone 1022, PD-261): the Android twin of the Agent's `replica-inbox-reads.ts`, the same SQL and the same rule as the Hub's `inbox-service.ts` and the
 * portable `isInboxMember`, `matchesInboxTab` and `matchesSnoozeFilter` of `@dude-devtools/savesphere` (`tests/savesphere-inbox-parity.spec.ts` runs one fixture through both replicas). An item is listed when `inbox_at` is
 * set and it is not in the trash unless it is a deleted-edit item (PD-159); SNOOZE IS EVALUATED WHEN THE LIST IS READ (nothing clears `snoozed_until`, no job runs, no alarm is set: an item whose time has passed simply
 * stops being hidden, and `count().nextWakeAt` says when to ask again); newest first by when the item ENTERED the inbox, keyset-paged. A vault item is never an `items` row on a replica, so it is never listed. The
 * replica holds no capture events, so an entry has no channel and no "seen again" count.
 */

const IN_INBOX = '(i.inbox_at IS NOT NULL AND (i.trashed_at IS NULL OR i.deleted_edit = 1))';
const TABS: readonly string[] = ['all', 'needs-review', 'duplicates'];
const SNOOZE_FILTERS: readonly string[] = ['hide', 'show', 'only'];
const TYPES: readonly string[] = ['note', 'file', 'bookmark'];

export interface InboxListQuery {
  tab?: InboxTab;
  type?: 'note' | 'file' | 'bookmark';
  /** Inclusive lower bound on when the item entered the inbox. */
  from?: string;
  /** Exclusive upper bound on when the item entered the inbox. */
  to?: string;
  snoozed?: InboxSnoozeFilter;
  limit?: number;
  cursor?: string;
}

export interface InboxEntryRow { item: ReplicaItem; channel: null; seenAgainCount: number; lastSeenAt: string | null; bookmark: ReplicaBookmark | null }
export interface InboxPageRow { entries: InboxEntryRow[]; nextCursor: string | null; now: string }
export interface InboxCountRow extends InboxCounts { now: string }

export interface InboxReads {
  list(query?: InboxListQuery): Promise<InboxPageRow>;
  count(): Promise<InboxCountRow>;
}

const invalid = (message: string): ReplicaError => new ReplicaError('invalid', message);

function instant(value: string | undefined, what: string): string | undefined {
  if (value === undefined) return undefined;
  const ms = value.length <= 40 ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(ms)) throw invalid(`${what} is not a valid date.`);
  return new Date(ms).toISOString();
}

// The cursor is opaque to the caller: the keyset (`inbox_at` and the id) as URL-encoded JSON. It is built without Node's `Buffer` (Hermes has none), so it differs from the Agent's text; both are only ever handed back.
const encodeCursor = (k: string, id: string): string => encodeURIComponent(JSON.stringify({ k, id }));
function decodeCursor(cursor: string | undefined): { k: string; id: string } | undefined {
  if (cursor === undefined) return undefined;
  try {
    const value = JSON.parse(decodeURIComponent(cursor)) as { k?: unknown; id?: unknown };
    if (typeof value.k === 'string' && typeof value.id === 'string') return { k: value.k, id: value.id };
  } catch { /* falls through */ }
  throw invalid('The cursor is not valid.');
}

export function createInboxReads(ctx: ReplicaContext): InboxReads {
  const { db } = ctx;
  return {
    async list(query = {}) {
      const tab = query.tab ?? 'all';
      if (!TABS.includes(tab)) throw invalid('Unknown inbox tab.');
      const snoozed = query.snoozed ?? 'hide';
      if (!SNOOZE_FILTERS.includes(snoozed)) throw invalid('Unknown snooze filter.');
      if (query.type !== undefined && !TYPES.includes(query.type)) throw invalid('Unknown item type.');
      const from = instant(query.from, 'from');
      const to = instant(query.to, 'to');
      const limit = Math.min(Math.max(Math.trunc(query.limit ?? INBOX_PAGE_DEFAULT), 1), INBOX_PAGE_MAX);
      const after = decodeCursor(query.cursor);
      const now = isoNow(ctx);
      const where: string[] = [IN_INBOX];
      const params: string[] = [];
      if (tab === 'needs-review') where.push("i.inbox_reason = 'needs-review'");
      else if (tab === 'duplicates') where.push("i.inbox_reason = 'duplicate'");
      if (query.type !== undefined) { where.push('i.type = ?'); params.push(query.type); }
      if (from !== undefined) { where.push('i.inbox_at >= ?'); params.push(from); }
      if (to !== undefined) { where.push('i.inbox_at < ?'); params.push(to); }
      if (snoozed === 'hide') { where.push('(i.snoozed_until IS NULL OR i.snoozed_until <= ?)'); params.push(now); }
      else if (snoozed === 'only') { where.push('(i.snoozed_until IS NOT NULL AND i.snoozed_until > ?)'); params.push(now); }
      if (after !== undefined) { where.push('(i.inbox_at < ? OR (i.inbox_at = ? AND i.item_id < ?))'); params.push(after.k, after.k, after.id); }
      const rows = await db.all<ItemRow>(`SELECT ${ITEM_COLUMNS} FROM items i WHERE ${where.join(' AND ')} ORDER BY i.inbox_at DESC, i.item_id DESC LIMIT ?`, ...params, limit + 1);
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      const items = await hydrateItems(db, page);
      const entries: InboxEntryRow[] = [];
      for (const item of items) entries.push({ item, channel: null, seenAgainCount: 0, lastSeenAt: null, bookmark: item.type === 'bookmark' ? await getBookmark(db, item.id) : null });
      return { entries, nextCursor: rows.length > limit && last !== undefined && last.inbox_at !== null ? encodeCursor(last.inbox_at, last.item_id) : null, now };
    },

    async count() {
      const now = isoNow(ctx);
      const shown = '(i.snoozed_until IS NULL OR i.snoozed_until <= ?)';
      const row = await db.first<{ total: number; needs_review: number; duplicates: number; snoozed: number; next_wake: string | null }>(
        `SELECT
           COALESCE(SUM(CASE WHEN ${shown} THEN 1 ELSE 0 END), 0) AS total,
           COALESCE(SUM(CASE WHEN ${shown} AND i.inbox_reason = 'needs-review' THEN 1 ELSE 0 END), 0) AS needs_review,
           COALESCE(SUM(CASE WHEN ${shown} AND i.inbox_reason = 'duplicate' THEN 1 ELSE 0 END), 0) AS duplicates,
           COALESCE(SUM(CASE WHEN ${shown} THEN 0 ELSE 1 END), 0) AS snoozed,
           MIN(CASE WHEN ${shown} THEN NULL ELSE i.snoozed_until END) AS next_wake
         FROM items i WHERE ${IN_INBOX}`,
        now, now, now, now, now,
      );
      const r = row ?? { total: 0, needs_review: 0, duplicates: 0, snoozed: 0, next_wake: null };
      return { total: r.total, needsReview: r.needs_review, duplicates: r.duplicates, snoozed: r.snoozed, nextWakeAt: r.next_wake, now };
    },
  };
}

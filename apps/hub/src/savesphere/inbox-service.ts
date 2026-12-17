import { isCaptureChannel } from '@dude-devtools/savesphere';
import type { CaptureChannel, InboxReason } from '@dude-devtools/savesphere';
import type { SaveSphereBookmark } from '@dude-devtools/contracts/hub';
import { loadBookmarks } from './capture/bookmark-rows.js';
import { SaveSphereError, auditEvent, clampLimit, commit, decodeCursor, encodeCursor, iso } from './context.js';
import type { SaveSphereActor, SaveSphereContext, SaveSphereErrorCode } from './context.js';
import type { CollectionsService } from './collections-service.js';
import type { ItemView, ItemsService } from './items-service.js';
import { normalizeTagNames } from './memberships.js';
import type { TagsService } from './tags-service.js';

/**
 * The inbox (32-SS3, Milestone 898, PD-183, PD-199): the list, the count and the triage of untriaged items. Nothing here owns state: an item is in the inbox when `items.inbox_at` is set, and the
 * services that already own the writes (items, collections, tags) keep it right: a new capture enters it, a duplicate capture and a conflict copy re-enter it, and filing, tagging, archiving or
 * trashing leaves it (`changeItemSets`, `ItemsService.update` and `setTrashed`). This service COMPOSES them for the inbox view.
 *
 * - **Listed** is the same rule on every replica: `inbox_at` set, not in the trash unless it is a deleted-edit item (PD-159: edited after it was deleted elsewhere, so it stays in the trash and waits
 *   here with reason `needs-review`), and not snoozed past now. SNOOZE IS EVALUATED WHEN THE INBOX IS LISTED OR COUNTED (PD-183): nothing clears `snoozed_until`, there is no job, and an item
 *   whose time has passed simply stops being hidden (the count reports `nextWakeAt` so a client knows when to ask again). Newest first by when the item ENTERED the inbox.
 * - **Triage** is `file`, `tag`, `archive`, `trash`, `done` (all leave the inbox and resolve the review flag, so a conflict copy or deleted-edit item stops being "needs review"), `snooze` and `unsnooze`
 *   (stay in the inbox) and `return` (an item the owner triaged goes back with reason `capture`). A bulk triage is NOT all-or-nothing: each item is its own transaction (its action, the inbox change,
 *   their feed rows and revisions together), and an item that cannot be done (gone, a full notebook, a trashed item that cannot be filed) is reported in its own result while the others go ahead.
 *   A request that is wrong as a whole (no collection for `file`, no tags, a snooze in the past) is refused before anything runs. A trashed deleted-edit item that is filed, tagged or archived is
 *   restored first: the owner has decided to keep it. One `savesphere.inbox-triaged` audit row per call carries the action and the counts (never an id, a title or a name).
 */
export interface InboxListQuery {
  tab?: 'all' | 'needs-review' | 'duplicates';
  type?: string;
  /** The channel that CAPTURED the item. */
  channel?: string;
  /** Inclusive lower bound on when the item entered the inbox (ISO-8601). */
  from?: string;
  /** Exclusive upper bound on when the item entered the inbox (ISO-8601). */
  to?: string;
  /** `hide` (default), `show` or `only` the snoozed items. */
  snoozed?: 'hide' | 'show' | 'only';
  limit?: number;
  cursor?: string;
}

export interface InboxEntry {
  item: ItemView;
  /** The channel of the capture that created the item; null for an item no capture made (a conflict copy). */
  channel: CaptureChannel | null;
  /** Captures of the same thing after the first one (PD-185). */
  seenAgainCount: number;
  lastSeenAt: string | null;
  bookmark: SaveSphereBookmark | null;
  /** The open AI organization suggestions waiting for this item (Milestone 1032, PD-257): a count for a badge; omitted when there are none. Never any suggestion text. */
  suggestionCount?: number;
}

export interface InboxPage {
  entries: InboxEntry[];
  nextCursor: string | null;
}

export interface InboxCount {
  /** Shown now: the badge and the All tab. */
  total: number;
  needsReview: number;
  duplicates: number;
  /** Hidden by a snooze that has not ended. */
  snoozed: number;
  /** The earliest `snoozed_until` still in the future. */
  nextWakeAt: string | null;
}

export type InboxTriageAction = 'file' | 'tag' | 'archive' | 'trash' | 'done' | 'snooze' | 'unsnooze' | 'return';

export interface InboxTriageInput {
  action: InboxTriageAction;
  /** `file`: the notebook or collection. */
  collectionId?: string;
  /** `tag`: the names to add. */
  tags?: string[];
  /** `snooze`: when the item comes back (ISO-8601, in the future, at most a year away). */
  until?: string;
}

export interface InboxTriageResult {
  itemId: string;
  status: 'applied' | 'unchanged' | 'failed';
  /** With `failed`. */
  reason?: SaveSphereErrorCode;
  message?: string;
}

export interface InboxTriageOutcome {
  action: InboxTriageAction;
  results: InboxTriageResult[];
  applied: number;
  unchanged: number;
  failed: number;
}

export interface InboxService {
  list(query?: InboxListQuery): InboxPage;
  count(): InboxCount;
  /** The item as it is now (`not-found` when it is gone): what the single-item triage route answers with. */
  item(id: string): ItemView;
  /** Applies one action to each of 1 to 200 items, each as its own transaction; one audit row for the call. See the file comment for the failure semantics. */
  triage(itemIds: readonly string[], input: InboxTriageInput, actor: SaveSphereActor): InboxTriageOutcome;
}

export const INBOX_BULK_MAX = 200;
export const INBOX_PAGE_DEFAULT = 50;
export const INBOX_PAGE_MAX = 200;
export const INBOX_TAGS_MAX = 20;
export const INBOX_SNOOZE_MAX_MS = 366 * 24 * 3600_000;

const TABS: readonly string[] = ['all', 'needs-review', 'duplicates'];
const SNOOZE_FILTERS: readonly string[] = ['hide', 'show', 'only'];
const ACTIONS: readonly string[] = ['file', 'tag', 'archive', 'trash', 'done', 'snooze', 'unsnooze', 'return'];
const LIST_TYPES: readonly string[] = ['note', 'file', 'bookmark'];
/** The inbox shows live items and trashed deleted-edit ones; this is the predicate every query shares. */
const IN_INBOX = '(i.inbox_at IS NOT NULL AND (i.trashed_at IS NULL OR i.deleted_edit = 1))';

interface EventRow {
  item_id: string;
  kind: string;
  channel: string;
  at: string;
}

function instant(value: string | undefined, what: string): string | undefined {
  if (value === undefined) return undefined;
  const ms = value.length <= 40 ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(ms)) throw new SaveSphereError('invalid', `${what} is not a valid date.`);
  return iso(ms);
}

export function createInboxService(ctx: SaveSphereContext, deps: { items: ItemsService; collections: CollectionsService; tags: TagsService }): InboxService {
  const { db } = ctx;
  const { items, collections, tags } = deps;

  function list(query: InboxListQuery): InboxPage {
    const tab = query.tab ?? 'all';
    if (!TABS.includes(tab)) throw new SaveSphereError('invalid', 'Unknown inbox tab.');
    const snoozed = query.snoozed ?? 'hide';
    if (!SNOOZE_FILTERS.includes(snoozed)) throw new SaveSphereError('invalid', 'Unknown snooze filter.');
    if (query.type !== undefined && !LIST_TYPES.includes(query.type)) throw new SaveSphereError('invalid', 'Unknown item type.');
    if (query.channel !== undefined && !isCaptureChannel(query.channel)) throw new SaveSphereError('invalid', 'Unknown capture channel.');
    const from = instant(query.from, 'from');
    const to = instant(query.to, 'to');
    const limit = clampLimit(query.limit, INBOX_PAGE_DEFAULT, INBOX_PAGE_MAX);
    const after = decodeCursor(query.cursor, (v): v is { k: string; id: string } => typeof v === 'object' && v !== null && typeof (v as { k?: unknown }).k === 'string' && typeof (v as { id?: unknown }).id === 'string');
    const now = iso(ctx.now());

    const where: string[] = [IN_INBOX];
    const params: (string | number)[] = [];
    if (tab === 'needs-review') where.push("i.inbox_reason = 'needs-review'");
    else if (tab === 'duplicates') where.push("i.inbox_reason = 'duplicate'");
    if (query.type !== undefined) { where.push('i.type = ?'); params.push(query.type); }
    if (query.channel !== undefined) {
      where.push("EXISTS (SELECT 1 FROM capture_events e WHERE e.item_id = i.id AND e.kind = 'captured' AND e.channel = ?)");
      params.push(query.channel);
    }
    if (from !== undefined) { where.push('i.inbox_at >= ?'); params.push(from); }
    if (to !== undefined) { where.push('i.inbox_at < ?'); params.push(to); }
    if (snoozed === 'hide') { where.push('(i.snoozed_until IS NULL OR i.snoozed_until <= ?)'); params.push(now); }
    else if (snoozed === 'only') { where.push('(i.snoozed_until IS NOT NULL AND i.snoozed_until > ?)'); params.push(now); }
    if (after !== undefined) { where.push('(i.inbox_at < ? OR (i.inbox_at = ? AND i.id < ?))'); params.push(after.k, after.k, after.id); }

    const rows = db.prepare(`SELECT i.id AS id, i.inbox_at AS k FROM items i WHERE ${where.join(' AND ')} ORDER BY i.inbox_at DESC, i.id DESC LIMIT ?`).all(...params, limit + 1) as unknown as { id: string; k: string }[];
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const ids = page.map((row) => row.id);
    const views = items.getMany(ids);
    const bookmarks = loadBookmarks(ctx, views.filter((view) => view.type === 'bookmark').map((view) => view.id));

    const channels = new Map<string, CaptureChannel>();
    const seen = new Map<string, { count: number; last: string }>();
    if (ids.length > 0) {
      const events = db.prepare(`SELECT item_id, kind, channel, at FROM capture_events WHERE item_id IN (${ids.map(() => '?').join(', ')}) ORDER BY at, id`).all(...ids) as unknown as EventRow[];
      for (const event of events) {
        if (event.kind === 'captured') { if (!channels.has(event.item_id)) channels.set(event.item_id, event.channel as CaptureChannel); }
        else { const have = seen.get(event.item_id); seen.set(event.item_id, { count: (have?.count ?? 0) + 1, last: event.at }); }
      }
    }
    const suggestions = new Map<string, number>();
    if (ids.length > 0) {
      for (const row of db.prepare(`SELECT item_id, SUM(suggestion_count) AS n FROM ai_proposals WHERE status = 'open' AND item_id IN (${ids.map(() => '?').join(', ')}) GROUP BY item_id`).all(...ids) as unknown as { item_id: string; n: number }[]) {
        if (row.n > 0) suggestions.set(row.item_id, Math.min(100, Number(row.n)));
      }
    }
    return {
      entries: views.map((item) => ({
        item,
        channel: channels.get(item.id) ?? null,
        seenAgainCount: seen.get(item.id)?.count ?? 0,
        lastSeenAt: seen.get(item.id)?.last ?? null,
        bookmark: bookmarks.get(item.id) ?? null,
        ...(suggestions.has(item.id) ? { suggestionCount: suggestions.get(item.id)! } : {}),
      })),
      nextCursor: rows.length > limit && last !== undefined ? encodeCursor({ k: last.k, id: last.id }) : null,
    };
  }

  function count(): InboxCount {
    const now = iso(ctx.now());
    const shown = '(i.snoozed_until IS NULL OR i.snoozed_until <= ?)';
    const row = db.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN ${shown} THEN 1 ELSE 0 END), 0) AS total,
         COALESCE(SUM(CASE WHEN ${shown} AND i.inbox_reason = 'needs-review' THEN 1 ELSE 0 END), 0) AS needs_review,
         COALESCE(SUM(CASE WHEN ${shown} AND i.inbox_reason = 'duplicate' THEN 1 ELSE 0 END), 0) AS duplicates,
         COALESCE(SUM(CASE WHEN ${shown} THEN 0 ELSE 1 END), 0) AS snoozed,
         MIN(CASE WHEN ${shown} THEN NULL ELSE i.snoozed_until END) AS next_wake
       FROM items i WHERE ${IN_INBOX}`,
    ).get(now, now, now, now, now) as { total: number; needs_review: number; duplicates: number; snoozed: number; next_wake: string | null };
    return { total: row.total, needsReview: row.needs_review, duplicates: row.duplicates, snoozed: row.snoozed, nextWakeAt: row.next_wake };
  }

  /** Checks a request as a whole, before any item is touched, and returns what the per-item step needs. */
  function prepare(input: InboxTriageInput): { collectionId: string | null; tagNames: string[]; until: string | null } {
    if (!ACTIONS.includes(input.action)) throw new SaveSphereError('invalid', 'Unknown triage action.');
    let collectionId: string | null = null;
    let tagNames: string[] = [];
    let until: string | null = null;
    if (input.action === 'file') {
      if (input.collectionId === undefined) throw new SaveSphereError('invalid', 'Filing needs a notebook or collection.');
      const collection = collections.get(input.collectionId);
      if (collection === undefined) throw new SaveSphereError('not-found', 'That notebook or collection does not exist.');
      if (collection.trashedAt !== null) throw new SaveSphereError('invalid', 'A trashed collection takes no new items.');
      collectionId = collection.id;
    } else if (input.action === 'tag') {
      if (input.tags === undefined || input.tags.length === 0 || input.tags.length > INBOX_TAGS_MAX) throw new SaveSphereError('invalid', `Tagging needs 1 to ${INBOX_TAGS_MAX} tag names.`);
      tagNames = normalizeTagNames(input.tags);
    } else if (input.action === 'snooze') {
      const at = instant(input.until, 'until');
      if (at === undefined) throw new SaveSphereError('invalid', 'Snoozing needs a time to come back.');
      const now = ctx.now();
      if (Date.parse(at) <= now) throw new SaveSphereError('invalid', 'A snooze must end in the future.');
      if (Date.parse(at) > now + INBOX_SNOOZE_MAX_MS) throw new SaveSphereError('invalid', 'A snooze lasts at most a year.');
      until = at;
    }
    return { collectionId, tagNames, until };
  }

  /** One item, one transaction. Returns whether anything changed; throws a `SaveSphereError` for an item that cannot take the action. */
  function applyOne(id: string, input: InboxTriageInput, plan: ReturnType<typeof prepare>, actor: SaveSphereActor): boolean {
    return commit(ctx, () => {
      const item = items.get(id);
      if (item === undefined) throw new SaveSphereError('not-found', 'That item does not exist.');
      let changed = false;
      const leave = (): void => { if (items.setInbox(id, { kind: 'leave', resolveReview: true }, actor).changed) changed = true; };
      /** A trashed deleted-edit item that the owner files, tags or archives is kept: restore it first. Any other trashed item cannot be edited. */
      const keepIfDeletedEdit = (): void => {
        if (item.trashedAt === null) return;
        if (!item.deletedEdit) throw new SaveSphereError('invalid', 'An item in the trash cannot be edited; restore it first.');
        items.restore(id, actor);
        changed = true;
      };
      switch (input.action) {
        case 'file':
          keepIfDeletedEdit();
          if (collections.addItem(plan.collectionId!, id, actor).added) changed = true;
          leave();
          break;
        case 'tag':
          keepIfDeletedEdit();
          for (const name of plan.tagNames) if (tags.addToItem(id, name, actor).added) changed = true;
          leave();
          break;
        case 'archive':
          keepIfDeletedEdit();
          if (items.setArchived(id, true, actor).status !== 'unchanged') changed = true;
          leave();
          break;
        case 'trash':
          if (item.trashedAt === null) { items.trash(id, actor); changed = true; }
          leave();
          break;
        case 'done':
          leave();
          break;
        case 'snooze':
        case 'unsnooze':
          if (item.inboxAt === null) break;
          if (items.setInbox(id, { kind: 'snooze', until: input.action === 'snooze' ? plan.until : null }, actor).changed) changed = true;
          break;
        case 'return':
          if (item.inboxAt !== null) {
            if (item.snoozedUntil !== null && items.setInbox(id, { kind: 'snooze', until: null }, actor).changed) changed = true;
            break;
          }
          items.returnToInbox(id, 'capture' satisfies InboxReason, actor);
          changed = true;
          break;
      }
      return changed;
    });
  }

  return {
    list: (query = {}) => list(query),
    count,
    item(id) {
      const view = items.get(id);
      if (view === undefined) throw new SaveSphereError('not-found', 'That item does not exist.');
      return view;
    },

    triage(itemIds, input, actor) {
      const ids = [...new Set(itemIds)];
      if (ids.length === 0 || ids.length > INBOX_BULK_MAX) throw new SaveSphereError('invalid', `Name 1 to ${INBOX_BULK_MAX} items.`);
      const plan = prepare(input);
      const results: InboxTriageResult[] = [];
      for (const id of ids) {
        try {
          results.push({ itemId: id, status: applyOne(id, input, plan, actor) ? 'applied' : 'unchanged' });
        } catch (error) {
          if (!(error instanceof SaveSphereError)) throw error;
          results.push({ itemId: id, status: 'failed', reason: error.code, message: error.message });
        }
      }
      const applied = results.filter((r) => r.status === 'applied').length;
      const failed = results.filter((r) => r.status === 'failed').length;
      const unchanged = results.length - applied - failed;
      commit(ctx, () => {
        const at = ctx.now();
        auditEvent(ctx, {
          event: 'savesphere.inbox-triaged', actor, at, dedupeKey: `inbox.triaged:${ctx.newId()}`,
          detail: { action: input.action, requested: ids.length, applied, unchanged, failed },
        });
      });
      return { action: input.action, results, applied, unchanged, failed };
    },
  };
}

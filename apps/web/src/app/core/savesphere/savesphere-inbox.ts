import type {
  SaveSphereInboxBulkResponse, SaveSphereInboxCount, SaveSphereInboxEntry, SaveSphereInboxListOptions, SaveSphereInboxTab, SaveSphereInboxTriageRequest,
} from '@dude-devtools/contracts/hub';
import type { CaptureChannel } from '@dude-devtools/savesphere/capture';
import { formatRelativeTime, itemTitle, recognitionFlags, TYPE_LABELS } from './savesphere-view-model';

/**
 * The inbox's pure view model (32-SS3, Milestone 899, PD-183, PD-185): the tabs and filters and how they become a list query, a row for the list, the wording of a triage or snooze
 * result for the live region, the snooze choices and the roving-focus arithmetic. The Hub decides what is in the inbox (`inbox_at` set, snooze applied lazily); nothing here filters.
 */

export interface InboxTabDefinition {
  readonly id: SaveSphereInboxTab;
  readonly label: string;
  readonly countKey: 'total' | 'needsReview' | 'duplicates';
}

export const INBOX_TABS: readonly InboxTabDefinition[] = [
  { id: 'all', label: 'All', countKey: 'total' },
  { id: 'needs-review', label: 'Needs review', countKey: 'needsReview' },
  { id: 'duplicates', label: 'Duplicates', countKey: 'duplicates' },
];

export type InboxTypeFilter = 'any' | 'note' | 'file' | 'bookmark';
export type InboxChannelFilter = 'any' | CaptureChannel;

/** The inbox filters (PD-183): the tab, the snoozed-only view, and the type and source channel. */
export interface InboxFilters {
  readonly tab: SaveSphereInboxTab;
  /** Show only the items hidden by a snooze (the default view hides them). */
  readonly snoozedOnly: boolean;
  readonly type: InboxTypeFilter;
  readonly channel: InboxChannelFilter;
}

export const DEFAULT_INBOX_FILTERS: InboxFilters = { tab: 'all', snoozedOnly: false, type: 'any', channel: 'any' };

export const INBOX_PAGE_SIZE = 50;
/** The most items one triage or snooze request names (the Hub's `SAVESPHERE_INBOX_BULK_MAX`; a spec keeps the two equal). */
export const INBOX_BULK_MAX = 200;

export function inboxListOptions(filters: InboxFilters, cursor?: string): SaveSphereInboxListOptions {
  return {
    tab: filters.tab,
    snoozed: filters.snoozedOnly ? 'only' : 'hide',
    ...(filters.type === 'any' ? {} : { type: filters.type }),
    ...(filters.channel === 'any' ? {} : { channel: filters.channel }),
    limit: INBOX_PAGE_SIZE,
    ...(cursor === undefined ? {} : { cursor }),
  };
}

export const inboxFiltersEqual = (a: InboxFilters, b: InboxFilters): boolean => a.tab === b.tab && a.snoozedOnly === b.snoozedOnly && a.type === b.type && a.channel === b.channel;

/** The wording of each capture channel (PD-184). A channel the page does not know yet reads as its own id, never as nothing. */
export const CHANNEL_LABELS: Readonly<Record<CaptureChannel, string>> = {
  quick: 'Quick capture',
  'share-android': 'Android share',
  'share-pwa': 'Web share',
  drop: 'Dropped file',
  ingest: 'Script or extension',
  'mail-forward': 'Forwarded mail',
  gmail: 'Gmail',
  'graph-mail': 'Outlook mail',
  teams: 'Teams',
  imap: 'Mail (IMAP)',
  'watch-folder': 'Watched folder',
  bookmarklet: 'Bookmarklet',
};

export const channelLabel = (channel: string): string => (CHANNEL_LABELS as Readonly<Record<string, string>>)[channel] ?? channel;

export const DUPLICATE_BADGE = 'Duplicate of an existing item';

export interface InboxRowModel {
  readonly id: string;
  readonly title: string;
  readonly typeLabel: string;
  readonly channel: string | null;
  /** The PD-185 badge: the item went back into the inbox because the same thing was captured again. */
  readonly duplicate: boolean;
  /** "Seen again 2 times, last 3 h ago", or null. */
  readonly seenAgain: string | null;
  readonly reason: string | null;
  readonly captured: string;
  readonly capturedIso: string;
  readonly snoozedUntil: string | null;
  readonly host: string | null;
  readonly tags: readonly string[];
  readonly flags: readonly string[];
}

const hostOf = (url: string | undefined): string | null => {
  if (url === undefined) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
};

const REASON_LABELS: Readonly<Record<string, string>> = {
  'needs-review': 'Needs review',
  'import-report': 'Import report',
};

export function toInboxRow(entry: SaveSphereInboxEntry, now: number): InboxRowModel {
  const { item } = entry;
  const duplicate = item.inboxReason === 'duplicate' || entry.seenAgainCount > 0;
  const times = entry.seenAgainCount === 1 ? 'once' : `${entry.seenAgainCount} times`;
  const flags: string[] = [];
  if (item.trashedAt !== null && item.deletedEdit) flags.push('Edited after deletion');
  if (item.conflictOf !== null) flags.push('Conflict copy');
  flags.push(...recognitionFlags(item));
  const snoozed = item.snoozedUntil !== undefined && item.snoozedUntil !== null && Date.parse(item.snoozedUntil) > now ? item.snoozedUntil : null;
  return {
    id: item.id,
    title: itemTitle(item),
    typeLabel: TYPE_LABELS[item.type],
    channel: entry.channel === null ? null : channelLabel(entry.channel),
    duplicate,
    seenAgain: entry.seenAgainCount > 0 ? `Seen again ${times}${entry.lastSeenAt === null ? '' : `, last ${formatRelativeTime(entry.lastSeenAt, now)}`}` : null,
    reason: item.inboxReason === undefined || item.inboxReason === null ? null : REASON_LABELS[item.inboxReason] ?? null,
    captured: formatRelativeTime(item.inboxAt ?? item.createdAt, now),
    capturedIso: item.inboxAt ?? item.createdAt,
    snoozedUntil: snoozed === null ? null : `Snoozed until ${snoozed.slice(0, 16).replace('T', ' ')} UTC`,
    host: entry.bookmark === null ? null : hostOf(entry.bookmark.finalUrl ?? entry.bookmark.url),
    tags: item.tags,
    flags,
  };
}

// ---- Actions and their wording -----------------------------------------------------------------------------------------------------------------------

export type InboxAction = 'done' | 'archive' | 'trash' | 'file' | 'tag' | 'snooze' | 'unsnooze' | 'convert-to-task';

const ACTION_PAST: Readonly<Record<InboxAction, string>> = {
  done: 'marked done', archive: 'archived', trash: 'moved to the trash', file: 'filed', tag: 'tagged', snooze: 'snoozed', unsnooze: 'brought back', 'convert-to-task': 'turned into tasks',
};

const plural = (n: number, one: string, many: string): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** The reasons the Hub gives per item, as sentences (it never sends a message). */
const FAILURE_REASONS: Readonly<Record<string, string>> = {
  'not-found': 'no longer exists',
  'limit-exceeded': 'is at a limit (tags or notebooks per item)',
  invalid: 'could not be changed that way',
  'type-immutable': 'cannot be changed that way (it may already be a task)',
  unavailable: 'needs the Hub (restore it from the trash on the Hub first)',
  conflict: 'changed elsewhere',
  'stale-revision': 'changed elsewhere',
};

/** The one sentence for the live region after a triage or snooze: what was done to how many, and how many were already so or failed (and the first failure's reason). */
export function describeBulkResult(action: InboxAction, response: Pick<SaveSphereInboxBulkResponse, 'applied' | 'unchanged' | 'failed' | 'results'>): string {
  const parts: string[] = [];
  if (response.applied > 0) parts.push(`${plural(response.applied, 'item', 'items')} ${ACTION_PAST[action]}`);
  if (response.unchanged > 0) parts.push(`${plural(response.unchanged, 'item was', 'items were')} already that way`);
  if (response.failed > 0) {
    const first = response.results.find((result) => result.status === 'failed');
    const why = first?.reason === undefined ? null : FAILURE_REASONS[first.reason] ?? null;
    parts.push(`${plural(response.failed, 'item', 'items')} could not be changed${why === null ? '' : ` (the first ${why})`}`);
  }
  return parts.length === 0 ? 'Nothing changed.' : `${parts.join('; ')}.`;
}

/** Ids a result says are settled (applied, or already that way): they leave the inbox view (or, for a snooze, the shown list). */
export function settledIds(response: Pick<SaveSphereInboxBulkResponse, 'results'>): ReadonlySet<string> {
  return new Set(response.results.filter((result) => result.status !== 'failed').map((result) => result.itemId));
}

/** The triage body for one action over some ids (a `file` needs a notebook, a `tag` needs tags, a `snooze` needs `until`). */
export function triageBody(action: Exclude<InboxAction, 'snooze' | 'unsnooze' | 'convert-to-task'>, options: { collectionId?: string; tags?: readonly string[] } = {}): SaveSphereInboxTriageRequest {
  return {
    action,
    ...(action === 'file' && options.collectionId !== undefined ? { collectionId: options.collectionId } : {}),
    ...(action === 'tag' && options.tags !== undefined ? { tags: [...options.tags] } : {}),
  };
}

/** Parses a tag box ("a, b  #c") into distinct normalized-enough names for the Hub (it normalizes); at most `max`. */
export function parseTagList(text: string, max = 20): readonly string[] {
  const names = text.split(/[,\n]/).map((part) => part.trim().replace(/^#+/, '').trim()).filter((part) => part !== '');
  return [...new Set(names.map((name) => name.slice(0, 200)))].slice(0, max);
}

// ---- Snooze ------------------------------------------------------------------------------------------------------------------------------------------

export interface SnoozeChoice {
  readonly id: 'later-today' | 'tomorrow' | 'next-week' | 'next-month';
  readonly label: string;
}

export const SNOOZE_CHOICES: readonly SnoozeChoice[] = [
  { id: 'later-today', label: 'Later today (in 4 hours)' },
  { id: 'tomorrow', label: 'Tomorrow morning' },
  { id: 'next-week', label: 'Next week' },
  { id: 'next-month', label: 'Next month' },
];

/** The instant a choice means, from `now` in the browser's own time zone (a morning is 08:00 local). Always in the future and well inside the Hub's year limit. */
export function snoozeUntil(choice: SnoozeChoice['id'], now: Date): string {
  const at = new Date(now.getTime());
  switch (choice) {
    case 'later-today':
      at.setTime(now.getTime() + 4 * 60 * 60 * 1000);
      break;
    case 'tomorrow':
      at.setDate(at.getDate() + 1);
      at.setHours(8, 0, 0, 0);
      break;
    case 'next-week':
      at.setDate(at.getDate() + 7);
      at.setHours(8, 0, 0, 0);
      break;
    case 'next-month':
      at.setMonth(at.getMonth() + 1);
      at.setHours(8, 0, 0, 0);
      break;
  }
  return at.toISOString();
}

// ---- Counts ------------------------------------------------------------------------------------------------------------------------------------------

/**
 * The suggestions slot of the desktop's own inbox (32-SS5, Milestone 1042, PD-257). AI proposals are Hub-only (they are never in the change feed, so never in this replica) and the Hub's proposal routes are owner-only; this
 * app holds an owner session only in memory after a password sign-in and has no bridge for them, so the slot says where suggestions are made and nothing is read, counted or called here.
 */
export const DESKTOP_SUGGESTIONS_SLOT = {
  title: 'Suggestions',
  text: 'AI suggestions for notebooks, tags and links are made on your Hub and stay there, so they are not shown on this computer. Open the Hub\'s web inbox in a browser to review them. Filing, tagging, snoozing, archiving and trashing here work as usual and sync to the Hub.',
} as const;

/** The same slot on a desktop with the owner bridge (32-SS6, Milestone 1099). */
export const DESKTOP_SUGGESTIONS_REVIEW_TEXT = 'Items with AI suggestions show a Suggestions button. Reviewing them needs your Hub and the owner sign-in on this computer.';

export const EMPTY_INBOX_COUNT: SaveSphereInboxCount = { total: 0, needsReview: 0, duplicates: 0, snoozed: 0, nextWakeAt: null };

/** The number on a tab or the navigation badge: `99+` past 99 so the badge stays a fixed width. */
export const badgeText = (count: number): string => (count > 99 ? '99+' : String(count));

/** The spoken name of the badge: "5 items in the inbox". */
export const badgeLabel = (count: number): string => `${plural(count, 'item', 'items')} in the inbox`;

/** Milliseconds to wait before asking the count again for a snooze that ends at `nextWakeAt`: never under a second, never over a day (a timer must stay a safe 32-bit value). */
export function wakeDelay(nextWakeAt: string | null, now: number): number | null {
  if (nextWakeAt === null) return null;
  const at = Date.parse(nextWakeAt);
  if (Number.isNaN(at)) return null;
  return Math.min(Math.max(at - now + 1000, 1000), 24 * 60 * 60 * 1000);
}

// ---- Roving focus and selection ---------------------------------------------------------------------------------------------------------------------

/** The next active index for j/k and the arrows; stays in range, and the first move from nothing lands on the first row. */
export function moveActive(current: number, delta: 1 | -1, length: number): number {
  if (length === 0) return -1;
  if (current < 0) return 0;
  return Math.min(Math.max(current + delta, 0), length - 1);
}

export function toggleSelected(selected: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** The selection narrowed to ids still listed (a refresh or a triage can remove rows), capped at the Hub's bulk limit by the caller. */
export function pruneSelection(selected: ReadonlySet<string>, listed: readonly string[]): ReadonlySet<string> {
  const present = new Set(listed);
  return new Set([...selected].filter((id) => present.has(id)));
}

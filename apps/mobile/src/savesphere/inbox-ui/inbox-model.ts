import type { InboxCounts, InboxSnoozeFilter, InboxTab } from '@dude-devtools/savesphere/inbox';
import { INBOX_BULK_MAX, INBOX_TAGS_MAX } from '@dude-devtools/savesphere/inbox';
import { checkSnoozeUntil } from '@dude-devtools/savesphere/inbox-replica-ops';
import type { InboxTriageRequestAction } from '@dude-devtools/savesphere/inbox-replica-ops';
import { zonedDateTimeToInstant } from '@dude-devtools/savesphere/task';
import { formatRelativeTime, plural } from '../format';
import { resolveAsk, type AskConnection, type AskPlan } from '../ask-ui/ask-model';
import type { InboxEntryRow } from '../inbox-reads';
import type { InboxTriageOutcomeRow } from '../inbox-triage';
import { TYPE_LABELS, itemTitle } from '../item-model';
import { localToday } from '../structure-ui/agenda-model';

/**
 * Pure view-models of the Android inbox (32-SS5, Milestone 1022; PD-261): the tabs and their counts, a row with its reason chip and spoken label, the snooze presets and the picked time, the tag box, the selection,
 * the one sentence after a triage, the trash Undo and the queue banner. The wording is ported from the web inbox (apps/mobile imports no web code). Every state is a WORD; colour is never the only cue. No React, no replica.
 */

// ---- Tabs and counts ---------------------------------------------------------------------------------------------------------------------------------

export interface InboxTabInfo { readonly id: InboxTab; readonly label: string; readonly empty: string }
export const INBOX_TAB_INFO: readonly InboxTabInfo[] = [
  { id: 'all', label: 'All', empty: 'The inbox is empty. Everything you captured has been filed or dealt with.' },
  { id: 'needs-review', label: 'Needs review', empty: 'Nothing needs review.' },
  { id: 'duplicates', label: 'Duplicates', empty: 'No capture matched an earlier one.' },
];

export const EMPTY_COUNTS: InboxCounts = { total: 0, needsReview: 0, duplicates: 0, snoozed: 0, nextWakeAt: null };

export function tabCount(tab: InboxTab, counts: InboxCounts): number {
  return tab === 'needs-review' ? counts.needsReview : tab === 'duplicates' ? counts.duplicates : counts.total;
}
export const tabTitle = (info: InboxTabInfo, counts: InboxCounts): string => `${info.label} ${tabCount(info.id, counts)}`;
export const tabAccessibilityLabel = (info: InboxTabInfo, counts: InboxCounts): string => `${info.label}, ${plural(tabCount(info.id, counts), 'item', 'items')}`;

/** The number on the home entry: `99+` past 99 so it stays a fixed width. */
export const badgeText = (count: number): string => (count > 99 ? '99+' : String(count));
export const badgeLabel = (count: number): string => `${plural(count, 'item', 'items')} in the inbox`;
export const entryTitle = (count: number): string => (count > 0 ? `Inbox ${badgeText(count)}` : 'Inbox');

/** Milliseconds to wait before reading the list again for a snooze that ends at `nextWakeAt`: never under a second, never over a day. Nothing clears a snooze and no alarm is set: the list is read again while the screen is open. */
export function wakeDelay(nextWakeAt: string | null, now: number): number | null {
  if (nextWakeAt === null) return null;
  const at = Date.parse(nextWakeAt);
  if (Number.isNaN(at)) return null;
  return Math.min(Math.max(at - now + 1000, 1000), 24 * 60 * 60 * 1000);
}

export const snoozeFilterFor = (showSnoozed: boolean): InboxSnoozeFilter => (showSnoozed ? 'only' : 'hide');

// ---- Rows --------------------------------------------------------------------------------------------------------------------------------------------

const REASON_CHIPS: Readonly<Record<string, string>> = { capture: 'Captured', duplicate: 'Duplicate', 'needs-review': 'Needs review', 'import-report': 'Import report' };

export interface InboxRowModel {
  readonly id: string;
  readonly type: InboxEntryRow['item']['type'];
  readonly title: string;
  readonly typeLabel: string;
  /** The reason chip, always a word. */
  readonly reason: string;
  readonly captured: string;
  readonly snoozed: string | null;
  readonly host: string | null;
  readonly tags: readonly string[];
  readonly flags: readonly string[];
  /** Done, Snooze, Trash and Convert need an item that is not in the trash: a deleted-edit item (PD-159) can only be filed, tagged or archived here, and the rest is the Hub's. */
  readonly canFinishHere: boolean;
  readonly canConvert: boolean;
  readonly accessibilityLabel: string;
}

const hostOf = (url: string | undefined): string | null => {
  if (url === undefined) return null;
  const m = /^https?:\/\/([^/?#:]+)/i.exec(url);
  return m === null ? null : m[1].replace(/^www\./i, '').toLowerCase();
};

export function snoozedText(until: string | null, now: number): string | null {
  if (until === null || !(Date.parse(until) > now)) return null;
  return `Snoozed until ${until.slice(0, 16).replace('T', ' ')} UTC`;
}

export function toInboxRow(entry: InboxEntryRow, now: number): InboxRowModel {
  const { item } = entry;
  const reason = REASON_CHIPS[item.inboxReason ?? 'capture'] ?? 'Captured';
  const flags: string[] = [];
  if (item.trashedAt !== null && item.deletedEdit) flags.push('Edited after deletion');
  if (item.conflictOf !== null) flags.push('Conflict copy');
  if (item.syncState === 'pending') flags.push('Waiting to sync');
  if (item.syncState === 'failed') flags.push('Not accepted by the Hub');
  const captured = formatRelativeTime(item.inboxAt ?? item.createdAt, now);
  const snoozed = snoozedText(item.snoozedUntil, now);
  const title = itemTitle(item);
  const host = entry.bookmark === null ? null : hostOf(entry.bookmark.finalUrl ?? entry.bookmark.url);
  const typeLabel = TYPE_LABELS[item.type];
  return {
    id: item.id, type: item.type, title, typeLabel, reason, captured, snoozed, host, tags: item.tags, flags,
    canFinishHere: item.trashedAt === null, canConvert: item.trashedAt === null && item.type !== 'task',
    accessibilityLabel: [title, typeLabel, reason, `captured ${captured}`, ...(snoozed === null ? [] : [snoozed]), ...flags].join('. '),
  };
}

// ---- Selection ---------------------------------------------------------------------------------------------------------------------------------------

export function toggleSelected(selected: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id); else if (next.size < INBOX_BULK_MAX) next.add(id);
  return next;
}

/** The selection narrowed to ids still listed (a refresh or a triage removes rows). */
export function pruneSelection(selected: ReadonlySet<string>, listed: readonly string[]): ReadonlySet<string> {
  const present = new Set(listed);
  const kept = [...selected].filter(id => present.has(id));
  return kept.length === selected.size ? selected : new Set(kept);
}

export const selectAll = (listed: readonly string[]): ReadonlySet<string> => new Set(listed.slice(0, INBOX_BULK_MAX));

export const selectionLabel = (count: number): string => (count === 0 ? 'Nothing selected' : `${plural(count, 'item', 'items')} selected`);

// ---- Snooze ------------------------------------------------------------------------------------------------------------------------------------------

export interface SnoozePreset { readonly id: 'later-today' | 'tomorrow' | 'next-week'; readonly label: string; readonly until: string }

const DAY_MS = 86_400_000;
const addDays = (date: string, n: number): string => new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) + n * DAY_MS).toISOString().slice(0, 10);

/** The presets: later today (in 4 hours), tomorrow morning and next week at 08:00 in the owner's zone. All are in the future and well inside the Hub's year limit. */
export function snoozePresets(now: string, tz: string): readonly SnoozePreset[] {
  const today = localToday(now, tz);
  const out: SnoozePreset[] = [{ id: 'later-today', label: 'Later today', until: new Date(Date.parse(now) + 4 * 3_600_000).toISOString() }];
  const tomorrow = zonedDateTimeToInstant(addDays(today, 1), '08:00', tz);
  if (tomorrow !== null) out.push({ id: 'tomorrow', label: 'Tomorrow', until: tomorrow });
  const nextWeek = zonedDateTimeToInstant(addDays(today, 7), '08:00', tz);
  if (nextWeek !== null) out.push({ id: 'next-week', label: 'Next week', until: nextWeek });
  return out;
}

export type SnoozePick = { readonly ok: true; readonly until: string } | { readonly ok: false; readonly problem: string };

/** A picked day (`YYYY-MM-DD`) and time (`HH:mm`, default 08:00) in the owner's zone, checked like the Hub: in the future, at most a year away. */
export function parseSnoozePick(date: string, time: string, now: string, tz: string): SnoozePick {
  const day = date.trim();
  const clock = time.trim() === '' ? '08:00' : time.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) return { ok: false, problem: 'Enter the day as YYYY-MM-DD, for example 2026-12-24.' };
  if (!/^\d{2}:\d{2}$/.test(clock)) return { ok: false, problem: 'Enter the time as HH:MM, for example 08:30.' };
  const at = zonedDateTimeToInstant(day, clock, tz);
  if (at === null) return { ok: false, problem: 'That day or time is not valid.' };
  const checked = checkSnoozeUntil(at, now);
  return checked.ok ? { ok: true, until: checked.until } : { ok: false, problem: checked.message };
}

// ---- Tags --------------------------------------------------------------------------------------------------------------------------------------------

/** Parses a tag box ("a, b  #c") into distinct names for the replica (it normalizes); at most the Hub's 20 per call. */
export function parseTagList(text: string, max = INBOX_TAGS_MAX): readonly string[] {
  const names = text.split(/[,\n]/).map(part => part.trim().replace(/^#+/, '').trim()).filter(part => part !== '');
  return [...new Set(names.map(name => name.slice(0, 200)))].slice(0, max);
}

// ---- Outcomes ----------------------------------------------------------------------------------------------------------------------------------------

export type InboxAction = InboxTriageRequestAction;

const ACTION_PAST: Readonly<Record<InboxAction, string>> = {
  done: 'marked done', archive: 'archived', trash: 'moved to the trash', file: 'filed', tag: 'tagged', snooze: 'snoozed', unsnooze: 'brought back', return: 'returned to the inbox', 'convert-to-task': 'turned into tasks',
};

/** The reasons a replica gives per item, as sentences (it sends no message the screen shows). */
const FAILURE_REASONS: Readonly<Record<string, string>> = {
  'not-found': 'is not on this phone any more',
  'limit-exceeded': 'is at a limit (tags or notebooks per item)',
  limit: 'is at a limit (tags or notebooks per item)',
  invalid: 'could not be changed that way',
  'hub-only': 'needs the Hub (it was edited after it was deleted elsewhere; restore it there first)',
  'already-task': 'is already a task',
};

/** The one sentence for the live region after a triage: what was done to how many, and how many were already so or failed (with the first failure's reason). */
export function describeOutcome(outcome: Pick<InboxTriageOutcomeRow, 'action' | 'applied' | 'unchanged' | 'failed' | 'results'>): string {
  const parts: string[] = [];
  if (outcome.applied > 0) parts.push(`${plural(outcome.applied, 'item', 'items')} ${ACTION_PAST[outcome.action]}`);
  if (outcome.unchanged > 0) parts.push(`${plural(outcome.unchanged, 'item was', 'items were')} already that way`);
  if (outcome.failed > 0) {
    const first = outcome.results.find(result => result.status === 'failed');
    const why = first?.reason === undefined ? null : FAILURE_REASONS[first.reason] ?? null;
    parts.push(`${plural(outcome.failed, 'item', 'items')} could not be changed${why === null ? '' : ` (the first ${why})`}`);
  }
  return parts.length === 0 ? 'Nothing changed.' : `${parts.join('; ')}. Saved on this phone; it syncs with your Hub when you sync.`;
}

/** Ids a result says are settled (applied, or already that way): they leave the list. */
export const settledIds = (outcome: Pick<InboxTriageOutcomeRow, 'results'>): ReadonlySet<string> => new Set(outcome.results.filter(result => result.status !== 'failed').map(result => result.itemId));

// ---- Trash and Undo ----------------------------------------------------------------------------------------------------------------------------------

/** How long Undo stays offered after a trash (the Agenda's window). */
export const UNDO_TRASH_MS = 10_000;

/** What Undo needs to put a trashed item back where it was: restore it from the trash, then re-enter the inbox at its original time. */
export interface TrashedSnapshot { readonly id: string; readonly title: string; readonly inboxAt: string | null; readonly inboxReason: InboxEntryRow['item']['inboxReason']; readonly snoozedUntil: string | null }

export const snapshotOf = (entry: InboxEntryRow): TrashedSnapshot => ({ id: entry.item.id, title: itemTitle(entry.item), inboxAt: entry.item.inboxAt, inboxReason: entry.item.inboxReason, snoozedUntil: entry.item.snoozedUntil });

export function trashMessage(titles: readonly string[], applied: number): string {
  if (applied === 0) return 'Nothing was moved to the trash.';
  return applied === 1 && titles.length === 1 ? `Moved “${titles[0]}” to the trash.` : `Moved ${plural(applied, 'item', 'items')} to the trash.`;
}

// ---- The queue banner and the suggestions slot --------------------------------------------------------------------------------------------------------

export interface QueueState { readonly connected: boolean; readonly waiting: number; readonly failed: number }

/** What the banner above the list says: nothing when connected with an empty queue; otherwise the plain state of the queue. Triage never needs the network. */
export function queueBanner(state: QueueState): string | null {
  const lines: string[] = [];
  if (!state.connected) lines.push('Offline or not connected to your Hub. Changes are saved on this phone and sync when you connect.');
  if (state.waiting > 0) lines.push(`${plural(state.waiting, 'change is', 'changes are')} waiting to sync${state.connected ? '. Pull down to sync now' : ''}.`);
  if (state.failed > 0) lines.push(`${plural(state.failed, 'change was', 'changes were')} refused by the Hub and put back.`);
  return lines.length === 0 ? null : lines.join(' ');
}

/**
 * The suggestions slot (PD-257, 32-SS5 Milestone 1042). AI proposals are Hub-only (never in the change feed, so never in this replica: there is no suggestion count here) and the Hub's proposal routes are owner-only, while
 * this phone holds a device token. So the slot says where suggestions are made and, for a Hub with a public certificate, opens the Hub's own web inbox in the browser through the ONE `handOff` of the Ask screen (the URL is
 * built by `resolveAsk`; nothing but the stored public domain is used, never an item, a title or text). It makes no Hub call and the vault never reaches it.
 */
export const SUGGESTIONS_SLOT = { title: 'Suggestions', text: 'AI suggestions for notebooks, tags and links are made on your Hub and stay there, so they are not shown on this phone. Filing, tagging, snoozing, archiving and trashing here work as usual.' } as const;
export const SUGGESTIONS_OPEN_LABEL = 'Review suggestions in your Hub';
export const SUGGESTIONS_PINNED_NOTE = 'To review them, open your Hub from a computer: a browser cannot verify the pinned certificate this phone uses.';
export const SUGGESTIONS_OFFLINE_NOTE = 'Connect this phone to your Hub (Settings, Connection) and suggestions can be reviewed in its web inbox.';

export interface SuggestionsSlotView { readonly title: string; readonly text: string; readonly note: string; readonly plan: AskPlan; readonly url: string | null; readonly domain: string | null }

/** What the slot shows for this connection. `url` is the plan's own inbox URL (public certificate only) or null; `plan` is what `handOff` checks the URL against. */
export function suggestionsSlotView(connection: AskConnection): SuggestionsSlotView {
  const plan = resolveAsk(connection, null);
  const note = plan.kind === 'browser' ? `Opens ${plan.domain} in your browser. Only the address is used; nothing from this inbox leaves the phone.` : plan.kind === 'pinned' ? SUGGESTIONS_PINNED_NOTE : SUGGESTIONS_OFFLINE_NOTE;
  return { title: SUGGESTIONS_SLOT.title, text: SUGGESTIONS_SLOT.text, note, plan, url: plan.kind === 'browser' ? plan.inboxUrl : null, domain: plan.kind === 'browser' ? plan.domain : null };
}

export const NO_NOTEBOOKS = 'There is no notebook or collection on this phone yet. Create one on the Hub or the web, then sync.';

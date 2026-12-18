import { isVaultItemType } from '../item.js';
import { localDateOf, isLocalDate, onThisDay } from '../journal.js';
import { dueReminders, effectiveInstantMs } from '../reminder.js';
import type { QuietHours, Reminder } from '../reminder.js';
import { zonedDateTimeToInstant } from '../task.js';
import { RESURFACE_RULES, defaultResurfaceSettings, resurfaceMerge, resurfaceSuppression } from './model.js';
import type { ResurfaceAttr, ResurfaceEmptyReason, ResurfaceRule, ResurfaceSettings } from './model.js';

/**
 * The resurfacing engine (32-SS5, Milestone 1038, PD-259): a PURE function of its inputs, so the Hub, the desktop and the Android client compute the same list from the same data, and the same day gives the same list.
 * Nothing in it reads a clock, a zone database beyond `Intl` through the journal helpers, a random number or a provider; a model never decides what appears (the optional re-rank only reorders, see `rank.ts`).
 *
 * **Rules** (priority order, an item shows once under the first that matches): (1) reminders due or overdue (`dueReminders`, quiet hours applied); (2) flashcards due (a learning or review card whose due has passed);
 * (3) items linked from today's journal entry or from an open task; (4) "On this day": journal entries and notes or captures made on today's month and day in an earlier year (`onThisDay`, so a February 29 is not skipped
 * three years in four); (5) items not opened for `staleDays` days. Each rule has an owner toggle and a daily cap.
 *
 * **Never a candidate**: the vault, shared items (a future phase; the flag exists so the rule is already in place), the trash and archived items, whatever the caller passed in (the engine re-checks kind and flags), an item the
 * owner marked never-resurface, snoozed (until its instant) or dismissed (for `RESURFACE_DISMISS_DAYS`).
 *
 * **Last opened.** No client records when an item is opened (nothing in the Hub, the replicas or the web store does), so the stale rule reads `max(updatedAt, the newest `activity` entry for the item)`: with no activity
 * signal it is "last changed", and the reason text says "changed", not "opened". A client that later records opens passes them as `activity` and the rule and its wording follow, with no engine change.
 *
 * **Order.** Within a rule the order is fixed (most overdue first; earliest due first; journal-linked before task-linked; most recent year first; stale items rotate by a hash of today's date and the item id, so the same
 * few oldest items do not sit on top forever but a given day is always the same), and every tie breaks on the item id.
 */
export interface ResurfaceItem {
  id: string;
  /** The item type (`note`, `task`, ..., or a vault type, which is never a candidate). */
  type: string;
  title: string;
  archived: boolean;
  trashedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** True for a vault item (the caller normally never passes one; the engine drops it anyway). */
  vault?: boolean;
  /** True for an item shared with another principal (a future phase): never a candidate. */
  shared?: boolean;
  /** The owner's dismiss, snooze and never choice. */
  resurface?: ResurfaceAttr | null;
}

export interface ResurfaceLink { fromId: string; toId: string }
export interface ResurfaceTask { itemId: string; status: string }
export interface ResurfaceJournalEntry { itemId: string; period: 'day' | 'week'; localDate: string }
export interface ResurfaceCardState { itemId: string; state: 'new' | 'learning' | 'review' | 'relearning'; due: string }
export interface ResurfaceActivity { itemId: string; at: string }

export interface ResurfaceInput {
  /** An ISO-8601 UTC instant. */
  now: string;
  /** An IANA zone: where "today" and "this month and day" are read. An unknown zone reads as UTC. */
  tz: string;
  items: readonly ResurfaceItem[];
  links: readonly ResurfaceLink[];
  reminders: readonly Reminder[];
  cardState: readonly ResurfaceCardState[];
  tasks: readonly ResurfaceTask[];
  journalEntries: readonly ResurfaceJournalEntry[];
  /** Last-opened (or last-touched) signals; may be empty. */
  activity: readonly ResurfaceActivity[];
  settings: ResurfaceSettings;
  /** Per-client decisions that are not on the item (a replica that cannot carry the attribute): merged with `item.resurface`. */
  dismissals?: Readonly<Record<string, ResurfaceAttr>>;
  quietHours?: QuietHours | undefined;
  /** The Review list: no daily cap (the counts still report what the cap would have cut). */
  ignoreCaps?: boolean;
}

export interface ResurfaceCandidate {
  itemId: string;
  rule: ResurfaceRule;
  /** A fixed sentence about why (counts and ages only, never item text). */
  reason: string;
  /** 1-based position in the final order. */
  rank: number;
}

export interface ResurfaceResult {
  candidates: ResurfaceCandidate[];
  /** Empty exactly when `candidates` is. */
  emptyReasons: ResurfaceEmptyReason[];
  /** Per rule: how many matched, how many the cap kept, and how many it cut. */
  counts: Record<ResurfaceRule, { matched: number; shown: number; cut: number }>;
}

const DAY_MS = 86_400_000;
const STALE_KINDS: ReadonlySet<string> = new Set(['note', 'bookmark', 'file', 'canvas', 'person', 'event']);
/** Kinds the linked rule never surfaces: a journal entry, a task and a flashcard have their own surfaces. */
const OWN_SURFACE_KINDS: ReadonlySet<string> = new Set(['journal', 'task', 'flashcard']);
const OPEN_TASK: ReadonlySet<string> = new Set(['todo', 'doing']);

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** FNV-1a over text: a small stable hash for the daily rotation (not security). */
function fnv(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const daysBetween = (fromMs: number, toMs: number): number => Math.max(0, Math.floor((toMs - fromMs) / DAY_MS));

function emptyCounts(): ResurfaceResult['counts'] {
  return Object.fromEntries(RESURFACE_RULES.map((rule) => [rule, { matched: 0, shown: 0, cut: 0 }])) as ResurfaceResult['counts'];
}

interface Match { itemId: string; rule: ResurfaceRule; reason: string; order: Array<number | string> }

export function computeResurfacing(input: ResurfaceInput): ResurfaceResult {
  const settings = input.settings ?? defaultResurfaceSettings();
  const nowMs = Date.parse(input.now);
  const counts = emptyCounts();
  const none = (reason: ResurfaceEmptyReason): ResurfaceResult => ({ candidates: [], emptyReasons: [reason], counts });
  if (Number.isNaN(nowMs)) return none('no-data');
  const enabledRules = RESURFACE_RULES.filter((rule) => settings.rules[rule].enabled && (input.ignoreCaps === true || settings.rules[rule].cap > 0));
  if (enabledRules.length === 0) return none('all-rules-off');

  const today = localDateOf(nowMs, input.tz);
  const todayStartMs = Date.parse(zonedDateTimeToInstant(today, '00:00', input.tz) ?? '');

  // ---- Eligibility ----------------------------------------------------------------------------------------------------------------------------------
  const byId = new Map<string, ResurfaceItem>();
  for (const item of input.items) {
    if (item.vault === true || item.shared === true || isVaultItemType(item.type) || item.archived || item.trashedAt !== null) continue;
    byId.set(item.id, item);
  }
  const decision = (itemId: string): 'never' | 'snoozed' | 'dismissed' | null => {
    const item = byId.get(itemId);
    if (item === undefined) return null;
    const own = input.dismissals !== undefined && Object.prototype.hasOwnProperty.call(input.dismissals, itemId) ? input.dismissals[itemId] : undefined;
    return resurfaceSuppression(resurfaceMerge(item.resurface, own), input.now);
  };

  const matches: Match[] = [];
  let suppressed = 0;
  const consider = (itemId: string, rule: ResurfaceRule, reason: string, order: Array<number | string>): void => {
    if (!enabledRules.includes(rule) || !byId.has(itemId)) return;
    if (decision(itemId) !== null) { suppressed += 1; return; }
    matches.push({ itemId, rule, reason, order });
  };

  // ---- (1) Reminders --------------------------------------------------------------------------------------------------------------------------------
  const firstReminderOfItem = new Map<string, { reminder: Reminder; ms: number }>();
  const dueNow = dueReminders(input.reminders.filter((r) => byId.has(r.itemId)), input.now, input.quietHours);
  for (const reminder of dueNow) {
    const entry = firstReminderOfItem.get(reminder.itemId);
    if (entry === undefined) firstReminderOfItem.set(reminder.itemId, { reminder, ms: effectiveInstantMs(reminder) });
  }
  const reminderCounts = new Map<string, number>();
  for (const reminder of dueNow) reminderCounts.set(reminder.itemId, (reminderCounts.get(reminder.itemId) ?? 0) + 1);
  for (const [itemId, { ms }] of firstReminderOfItem) {
    const overdue = !Number.isNaN(todayStartMs) && ms < todayStartMs;
    const n = reminderCounts.get(itemId) ?? 1;
    consider(itemId, 'reminders', `${n > 1 ? `${n} reminders` : 'A reminder'} ${overdue ? 'overdue' : 'due today'}`, [ms]);
  }

  // ---- (2) Flashcards due ---------------------------------------------------------------------------------------------------------------------------
  const cardsDue = new Map<string, { n: number; earliest: number }>();
  for (const card of input.cardState) {
    if (card.state === 'new') continue;
    const due = Date.parse(card.due);
    if (Number.isNaN(due) || due > nowMs) continue;
    const entry = cardsDue.get(card.itemId);
    if (entry === undefined) cardsDue.set(card.itemId, { n: 1, earliest: due });
    else { entry.n += 1; entry.earliest = Math.min(entry.earliest, due); }
  }
  for (const [itemId, { n, earliest }] of cardsDue) consider(itemId, 'cards', `${plural(n, 'card', 'cards')} due to review`, [earliest]);

  // ---- (3) Linked from today's journal entry or from open tasks ------------------------------------------------------------------------------------------
  const journalToday = new Set(input.journalEntries.filter((e) => e.period === 'day' && e.localDate === today && byId.has(e.itemId)).map((e) => e.itemId));
  const openTasks = new Set(input.tasks.filter((t) => OPEN_TASK.has(t.status) && byId.has(t.itemId)).map((t) => t.itemId));
  const linkedFrom = new Map<string, 0 | 1>();
  for (const link of input.links) {
    const source: 0 | 1 | undefined = journalToday.has(link.fromId) ? 0 : openTasks.has(link.fromId) ? 1 : undefined;
    if (source === undefined || link.toId === link.fromId) continue;
    const target = byId.get(link.toId);
    if (target === undefined || OWN_SURFACE_KINDS.has(target.type)) continue;
    const seen = linkedFrom.get(link.toId);
    if (seen === undefined || source < seen) linkedFrom.set(link.toId, source);
  }
  for (const [itemId, source] of linkedFrom) {
    consider(itemId, 'linked', source === 0 ? "Linked from today's journal entry" : 'Linked from an open task', [source, -Date.parse(byId.get(itemId)!.updatedAt)]);
  }

  // ---- (4) On this day ------------------------------------------------------------------------------------------------------------------------------
  const datesToItems = new Map<string, string[]>();
  const addDated = (date: string, itemId: string): void => {
    if (!isLocalDate(date)) return;
    const list = datesToItems.get(date);
    if (list === undefined) datesToItems.set(date, [itemId]);
    else if (!list.includes(itemId)) list.push(itemId);
  };
  for (const entry of input.journalEntries) if (entry.period === 'day' && byId.has(entry.itemId)) addDated(entry.localDate, entry.itemId);
  // Only an item created within two days of today's month and day (in the instant's own written date) can have a LOCAL creation date on it (a zone is at most 14 hours from UTC), so the zone conversion, the costly
  // step for 50,000 items, is skipped for every other item. A creation time that does not start with a date is converted as before.
  const nearToday = new Set<string>();
  const todayDayMs = Date.parse(`${today}T00:00:00.000Z`);
  if (!Number.isNaN(todayDayMs)) {
    for (let k = -2; k <= 2; k += 1) nearToday.add(new Date(todayDayMs + k * DAY_MS).toISOString().slice(5, 10));
    if (nearToday.has('02-28') || nearToday.has('03-01')) nearToday.add('02-29');
  }
  for (const item of byId.values()) {
    if (!STALE_KINDS.has(item.type) || Number.isNaN(Date.parse(item.createdAt))) continue;
    const written = /^\d{4}-(\d{2}-\d{2})/.exec(item.createdAt);
    if (nearToday.size > 0 && written !== null && !nearToday.has(written[1] as string)) continue;
    addDated(localDateOf(item.createdAt, input.tz), item.id);
  }
  for (const hit of onThisDay(datesToItems.keys(), today, { maxYears: 100 })) {
    for (const itemId of datesToItems.get(hit.date) ?? []) {
      const isJournal = byId.get(itemId)?.type === 'journal';
      consider(itemId, 'on-this-day', `${isJournal ? 'Journal entry' : 'Written'} ${plural(hit.yearsAgo, 'year', 'years')} ago today`, [hit.yearsAgo]);
    }
  }

  // ---- (5) Not opened for a while ----------------------------------------------------------------------------------------------------------------------
  const opened = new Map<string, number>();
  for (const signal of input.activity) {
    const ms = Date.parse(signal.at);
    if (!Number.isNaN(ms) && ms > (opened.get(signal.itemId) ?? -Infinity)) opened.set(signal.itemId, ms);
  }
  const cutoff = nowMs - settings.staleDays * DAY_MS;
  for (const item of byId.values()) {
    if (!STALE_KINDS.has(item.type)) continue;
    const touched = Math.max(Date.parse(item.updatedAt) || 0, opened.get(item.id) ?? 0);
    if (touched === 0 || touched > cutoff) continue;
    const days = daysBetween(touched, nowMs);
    consider(item.id, 'stale', `${opened.has(item.id) ? 'Not opened' : 'Not changed'} in ${plural(days, 'day', 'days')}`, [fnv(`${today}|${item.id}`)]);
  }

  // ---- Order, dedupe, cap -------------------------------------------------------------------------------------------------------------------------------
  const ruleIndex = (rule: ResurfaceRule): number => RESURFACE_RULES.indexOf(rule);
  matches.sort((a, b) => {
    if (a.rule !== b.rule) return ruleIndex(a.rule) - ruleIndex(b.rule);
    for (let i = 0; i < Math.max(a.order.length, b.order.length); i += 1) {
      const x = a.order[i];
      const y = b.order[i];
      if (x === y) continue;
      if (x === undefined) return -1;
      if (y === undefined) return 1;
      return typeof x === 'number' && typeof y === 'number' ? x - y : compare(String(x), String(y));
    }
    return compare(a.itemId, b.itemId);
  });
  const placed = new Set<string>();
  const candidates: ResurfaceCandidate[] = [];
  for (const rule of RESURFACE_RULES) {
    const cap = input.ignoreCaps === true ? Number.POSITIVE_INFINITY : settings.rules[rule].cap;
    for (const match of matches) {
      if (match.rule !== rule || placed.has(match.itemId)) continue;
      placed.add(match.itemId);
      counts[rule].matched += 1;
      if (counts[rule].shown >= cap) { counts[rule].cut += 1; continue; }
      counts[rule].shown += 1;
      candidates.push({ itemId: match.itemId, rule, reason: match.reason, rank: candidates.length + 1 });
    }
  }
  if (candidates.length > 0) return { candidates, emptyReasons: [], counts };
  if (counts.reminders.matched + counts.cards.matched + counts.linked.matched + counts['on-this-day'].matched + counts.stale.matched > 0) return { candidates, emptyReasons: ['nothing-due'], counts };
  if (suppressed > 0) return { candidates, emptyReasons: ['all-dismissed'], counts };
  const hasData = byId.size > 0 || input.reminders.length > 0 || input.cardState.length > 0;
  return { candidates, emptyReasons: [hasData ? 'nothing-due' : 'no-data'], counts };
}


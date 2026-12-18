import { NOTIFY_KINDS, isNotifyChannel, isNotifyKind } from './model.js';
import type { NotifyChannel, NotifyKind } from './model.js';

/**
 * THE CONTENT-FREE PAYLOAD BUILDER (32-SS5, Milestone 1039; PD-260, PD-264). Every notification on every channel (the in-app bell, a desktop toast, an Android notification, the email digest) is built here and nowhere
 * else, and a payload is a COUNT, a fixed sentence and a deep link by id. The hard invariant: **no item title, text or property can reach a payload.**
 *
 * - By TYPE: `NotifyCounts` is numbers; `NotificationPayloadInput` has no free string field (the channel, the locale and the deep-link kind are enums, and an id is checked against the id grammar below, so text that is
 *   not an id is refused, not escaped). There is no field to put a title in.
 * - By RULE: every public function here also coerces hostile input at run time (`clampNotifyCount` reads only a finite number; an unknown channel, kind or locale is refused or defaulted; an invalid id is dropped), and
 *   the spec fuzzes sentinel strings through every public entry point and asserts they never appear in any output.
 * - Every output string is one of a closed set of sentences with a whole number in it, or a path built from constants and a validated id.
 */

export const NOTIFICATION_TITLE = 'DUDE-DevTools';
/** What a lock screen shows in place of the text (Android `PRIVATE` visibility with a public version): the name only. */
export const NOTIFICATION_PUBLIC_TEXT = 'DUDE-DevTools';
export const NOTIFY_COUNT_MAX = 9999;
/** Only English exists; the type is an enum so a later locale is a deliberate addition. */
export const NOTIFY_LOCALES = ['en'] as const;
export type NotifyLocale = (typeof NOTIFY_LOCALES)[number];

export type NotifyCounts = { [K in NotifyKind]?: number };
export type NotifyAllCounts = Record<NotifyKind, number>;

/** A whole number from 0 to 9,999: anything that is not a finite number (a string, an object, NaN) is 0, a fraction is dropped, a negative is 0. */
export function clampNotifyCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.min(NOTIFY_COUNT_MAX, Math.max(0, Math.trunc(value)));
}

/** The counts of every kind, clamped; a kind that is missing or unreadable is 0. Reads only the four own enumerable kind keys. */
export function normalizeNotifyCounts(counts: unknown): NotifyAllCounts {
  const out: NotifyAllCounts = { reminder: 0, task: 0, cards: 0, review: 0 };
  if (typeof counts !== 'object' || counts === null) return out;
  for (const kind of NOTIFY_KINDS) out[kind] = clampNotifyCount(Object.prototype.hasOwnProperty.call(counts, kind) ? (counts as Record<string, unknown>)[kind] : 0);
  return out;
}

// ---- Deep links --------------------------------------------------------------------------------------------------------------------------------------

/** An id the app can resolve: a UUID in its textual form (SaveSphere item ids are UUIDv7). Nothing else is ever put in a link. */
const NOTIFY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isNotifyId = (value: unknown): value is string => typeof value === 'string' && NOTIFY_ID.test(value);
export const NOTIFY_IDS_MAX = 50;

export type NotifyDeepLinkKind = NotifyKind | 'mixed';

/** Where each kind's list lives. `mixed` is the Home panels (the Deck at `/app`). */
export const NOTIFY_LIST_PATH: Readonly<Record<NotifyDeepLinkKind, string>> = {
  reminder: '/savesphere/reminders',
  task: '/savesphere/agenda',
  cards: '/savesphere/review',
  review: '/savesphere/resurfaced',
  mixed: '/app',
};

export interface DeepLinkInput {
  kind: NotifyDeepLinkKind;
  /** Item ids. One id for `reminder`, `task` or `review` links to that item; several (or `cards`, `mixed`) link to the list. */
  ids?: readonly string[];
}

/**
 * A PATH, never a URL (no scheme, no host, no query, no fragment), built from constants and, for one item, a validated id. `null` when the kind is unknown or ANY id is not an id (all or nothing, a bad id is never
 * dropped silently inside a link). An empty `ids` is the list. The app resolves the id after unlock; the link says nothing about the item.
 */
export function deepLinkFor(input: DeepLinkInput): string | null {
  const kind: unknown = input?.kind;
  if (kind !== 'mixed' && !isNotifyKind(kind)) return null;
  const ids: unknown = input.ids;
  if (ids === undefined) return NOTIFY_LIST_PATH[kind];
  if (!Array.isArray(ids) || ids.length > NOTIFY_IDS_MAX || !ids.every(isNotifyId)) return null;
  if (ids.length === 1 && (kind === 'reminder' || kind === 'task' || kind === 'review')) return `/savesphere/${(ids[0] as string).toLowerCase()}`;
  return NOTIFY_LIST_PATH[kind];
}

/**
 * True for exactly the paths `deepLinkFor` and `buildNotificationPayload` can produce: one of the constant list paths (`NOTIFY_LIST_PATH`) or `/savesphere/<uuid>`. A path only: no scheme, host, query, fragment, dot
 * segment or trailing slash. A receiver that gets a link from outside its own code (desktop main on a toast click, the Android intent) checks it with this before navigating, and drops anything else.
 */
export function isNotifyDeepLink(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 82) return false;
  if ((Object.values(NOTIFY_LIST_PATH) as string[]).includes(value)) return true;
  return value.startsWith('/savesphere/') && isNotifyId(value.slice('/savesphere/'.length));
}

// ---- The payload -------------------------------------------------------------------------------------------------------------------------------------

export interface NotificationPayloadInput {
  channel: NotifyChannel;
  counts: NotifyCounts;
  locale?: NotifyLocale;
  /**
   * Item ids per kind, used ONLY when exactly one kind has a count of exactly 1 and exactly one valid id was given for it (then the link opens that item). Ids that are not ids are ignored: a bad id never stops a
   * notification, it only means the link opens the list.
   */
  ids?: { [K in NotifyKind]?: readonly string[] };
}

export interface NotificationPayload {
  channel: NotifyChannel;
  /** The kind when exactly one has something due, `mixed` when several do. */
  kind: NotifyDeepLinkKind;
  /** The total across the kinds (at most 4 x 9,999). */
  count: number;
  /** Each kind's clamped count. */
  counts: NotifyAllCounts;
  title: typeof NOTIFICATION_TITLE;
  text: string;
  /** The lock-screen version: no text of the notification, only the app name. */
  publicText: typeof NOTIFICATION_PUBLIC_TEXT;
  /** A path (`/savesphere/...` or `/app`), never a URL. */
  deepLink: string;
}

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many).replace('{n}', String(n));

/** The fixed sentence of one kind. */
export function notifyTextFor(kind: NotifyKind, count: number): string {
  const n = clampNotifyCount(count);
  switch (kind) {
    case 'reminder': return plural(n, '{n} reminder is due', '{n} reminders are due');
    case 'task': return plural(n, '{n} task is due today', '{n} tasks are due today');
    case 'cards': return plural(n, '{n} card is due', '{n} cards are due');
    case 'review': return plural(n, '{n} item to review', '{n} items to review');
  }
}

/** The one sentence for several kinds at once (the notification is REPLACED by this count, not stacked). */
export const notifyMixedText = (total: number): string => `${typeof total === 'number' && Number.isFinite(total) ? Math.min(NOTIFY_KINDS.length * NOTIFY_COUNT_MAX, Math.max(0, Math.trunc(total))) : 0} things need your attention`;

/**
 * Builds the payload of one notification, or `null` when nothing is due (a zero, missing or unreadable count produces no payload) or the channel is not one of the four. One kind: its sentence ("2 reminders are due")
 * and its list; several kinds: ONE combined, replaced-by-count notification ("3 things need your attention") that opens the Home panels. Counts are clamped to 0..9,999 each.
 */
export function buildNotificationPayload(input: NotificationPayloadInput): NotificationPayload | null {
  const channel: unknown = input?.channel;
  if (!isNotifyChannel(channel)) return null;
  const counts = normalizeNotifyCounts(input.counts);
  const present = NOTIFY_KINDS.filter((kind) => counts[kind] > 0);
  const total = present.reduce((sum, kind) => sum + counts[kind], 0);
  if (present.length === 0) return null;
  const only = present.length === 1 ? present[0]! : null;
  let deepLink: string = NOTIFY_LIST_PATH.mixed;
  let text: string;
  let kind: NotifyDeepLinkKind = 'mixed';
  if (only !== null) {
    kind = only;
    text = notifyTextFor(only, counts[only]);
    const ids = input.ids !== undefined && typeof input.ids === 'object' && input.ids !== null && Object.prototype.hasOwnProperty.call(input.ids, only) ? input.ids[only] : undefined;
    deepLink = (counts[only] === 1 && ids !== undefined ? deepLinkFor({ kind: only, ids }) : null) ?? NOTIFY_LIST_PATH[only];
  } else {
    text = notifyMixedText(total);
  }
  return { channel, kind, count: total, counts, title: NOTIFICATION_TITLE, text, publicText: NOTIFICATION_PUBLIC_TEXT, deepLink };
}

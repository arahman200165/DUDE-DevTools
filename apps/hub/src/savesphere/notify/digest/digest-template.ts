import { NOTIFICATION_TITLE, NOTIFY_KINDS, clampNotifyCount, normalizeNotifyCounts, notifyTextFor } from '@dude-devtools/savesphere';
import type { NotifyAllCounts } from '@dude-devtools/savesphere';

/**
 * THE FIXED TEMPLATE of the email digest (32-SS5, Milestone 1041; PD-260, PD-264). A digest is built from CONSTANTS, four whole numbers and ONE link to the Hub, and from nothing else:
 *
 * - By SIGNATURE: `buildDigestMessage` takes `counts` and `hubUrl` and a boolean `test` flag. There is no parameter an item title, a note excerpt, a tag, a property or a display name could travel in.
 * - By RULE: the counts are read through `normalizeNotifyCounts` (only the four own enumerable kind keys, each a finite number clamped to 0..9,999, anything else 0), and the link through `validateDigestHubUrl` (an `http(s)` origin
 *   with an optional path from the Hub's own configuration; credentials, a query, a fragment, a control character, a quote or an angle bracket make it unusable). The sentences are the portable payload builder's (`notifyTextFor`).
 * - A spec passes hostile strings through every public entry point and asserts none appears in the subject, the text or the HTML.
 *
 * The plain-text part and a minimal HTML part carry the same words. The HTML is a constant skeleton with the numbers and the HTML-escaped link in it.
 */

/** The Hub path the one link opens: the Home panels (the same target as a "several things" notification). */
export const DIGEST_LINK_PATH = '/app';
export const DIGEST_URL_MAX = 200;

export interface DigestMessage {
  subject: string;
  text: string;
  html: string;
  /** The total across the kinds (for the audit record and the subject). */
  total: number;
  counts: NotifyAllCounts;
  /** Guest updates since the last digest (32-SS6, Milestone 1079), in the total. */
  guestActivity: number;
  /** The ONE link, `<validated Hub base>/app`. */
  link: string;
}

export type DigestBuildFailure = 'no-hub-url' | 'nothing-to-send';

/** The Hub's base URL as a clean `scheme://host[:port][/path]` (no trailing slash), or `null` when it cannot be used in an email. */
export function validateDigestHubUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > DIGEST_URL_MAX) return null;
  // Printable ASCII only, and none of the characters that could break out of an HTML attribute or a header.
  if (!/^[\x21-\x7e]+$/.test(value) || /["'<>\\`{}|^]/.test(value)) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' || url.hostname === '') return null;
  const path = url.pathname.replace(/\/+$/, '');
  const base = `${url.origin}${path}`;
  return base.length <= DIGEST_URL_MAX && /^[\x21-\x7e]+$/.test(base) ? base : null;
}

const escapeHtml = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export const DIGEST_SUBJECT = 'DUDE-DevTools digest';
export const DIGEST_TEST_SUBJECT = 'DUDE-DevTools digest (test)';
const HEADING = 'Your DUDE-DevTools digest';
const OPEN_LINE = 'Open DUDE-DevTools:';
const FOOTER = 'This message carries counts only, never titles or text from your notes. Your own Hub sent it from your own mail account, to you only.';
const TEST_LINE = 'This is a test of the email digest. The numbers above are examples.';

const subjectFor = (total: number, test: boolean): string => (test ? DIGEST_TEST_SUBJECT : `${DIGEST_SUBJECT}: ${total} ${total === 1 ? 'thing needs' : 'things need'} your attention`);

/**
 * The guest section (PD-279) is one more whole number, `guestActivity`: never a guest's name, a title or a comment.
 * Builds the digest, or says why it cannot: `no-hub-url` (no usable link) or `nothing-to-send` (every count is zero; a real digest is never sent empty). `test` marks an owner-requested test, whose counts the caller
 * supplies as examples.
 */
export function buildDigestMessage(input: { counts: unknown; hubUrl: unknown; test?: boolean; guestActivity?: unknown }): DigestMessage | DigestBuildFailure {
  const base = validateDigestHubUrl(input?.hubUrl);
  if (base === null) return 'no-hub-url';
  const counts = normalizeNotifyCounts(input.counts);
  const guestActivity = clampNotifyCount(input.guestActivity);
  const total = NOTIFY_KINDS.reduce((sum, kind) => sum + counts[kind], guestActivity);
  if (total === 0) return 'nothing-to-send';
  const test = input.test === true;
  const link = `${base}${DIGEST_LINK_PATH}`;
  const lines = NOTIFY_KINDS.filter((kind) => counts[kind] > 0).map((kind) => notifyTextFor(kind, counts[kind]));
  if (guestActivity > 0) lines.push(`${guestActivity} guest ${guestActivity === 1 ? 'update' : 'updates'} in what you share`);
  const text = [
    HEADING, '',
    ...lines.map((line) => `- ${line}`), '',
    ...(test ? [TEST_LINE, ''] : []),
    `${OPEN_LINE} ${link}`, '',
    FOOTER, '',
  ].join('\r\n');
  const html = [
    '<!doctype html><html><body>',
    `<p>${HEADING}</p>`,
    `<ul>${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>`,
    ...(test ? [`<p>${TEST_LINE}</p>`] : []),
    `<p>${OPEN_LINE} <a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>`,
    `<p>${FOOTER}</p>`,
    '</body></html>',
  ].join('');
  return { subject: subjectFor(total, test), text, html, total, counts, guestActivity, link };
}

/** The example counts of the settings preview and the test send (never real data). */
export const DIGEST_EXAMPLE_COUNTS: Readonly<NotifyAllCounts> = { reminder: 2, task: 3, cards: 5, review: 4 };

export const DIGEST_EXAMPLE_GUEST_ACTIVITY = 2;

export const DIGEST_APP_NAME = NOTIFICATION_TITLE;

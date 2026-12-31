import { defaultLocalDateOf } from './task.js';
import { utf8ByteLength } from './text-bytes.js';

/**
 * The journal (32-SS5, Milestone 1017, PD-249): the pure rules for daily and weekly entries. An entry is an ordinary `journal` item whose ID is DETERMINISTIC from the owner, the period and the local date, so two
 * offline replicas that both open today's entry create the same item and merge (the Hub treats the second create as an open) instead of leaving two entries. Everything here is integer calendar arithmetic over
 * `YYYY-MM-DD` strings (`Date.UTC` only as a day counter, never a local zone), so a DST change or a host time zone cannot move a date. No dependencies, no Node built-ins, no clock, no randomness.
 */

export const JOURNAL_PERIODS = ['day', 'week'] as const;
export type JournalPeriod = (typeof JOURNAL_PERIODS)[number];
export const isJournalPeriod = (value: unknown): value is JournalPeriod => typeof value === 'string' && (JOURNAL_PERIODS as readonly string[]).includes(value);

/** The ceiling of a journal body an applied template produces (UTF-8 bytes, PD-249). */
export const JOURNAL_BODY_MAX_BYTES = 64 * 1024;
/** `ownerKey` is at most this many characters. */
export const JOURNAL_OWNER_KEY_MAX_LENGTH = 256;

const DAY_MS = 86_400_000;
const LOCAL_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MIN_YEAR = 1970;
const MAX_YEAR = 9999;

const pad = (n: number, width: number): string => String(n).padStart(width, '0');
const fmt = (year: number, month: number, day: number): string => `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;

/** True for a real calendar date `YYYY-MM-DD` in years 1970 to 9999 (the range the ID's embedded timestamp covers). */
export function isLocalDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = LOCAL_DATE_RE.exec(value);
  if (match === null) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < MIN_YEAR || year > MAX_YEAR) return false;
  const ms = Date.UTC(year, month - 1, day);
  const back = new Date(ms);
  return back.getUTCFullYear() === year && back.getUTCMonth() === month - 1 && back.getUTCDate() === day;
}

function dayNumber(date: string): number {
  if (!isLocalDate(date)) throw new RangeError(`journal: not a calendar date: ${String(date).slice(0, 20)}`);
  return Math.floor(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / DAY_MS);
}

function dateOfDayNumber(day: number): string {
  const d = new Date(day * DAY_MS);
  return fmt(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/** 1 (Monday) to 7 (Sunday). */
const isoWeekday = (day: number): number => ((((day + 3) % 7) + 7) % 7) + 1; // day 0 (1970-01-01) was a Thursday

/** The Monday of the ISO week a date is in. */
export function weekStartOf(localDate: string): string {
  const day = dayNumber(localDate);
  return dateOfDayNumber(day - (isoWeekday(day) - 1));
}

/** The ISO 8601 week of a date as `YYYY-Www`, with the ISO week-year (2021-01-03 is `2020-W53`, 2024-12-30 is `2025-W01`). */
export function isoWeekOf(localDate: string): string {
  const day = dayNumber(localDate);
  const thursday = day + (4 - isoWeekday(day));
  const year = new Date(thursday * DAY_MS).getUTCFullYear();
  const jan1 = Math.floor(Date.UTC(year, 0, 1) / DAY_MS);
  return `${pad(year, 4)}-W${pad(Math.floor((thursday - jan1) / 7) + 1, 2)}`;
}

/** The local calendar date (`YYYY-MM-DD`) of an instant (an ISO text or epoch milliseconds) in an IANA zone: the date the entry is made on (PD-249: the device's local date at creation). An unknown zone reads as UTC. */
export function localDateOf(instant: string | number, tz: string): string {
  return defaultLocalDateOf(typeof instant === 'number' ? new Date(instant).toISOString() : instant, tz);
}

/** The date an entry of `period` is keyed by: the date itself for a day, the Monday of its ISO week for a week. */
export function journalKeyDate(period: JournalPeriod, localDate: string): string {
  if (period === 'week') return weekStartOf(localDate);
  dayNumber(localDate); // validates
  return localDate;
}

/** The previous (`delta` -1) or next (`delta` +1) entry date: a day moves by days, a week by whole weeks and answers the Monday. */
export function shiftJournalDate(date: string, period: JournalPeriod, delta: number): string {
  if (!Number.isSafeInteger(delta)) throw new RangeError('journal: delta must be an integer');
  const key = journalKeyDate(period, date);
  const shifted = dayNumber(key) + delta * (period === 'week' ? 7 : 1);
  const result = dateOfDayNumber(shifted);
  if (!isLocalDate(result)) throw new RangeError('journal: the date is out of range');
  return result;
}

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const;

/** The English weekday name of a date. */
export const weekdayNameOf = (localDate: string): string => WEEKDAYS[isoWeekday(dayNumber(localDate)) - 1]!;

/**
 * The title of an entry: `Monday, 14 December 2026` for a day, `Week 51, 2026` (the ISO week and week-year) for a week. Without a `locale` the title is the fixed English text above, so the Hub and every client name
 * an entry the same; with one, a day is formatted by `Intl.DateTimeFormat` in that locale (UTC, so the zone cannot shift the date) and a week stays `Week N, YYYY`.
 */
export function journalTitle(period: JournalPeriod, date: string, locale?: string): string {
  if (period === 'week') {
    const week = isoWeekOf(date);
    return `Week ${Number(week.slice(6))}, ${Number(week.slice(0, 4))}`;
  }
  const day = dayNumber(date);
  const d = new Date(day * DAY_MS);
  if (locale !== undefined) {
    try {
      return new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeZone: 'UTC' }).format(d);
    } catch { /* an unknown locale falls back to the English text */ }
  }
  return `${WEEKDAYS[isoWeekday(day) - 1]}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

export interface JournalGridCell {
  /** `YYYY-MM-DD`. */
  date: string;
  /** False for a day of the previous or next month shown to fill the week. */
  inMonth: boolean;
  /** A day entry exists for this date. */
  hasEntry: boolean;
}
export interface JournalGridWeek {
  /** The Monday of the row (the key of the week's entry). */
  weekStart: string;
  /** `YYYY-Www`. */
  isoWeek: string;
  /** A week entry exists for this row. */
  hasWeekEntry: boolean;
  days: JournalGridCell[];
}

/**
 * The month picker's grid: weeks start on Monday, there are as many rows as the month needs (4 to 6), the days of the neighbouring months that fill the first and last row are marked `inMonth: false`, and a day
 * whose date is in `entryDates` carries `hasEntry` (the calendar's dot). `weekEntryDates` are the Monday dates of the week entries.
 */
export function monthGrid(year: number, month: number, entryDates: Iterable<string> = [], weekEntryDates: Iterable<string> = []): JournalGridWeek[] {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12 || year < MIN_YEAR || year > MAX_YEAR) throw new RangeError('journal: not a month');
  const entries = new Set(entryDates);
  const weekEntries = new Set(weekEntryDates);
  const first = Math.floor(Date.UTC(year, month - 1, 1) / DAY_MS);
  const last = Math.floor(Date.UTC(year, month, 0) / DAY_MS);
  const start = first - (isoWeekday(first) - 1);
  const weeks: JournalGridWeek[] = [];
  for (let row = start; row <= last; row += 7) {
    const days: JournalGridCell[] = [];
    for (let i = 0; i < 7; i++) {
      const date = dateOfDayNumber(row + i);
      const inMonth = row + i >= first && row + i <= last;
      days.push({ date, inMonth, hasEntry: entries.has(date) });
    }
    const weekStart = days[0]!.date;
    weeks.push({ weekStart, isoWeek: isoWeekOf(days[3]!.date), hasWeekEntry: weekEntries.has(weekStart), days });
  }
  return weeks;
}

export interface OnThisDayEntry { date: string; yearsAgo: number }

/**
 * Entries of PRIOR years that fall on today's month and day, the most recent year first, at most `maxYears` (default 50) years back. A February 29 entry shows on February 28 of a year that has no February 29, so
 * a leap-day entry is not skipped for three years in four; on February 29 itself only leap-day entries match. Dates after today, malformed dates and duplicates are ignored.
 */
export function onThisDay(entryDates: Iterable<string>, today: string, options: { maxYears?: number } = {}): OnThisDayEntry[] {
  dayNumber(today);
  const maxYears = options.maxYears ?? 50;
  const year = Number(today.slice(0, 4));
  const monthDay = today.slice(5);
  const leap = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const wanted = new Set<string>([monthDay]);
  if (monthDay === '02-28' && !leap(year)) wanted.add('02-29');
  const seen = new Set<string>();
  const out: OnThisDayEntry[] = [];
  for (const date of entryDates) {
    if (!isLocalDate(date) || seen.has(date)) continue;
    seen.add(date);
    const entryYear = Number(date.slice(0, 4));
    const yearsAgo = year - entryYear;
    if (yearsAgo < 1 || yearsAgo > maxYears || !wanted.has(date.slice(5))) continue;
    out.push({ date, yearsAgo });
  }
  return out.sort((a, b) => a.yearsAgo - b.yearsAgo || (a.date < b.date ? -1 : 1));
}

// ---- Deterministic id --------------------------------------------------------------------------------------------------------------------------------------------------------------------------

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function utf8(text: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) {
      code = 0x10000 + ((code - 0xd800) << 10) + (text.charCodeAt(i + 1) - 0xdc00);
      i++;
    } else if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd;
    if (code < 0x80) out.push(code);
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
  }
  return out;
}

/** SHA-256 of a string's UTF-8 bytes. Used only to spread the deterministic id; the id is NOT a secret and nothing here is a security boundary. */
function sha256(text: string): Uint8Array {
  const data = utf8(text);
  const bitLength = data.length * 8;
  data.push(0x80);
  while (data.length % 64 !== 56) data.push(0);
  const high = Math.floor(bitLength / 0x100000000);
  const low = bitLength >>> 0;
  for (const word of [high, low]) data.push((word >>> 24) & 0xff, (word >>> 16) & 0xff, (word >>> 8) & 0xff, word & 0xff);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < data.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = ((data[offset + i * 4]! << 24) | (data[offset + i * 4 + 1]! << 16) | (data[offset + i * 4 + 2]! << 8) | data[offset + i * 4 + 3]!) >>> 0;
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = [h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!, h[6]!, h[7]!];
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i]! + w[i]!) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0]! + a) >>> 0; h[1] = (h[1]! + b) >>> 0; h[2] = (h[2]! + c) >>> 0; h[3] = (h[3]! + d) >>> 0;
    h[4] = (h[4]! + e) >>> 0; h[5] = (h[5]! + f) >>> 0; h[6] = (h[6]! + g) >>> 0; h[7] = (h[7]! + hh) >>> 0;
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i++) { out[i * 4] = h[i]! >>> 24; out[i * 4 + 1] = (h[i]! >>> 16) & 0xff; out[i * 4 + 2] = (h[i]! >>> 8) & 0xff; out[i * 4 + 3] = h[i]! & 0xff; }
  return out;
}

export interface JournalIdInput {
  /** A stable per-owner string every replica of one Hub agrees on: the Hub's owner id. Not a secret and never audited with a title. */
  ownerKey: string;
  period: JournalPeriod;
  /** The local date of the entry; for a week any date of the week (the entry is keyed by its Monday). */
  localDate: string;
}

/**
 * The deterministic item ID of a journal entry: a well-formed UUIDv7 (so it passes the item-id check and the replica reference-id alphabet) whose 48-bit timestamp is midnight UTC of the entry's key date (the date
 * itself for a day, the Monday for a week; so entries sort by date) and whose remaining 74 bits are the first bits of SHA-256 over the owner, the period and the key date. The same inputs always give the same
 * ID, on every replica and the Hub; another owner, period or date gives another. The ID is NOT a secret: it only has to be stable and collision-resistant, and a vault item never has one (the vault has no journal
 * type). The `ownerKey` and `localDate` are checked (`RangeError`): a date outside 1970 to 9999 or an empty or over-long owner key has no ID.
 */
export function journalItemId(input: JournalIdInput): string {
  const { ownerKey, period } = input;
  if (typeof ownerKey !== 'string' || ownerKey.length === 0 || ownerKey.length > JOURNAL_OWNER_KEY_MAX_LENGTH) throw new RangeError('journal: the owner key must be 1 to 256 characters');
  if (!isJournalPeriod(period)) throw new RangeError('journal: unknown period');
  const date = journalKeyDate(period, input.localDate);
  const hash = sha256(`dude-journal-v1|${ownerKey.length}:${ownerKey}|${period}|${date}`);
  const bytes = new Uint8Array(16);
  let ts = dayNumber(date) * DAY_MS;
  for (let i = 5; i >= 0; i--) { bytes[i] = ts % 256; ts = Math.floor(ts / 256); }
  bytes[6] = 0x70 | (hash[0]! & 0x0f);
  bytes[7] = hash[1]!;
  bytes[8] = 0x80 | (hash[2]! & 0x3f);
  for (let i = 9; i < 16; i++) bytes[i] = hash[i - 6]!;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// ---- Templates -----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

export interface JournalTemplateInput {
  /** The key date of the entry. */
  date: string;
  period: JournalPeriod;
  /** Optional plain text values, read by `{{prop:<key>}}`. */
  properties?: Readonly<Record<string, string>>;
}

const PLACEHOLDER_RE = /\{\{(date|weekday|week|prop:[A-Za-z0-9_-]{1,64})\}\}/g;

/** The longest prefix of `text` within `maxBytes` UTF-8 bytes, never splitting a surrogate pair. */
function clipUtf8(text: string, maxBytes: number): string {
  if (utf8ByteLength(text) <= maxBytes) return text;
  let bytes = 0;
  let end = 0;
  while (end < text.length) {
    const code = text.charCodeAt(end);
    const pair = code >= 0xd800 && code <= 0xdbff && end + 1 < text.length && text.charCodeAt(end + 1) >= 0xdc00 && text.charCodeAt(end + 1) <= 0xdfff;
    const size = code < 0x80 ? 1 : code < 0x800 ? 2 : pair ? 4 : 3;
    if (bytes + size > maxBytes) break;
    bytes += size;
    end += pair ? 2 : 1;
  }
  return text.slice(0, end);
}

/** A line of exactly this in a journal template starts the weekly entry's template: the text above it is the day's. A template without it serves both. */
export const JOURNAL_WEEK_MARKER = '<!-- week -->';

/** The part of a journal template that applies to the period, without the marker line. */
export function journalTemplateFor(template: string, period: JournalPeriod): string {
  const lines = template.split('\n');
  const at = lines.findIndex((line) => line.trim() === JOURNAL_WEEK_MARKER);
  if (at < 0) return template;
  return (period === 'week' ? lines.slice(at + 1) : lines.slice(0, at)).join('\n');
}

/**
 * Fills a journal template: `{{date}}` (`YYYY-MM-DD`; a week's Monday), `{{weekday}}` (the English weekday of that date), `{{week}}` (`YYYY-Www`) and `{{prop:<key>}}` (a plain text value of `properties`). Anything else,
 * including an unknown name or a missing property, is left exactly as written. It is one pass of fixed-pattern text replacement: a value that itself looks like a placeholder is never expanded again, nothing is
 * evaluated, and the result is cut to `JOURNAL_BODY_MAX_BYTES` (64 KiB of UTF-8).
 */
export function applyJournalTemplate(template: string, input: JournalTemplateInput): string {
  const date = journalKeyDate(input.period, input.date);
  const filled = journalTemplateFor(template, input.period).replace(PLACEHOLDER_RE, (whole, name: string) => {
    if (name === 'date') return date;
    if (name === 'weekday') return weekdayNameOf(date);
    if (name === 'week') return isoWeekOf(date);
    const value = input.properties !== undefined && Object.prototype.hasOwnProperty.call(input.properties, name.slice(5)) ? input.properties[name.slice(5)] : undefined;
    return typeof value === 'string' ? value : whole;
  });
  return clipUtf8(filled, JOURNAL_BODY_MAX_BYTES);
}

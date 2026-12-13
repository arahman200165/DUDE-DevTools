// Date helpers. A date is epoch milliseconds (UTC). Parsing is strict ISO 8601 written out by hand, so that every host
// (V8, Hermes, a browser) reads a stored date the same way; the engine's own `Date.parse` is never used on stored text.

export const DAY_MS = 86_400_000;
export const MAX_DATE_MS = 8.64e15;
export const UNIT_MS: Record<string, number> = { minutes: 60_000, hours: 3_600_000, days: DAY_MS, weeks: 7 * DAY_MS };

const isDigit = (c: number): boolean => c >= 48 && c <= 57;

function digits(s: string, at: number, n: number): number {
  let v = 0;
  for (let i = 0; i < n; i++) {
    const c = s.charCodeAt(at + i);
    if (!isDigit(c)) return -1;
    v = v * 10 + (c - 48);
  }
  return v;
}

function daysIn(year: number, month: number): number {
  if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/**
 * Parses `YYYY-MM-DD`, or `YYYY-MM-DDTHH:mm[:ss[.fraction]]` with an optional `Z` or `+HH:mm` / `-HH:mm` zone (no zone means UTC).
 * Returns epoch milliseconds, or null when the text is not exactly one of those forms.
 */
export function parseIsoDate(s: string): number | null {
  const n = s.length;
  if (n < 10 || s.charCodeAt(4) !== 45 || s.charCodeAt(7) !== 45) return null;
  const y = digits(s, 0, 4);
  const mo = digits(s, 5, 2);
  const d = digits(s, 8, 2);
  if (y < 0 || mo < 1 || mo > 12 || d < 1 || d > daysIn(y, mo)) return null;
  let h = 0;
  let mi = 0;
  let sec = 0;
  let ms = 0;
  let offset = 0;
  if (n > 10) {
    if (s.charCodeAt(10) !== 84 || n < 16 || s.charCodeAt(13) !== 58) return null;
    h = digits(s, 11, 2);
    mi = digits(s, 14, 2);
    if (h < 0 || h > 23 || mi < 0 || mi > 59) return null;
    let i = 16;
    if (i < n && s.charCodeAt(i) === 58) {
      sec = digits(s, i + 1, 2);
      if (sec < 0 || sec > 59) return null;
      i += 3;
      if (i < n && s.charCodeAt(i) === 46) {
        i++;
        const from = i;
        while (i < n && isDigit(s.charCodeAt(i))) i++;
        if (i === from || i - from > 9) return null;
        let frac = 0;
        for (let k = 0; k < 3; k++) frac = frac * 10 + (from + k < i ? s.charCodeAt(from + k) - 48 : 0);
        ms = frac;
      }
    }
    if (i < n) {
      const z = s.charCodeAt(i);
      if (z === 90 && i + 1 === n) i = n;
      else if ((z === 43 || z === 45) && n - i === 6 && s.charCodeAt(i + 3) === 58) {
        const oh = digits(s, i + 1, 2);
        const om = digits(s, i + 4, 2);
        if (oh < 0 || oh > 23 || om < 0 || om > 59) return null;
        offset = (z === 43 ? 1 : -1) * (oh * 60 + om);
        i = n;
      } else return null;
    }
    if (i !== n) return null;
  }
  const dt = new Date(0);
  dt.setUTCFullYear(y, mo - 1, d);
  dt.setUTCHours(h, mi, sec, ms);
  return dt.getTime() - offset * 60_000;
}

export function addMonths(ms: number, months: number): number {
  const d = new Date(ms);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.getTime();
}

/** Whole months from `b` to `a` (negative when `a` is earlier), counting a month only when the day and time of month have been reached. */
export function monthsBetween(a: number, b: number): number {
  const x = new Date(a);
  const y = new Date(b);
  let m = (x.getUTCFullYear() - y.getUTCFullYear()) * 12 + (x.getUTCMonth() - y.getUTCMonth());
  const rest = (d: Date): number => (((d.getUTCDate() * 24 + d.getUTCHours()) * 60 + d.getUTCMinutes()) * 60 + d.getUTCSeconds()) * 1000 + d.getUTCMilliseconds();
  if (m > 0 && rest(x) < rest(y)) m--;
  else if (m < 0 && rest(x) > rest(y)) m++;
  return m;
}

function pad(n: number, w: number): string {
  let s = String(Math.abs(n));
  while (s.length < w) s = '0' + s;
  return n < 0 ? '-' + s : s;
}

/** Formats with the tokens YYYY, MM, DD, HH, mm and ss (24-hour, UTC shifted by `offsetMinutes`); every other character is literal. */
export function formatDate(ms: number, fmt: string, offsetMinutes: number): string {
  const d = new Date(ms + offsetMinutes * 60_000);
  let out = '';
  for (let i = 0; i < fmt.length;) {
    if (fmt.startsWith('YYYY', i)) { out += pad(d.getUTCFullYear(), 4); i += 4; }
    else if (fmt.startsWith('MM', i)) { out += pad(d.getUTCMonth() + 1, 2); i += 2; }
    else if (fmt.startsWith('DD', i)) { out += pad(d.getUTCDate(), 2); i += 2; }
    else if (fmt.startsWith('HH', i)) { out += pad(d.getUTCHours(), 2); i += 2; }
    else if (fmt.startsWith('mm', i)) { out += pad(d.getUTCMinutes(), 2); i += 2; }
    else if (fmt.startsWith('ss', i)) { out += pad(d.getUTCSeconds(), 2); i += 2; }
    else { out += fmt[i]; i++; }
  }
  return out;
}

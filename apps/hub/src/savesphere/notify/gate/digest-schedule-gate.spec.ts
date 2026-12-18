import { describe, expect, it, vi } from 'vitest';
import { defaultNotifyPreferences, digestDue, digestSlots, nextDigestAt } from '@dude-devtools/savesphere';
import type { NotifyPreferences } from '@dude-devtools/savesphere';

/**
 * A seeded, property-style gate for the digest schedule (32-SS5, Milestone 1045, PD-260; `packages/savesphere/src/notify/digest-schedule.ts`). Random zones (including half-hour and negative-DST ones), cadences, wall times,
 * weekdays, baselines and clocks, 600 cases. The properties are the PD text: the answer is strictly after the baseline; it is a wall-clock slot of the chosen cadence in the chosen zone (a DST-gap time shifts forward by
 * at most an hour, never back and never skipped); it is monotonic in the clock; a catch-up after any downtime is ONE slot and the baseline it leaves behind makes the schedule not due again; and over a random series of
 * ticks no send happens without a new slot since the last send and no slot that a tick has seen stays unsent.
 */
vi.setConfig({ testTimeout: 120_000 });
const CASES = 600;
const ZONES = ['UTC', 'America/New_York', 'Europe/London', 'Europe/Dublin', 'Asia/Kolkata', 'Australia/Lord_Howe', 'Pacific/Auckland', 'America/Sao_Paulo', 'Asia/Tokyo', 'America/St_Johns', 'Pacific/Apia'];
const DAY = 86_400_000;
const START = Date.parse('2026-06-01T00:00:00Z');
const SPAN = 2 * 365 * DAY;
// Instants close to real transitions: a random case lands within two days of one half the time.
const TRANSITIONS = ['2026-10-25T01:00:00Z', '2026-11-01T06:00:00Z', '2027-03-14T07:00:00Z', '2027-03-28T01:00:00Z', '2027-04-03T15:30:00Z', '2027-04-24T14:00:00Z', '2027-09-25T14:00:00Z', '2027-10-31T01:00:00Z', '2027-11-07T06:00:00Z'].map(Date.parse);

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; };
}
const pick = <T,>(rand: () => number, list: readonly T[]): T => list[Math.floor(rand() * list.length)]!;
const two = (n: number): string => String(n).padStart(2, '0');

function localParts(ms: number, tz: string): { minutes: number; isoWeekday: number } {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: 'numeric', hourCycle: 'h23', weekday: 'short' }).formatToParts(new Date(ms));
  const get = (type: string): string => parts.find((p) => p.type === type)!.value;
  const weekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(get('weekday')) + 1;
  return { minutes: Number(get('hour')) * 60 + Number(get('minute')), isoWeekday: weekday };
}

function randomCase(rand: () => number): { prefs: NotifyPreferences; tz: string; now: number; since: number } {
  const prefs = defaultNotifyPreferences();
  const minutes = rand() < 0.5 ? pick(rand, [0, 15, 30, 45]) : Math.floor(rand() * 60);
  prefs.digest = { enabled: true, cadence: rand() < 0.5 ? 'daily' : 'weekly', time: `${two(Math.floor(rand() * 24))}:${two(minutes)}`, weekday: 1 + Math.floor(rand() * 7) };
  const now = rand() < 0.5 ? pick(rand, TRANSITIONS) + Math.floor((rand() * 4 - 2) * DAY) : START + Math.floor(rand() * SPAN);
  const back = rand() < 0.3 ? rand() * 2 * DAY : rand() < 0.5 ? rand() * 12 * DAY : rand() * 60 * DAY;
  return { prefs, tz: pick(rand, ZONES), now, since: now - Math.floor(back) };
}

describe('the digest schedule, 600 seeded cases', () => {
  it('the answer is a slot of the chosen cadence and wall time, strictly after the baseline, never null while on, and null while off', () => {
    const rand = rng(1218);
    for (let n = 0; n < CASES; n += 1) {
      const { prefs, tz, now, since } = randomCase(rand);
      const label = `${tz} ${prefs.digest.cadence} ${prefs.digest.time} wd${prefs.digest.weekday} since ${new Date(since).toISOString()} now ${new Date(now).toISOString()}`;
      const next = nextDigestAt(prefs, tz, since, now);
      expect(next, label).not.toBeNull();
      expect(next!.getTime(), label).toBeGreaterThan(since);
      const [h, m] = prefs.digest.time.split(':').map(Number) as [number, number];
      const asked = h * 60 + m;
      const local = localParts(next!.getTime(), tz);
      // Exactly the asked wall time, or (a time inside a spring-forward gap) shifted forward by less than an hour.
      const shift = (local.minutes - asked + 1440) % 1440;
      expect(shift === 0 || (shift > 0 && shift <= 60), `${label}: local ${local.minutes} asked ${asked}`).toBe(true);
      if (prefs.digest.cadence === 'weekly') {
        const expectedDay = shift === 0 || asked + shift < 1440 ? prefs.digest.weekday : (prefs.digest.weekday % 7) + 1;
        expect(local.isoWeekday, label).toBe(expectedDay);
      }
      const off = defaultNotifyPreferences();
      expect(nextDigestAt({ ...prefs, digest: { ...prefs.digest, enabled: false } }, tz, since, now), label).toBeNull();
      expect(digestDue(off, tz, since, now), label).toBe(false);
    }
  });

  it('is monotonic in the clock for a fixed baseline, and due exactly when the answer is not after now', () => {
    const rand = rng(77);
    for (let n = 0; n < CASES; n += 1) {
      const { prefs, tz, now, since } = randomCase(rand);
      const later = now + Math.floor(rand() * 5 * DAY);
      const a = nextDigestAt(prefs, tz, since, now)!.getTime();
      const b = nextDigestAt(prefs, tz, since, later)!.getTime();
      expect(b, `${tz} ${prefs.digest.cadence} ${prefs.digest.time}`).toBeGreaterThanOrEqual(a);
      expect(digestDue(prefs, tz, since, now)).toBe(a <= now);
      // Deterministic.
      expect(nextDigestAt(prefs, tz, since, now)!.getTime()).toBe(a);
    }
  });

  it('after any downtime a due digest is ONE catch-up: sending at `now` leaves a baseline from which nothing is due, and the next slot is the very next one in the schedule', () => {
    const rand = rng(9001);
    let caughtUp = 0;
    for (let n = 0; n < CASES; n += 1) {
      const { prefs, tz, now, since } = randomCase(rand);
      if (!digestDue(prefs, tz, since, now)) continue;
      caughtUp += 1;
      expect(digestDue(prefs, tz, now, now), `${tz} ${prefs.digest.time}`).toBe(false);
      const next = nextDigestAt(prefs, tz, now, now)!.getTime();
      expect(next).toBeGreaterThan(now);
      // Independent of the answer function: the first slot of the schedule after `now` found by enumerating the slots of a window.
      const from = new Date(now - 2 * DAY).toISOString().slice(0, 10);
      const to = new Date(now + 20 * DAY).toISOString().slice(0, 10);
      const slots = digestSlots(prefs, tz, from, to).filter((s) => s > now);
      expect(next).toBe(slots[0]);
      // A second tick one minute later, one hour later and a day before the next slot still finds nothing due.
      for (const offset of [60_000, HOUR_MS, Math.max(0, next - now - DAY)]) if (now + offset < next) expect(digestDue(prefs, tz, now, now + offset)).toBe(false);
    }
    expect(caughtUp).toBeGreaterThan(200);
  });

  it('over 60 random tick series: no send without a new slot since the last send, and no slot a tick has seen is left unsent', () => {
    const rand = rng(424242);
    for (let series = 0; series < 60; series += 1) {
      const { prefs, tz, now } = randomCase(rand);
      let at = now;
      let since = now;
      const sends: number[] = [];
      for (let tick = 0; tick < 40; tick += 1) {
        // A tick every few minutes to hours, with now and then a long outage.
        at += rand() < 0.1 ? Math.floor(rand() * 6 * DAY) : Math.floor(rand() * 6 * HOUR_MS) + 60_000;
        const slotsSince = digestSlots(prefs, tz, new Date(since - 2 * DAY).toISOString().slice(0, 10), new Date(at + DAY).toISOString().slice(0, 10)).filter((s) => s > since && s <= at);
        const due = digestDue(prefs, tz, since, at);
        expect(due, `${tz} ${prefs.digest.cadence} ${prefs.digest.time}: slots ${slotsSince.length}`).toBe(slotsSince.length > 0);
        if (due) { sends.push(at); since = at; }
      }
      for (let i = 1; i < sends.length; i += 1) expect(sends[i]! - sends[i - 1]!).toBeGreaterThan(0);
    }
  });

  it('an unreadable baseline is "now" (nothing due, the next slot after now), an unreadable clock answers null, and a baseline in the future is never due', () => {
    const prefs = defaultNotifyPreferences();
    prefs.digest = { enabled: true, cadence: 'daily', time: '08:00', weekday: 1 };
    const now = Date.parse('2026-12-17T12:00:00Z');
    expect(digestDue(prefs, 'UTC', 'garbage', now)).toBe(false);
    expect(nextDigestAt(prefs, 'UTC', 'garbage', now)!.toISOString()).toBe('2026-12-18T08:00:00.000Z');
    expect(nextDigestAt(prefs, 'UTC', now, 'garbage')).toBeNull();
    expect(digestDue(prefs, 'UTC', now + 3 * DAY, now)).toBe(false);
    expect(nextDigestAt(prefs, 'UTC', now + 3 * DAY, now)!.getTime()).toBeGreaterThan(now + 3 * DAY);
    // An unknown zone is read as UTC, never a throw.
    expect(nextDigestAt(prefs, 'Not/AZone', now - DAY, now)!.toISOString()).toBe('2026-12-17T08:00:00.000Z');
  });
});

const HOUR_MS = 3_600_000;

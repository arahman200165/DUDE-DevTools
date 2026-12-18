import { describe, expect, it } from 'vitest';
import { localDateOf, onThisDay } from '../journal.js';
import { computeResurfacing } from './engine.js';
import { NOW, input, item, seeded } from './resurface-testing.js';

/**
 * The cost guards of the resurfacing engine (32-SS5, Milestone 1046, PD-255, PD-259). The Milestone 1046 search budgets measured `computeResurfacing` over 50,000 items at 3.5 s: it converted every item's creation
 * time to a local date, and the conversion built an `Intl.DateTimeFormat` per call. The fix is a formatter cache per zone and a prefilter of the "on this day" rule; these specs hold both without a wall-clock assertion
 * (the 50,000-item timing is in `apps/hub/src/savesphere/exit/search-budgets.perf.spec.ts`): the number of formatters built, and the prefilter's equivalence with the unfiltered rule at the edges of a zone and a leap day.
 */
describe('the formatter cache', () => {
  it('builds a bounded number of Intl.DateTimeFormat objects however many items are read', () => {
    const Original = Intl.DateTimeFormat;
    let built = 0;
    Intl.DateTimeFormat = new Proxy(Original, { construct(target, args: ConstructorParameters<typeof Intl.DateTimeFormat>) { built += 1; return Reflect.construct(target, args) as Intl.DateTimeFormat; } }) as typeof Intl.DateTimeFormat;
    try {
      const items = Array.from({ length: 3_000 }, (_unused, i) => item(`n${String(i)}`, { createdAt: new Date(Date.parse('2020-01-01T00:00:00Z') + i * 86_400_000 / 3).toISOString(), updatedAt: '2020-01-01T00:00:00.000Z' }));
      computeResurfacing(input({ items, tz: 'Asia/Kolkata' }));
      for (let i = 0; i < 2_000; i += 1) localDateOf(Date.parse(NOW) + i * 3_600_000, 'Asia/Kolkata');
      expect(built).toBeLessThanOrEqual(4);
    } finally {
      Intl.DateTimeFormat = Original;
    }
  });

  it('still reads an unknown zone as UTC and keeps its answer stable', () => {
    expect(localDateOf('2026-12-17T23:30:00.000Z', 'Not/AZone')).toBe('2026-12-17');
    expect(localDateOf('2026-12-17T23:30:00.000Z', 'Not/AZone')).toBe('2026-12-17');
    expect(localDateOf('2026-12-17T23:30:00.000Z', 'Pacific/Kiritimati')).toBe('2026-12-18');
  });
});

describe('the "on this day" prefilter changes no answer', () => {
  it('matches the unfiltered rule over a seeded sweep of zones, days and a leap day', () => {
    const rand = seeded(1046);
    const zones = ['UTC', 'Pacific/Kiritimati', 'Etc/GMT+12', 'America/New_York', 'Asia/Kolkata', 'Asia/Kathmandu', 'Australia/Lord_Howe', 'Pacific/Chatham'];
    const todays = ['2026-12-17T12:00:00.000Z', '2026-02-28T12:00:00.000Z', '2026-03-01T00:30:00.000Z', '2028-02-29T10:00:00.000Z', '2027-01-01T00:05:00.000Z', '2026-12-31T23:59:00.000Z'];
    for (const now of todays) {
      for (const tz of zones) {
        const items = Array.from({ length: 700 }, (_unused, i) => {
          // Half of the creation times are clustered within three days of today's month and day in some earlier year, so the edges of the window are crossed.
          const base = Date.parse(now);
          const year = 2012 + Math.floor(rand() * 14);
          const near = rand() < 0.5;
          const day = new Date(Date.UTC(year, new Date(base).getUTCMonth(), new Date(base).getUTCDate()) + (near ? Math.floor(rand() * 7 - 3) * 86_400_000 : Math.floor(rand() * 365) * 86_400_000) + Math.floor(rand() * 86_400_000));
          const at = day.toISOString();
          return item(`n${String(i)}`, { createdAt: at, updatedAt: at });
        });
        const result = computeResurfacing(input({ items, now, tz, ignoreCaps: true }));
        const got = result.candidates.filter((c) => c.rule === 'on-this-day').map((c) => c.itemId).sort();
        const today = localDateOf(now, tz);
        const dates = new Map<string, string[]>();
        for (const it of items) { const d = localDateOf(it.createdAt, tz); dates.set(d, [...(dates.get(d) ?? []), it.id]); }
        const want = onThisDay(dates.keys(), today, { maxYears: 100 }).flatMap((hit) => dates.get(hit.date) ?? []).sort();
        expect(got, `${now} in ${tz}`).toEqual(want);
      }
    }
  });
});

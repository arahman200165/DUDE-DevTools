import { describe, expect, it } from 'vitest';
import { computeResurfacing } from './engine.js';
import type { ResurfaceInput, ResurfaceItem } from './engine.js';
import { RESURFACE_DISMISS_DAYS, RESURFACE_RULES, defaultResurfaceSettings } from './model.js';
import type { ResurfaceSettings } from './model.js';
import { isPermutationOf, rerankCandidates } from './rank.js';
import { DAY, NOW, daysAgo, input, item, seeded } from './resurface-testing.js';
import type { Reminder } from '../reminder.js';

const settings = (patch: (s: ResurfaceSettings) => void): ResurfaceSettings => {
  const s = defaultResurfaceSettings();
  patch(s);
  return s;
};
const reminder = (id: string, itemId: string, at: string, extra: Partial<Reminder> = {}): Reminder => ({ id, itemId, kind: 'custom', at, state: 'pending', updatedAt: at, ...extra });
const ids = (result: ReturnType<typeof computeResurfacing>): string[] => result.candidates.map((c) => c.itemId);

describe('the stale rule', () => {
  const old = item('old', { updatedAt: daysAgo(45), createdAt: daysAgo(60) });
  const fresh = item('fresh', { updatedAt: daysAgo(5) });

  it('lists notes not changed for the stale days, with a reason that says changed and not opened', () => {
    const result = computeResurfacing(input({ items: [old, fresh] }));
    expect(result.candidates).toEqual([{ itemId: 'old', rule: 'stale', reason: 'Not changed in 45 days', rank: 1 }]);
    expect(result.emptyReasons).toEqual([]);
  });

  it('an activity signal counts as opened and moves the item out of, or keeps it in, the rule', () => {
    expect(ids(computeResurfacing(input({ items: [old], activity: [{ itemId: 'old', at: daysAgo(2) }] })))).toEqual([]);
    const opened = computeResurfacing(input({ items: [old], activity: [{ itemId: 'old', at: daysAgo(40) }] }));
    expect(opened.candidates[0]?.reason).toBe('Not opened in 40 days');
  });

  it('uses the owner stale days', () => {
    expect(ids(computeResurfacing(input({ items: [old], settings: settings((s) => { s.staleDays = 60; }) })))).toEqual([]);
    expect(ids(computeResurfacing(input({ items: [fresh], settings: settings((s) => { s.staleDays = 7; }) })))).toEqual([]);
  });

  it('skips tasks, journal entries and flashcards (their own surfaces)', () => {
    const items = ['task', 'journal', 'flashcard'].map((type) => item(type, { type, updatedAt: daysAgo(90) }));
    expect(ids(computeResurfacing(input({ items })))).toEqual([]);
  });

  it('rotates by the day but is the same list for the same day', () => {
    const many = Array.from({ length: 40 }, (_, i) => item(`n${String(i).padStart(2, '0')}`, { updatedAt: daysAgo(60 + i) }));
    const a = ids(computeResurfacing(input({ items: many })));
    const b = ids(computeResurfacing(input({ items: [...many].reverse() })));
    const nextDay = ids(computeResurfacing(input({ items: many, now: new Date(Date.parse(NOW) + DAY).toISOString() })));
    expect(a).toEqual(b);
    expect(a).toHaveLength(5);
    expect(nextDay).not.toEqual(a);
  });
});

describe('never a candidate', () => {
  const stale = (extra: Partial<ResurfaceItem>): ResurfaceItem => item('x', { updatedAt: daysAgo(90), ...extra });

  it('vault types, the vault flag, shared, trashed and archived items', () => {
    for (const extra of [{ type: 'secure-note' }, { type: 'credential' }, { type: 'id-record' }, { vault: true }, { shared: true }, { trashedAt: daysAgo(1) }, { archived: true }] as Array<Partial<ResurfaceItem>>) {
      const x = stale(extra);
      const result = computeResurfacing(input({
        items: [x],
        reminders: [reminder('r', 'x', daysAgo(1))],
        cardState: [{ itemId: 'x', state: 'review', due: daysAgo(1) }],
        journalEntries: [{ itemId: 'j', period: 'day', localDate: '2026-12-17' }, { itemId: 'x', period: 'day', localDate: '2025-12-17' }],
        links: [{ fromId: 'j', toId: 'x' }],
      }));
      expect(ids(result)).toEqual([]);
    }
  });

  it('an item with the owner decision never', () => {
    expect(ids(computeResurfacing(input({ items: [stale({ resurface: { never: true } })] })))).toEqual([]);
  });

  it('seeded fuzz: whatever the mix, no excluded item appears', () => {
    const random = seeded(1038);
    const types = ['note', 'bookmark', 'task', 'journal', 'flashcard', 'secure-note', 'credential', 'id-record', 'file'];
    for (let round = 0; round < 60; round += 1) {
      const items: ResurfaceItem[] = Array.from({ length: 30 }, (_, i) => item(`i${i}`, {
        type: types[Math.floor(random() * types.length)]!,
        archived: random() < 0.2, trashedAt: random() < 0.2 ? daysAgo(1) : null, vault: random() < 0.1, shared: random() < 0.1,
        updatedAt: daysAgo(Math.floor(random() * 200)), createdAt: daysAgo(Math.floor(random() * 1500)),
        ...(random() < 0.2 ? { resurface: { never: true as const } } : {}),
      }));
      const result = computeResurfacing(input({
        items,
        reminders: items.filter(() => random() < 0.3).map((x, n) => reminder(`r${n}`, x.id, daysAgo(Math.floor(random() * 3)))),
        cardState: items.filter(() => random() < 0.3).map((x) => ({ itemId: x.id, state: 'review' as const, due: daysAgo(1) })),
        journalEntries: [{ itemId: 'i0', period: 'day', localDate: '2026-12-17' }],
        links: items.filter(() => random() < 0.3).map((x) => ({ fromId: 'i0', toId: x.id })),
        tasks: [{ itemId: 'i1', status: 'todo' }],
      }));
      const byId = new Map(items.map((x) => [x.id, x]));
      for (const candidate of result.candidates) {
        const x = byId.get(candidate.itemId)!;
        expect(x.archived || x.trashedAt !== null || x.vault === true || x.shared === true || ['secure-note', 'credential', 'id-record'].includes(x.type) || x.resurface?.never === true).toBe(false);
      }
    }
  });
});

describe('dismiss, snooze and never windows', () => {
  const stale = item('s', { updatedAt: daysAgo(90) });

  it('a dismissal hides the item for the window and then it returns', () => {
    expect(ids(computeResurfacing(input({ items: [{ ...stale, resurface: { dismissedAt: daysAgo(1) } }] })))).toEqual([]);
    expect(ids(computeResurfacing(input({ items: [{ ...stale, resurface: { dismissedAt: daysAgo(RESURFACE_DISMISS_DAYS - 1) } }] })))).toEqual([]);
    expect(ids(computeResurfacing(input({ items: [{ ...stale, resurface: { dismissedAt: daysAgo(RESURFACE_DISMISS_DAYS + 1) } }] })))).toEqual(['s']);
  });

  it('a snooze hides until its instant', () => {
    const until = new Date(Date.parse(NOW) + DAY).toISOString();
    expect(ids(computeResurfacing(input({ items: [{ ...stale, resurface: { snoozedUntil: until } }] })))).toEqual([]);
    expect(ids(computeResurfacing(input({ items: [{ ...stale, resurface: { snoozedUntil: until } }], now: until })))).toEqual(['s']);
  });

  it('a per-client dismissal (a replica that cannot carry the attribute) works the same, merged with the item attribute', () => {
    expect(ids(computeResurfacing(input({ items: [stale], dismissals: { s: { never: true } } })))).toEqual([]);
    expect(ids(computeResurfacing(input({ items: [stale], dismissals: { other: { never: true } } })))).toEqual(['s']);
  });

  it('empty reasons are closed and honest', () => {
    expect(computeResurfacing(input({ items: [{ ...stale, resurface: { never: true } }] })).emptyReasons).toEqual(['all-dismissed']);
    expect(computeResurfacing(input({ items: [item('fresh')] })).emptyReasons).toEqual(['nothing-due']);
    expect(computeResurfacing(input()).emptyReasons).toEqual(['no-data']);
    const off = settings((s) => { for (const rule of RESURFACE_RULES) s.rules[rule].enabled = false; });
    expect(computeResurfacing(input({ items: [stale], settings: off })).emptyReasons).toEqual(['all-rules-off']);
    const zeroCaps = settings((s) => { for (const rule of RESURFACE_RULES) s.rules[rule].cap = 0; });
    expect(computeResurfacing(input({ items: [stale], settings: zeroCaps })).emptyReasons).toEqual(['all-rules-off']);
    expect(computeResurfacing(input({ items: [stale], now: 'garbage' })).emptyReasons).toEqual(['no-data']);
  });

  it('a dismissed item among live ones does not make the list empty', () => {
    const result = computeResurfacing(input({ items: [stale, { ...item('t', { updatedAt: daysAgo(80) }), resurface: { never: true } }] }));
    expect(ids(result)).toEqual(['s']);
    expect(result.emptyReasons).toEqual([]);
  });
});

describe('on this day', () => {
  it('lists journal entries and notes from the same month and day of earlier years, most recent year first', () => {
    const result = computeResurfacing(input({
      items: [item('j1', { type: 'journal' }), item('j2', { type: 'journal' }), item('n1', { createdAt: '2023-12-17T09:00:00.000Z', updatedAt: daysAgo(2) }), item('today', { createdAt: NOW })],
      journalEntries: [{ itemId: 'j1', period: 'day', localDate: '2025-12-17' }, { itemId: 'j2', period: 'day', localDate: '2024-12-17' }, { itemId: 'wk', period: 'week', localDate: '2025-12-15' }],
    }));
    expect(result.candidates.map((c) => [c.itemId, c.rule, c.reason])).toEqual([
      ['j1', 'on-this-day', 'Journal entry 1 year ago today'],
      ['j2', 'on-this-day', 'Journal entry 2 years ago today'],
      ['n1', 'on-this-day', 'Written 3 years ago today'],
    ]);
  });

  it('reads the day boundary in the owner zone, not UTC', () => {
    // 2026-12-18T03:00Z is still December 17 in Los Angeles and already December 18 in UTC.
    const now = '2026-12-18T03:00:00.000Z';
    const entries = [{ itemId: 'j', period: 'day' as const, localDate: '2025-12-17' }];
    const items = [item('j', { type: 'journal' })];
    expect(ids(computeResurfacing(input({ now, tz: 'America/Los_Angeles', items, journalEntries: entries })))).toEqual(['j']);
    expect(ids(computeResurfacing(input({ now, tz: 'UTC', items, journalEntries: entries })))).toEqual([]);
  });

  it('survives a DST change: the day is the local calendar day on both sides of the shift', () => {
    // US spring forward is 2026-03-08; one hour before and after midnight local still read March 8 in New York.
    for (const now of ['2026-03-08T05:30:00.000Z', '2026-03-08T12:30:00.000Z', '2026-03-09T03:30:00.000Z']) {
      const result = computeResurfacing(input({ now, tz: 'America/New_York', items: [item('j', { type: 'journal' })], journalEntries: [{ itemId: 'j', period: 'day', localDate: '2025-03-08' }] }));
      expect(ids(result)).toEqual(['j']);
    }
    expect(ids(computeResurfacing(input({ now: '2026-03-09T04:30:00.000Z', tz: 'America/New_York', items: [item('j', { type: 'journal' })], journalEntries: [{ itemId: 'j', period: 'day', localDate: '2025-03-08' }] })))).toEqual([]);
  });

  it('a leap day shows on February 28 of a year with no February 29', () => {
    const result = computeResurfacing(input({ now: '2026-02-28T12:00:00.000Z', items: [item('j', { type: 'journal' })], journalEntries: [{ itemId: 'j', period: 'day', localDate: '2024-02-29' }] }));
    expect(ids(result)).toEqual(['j']);
  });
});

describe('linked, reminders and cards', () => {
  it("items linked from today's journal come before items linked from an open task, and a done task links nothing", () => {
    const result = computeResurfacing(input({
      items: [item('j', { type: 'journal' }), item('t', { type: 'task' }), item('t2', { type: 'task' }), item('a'), item('b'), item('c'), item('d', { type: 'task' })],
      journalEntries: [{ itemId: 'j', period: 'day', localDate: '2026-12-17' }],
      tasks: [{ itemId: 't', status: 'doing' }, { itemId: 't2', status: 'done' }],
      links: [{ fromId: 't', toId: 'b' }, { fromId: 'j', toId: 'a' }, { fromId: 't2', toId: 'c' }, { fromId: 'j', toId: 'd' }, { fromId: 't', toId: 'a' }],
    }));
    expect(result.candidates.map((c) => [c.itemId, c.reason])).toEqual([['a', "Linked from today's journal entry"], ['b', 'Linked from an open task']]);
  });

  it('a journal entry from another day links nothing', () => {
    expect(ids(computeResurfacing(input({ items: [item('j', { type: 'journal' }), item('a')], journalEntries: [{ itemId: 'j', period: 'day', localDate: '2026-12-16' }], links: [{ fromId: 'j', toId: 'a' }] })))).toEqual([]);
  });

  it('due and overdue reminders, most overdue first, quiet hours defer them, and a fired or dismissed one is not due', () => {
    const items = [item('a'), item('b'), item('c'), item('d'), item('e')];
    const reminders = [
      reminder('r1', 'a', '2026-12-17T09:00:00.000Z'), reminder('r2', 'b', '2026-12-10T09:00:00.000Z'), reminder('r3', 'c', '2026-12-18T09:00:00.000Z'),
      reminder('r4', 'd', daysAgo(2), { state: 'dismissed' }), reminder('r5', 'e', daysAgo(2), { state: 'fired' }), reminder('r6', 'a', '2026-12-16T09:00:00.000Z'),
    ];
    const result = computeResurfacing(input({ items, reminders }));
    expect(result.candidates.map((c) => [c.itemId, c.reason])).toEqual([['b', 'A reminder overdue'], ['a', '2 reminders overdue']]);
    expect(ids(computeResurfacing(input({ items, reminders, quietHours: { start: '14:00', end: '16:00', tz: 'UTC' } })))).toEqual([]);
  });

  it('a reminder due earlier today reads as due today', () => {
    expect(computeResurfacing(input({ items: [item('a')], reminders: [reminder('r', 'a', '2026-12-17T08:00:00.000Z')] })).candidates[0]?.reason).toBe('A reminder due today');
  });

  it('cards: learning and review cards that are due count, new and future cards do not', () => {
    const result = computeResurfacing(input({
      items: [item('f1', { type: 'flashcard' }), item('f2', { type: 'flashcard' }), item('f3', { type: 'flashcard' })],
      cardState: [
        { itemId: 'f1', state: 'review', due: daysAgo(2) }, { itemId: 'f1', state: 'learning', due: daysAgo(1) }, { itemId: 'f2', state: 'new', due: daysAgo(5) }, { itemId: 'f3', state: 'review', due: '2026-12-20T00:00:00.000Z' },
      ],
    }));
    expect(result.candidates.map((c) => [c.itemId, c.reason])).toEqual([['f1', '2 cards due to review']]);
  });

  it('an item that matches several rules shows once, under the first', () => {
    const result = computeResurfacing(input({
      items: [item('x', { updatedAt: daysAgo(90) })],
      reminders: [reminder('r', 'x', daysAgo(1))],
      cardState: [{ itemId: 'x', state: 'review', due: daysAgo(1) }],
    }));
    expect(result.candidates.map((c) => c.rule)).toEqual(['reminders']);
  });
});

describe('toggles, caps and determinism', () => {
  const many = Array.from({ length: 12 }, (_, i) => item(`n${String(i).padStart(2, '0')}`, { updatedAt: daysAgo(100 + i) }));

  it('a toggled-off rule contributes nothing', () => {
    const off = settings((s) => { s.rules.stale.enabled = false; });
    expect(computeResurfacing(input({ items: many, settings: off })).emptyReasons).toEqual(['nothing-due']);
  });

  it('the daily cap cuts a rule and reports what it cut; the Review list ignores the cap', () => {
    const capped = computeResurfacing(input({ items: many, settings: settings((s) => { s.rules.stale.cap = 4; }) }));
    expect(capped.candidates).toHaveLength(4);
    expect(capped.counts.stale).toEqual({ matched: 12, shown: 4, cut: 8 });
    const review = computeResurfacing(input({ items: many, settings: settings((s) => { s.rules.stale.cap = 4; }), ignoreCaps: true }));
    expect(review.candidates).toHaveLength(12);
    expect(review.counts.stale.cut).toBe(0);
  });

  it('ranks are 1..n in order, groups follow the rule priority', () => {
    const result = computeResurfacing(input({
      items: [...many.slice(0, 3), item('rem')], reminders: [reminder('r', 'rem', daysAgo(1))], cardState: [],
    }));
    expect(result.candidates.map((c) => c.rank)).toEqual([1, 2, 3, 4]);
    expect(result.candidates[0]?.rule).toBe('reminders');
  });

  it('is deterministic: any input order gives the same list, and the input is not mutated', () => {
    const random = seeded(99);
    const shuffle = <T>(list: readonly T[]): T[] => { const out = [...list]; for (let i = out.length - 1; i > 0; i -= 1) { const j = Math.floor(random() * (i + 1)); [out[i], out[j]] = [out[j]!, out[i]!]; } return out; };
    const items = [...many, item('t', { type: 'task' }), item('j', { type: 'journal' }), item('a'), item('b')];
    const base: Partial<ResurfaceInput> = {
      reminders: [reminder('r1', 'a', daysAgo(1)), reminder('r2', 'b', daysAgo(1))],
      journalEntries: [{ itemId: 'j', period: 'day', localDate: '2026-12-17' }],
      tasks: [{ itemId: 't', status: 'todo' }],
      links: [{ fromId: 'j', toId: 'n01' }, { fromId: 't', toId: 'n02' }],
    };
    const first = computeResurfacing(input({ ...base, items }));
    const frozen = JSON.stringify(items);
    for (let i = 0; i < 20; i += 1) {
      const again = computeResurfacing(input({ ...base, items: shuffle(items), reminders: shuffle(base.reminders!), links: shuffle(base.links!) }));
      expect(again).toEqual(first);
    }
    expect(JSON.stringify(items)).toBe(frozen);
  });
});

describe('rerankCandidates', () => {
  const result = computeResurfacing(input({
    items: [item('a', { updatedAt: daysAgo(90) }), item('b', { updatedAt: daysAgo(91) }), item('c', { updatedAt: daysAgo(92) }), item('r')],
    reminders: [reminder('r1', 'r', daysAgo(1))],
  }));

  it('with no similarity the order is the rules order', () => {
    expect(rerankCandidates(result.candidates, () => null)).toEqual(result.candidates);
    expect(rerankCandidates(result.candidates, () => undefined)).toEqual(result.candidates);
  });

  it('orders by similarity inside a rule and never moves a rule group', () => {
    const scores: Record<string, number> = { a: 0.1, b: 0.9, c: 0.5, r: -1 };
    const out = rerankCandidates(result.candidates, (id) => scores[id]);
    expect(out[0]?.itemId).toBe('r');
    expect(out.slice(1).map((c) => c.itemId)).toEqual(['b', 'c', 'a']);
    expect(out.map((c) => c.rank)).toEqual([1, 2, 3, 4]);
    expect(isPermutationOf(result.candidates, out)).toBe(true);
  });

  it('a candidate with no vector goes after the ones that have one', () => {
    const out = rerankCandidates(result.candidates, (id) => (id === 'c' ? 0.2 : null));
    expect(out.slice(1).map((c) => c.itemId)).toEqual(['c', ...result.candidates.slice(1).map((c) => c.itemId).filter((id) => id !== 'c')]);
  });

  it('fuzz: for any scores the result is a permutation of the input (nothing added, nothing removed, text untouched)', () => {
    const random = seeded(5);
    const pool = computeResurfacing(input({ items: Array.from({ length: 40 }, (_, i) => item(`p${i}`, { updatedAt: daysAgo(60 + i) })), settings: settings((s) => { s.rules.stale.cap = 40; }) })).candidates;
    for (let round = 0; round < 200; round += 1) {
      const scores = new Map(pool.map((c) => [c.itemId, random() < 0.2 ? null : random() < 0.1 ? Number.NaN : random() * 2 - 1] as const));
      const out = rerankCandidates(pool, (id) => scores.get(id));
      expect(isPermutationOf(pool, out)).toBe(true);
      expect(out.map((c) => c.rank)).toEqual(pool.map((_, i) => i + 1));
    }
  });

  it('the permutation check refuses an added, removed, edited or duplicated candidate', () => {
    const before = result.candidates;
    expect(isPermutationOf(before, before.slice(1))).toBe(false);
    expect(isPermutationOf(before, [...before, before[0]!])).toBe(false);
    expect(isPermutationOf(before, [{ ...before[0]!, itemId: 'invented' }, ...before.slice(1)])).toBe(false);
    expect(isPermutationOf(before, [{ ...before[0]!, reason: 'edited' }, ...before.slice(1)])).toBe(false);
    expect(isPermutationOf(before, [before[0]!, before[0]!, ...before.slice(2)])).toBe(false);
  });
});

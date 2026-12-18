import { describe, expect, it } from 'vitest';
import { computeResurfacing } from '../resurface/engine.js';
import { NOW, input as resurfaceInput, item as resurfaceItem } from '../resurface/resurface-testing.js';
import type { Reminder } from '../reminder.js';
import { collectDueCounts, filterCountsByPreferences } from './collect.js';
import type { CollectDueInput, CollectItem } from './collect.js';
import { buildNotificationPayload } from './payload.js';
import { defaultNotifyPreferences, parseNotifyPreferences } from './model.js';

const past = '2026-12-17T14:00:00.000Z';
const note = (id: string, extra: Partial<CollectItem> = {}): CollectItem => ({ id, type: 'note', archived: false, trashedAt: null, ...extra });
const reminder = (id: string, itemId: string, extra: Partial<Reminder> = {}): Reminder => ({ id, itemId, kind: 'custom', at: past, state: 'pending', updatedAt: past, ...extra });

function base(extra: Partial<CollectDueInput> = {}): CollectDueInput {
  return { now: NOW, tz: 'UTC', items: [], reminders: [], tasks: [], cardState: [], resurfaceCandidates: [], prefs: defaultNotifyPreferences(), ...extra };
}

describe('collectDueCounts (Milestone 1039)', () => {
  it('counts due reminders, tasks due today or overdue, due cards and review candidates, by the existing rules', () => {
    const items = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => note(id));
    const result = collectDueCounts(base({
      items,
      reminders: [reminder('r1', 'a'), reminder('r2', 'b'), reminder('r3', 'c', { at: '2026-12-18T14:00:00.000Z' })],
      tasks: [
        { itemId: 'a', status: 'todo', due: '2026-12-17' },
        { itemId: 'b', status: 'doing', due: '2026-12-10' },
        { itemId: 'c', status: 'todo', due: '2026-12-25' },
        { itemId: 'd', status: 'done', due: '2026-12-17' },
        { itemId: 'e', status: 'todo', due: null },
      ],
      cardState: [
        { itemId: 'a', state: 'review', due: past },
        { itemId: 'b', state: 'learning', due: past },
        { itemId: 'c', state: 'new', due: past },
        { itemId: 'd', state: 'review', due: '2026-12-20T00:00:00.000Z' },
      ],
      resurfaceCandidates: [
        { itemId: 'e', rule: 'stale', reason: 'x', rank: 1 },
        { itemId: 'f', rule: 'on-this-day', reason: 'x', rank: 2 },
        { itemId: 'e', rule: 'linked', reason: 'x', rank: 3 },
        { itemId: 'a', rule: 'reminders', reason: 'x', rank: 4 },
        { itemId: 'b', rule: 'cards', reason: 'x', rank: 5 },
      ],
    }));
    expect(result.raw).toEqual({ reminder: 2, task: 2, cards: 2, review: 2 });
    expect(result.counts).toEqual(result.raw);
  });

  it('takes the candidates straight from computeResurfacing', () => {
    const engine = computeResurfacing(resurfaceInput({ items: [resurfaceItem('old', { updatedAt: '2026-01-01T00:00:00.000Z' })] }));
    const result = collectDueCounts(base({ items: [note('old')], resurfaceCandidates: engine.candidates }));
    expect(result.counts.review).toBe(1);
  });

  describe('exclusions (PD-264)', () => {
    const everything = (item: CollectItem): CollectDueInput =>
      base({
        items: [item],
        reminders: [reminder('r1', item.id)],
        tasks: [{ itemId: item.id, status: 'todo', due: '2026-12-17' }],
        cardState: [{ itemId: item.id, state: 'review', due: past }],
        resurfaceCandidates: [{ itemId: item.id, rule: 'stale', reason: 'x', rank: 1 }],
      });

    it('counts an ordinary item (the control)', () => {
      expect(collectDueCounts(everything(note('n'))).counts).toEqual({ reminder: 1, task: 1, cards: 1, review: 1 });
    });

    it.each([
      ['a vault type', note('v', { type: 'secure-note' })],
      ['a vault flag', note('v', { vault: true })],
      ['trash', note('v', { trashedAt: past })],
      ['archived', note('v', { archived: true })],
      ['shared', note('v', { shared: true })],
    ])('drops everything on %s', (_name, item) => {
      expect(collectDueCounts(everything(item)).raw).toEqual({ reminder: 0, task: 0, cards: 0, review: 0 });
    });

    it('drops rows whose item is unknown (it cannot be proven not to be the vault)', () => {
      const input = everything(note('n'));
      expect(collectDueCounts({ ...input, items: [] }).raw).toEqual({ reminder: 0, task: 0, cards: 0, review: 0 });
    });

    it('drops a reminder whose item was later moved to the vault, and keeps the one on a note', () => {
      const result = collectDueCounts(base({ items: [note('moved', { type: 'secure-note' }), note('kept')], reminders: [reminder('r1', 'moved'), reminder('r2', 'kept')] }));
      expect(result.raw.reminder).toBe(1);
    });

    it('drops snoozed, dismissed and never-resurface review candidates and snoozed or dismissed reminders', () => {
      const candidates = ['s', 'd', 'n', 'ok'].map((id, i) => ({ itemId: id, rule: 'stale' as const, reason: 'x', rank: i + 1 }));
      const result = collectDueCounts(base({
        items: [
          note('s', { resurface: { snoozedUntil: '2026-12-20T00:00:00.000Z' } }),
          note('d', { resurface: { dismissedAt: '2026-12-10T00:00:00.000Z' } }),
          note('n', { resurface: { never: true } }),
          note('ok', { resurface: { snoozedUntil: '2026-12-01T00:00:00.000Z' } }),
          note('x'),
        ],
        resurfaceCandidates: candidates,
        reminders: [
          reminder('r1', 'x', { state: 'snoozed', snoozedUntil: '2026-12-17T16:00:00.000Z' }),
          reminder('r2', 'x', { state: 'dismissed' }),
          reminder('r3', 'x', { state: 'fired' }),
          reminder('r4', 'x', { state: 'snoozed', snoozedUntil: '2026-12-17T14:30:00.000Z' }),
        ],
      }));
      expect(result.raw.review).toBe(1);
      expect(result.raw.reminder).toBe(1);
    });
  });

  describe('preferences', () => {
    const items = [note('a')];
    const due = { items, reminders: [reminder('r1', 'a')], tasks: [{ itemId: 'a', status: 'todo', due: '2026-12-17' }], cardState: [{ itemId: 'a', state: 'review' as const, due: past }] };

    it('zeroes the kinds a channel does not allow and reports why', () => {
      const prefs = parseNotifyPreferences({ channels: { 'in-app': { kinds: { task: false } } } });
      const result = collectDueCounts(base({ ...due, prefs }));
      expect(result.counts).toEqual({ reminder: 1, task: 0, cards: 1, review: 0 });
      expect(result.raw.task).toBe(1);
      expect(result.reasons.task).toBe('kind-off');
    });

    it('pause zeroes everything', () => {
      const result = collectDueCounts(base({ ...due, prefs: parseNotifyPreferences({ pauseAll: true }) }));
      expect(result.counts).toEqual({ reminder: 0, task: 0, cards: 0, review: 0 });
      expect(result.raw.reminder).toBe(1);
    });

    it('quiet hours defer the toast with the instant to retry, and leave in-app alone', () => {
      const prefs = parseNotifyPreferences({ quietHours: { enabled: true, start: '14:00', end: '16:00' } });
      const toast = collectDueCounts(base({ ...due, prefs, channel: 'desktop-toast' }));
      expect(toast.counts).toEqual({ reminder: 0, task: 0, cards: 0, review: 0 });
      expect(toast.deferUntil?.toISOString()).toBe('2026-12-17T16:00:00.000Z');
      expect(collectDueCounts(base({ ...due, prefs })).counts.reminder).toBe(1);
    });

    it('the result feeds the payload builder and carries no content', () => {
      const result = collectDueCounts(base({ ...due }));
      const payload = buildNotificationPayload({ channel: 'in-app', counts: result.counts });
      expect(payload).toMatchObject({ kind: 'mixed', count: 3, text: '3 things need your attention' });
      expect(JSON.stringify(result)).not.toMatch(/Title/);
    });

    it('an unreadable clock counts nothing', () => {
      expect(collectDueCounts(base({ ...due, now: 'never' })).raw).toEqual({ reminder: 0, task: 0, cards: 0, review: 0 });
    });
  });
});

describe('filterCountsByPreferences (the bell and every sender)', () => {
  it('keeps what the channel may deliver, zeroes the rest and reads hostile counts as 0', () => {
    const prefs = parseNotifyPreferences({ channels: { 'in-app': { kinds: { cards: false } } } });
    const result = filterCountsByPreferences(prefs, 'in-app', { reminder: 2, task: 1, cards: 4, review: 'many' }, NOW, 'UTC');
    expect(result.counts).toEqual({ reminder: 2, task: 1, cards: 0, review: 0 });
    expect(result.reasons.cards).toBe('kind-off');
    expect(filterCountsByPreferences(parseNotifyPreferences({ pauseAll: true }), 'in-app', { reminder: 2 }, NOW, 'UTC').counts.reminder).toBe(0);
  });
});

import { describe, expect, it } from 'vitest';
import {
  RESURFACE_EMPTY_TEXT, RESURFACE_PANEL_ROWS, RESURFACE_RULE_ORDER, groupCandidates, resurfaceListView, settingsPatch, settingsProblem, snoozeUntil,
} from './resurface-view';
import { ID_A, ID_B, ID_C, SETTINGS, candidate, response } from './testing/resurface-fixtures';

const NOW = new Date(2026, 11, 17, 12, 0, 0);

describe('grouping', () => {
  it('orders groups by the fixed rule order, keeps the Hub order within a group and counts what the row limit hides', () => {
    const r = response([candidate(ID_B, 'stale', 'S1'), candidate(ID_A, 'reminders', 'R1'), candidate(ID_C, 'stale', 'S2')]);
    const { groups, hiddenCount } = groupCandidates(r, 10);
    expect(groups.map((g) => g.rule)).toEqual(['reminders', 'stale']);
    expect(groups[1]!.rows.map((row) => row.title)).toEqual(['S1', 'S2']);
    expect(hiddenCount).toBe(0);
    const cut = groupCandidates(r, 2);
    expect(cut.groups.flatMap((g) => g.rows).map((row) => row.title)).toEqual(['R1', 'S1']);
    expect(cut.hiddenCount).toBe(1);
    expect(RESURFACE_RULE_ORDER).toHaveLength(5);
  });
});

describe('the list view', () => {
  it('says unavailable, loading and error without inventing content', () => {
    expect(resurfaceListView({ status: 'unavailable', response: null, errorMessage: null }, 8).state).toBe('unavailable');
    expect(resurfaceListView({ status: 'loading', response: null, errorMessage: null }, 8).state).toBe('loading');
    expect(resurfaceListView({ status: 'error', response: null, errorMessage: 'Boom.' }, 8)).toMatchObject({ state: 'error', message: 'Boom.' });
  });

  it('gives each closed empty reason its own sentence', () => {
    for (const reason of ['all-rules-off', 'nothing-due', 'all-dismissed', 'no-data'] as const) {
      const view = resurfaceListView({ status: 'loaded', response: response([], { emptyReasons: [reason] }), errorMessage: null }, 8);
      expect(view).toMatchObject({ state: 'empty', message: RESURFACE_EMPTY_TEXT[reason] });
    }
    expect(new Set(Object.values(RESURFACE_EMPTY_TEXT)).size).toBe(4);
  });

  it('reports what the daily limits held back in home mode only, and the re-rank sentence only when it applied', () => {
    const counts = { ...response([]).counts, stale: { matched: 9, shown: 5, cut: 4 } };
    const rows = [candidate(ID_A, 'stale', 'S')];
    const home = resurfaceListView({ status: 'loaded', response: response(rows, { counts, rerank: 'applied' }), errorMessage: null }, RESURFACE_PANEL_ROWS);
    expect(home.cutText).toContain('4 more items held back');
    expect(home.rerankText).not.toBeNull();
    const review = resurfaceListView({ status: 'loaded', response: response(rows, { mode: 'review', counts }), errorMessage: null }, 50);
    expect(review.cutText).toBe('');
    expect(review.rerankText).toBeNull();
  });
});

describe('snoozeUntil', () => {
  it('is a day or a week away, or 09:00 local on a chosen date, and refuses past, far or malformed dates', () => {
    expect(snoozeUntil('day', NOW)).toBe(new Date(NOW.getTime() + 86_400_000).toISOString());
    expect(snoozeUntil('week', NOW)).toBe(new Date(NOW.getTime() + 7 * 86_400_000).toISOString());
    expect(snoozeUntil('custom', NOW, '2026-12-20')).toBe(new Date(2026, 11, 20, 9).toISOString());
    for (const bad of [undefined, '', 'soon', '2026-12-17', '2026-12-16', '2026-02-31', '2028-01-01', '2026-13-01']) expect(snoozeUntil('custom', NOW, bad), String(bad)).toBeNull();
  });
});

describe('settings', () => {
  it('sends only what changed, and describes a draft the Hub would refuse', () => {
    expect(settingsPatch(SETTINGS, { ...SETTINGS })).toBeNull();
    expect(settingsPatch(SETTINGS, { ...SETTINGS, staleDays: 90, cardsEnabled: false })).toEqual({ staleDays: 90, cardsEnabled: false });
    expect(settingsProblem(SETTINGS)).toBe('');
    expect(settingsProblem({ ...SETTINGS, linkedCap: 51 })).toContain('0 to 50');
    expect(settingsProblem({ ...SETTINGS, staleCap: 1.5 })).toContain('whole number');
    expect(settingsProblem({ ...SETTINGS, staleDays: 6 })).toContain('7 to 3650');
  });
});

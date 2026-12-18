import { describe, expect, it } from 'vitest';
import {
  RESURFACE_CAP_MAX, RESURFACE_DISMISS_DAYS, RESURFACE_RULES, RESURFACE_SETTING_NAMES, RESURFACE_STALE_DAYS, applyResurfaceAction, applyResurfacePatch, decodeResurfaceSettings, defaultResurfaceSettings,
  encodeResurfaceSettings, isResurfaceEmpty, parseResurface, resurfaceEqual, resurfaceMerge, resurfaceSuppression,
} from './model.js';
import type { ResurfaceAttr } from './model.js';
import { NOW, daysAgo, seeded } from './resurface-testing.js';
import { mergeItemMeta } from '../merge.js';
import type { ItemMeta } from '../item.js';

const T1 = '2026-12-01T10:00:00.000Z';
const T2 = '2026-12-05T10:00:00.000Z';

describe('parseResurface', () => {
  it('keeps the three known keys with valid instants and canonicalizes them', () => {
    expect(parseResurface({ dismissedAt: '2026-12-01T10:00:00Z', snoozedUntil: '2026-12-02T10:00:00.5Z', never: true })).toEqual({ dismissedAt: '2026-12-01T10:00:00.000Z', snoozedUntil: '2026-12-02T10:00:00.500Z', never: true });
  });

  it('drops hostile and mistyped input, __proto__ included', () => {
    const hostile = JSON.parse('{"__proto__":{"never":true},"dismissedAt":"yesterday","snoozedUntil":5,"never":"true","extra":1}') as unknown;
    expect(parseResurface(hostile)).toEqual({});
    expect(parseResurface(null)).toEqual({});
    expect(parseResurface([1])).toEqual({});
    expect(parseResurface('x')).toEqual({});
    expect(({} as { never?: unknown }).never).toBeUndefined();
  });

  it('is empty only when nothing is set', () => {
    expect(isResurfaceEmpty({})).toBe(true);
    expect(isResurfaceEmpty(undefined)).toBe(true);
    expect(isResurfaceEmpty({ never: true })).toBe(false);
  });
});

describe('resurfaceMerge', () => {
  const POOL: ResurfaceAttr[] = [{}, { dismissedAt: T1 }, { dismissedAt: T2 }, { snoozedUntil: T1 }, { snoozedUntil: T2 }, { never: true }, { dismissedAt: T1, snoozedUntil: T2, never: true }];

  it('is commutative, associative and idempotent over every combination', () => {
    for (const a of POOL) {
      expect(resurfaceEqual(resurfaceMerge(a, a), a)).toBe(true);
      for (const b of POOL) {
        expect(resurfaceMerge(a, b)).toEqual(resurfaceMerge(b, a));
        for (const c of POOL) expect(resurfaceMerge(resurfaceMerge(a, b), c)).toEqual(resurfaceMerge(a, resurfaceMerge(b, c)));
      }
    }
  });

  it('takes the later instants and ORs never', () => {
    expect(resurfaceMerge({ dismissedAt: T1, snoozedUntil: T2 }, { dismissedAt: T2, never: true })).toEqual({ dismissedAt: T2, snoozedUntil: T2, never: true });
  });

  it('holds for seeded random attributes', () => {
    const random = seeded(7);
    const make = (): ResurfaceAttr => parseResurface({
      ...(random() < 0.5 ? { dismissedAt: new Date(Date.parse(T1) + Math.floor(random() * 1e9)).toISOString() } : {}),
      ...(random() < 0.5 ? { snoozedUntil: new Date(Date.parse(T1) + Math.floor(random() * 1e9)).toISOString() } : {}),
      ...(random() < 0.3 ? { never: true } : {}),
    });
    for (let i = 0; i < 300; i += 1) {
      const a = make(); const b = make(); const c = make();
      expect(resurfaceMerge(a, b)).toEqual(resurfaceMerge(b, a));
      expect(resurfaceMerge(resurfaceMerge(a, b), c)).toEqual(resurfaceMerge(a, resurfaceMerge(b, c)));
    }
  });

  it('rides mergeItemMeta without a clock: the same result in both orders, and a side that never heard of it keeps it', () => {
    const base: ItemMeta = { type: 'note', title: 'T', pinned: false, archived: false, needsReview: false, trashedAt: null, collectionIds: [], tags: [] };
    const side = (resurface: ResurfaceAttr | undefined, updatedAt: string, deviceId: string) => ({ meta: { ...base, ...(resurface === undefined ? {} : { resurface }) }, updatedAt, deviceId });
    for (const a of POOL) {
      for (const b of POOL) {
        const left = mergeItemMeta(base, side(a, T1, 'a'), side(b, T2, 'b'));
        const right = mergeItemMeta(base, side(b, T2, 'b'), side(a, T1, 'a'));
        if (left.kind !== 'merged' || right.kind !== 'merged') throw new Error('expected merged');
        expect(left.meta.resurface ?? {}).toEqual(right.meta.resurface ?? {});
        expect(left.meta.resurface ?? {}).toEqual(resurfaceMerge(a, b));
      }
    }
    const kept = mergeItemMeta(base, side({ never: true }, T1, 'a'), side(undefined, T2, 'b'));
    expect(kept.kind === 'merged' && kept.meta.resurface).toEqual({ never: true });
  });
});

describe('resurfaceSuppression and windows', () => {
  it('never hides for good', () => expect(resurfaceSuppression({ never: true }, NOW)).toBe('never'));

  it('a snooze hides until its instant and not a millisecond after', () => {
    const until = '2026-12-18T15:00:00.000Z';
    expect(resurfaceSuppression({ snoozedUntil: until }, NOW)).toBe('snoozed');
    expect(resurfaceSuppression({ snoozedUntil: until }, '2026-12-18T14:59:59.999Z')).toBe('snoozed');
    expect(resurfaceSuppression({ snoozedUntil: until }, until)).toBeNull();
  });

  it('a dismissal hides for RESURFACE_DISMISS_DAYS', () => {
    expect(resurfaceSuppression({ dismissedAt: daysAgo(1) }, NOW)).toBe('dismissed');
    expect(resurfaceSuppression({ dismissedAt: daysAgo(RESURFACE_DISMISS_DAYS - 1) }, NOW)).toBe('dismissed');
    expect(resurfaceSuppression({ dismissedAt: daysAgo(RESURFACE_DISMISS_DAYS) }, NOW)).toBeNull();
  });

  it('never beats a snooze beats a dismissal', () => {
    expect(resurfaceSuppression({ never: true, snoozedUntil: '2027-01-01T00:00:00.000Z', dismissedAt: daysAgo(1) }, NOW)).toBe('never');
    expect(resurfaceSuppression({ snoozedUntil: '2027-01-01T00:00:00.000Z', dismissedAt: daysAgo(1) }, NOW)).toBe('snoozed');
  });
});

describe('applyResurfaceAction', () => {
  it('dismiss stamps now and replaces a snooze; never survives it', () => {
    expect(applyResurfaceAction({ snoozedUntil: '2027-01-01T00:00:00.000Z' }, { action: 'dismiss' }, NOW)).toEqual({ ok: true, attr: { dismissedAt: NOW } });
    expect(applyResurfaceAction({ never: true }, { action: 'dismiss' }, NOW)).toEqual({ ok: true, attr: { dismissedAt: NOW, never: true } });
  });

  it('snooze needs a future instant within a year and replaces a dismissal', () => {
    expect(applyResurfaceAction({ dismissedAt: T1 }, { action: 'snooze', until: '2026-12-24T15:00:00Z' }, NOW)).toEqual({ ok: true, attr: { snoozedUntil: '2026-12-24T15:00:00.000Z' } });
    for (const until of [undefined, 'soon', NOW, daysAgo(1), '2028-12-17T15:00:00.000Z']) expect(applyResurfaceAction({}, { action: 'snooze', until }, NOW)).toEqual({ ok: false, error: 'invalid-until' });
  });

  it('never keeps the other fields and adds the flag', () => {
    expect(applyResurfaceAction({ dismissedAt: T1 }, { action: 'never' }, NOW)).toEqual({ ok: true, attr: { dismissedAt: T1, never: true } });
  });
});

describe('settings', () => {
  it('defaults: every rule on with its cap, 30 stale days', () => {
    const settings = defaultResurfaceSettings();
    expect(settings.staleDays).toBe(30);
    for (const rule of RESURFACE_RULES) expect(settings.rules[rule].enabled).toBe(true);
  });

  it('decodes totally: out-of-range, mistyped and unknown values read as defaults', () => {
    const decoded = decodeResurfaceSettings({ staleDays: 3, remindersCap: 51, cardsCap: -1, linkedEnabled: 'yes', staleEnabled: false, onThisDayCap: 7, bogus: 1 });
    expect(decoded.staleDays).toBe(30);
    expect(decoded.rules.reminders.cap).toBe(10);
    expect(decoded.rules.cards.cap).toBe(10);
    expect(decoded.rules.linked.enabled).toBe(true);
    expect(decoded.rules.stale.enabled).toBe(false);
    expect(decoded.rules['on-this-day'].cap).toBe(7);
    expect(decodeResurfaceSettings(null)).toEqual(defaultResurfaceSettings());
  });

  it('round-trips through the flat form and names every setting once', () => {
    const settings = decodeResurfaceSettings({ staleDays: 90, cardsCap: 0, onThisDayEnabled: false });
    expect(decodeResurfaceSettings(encodeResurfaceSettings(settings))).toEqual(settings);
    expect(Object.keys(encodeResurfaceSettings(settings)).sort()).toEqual([...RESURFACE_SETTING_NAMES].sort());
    expect(new Set(RESURFACE_SETTING_NAMES).size).toBe(RESURFACE_SETTING_NAMES.length);
  });

  it('a patch is all or nothing and strict', () => {
    const current = defaultResurfaceSettings();
    const ok = applyResurfacePatch(current, { staleDays: 60, linkedEnabled: false, remindersCap: 0 });
    expect(ok.ok && ok.settings.staleDays).toBe(60);
    expect(ok.ok && ok.settings.rules.linked.enabled).toBe(false);
    expect(ok.ok && ok.changed).toEqual(['staleDays', 'linkedEnabled', 'remindersCap']);
    expect(applyResurfacePatch(current, { staleDays: 60, cardsCap: RESURFACE_CAP_MAX + 1 })).toEqual({ ok: false, error: 'invalid-value' });
    expect(applyResurfacePatch(current, { staleDays: RESURFACE_STALE_DAYS.min - 1 })).toEqual({ ok: false, error: 'invalid-value' });
    expect(applyResurfacePatch(current, { staleDays: 30.5 })).toEqual({ ok: false, error: 'invalid-value' });
    expect(applyResurfacePatch(current, { nope: 1 })).toEqual({ ok: false, error: 'unknown-setting' });
    expect(applyResurfacePatch(current, {})).toEqual({ ok: false, error: 'empty' });
    expect(applyResurfacePatch(current, [])).toEqual({ ok: false, error: 'not-object' });
  });
});

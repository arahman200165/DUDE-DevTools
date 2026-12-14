import { describe, expect, it } from 'vitest';
import { findSettingDefinition } from './core-setting-definitions.js';
import { resolveKvScope } from './kv-scope.js';
import {
  SRS_NEW_PER_DAY_KEY, SRS_REVIEWS_PER_DAY_KEY, SRS_SETTINGS_NAMESPACE, decodeNewPerDay, decodeReviewsPerDay, strictNewPerDay, strictReviewsPerDay,
} from './srs-settings.js';

describe('SaveSphere flashcard settings (PD-250)', () => {
  it('both keys are core, environment-scoped keys with the documented defaults', () => {
    for (const [name, defaultValue] of [[SRS_NEW_PER_DAY_KEY, 20], [SRS_REVIEWS_PER_DAY_KEY, 200]] as const) {
      expect(findSettingDefinition(SRS_SETTINGS_NAMESPACE, name)).toMatchObject({ scope: 'environment', defaultValue, owner: 'core', storage: 'kv', key: `${SRS_SETTINGS_NAMESPACE}:${name}` });
      expect(resolveKvScope(SRS_SETTINGS_NAMESPACE, name, 'local')).toBe('environment');
    }
  });

  it('the decoders accept only whole numbers in range and fall back to the default', () => {
    expect([decodeNewPerDay(0), decodeNewPerDay(35), decodeNewPerDay(1000)]).toEqual([0, 35, 1000]);
    expect([-1, 1001, 1.5, '5', null, NaN, Infinity].map(decodeNewPerDay)).toEqual(Array(7).fill(20));
    expect([decodeReviewsPerDay(0), decodeReviewsPerDay(9999)]).toEqual([0, 9999]);
    expect([-1, 10_000, 2.5, '5', undefined].map(decodeReviewsPerDay)).toEqual(Array(5).fill(200));
    expect([strictNewPerDay(5), strictNewPerDay(1001), strictReviewsPerDay(9999), strictReviewsPerDay('1')]).toEqual([5, null, 9999, null]);
  });
});

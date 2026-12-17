import { describe, expect, it } from 'vitest';
import { findSettingDefinition } from './core-setting-definitions.js';
import {
  RECOGNITION_CLOUD_PAGE_CAP_MAX, RECOGNITION_CLOUD_PROVIDERS, RECOGNITION_CLOUD_PROVIDER_KEY, RECOGNITION_CLOUD_PAGE_CAP_KEY, RECOGNITION_CONFIDENCE_THRESHOLD_DEFAULT, RECOGNITION_CONFIDENCE_THRESHOLD_KEY,
  RECOGNITION_LANGUAGE_KEY, RECOGNITION_SETTINGS_NAMESPACE, decodeRecognitionCloudPageCap, decodeRecognitionCloudProvider, decodeRecognitionConfidenceThreshold, decodeRecognitionLanguage,
} from './recognition-settings.js';
import { resolveKvScope } from './kv-scope.js';

describe('SaveSphere recognition settings (PD-229, PD-235)', () => {
  it('every key is a core, environment-scoped key with the documented default', () => {
    const expected: Array<[string, unknown]> = [[RECOGNITION_LANGUAGE_KEY, 'en'], [RECOGNITION_CONFIDENCE_THRESHOLD_KEY, 0.6], [RECOGNITION_CLOUD_PROVIDER_KEY, 'none'], [RECOGNITION_CLOUD_PAGE_CAP_KEY, 0]];
    for (const [name, defaultValue] of expected) {
      expect(findSettingDefinition(RECOGNITION_SETTINGS_NAMESPACE, name)).toMatchObject({ scope: 'environment', defaultValue, owner: 'core', storage: 'kv', key: `savesphere.recognition:${name}` });
      expect(resolveKvScope(RECOGNITION_SETTINGS_NAMESPACE, name, 'local')).toBe('environment');
    }
  });

  it('the decoders accept only valid stored values and fall back to the safe default', () => {
    expect(decodeRecognitionLanguage('en')).toBe('en');
    expect([null, 'fr', 1, undefined].map(decodeRecognitionLanguage)).toEqual(['en', 'en', 'en', 'en']);
    expect(decodeRecognitionConfidenceThreshold(0.75)).toBe(0.75);
    expect(decodeRecognitionConfidenceThreshold(0.123456)).toBe(0.12);
    expect([0, 1, NaN, Infinity, '0.5', null, -1].map(decodeRecognitionConfidenceThreshold)).toEqual(Array(7).fill(RECOGNITION_CONFIDENCE_THRESHOLD_DEFAULT));
    expect(decodeRecognitionCloudPageCap(250)).toBe(250);
    expect([-1, 1.5, RECOGNITION_CLOUD_PAGE_CAP_MAX + 1, '10', null].map(decodeRecognitionCloudPageCap)).toEqual([0, 0, 0, 0, 0]);
  });

  it('the cloud provider is none whatever is stored: the slot is built empty', () => {
    expect([...RECOGNITION_CLOUD_PROVIDERS]).toEqual(['none', 'broker']);
    expect(['none', 'broker', 'openai', 'google', null, 7].map(decodeRecognitionCloudProvider)).toEqual(['none', 'broker', 'none', 'none', 'none', 'none']);
  });
});

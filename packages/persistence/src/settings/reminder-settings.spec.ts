import { describe, expect, it } from 'vitest';
import { findSettingDefinition } from './core-setting-definitions.js';
import { resolveKvScope } from './kv-scope.js';
import {
  OWNER_TIME_ZONE_KEY, OWNER_TIME_ZONE_NAMESPACE, REMINDER_DEFAULT_OFFSETS_KEY, REMINDER_QUIET_HOURS_KEY, REMINDER_SETTINGS_NAMESPACE, decodeOwnerTimeZone, decodeQuietHours, decodeReminderOffsets,
  strictQuietHours, strictReminderOffsets,
} from './reminder-settings.js';

describe('SaveSphere reminder settings (PD-248)', () => {
  it('every key is a core, environment-scoped key with the documented default', () => {
    const expected: Array<[string, string, unknown]> = [
      [REMINDER_SETTINGS_NAMESPACE, REMINDER_DEFAULT_OFFSETS_KEY, [0]], [REMINDER_SETTINGS_NAMESPACE, REMINDER_QUIET_HOURS_KEY, null], [OWNER_TIME_ZONE_NAMESPACE, OWNER_TIME_ZONE_KEY, 'UTC'],
    ];
    for (const [namespace, name, defaultValue] of expected) {
      expect(findSettingDefinition(namespace, name)).toMatchObject({ scope: 'environment', defaultValue, owner: 'core', storage: 'kv', key: `${namespace}:${name}` });
      expect(resolveKvScope(namespace, name, 'local')).toBe('environment');
    }
  });

  it('the decoders accept only valid stored values and fall back to the safe default', () => {
    expect(decodeReminderOffsets([60, 0, 1440])).toEqual([0, 60, 1440]);
    expect([[1, 1], [-1], [1.5], ['5'], null, 'x', Array.from({ length: 11 }, (_, i) => i), [525_601]].map(decodeReminderOffsets)).toEqual(Array(8).fill([0]));
    expect(strictReminderOffsets([])).toEqual([]);
    expect(decodeQuietHours({ start: '22:00', end: '07:00', tz: 'Europe/Paris' })).toEqual({ start: '22:00', end: '07:00', tz: 'Europe/Paris' });
    expect([null, {}, { start: '24:00', end: '07:00', tz: 'UTC' }, { start: '22:00', end: '07:00', tz: 'Mars/Base' }, 'x'].map(decodeQuietHours)).toEqual(Array(5).fill(null));
    expect(strictQuietHours({ start: '22:00', end: '7:00', tz: 'UTC' })).toBeNull();
    expect(decodeOwnerTimeZone('America/New_York')).toBe('America/New_York');
    expect(['Mars/Base', '', 3, null].map(decodeOwnerTimeZone)).toEqual(['UTC', 'UTC', 'UTC', 'UTC']);
  });
});

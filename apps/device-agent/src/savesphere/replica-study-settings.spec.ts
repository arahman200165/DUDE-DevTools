import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { rememberSettings, rememberedCardLimits, rememberedReminderSettings } from './replica-study-settings.js';

describe('remembered study settings', () => {
  it('reads the defaults until something is remembered, and never a bad value', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;');
    expect(rememberedReminderSettings(db)).toBeNull();
    const defaults = rememberedCardLimits(db);
    rememberSettings(db, 'cards', { newPerDay: 5, reviewsPerDay: -1 });
    expect(rememberedCardLimits(db)).toEqual({ newPerDay: 5, reviewsPerDay: defaults.reviewsPerDay });
    rememberSettings(db, 'reminders', { defaultOffsetsMinutes: [60], quietHours: null, ownerTimeZone: 'Europe/London' });
    expect(rememberedReminderSettings(db)).toEqual({ defaultOffsetsMinutes: [60], ownerTz: 'Europe/London' });
    db.close();
  });
});

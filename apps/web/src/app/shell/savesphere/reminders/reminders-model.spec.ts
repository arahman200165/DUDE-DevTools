import { describe, expect, it } from 'vitest';
import {
  DEFAULT_QUIET, OFFSET_CHOICES, REMINDER_LIMIT_PER_ITEM, detectZoneChange, formFromSettings, formatOffset, inputsOfInstant, laterToday, nextWeek, offsetOfId, pickedInstant, reminderPresets, sameForm,
  settingsProblem, snoozeChoices, snoozeUntil, toReminderView, toPortableReminder, toggleOffset, tomorrowMorning, updateFromForm, zoneDiffers,
} from './reminders-model';
import { reminder, SETTINGS } from './testing/reminders-fixtures';

const NY = 'America/New_York';
/** Friday 2026-12-11, noon in New York. */
const NOW = '2026-12-11T17:00:00.000Z';

describe('reminder presets', () => {
  it('later today is three hours on, rounded up to the hour of the owner clock', () => {
    expect(laterToday(NOW, NY)).toBe('2026-12-11T20:00:00.000Z');
    // 12:20 local: 15:20 rounds up to 16:00 local.
    expect(laterToday('2026-12-11T17:20:00.000Z', NY)).toBe('2026-12-11T21:00:00.000Z');
  });

  it('later today does not apply in the evening, when three hours later is tomorrow', () => {
    expect(laterToday('2026-12-12T01:00:00.000Z', NY)).toBe('2026-12-12T04:00:00.000Z');
    expect(laterToday('2026-12-12T02:30:00.000Z', NY)).toBeNull();
    expect(reminderPresets('2026-12-12T03:00:00.000Z', NY).map((preset) => preset.at === null)).toEqual([true, false, false]);
  });

  it('tomorrow morning and next week are 09:00 of the owner zone, the second on the coming Monday', () => {
    expect(tomorrowMorning(NOW, NY)).toBe('2026-12-12T14:00:00.000Z');
    expect(nextWeek(NOW, NY)).toBe('2026-12-14T14:00:00.000Z');
    // On a Monday the next week is the following Monday, never today.
    expect(nextWeek('2026-12-14T17:00:00.000Z', NY)).toBe('2026-12-21T14:00:00.000Z');
    // On a Sunday it is tomorrow.
    expect(nextWeek('2026-12-13T17:00:00.000Z', NY)).toBe('2026-12-14T14:00:00.000Z');
  });

  it('reads 09:00 in the zone the owner is in, across a DST change', () => {
    // Saturday 2027-03-13 noon in New York; the next morning is the spring-forward day: 09:00 EDT is 13:00Z.
    expect(tomorrowMorning('2027-03-13T17:00:00.000Z', NY)).toBe('2027-03-14T13:00:00.000Z');
    expect(tomorrowMorning(NOW, 'Asia/Kolkata')).toBe('2026-12-12T03:30:00.000Z');
  });

  it('lists the three presets in order with their labels', () => {
    expect(reminderPresets(NOW, NY).map((preset) => [preset.id, preset.label])).toEqual([
      ['later-today', 'Later today'], ['tomorrow-morning', 'Tomorrow morning'], ['next-week', 'Next week'],
    ]);
  });
});

describe('snooze math', () => {
  it('10 minutes and 1 hour are exact, tomorrow is 09:00 local', () => {
    expect(snoozeUntil('10-minutes', NOW, NY)).toBe('2026-12-11T17:10:00.000Z');
    expect(snoozeUntil('1-hour', NOW, NY)).toBe('2026-12-11T18:00:00.000Z');
    expect(snoozeUntil('tomorrow', NOW, NY)).toBe('2026-12-12T14:00:00.000Z');
  });

  it('a picked time is read in the owner zone and must be in the future', () => {
    expect(pickedInstant('2026-12-12', '10:30', NOW, NY)).toEqual({ at: '2026-12-12T15:30:00.000Z', error: null });
    expect(pickedInstant('2026-12-11', '11:00', NOW, NY)).toEqual({ at: null, error: 'Pick a time in the future.' });
    expect(pickedInstant('', '10:30', NOW, NY).error).toBe('Pick a date and a time.');
    expect(pickedInstant('2026-12-12', '', NOW, NY).error).toBe('Pick a date and a time.');
  });

  it('puts an instant back into the two inputs', () => {
    expect(inputsOfInstant('2026-12-12T15:30:00.000Z', NY)).toEqual({ date: '2026-12-12', time: '10:30' });
  });
});

describe('time-zone detection', () => {
  it('remembers the first zone, then reports a change once', () => {
    expect(detectZoneChange('Europe/Paris', '')).toBe('first-seen');
    expect(detectZoneChange('Europe/Paris', 'Europe/Paris')).toBe('same');
    expect(detectZoneChange('America/New_York', 'Europe/Paris')).toBe('changed');
  });

  it('offers rescheduling only when the browser zone differs from a stored real zone', () => {
    expect(zoneDiffers(NY, 'Europe/Paris')).toBe(true);
    expect(zoneDiffers(NY, NY)).toBe(false);
    expect(zoneDiffers(NY, null)).toBe(false);
    expect(zoneDiffers(NY, 'Not/AZone')).toBe(false);
  });
});

describe('a reminder as shown', () => {
  it('words the kind from the deterministic id and shows the snooze end for a snoozed one', () => {
    expect(offsetOfId('rem:abc:before:60')).toBe(60);
    expect(offsetOfId('rem:abc:due:0')).toBe(0);
    expect(offsetOfId('c1')).toBeNull();
    expect(formatOffset(0)).toBe('At the due time');
    expect(formatOffset(60)).toBe('1 hour before the due time');
    expect(formatOffset(2880)).toBe('2 days before the due time');
    expect(formatOffset(10_080)).toBe('1 week before the due time');
    expect(formatOffset(15)).toBe('15 minutes before the due time');
    const derived = toReminderView(reminder('rem:abc:before:60', { kind: 'before', at: '2026-12-11T20:00:00.000Z' }), NOW, NY);
    expect(derived).toMatchObject({ kindLabel: '1 hour before the due time', custom: false, active: true, whenLabel: 'Today 3:00 PM' });
    const snoozed = toReminderView(reminder('c1', { state: 'snoozed', snoozedUntil: '2026-12-12T14:00:00.000Z' }), NOW, NY);
    expect(snoozed).toMatchObject({ custom: true, kindLabel: 'Reminder', stateLabel: 'Snoozed', whenLabel: 'Tomorrow 9:00 AM', active: true });
    expect(toReminderView(reminder('c2', { state: 'dismissed' }), NOW, NY).active).toBe(false);
  });

  it('hands the portable engine an absent snooze, not a null one', () => {
    expect(toPortableReminder(reminder('c1'))).not.toHaveProperty('snoozedUntil');
    expect(toPortableReminder(reminder('c1', { state: 'snoozed', snoozedUntil: NOW }))).toHaveProperty('snoozedUntil', NOW);
  });
});

describe('the settings form', () => {
  it('round-trips the Hub settings and builds the update with quiet hours in the owner zone', () => {
    const form = formFromSettings({ ...SETTINGS, defaultOffsetsMinutes: [60, 0], quietHours: { start: '23:00', end: '06:30', tz: NY } });
    expect(form).toEqual({ offsets: [0, 60], quietEnabled: true, quietStart: '23:00', quietEnd: '06:30', timeZone: NY });
    expect(updateFromForm(form)).toEqual({ defaultOffsetsMinutes: [0, 60], ownerTimeZone: NY, quietHours: { start: '23:00', end: '06:30', tz: NY } });
    const off = formFromSettings(SETTINGS);
    expect(off).toMatchObject({ quietEnabled: false, quietStart: DEFAULT_QUIET.start, quietEnd: DEFAULT_QUIET.end });
    expect(updateFromForm(off).quietHours).toBeNull();
    expect(sameForm(form, formFromSettings({ ...SETTINGS, defaultOffsetsMinutes: [0, 60], quietHours: { start: '23:00', end: '06:30', tz: NY } }))).toBe(true);
    expect(sameForm(off, { ...off, quietStart: '01:00' })).toBe(true);
    expect(sameForm(off, { ...off, offsets: [0, 5] })).toBe(false);
  });

  it('toggles offsets in order and never past the per-item limit', () => {
    expect(toggleOffset([0], 60)).toEqual([0, 60]);
    expect(toggleOffset([0, 60], 0)).toEqual([60]);
    const full = OFFSET_CHOICES.map((choice) => choice.minutes).slice(0, REMINDER_LIMIT_PER_ITEM);
    expect(toggleOffset(full, 7)).toHaveLength(REMINDER_LIMIT_PER_ITEM);
  });

  it('refuses a bad zone, a bad or empty quiet window, with fixed sentences', () => {
    const ok = formFromSettings(SETTINGS);
    expect(settingsProblem(ok)).toBeNull();
    expect(settingsProblem({ ...ok, timeZone: 'Mars/Olympus' })).toContain('time zone');
    expect(settingsProblem({ ...ok, timeZone: '' })).toContain('time zone');
    expect(settingsProblem({ ...ok, quietEnabled: true, quietStart: '22:00', quietEnd: '22:00' })).toContain('same time');
    expect(settingsProblem({ ...ok, quietEnabled: true, quietStart: '', quietEnd: '07:00' })).toContain('times');
    // A window that passes midnight is fine.
    expect(settingsProblem({ ...ok, quietEnabled: true, quietStart: '22:00', quietEnd: '07:00' })).toBeNull();
  });
});

describe('the snooze default from the notification preferences (Milestone 1039)', () => {
  const NOW = '2026-12-11T17:00:00.000Z';
  it('moves only the first choice, in label and in instant, and falls back to 10 minutes for nonsense', () => {
    expect(snoozeChoices(25).map((c) => c.label)).toEqual(['25 minutes', '1 hour', 'Tomorrow']);
    expect(snoozeChoices(1)[0]!.label).toBe('1 minute');
    expect(snoozeChoices().map((c) => c.id)).toEqual(['10-minutes', '1-hour', 'tomorrow']);
    expect(snoozeUntil('10-minutes', NOW, 'UTC', 25)).toBe('2026-12-11T17:25:00.000Z');
    expect(snoozeUntil('10-minutes', NOW, 'UTC')).toBe('2026-12-11T17:10:00.000Z');
    expect(snoozeUntil('10-minutes', NOW, 'UTC', Number.NaN)).toBe('2026-12-11T17:10:00.000Z');
    expect(snoozeUntil('1-hour', NOW, 'UTC', 25)).toBe('2026-12-11T18:00:00.000Z');
    expect(snoozeChoices(0)[0]!.label).toBe('10 minutes');
  });
});

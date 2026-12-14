import { describe, expect, it } from 'vitest';
import { parseRecurrence, parseRecurrencePhrase, type RecurrenceRule } from '@dude-devtools/savesphere';
import {
  DEFAULT_RECURRENCE_DRAFT, RECURRENCE_ERROR_MESSAGES, draftFromRule, parseStored, ruleFromDraft, serializeDraft, summarizeRecurrence, summarizeStored, toggleWeekday, type RecurrenceDraft,
} from './recurrence-model';

const rule = (text: string): RecurrenceRule => {
  const parsed = parseRecurrence(text);
  if (!parsed.ok) throw new Error(`bad fixture ${text}`);
  return parsed.rule;
};

describe('recurrence editor model: rule string <-> draft', () => {
  const STRINGS = [
    'FREQ=DAILY',
    'FREQ=DAILY;INTERVAL=3;COUNT=5',
    'FREQ=WEEKLY;BYDAY=MO,WE;INTERVAL=2',
    'FREQ=WEEKLY;BYDAY=FR;UNTIL=20271231',
    'FREQ=MONTHLY;BYMONTHDAY=15',
    'FREQ=MONTHLY;BYDAY=-1FR',
    'FREQ=MONTHLY;BYDAY=2TU;COUNT=6',
    'FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=5',
    'FREQ=DAILY;INTERVAL=3;MODE=AFTER',
    'FREQ=MONTHLY;INTERVAL=2;COUNT=4;MODE=AFTER',
  ];

  it.each(STRINGS)('round-trips %s through a draft and back to the same string', (text) => {
    const draft = draftFromRule(rule(text));
    const out = serializeDraft(draft, null);
    expect(out.error).toBeNull();
    expect(out.value).toBe(text);
  });

  it('pins a day the rule does not name to the due date, like quick add does', () => {
    const weekly = serializeDraft({ ...DEFAULT_RECURRENCE_DRAFT, freq: 'weekly' }, '2026-12-18');
    expect(weekly.value).toBe('FREQ=WEEKLY;BYDAY=FR');
    const monthly = serializeDraft({ ...DEFAULT_RECURRENCE_DRAFT, freq: 'monthly', monthlyKind: 'day', dayOfMonth: 31 }, '2026-12-18');
    expect(monthly.value).toBe('FREQ=MONTHLY;BYMONTHDAY=31');
    const yearly = serializeDraft({ ...DEFAULT_RECURRENCE_DRAFT, freq: 'yearly' }, '2026-03-05');
    expect(yearly.value).toBe('FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=5');
    // Without a due the rule keeps no day and reads it from the due it is computed from.
    expect(serializeDraft({ ...DEFAULT_RECURRENCE_DRAFT, freq: 'weekly' }, null).value).toBe('FREQ=WEEKLY');
  });

  it('after completion drops weekdays and days of the month, which do not apply there', () => {
    const draft = { ...DEFAULT_RECURRENCE_DRAFT, freq: 'weekly' as const, weekdays: ['MO' as const], mode: 'after-completion' as const, interval: 2 };
    expect(serializeDraft(draft, '2026-12-18').value).toBe('FREQ=WEEKLY;INTERVAL=2;MODE=AFTER');
  });

  it('keeps the end choices exclusive: never, after N, on a date', () => {
    expect(serializeDraft({ ...DEFAULT_RECURRENCE_DRAFT, freq: 'daily', end: 'count', count: 4 }, null).value).toBe('FREQ=DAILY;COUNT=4');
    expect(serializeDraft({ ...DEFAULT_RECURRENCE_DRAFT, freq: 'daily', end: 'until', until: '2027-01-31' }, null).value).toBe('FREQ=DAILY;UNTIL=20270131');
    expect(serializeDraft({ ...DEFAULT_RECURRENCE_DRAFT, freq: 'daily', end: 'never', count: 4, until: '2027-01-31' }, null).value).toBe('FREQ=DAILY');
  });

  it('refuses an invalid draft with a fixed sentence and no value', () => {
    expect(serializeDraft({ ...DEFAULT_RECURRENCE_DRAFT, freq: 'daily', interval: 0 }, null)).toMatchObject({ value: null, error: RECURRENCE_ERROR_MESSAGES.interval });
    expect(serializeDraft({ ...DEFAULT_RECURRENCE_DRAFT, freq: 'daily', interval: 1000 }, null).value).toBeNull();
    expect(serializeDraft({ ...DEFAULT_RECURRENCE_DRAFT, freq: 'daily', interval: Number.NaN }, null).value).toBeNull();
    expect(serializeDraft({ ...DEFAULT_RECURRENCE_DRAFT, freq: 'daily', end: 'count', count: 0 }, null).error).toBe(RECURRENCE_ERROR_MESSAGES.count);
    expect(serializeDraft({ ...DEFAULT_RECURRENCE_DRAFT, freq: 'daily', end: 'until', until: '2027-02-30' }, null).error).toBe(RECURRENCE_ERROR_MESSAGES.until);
    expect(serializeDraft({ ...DEFAULT_RECURRENCE_DRAFT, freq: 'monthly', monthlyKind: 'day', dayOfMonth: 32 }, null).error).toBe(RECURRENCE_ERROR_MESSAGES.bymonthday);
  });

  it('toggles weekdays and keeps them in week order', () => {
    let draft: RecurrenceDraft = { ...DEFAULT_RECURRENCE_DRAFT, freq: 'weekly' };
    draft = toggleWeekday(toggleWeekday(toggleWeekday(draft, 'WE'), 'MO'), 'SU');
    expect(draft.weekdays).toEqual(['MO', 'WE', 'SU']);
    expect(toggleWeekday(draft, 'WE').weekdays).toEqual(['MO', 'SU']);
  });

  it('reads stored text without echoing it: nothing, a rule, or a fixed sentence', () => {
    expect(parseStored(null)).toEqual({ rule: null, error: null });
    expect(parseStored('  ')).toEqual({ rule: null, error: null });
    expect(parseStored('FREQ=DAILY').rule).toMatchObject({ freq: 'daily' });
    const bad = parseStored('FREQ=SOMETIMES;<script>');
    expect(bad.rule).toBeNull();
    expect(bad.error).not.toBeNull();
    expect(bad.error).not.toContain('script');
  });
});

describe('recurrence summary line', () => {
  it.each<[string, string]>([
    ['FREQ=DAILY', 'Every day'],
    ['FREQ=DAILY;INTERVAL=3', 'Every 3 days'],
    ['FREQ=WEEKLY;BYDAY=MO,WE;INTERVAL=2', 'Every 2 weeks on Mon, Wed'],
    ['FREQ=WEEKLY;BYDAY=MO', 'Every Monday'],
    ['FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', 'Every weekday'],
    ['FREQ=WEEKLY', 'Every week'],
    ['FREQ=MONTHLY;BYMONTHDAY=1', 'Every month on the 1st'],
    ['FREQ=MONTHLY;BYMONTHDAY=22', 'Every month on the 22nd'],
    ['FREQ=MONTHLY;BYMONTHDAY=11', 'Every month on the 11th'],
    ['FREQ=MONTHLY;BYDAY=-1FR', 'Every month on the last Friday'],
    ['FREQ=MONTHLY;BYDAY=2TU;INTERVAL=3', 'Every 3 months on the second Tuesday'],
    ['FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=5', 'Every year on Mar 5'],
    ['FREQ=DAILY;INTERVAL=3;MODE=AFTER', 'Every 3 days after completion'],
    ['FREQ=DAILY;COUNT=5', 'Every day, 5 times'],
    ['FREQ=DAILY;COUNT=1', 'Every day, once'],
    ['FREQ=WEEKLY;BYDAY=FR;UNTIL=20271231', 'Every Friday, until Dec 31, 2027'],
  ])('%s reads as "%s"', (text, expected) => {
    expect(summarizeRecurrence(rule(text))).toBe(expected);
  });

  it('summarizes the quick-add phrases and a stored string, and nothing for unreadable text', () => {
    expect(summarizeRecurrence(parseRecurrencePhrase('every last friday', '2026-12-25')!)).toBe('Every month on the last Friday');
    expect(summarizeRecurrence(parseRecurrencePhrase('every 3 days after completion')!)).toBe('Every 3 days after completion');
    expect(summarizeStored('FREQ=WEEKLY;BYDAY=MO,WE;INTERVAL=2')).toBe('Every 2 weeks on Mon, Wed');
    expect(summarizeStored('garbage')).toBeNull();
    expect(summarizeStored(null)).toBeNull();
  });

  it('builds the same rule from a draft as the phrase parser does', () => {
    const fromPhrase = parseRecurrencePhrase('every 2 weeks', '2026-12-11')!;
    expect(ruleFromDraft({ ...DEFAULT_RECURRENCE_DRAFT, freq: 'weekly', interval: 2 }, '2026-12-11')).toEqual(fromPhrase);
  });
});

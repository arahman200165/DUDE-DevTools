import { describe, expect, it } from 'vitest';
import type { TSchema } from 'typebox';
import { Value } from 'typebox/value';
import { HUB_AUDIT_EVENTS } from './audit.js';
import {
  HUB_SAVESPHERE_JOURNAL_ENTRIES_PATH, HUB_SAVESPHERE_JOURNAL_ON_THIS_DAY_PATH, HUB_SAVESPHERE_JOURNAL_OPEN_PATH, SAVESPHERE_JOURNAL_ENTRIES_RANGE_MAX_DAYS, SAVESPHERE_JOURNAL_ON_THIS_DAY_MAX_YEARS,
  SaveSphereJournalEntriesQuery, SaveSphereJournalEntriesResponse, SaveSphereJournalOnThisDayQuery, SaveSphereJournalOnThisDayResponse, SaveSphereJournalOpenRequest,
} from './savesphere-journal-routes.schema.js';

const ID = '01a271d9-5c00-754e-a388-0960b1170221';
const ok = (schema: TSchema, value: unknown): boolean => Value.Check(schema, value);

describe('SaveSphere journal routes contract (Milestone 1017)', () => {
  it('builds the paths, holds the limits and the closed audit event', () => {
    expect(HUB_SAVESPHERE_JOURNAL_OPEN_PATH).toBe('/api/v1/savesphere/journal/open');
    expect(HUB_SAVESPHERE_JOURNAL_ENTRIES_PATH).toBe('/api/v1/savesphere/journal/entries');
    expect(HUB_SAVESPHERE_JOURNAL_ON_THIS_DAY_PATH).toBe('/api/v1/savesphere/journal/on-this-day');
    expect([SAVESPHERE_JOURNAL_ENTRIES_RANGE_MAX_DAYS, SAVESPHERE_JOURNAL_ON_THIS_DAY_MAX_YEARS]).toEqual([400, 50]);
    expect(HUB_AUDIT_EVENTS).toContain('savesphere.journal-opened');
  });

  it('validates the open request: a period of day or week, a date shape, nothing else', () => {
    expect(ok(SaveSphereJournalOpenRequest, { period: 'day', localDate: '2026-12-14' })).toBe(true);
    expect(ok(SaveSphereJournalOpenRequest, { period: 'week', localDate: '2026-12-14' })).toBe(true);
    expect(ok(SaveSphereJournalOpenRequest, { period: 'month', localDate: '2026-12-14' })).toBe(false);
    expect(ok(SaveSphereJournalOpenRequest, { period: 'day', localDate: '2026-12-14T00:00:00Z' })).toBe(false);
    expect(ok(SaveSphereJournalOpenRequest, { period: 'day', localDate: '14/12/2026' })).toBe(false);
    expect(ok(SaveSphereJournalOpenRequest, { period: 'day', localDate: '2026-12-14', title: 'x' })).toBe(false);
    expect(ok(SaveSphereJournalOpenRequest, { period: 'day' })).toBe(false);
  });

  it('validates the entry lists and their queries, and refuses a title or content field', () => {
    expect(ok(SaveSphereJournalEntriesQuery, { from: '2026-12-01', to: '2026-12-31' })).toBe(true);
    expect(ok(SaveSphereJournalEntriesQuery, { from: '2026-12-01' })).toBe(false);
    expect(ok(SaveSphereJournalEntriesResponse, { entries: [{ id: ID, date: '2026-12-14', period: 'day' }] })).toBe(true);
    expect(ok(SaveSphereJournalEntriesResponse, { entries: [{ id: ID, date: '2026-12-14', period: 'day', title: 'Secret' }] })).toBe(false);
    expect(ok(SaveSphereJournalOnThisDayQuery, { today: '2026-12-14', maxYears: '5' })).toBe(true);
    expect(ok(SaveSphereJournalOnThisDayQuery, { today: '2026-12-14', maxYears: '500' })).toBe(false);
    expect(ok(SaveSphereJournalOnThisDayResponse, { entries: [{ id: ID, date: '2025-12-14', yearsAgo: 1 }] })).toBe(true);
    expect(ok(SaveSphereJournalOnThisDayResponse, { entries: [{ id: ID, date: '2026-12-14', yearsAgo: 0 }] })).toBe(false);
  });
});

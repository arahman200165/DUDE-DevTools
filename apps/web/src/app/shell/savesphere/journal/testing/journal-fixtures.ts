import { vi } from 'vitest';
import type { SaveSphereJournalEntry, SaveSphereJournalOnThisDayEntry, SaveSphereJournalOpenResponse } from '@dude-devtools/contracts/hub';
import type { JournalPeriod } from '@dude-devtools/savesphere';
import { journalKeyDate, journalTitle } from '@dude-devtools/savesphere';
import { item } from '../../../../core/savesphere/testing/fake-savesphere-port';
import type { SaveSphereJournalPort } from '../journal.port';
import type { JournalEnvironment, JournalTemplateApplier } from '../journal.token';

/** Monday 2026-12-14 noon in New York. */
export const AT = '2026-12-14T17:00:00.000Z';
export const TEMPLATE = '# {{weekday}} {{date}}\n\n## Notes\n';

export const fixedEnvironment = (overrides: Partial<JournalEnvironment> = {}): JournalEnvironment => ({ now: () => new Date(AT), timeZone: 'America/New_York', online: () => true, ...overrides });

export const openResponse = (period: JournalPeriod, date: string, overrides: Partial<SaveSphereJournalOpenResponse> = {}): SaveSphereJournalOpenResponse => {
  const key = journalKeyDate(period, date);
  return { item: item(`entry-${period}-${key}`, { type: 'journal', title: journalTitle(period, key) }), period, localDate: key, created: false, restored: false, template: TEMPLATE, ...overrides };
};

/** A scriptable `SaveSphereJournalPort`: opens any entry (the same item for the same key, as the Hub's deterministic id does), no other entries and no earlier years. */
export function createFakeJournalPort(overrides: Partial<Record<keyof SaveSphereJournalPort, unknown>> = {}) {
  const defaults = {
    kind: 'hub-web' as const,
    available: true,
    open: vi.fn(async (period: JournalPeriod, date: string) => openResponse(period, date)),
    entries: vi.fn(async (_from: string, _to: string) => [] as readonly SaveSphereJournalEntry[]),
    onThisDay: vi.fn(async (_today: string, _maxYears?: number) => [] as readonly SaveSphereJournalOnThisDayEntry[]),
  };
  return { ...defaults, ...overrides } as unknown as typeof defaults satisfies SaveSphereJournalPort;
}

export const fakeApplier = (result: Awaited<ReturnType<JournalTemplateApplier['apply']>> = 'applied') => ({ apply: vi.fn(async (_itemId: string, _markdown: string) => result) });


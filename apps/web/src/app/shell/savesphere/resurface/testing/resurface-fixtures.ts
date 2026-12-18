import { vi } from 'vitest';
import type { SaveSphereResurfaceResponse, SaveSphereResurfaceSettings } from '@dude-devtools/contracts/hub';
import type { SaveSphereResurfacePort } from '../resurface.port';

export const ID_A = '0198f8a0-0000-7000-8000-00000000000a';
export const ID_B = '0198f8a0-0000-7000-8000-00000000000b';
export const ID_C = '0198f8a0-0000-7000-8000-00000000000c';

type Candidate = SaveSphereResurfaceResponse['candidates'][number];
export const candidate = (itemId: string, rule: Candidate['rule'], title: string, reason = 'Not changed in 45 days', rank = 1): Candidate => ({ itemId, title, type: 'note', rule, reason, rank });

const zero = { matched: 0, shown: 0, cut: 0 };
export const response = (candidates: Candidate[], extra: Partial<SaveSphereResurfaceResponse> = {}): SaveSphereResurfaceResponse => ({
  mode: 'home', candidates, emptyReasons: candidates.length === 0 ? ['nothing-due'] : [],
  counts: { reminders: zero, cards: zero, linked: zero, 'on-this-day': zero, stale: zero }, rerank: 'off', timeZone: 'UTC', generatedAt: '2026-12-17T12:00:00.000Z', ...extra,
});

export const SETTINGS: SaveSphereResurfaceSettings = {
  remindersEnabled: true, remindersCap: 10, cardsEnabled: true, cardsCap: 10, linkedEnabled: true, linkedCap: 5, onThisDayEnabled: true, onThisDayCap: 5, staleEnabled: true, staleCap: 5, staleDays: 30,
};

/** A scriptable `SaveSphereResurfacePort`: a list of three items, writes that succeed, and the default settings. */
export function createFakeResurfacePort(overrides: Partial<Record<keyof SaveSphereResurfacePort, unknown>> = {}) {
  const defaults = {
    kind: 'hub-web' as const,
    available: true,
    list: vi.fn(async (mode: 'home' | 'review') => response([candidate(ID_A, 'reminders', 'Pay rent', 'Reminder due', 1), candidate(ID_B, 'stale', 'Old plan', 'Not changed in 60 days', 2), candidate(ID_C, 'stale', 'Older plan', 'Not changed in 90 days', 3)], { mode })),
    settings: vi.fn(async () => SETTINGS),
    updateSettings: vi.fn(async (patch: Partial<SaveSphereResurfaceSettings>) => ({ ...SETTINGS, ...patch })),
    act: vi.fn(async (itemId: string, _action: string, _until?: string) => ({ itemId, changed: true, resurface: { never: true as const } })),
    undo: vi.fn(async (itemId: string) => ({ itemId, changed: true, resurface: {} })),
  };
  return { ...defaults, ...overrides } as unknown as typeof defaults satisfies SaveSphereResurfacePort;
}

import { vi } from 'vitest';
import type { SaveSphereReminder, SaveSphereReminderSettings } from '@dude-devtools/contracts/hub';
import type { SaveSphereRemindersPort } from '../reminders.port';

export const AT = '2026-12-11T17:00:00.000Z';
export const ITEM = '0198f8a0-0000-7000-8000-000000000001';

export const reminder = (id: string, overrides: Partial<SaveSphereReminder> = {}): SaveSphereReminder => ({
  id, itemId: ITEM, kind: 'custom', at: '2026-12-12T14:00:00.000Z', state: 'pending', snoozedUntil: null, updatedAt: AT, ...overrides,
});

export const SETTINGS: SaveSphereReminderSettings = { defaultOffsetsMinutes: [0], quietHours: null, ownerTimeZone: 'America/New_York' };

/** A scriptable `SaveSphereRemindersPort`: one pending custom reminder on the item, writes that succeed, and settings in the same zone as the specs' browser. */
export function createFakeRemindersPort(overrides: Partial<Record<keyof SaveSphereRemindersPort, unknown>> = {}) {
  const defaults = {
    kind: 'hub-web' as const,
    available: true,
    forItem: vi.fn(async (_itemId: string) => [reminder('c1')] as readonly SaveSphereReminder[]),
    upTo: vi.fn(async (_to: string) => [] as readonly SaveSphereReminder[]),
    create: vi.fn(async (itemId: string, at: string) => reminder('c-new', { itemId, at })),
    update: vi.fn(async (id: string, body: { state?: SaveSphereReminder['state']; snoozedUntil?: string | null }) => reminder(id, { state: body.state ?? 'pending', snoozedUntil: body.snoozedUntil ?? null })),
    remove: vi.fn(async (_id: string) => undefined),
    reschedule: vi.fn(async (_body: unknown) => ({ tasks: 2, upserted: 1, removed: 0 })),
    settings: vi.fn(async () => SETTINGS),
    updateSettings: vi.fn(async (body: Partial<SaveSphereReminderSettings>) => ({ ...SETTINGS, ...body })),
    titles: vi.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, `Title of ${id.slice(-1)}`] as const))),
  };
  const port = { ...defaults, ...overrides } as unknown as typeof defaults;
  return port satisfies SaveSphereRemindersPort;
}

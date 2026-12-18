import { vi } from 'vitest';
import type { SaveSphereNotifyPreferences, SaveSphereNotifyTestRequest, SaveSphereNotifyTestResponse } from '@dude-devtools/contracts/hub';
import { buildNotificationPayload, defaultNotifyPreferences } from '@dude-devtools/savesphere';
import type { SaveSphereNotifyPort } from '../notify.port';

export const prefsWith = (patch: (prefs: SaveSphereNotifyPreferences) => void): SaveSphereNotifyPreferences => {
  const prefs = defaultNotifyPreferences() as SaveSphereNotifyPreferences;
  patch(prefs);
  return prefs;
};

/** A scriptable `SaveSphereNotifyPort`: the Hub's stored preferences (kept in a variable), writes that succeed, and a preview built by the same portable builder the Hub uses. */
export function createFakeNotifyPort(initial: SaveSphereNotifyPreferences = defaultNotifyPreferences() as SaveSphereNotifyPreferences, overrides: Partial<Record<keyof SaveSphereNotifyPort, unknown>> = {}) {
  let stored = initial;
  const defaults = {
    kind: 'hub-web' as const,
    available: true,
    preferences: vi.fn(async () => stored),
    updatePreferences: vi.fn(async (next: SaveSphereNotifyPreferences) => (stored = next)),
    test: vi.fn(async (request: SaveSphereNotifyTestRequest): Promise<SaveSphereNotifyTestResponse> => ({
      payload: buildNotificationPayload({ channel: request.channel, counts: { [request.kind ?? 'reminder']: request.count ?? 2 } })!, deliver: true, reason: 'ok', preview: true,
    })),
    permissionDenied: vi.fn(async (_request: unknown) => ({ recorded: true as const })),
  };
  return { ...defaults, ...overrides } as unknown as typeof defaults satisfies SaveSphereNotifyPort;
}

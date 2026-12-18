import { vi } from 'vitest';
import type { SaveSphereDigestAccount, SaveSphereDigestState } from '@dude-devtools/contracts/hub';
import { HubAdminError, type HubAdminPort } from '../../../../core/hub/hub-admin.port';

export const GMAIL_ID = '0190f2c0-0000-7000-8000-000000000001';
export const GRAPH_ID = '0190f2c0-0000-7000-8000-000000000002';
export const IMAP_ID = '0190f2c0-0000-7000-8000-000000000003';
export const GOOGLE_URL = 'https://accounts.google.test/o/oauth2/v2/auth?state=abc';
export const MS_URL = 'https://login.microsoftonline.test/common/oauth2/v2.0/authorize?state=abc';
export const PENDING = 'a'.repeat(32);

export const digestAccounts = (): SaveSphereDigestAccount[] => [
  { id: GMAIL_ID, provider: 'gmail', accountHint: 'a***@example.com', canSend: true, sendScopeGranted: false, reason: null },
  { id: GRAPH_ID, provider: 'microsoft', accountHint: 'b***@contoso.test', canSend: true, sendScopeGranted: true, reason: null },
  { id: IMAP_ID, provider: 'imap', accountHint: 'c***@mail.test', canSend: false, sendScopeGranted: false, reason: 'imap-cannot-send' },
];

export function digestState(patch: Partial<SaveSphereDigestState> = {}): SaveSphereDigestState {
  return {
    accounts: digestAccounts(),
    accountId: GRAPH_ID,
    schedule: { enabled: true, cadence: 'daily', time: '08:00', weekday: 1 },
    timeZone: 'Europe/London',
    hubUrlConfigured: true,
    lastSentAt: '2026-12-17T08:00:03.000Z',
    nextAt: '2026-12-18T08:00:00.000Z',
    lastOutcome: { at: '2026-12-17T08:00:03.000Z', outcome: 'sent', code: null },
    disabledReason: null,
    failures: 0,
    preview: { subject: 'Your DUDE-DevTools digest: 7 things need you', text: 'Reminders due: 3\nTasks due: 2\nFlashcards due: 1\nItems to review: 1\n\nOpen DUDE-DevTools: https://hub.example.test/savesphere' },
    ...patch,
  };
}

/** A `HubAdminPort` carrying only the digest members (and the two consent-status calls), as vi.fn; `over` replaces any of them. */
export function createFakeDigestAdmin(initial: SaveSphereDigestState = digestState(), over: Record<string, unknown> = {}) {
  let stored = initial;
  const admin = {
    saveSphereDigest: vi.fn(async () => stored),
    updateSaveSphereDigest: vi.fn(async (body: { enabled: boolean; cadence: 'daily' | 'weekly'; time: string; weekday: number; accountId: string | null }) => {
      stored = { ...stored, schedule: { enabled: body.enabled, cadence: body.cadence, time: body.time, weekday: body.weekday }, accountId: body.accountId };
      return stored;
    }),
    sendSaveSphereDigestTest: vi.fn(async (): Promise<{ sent: boolean; code: string | null; provider: 'gmail' | 'microsoft' | null }> => ({ sent: true, code: null, provider: 'microsoft' })),
    startSaveSphereDigestConsent: vi.fn(async (connectionId: string) => ({
      provider: connectionId === GRAPH_ID ? ('microsoft' as const) : ('gmail' as const), pendingId: PENDING, authorizationUrl: connectionId === GRAPH_ID ? MS_URL : GOOGLE_URL, redirectUri: 'https://hub.example.test/cb', expiresAt: '2099-01-01T00:00:00.000Z',
    })),
    revokeSaveSphereDigest: vi.fn(async (connectionId: string) => ({ revoked: true as const, providerRevoked: connectionId !== GRAPH_ID, provider: connectionId === GRAPH_ID ? ('microsoft' as const) : ('gmail' as const) })),
    gmailConsentStatus: vi.fn(async (_pendingId: string) => ({ state: 'waiting' as const, reason: null, connectionId: null }) as { state: string; reason: string | null; connectionId: string | null }),
    graphConsentStatus: vi.fn(async (_pendingId: string) => ({ state: 'waiting' as const, reason: null, connectionId: null }) as { state: string; reason: string | null; connectionId: string | null }),
    ...over,
  };
  return { admin: admin as unknown as HubAdminPort & typeof admin, grant: (id: string) => { stored = { ...stored, accounts: stored.accounts.map((a) => (a.id === id ? { ...a, sendScopeGranted: true } : a)) }; } };
}

export const refusal = (code: string): HubAdminError => new HubAdminError(code, 'The Hub said no.');

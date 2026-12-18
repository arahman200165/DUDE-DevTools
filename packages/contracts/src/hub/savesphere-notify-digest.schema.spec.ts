import { describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { HUB_AUDIT_EVENTS } from './audit.js';
import { SAVESPHERE_ERROR_REASONS } from './savesphere-notes.schema.js';
import { GMAIL_CONSENT_FAILURES } from './savesphere-gmail.schema.js';
import { GRAPH_CONSENT_FAILURES } from './savesphere-graph.schema.js';
import {
  DIGEST_FAILURE_CODES, GMAIL_SEND_SCOPE, GRAPH_MAIL_SEND_SCOPE, HUB_SAVESPHERE_NOTIFY_DIGEST_PATH, SaveSphereDigestConsentRequest, SaveSphereDigestRevokeRequest, SaveSphereDigestState, SaveSphereDigestTestResponse, SaveSphereDigestUpdate,
} from './savesphere-notify-digest.schema.js';

const update = { enabled: true, cadence: 'daily', time: '08:00', weekday: 1, accountId: 'g1' };

describe('SaveSphere email digest contract (Milestone 1041)', () => {
  it('closes the update: an exact schedule and an account, no unknown field, no bad time or weekday', () => {
    expect(Value.Check(SaveSphereDigestUpdate, update)).toBe(true);
    expect(Value.Check(SaveSphereDigestUpdate, { ...update, accountId: null })).toBe(true);
    expect(Value.Check(SaveSphereDigestUpdate, { ...update, to: 'someone@example.test' })).toBe(false);
    expect(Value.Check(SaveSphereDigestUpdate, { ...update, time: '8:00' })).toBe(false);
    expect(Value.Check(SaveSphereDigestUpdate, { ...update, weekday: 8 })).toBe(false);
    expect(Value.Check(SaveSphereDigestUpdate, { ...update, cadence: 'hourly' })).toBe(false);
  });

  it('has NO recipient field anywhere: the request shapes carry an id at most', () => {
    for (const schema of [SaveSphereDigestUpdate, SaveSphereDigestConsentRequest, SaveSphereDigestRevokeRequest]) {
      const names = Object.keys((schema as unknown as { properties: Record<string, unknown> }).properties);
      expect(names.filter((n) => /^(to|cc|bcc)$|recipient|address|email/i.test(n))).toEqual([]);
    }
    expect(Value.Check(SaveSphereDigestConsentRequest, { connectionId: 'g1', to: 'x@y.test' })).toBe(false);
    expect(Value.Check(SaveSphereDigestConsentRequest, {})).toBe(false);
  });

  it('the test response and the state carry closed codes only', () => {
    expect(Value.Check(SaveSphereDigestTestResponse, { sent: false, code: 'send-scope-missing', provider: 'gmail' })).toBe(true);
    expect(Value.Check(SaveSphereDigestTestResponse, { sent: false, code: 'some provider text', provider: null })).toBe(false);
    const state = {
      accounts: [], accountId: null, schedule: { enabled: false, cadence: 'daily', time: '08:00', weekday: 1 }, timeZone: 'UTC', hubUrlConfigured: true, lastSentAt: null, nextAt: null, lastOutcome: null, disabledReason: null, failures: 0,
      preview: { subject: 'S', text: 'T' },
    };
    expect(Value.Check(SaveSphereDigestState, state)).toBe(true);
    expect(Value.Check(SaveSphereDigestState, { ...state, lastOutcome: { at: '2026-12-01T00:00:00.000Z', outcome: 'failed', code: 'free text' } })).toBe(false);
    expect(Value.Check(SaveSphereDigestState, { ...state, disabledReason: 'because' })).toBe(false);
  });

  it('keeps the closed lists in step: audit events, consent failures, error reasons', () => {
    expect(HUB_AUDIT_EVENTS).toEqual(expect.arrayContaining(['savesphere.email-digest-sent', 'savesphere.mail-send-scope-granted', 'savesphere.mail-send-scope-revoked']));
    expect(GMAIL_CONSENT_FAILURES).toContain('account-mismatch');
    expect(GRAPH_CONSENT_FAILURES).toContain('account-mismatch');
    expect(SAVESPHERE_ERROR_REASONS).toEqual(expect.arrayContaining(['imap-cannot-send', 'no-hub-url', 'no-send-account', 'send-scope-missing']));
    expect(DIGEST_FAILURE_CODES).toContain('too-many-failures');
    expect(HUB_SAVESPHERE_NOTIFY_DIGEST_PATH).toBe('/api/v1/savesphere/notifications/digest');
  });

  it('names the send scopes exactly', () => {
    expect(GMAIL_SEND_SCOPE).toBe('https://www.googleapis.com/auth/gmail.send');
    expect(GRAPH_MAIL_SEND_SCOPE).toBe('Mail.Send');
  });
});

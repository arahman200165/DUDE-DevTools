import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import {
  HUB_AUDIT_EVENTS, SaveSphereDigestConsentStart, SaveSphereDigestRevokeResponse, SaveSphereDigestState, SaveSphereDigestTestResponse,
} from '@dude-devtools/contracts/hub';
import { STEP_UP_WINDOW_MS } from '../auth/sessions.js';
import { listAudit } from '../security/audit.js';
import { FAKE_SEND_ACCESS_TOKEN, FakeGoogle } from '../savesphere/mail/gmail/fake-google.js';
import { DigestSendError } from '../savesphere/mail/mail-send-access.js';
import type { MailSendAccess } from '../savesphere/mail/mail-send-access.js';
import { createDigestService } from '../savesphere/notify/digest/digest-service.js';
import { reasonOf, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * The email digest routes (32-SS5, Milestone 1041) against the real Hub over a real `savesphere.db`: credentials on every route (owner cookie; device token 403), step-up on the test send, the consent and the revoke,
 * the contract shapes with `no-store`, the closed refusals, and an audit trail of counts, ids and closed words only (never an address, a title or a token). The provider is a fake behind the connectors' send access.
 */
const ADDRESS = 'owner@example.test';
const SENTINEL = 'SENTINEL-DIGEST-ROUTE-55021';
const D = '/savesphere/notifications/digest';
let t: StructureHub;
let google: FakeGoogle;
const grants = new Set<string>();
const hub: { url: string | undefined } = { url: 'https://hub.example.test' };
const revoked: string[] = [];

beforeAll(async () => {
  google = new FakeGoogle();
  google.email = ADDRESS;
  const access: MailSendAccess = {
    hasSendGrant: (id) => grants.has(id),
    startConsent: (id) => ({ pendingId: `pending-${id}`.padEnd(32, '0'), authorizationUrl: `https://accounts.example.test/o/oauth2/auth?client=${id}`, redirectUri: 'https://hub.example.test/api/v1/savesphere/mail/google/callback', expiresAt: '2026-12-01T00:10:00.000Z' }),
    revoke: (id) => { grants.delete(id); revoked.push(id); return Promise.resolve({ providerRevoked: true }); },
    open: (id) => {
      if (!grants.has(id)) return Promise.reject(new DigestSendError('send-scope-missing'));
      return Promise.resolve({ provider: 'gmail' as const, address: ADDRESS, getToken: () => Promise.resolve(FAKE_SEND_ACCESS_TOKEN), apiBase: 'https://gmail.googleapis.com/gmail/v1/users/me', fetch: google.fetch });
    },
  };
  t = await startStructureHub({
    digest: ({ ctx, resurface, notify }) => createDigestService({
      ctx, resurface, notify, gmail: { send: access, list: () => ({ connections: [{ id: 'g1', accountHint: 'o***@example.test' }] }) }, imap: { list: () => ({ connections: [{ id: 'i1', usernameHint: 'o***@example.test' }] }) }, hubUrl: () => hub.url,
    }),
  });
});
afterAll(async () => { await t.close(); });

const audit = (event: string): Array<{ detail: Record<string, unknown> }> => listAudit(t.h.hub.hub.db, { limit: 500 }).filter((r) => r.event === event) as never;
const ON = { enabled: true, cadence: 'daily', time: '08:00', weekday: 1, accountId: 'g1' };

describe('credentials', () => {
  it('refuses anonymous (401), a cookie without CSRF (403) and a device token (403) on every route', async () => {
    const routes: Array<[string, string, unknown?]> = [
      ['GET', D], ['PUT', D, ON], ['POST', `${D}/test`, {}], ['POST', `${D}/consent`, { connectionId: 'g1' }], ['POST', `${D}/revoke`, { connectionId: 'g1' }],
    ];
    for (const [method, path, body] of routes) {
      const options = body === undefined ? {} : { body };
      expect((await t.h.call(method, path, { noOrigin: true, ...options })).status, `anonymous ${method} ${path}`).toBe(401);
      if (method !== 'GET') expect((await t.h.call(method, path, { cookie: t.owner.cookie, ...options })).status, `no csrf ${method} ${path}`).toBe(403);
      expect((await t.h.call(method, path, { bearer: t.device, noOrigin: true, ...options })).status, `device ${method} ${path}`).toBe(403);
    }
  });

  it('the audit events the routes write are in the closed list', () => {
    for (const event of ['savesphere.email-digest-sent', 'savesphere.mail-send-scope-granted', 'savesphere.mail-send-scope-revoked']) expect(HUB_AUDIT_EVENTS).toContain(event);
  });
});

describe('state and settings', () => {
  it('reads the state (no-store, the contract shape), with the IMAP account unable to send and no address anywhere', async () => {
    const res = await t.call('GET', D);
    expect(res.status).toBe(200);
    expect(res.raw.headers['cache-control']).toBe('no-store');
    expect(Value.Check(SaveSphereDigestState, res.json)).toBe(true);
    expect(res.json.accounts).toEqual([
      { id: 'g1', provider: 'gmail', accountHint: 'o***@example.test', canSend: true, sendScopeGranted: false, reason: null },
      { id: 'i1', provider: 'imap', accountHint: 'o***@example.test', canSend: false, sendScopeGranted: false, reason: 'imap-cannot-send' },
    ]);
    expect(res.json).toMatchObject({ accountId: null, hubUrlConfigured: true, nextAt: null, disabledReason: null });
    expect(res.json.preview.text).toContain('https://hub.example.test/app');
    expect(res.raw.body).not.toContain(ADDRESS);
  });

  it('refuses the turn-on without a send grant, for IMAP, for a bad time, with an unknown field, and without a Hub address; nothing changes', async () => {
    expect([(await t.call('PUT', D, ON)).status, reasonOf(await t.call('PUT', D, ON))]).toEqual([409, 'send-scope-missing']);
    expect(reasonOf(await t.call('PUT', D, { ...ON, accountId: 'i1' }))).toBe('imap-cannot-send');
    expect(reasonOf(await t.call('PUT', D, { ...ON, accountId: null }))).toBe('no-send-account');
    expect((await t.call('PUT', D, { ...ON, accountId: 'nope' })).status).toBe(404);
    expect((await t.call('PUT', D, { ...ON, time: '25:00' })).status).toBe(400);
    expect((await t.call('PUT', D, { ...ON, extra: 1 })).status).toBe(400);
    grants.add('g1');
    hub.url = undefined;
    expect(reasonOf(await t.call('PUT', D, ON))).toBe('no-hub-url');
    hub.url = 'https://hub.example.test';
    expect((await t.call('GET', D)).json.schedule.enabled).toBe(false);
    grants.delete('g1');
  });

  it('turns the digest on with a grant, keeps the schedule in the notification preferences and audits the change by name', async () => {
    grants.add('g1');
    const res = await t.call('PUT', D, ON);
    expect(res.status).toBe(200);
    expect(Value.Check(SaveSphereDigestState, res.json)).toBe(true);
    expect(res.json).toMatchObject({ accountId: 'g1', schedule: { enabled: true, cadence: 'daily', time: '08:00' }, disabledReason: null });
    expect(typeof res.json.nextAt).toBe('string');
    expect((await t.call('GET', '/savesphere/notifications/preferences')).json).toMatchObject({ digest: { enabled: true }, channels: { 'email-digest': { enabled: true } } });
    expect(audit('savesphere.settings-changed').some((r) => r.detail.setting === 'notify-digest')).toBe(true);
  });
});

describe('the test send, the consent and the revoke', () => {
  it('need a recent step-up and change nothing without one', async () => {
    t.h.clock.t += STEP_UP_WINDOW_MS + 1;
    const sentBefore = google.sent.length;
    for (const [path, body] of [[`${D}/test`, {}], [`${D}/consent`, { connectionId: 'g1' }], [`${D}/revoke`, { connectionId: 'g1' }]] as const) {
      const res = await t.call('POST', path, body);
      expect([res.status, res.json.error.code], path).toEqual([403, 'step-up-required']);
    }
    expect(google.sent.length).toBe(sentBefore);
    expect(revoked).toEqual([]);
    expect((await t.call('GET', D)).status).toBe(200);
    expect((await t.call('PUT', D, ON)).status).toBe(200);
    await t.h.signIn().then((signed) => { Object.assign(t.owner, signed); });
  });

  it('sends a test to the account itself, answers the contract shape and audits counts and ids only', async () => {
    const res = await t.call('POST', `${D}/test`, {});
    expect(res.status).toBe(200);
    expect(res.raw.headers['cache-control']).toBe('no-store');
    expect(Value.Check(SaveSphereDigestTestResponse, res.json)).toBe(true);
    expect(res.json).toEqual({ sent: true, code: null, provider: 'gmail' });
    expect(google.sent).toHaveLength(1);
    expect(Buffer.from(google.sent[0]!.raw, 'base64url').toString('utf8')).toContain(`To: <${ADDRESS}>`);
    const rows = audit('savesphere.email-digest-sent');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.detail).toMatchObject({ total: 14, provider: 'gmail', account: 'g1', test: true });
    expect(JSON.stringify(rows)).not.toContain(ADDRESS);
  });

  it('a test that cannot send answers 200 with the closed code, never provider text', async () => {
    google.failures.set('/gmail/v1/users/me/messages/send', [{ status: 429 }]);
    const res = await t.call('POST', `${D}/test`, {});
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ sent: false, code: 'rate-limited', provider: 'gmail' });
  });

  it('starts a consent (the provider URL and the pending id) for a Gmail connection, refuses IMAP and an unknown one', async () => {
    const res = await t.call('POST', `${D}/consent`, { connectionId: 'g1' });
    expect(res.status).toBe(200);
    expect(Value.Check(SaveSphereDigestConsentStart, res.json)).toBe(true);
    expect(res.json).toMatchObject({ provider: 'gmail', pendingId: 'pending-g1'.padEnd(32, '0') });
    expect(reasonOf(await t.call('POST', `${D}/consent`, { connectionId: 'i1' }))).toBe('imap-cannot-send');
    expect((await t.call('POST', `${D}/consent`, { connectionId: 'zzz' })).status).toBe(404);
    expect((await t.call('POST', `${D}/consent`, {})).status).toBe(400);
  });

  it('revokes the grant, turns the digest off and answers the contract shape', async () => {
    const res = await t.call('POST', `${D}/revoke`, { connectionId: 'g1' });
    expect(res.status).toBe(200);
    expect(Value.Check(SaveSphereDigestRevokeResponse, res.json)).toBe(true);
    expect(res.json).toEqual({ revoked: true, providerRevoked: true, provider: 'gmail' });
    expect((await t.call('GET', D)).json).toMatchObject({ schedule: { enabled: false } });
    expect(reasonOf(await t.call('POST', `${D}/revoke`, { connectionId: 'i1' }))).toBe('imap-cannot-send');
  });
});

describe('the vault', () => {
  it('a vault item never reaches the state, the preview or an audit row', async () => {
    t.ss.notes.ctx.db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('01890000-0000-7000-8000-0000000000aa', 'note', ?, ?, ?)").run(`Notes ${SENTINEL}`, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
    const everything = JSON.stringify([(await t.call('GET', D)).json, audit('savesphere.email-digest-sent'), audit('savesphere.settings-changed'), audit('savesphere.mail-send-scope-revoked')]);
    expect(everything).not.toContain(SENTINEL);
  });
});

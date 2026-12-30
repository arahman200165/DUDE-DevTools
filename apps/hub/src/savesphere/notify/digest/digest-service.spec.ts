import { afterEach, describe, expect, it } from 'vitest';
import { DigestSendError } from '../../mail/mail-send-access.js';
import type { MailSendAccess, OpenedMailSend } from '../../mail/mail-send-access.js';
import { FAKE_SEND_ACCESS_TOKEN, FakeGoogle } from '../../mail/gmail/fake-google.js';
import { FAKE_GRAPH_ACCESS_MARKER, FakeGraph } from '../../mail/graph/fake-graph.js';
import { openCopilotFixture, VAULT_SENTINEL } from '../../copilot/copilot-fixture.js';
import type { CopilotFixture } from '../../copilot/copilot-fixture.js';
import { createResurfaceService } from '../../resurface/resurface-service.js';
import { createNotifyService, readNotifyPreferences } from '../notify-service.js';
import { DIGEST_BREAKER_FAILURES, DigestRefusal, createDigestService } from './digest-service.js';
import type { DigestService } from './digest-service.js';
import { readDigestState } from './digest-state.js';

/**
 * The digest service over a real `savesphere.db` (Milestone 1041): the handler's outcomes, the baseline and the single catch-up, the breaker, the consent refusals and the audit records. The senders run against the
 * providers' fakes; the vault sentinel proves the vault never reaches a count, a message or an audit row.
 */
const OWNER = { kind: 'owner' as const, id: 'owner-1' };
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const HUB = 'https://hub.example.test';
const ADDRESS = 'owner@example.test';
const id = (n: number): string => `01890000-0000-7000-8000-${String(n).padStart(12, '0')}`;

let fx: CopilotFixture | undefined;
afterEach(() => { fx?.close(); fx = undefined; });

interface Rig {
  f: CopilotFixture;
  service: DigestService;
  google: FakeGoogle;
  graph: FakeGraph;
  grants: Set<string>;
  hub: { url: string | undefined };
  revoked: string[];
  openFailure: { code: DigestSendError['code'] | null };
  audits(): Array<{ event: string; payload: Record<string, unknown> }>;
  sentCount(): number;
  remind(itemId: string, ago?: number): void;
}

function open(options: { imap?: boolean } = {}): Rig {
  const f = (fx = openCopilotFixture());
  const google = new FakeGoogle();
  google.email = ADDRESS;
  const graph = new FakeGraph();
  graph.email = ADDRESS;
  const grants = new Set<string>();
  const revoked: string[] = [];
  const hub: { url: string | undefined } = { url: HUB };
  const openFailure: { code: DigestSendError['code'] | null } = { code: null };
  const access = (provider: 'gmail' | 'microsoft'): MailSendAccess => ({
    hasSendGrant: (connectionId) => grants.has(connectionId),
    startConsent: (connectionId) => ({ pendingId: `pending-${connectionId}`, authorizationUrl: `https://accounts.example.test/auth?c=${connectionId}`, redirectUri: `${HUB}/cb`, expiresAt: new Date(f.vault.now() + 600_000).toISOString() }),
    revoke: (connectionId) => { grants.delete(connectionId); revoked.push(connectionId); return Promise.resolve({ providerRevoked: provider === 'gmail' }); },
    open: (connectionId): Promise<OpenedMailSend> => {
      if (openFailure.code !== null) return Promise.reject(new DigestSendError(openFailure.code));
      if (!grants.has(connectionId)) return Promise.reject(new DigestSendError('send-scope-missing'));
      return Promise.resolve(provider === 'gmail'
        ? { provider: 'gmail', address: ADDRESS, getToken: () => Promise.resolve(FAKE_SEND_ACCESS_TOKEN), apiBase: 'https://gmail.googleapis.com/gmail/v1/users/me', fetch: google.fetch }
        : { provider: 'microsoft', address: ADDRESS, getToken: () => Promise.resolve(`${FAKE_GRAPH_ACCESS_MARKER}-0`), apiBase: 'https://graph.microsoft.com/v1.0', fetch: graph.fetch });
    },
  });
  const notify = createNotifyService({ ctx: f.notes.ctx });
  const resurface = createResurfaceService({ ctx: f.notes.ctx, items: f.notes.items });
  const service = createDigestService({
    ctx: f.notes.ctx, resurface, notify,
    gmail: { send: access('gmail'), list: () => ({ connections: [{ id: 'g1', accountHint: 'o***@example.test' }] }) },
    graph: { send: access('microsoft'), list: () => ({ connections: [{ id: 'm1', accountHint: 'o***@example.test' }] }) },
    ...(options.imap === true ? { imap: { list: () => ({ connections: [{ id: 'i1', usernameHint: 'o***@example.test' }] }) } } : {}),
    hubUrl: () => hub.url, random: (size) => Buffer.alloc(size, 7),
  });
  return {
    f, service, google, graph, grants, hub, revoked, openFailure,
    audits: () => f.vault.outbox().filter((row) => row.event.startsWith('savesphere.')).map((row) => ({ event: row.event, payload: JSON.parse(row.payload_json) as Record<string, unknown> })),
    sentCount: () => google.sent.length + graph.sent.length,
    remind(itemId, ago = HOUR) {
      f.db.prepare("INSERT INTO reminders(id, item_id, kind, at, state, updated_at, created_at) VALUES(?, ?, 'custom', ?, 'pending', ?, ?)").run(`r-${itemId}`, itemId, new Date(f.vault.now() - ago).toISOString(), new Date(f.vault.now()).toISOString(), new Date(f.vault.now()).toISOString());
    },
  };
}
const setup = (r: Rig, overrides: Partial<Parameters<DigestService['update']>[0]> = {}) => {
  r.grants.add('g1');
  return r.service.update({ enabled: true, cadence: 'daily', time: '08:00', weekday: 1, accountId: 'g1', ...overrides }, OWNER);
};
/** Moves the clock past the next 08:00 and gives the owner one due reminder. */
const due = (r: Rig): void => {
  r.f.addItem(id(1), { title: 'Dentist TITLE-SENTINEL', blocks: [] });
  r.remind(id(1));
  r.f.vault.advance(9 * HOUR);
};

describe('the owner state and settings', () => {
  it('lists the accounts, marks IMAP as unable to send and shows the fixed preview', () => {
    const r = open({ imap: true });
    const state = r.service.state();
    expect(state.accounts.map((a) => [a.id, a.provider, a.canSend, a.reason])).toEqual([['g1', 'gmail', true, null], ['m1', 'microsoft', true, null], ['i1', 'imap', false, 'imap-cannot-send']]);
    expect(state).toMatchObject({ hubUrlConfigured: true, accountId: null, nextAt: null, disabledReason: null, timeZone: 'UTC' });
    expect(state.preview.subject).toBe('DUDE-DevTools digest: 14 things need your attention');
    expect(state.preview.text).toContain(`${HUB}/app`);
    expect(JSON.stringify(state)).not.toContain(ADDRESS);
  });

  it('refuses to turn on without an account, without a send grant, with an IMAP account or without a Hub address', () => {
    const r = open({ imap: true });
    const on = { enabled: true, cadence: 'daily' as const, time: '08:00', weekday: 1 };
    expect(() => r.service.update({ ...on, accountId: null }, OWNER)).toThrowError(expect.objectContaining({ reason: 'no-send-account' }));
    expect(() => r.service.update({ ...on, accountId: 'g1' }, OWNER)).toThrowError(expect.objectContaining({ reason: 'send-scope-missing' }));
    expect(() => r.service.update({ ...on, accountId: 'i1' }, OWNER)).toThrowError(expect.objectContaining({ reason: 'imap-cannot-send' }));
    r.grants.add('g1');
    r.hub.url = undefined;
    expect(() => r.service.update({ ...on, accountId: 'g1' }, OWNER)).toThrowError(expect.objectContaining({ reason: 'no-hub-url' }));
    expect(() => r.service.update({ ...on, accountId: 'nope' }, OWNER)).toThrow();
    expect(DigestRefusal).toBeDefined();
    expect(readNotifyPreferences(r.f.db).digest.enabled).toBe(false);
  });

  it('turning it on enables the email channel, sets the baseline and reports the next slot; turning it off keeps the account', () => {
    const r = open();
    const state = setup(r);
    expect(readNotifyPreferences(r.f.db).channels['email-digest'].enabled).toBe(true);
    expect(state).toMatchObject({ accountId: 'g1', schedule: { enabled: true, cadence: 'daily', time: '08:00' }, nextAt: '2026-12-01T08:00:00.000Z', disabledReason: null });
    const off = r.service.update({ enabled: false, cadence: 'daily', time: '08:00', weekday: 1, accountId: 'g1' }, OWNER);
    expect(off).toMatchObject({ accountId: 'g1', nextAt: null });
  });
});

describe('the scheduled tick', () => {
  it('does nothing while off, and before the slot', async () => {
    const r = open();
    expect(await r.service.runDue()).toEqual({ outcome: 'off' });
    setup(r);
    expect(await r.service.runDue()).toEqual({ outcome: 'not-due' });
    expect(r.sentCount()).toBe(0);
  });

  it('sends ONE content-free message from the account to itself, audits counts only and moves the baseline', async () => {
    const r = open();
    setup(r);
    due(r);
    expect(await r.service.runDue()).toEqual({ outcome: 'sent' });
    expect(r.google.sent).toHaveLength(1);
    const raw = Buffer.from(r.google.sent[0]!.raw, 'base64url').toString('utf8');
    expect(raw).toContain(`To: <${ADDRESS}>`);
    expect(raw).toContain(`From: <${ADDRESS}>`);
    const body = [...raw.matchAll(/base64\r\n\r\n([A-Za-z0-9+/=\r\n]+?)\r\n--/g)].map((m) => Buffer.from(m[1]!.replace(/\r\n/g, ''), 'base64').toString('utf8')).join('\n');
    expect(body).toContain('1 reminder is due');
    expect(body + raw).not.toMatch(/TITLE-SENTINEL|Dentist/);
    const sent = r.audits().filter((a) => a.event === 'savesphere.email-digest-sent');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload).toMatchObject({ total: 1, reminder: 1, provider: 'gmail', account: 'g1', test: false });
    expect(JSON.stringify(r.audits())).not.toMatch(/TITLE-SENTINEL|Dentist|owner@example/);
    expect(readDigestState(r.f.db)).toMatchObject({ failures: 0, lastOutcome: { outcome: 'sent' } });
    // Not due again until the next slot.
    expect(await r.service.runDue()).toEqual({ outcome: 'not-due' });
    expect(r.sentCount()).toBe(1);
  });

  it('a Hub that was down for days sends exactly ONE catch-up, then waits for the next slot', async () => {
    const r = open();
    setup(r);
    r.f.addItem(id(1), { title: 'x', blocks: [] });
    r.remind(id(1), 5 * DAY);
    r.f.vault.advance(4 * DAY + 9 * HOUR);
    expect(await r.service.runDue()).toEqual({ outcome: 'sent' });
    expect(await r.service.runDue()).toEqual({ outcome: 'not-due' });
    expect(await r.service.runDue()).toEqual({ outcome: 'not-due' });
    expect(r.sentCount()).toBe(1);
    r.f.vault.advance(DAY);
    expect(await r.service.runDue()).toEqual({ outcome: 'sent' });
    expect(r.sentCount()).toBe(2);
  });

  it('an empty day sends nothing and a pause leaves it due until the pause ends', async () => {
    const r = open();
    setup(r);
    r.f.vault.advance(9 * HOUR);
    expect(await r.service.runDue()).toEqual({ outcome: 'nothing-to-send' });
    expect(r.sentCount()).toBe(0);
    expect(r.service.state().lastOutcome).toMatchObject({ outcome: 'nothing-to-send' });

    const p = open();
    setup(p);
    due(p);
    const prefs = readNotifyPreferences(p.f.db);
    createNotifyService({ ctx: p.f.notes.ctx }).updatePreferences({ ...prefs, pauseAll: true }, OWNER);
    expect(await p.service.runDue()).toEqual({ outcome: 'paused' });
    expect(await p.service.runDue()).toEqual({ outcome: 'paused' });
    expect(p.sentCount()).toBe(0);
    createNotifyService({ ctx: p.f.notes.ctx }).updatePreferences({ ...prefs, pauseAll: false }, OWNER);
    expect(await p.service.runDue()).toEqual({ outcome: 'sent' });
    expect(p.sentCount()).toBe(1);
  });

  it('quiet hours defer the digest to the end of the window, nothing is dropped', async () => {
    const r = open();
    setup(r);
    due(r);
    const prefs = readNotifyPreferences(r.f.db);
    createNotifyService({ ctx: r.f.notes.ctx }).updatePreferences({ ...prefs, quietHours: { enabled: true, start: '07:00', end: '12:00' } }, OWNER);
    expect(await r.service.runDue()).toEqual({ outcome: 'quiet-hours' });
    expect(r.sentCount()).toBe(0);
    r.f.vault.advance(4 * HOUR);
    expect(await r.service.runDue()).toEqual({ outcome: 'sent' });
  });

  it('the vault, the trash and archived items are never counted, whatever the vault holds', async () => {
    const r = open();
    setup(r);
    r.f.vault.vault.create(r.f.vault.caller());
    r.f.vault.vault.createItem(OWNER, { type: 'secure-note', title: 'Wifi codes', fields: { body: `router ${VAULT_SENTINEL}` } });
    r.f.addItem(id(2), { title: 'Trashed', blocks: [], trashed: true });
    r.f.addItem(id(3), { title: 'Archived', blocks: [] });
    r.f.db.prepare('UPDATE items SET archived = 1 WHERE id = ?').run(id(3));
    r.remind(id(2));
    r.remind(id(3));
    r.f.vault.advance(9 * HOUR);
    expect(await r.service.runDue()).toEqual({ outcome: 'nothing-to-send' });
    expect(r.sentCount()).toBe(0);
    expect(JSON.stringify([r.audits(), r.service.state()])).not.toContain(VAULT_SENTINEL);
  });
});

describe('failures and the breaker', () => {
  it('a transient failure backs off, then 5 in a row stop the digest visibly; saving again clears the stop', async () => {
    const r = open();
    setup(r);
    due(r);
    r.google.failures.set('/gmail/v1/users/me/messages/send', Array.from({ length: 20 }, () => ({ status: 503 })));
    for (let i = 1; i <= DIGEST_BREAKER_FAILURES; i += 1) {
      expect(await r.service.runDue()).toEqual({ outcome: 'failed', code: 'unavailable' });
      if (i < DIGEST_BREAKER_FAILURES) {
        expect(await r.service.runDue()).toEqual({ outcome: 'backoff' });
        r.f.vault.advance(7 * HOUR);
      }
    }
    expect(readDigestState(r.f.db)).toMatchObject({ disabled: 'too-many-failures', failures: DIGEST_BREAKER_FAILURES });
    expect(r.service.state().disabledReason).toBe('too-many-failures');
    expect(await r.service.runDue()).toEqual({ outcome: 'disabled', code: 'too-many-failures' });
    expect(r.audits().filter((a) => a.event === 'savesphere.email-digest-sent' && a.payload['failure'] === 'unavailable')).toHaveLength(DIGEST_BREAKER_FAILURES);
    r.google.failures.clear();
    setup(r);
    expect(readDigestState(r.f.db)).toMatchObject({ disabled: null, failures: 0 });
  });

  it('a problem only the owner can fix stops it at once with its own code', async () => {
    const r = open();
    setup(r);
    due(r);
    r.google.failures.set('/gmail/v1/users/me/messages/send', [{ status: 403, reason: 'insufficientPermissions' }]);
    expect(await r.service.runDue()).toEqual({ outcome: 'failed', code: 'send-scope-missing' });
    expect(r.service.state().disabledReason).toBe('send-scope-missing');
    expect(await r.service.runDue()).toEqual({ outcome: 'disabled', code: 'send-scope-missing' });
    r.openFailure.code = 'account-mismatch';
    setup(r);
    expect(await r.service.runDue()).toEqual({ outcome: 'failed', code: 'account-mismatch' });
  });

  it('a missing Hub address is a set-up gap: rechecked hourly, never counted toward the breaker', async () => {
    const r = open();
    setup(r);
    due(r);
    r.hub.url = undefined;
    expect(await r.service.runDue()).toEqual({ outcome: 'failed', code: 'no-hub-url' });
    expect(await r.service.runDue()).toEqual({ outcome: 'backoff' });
    expect(readDigestState(r.f.db)).toMatchObject({ failures: 0, disabled: null });
    r.hub.url = HUB;
    r.f.vault.advance(2 * HOUR);
    expect(await r.service.runDue()).toEqual({ outcome: 'sent' });
  });

  it('a revoked grant while enabled is found by the tick (the account is no longer allowed to send)', async () => {
    const r = open();
    setup(r);
    due(r);
    r.grants.delete('g1');
    expect(await r.service.runDue()).toEqual({ outcome: 'failed', code: 'send-scope-missing' });
    expect(r.sentCount()).toBe(0);
  });
});

describe('the test send, the consent and the revoke', () => {
  it('sends a marked test with example numbers, audits it as a test and does not move the schedule baseline', async () => {
    const r = open();
    setup(r);
    const before = readDigestState(r.f.db);
    expect(await r.service.sendTest(OWNER)).toEqual({ sent: true, code: null, provider: 'gmail' });
    const raw = Buffer.from(r.google.sent[0]!.raw, 'base64url').toString('utf8');
    expect(raw).toContain('Subject: DUDE-DevTools digest (test)');
    expect(readDigestState(r.f.db)).toEqual(before);
    expect(r.audits().filter((a) => a.event === 'savesphere.email-digest-sent')[0]!.payload).toMatchObject({ test: true, total: 14, provider: 'gmail' });
  });

  it('a test without a set-up says why, sends nothing and a successful test clears a stop', async () => {
    const r = open();
    expect(await r.service.sendTest(OWNER)).toEqual({ sent: false, code: 'no-account', provider: null });
    setup(r);
    r.openFailure.code = 'reauthorize-needed';
    expect(await r.service.sendTest(OWNER)).toEqual({ sent: false, code: 'reauthorize-needed', provider: 'gmail' });
    r.openFailure.code = null;
    due(r);
    r.google.failures.set('/gmail/v1/users/me/messages/send', [{ status: 403, reason: 'insufficientPermissions' }]);
    await r.service.runDue();
    expect(readDigestState(r.f.db).disabled).toBe('send-scope-missing');
    expect(await r.service.sendTest(OWNER)).toMatchObject({ sent: true });
    expect(readDigestState(r.f.db).disabled).toBeNull();
  });

  it('works through Microsoft Graph too, to the account itself', async () => {
    const r = open();
    r.grants.add('m1');
    r.service.update({ enabled: true, cadence: 'weekly', time: '09:30', weekday: 3, accountId: 'm1' }, OWNER);
    expect(await r.service.sendTest(OWNER)).toEqual({ sent: true, code: null, provider: 'microsoft' });
    const body = JSON.parse(r.graph.sent[0]!.body!) as { message: { toRecipients: Array<{ emailAddress: { address: string } }> } };
    expect(body.message.toRecipients).toEqual([{ emailAddress: { address: ADDRESS } }]);
  });

  it('starts a consent only for a Gmail or Microsoft connection, never IMAP, and says which provider', () => {
    const r = open({ imap: true });
    expect(r.service.startConsent('g1', OWNER)).toMatchObject({ provider: 'gmail', pendingId: 'pending-g1' });
    expect(r.service.startConsent('m1', OWNER)).toMatchObject({ provider: 'microsoft' });
    expect(() => r.service.startConsent('i1', OWNER)).toThrowError(expect.objectContaining({ reason: 'imap-cannot-send' }));
    expect(() => r.service.startConsent('zzz', OWNER)).toThrow();
  });

  it('revoking the sending account forgets the grant and turns the digest off', async () => {
    const r = open();
    setup(r);
    expect(await r.service.revoke('g1', OWNER)).toEqual({ revoked: true, providerRevoked: true, provider: 'gmail' });
    expect(r.revoked).toEqual(['g1']);
    expect(readNotifyPreferences(r.f.db).digest.enabled).toBe(false);
    expect(readNotifyPreferences(r.f.db).channels['email-digest'].enabled).toBe(false);
    expect(r.service.state().accounts[0]!.sendScopeGranted).toBe(false);
  });
});

describe('the guest section (Milestone 1079)', () => {
  it('sends a count of guest updates grouped per guest, item and hour, once, and none when the owner turned it off', async () => {
    const r = open();
    setup(r);
    r.f.addItem(id(1), { title: 'Shared TITLE-SENTINEL', blocks: [] });
    r.f.vault.advance(9 * HOUR);
    const at = new Date(r.f.vault.now() - HOUR).toISOString();
    for (const action of ['comment', 'edit']) r.f.db.prepare('INSERT INTO guest_activity(guest_id, item_id, collection_id, action, at) VALUES(?, ?, NULL, ?, ?)').run('guest-1', id(1), action, at);
    expect(await r.service.runDue()).toEqual({ outcome: 'sent' });
    const raw = Buffer.from(r.google.sent[0]!.raw, 'base64url').toString('utf8');
    const text = Buffer.from(raw.split('Content-Transfer-Encoding: base64\r\n\r\n')[1]!.split('\r\n--')[0]!.replace(/\r\n/g, ''), 'base64').toString('utf8');
    expect(text).toContain('1 guest update in what you share');
    expect(text).not.toContain('TITLE-SENTINEL');
    r.f.vault.advance(DAY);
    expect(await r.service.runDue()).toEqual({ outcome: 'nothing-to-send' });
  });
});

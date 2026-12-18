import { afterEach, describe, expect, it } from 'vitest';
import { GMAIL_READONLY_SCOPE } from '@dude-devtools/contracts/hub';
import { openCaptureFixture } from '../../capture/capture-fixture.js';
import type { CaptureFixture } from '../../capture/capture-fixture.js';
import { createMailCaptureService } from '../mail-capture-service.js';
import type { MailCaptureService } from '../mail-capture-service.js';
import type { MailParser } from '../mail-parser.js';
import { parsedMail } from '../mail-fixtures.js';
import { createGmailConnector } from './gmail-connector.js';
import type { GmailConnector, GmailConnectorDeps, GmailSecrets, GoogleClientConfig } from './gmail-connector.js';
import { FAKE_ACCESS_TOKEN, FAKE_CLIENT_SECRET, FAKE_REFRESH_TOKEN, FAKE_SEND_ACCESS_TOKEN, FAKE_SEND_REFRESH_TOKEN, FakeGoogle, GMAIL_HOST } from './fake-google.js';
import { DigestSendError } from '../mail-send-access.js';
import { sendDigestViaGmail } from '../../notify/digest/gmail-sender.js';
import { buildDigestMessage, DIGEST_EXAMPLE_COUNTS } from '../../notify/digest/digest-template.js';
import { GOOGLE_GMAIL_ENDPOINTS } from './gmail-oauth.js';

const OWNER = { kind: 'owner' as const, id: 'owner-1' };
const SUBJECT = 'Quarterly numbers SUBJECT-MARKER';
const ADDRESS = 'owner@example.test';

/** A raw message the stub parser reads back: headers, a blank line, the body. */
const rawOf = (messageId: string, body: string, options: { inReplyTo?: string; subject?: string } = {}): Uint8Array =>
  new TextEncoder().encode(`Message-ID: <${messageId}>\r\nSubject: ${options.subject ?? SUBJECT}\r\n${options.inReplyTo === undefined ? '' : `In-Reply-To: <${options.inReplyTo}>\r\nReferences: <${options.inReplyTo}>\r\n`}\r\n${body}\r\n`);

/** The mail parser worker stands in as a function: it reads the few headers the raw messages above carry. The worker itself has its own specs (`mail-parser.spec.ts`). */
const stubParser: MailParser = async (raw) => {
  const text = new TextDecoder().decode(raw);
  const [head = '', ...rest] = text.split('\r\n\r\n');
  const header = (name: string): string | null => new RegExp(`^${name}: <?([^>\\r\\n]*)>?`, 'mi').exec(head)?.[1] ?? null;
  const parent = header('In-Reply-To');
  return {
    ok: true,
    mail: parsedMail({ messageId: header('Message-ID'), subject: header('Subject') ?? '', inReplyTo: parent, references: parent === null ? [] : [parent], text: rest.join('\r\n\r\n').trim(), body: { kind: 'plain', value: rest.join('\r\n\r\n').trim() } }),
  };
};

class MemorySecrets implements GmailSecrets {
  readonly tokens = new Map<string, string>();
  getToken(id: string): string | null { return this.tokens.get(id) ?? null; }
  putToken(id: string, token: string): void { this.tokens.set(id, token); }
  deleteToken(id: string): boolean { return this.tokens.delete(id); }
}

interface Rig {
  fx: CaptureFixture;
  google: FakeGoogle;
  secrets: MemorySecrets;
  mail: MailCaptureService;
  connector: GmailConnector;
  expected: boolean[];
  link(label?: string): Promise<string>;
  poll(id: string): ReturnType<GmailConnector['pollNow']>;
  notes(): number;
  everything(): string;
}

const open: CaptureFixture[] = [];
afterEach(() => { while (open.length > 0) open.pop()!.close(); });

const READY: GoogleClientConfig = { state: 'ready', clientId: 'client-id.apps.example', clientSecret: FAKE_CLIENT_SECRET, redirectOrigin: 'https://hub.example.test' };

function start(options: { google?: () => GoogleClientConfig; caps?: GmailConnectorDeps['caps']; parse?: MailParser } = {}): Rig {
  const fx = openCaptureFixture();
  open.push(fx);
  let counter = 0;
  const mail = createMailCaptureService(fx.ctx, {
    items: fx.items, attachments: fx.attachments, docs: fx.docs, blobs: fx.blobs, makeBlockId: () => `gblk${(++counter).toString(36).padStart(5, '0')}`, parse: options.parse ?? stubParser,
  });
  const google = new FakeGoogle();
  google.email = ADDRESS;
  const secrets = new MemorySecrets();
  const expected: boolean[] = [];
  const connector = createGmailConnector(fx.ctx, {
    mail, google: options.google ?? (() => READY), secrets, fetch: google.fetch, endpoints: GOOGLE_GMAIL_ENDPOINTS, markSecretExpected: (e) => expected.push(e), ...(options.caps === undefined ? {} : { caps: options.caps }),
  });
  return {
    fx, google, secrets, mail, connector, expected,
    async link(label) {
      const started = connector.startConsent(label === undefined ? {} : { labelName: label }, OWNER);
      const state = new URL(started.authorizationUrl).searchParams.get('state')!;
      const outcome = await connector.authorizations.handleCallback({ state, code: 'code-ok', error: undefined });
      expect(outcome.result).toBe('authorized');
      const status = connector.consentStatus(started.pendingId);
      expect(status.state).toBe('authorized');
      return status.connectionId!;
    },
    poll: (id) => connector.pollNow(id, OWNER),
    notes: () => fx.count('items'),
    everything: () => JSON.stringify([fx.outbox(), connector.list()]),
  };
}

const labelled = (google: FakeGoogle, threadId: string, body: string, extra: { id?: string; messageId?: string; inReplyTo?: string } = {}): string => {
  const id = extra.id ?? google.newId();
  google.addMessage({ id, threadId, labelIds: ['INBOX', 'Label_7'], raw: rawOf(extra.messageId ?? `${id}@mail.example.test`, body, extra.inReplyTo === undefined ? {} : { inReplyTo: extra.inReplyTo }) });
  return id;
};

describe('gmail connector: linking', () => {
  it('links through a read-only incremental consent, stores the refresh token under the connection, masks the address and warns about the Testing window', async () => {
    const rig = start();
    const started = rig.connector.startConsent({}, OWNER);
    const url = new URL(started.authorizationUrl);
    expect(url.searchParams.get('scope')).toBe(GMAIL_READONLY_SCOPE);
    expect(url.searchParams.get('include_granted_scopes')).toBeNull();
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(started.redirectUri).toBe('https://hub.example.test/api/v1/savesphere/mail/google/callback');
    expect(rig.connector.authorizations.waiting()).toBe(true);

    const id = await rig.link();
    expect(rig.secrets.getToken(id)).toBe(FAKE_REFRESH_TOKEN);
    expect(rig.expected).toEqual([true]);
    const view = rig.connector.list();
    expect(view.google).toEqual({ client: 'ready', redirectUri: 'https://hub.example.test/api/v1/savesphere/mail/google/callback' });
    expect(view.connections).toHaveLength(1);
    expect(view.connections[0]).toMatchObject({ id, provider: 'gmail', labelName: 'SaveSphere', labelResolved: false, enabled: true, state: 'never-polled', lastError: null });
    expect(view.connections[0]!.accountHint).not.toContain('owner@example.test');
    expect(view.connections[0]!.warnings).toEqual(['testing-status-expiry', 'unverified-app-screen']);
    expect(rig.fx.outbox().filter((e) => e.event === 'savesphere.mail-connection-changed').map((e) => JSON.parse(e.payload_json))).toEqual([expect.objectContaining({ connection: id, change: 'linked' })]);
    // The link only ever read the profile: nothing else was asked of the mailbox, and nothing was sent.
    expect(rig.google.gmailRequests().map((r) => `${r.method} ${r.path}`)).toEqual(['GET /gmail/v1/users/me/profile']);
  });

  it('refuses a consent that returns a different scope or no refresh token, stores nothing and leaves no connection', async () => {
    for (const mutate of [(g: FakeGoogle) => { g.returnRefreshToken = false; }, (g: FakeGoogle) => { g.grantedScope = 'https://www.googleapis.com/auth/gmail.modify'; }]) {
      const rig = start();
      mutate(rig.google);
      const started = rig.connector.startConsent({}, OWNER);
      const state = new URL(started.authorizationUrl).searchParams.get('state')!;
      const outcome = await rig.connector.authorizations.handleCallback({ state, code: 'code-ok', error: undefined });
      expect(outcome.result).not.toBe('authorized');
      expect(rig.connector.list().connections).toEqual([]);
      expect(rig.secrets.tokens.size).toBe(0);
    }
  });

  it('refuses to start without the owner Google client, with a closed reason', () => {
    const rig = start({ google: () => ({ state: 'not-configured' }) });
    expect(() => rig.connector.startConsent({}, OWNER)).toThrow(/Google sign-in is not set up/);
    expect(rig.connector.list().google).toEqual({ client: 'not-configured', redirectUri: null });
  });

  it('relinking the same account keeps ONE connection and restarts its failure state', async () => {
    const rig = start();
    const id = await rig.link();
    rig.google.validRefreshToken = null;
    await rig.poll(id);
    expect(rig.connector.list().connections[0]).toMatchObject({ state: 'error', lastError: 'reauthorize-needed' });
    rig.google.validRefreshToken = FAKE_REFRESH_TOKEN;
    expect(await rig.link()).toBe(id);
    expect(rig.connector.list().connections).toHaveLength(1);
    expect(rig.connector.list().connections[0]).toMatchObject({ state: 'never-polled', lastError: null });
  });
});

describe('gmail connector: syncing', () => {
  it('first run: captures every labelled thread WHOLE (an unlabelled reply included), records the history position and only ever issues GET', async () => {
    const rig = start();
    const id = await rig.link();
    labelled(rig.google, 't1', 'first message');
    rig.google.addMessage({ threadId: 't1', raw: rawOf('t1-reply@mail.example.test', 'unlabelled reply', { inReplyTo: 't1-first@x' }) });
    labelled(rig.google, 't2', 'another thread');
    rig.google.addMessage({ threadId: 't3', raw: rawOf('ignored@mail.example.test', 'not labelled') });

    const result = await rig.poll(id);
    expect(result.outcome).toBe('ok');
    expect(result.counts).toMatchObject({ mode: 'initial', captured: 3, duplicates: 0, skipped: 0, failed: 0 });
    expect(rig.fx.count('mail_messages')).toBe(3);
    expect(rig.fx.rows<{ message_id: string }>('SELECT message_id FROM mail_messages').map((r) => r.message_id).sort()).toHaveLength(3);
    expect(rig.fx.count('capture_receipts')).toBe(3);
    const view = rig.connector.list().connections[0]!;
    expect(view).toMatchObject({ state: 'ok', labelResolved: true, lastError: null });
    expect(view.lastSucceededAt).not.toBeNull();
    expect(rig.fx.rows<{ history_id: string | null; sync_cursor: string | null }>('SELECT history_id, sync_cursor FROM mail_connections')).toEqual([{ history_id: rig.google.historyId, sync_cursor: null }]);

    const calls = rig.google.requests.filter((r) => r.host === GMAIL_HOST);
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call.method).toBe('GET');
    expect(rig.google.requests.filter((r) => r.method !== 'GET').every((r) => r.host === 'oauth2.googleapis.com')).toBe(true);
  });

  it('incremental: a label applied later captures that thread; an unlabelled message elsewhere is ignored', async () => {
    const rig = start();
    const id = await rig.link();
    await rig.poll(id);
    const later = rig.google.addMessage({ threadId: 'tx', raw: rawOf('later@mail.example.test', 'now labelled') });
    rig.google.addMessage({ threadId: 'ty', raw: rawOf('other@mail.example.test', 'never labelled') });
    expect((await rig.poll(id)).counts).toMatchObject({ mode: 'incremental', captured: 0 });
    rig.google.addLabel(later.id, 'Label_7');
    const result = await rig.poll(id);
    expect(result.counts).toMatchObject({ mode: 'incremental', captured: 1 });
    expect(rig.fx.count('mail_messages')).toBe(1);
    // Another label (not the watched one) captures nothing.
    const third = rig.google.addMessage({ threadId: 'tz', raw: rawOf('third@mail.example.test', 'other label') });
    rig.google.addLabel(third.id, 'Label_9');
    expect((await rig.poll(id)).counts).toMatchObject({ captured: 0 });
    expect(rig.fx.count('mail_messages')).toBe(1);
  });

  it('a later reply in a captured thread is added to its note (Gmail does not label it)', async () => {
    const rig = start();
    const id = await rig.link();
    labelled(rig.google, 't1', 'original', { messageId: 'orig@mail.example.test' });
    await rig.poll(id);
    expect(rig.notes()).toBe(1);
    rig.google.addMessage({ threadId: 't1', raw: rawOf('reply@mail.example.test', 'a later reply', { inReplyTo: 'orig@mail.example.test' }) });
    // A reply in a thread that was NEVER captured is not.
    rig.google.addMessage({ threadId: 'unrelated', raw: rawOf('unrelated@mail.example.test', 'unrelated reply') });
    const result = await rig.poll(id);
    expect(result.counts).toMatchObject({ mode: 'incremental', captured: 1, duplicates: 1 });
    expect(rig.notes()).toBe(1);
    expect(rig.fx.count('mail_messages')).toBe(2);
  });

  it('replays and repeats make no duplicates: the same Gmail message (a re-applied label) and the same Message-ID under another Gmail id', async () => {
    const rig = start();
    const id = await rig.link();
    const first = labelled(rig.google, 't1', 'once', { messageId: 'same@mail.example.test' });
    await rig.poll(id);
    expect(rig.fx.count('capture_receipts')).toBe(1);

    rig.google.addLabel(first, 'Label_9');
    rig.google.messages.get(first)!.labelIds = rig.google.messages.get(first)!.labelIds.filter((l) => l !== 'Label_7');
    rig.google.addLabel(first, 'Label_7');
    const again = await rig.poll(id);
    expect(again.counts).toMatchObject({ captured: 0, duplicates: 1 });

    // A copy of the same Message-ID under a different Gmail id is `seen-again`, not a second section.
    const copy = rig.google.addMessage({ threadId: 't9', labelIds: ['INBOX'], raw: rawOf('same@mail.example.test', 'once') });
    rig.google.addLabel(copy.id, 'Label_7');
    const dup = await rig.poll(id);
    expect(dup.counts).toMatchObject({ captured: 0, duplicates: 1 });
    expect(rig.fx.count('mail_messages')).toBe(1);
    expect(rig.notes()).toBe(1);
  });

  it('an expired history position (404) is a bounded re-sync: nothing is duplicated and what was missed is found', async () => {
    const rig = start();
    const id = await rig.link();
    labelled(rig.google, 't1', 'before');
    await rig.poll(id);
    const missed = labelled(rig.google, 't2', 'arrived while the position expired');
    rig.google.expireHistory();
    const result = await rig.poll(id);
    expect(result.outcome).toBe('ok');
    expect(result.counts).toMatchObject({ mode: 'resync', captured: 1 });
    expect(rig.fx.count('mail_messages')).toBe(2);
    expect(rig.google.messages.has(missed)).toBe(true);
    // The position is fresh again: the next poll is incremental.
    expect((await rig.poll(id)).counts).toMatchObject({ mode: 'incremental', captured: 0 });
  });

  it('per-run caps stop cleanly as partial and the next poll carries on: every message is captured exactly once', async () => {
    const rig = start({ caps: { messages: 2 } });
    const id = await rig.link();
    for (let i = 0; i < 5; i += 1) labelled(rig.google, `t${i}`, `body ${i}`);
    const first = await rig.poll(id);
    expect(first).toMatchObject({ outcome: 'partial' });
    expect(first.counts!.captured).toBe(2);
    expect(rig.connector.list().connections[0]).toMatchObject({ state: 'partial', lastError: null });
    let guard = 0;
    while (rig.fx.count('mail_messages') < 5 && guard++ < 10) await rig.poll(id);
    expect(rig.fx.count('mail_messages')).toBe(5);
    expect(rig.fx.count('capture_receipts')).toBe(5);
    const final = await rig.poll(id);
    expect(final.outcome).toBe('ok');
    expect(final.counts!.mode).toBe('incremental');
  });

  it('skips a message over the size cap and a draft, counting them, and captures the rest of the thread', async () => {
    const rig = start();
    const id = await rig.link();
    labelled(rig.google, 't1', 'fine');
    rig.google.addMessage({ threadId: 't1', raw: rawOf('huge@mail.example.test', 'huge'), sizeEstimate: 26 * 1024 * 1024 });
    rig.google.addMessage({ threadId: 't1', labelIds: ['DRAFT'], raw: rawOf('draft@mail.example.test', 'draft') });
    const result = await rig.poll(id);
    expect(result.counts).toMatchObject({ captured: 1, skipped: 2 });
  });

  it('a message the parser refuses is counted as skipped and not retried; a crashed parser is a transient failure', async () => {
    let mode: 'refuse' | 'crash' = 'refuse';
    const rig = start({ parse: async () => (mode === 'refuse' ? { ok: false, reason: 'unparseable', retryable: false } : { ok: false, reason: 'worker-failed', retryable: true }) as never });
    const id = await rig.link();
    labelled(rig.google, 't1', 'x');
    expect((await rig.poll(id)).counts).toMatchObject({ captured: 0, skipped: 1 });
    mode = 'crash';
    labelled(rig.google, 't2', 'y');
    rig.google.expireHistory();
    const result = await rig.poll(id);
    expect(result.outcome).toBe('backoff');
    expect(rig.connector.list().connections[0]).toMatchObject({ state: 'backoff', lastError: 'unavailable' });
  });
});

describe('gmail connector: failures', () => {
  it('a revoked or expired grant (invalid_grant) is `reauthorize-needed`, is audited once and is not polled again by the sweep', async () => {
    const rig = start();
    const id = await rig.link();
    await rig.poll(id);
    rig.google.validRefreshToken = null;
    const result = await rig.poll(id);
    expect(result.outcome).toBe('error');
    expect(rig.connector.list().connections[0]).toMatchObject({ state: 'error', lastError: 'reauthorize-needed', nextPollAt: null });
    expect(rig.connector.list().connections[0]!.warnings).toContain('likely-testing-expiry');
    const before = rig.google.requests.length;
    expect(await rig.connector.pollDue()).toEqual({ polled: 0, attention: false });
    expect(rig.google.requests.length).toBe(before);
    expect(rig.fx.outbox().filter((e) => e.event === 'savesphere.mail-connection-changed').map((e) => JSON.parse(e.payload_json).change)).toContain('reauthorize-needed');
  });

  it('a 401 from Gmail itself is also `reauthorize-needed`', async () => {
    const rig = start();
    const id = await rig.link();
    rig.google.failures.set('/gmail/v1/users/me/labels', [{ status: 401 }]);
    await rig.poll(id);
    expect(rig.connector.list().connections[0]).toMatchObject({ state: 'error', lastError: 'reauthorize-needed' });
  });

  it('429, 5xx and network errors back off, doubling up to an hour, and the sweep waits for the time', async () => {
    const rig = start();
    const id = await rig.link();
    const waits: number[] = [];
    for (const failure of [{ status: 429 }, { status: 503 }, { status: 0 }]) {
      rig.google.failures.set('/gmail/v1/users/me/labels', [failure]);
      const result = await rig.poll(id);
      expect(result.outcome).toBe('backoff');
      const view = rig.connector.list().connections[0]!;
      waits.push(Date.parse(view.nextPollAt!) - rig.fx.now());
    }
    expect(waits).toEqual([5 * 60_000, 10 * 60_000, 20 * 60_000]);
    expect(rig.connector.list().connections[0]).toMatchObject({ state: 'backoff', lastError: 'unavailable' });
    const before = rig.google.requests.length;
    expect(await rig.connector.pollDue()).toEqual({ polled: 0, attention: false });
    expect(rig.google.requests.length).toBe(before);
    rig.fx.advance(21 * 60_000);
    const swept = await rig.connector.pollDue();
    expect(swept.polled).toBe(1);
    expect(rig.connector.list().connections[0]).toMatchObject({ state: 'ok', lastError: null, nextPollAt: null });
  });

  it('a missing label, a system label and a disabled Gmail API are closed errors', async () => {
    const rig = start();
    const id = await rig.link('Nonexistent');
    await rig.poll(id);
    expect(rig.connector.list().connections[0]).toMatchObject({ lastError: 'label-not-found' });
    const system = start();
    const sid = await system.link('INBOX');
    await system.poll(sid);
    expect(system.connector.list().connections[0]).toMatchObject({ lastError: 'label-is-system' });
    const api = start();
    const aid = await api.link();
    api.google.failures.set('/gmail/v1/users/me/labels', [{ status: 403, reason: 'accessNotConfigured' }]);
    await api.poll(aid);
    expect(api.connector.list().connections[0]).toMatchObject({ lastError: 'api-disabled' });
  });

  it('reports client-missing when the Google client is gone and secret-unreadable when the token store throws', async () => {
    let client: GoogleClientConfig = READY;
    const rig = start({ google: () => client });
    const id = await rig.link();
    client = { state: 'secret-missing' };
    await rig.poll(id);
    expect(rig.connector.list().connections[0]).toMatchObject({ lastError: 'client-missing' });
    client = READY;
    rig.secrets.getToken = () => { throw new Error('boom DPAPI'); };
    await rig.poll(id);
    expect(rig.connector.list().connections[0]).toMatchObject({ lastError: 'secret-unreadable' });
  });
});

describe('gmail connector: management', () => {
  it('changing the label starts over for the new label; disabling stops polling; enabling resumes', async () => {
    const rig = start();
    const id = await rig.link();
    labelled(rig.google, 't1', 'in SaveSphere');
    const other = rig.google.addMessage({ threadId: 't2', labelIds: ['INBOX', 'Label_9'], raw: rawOf('other@mail.example.test', 'in Other') });
    await rig.poll(id);
    expect(rig.fx.count('mail_messages')).toBe(1);

    const changed = rig.connector.setLabel(id, 'Other', OWNER);
    expect(changed).toMatchObject({ labelName: 'Other', labelResolved: false, state: 'never-polled' });
    expect((await rig.poll(id)).counts).toMatchObject({ mode: 'initial', captured: 1 });
    expect(rig.google.messages.has(other.id)).toBe(true);
    expect(() => rig.connector.setLabel(id, '   ', OWNER)).toThrow(/label name/);

    expect(rig.connector.setEnabled(id, false, OWNER).enabled).toBe(false);
    expect((await rig.poll(id)).outcome).toBe('disabled');
    const before = rig.google.requests.length;
    expect(await rig.connector.pollDue()).toEqual({ polled: 0, attention: false });
    expect(rig.google.requests.length).toBe(before);
    expect(rig.connector.setEnabled(id, true, OWNER).enabled).toBe(true);
    expect((await rig.poll(id)).outcome).toBe('ok');
    expect(() => rig.connector.setEnabled('00000000-0000-0000-0000-000000000000', true, OWNER)).toThrow(/does not exist/);
  });

  it('two polls of one connection never overlap: the second answers busy', async () => {
    const rig = start();
    const id = await rig.link();
    let release!: () => void;
    rig.google.gate = { path: '/labels', promise: new Promise<void>((resolve) => { release = resolve; }) };
    const first = rig.poll(id);
    await Promise.resolve();
    const second = await rig.poll(id);
    expect(second.outcome).toBe('busy');
    release();
    expect((await first).outcome).toBe('ok');
  });

  it('removing deletes the stored token, asks Google to revoke it and keeps what was captured', async () => {
    const rig = start();
    const id = await rig.link();
    labelled(rig.google, 't1', 'captured');
    await rig.poll(id);
    const removed = await rig.connector.remove(id, OWNER);
    expect(removed).toEqual({ removed: true, revoked: true });
    expect(rig.secrets.tokens.size).toBe(0);
    expect(rig.google.revoked).toEqual([FAKE_REFRESH_TOKEN]);
    expect(rig.connector.list().connections).toEqual([]);
    expect(rig.fx.count('mail_connections')).toBe(0);
    expect(rig.fx.count('mail_gmail_threads')).toBe(0);
    expect(rig.fx.count('mail_messages')).toBe(1);
    expect(rig.notes()).toBe(1);
    expect(rig.expected.at(-1)).toBe(false);
    // The revoke is the ONLY non-GET call and never touches Gmail.
    expect(rig.google.requests.filter((r) => r.method !== 'GET' && r.host === GMAIL_HOST)).toEqual([]);
  });

  it('still removes when Google cannot be reached to revoke', async () => {
    const rig = start();
    const id = await rig.link();
    rig.google.revokeStatus = 500;
    expect(await rig.connector.remove(id, OWNER)).toEqual({ removed: true, revoked: false });
    expect(rig.secrets.tokens.size).toBe(0);
  });

  it('limits the linked accounts', async () => {
    const rig = start();
    for (let i = 0; i < 5; i += 1) {
      rig.google.email = `acct${i}@example.test`;
      await rig.link();
    }
    rig.google.email = 'sixth@example.test';
    const started = rig.connector.startConsent({}, OWNER);
    const state = new URL(started.authorizationUrl).searchParams.get('state')!;
    expect((await rig.connector.authorizations.handleCallback({ state, code: 'code-ok', error: undefined })).result).not.toBe('authorized');
    expect(rig.connector.list().connections).toHaveLength(5);
    expect(rig.google.revoked).toHaveLength(1);
  });
});

describe('gmail connector: secrets and mail content stay out of every record', () => {
  it('no token, client secret, address, subject, message id or body appears in the audit rows, the connection view or the stored cursor', async () => {
    const rig = start();
    const id = await rig.link();
    const first = labelled(rig.google, 't1', 'BODY-MARKER text', { messageId: 'msgid-marker@mail.example.test' });
    await rig.poll(id);
    rig.google.validRefreshToken = null;
    await rig.poll(id);
    await rig.connector.remove(id, OWNER);
    const connectorRecords = JSON.stringify([rig.fx.outbox(), rig.fx.rows('SELECT * FROM mail_connections'), rig.fx.rows('SELECT * FROM mail_gmail_threads')]);
    for (const secret of [FAKE_REFRESH_TOKEN, FAKE_ACCESS_TOKEN, FAKE_CLIENT_SECRET, ADDRESS, 'owner@', 'SUBJECT-MARKER', 'BODY-MARKER', 'msgid-marker', first, 'Marker error text']) {
      expect(connectorRecords).not.toContain(secret);
    }
    const events = rig.fx.outbox().map((e) => e.event);
    expect(events).toContain('savesphere.mail-connector-polled');
    expect(events).toContain('savesphere.mail-connection-changed');
  });

  it('a quiet poll that found nothing is not audited (five-minute polls must not fill the log), but a poll that captured is', async () => {
    const rig = start();
    const id = await rig.link();
    await rig.poll(id);
    await rig.poll(id);
    const polled = (): number => rig.fx.outbox().filter((e) => e.event === 'savesphere.mail-connector-polled').length;
    expect(polled()).toBe(0);
    labelled(rig.google, 't1', 'x');
    rig.google.expireHistory();
    await rig.poll(id);
    expect(polled()).toBe(1);
    const row = JSON.parse(rig.fx.outbox().filter((e) => e.event === 'savesphere.mail-connector-polled')[0]!.payload_json) as Record<string, unknown>;
    expect(row).toMatchObject({ connection: id, trigger: 'owner', outcome: 'ok', captured: 1 });
  });
});

describe('gmail connector: the send grant (the email digest, Milestone 1041)', () => {
  const sendConsent = async (rig: Rig, id: string, code = 'send-code-ok'): Promise<{ url: URL; outcome: Awaited<ReturnType<GmailConnector['authorizations']['handleCallback']>>; status: ReturnType<GmailConnector['consentStatus']> }> => {
    const started = rig.connector.send.startConsent(id, OWNER);
    const url = new URL(started.authorizationUrl);
    const outcome = await rig.connector.authorizations.handleCallback({ state: url.searchParams.get('state')!, code, error: undefined });
    return { url, outcome, status: rig.connector.consentStatus(started.pendingId) };
  };

  it('the read link never asks for a send scope and the send consent asks for the send scope (and identity) only', async () => {
    const rig = start();
    const readUrl = new URL(rig.connector.startConsent({}, OWNER).authorizationUrl);
    expect(readUrl.searchParams.get('scope')).toBe(GMAIL_READONLY_SCOPE);
    expect(readUrl.searchParams.get('scope')).not.toMatch(/send|compose|modify/);
    const id = await rig.link();
    const { url } = await sendConsent(rig, id);
    const scopes = url.searchParams.get('scope')!.split(' ');
    expect(scopes).toContain('https://www.googleapis.com/auth/gmail.send');
    expect(scopes.filter((s) => s.includes('gmail.'))).toEqual(['https://www.googleapis.com/auth/gmail.send']);
    expect(url.searchParams.get('include_granted_scopes')).toBeNull();
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  });

  it('stores the send grant as a SECOND secret next to the read token, audits it and leaves the read grant alone', async () => {
    const rig = start();
    const id = await rig.link();
    expect(rig.connector.send.hasSendGrant(id)).toBe(false);
    const { outcome, status } = await sendConsent(rig, id);
    expect(outcome.result).toBe('authorized');
    expect(status.state).toBe('authorized');
    expect(rig.connector.send.hasSendGrant(id)).toBe(true);
    expect(rig.secrets.getToken(id)).toBe(FAKE_REFRESH_TOKEN);
    expect(rig.secrets.getToken(`send:${id}`)).toBe(FAKE_SEND_REFRESH_TOKEN);
    const granted = rig.fx.outbox().filter((e) => e.event === 'savesphere.mail-send-scope-granted');
    expect(granted).toHaveLength(1);
    expect(JSON.parse(granted[0]!.payload_json)).toMatchObject({ provider: 'gmail', connection: id });
    expect(JSON.stringify(rig.fx.outbox())).not.toMatch(/SEND-REFRESH-MARKER|SEND-ACCESS-MARKER|owner@example/);
    // The connection still polls with its read token.
    labelled(rig.google, 't1', 'hello');
    expect((await rig.poll(id)).counts).toMatchObject({ captured: 1 });
  });

  it('refuses a consent by a different account (account-mismatch), revokes what it was given and stores nothing', async () => {
    const rig = start();
    const id = await rig.link();
    rig.google.sendEmail = 'someone.else@example.test';
    const { status } = await sendConsent(rig, id);
    expect(status).toMatchObject({ state: 'failed', reason: 'account-mismatch' });
    expect(rig.connector.send.hasSendGrant(id)).toBe(false);
    expect(rig.google.revoked).toContain(FAKE_SEND_REFRESH_TOKEN);
    expect(rig.fx.outbox().filter((e) => e.event === 'savesphere.mail-send-scope-granted')).toEqual([]);
  });

  it('refuses a consent that did not grant the send scope, and one whose id token names no address', async () => {
    const rig = start();
    const id = await rig.link();
    rig.google.sendGrantedScope = 'openid https://www.googleapis.com/auth/userinfo.email';
    expect((await sendConsent(rig, id)).status.state).toBe('failed');
    expect(rig.connector.send.hasSendGrant(id)).toBe(false);
    rig.google.sendGrantedScope = 'https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly';
    expect((await sendConsent(rig, id)).status.state).toBe('failed');
    rig.google.sendGrantedScope = 'https://www.googleapis.com/auth/gmail.send openid';
    rig.google.sendEmail = null;
    expect((await sendConsent(rig, id)).status.state).toBe('failed');
    expect(rig.connector.send.hasSendGrant(id)).toBe(false);
  });

  it('opens the account for one send: the address is the provider\'s answer, and a digest goes through the real sender to the account itself', async () => {
    const rig = start();
    const id = await rig.link();
    await sendConsent(rig, id);
    const opened = await rig.connector.send.open(id);
    expect(opened).toMatchObject({ provider: 'gmail', address: ADDRESS });
    expect(await opened.getToken()).toBe(FAKE_SEND_ACCESS_TOKEN);
    const message = buildDigestMessage({ counts: DIGEST_EXAMPLE_COUNTS, hubUrl: 'https://hub.example.test' });
    if (typeof message === 'string') throw new Error(message);
    const result = await sendDigestViaGmail({ fetch: opened.fetch, apiBase: opened.apiBase, getToken: opened.getToken, accountAddress: opened.address, message, now: new Date(rig.fx.ctx.now()) });
    expect(result).toEqual({ status: 'sent' });
    expect(rig.google.sent).toHaveLength(1);
    const posts = rig.google.requests.filter((r) => r.method === 'POST' && r.host === GMAIL_HOST);
    expect(posts.map((r) => r.path)).toEqual(['/gmail/v1/users/me/messages/send']);
  });

  it('open refuses when there is no grant, when the account behind the connection changed, and when the send token was revoked', async () => {
    const rig = start();
    const id = await rig.link();
    await expect(rig.connector.send.open(id)).rejects.toMatchObject({ code: 'send-scope-missing' });
    await sendConsent(rig, id);
    rig.google.email = 'changed@example.test';
    await expect(rig.connector.send.open(id)).rejects.toMatchObject({ code: 'account-mismatch' });
    rig.google.email = ADDRESS;
    const opened = await rig.connector.send.open(id);
    rig.google.sendRefreshValid = false;
    await expect(opened.getToken()).rejects.toBeInstanceOf(DigestSendError);
    await expect(opened.getToken()).rejects.toMatchObject({ code: 'reauthorize-needed' });
    await expect(rig.connector.send.open('missing')).rejects.toMatchObject({ code: 'account-missing' });
  });

  it('revoking forgets the send token, asks Google to revoke it and audits it; the read token stays', async () => {
    const rig = start();
    const id = await rig.link();
    await sendConsent(rig, id);
    expect(await rig.connector.send.revoke(id, OWNER)).toEqual({ providerRevoked: true });
    expect(rig.connector.send.hasSendGrant(id)).toBe(false);
    expect(rig.google.revoked).toEqual([FAKE_SEND_REFRESH_TOKEN]);
    expect(rig.secrets.getToken(id)).toBe(FAKE_REFRESH_TOKEN);
    const revoked = rig.fx.outbox().filter((e) => e.event === 'savesphere.mail-send-scope-revoked');
    expect(revoked).toHaveLength(1);
    expect(JSON.parse(revoked[0]!.payload_json)).toMatchObject({ provider: 'gmail', connection: id, providerRevoked: true });
  });

  it('removing the connection also drops the send token', async () => {
    const rig = start();
    const id = await rig.link();
    await sendConsent(rig, id);
    await rig.connector.remove(id, OWNER);
    expect(rig.secrets.getToken(`send:${id}`)).toBeNull();
    expect(rig.google.revoked).toContain(FAKE_SEND_REFRESH_TOKEN);
  });
});

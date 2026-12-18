import { afterEach, describe, expect, it } from 'vitest';
import { GRAPH_CONSUMER_TENANT_ID } from '@dude-devtools/contracts/hub';
import type { GraphConsentRequest } from '@dude-devtools/contracts/hub';
import { openCaptureFixture } from '../../capture/capture-fixture.js';
import type { CaptureFixture } from '../../capture/capture-fixture.js';
import { createMailCaptureService } from '../mail-capture-service.js';
import type { MailParser } from '../mail-parser.js';
import { parsedMail } from '../mail-fixtures.js';
import { GraphRefusal, chatBodyText, createGraphConnector } from './graph-connector.js';
import type { GraphConnector, GraphConnectorDeps, GraphSecrets } from './graph-connector.js';
import { FAKE_GRAPH_ACCESS_MARKER, FAKE_GRAPH_REFRESH_TOKEN, FAKE_OBJECT_ID, FAKE_WORK_TENANT, FakeGraph, GRAPH_HOST, LOGIN_HOST } from './fake-graph.js';
import { MICROSOFT_GRAPH_ENDPOINTS } from './graph-oauth.js';
import { DigestSendError } from '../mail-send-access.js';
import { sendDigestViaGraph } from '../../notify/digest/graph-sender.js';
import { buildDigestMessage, DIGEST_EXAMPLE_COUNTS } from '../../notify/digest/digest-template.js';

const OWNER = { kind: 'owner' as const, id: 'owner-1' };
const CLIENT_ID = '22222222-3333-4444-5555-666666666666';
const SUBJECT = 'Quarterly numbers SUBJECT-MARKER';
const ADDRESS = 'owner@example.test';
const ORIGIN = 'https://hub.example.test';
const RECEIPTS = 'AAMk-receipts';

const rawOf = (messageId: string, body: string, options: { inReplyTo?: string; subject?: string } = {}): Uint8Array =>
  new TextEncoder().encode(`Message-ID: <${messageId}>\r\nSubject: ${options.subject ?? SUBJECT}\r\n${options.inReplyTo === undefined ? '' : `In-Reply-To: <${options.inReplyTo}>\r\nReferences: <${options.inReplyTo}>\r\n`}\r\n${body}\r\n`);

/** The mail parser worker stands in as a function that reads the few headers the raw messages above carry (the worker has its own specs). */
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

class MemorySecrets implements GraphSecrets {
  readonly tokens = new Map<string, string>();
  getToken(id: string): string | null { return this.tokens.get(id) ?? null; }
  putToken(id: string, token: string): void { this.tokens.set(id, token); }
  deleteToken(id: string): boolean { return this.tokens.delete(id); }
}

const open: CaptureFixture[] = [];
afterEach(() => { while (open.length > 0) open.pop()!.close(); });

type LinkInput = Partial<GraphConsentRequest>;

function start(options: { origin?: () => string | undefined; caps?: GraphConnectorDeps['caps'] } = {}) {
  const fx = openCaptureFixture();
  open.push(fx);
  let counter = 0;
  const mail = createMailCaptureService(fx.ctx, {
    items: fx.items, attachments: fx.attachments, docs: fx.docs, blobs: fx.blobs, makeBlockId: () => `gblk${(++counter).toString(36).padStart(5, '0')}`, parse: stubParser,
  });
  const graph = new FakeGraph();
  graph.email = ADDRESS;
  const secrets = new MemorySecrets();
  const expected: boolean[] = [];
  const connector: GraphConnector = createGraphConnector(fx.ctx, {
    mail, capture: fx.capture, origin: options.origin ?? (() => ORIGIN), secrets, fetch: graph.fetch, endpoints: MICROSOFT_GRAPH_ENDPOINTS, markSecretExpected: (e) => expected.push(e),
    sleep: () => Promise.resolve(), random: () => 0, ...(options.caps === undefined ? {} : { caps: options.caps }),
  });
  const rig = {
    fx, graph, secrets, connector, expected,
    start(input: LinkInput = {}) {
      return connector.startConsent({ clientId: CLIENT_ID, authority: 'consumers', ...input }, OWNER);
    },
    /** Personal by default; pass `work: true` for an employer account. */
    async link(input: LinkInput & { work?: boolean } = {}): Promise<string> {
      const { work, ...rest } = input;
      if (work === true) { graph.tenantId = FAKE_WORK_TENANT; } else { graph.tenantId = GRAPH_CONSUMER_TENANT_ID; }
      const started = rig.start(work === true ? { authority: 'organizations', acknowledgedEmployerPolicy: true, ...rest } : rest);
      const state = new URL(started.authorizationUrl).searchParams.get('state')!;
      const outcome = await connector.authorizations.handleCallback({ state, code: 'code-ok', error: undefined });
      expect(outcome.result).toBe('authorized');
      const status = connector.consentStatus(started.pendingId);
      expect(status.state).toBe('authorized');
      return status.connectionId!;
    },
    poll: (id: string) => connector.pollNow(id, OWNER),
    notes: () => fx.count('items'),
    view: () => connector.list().connections[0]!,
    changes: () => fx.outbox().filter((e) => e.event === 'savesphere.mail-connection-changed').map((e) => JSON.parse(e.payload_json) as Record<string, unknown>),
    polled: () => fx.outbox().filter((e) => e.event === 'savesphere.mail-connector-polled').map((e) => JSON.parse(e.payload_json) as Record<string, unknown>),
    everything: () => JSON.stringify([fx.outbox(), connector.list()]),
  };
  return rig;
}

let mailCounter = 0;
const addMail = (graph: FakeGraph, body: string, extra: { folderId?: string; categories?: string[]; inReplyTo?: string; messageId?: string; received?: string; isDraft?: boolean } = {}) => {
  mailCounter += 1;
  const messageId = extra.messageId ?? `msg${mailCounter}@mail.example.test`;
  return graph.addMessage({
    raw: rawOf(messageId, body, extra.inReplyTo === undefined ? {} : { inReplyTo: extra.inReplyTo }), ...(extra.folderId === undefined ? {} : { folderId: extra.folderId }),
    ...(extra.categories === undefined ? {} : { categories: extra.categories }), ...(extra.received === undefined ? {} : { received: extra.received }), ...(extra.isDraft === undefined ? {} : { isDraft: extra.isDraft }),
  });
};

describe('graph connector: linking', () => {
  it('links a personal account without Chat.Read, reads the account kind from the id token, stores the token and only ever reads the profile and folder', async () => {
    const rig = start();
    rig.graph.tenantId = GRAPH_CONSUMER_TENANT_ID;
    const started = rig.start();
    const url = new URL(started.authorizationUrl);
    expect(url.origin + url.pathname).toBe('https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize');
    const scopes = url.searchParams.get('scope')!.split(' ');
    expect(scopes).toEqual(['openid', 'offline_access', 'User.Read', 'Notes.Read', 'Mail.Read']);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('client_id')).toBe(CLIENT_ID);
    expect(started.redirectUri).toBe(`${ORIGIN}/api/v1/savesphere/mail/microsoft/callback`);
    expect(rig.connector.authorizations.waiting()).toBe(true);
    const state = url.searchParams.get('state')!;
    expect((await rig.connector.authorizations.handleCallback({ state, code: 'code-ok', error: undefined })).result).toBe('authorized');

    const view = rig.view();
    expect(view).toMatchObject({ provider: 'microsoft', accountKind: 'personal', tenantId: GRAPH_CONSUMER_TENANT_ID, authority: 'consumers', clientId: CLIENT_ID, folderId: 'inbox', category: null, teams: false, teamsAvailable: false, employerPolicyAcknowledged: false, enabled: true, state: 'never-polled' });
    expect(view.accountHint).not.toContain(ADDRESS);
    expect(rig.secrets.getToken(view.id)).toBe(FAKE_GRAPH_REFRESH_TOKEN);
    expect(rig.expected).toEqual([true]);
    expect(rig.changes()).toEqual([expect.objectContaining({ connection: view.id, change: 'linked', provider: 'microsoft', accountKind: 'personal', employer: false })]);
    expect(rig.graph.graphRequests().map((r) => `${r.method} ${r.path}`)).toEqual(['GET /v1.0/me', 'GET /v1.0/me/mailFolders/inbox']);
  });

  it('links a work account (account kind from tid), asks Chat.Read only because Teams was chosen, and records the employer acknowledgement', async () => {
    const rig = start();
    const started = rig.start({ authority: 'organizations', acknowledgedEmployerPolicy: true, teams: true });
    expect(new URL(started.authorizationUrl).searchParams.get('scope')!.split(' ')).toContain('Chat.Read');
    rig.graph.tenantId = FAKE_WORK_TENANT;
    const state = new URL(started.authorizationUrl).searchParams.get('state')!;
    await rig.connector.authorizations.handleCallback({ state, code: 'code-ok', error: undefined });
    expect(rig.view()).toMatchObject({ accountKind: 'work', tenantId: FAKE_WORK_TENANT, authority: 'organizations', teams: true, teamsAvailable: true, employerPolicyAcknowledged: true });

    const noTeams = start();
    const s2 = noTeams.start({ authority: 'organizations', acknowledgedEmployerPolicy: true });
    expect(new URL(s2.authorizationUrl).searchParams.get('scope')).not.toContain('Chat.Read');
  });

  it('refuses an employer authority without the acknowledgement, with a closed reason and no consent waiting', () => {
    const rig = start();
    for (const authority of ['organizations', 'common'] as const) {
      const error = (() => { try { rig.start({ authority }); } catch (e) { return e; } return null; })();
      expect(error).toBeInstanceOf(GraphRefusal);
      expect(error).toMatchObject({ status: 400, reason: 'employer-policy-unacknowledged' });
      expect(() => rig.start({ authority, acknowledgedEmployerPolicy: false })).toThrow(/acknowledgement/);
    }
    expect(rig.connector.authorizations.waiting()).toBe(false);
    expect(() => rig.start({ authority: 'consumers' })).not.toThrow();
  });

  it('refuses Teams for a personal authority and for an account that turns out to be personal', async () => {
    const rig = start();
    expect(() => rig.start({ authority: 'consumers', teams: true })).toThrow(expect.objectContaining({ reason: 'teams-not-supported' }));
    expect(() => rig.start({ authority: 'common', acknowledgedEmployerPolicy: true, teams: true })).toThrow(expect.objectContaining({ reason: 'teams-not-supported' }));
    const id = await rig.link();
    expect(() => rig.connector.setTeams(id, { enabled: true }, OWNER)).toThrow(expect.objectContaining({ status: 400, reason: 'teams-not-supported' }));
    expect(rig.connector.setTeams(id, { enabled: false }, OWNER).teams).toBe(false);
  });

  it('turning Teams on for a work account linked without Chat.Read needs a new consent', async () => {
    const rig = start();
    const id = await rig.link({ work: true });
    expect(rig.view()).toMatchObject({ teams: false, teamsAvailable: false });
    expect(() => rig.connector.setTeams(id, { enabled: true }, OWNER)).toThrow(expect.objectContaining({ reason: 'teams-consent-needed' }));
  });

  it('an administrator refusal, at the token endpoint or on the callback, is the closed admin-consent-required and stores nothing', async () => {
    const rig = start();
    const started = rig.start({ authority: 'organizations', acknowledgedEmployerPolicy: true });
    rig.graph.exchangeRefusal = { error: 'invalid_grant', codes: [65001] };
    const state = new URL(started.authorizationUrl).searchParams.get('state')!;
    const outcome = await rig.connector.authorizations.handleCallback({ state, code: 'code-ok', error: undefined });
    expect(outcome.result).not.toBe('authorized');
    expect(rig.connector.consentStatus(started.pendingId)).toEqual({ state: 'failed', reason: 'admin-consent-required', connectionId: null });
    expect(rig.connector.list().connections).toEqual([]);
    expect(rig.secrets.tokens.size).toBe(0);

    const second = rig.start({ authority: 'organizations', acknowledgedEmployerPolicy: true });
    const state2 = new URL(second.authorizationUrl).searchParams.get('state')!;
    await rig.connector.authorizations.handleCallback({ state: state2, code: undefined, error: 'access_denied', errorDescription: 'AADSTS90094: An administrator must grant permission. Trace ID: x' });
    expect(rig.connector.consentStatus(second.pendingId)).toMatchObject({ state: 'failed', reason: 'admin-consent-required' });

    const third = rig.start();
    const state3 = new URL(third.authorizationUrl).searchParams.get('state')!;
    await rig.connector.authorizations.handleCallback({ state: state3, code: undefined, error: 'access_denied', errorDescription: 'The user declined.' });
    expect(rig.connector.consentStatus(third.pendingId)).toMatchObject({ state: 'failed', reason: 'declined' });
  });

  it('refuses a consent that grants an extra scope or no refresh token and leaves no connection', async () => {
    for (const mutate of [(g: FakeGraph) => { g.returnRefreshToken = false; }, (g: FakeGraph) => { g.grantedScope = 'Mail.Read Mail.ReadWrite'; }]) {
      const rig = start();
      mutate(rig.graph);
      const started = rig.start();
      const state = new URL(started.authorizationUrl).searchParams.get('state')!;
      expect((await rig.connector.authorizations.handleCallback({ state, code: 'code-ok', error: undefined })).result).not.toBe('authorized');
      expect(rig.connector.list().connections).toEqual([]);
      expect(rig.secrets.tokens.size).toBe(0);
    }
  });

  it('needs a public Hub origin to start, and the list shows the redirect URI to register', () => {
    const rig = start({ origin: () => undefined });
    expect(() => rig.start()).toThrow(expect.objectContaining({ status: 409, reason: 'unavailable' }));
    expect(rig.connector.list().redirectUri).toBeNull();
    expect(start().connector.list()).toMatchObject({ redirectUri: `${ORIGIN}/api/v1/savesphere/mail/microsoft/callback`, defaultFolder: 'inbox', pollIntervalMinutes: 5, maxConnections: 5 });
  });

  it('keeps ONE connection per account (a relink), and at most five accounts', async () => {
    const rig = start();
    const id = await rig.link();
    expect(await rig.link()).toBe(id);
    expect(rig.connector.list().connections).toHaveLength(1);
    for (let i = 1; i < 5; i += 1) {
      rig.graph.objectId = `aaaaaaaa-bbbb-cccc-dddd-00000000000${i}`;
      await rig.link();
    }
    expect(rig.connector.list().connections).toHaveLength(5);
    rig.graph.objectId = 'aaaaaaaa-bbbb-cccc-dddd-0000000000ff';
    const started = rig.start();
    const state = new URL(started.authorizationUrl).searchParams.get('state')!;
    await rig.connector.authorizations.handleCallback({ state, code: 'code-ok', error: undefined });
    expect(rig.connector.consentStatus(started.pendingId)).toMatchObject({ state: 'failed', reason: 'limit-reached' });
    expect(rig.connector.list().connections).toHaveLength(5);
    expect(FAKE_OBJECT_ID).toBeTruthy();
  });

  it('a watch of a folder that does not exist fails the link with folder-not-found', async () => {
    const rig = start();
    rig.graph.tenantId = GRAPH_CONSUMER_TENANT_ID;
    const started = rig.start({ folderId: 'AAMk-nope' });
    const state = new URL(started.authorizationUrl).searchParams.get('state')!;
    await rig.connector.authorizations.handleCallback({ state, code: 'code-ok', error: undefined });
    expect(rig.connector.consentStatus(started.pendingId)).toMatchObject({ state: 'failed', reason: 'folder-not-found' });
    expect(rig.secrets.tokens.size).toBe(0);
  });
});

describe('graph connector: the folder watch', () => {
  it('first run walks the folder in pages, a later run reads from the delta link, and a 410 resyncs without duplicates', async () => {
    const rig = start();
    const id = await rig.link({ folderId: RECEIPTS });
    rig.graph.pageSize = 2;
    for (let i = 0; i < 3; i += 1) addMail(rig.graph, `receipt ${i}`, { folderId: RECEIPTS });
    addMail(rig.graph, 'elsewhere'); // the Inbox is not watched

    const first = await rig.poll(id);
    expect(first).toMatchObject({ outcome: 'ok', counts: { mode: 'initial', captured: 3, duplicates: 0 } });
    expect(rig.fx.count('mail_messages')).toBe(3);
    expect(rig.notes()).toBe(3);
    const paths = rig.graph.graphRequests().map((r) => r.path);
    expect(paths.filter((p) => p.endsWith('/messages/delta'))).toHaveLength(2);
    expect(paths.filter((p) => p.endsWith('/$value'))).toHaveLength(3);
    expect(rig.view()).toMatchObject({ state: 'ok', lastError: null, folderName: 'Receipts' });
    expect(rig.fx.rows<{ channel: string; source: string }>('SELECT DISTINCT channel, source FROM capture_events WHERE channel = ?', 'graph-mail')).toEqual([{ channel: 'graph-mail', source: 'personal' }]);

    addMail(rig.graph, 'receipt 3', { folderId: RECEIPTS });
    const second = await rig.poll(id);
    expect(second.counts).toMatchObject({ mode: 'incremental', captured: 1, duplicates: 0 });
    const auditRows = rig.polled().length;
    const quiet = await rig.poll(id);
    expect(quiet.counts).toMatchObject({ mode: 'incremental', captured: 0, duplicates: 0, skipped: 0 });
    expect(rig.polled()).toHaveLength(auditRows); // a quiet poll writes no audit row

    rig.graph.expireDelta();
    const resync = await rig.poll(id);
    expect(resync).toMatchObject({ outcome: 'ok', counts: { mode: 'resync', captured: 0, duplicates: 4 } });
    expect(rig.fx.count('mail_messages')).toBe(4);
    expect(rig.notes()).toBe(4);
    expect((await rig.poll(id)).counts).toMatchObject({ mode: 'incremental', captured: 0 });
  });

  it('the Inbox starts from now by default, includeExisting reaches back, drafts and removed mail are skipped', async () => {
    const rig = start();
    addMail(rig.graph, 'old one', { received: '2026-10-01T00:00:00Z' });
    const id = await rig.link();
    addMail(rig.graph, 'new one');
    addMail(rig.graph, 'a draft', { isDraft: true });
    const gone = addMail(rig.graph, 'deleted before the poll');
    rig.graph.remove(gone.id);
    expect((await rig.poll(id)).counts).toMatchObject({ mode: 'initial', captured: 1, skipped: 1 });

    const back = start();
    addMail(back.graph, 'old one', { received: '2026-10-01T00:00:00Z' });
    const bid = await back.link({ includeExisting: true });
    expect((await back.poll(bid)).counts).toMatchObject({ captured: 1 });
  });

  it('a folder with a category keeps only the categorised mail', async () => {
    const rig = start();
    const id = await rig.link({ folderId: RECEIPTS, category: 'Keep' });
    addMail(rig.graph, 'keep me', { folderId: RECEIPTS, categories: ['keep'] });
    addMail(rig.graph, 'not me', { folderId: RECEIPTS, categories: ['Other'] });
    addMail(rig.graph, 'nor me', { folderId: RECEIPTS });
    expect((await rig.poll(id)).counts).toMatchObject({ captured: 1 });
    expect(rig.notes()).toBe(1);
  });

  it('the whole thread becomes one note, and capturing it again (a changed watch, a replay) adds nothing', async () => {
    const rig = start();
    const id = await rig.link({ folderId: RECEIPTS });
    addMail(rig.graph, 'the question', { folderId: RECEIPTS, messageId: 'root@mail.example.test' });
    addMail(rig.graph, 'the answer', { folderId: RECEIPTS, messageId: 'reply@mail.example.test', inReplyTo: 'root@mail.example.test' });
    expect((await rig.poll(id)).counts).toMatchObject({ captured: 2 });
    expect(rig.fx.count('mail_messages')).toBe(2);
    expect(rig.notes()).toBe(1);

    rig.connector.setWatch(id, { folderId: RECEIPTS, category: null }, OWNER);
    const replay = await rig.poll(id);
    expect(replay.counts).toMatchObject({ mode: 'initial', captured: 0, duplicates: 2 });
    expect(rig.fx.count('mail_messages')).toBe(2);
    expect(rig.notes()).toBe(1);
  });

  it('a work account captures with the source work:<tenant id>', async () => {
    const rig = start();
    const id = await rig.link({ work: true, folderId: RECEIPTS });
    addMail(rig.graph, 'work mail', { folderId: RECEIPTS });
    await rig.poll(id);
    expect(rig.fx.rows<{ source: string }>('SELECT DISTINCT source FROM capture_events WHERE channel = ?', 'graph-mail')).toEqual([{ source: `work:${FAKE_WORK_TENANT}` }]);
  });

  it('Microsoft rotates the refresh token: the new one is stored on every refresh, so the next poll still works', async () => {
    const rig = start();
    const id = await rig.link({ folderId: RECEIPTS });
    for (let i = 0; i < 3; i += 1) {
      addMail(rig.graph, `receipt ${i}`, { folderId: RECEIPTS });
      expect((await rig.poll(id)).outcome).toBe('ok');
      expect(rig.secrets.getToken(id)).toBe(rig.graph.issuedRefreshTokens.at(-1));
    }
    expect(rig.graph.issuedRefreshTokens.length).toBe(4);
  });

  it('a per-run cap ends a run partial and the next run finishes without skipping or duplicating', async () => {
    const rig = start({ caps: { messages: 2 } });
    const id = await rig.link({ folderId: RECEIPTS });
    rig.graph.pageSize = 2;
    for (let i = 0; i < 5; i += 1) addMail(rig.graph, `receipt ${i}`, { folderId: RECEIPTS });
    expect((await rig.poll(id)).outcome).toBe('partial');
    expect(rig.view().state).toBe('partial');
    expect(rig.fx.count('mail_messages')).toBe(2);
    let guard = 0;
    while (rig.view().state === 'partial' && guard < 6) { await rig.poll(id); guard += 1; }
    expect(rig.view().state).toBe('ok');
    expect(rig.fx.count('mail_messages')).toBe(5);
    expect(rig.notes()).toBe(5);
  });
});

describe('graph connector: the category watch', () => {
  it('polls by category from a high-water mark and sees a category applied to an OLD message', async () => {
    const rig = start();
    const id = await rig.link({ category: 'SaveSphere', folderId: undefined });
    expect(rig.view()).toMatchObject({ folderId: null, category: 'SaveSphere' });
    addMail(rig.graph, 'tagged from the start', { categories: ['SaveSphere'], received: '2026-09-01T00:00:00Z' });
    const untagged = addMail(rig.graph, 'tagged later', { received: '2026-08-01T00:00:00Z' });
    addMail(rig.graph, 'never tagged');
    expect((await rig.poll(id)).counts).toMatchObject({ mode: 'category', captured: 1 });

    rig.graph.touch(untagged.id, { addCategory: 'SaveSphere' });
    expect((await rig.poll(id)).counts).toMatchObject({ mode: 'category', captured: 1, duplicates: 0 });
    expect(rig.fx.count('mail_messages')).toBe(2);
    expect((await rig.poll(id)).counts).toMatchObject({ captured: 0, duplicates: 0 });
    const filter = rig.graph.graphRequests().filter((r) => r.path === '/v1.0/me/messages').at(-1)!.query.get('$filter')!;
    expect(filter).toContain("categories/any(c:c eq 'SaveSphere')");
    expect(filter).toContain('lastModifiedDateTime ge');
  });
});

describe('graph connector: Teams', () => {
  it('captures the work self-chat as notes with a stable key per message, never twice, from the 48:notes chat', async () => {
    const rig = start();
    const id = await rig.link({ work: true, teams: true, folderId: RECEIPTS, includeExisting: true });
    rig.graph.addChatMessage('<p>remember the <b>milk</b></p>', { html: true, id: 'chat-1' });
    rig.graph.addChatMessage('second thought', { id: 'chat-2' });
    rig.graph.addChatMessage('system noise', { id: 'chat-3', messageType: 'systemEventMessage' });
    const result = await rig.poll(id);
    expect(result.counts).toMatchObject({ teams: 2 });
    expect(rig.view()).toMatchObject({ state: 'ok', teams: true, teamsError: null });
    expect(rig.fx.rows<{ source_meta: string }>('SELECT source_meta FROM items WHERE source_meta LIKE ?', '%teams%').map((r) => (JSON.parse(r.source_meta) as { account: string }).account)).toEqual([`work:${FAKE_WORK_TENANT}`, `work:${FAKE_WORK_TENANT}`]);
    expect(rig.notes()).toBe(2);
    expect(rig.graph.graphRequests().some((r) => r.path === '/v1.0/me/chats/48:notes')).toBe(true);

    expect((await rig.poll(id)).counts).toMatchObject({ teams: 0, duplicates: 0 });
    // The owner edits a message: it is seen again (its modified time moved) and the stable key makes it a replay, not a second note.
    rig.graph.editChatMessage('chat-1', 'remember the oat milk');
    expect((await rig.poll(id)).counts).toMatchObject({ teams: 0, duplicates: 1 });
    expect(rig.notes()).toBe(2);
  });

  it('finds the self-chat through the member list when 48:notes is unavailable, and records teams-chat-not-found without stopping the mail poll', async () => {
    const rig = start();
    const id = await rig.link({ work: true, teams: true, folderId: RECEIPTS, includeExisting: true });
    rig.graph.chat = 'members';
    rig.graph.addChatMessage('via members', { id: 'chat-1' });
    addMail(rig.graph, 'mail still flows', { folderId: RECEIPTS });
    expect((await rig.poll(id)).counts).toMatchObject({ captured: 1, teams: 1 });

    const none = start();
    const nid = await none.link({ work: true, teams: true, folderId: RECEIPTS, includeExisting: true });
    none.graph.chat = 'none';
    addMail(none.graph, 'mail still flows', { folderId: RECEIPTS });
    const result = await none.poll(nid);
    expect(result).toMatchObject({ outcome: 'ok', counts: { captured: 1, teams: 0 } });
    expect(none.view()).toMatchObject({ state: 'ok', teamsError: 'teams-chat-not-found' });
  });

  it('a refused chat read is teams-forbidden and leaves the mail poll healthy', async () => {
    const rig = start();
    const id = await rig.link({ work: true, teams: true, folderId: RECEIPTS, includeExisting: true });
    rig.graph.failures.set('/me/chats', [{ status: 403 }, { status: 403 }]);
    expect((await rig.poll(id)).outcome).toBe('ok');
    expect(rig.view()).toMatchObject({ state: 'ok', lastError: null, teamsError: 'teams-forbidden' });
  });

  it('Teams off means no chat request is made, and turning it on starts from now unless asked otherwise', async () => {
    const rig = start();
    const id = await rig.link({ work: true, teams: true, folderId: RECEIPTS, includeExisting: true });
    rig.connector.setTeams(id, { enabled: false }, OWNER);
    await rig.poll(id);
    expect(rig.graph.graphRequests().some((r) => r.path.includes('/chats'))).toBe(false);
    rig.graph.addChatMessage('before turning on', { id: 'old', modified: '2026-10-01T00:00:00Z' });
    expect(rig.connector.setTeams(id, { enabled: true }, OWNER).teams).toBe(true);
    rig.graph.addChatMessage('after', { id: 'new' });
    expect((await rig.poll(id)).counts).toMatchObject({ teams: 1 });
    expect(rig.changes().map((c) => c['change'])).toEqual(expect.arrayContaining(['teams-disabled', 'teams-enabled']));
  });

  it('chatBodyText strips tags and decodes entities', () => {
    expect(chatBodyText({ contentType: 'html', content: '<p>a &amp; b</p><div>c&nbsp;d<br>e</div>' })).toBe('a & b\nc d\ne');
    expect(chatBodyText({ contentType: 'text', content: '  plain <not a tag>  ' })).toBe('plain <not a tag>');
  });

  it('chatBodyText leaves no tag behind from nested or unbalanced markup, and stays fast on a long run of "<"', () => {
    expect(chatBodyText({ contentType: 'html', content: '<<b>script>alert(1)</b>' })).not.toContain('<script');
    expect(chatBodyText({ contentType: 'html', content: '<scr<b>ipt>x</scr<i>ipt>' })).not.toMatch(/<\/?script/);
    expect(chatBodyText({ contentType: 'html', content: 'a < b and no close' })).toBe('a < b and no close');
    const start = performance.now();
    chatBodyText({ contentType: 'html', content: '<'.repeat(100_000) });
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe('graph connector: failures', () => {
  it('only ever sends GET to Graph, only to the one host, and POSTs only to the token endpoint', async () => {
    const rig = start();
    const id = await rig.link({ work: true, teams: true, folderId: RECEIPTS, includeExisting: true });
    addMail(rig.graph, 'one', { folderId: RECEIPTS });
    rig.graph.addChatMessage('chat', { id: 'c1' });
    await rig.poll(id);
    await rig.connector.listFolders(id);
    await rig.connector.remove(id, OWNER);
    expect(rig.graph.requests.every((r) => r.host === GRAPH_HOST || r.host === LOGIN_HOST)).toBe(true);
    expect(rig.graph.requestsTo(GRAPH_HOST).every((r) => r.method === 'GET')).toBe(true);
    expect(rig.graph.requestsTo(LOGIN_HOST).every((r) => r.method === 'POST')).toBe(true);
    expect(rig.graph.requestsTo(GRAPH_HOST).length).toBeGreaterThan(5);
  });

  it('leaks no token, address, subject, message id or body into the audit outbox or the connection list', async () => {
    const rig = start();
    const id = await rig.link({ work: true, teams: true, folderId: RECEIPTS, includeExisting: true });
    const message = addMail(rig.graph, 'BODY-MARKER secret body', { folderId: RECEIPTS });
    rig.graph.addChatMessage('CHAT-MARKER', { id: 'chat-leak' });
    await rig.poll(id);
    rig.graph.failures.set('/me/mailFolders', [{ status: 403 }]);
    await rig.poll(id);
    const text = rig.everything();
    for (const secret of [FAKE_GRAPH_REFRESH_TOKEN, FAKE_GRAPH_ACCESS_MARKER, ...rig.graph.issuedRefreshTokens, ...rig.graph.issuedAccessTokens, ADDRESS, 'SUBJECT-MARKER', 'BODY-MARKER', 'CHAT-MARKER', message.id, 'chat-leak']) {
      expect(text, secret).not.toContain(secret);
    }
  });

  it('429, 5xx and network errors back off, doubling up to an hour, and the sweep waits for the time', async () => {
    const rig = start();
    const id = await rig.link({ folderId: RECEIPTS });
    const waits: number[] = [];
    for (const failure of [{ status: 429, retry: true }, { status: 503, retry: true }, { status: 0, retry: false }]) {
      rig.graph.failures.set('/me/mailFolders', Array.from({ length: failure.retry ? 8 : 1 }, () => ({ status: failure.status })));
      const result = await rig.poll(id);
      expect(result.outcome).toBe('backoff');
      waits.push(Date.parse(rig.view().nextPollAt!) - rig.fx.now());
      rig.graph.failures.clear();
    }
    expect(waits).toEqual([5 * 60_000, 10 * 60_000, 20 * 60_000]);
    expect(rig.view()).toMatchObject({ state: 'backoff', lastError: 'unavailable' });
    const before = rig.graph.requests.length;
    expect(await rig.connector.pollDue()).toEqual({ polled: 0, attention: false });
    expect(rig.graph.requests.length).toBe(before);
    rig.fx.advance(21 * 60_000);
    expect((await rig.connector.pollDue()).polled).toBe(1);
    expect(rig.view()).toMatchObject({ state: 'ok', lastError: null, nextPollAt: null });
  });

  it('a 429 is rate-limited, and the Retry-After header is honoured by the client before giving up', async () => {
    const rig = start();
    const id = await rig.link({ folderId: RECEIPTS });
    rig.graph.failures.set('/me/mailFolders', Array.from({ length: 8 }, () => ({ status: 429, headers: { 'retry-after': '1' } })));
    await rig.poll(id);
    expect(rig.view()).toMatchObject({ state: 'backoff', lastError: 'rate-limited' });
  });

  it('a revoked grant is reauthorize-needed: no retry, the sweep leaves it alone, relinking restores it', async () => {
    const rig = start();
    const id = await rig.link({ folderId: RECEIPTS });
    rig.graph.revokeAll();
    await rig.poll(id);
    expect(rig.view()).toMatchObject({ state: 'error', lastError: 'reauthorize-needed', nextPollAt: null });
    const before = rig.graph.requests.length;
    expect(await rig.connector.pollDue()).toEqual({ polled: 0, attention: false });
    expect(rig.graph.requests.length).toBe(before);
    expect(rig.changes().map((c) => c['change'])).toContain('reauthorize-needed');
    await rig.link({ folderId: RECEIPTS });
    expect((await rig.poll(id)).outcome).toBe('ok');
  });

  it('an administrator block on the mailbox is admin-consent-required, a missing folder is folder-not-found, an unreadable token store is secret-unreadable', async () => {
    const admin = start();
    const aid = await admin.link({ work: true, folderId: RECEIPTS });
    admin.graph.failures.set('/me/mailFolders', [{ status: 403 }]);
    await admin.poll(aid);
    expect(admin.view()).toMatchObject({ state: 'error', lastError: 'admin-consent-required' });

    const gone = start();
    const gid = await gone.link({ folderId: RECEIPTS });
    gone.connector.setWatch(gid, { folderId: 'AAMk-nope', category: null }, OWNER);
    await gone.poll(gid);
    expect(gone.view()).toMatchObject({ state: 'error', lastError: 'folder-not-found' });

    const secret = start();
    const sid = await secret.link({ folderId: RECEIPTS });
    secret.secrets.getToken = () => { throw new Error('boom DPAPI'); };
    await secret.poll(sid);
    expect(secret.view()).toMatchObject({ lastError: 'secret-unreadable' });
  });

  it('a client the app registration no longer accepts is client-rejected (not retried)', async () => {
    const rig = start();
    const id = await rig.link({ folderId: RECEIPTS });
    rig.graph.failures.set(`/consumers/oauth2/v2.0/token`, [{ status: 400, body: { error: 'unauthorized_client', error_codes: [700016] } }]);
    await rig.poll(id);
    expect(rig.view()).toMatchObject({ state: 'error', lastError: 'client-rejected', nextPollAt: null });
  });
});

describe('graph connector: management', () => {
  it('changing the watch starts over, disabling stops polling, enabling resumes, an unknown id is refused', async () => {
    const rig = start();
    const id = await rig.link({ folderId: RECEIPTS });
    addMail(rig.graph, 'receipt', { folderId: RECEIPTS });
    addMail(rig.graph, 'archive', { folderId: 'AAMk-archive' });
    await rig.poll(id);
    expect(rig.fx.count('mail_messages')).toBe(1);
    const changed = rig.connector.setWatch(id, { folderId: 'AAMk-archive', category: null, includeExisting: true }, OWNER);
    expect(changed).toMatchObject({ folderId: 'AAMk-archive', state: 'never-polled' });
    expect((await rig.poll(id)).counts).toMatchObject({ mode: 'initial', captured: 1 });
    expect(() => rig.connector.setWatch(id, { folderId: null, category: null }, OWNER)).toThrow(/Choose a folder/);
    expect(() => rig.connector.setWatch(id, { folderId: 'bad id with spaces', category: null }, OWNER)).toThrow(/not valid/);

    expect(rig.connector.setEnabled(id, false, OWNER).enabled).toBe(false);
    expect((await rig.poll(id)).outcome).toBe('disabled');
    const before = rig.graph.requests.length;
    expect(await rig.connector.pollDue()).toEqual({ polled: 0, attention: false });
    expect(rig.graph.requests.length).toBe(before);
    expect(rig.connector.setEnabled(id, true, OWNER).enabled).toBe(true);
    expect((await rig.poll(id)).outcome).toBe('ok');
    expect(() => rig.connector.setEnabled('00000000-0000-0000-0000-000000000000', true, OWNER)).toThrow(/does not exist/);
  });

  it('lists the mailbox folders (with children), and removing deletes the token and the row but keeps what was captured', async () => {
    const rig = start();
    const id = await rig.link({ folderId: RECEIPTS });
    expect(await rig.connector.listFolders(id)).toEqual({
      folders: [
        { id: 'AAMk-inbox', name: 'Inbox', parentId: null, totalItems: 0 }, { id: 'AAMk-archive', name: 'Archive', parentId: null, totalItems: 0 }, { id: RECEIPTS, name: 'Receipts', parentId: 'AAMk-archive', totalItems: 0 },
      ],
      truncated: false,
    });
    addMail(rig.graph, 'captured', { folderId: RECEIPTS });
    await rig.poll(id);
    expect(await rig.connector.remove(id, OWNER)).toEqual({ removed: true });
    expect(rig.secrets.tokens.size).toBe(0);
    expect(rig.connector.list().connections).toEqual([]);
    expect(rig.fx.count('mail_graph_connections')).toBe(0);
    expect(rig.fx.count('mail_messages')).toBe(1);
    expect(rig.expected.at(-1)).toBe(false);
    expect(rig.changes().map((c) => c['change'])).toContain('removed');
  });

  it('two polls of one connection never overlap: the second answers busy', async () => {
    const rig = start();
    const id = await rig.link({ folderId: RECEIPTS });
    const first = rig.poll(id);
    const second = await rig.poll(id);
    expect(second.outcome).toBe('busy');
    expect((await first).outcome).toBe('ok');
  });
});

describe('graph connector: the send grant (the email digest, Milestone 1041)', () => {
  type Rig = ReturnType<typeof start>;
  /** Graph's own `/me` id is the account's object id (the fake defaults to a different one). */
  const linked = async (rig: Rig, options: { work?: boolean } = {}): Promise<string> => { rig.graph.meId = rig.graph.objectId; return rig.link(options); };
  const sendConsent = async (rig: Rig, id: string) => {
    const started = rig.connector.send.startConsent(id, OWNER);
    const url = new URL(started.authorizationUrl);
    const outcome = await rig.connector.authorizations.handleCallback({ state: url.searchParams.get('state')!, code: 'code-ok', error: undefined });
    return { url, outcome, status: rig.connector.consentStatus(started.pendingId) };
  };

  it('the read link never asks for Mail.Send and the send consent asks for Mail.Send and the identity scopes only', async () => {
    const rig = start();
    expect(new URL(rig.start().authorizationUrl).searchParams.get('scope')).not.toMatch(/Send|ReadWrite/);
    const id = await linked(rig);
    const { url } = await sendConsent(rig, id);
    const scopes = url.searchParams.get('scope')!.split(' ');
    expect(scopes).toContain('Mail.Send');
    expect(scopes).not.toContain('Mail.Read');
    expect(scopes.filter((s) => /^Mail\./.test(s))).toEqual(['Mail.Send']);
  });

  it('stores the send grant as a second secret, audits it and leaves the read token alone', async () => {
    const rig = start();
    const id = await linked(rig);
    const readToken = rig.secrets.getToken(id);
    expect(rig.connector.send.hasSendGrant(id)).toBe(false);
    const { status } = await sendConsent(rig, id);
    expect(status.state).toBe('authorized');
    expect(rig.connector.send.hasSendGrant(id)).toBe(true);
    expect(rig.secrets.getToken(id)).toBe(readToken);
    expect(rig.secrets.getToken(`send:${id}`)).not.toBeNull();
    const granted = rig.fx.outbox().filter((e) => e.event === 'savesphere.mail-send-scope-granted');
    expect(granted).toHaveLength(1);
    expect(JSON.parse(granted[0]!.payload_json)).toMatchObject({ provider: 'microsoft', connection: id });
    expect(JSON.stringify(rig.fx.outbox())).not.toMatch(/REFRESH-MARKER|ACCESS-MARKER|owner@example/);
  });

  it('refuses a consent by a different account (account-mismatch) and a grant without Mail.Send, and stores nothing', async () => {
    const rig = start();
    const id = await linked(rig);
    rig.graph.objectId = 'ffffffff-bbbb-cccc-dddd-eeeeeeeeeeee';
    expect((await sendConsent(rig, id)).status).toMatchObject({ state: 'failed', reason: 'account-mismatch' });
    expect(rig.connector.send.hasSendGrant(id)).toBe(false);
    rig.graph.objectId = FAKE_OBJECT_ID;
    rig.graph.grantedScope = 'openid offline_access';
    expect((await sendConsent(rig, id)).status.state).toBe('failed');
    expect(rig.connector.send.hasSendGrant(id)).toBe(false);
    expect(rig.fx.outbox().filter((e) => e.event === 'savesphere.mail-send-scope-granted')).toEqual([]);
  });

  it('opens the account for one send and a digest goes to the account itself through POST me/sendMail', async () => {
    const rig = start();
    const id = await linked(rig);
    await expect(rig.connector.send.open(id)).rejects.toMatchObject({ code: 'send-scope-missing' });
    await sendConsent(rig, id);
    const opened = await rig.connector.send.open(id);
    expect(opened).toMatchObject({ provider: 'microsoft', address: ADDRESS });
    const message = buildDigestMessage({ counts: DIGEST_EXAMPLE_COUNTS, hubUrl: 'https://hub.example.test' });
    if (typeof message === 'string') throw new Error(message);
    expect(await sendDigestViaGraph({ fetch: opened.fetch, apiBase: opened.apiBase, getToken: opened.getToken, accountAddress: opened.address, message })).toEqual({ status: 'sent' });
    expect(rig.graph.sent).toHaveLength(1);
    expect(JSON.parse(rig.graph.sent[0]!.body!).message.toRecipients).toEqual([{ emailAddress: { address: ADDRESS } }]);
    expect(rig.graph.requests.filter((r) => r.method === 'POST' && r.host === GRAPH_HOST).map((r) => r.path)).toEqual(['/v1.0/me/sendMail']);
  });

  it('open refuses when the account behind the connection changed, and a rotated send token is kept for the next send', async () => {
    const rig = start();
    const id = await linked(rig);
    await sendConsent(rig, id);
    const before = rig.secrets.getToken(`send:${id}`);
    const opened = await rig.connector.send.open(id);
    await opened.getToken();
    expect(rig.secrets.getToken(`send:${id}`)).not.toBe(before);
    expect(rig.secrets.getToken(`send:${id}`)).not.toBeNull();
    await opened.getToken();
    rig.graph.meId = 'someone-else-id';
    await expect(rig.connector.send.open(id)).rejects.toMatchObject({ code: 'account-mismatch' });
    await expect(rig.connector.send.open('missing')).rejects.toBeInstanceOf(DigestSendError);
  });

  it('revoking forgets the send token locally (Microsoft has no revocation endpoint), audits it, and removing the connection drops it too', async () => {
    const rig = start();
    const id = await linked(rig);
    await sendConsent(rig, id);
    expect(await rig.connector.send.revoke(id, OWNER)).toEqual({ providerRevoked: false });
    expect(rig.connector.send.hasSendGrant(id)).toBe(false);
    expect(rig.graph.requests.filter((r) => r.path.includes('revoke'))).toEqual([]);
    expect(rig.fx.outbox().filter((e) => e.event === 'savesphere.mail-send-scope-revoked')).toHaveLength(1);
    await sendConsent(rig, id);
    await rig.connector.remove(id, OWNER);
    expect(rig.secrets.getToken(`send:${id}`)).toBeNull();
  });
});

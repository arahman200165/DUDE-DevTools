import { afterEach, describe, expect, it } from 'vitest';
import { HUB_GUEST_APP_PAGE, HUB_GUEST_INVITE_FRAGMENT } from '@dude-devtools/contracts/hub';
import type { FakeAccount } from '../auth/oidc/fake-idp.js';
import { ensureLayout } from '../config/data-dir.js';
import { openSaveSphereDb } from '../savesphere-db/open.js';
import { createNotesServices } from '../savesphere/index.js';
import { createInviteMailer } from '../savesphere/sharing/invite-mail.js';
import { FAKE_SEND_ACCESS_TOKEN, FakeGoogle } from '../savesphere/mail/gmail/fake-google.js';
import { PASSWORD } from './auth-test-helpers.js';
import type { ApiResult, CallOptions, Signed } from './auth-test-helpers.js';
import { enrolled } from './device-test-helpers.js';
import { hubLoggerOptions } from './logger.js';
import { parseHubConfig } from '../config/hub-config.js';
import { startAuthHub } from './auth-test-helpers.js';
import { CROSS_SITE_NAVIGATION, REDIRECT_ORIGIN, startOidcHub } from './oidc-test-helpers.js';
import type { OidcHub, StartOidcHubOptions } from './oidc-test-helpers.js';
import { tempDir } from './test-helpers.js';

/** The owner's share, preset, guest and pause routes over the real Hub (32-SS6, Milestone 1059, PD-269 to PD-273, PD-278, PD-279). */
const FRIEND: FakeAccount = { sub: 'google-sub-friend', email: 'friend@example.com' };
const OPEN = { perMinute: 600_000, burst: 100_000 };
const ORIGIN = '/api/v1'.length;

const open: Array<() => Promise<void>> = [];
afterEach(async () => { while (open.length > 0) await open.pop()!(); });

async function start(options: Pick<StartOidcHubOptions, 'unconfigured'> = {}) {
  const opened = openSaveSphereDb(ensureLayout(tempDir('hub-sharing-owner-')));
  if (opened.status !== 'ready') throw new Error('savesphere.db not ready');
  const sdb = opened.store;
  const logs: string[] = [];
  let h!: OidcHub;
  const services = createNotesServices({ db: sdb.db, now: () => h.clock.t });
  // A connected Gmail account with the send grant, against the provider's fake.
  const google = new FakeGoogle();
  const mailer = createInviteMailer({
    ctx: services.ctx,
    gmail: {
      list: () => ({ connections: [{ id: 'g1', accountHint: 'o***@example.test' }] }),
      send: {
        hasSendGrant: () => true,
        startConsent: () => { throw new Error('unused'); },
        revoke: () => Promise.resolve({ providerRevoked: true }),
        open: () => Promise.resolve({ provider: 'gmail' as const, address: 'owner@example.test', getToken: () => Promise.resolve(FAKE_SEND_ACCESS_TOKEN), apiBase: 'https://gmail.googleapis.com/gmail/v1/users/me', fetch: google.fetch }),
      },
    },
  });
  h = await startOidcHub({
    ...options,
    hub: {
      saveSphereSharing: { db: sdb.db },
      saveSphereInviteMail: { service: mailer },
      saveSphereNotes: { services },
      logger: hubLoggerOptions({ write: (chunk: string) => { logs.push(chunk); } }, { DUDE_HUB_LOG_LEVEL: 'trace' }),
      rateLimit: { guestAddress: OPEN, guestSignIn: OPEN, guest: OPEN },
    },
  });
  open.push(async () => { await h.close(); sdb.close(); });
  let owner: Signed = await h.signIn();
  const sdbRows = <T>(sql: string): T[] => sdb.db.prepare(sql).all() as T[];
  const api = (method: string, path: string, body?: unknown, extra: CallOptions = {}): Promise<ApiResult> =>
    h.call(method, `/savesphere${path}`, { cookie: owner.cookie, csrf: owner.csrf, ...(body === undefined ? {} : { body }), ...extra });
  const ok = async (method: string, path: string, body?: unknown, status = 200): Promise<any> => {
    const res = await api(method, path, body);
    expect(res.status, res.raw.body).toBe(status);
    return res.json;
  };
  const item = (id: string, type = 'note', title = id): string => {
    sdb.db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, ?, ?, '2026-03-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z')").run(id, type, title);
    return id;
  };
  const share = async (itemId = item('n1'), capabilities: string[] = []): Promise<any> => ok('POST', '/shares', { target: { kind: 'item', id: itemId }, capabilities }, 201);
  const tokenOf = (link: string): string => new URL(link).hash.slice(`#${HUB_GUEST_INVITE_FRAGMENT}=`.length);
  /** Redeems an invite link through the fake provider; returns the guest session cookie. */
  const redeem = async (link: string, account: FakeAccount = FRIEND): Promise<{ status: number; cookie: string }> => {
    const begin = await h.call('POST', '/guest/invite/start', { body: { inviteToken: tokenOf(link) } });
    if (begin.status !== 200) return { status: begin.status, cookie: '' };
    const binding = /__Host-dude_gflow_[0-9a-f]{16}=[^;]+/.exec([begin.raw.headers['set-cookie'] ?? []].flat().join('\n'))![0];
    const url = new URL(h.idp.authorize(begin.json.authorizationUrl, { account }).callbackUrl);
    const callback = await h.call('GET', `${url.pathname.slice(ORIGIN)}${url.search}`, { headers: { ...CROSS_SITE_NAVIGATION, cookie: binding } });
    return { status: callback.status, cookie: /__Host-dude_guest=([^;]*)/.exec([callback.raw.headers['set-cookie'] ?? []].flat().join('\n'))?.[1] ?? '' };
  };
  const guestGet = (path: string, cookie: string): Promise<ApiResult> => h.call('GET', path, { headers: { cookie: `__Host-dude_guest=${cookie}` } });
  return {
    ...h, sdb, logs, google, api, ok, item, share, tokenOf, redeem, guestGet, sdbRows,
    owner: () => owner,
    signInAgain: async () => { owner = await h.signIn(); },
    /** Every audit row of both databases (the SaveSphere outbox is not drained here). */
    audits: (): Array<{ event: string; detail: string | null }> => [
      ...(h.hub.hub.db.prepare('SELECT event, detail_json AS detail FROM audit_events ORDER BY seq').all() as never[]),
      ...(sdbRows('SELECT event, payload_json AS detail FROM audit_outbox ORDER BY id') as never[]),
    ],
  };
}

async function shared() {
  const h = await start();
  await h.ok('PATCH', '/sharing', { enabled: true });
  const share = await h.share();
  const invited = await h.ok('POST', '/guests/invites', { email: FRIEND.email, shareId: share.id }, 201);
  return { h, share, invited };
}

describe('owner sharing routes: credentials', () => {
  it('serves the owner cookie with CSRF and the owner bearer, and nothing else', async () => {
    const h = await start();
    expect((await h.call('GET', '/savesphere/sharing')).status).toBe(401);
    expect((await h.call('PATCH', '/savesphere/sharing', { cookie: h.owner().cookie, body: { enabled: true } })).status).toBe(403);
    const device = await enrolled(h, h.owner());
    expect((await h.call('GET', '/savesphere/guests', { bearer: device.token })).status).toBe(403);
    expect((await h.call('POST', '/savesphere/guests/invites', { bearer: device.token, body: { email: FRIEND.email, shareId: 'x' } })).status).toBe(403);
    const bearer = (await h.call('POST', '/auth/owner/bearer', { bearer: device.token, body: { password: PASSWORD } })).json.accessToken as string;
    expect((await h.call('GET', '/savesphere/sharing', { bearer })).status).toBe(200);
  });

  it('keeps a signed-in guest out of every owner route', async () => {
    const { h, invited } = await shared();
    const guest = await h.redeem(invited.link);
    for (const path of ['/savesphere/sharing', '/savesphere/shares', '/savesphere/guests']) expect((await h.guestGet(path, guest.cookie)).status).toBe(401);
  });
});

describe('the sharing switch and pause', () => {
  it('is off until the owner turns it on, writes the one row the guest side reads and audits each change', async () => {
    const h = await start();
    expect(await h.ok('GET', '/sharing')).toEqual({ enabled: false, paused: false, aiGuestDefault: 'read', viaTunnel: false });
    expect(h.sdbRows("SELECT * FROM settings WHERE key = 'sharing'")).toEqual([]);
    expect(await h.ok('PATCH', '/sharing', { enabled: true, aiGuestDefault: 'excluded' })).toEqual({ enabled: true, paused: false, aiGuestDefault: 'excluded', viaTunnel: false });
    await h.ok('PATCH', '/sharing', { enabled: true });
    const [row] = h.sdbRows<{ value: string }>("SELECT value FROM settings WHERE key = 'sharing'");
    expect(JSON.parse(row!.value)).toEqual({ enabled: true, paused: false, aiGuestDefault: 'excluded' });
    await h.ok('PATCH', '/sharing', { enabled: false });
    expect(h.audits().map((a) => a.event).filter((e) => e.startsWith('sharing.') || e === 'savesphere.settings-changed')).toEqual(['sharing.enabled', 'savesphere.settings-changed', 'sharing.disabled']);
    expect((await h.api('PATCH', '/sharing', {})).status).toBe(400);
    expect((await h.api('PATCH', '/sharing', { paused: true })).status).toBe(400);
  });

  it('pause closes every guest session at once and resume does not bring them back', async () => {
    const { h, invited } = await shared();
    const guest = await h.redeem(invited.link);
    expect((await h.guestGet('/guest/session', guest.cookie)).status).toBe(200);
    expect(await h.ok('POST', '/sharing/pause', { paused: true })).toEqual({ state: { enabled: true, paused: true, aiGuestDefault: 'read', viaTunnel: false }, closedSessions: 1 });
    expect((await h.guestGet('/guest/session', guest.cookie)).status).not.toBe(200);
    expect(await h.ok('POST', '/sharing/pause', { paused: false })).toMatchObject({ state: { paused: false }, closedSessions: 0 });
    expect((await h.guestGet('/guest/session', guest.cookie)).status).not.toBe(200);
    expect(h.audits().map((a) => a.event).filter((e) => e === 'sharing.paused' || e === 'sharing.resumed')).toEqual(['sharing.paused', 'sharing.resumed']);
  });
});

describe('"Treat as mine"', () => {
  it('is an audited owner action over what exists', async () => {
    const h = await start();
    expect((await h.api('POST', '/sharing/treat-as-mine', { kind: 'item', itemId: 'none' })).status).toBe(404);
    expect((await h.api('POST', '/sharing/treat-as-mine', { kind: 'item' })).status).toBe(400);
    const book = await h.ok('POST', '/collections', { name: 'Book' }, 201);
    expect(await h.ok('POST', '/sharing/treat-as-mine', { kind: 'notebook', notebookId: book.collection?.id ?? book.id })).toEqual({ ok: true });
    expect(h.audits().map((a) => a.event)).toContain('sharing.treated-as-mine');
  });
});

describe('inviting a guest', () => {
  it('needs a password entry within 5 minutes on a cookie and on a bearer', async () => {
    const h = await start();
    const share = await h.share();
    const device = await enrolled(h, h.owner());
    const bearer = (await h.call('POST', '/auth/owner/bearer', { bearer: device.token, body: { password: PASSWORD } })).json.accessToken as string;
    const asBearer = (email: string) => h.call('POST', '/savesphere/guests/invites', { bearer, body: { email, shareId: share.id } });

    expect((await h.api('POST', '/guests/invites', { email: 'a@example.com', shareId: share.id })).status).toBe(201);
    expect((await asBearer('b@example.com')).status).toBe(201);

    h.clock.t += 5 * 60_000;
    for (const res of [await h.api('POST', '/guests/invites', { email: 'c@example.com', shareId: share.id }), await asBearer('c@example.com')]) {
      expect(res.status).toBe(403);
      expect(res.json.error.code).toBe('step-up-required');
    }
    // The bearer stays usable for everything else.
    expect((await h.call('GET', '/savesphere/guests', { bearer })).status).toBe(200);

    expect((await h.call('POST', '/auth/step-up', { bearer, body: { password: PASSWORD } })).status).toBe(200);
    expect((await asBearer('c@example.com')).status).toBe(201);
    await h.signInAgain();
    expect((await h.api('POST', '/guests/invites', { email: 'd@example.com', shareId: share.id })).status).toBe(201);
  });

  it('adds the guest to the share and answers a fragment link that redeems, with no token in any log or audit row', async () => {
    const { h, share, invited } = await shared();
    expect(invited.link.startsWith(`${REDIRECT_ORIGIN}${HUB_GUEST_APP_PAGE}#${HUB_GUEST_INVITE_FRAGMENT}=`)).toBe(true);
    expect(invited.guest).toMatchObject({ email: FRIEND.email, state: 'invited', shareIds: [], liveSessions: 0 });
    expect((await h.ok('GET', `/shares/${share.id}`)).memberGuestIds).toEqual([]);
    expect((await h.redeem(invited.link)).status).toBe(302);
    expect((await h.ok('GET', `/shares/${share.id}`)).memberGuestIds).toEqual([invited.guest.guestId]);
    const listed = await h.ok('GET', '/guests');
    expect(listed.guests).toMatchObject([{ state: 'bound', liveSessions: 1, shareIds: [share.id] }]);
    expect(listed.invites).toMatchObject([{ state: 'consumed' }]);
    const everything = JSON.stringify([h.logs, h.audits(), listed]);
    expect(everything).not.toContain(h.tokenOf(invited.link));
    expect(everything).not.toContain('#invite=');
  });

  it('refuses an unknown or ended share, a bad address and a Hub without Google sign-in', async () => {
    const h = await start();
    const share = await h.share();
    expect((await h.api('POST', '/guests/invites', { email: FRIEND.email, shareId: 'nope' })).status).toBe(404);
    expect((await h.api('POST', '/guests/invites', { email: 'not an address', shareId: share.id })).status).toBe(400);
    await h.ok('POST', `/shares/${share.id}/revoke`);
    expect((await h.api('POST', '/guests/invites', { email: FRIEND.email, shareId: share.id })).status).toBe(409);
    expect((await h.ok('GET', '/guests')).guests).toEqual([]);

    const bare = await start({ unconfigured: true });
    const other = await bare.share();
    const res = await bare.api('POST', '/guests/invites', { email: FRIEND.email, shareId: other.id });
    expect(res.status).toBe(503);
    expect(res.json.error.code).toBe('oidc-unavailable');
  });

  it('a revoked invite stops the link and takes the never-signed-in guest out of the share; a used one is a 409', async () => {
    const { h, share, invited } = await shared();
    expect((await h.ok('POST', `/guests/invites/${invited.invite.inviteId}/revoke`)).invite).toMatchObject({ state: 'revoked' });
    expect((await h.redeem(invited.link)).status).toBe(403);
    expect((await h.ok('GET', `/shares/${share.id}`)).memberGuestIds).toEqual([]);
    expect((await h.api('POST', '/guests/invites/nope/revoke')).status).toBe(404);
    const again = await h.ok('POST', '/guests/invites', { email: FRIEND.email, shareId: share.id }, 201);
    await h.redeem(again.link);
    expect((await h.api('POST', `/guests/invites/${again.invite.inviteId}/revoke`)).status).toBe(409);
  });
});

describe('what an invitation gives', () => {
  const invite = (h: Awaited<ReturnType<typeof start>>, shareId: string): Promise<any> => h.ok('POST', '/guests/invites', { email: FRIEND.email, shareId }, 201);
  const reads = async (h: Awaited<ReturnType<typeof start>>, cookie: string, ...ids: string[]): Promise<number[]> =>
    Promise.all(ids.map(async (id) => (await h.guestGet(`/guest/items/${id}`, cookie)).status));
  async function two() {
    const made = await shared();
    const other = await made.h.share(made.h.item('n2'));
    return { ...made, other };
  }

  it('nothing from an invite that expired before the guest signed in, unless they are invited again', async () => {
    const { h, share, other } = await two();
    h.clock.t += 7 * 24 * 60 * 60_000;
    await h.signInAgain();
    const later = await h.redeem((await invite(h, other.id)).link);
    expect(await reads(h, later.cookie, 'n1', 'n2')).toEqual([404, 200]);
    expect((await h.ok('GET', `/shares/${share.id}`)).memberGuestIds).toEqual([]);
    // Signed in now, so a new invite to the first share gives it at once.
    await invite(h, share.id);
    expect(await reads(h, later.cookie, 'n1', 'n2')).toEqual([200, 200]);
  });

  it('nothing from a revoked invite', async () => {
    const { h, invited, other } = await two();
    await h.ok('POST', `/guests/invites/${invited.invite.inviteId}/revoke`);
    const later = await h.redeem((await invite(h, other.id)).link);
    expect(await reads(h, later.cookie, 'n1', 'n2')).toEqual([404, 200]);
  });

  it('a second invite to the same share replaces an expired one', async () => {
    const { h, share } = await two();
    h.clock.t += 7 * 24 * 60 * 60_000;
    await h.signInAgain();
    const again = await h.redeem((await invite(h, share.id)).link);
    expect(await reads(h, again.cookie, 'n1', 'n2')).toEqual([200, 404]);
  });

  it('every invite still live when the guest signs in, each then used', async () => {
    const { h, invited, other } = await two();
    const second = await invite(h, other.id);
    const guest = await h.redeem(second.link);
    expect(await reads(h, guest.cookie, 'n1', 'n2')).toEqual([200, 200]);
    expect((await h.ok('GET', '/guests')).invites.map((i: { state: string }) => i.state)).toEqual(['consumed', 'consumed']);
    expect((await h.api('POST', `/guests/invites/${invited.invite.inviteId}/revoke`)).status).toBe(409);
  });

  it('skips a share revoked between the invite and the sign-in', async () => {
    const { h, share, invited, other } = await two();
    await invite(h, other.id);
    await h.ok('POST', `/shares/${share.id}/revoke`);
    const guest = await h.redeem(invited.link);
    expect(guest.status).toBe(302);
    expect(await reads(h, guest.cookie, 'n1', 'n2')).toEqual([404, 200]);
    expect((await h.ok('GET', `/shares/${share.id}`)).memberGuestIds).toEqual([]);
  });

  it('a guest who has signed in gets another share as soon as they are invited to it', async () => {
    const { h, invited, other } = await two();
    const guest = await h.redeem(invited.link);
    expect(await reads(h, guest.cookie, 'n1', 'n2')).toEqual([200, 404]);
    expect((await invite(h, other.id)).guest.shareIds).toHaveLength(2);
    expect(await reads(h, guest.cookie, 'n1', 'n2')).toEqual([200, 200]);
  });
});

describe('taking access away', () => {
  it('a revoked share, a removed member and an expired share are read by the next guest request', async () => {
    const { h, share, invited } = await shared();
    const guest = await h.redeem(invited.link);
    const sees = async (): Promise<boolean> => (await h.guestGet('/guest/items/n1', guest.cookie)).status === 200;
    expect(await sees()).toBe(true);
    await h.ok('DELETE', `/shares/${share.id}/members/${invited.guest.guestId}`);
    expect(await sees()).toBe(false);
    await h.ok('POST', `/shares/${share.id}/members`, { guestIds: [invited.guest.guestId] });
    expect(await sees()).toBe(true);
    const current = await h.ok('GET', `/shares/${share.id}`);
    await h.ok('PATCH', `/shares/${share.id}`, { basedOnRevision: current.revision, expiresAt: new Date(h.clock.t + 60_000).toISOString() });
    h.clock.t += 60_000;
    expect(await sees()).toBe(false);
    await h.signInAgain();
    await h.ok('POST', `/shares/${share.id}/revoke`);
    expect((await h.ok('GET', '/shares')).shares).toEqual([]);
    expect((await h.ok('GET', `/shares?includeRevoked=true&guestId=${invited.guest.guestId}`)).shares).toHaveLength(1);
    expect((await h.ok('GET', '/guests')).guests[0].shareIds).toEqual([]);
  });

  it('closes one session, then all of them, and removing the guest ends invites, sessions and memberships', async () => {
    const { h, share, invited } = await shared();
    const first = await h.redeem(invited.link);
    const guestId = invited.guest.guestId as string;
    const { sessions } = await h.ok('GET', `/guests/${guestId}/sessions`);
    expect(sessions).toHaveLength(1);
    expect(await h.ok('DELETE', `/guests/${guestId}/sessions/${sessions[0].sessionId}`)).toEqual({ closedSessions: 1 });
    expect((await h.guestGet('/guest/session', first.cookie)).status).toBe(401);
    expect((await h.api('DELETE', `/guests/${guestId}/sessions/${sessions[0].sessionId}`)).status).toBe(404);
    expect(await h.ok('POST', `/guests/${guestId}/sessions/revoke`)).toEqual({ closedSessions: 0 });

    const again = await h.ok('POST', '/guests/invites', { email: FRIEND.email, shareId: share.id }, 201);
    const second = await h.redeem(again.link);
    expect(await h.ok('POST', `/guests/${guestId}/sessions/revoke`)).toEqual({ closedSessions: 1 });
    expect((await h.guestGet('/guest/session', second.cookie)).status).toBe(401);

    const pending = await h.ok('POST', '/guests/invites', { email: FRIEND.email, shareId: share.id }, 201);
    const removed = await h.ok('POST', `/guests/${guestId}/revoke`);
    expect(removed).toMatchObject({ guest: { state: 'revoked', shareIds: [], liveSessions: 0 }, revokedInvites: 1 });
    expect((await h.redeem(pending.link)).status).toBe(403);
    expect((await h.ok('GET', `/shares/${share.id}`)).memberGuestIds).toEqual([]);
    expect(await h.ok('POST', `/guests/${guestId}/revoke`)).toMatchObject({ closedSessions: 0, revokedInvites: 0 });
    expect((await h.api('POST', `/shares/${share.id}/members`, { guestIds: [guestId] })).status).toBe(404);
    expect((await h.api('POST', '/guests/nope/revoke')).status).toBe(404);
  });
});

describe('shares, candidates and presets', () => {
  it('refuses never-shareable and missing targets (a vault item is no `items` row)', async () => {
    const h = await start();
    h.item('card', 'flashcard');
    const create = (target: unknown) => h.api('POST', '/shares', { target, capabilities: [] });
    expect((await create({ kind: 'item', id: 'card' })).status).toBe(400);
    expect((await create({ kind: 'item', id: 'missing' })).status).toBe(404);
    expect((await create({ kind: 'journal', id: 'x' })).status).toBe(400);
    expect((await h.api('POST', '/shares/candidates', { target: { kind: 'item', id: 'card' } })).status).toBe(404);
    expect((await h.ok('GET', '/shares')).shares).toEqual([]);
  });

  it('offers items one step away and includes and drops them', async () => {
    const h = await start();
    h.item('a');
    h.item('b', 'note', 'Linked');
    h.sdb.db.prepare("INSERT INTO links(id, from_item_id, to_item_id, target_text, kind, source, created_at) VALUES('l1', 'a', 'b', 'Linked', 'wikilink', 'wikilink', '2026-03-01T00:00:00.000Z')").run();
    const share = await h.share('a');
    const list = await h.ok('POST', '/shares/candidates', { target: share.target });
    expect(list.items).toMatchObject([{ itemId: 'b', title: 'Linked', via: ['wikilink'] }]);
    expect((await h.ok('POST', `/shares/${share.id}/items`, { itemIds: ['b'] })).includedItemIds).toEqual(['b']);
    expect((await h.ok('DELETE', `/shares/${share.id}/items/b`)).includedItemIds).toEqual([]);
    expect((await h.ok('GET', '/shares?targetKind=item&targetId=a')).shares).toHaveLength(1);
    expect((await h.ok('GET', '/shares?targetId=b')).shares).toEqual([]);
    expect((await h.api('PATCH', `/shares/${share.id}`, { basedOnRevision: 1, aiPolicy: 'excluded' })).status).toBe(409);
  });

  it('lists the built-ins with the owner\'s presets and protects the built-ins', async () => {
    const h = await start();
    const made = await h.ok('POST', '/presets', { name: ' Friends ', capabilities: ['comment'] }, 201);
    expect(made).toMatchObject({ name: 'Friends', capabilities: ['comment'], builtin: false });
    expect((await h.ok('GET', '/presets')).presets.map((p: any) => [p.id, p.builtin])).toEqual([['builtin:viewer', true], ['builtin:commenter', true], ['builtin:editor', true], ['builtin:full', true], [made.id, false]]);
    expect((await h.api('POST', '/presets', { name: 'friends', capabilities: [] })).status).toBe(409);
    expect(await h.ok('PATCH', `/presets/${made.id}`, { capabilities: [] })).toMatchObject({ name: 'Friends', capabilities: [] });
    expect((await h.api('PATCH', '/presets/builtin:viewer', { name: 'Mine' })).status).toBe(409);
    expect((await h.api('DELETE', '/presets/builtin:viewer')).status).toBe(409);
    expect(await h.ok('DELETE', `/presets/${made.id}`)).toEqual({ ok: true });
    expect((await h.api('DELETE', `/presets/${made.id}`)).status).toBe(404);
    expect(h.audits().map((a) => a.event).filter((e) => e.startsWith('share.preset'))).toEqual(['share.preset-created', 'share.preset-updated', 'share.preset-deleted']);
    expect(JSON.stringify(h.audits())).not.toContain('Friends');
  });
});

describe('owner sharing routes: what is shared (Milestone 1078)', () => {
  const addNotebook = (h: Awaited<ReturnType<typeof start>>, id: string, name: string, parent: string | null = null): void => {
    h.sdb.db.prepare("INSERT INTO collections(id, parent_id, name, created_at, updated_at) VALUES(?, ?, ?, '2026-03-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z')").run(id, parent, name);
  };
  const file = (h: Awaited<ReturnType<typeof start>>, collectionId: string, itemId: string): void => {
    h.sdb.db.prepare("INSERT INTO collection_members(collection_id, item_id, added_at) VALUES(?, ?, '2026-03-01T00:00:00.000Z')").run(collectionId, itemId);
  };

  it('names live targets and reaches nested notebooks, and marks items through them, the included list and a link', async () => {
    const h = await start();
    addNotebook(h, 'nb', 'Trip');
    addNotebook(h, 'sub', 'Hotels', 'nb');
    addNotebook(h, 'jobs', 'Chores');
    const inSub = h.item('a1', 'note', 'Booking');
    const journal = h.item('j1', 'journal');
    const plain = h.item('t1', 'note', 'Not a task');
    const task = h.item('t2', 'task');
    const extra = h.item('x1');
    const linked = h.item('l1');
    file(h, 'sub', inSub);
    file(h, 'sub', journal);
    file(h, 'jobs', plain);
    file(h, 'jobs', task);
    await h.ok('POST', '/shares', { target: { kind: 'notebook', id: 'nb' }, capabilities: [], includedItemIds: [extra] }, 201);
    await h.ok('POST', '/shares', { target: { kind: 'task-list', source: 'notebook', id: 'jobs' }, capabilities: [] }, 201);
    await h.ok('POST', '/public-links', { target: { kind: 'item', id: linked } }, 201);

    const overview = await h.ok('GET', '/sharing/overview');
    expect(overview.targets.map((t: { name: string }) => t.name).sort()).toEqual(['Chores', 'Trip', 'l1']);
    expect(overview.notebooks.sort((a: { notebookId: string }, b: { notebookId: string }) => a.notebookId.localeCompare(b.notebookId))).toEqual([
      { notebookId: 'jobs', people: true, link: false, tasksOnly: true },
      { notebookId: 'nb', people: true, link: false, tasksOnly: false },
      { notebookId: 'sub', people: true, link: false, tasksOnly: false },
    ]);

    const marks = await h.ok('POST', '/sharing/marks', { itemIds: [inSub, journal, plain, task, extra, linked, 'missing'] });
    expect(Object.fromEntries(marks.items.map((m: { itemId: string; via: string[]; people: boolean; link: boolean }) => [m.itemId, [m.via, m.people, m.link]]))).toEqual({
      a1: [['notebook'], true, false],
      t2: [['notebook'], true, false],
      x1: [['included'], true, false],
      l1: [['item'], false, true],
    });
  });

  it('marks what a guest created or wrote, until the owner takes it as their own, and names guest tags and notebooks', async () => {
    const h = await start();
    const id = h.item('g1');
    h.sdb.db.prepare("INSERT INTO guest_activity(guest_id, item_id, action, at) VALUES('guest', ?, 'create', '2026-03-01T00:00:00.000Z')").run(id);
    h.sdb.db.prepare("UPDATE items SET title_guest_id = 'guest', title_guest_shares = '[]' WHERE id = ?").run(id);
    addNotebook(h, 'gn', 'Guest notebook');
    h.sdb.db.prepare("UPDATE collections SET guest_id = 'guest', guest_shares = '[]' WHERE id = 'gn'").run();

    expect((await h.ok('POST', '/sharing/marks', { itemIds: [id] })).items).toEqual([{ itemId: id, people: false, link: false, via: [], guestCreated: true, guestWritten: true }]);
    expect((await h.ok('GET', '/sharing/overview')).guestNotebooks).toEqual([{ notebookId: 'gn', name: 'Guest notebook' }]);
    await h.ok('POST', '/sharing/treat-as-mine', { kind: 'item', itemId: id });
    await h.ok('POST', '/sharing/treat-as-mine', { kind: 'notebook', notebookId: 'gn' });
    expect((await h.ok('POST', '/sharing/marks', { itemIds: [id] })).items).toEqual([{ itemId: id, people: false, link: false, via: [], guestCreated: true, guestWritten: false }]);
    expect((await h.ok('GET', '/sharing/overview')).guestNotebooks).toEqual([]);
  });

  it('answers only the owner', async () => {
    const h = await start();
    expect((await h.call('GET', '/savesphere/sharing/overview')).status).toBe(401);
    expect((await h.call('POST', '/savesphere/sharing/marks', { cookie: h.owner().cookie, body: { itemIds: ['a'] } })).status).toBe(403);
    const device = await enrolled(h, h.owner());
    expect((await h.call('GET', '/savesphere/sharing/overview', { bearer: device.token })).status).toBe(403);
  });
});

describe('guest activity and the invite email (Milestone 1079)', () => {
  it('records a redeemed invite in the overview and as one content-free bell entry', async () => {
    const { h, invited } = await shared();
    expect((await h.redeem(invited.link)).status).toBe(302);
    expect((await h.ok('GET', '/sharing/overview')).activity).toEqual([expect.objectContaining({ guestId: invited.guest.guestId, itemId: null, collectionId: null, actions: ['join'] })]);
    const bell = await h.call('GET', '/notifications', { cookie: h.owner().cookie });
    const entries = bell.json.notifications.filter((n: { kind: string }) => n.kind === 'guest-activity');
    expect(entries).toEqual([expect.objectContaining({ title: 'Guest activity', body: 'A guest accepted your invite. See SaveSphere, Sharing.' })]);
  });

  it('emails an invite only after the owner allows an account, and keeps the link out of the database, audit and log', async () => {
    const h = await start();
    await h.ok('PATCH', '/sharing', { enabled: true });
    const share = await h.share();
    const first = await h.ok('POST', '/guests/invites', { email: FRIEND.email, shareId: share.id }, 201);
    expect(first.email).toEqual({ status: 'not-configured', code: null });
    expect(h.google.sent).toHaveLength(0);

    expect(await h.ok('PUT', '/sharing/invite-mail', { accountId: 'g1' })).toMatchObject({ accountId: 'g1' });
    const second = await h.ok('POST', '/guests/invites', { email: FRIEND.email, shareId: share.id }, 201);
    expect(second.email).toEqual({ status: 'sent', code: null });
    const [head, body] = Buffer.from(h.google.sent[0]!.raw, 'base64url').toString('utf8').split('\r\n\r\n');
    expect(head).toContain(`To: <${FRIEND.email}>`);
    expect(head).not.toContain(h.tokenOf(second.link));
    expect(Buffer.from(body!.replace(/\r\n/g, ''), 'base64').toString('utf8')).toContain(second.link);
    const kept = JSON.stringify([h.audits(), h.logs, h.sdbRows('SELECT * FROM settings'), h.sdbRows('SELECT * FROM audit_outbox')]);
    expect(kept).not.toContain(h.tokenOf(second.link));
    expect(kept).not.toContain('friend@');

    // The limit is per hour; the link still comes back.
    for (let i = 0; i < 9; i++) await h.ok('POST', '/guests/invites', { email: FRIEND.email, shareId: share.id }, 201);
    const limited = await h.ok('POST', '/guests/invites', { email: FRIEND.email, shareId: share.id }, 201);
    expect(limited.email).toEqual({ status: 'rate-limited', code: null });
    expect(limited.link).toContain('#invite=');
    expect(h.google.sent).toHaveLength(10);
  });
});

describe('the Cloudflare notice (PD-284)', () => {
  it('tells the share screen when the managed tunnel publishes this Hub', async () => {
    const opened = openSaveSphereDb(ensureLayout(tempDir('hub-sharing-tunnel-')));
    if (opened.status !== 'ready') throw new Error('savesphere.db not ready');
    const services = createNotesServices({ db: opened.store.db, now: () => Date.now() });
    const exposure = parseHubConfig({ exposure: { names: ['hub.example.com'], proxy: { trusted: ['127.0.0.1', '::1'], publicOrigin: 'https://hub.example.com' }, tunnel: { enabled: true, hostname: 'hub.example.com' } } }).exposure;
    const h = await startAuthHub({ config: { exposure }, saveSphereSharing: { db: opened.store.db }, saveSphereNotes: { services } });
    try {
      const owner = await h.signIn();
      expect((await h.call('GET', '/savesphere/sharing', { cookie: owner.cookie })).json.viaTunnel).toBe(true);
    } finally {
      await h.close();
      opened.store.close();
    }
  });
});


describe('giving more access needs a password entry within 5 minutes (PD-279, owner decision 2026-12-30)', () => {
  const day = 24 * 60 * 60_000;
  type Hub = Awaited<ReturnType<typeof start>>;
  const refused = (res: ApiResult): void => {
    expect(res.status, res.raw.body).toBe(403);
    expect(res.json.error.code).toBe('step-up-required');
  };

  async function stale() {
    const h = await start();
    await h.ok('PATCH', '/sharing', { enabled: true });
    const inDays = (n: number): string => new Date(h.clock.t + n * day).toISOString();
    const [x1, x2] = [h.item('x1'), h.item('x2')];
    const share = await h.ok('POST', '/shares', { target: { kind: 'item', id: h.item('n1') }, capabilities: ['comment'], aiPolicy: 'read', expiresAt: inDays(10), includedItemIds: [x1] }, 201);
    const guest = async (email: string): Promise<string> => (await h.ok('POST', '/guests/invites', { email, shareId: share.id }, 201)).guest.guestId;
    const [member, outsider] = [await guest('a@example.com'), await guest('b@example.com')];
    await h.ok('POST', `/shares/${share.id}/members`, { guestIds: [member] });
    const device = await enrolled(h, h.owner());
    const bearer = (await h.call('POST', '/auth/owner/bearer', { bearer: device.token, body: { password: PASSWORD } })).json.accessToken as string;
    h.clock.t += 5 * 60_000;
    const current = (): Promise<any> => h.ok('GET', `/shares/${share.id}`);
    return { h, share, current, inDays, x1, x2, member, outsider, bearer };
  }

  it('refuses every way of widening a share, on a cookie and on a bearer, and changes nothing', async () => {
    const { h, current, inDays, x1, x2, member, outsider, bearer } = await stale();
    const before = await current();
    const path = `/shares/${before.id}`;
    const basedOnRevision = before.revision;
    const writes: Array<[string, string, unknown]> = [
      ['POST', '/shares', { target: { kind: 'item', id: h.item('n2') }, capabilities: [] }],
      ['PATCH', path, { basedOnRevision, capabilities: ['comment', 'edit'] }],
      ['PATCH', path, { basedOnRevision, memberGuestIds: [member, outsider] }],
      ['PATCH', path, { basedOnRevision, includedItemIds: [x1, x2] }],
      ['PATCH', path, { basedOnRevision, expiresAt: inDays(20) }],
      ['PATCH', path, { basedOnRevision, expiresAt: null }],
      ['PATCH', path, { basedOnRevision, aiPolicy: 'full' }],
      // One narrowing field does not carry a widening one through.
      ['PATCH', path, { basedOnRevision, capabilities: [], includedItemIds: [x2] }],
      ['POST', `${path}/members`, { guestIds: [member, outsider] }],
      ['POST', `${path}/items`, { itemIds: [x2] }],
    ];
    for (const [method, route, body] of writes) {
      refused(await h.api(method, route, body));
      refused(await h.call(method, `/savesphere${route}`, { bearer, body }));
    }
    expect(await current()).toEqual(before);
    expect((await h.ok('GET', '/shares')).shares).toHaveLength(1);

    expect((await h.call('POST', '/auth/step-up', { bearer, body: { password: PASSWORD } })).status).toBe(200);
    expect((await h.call('POST', `/savesphere${path}/members`, { bearer, body: { guestIds: [outsider] } })).status).toBe(200);
  });

  it('never asks to save what is stored or to take access away', async () => {
    const { h, current, inDays, x1, member } = await stale();
    let share = await current();
    const path = `/shares/${share.id}`;
    const patch = async (change: object): Promise<void> => { share = await h.ok('PATCH', path, { basedOnRevision: share.revision, ...change }); };
    await patch({ capabilities: share.capabilities, memberGuestIds: share.memberGuestIds, includedItemIds: share.includedItemIds, expiresAt: share.expiresAt, aiPolicy: share.aiPolicy });
    await h.ok('POST', `${path}/members`, { guestIds: [member] });
    await h.ok('POST', `${path}/items`, { itemIds: [x1] });
    share = await current();
    await patch({ capabilities: [], expiresAt: inDays(1), aiPolicy: 'excluded' });
    await h.ok('DELETE', `${path}/members/${member}`);
    await h.ok('DELETE', `${path}/items/${x1}`);
    await h.ok('POST', `${path}/revoke`);
  });

  it('asks to switch sharing on, to resume and to loosen the default AI policy, and for nothing that tightens', async () => {
    const h = await start();
    await h.ok('PATCH', '/sharing', { enabled: true });
    h.clock.t += 5 * 60_000;

    await h.ok('PATCH', '/sharing', { enabled: true, aiGuestDefault: 'read' });
    await h.ok('POST', '/sharing/pause', { paused: false });
    await h.ok('PATCH', '/sharing', { aiGuestDefault: 'excluded' });
    await h.ok('POST', '/sharing/pause', { paused: true });
    await h.ok('POST', '/sharing/pause', { paused: true });
    await h.ok('PATCH', '/sharing', { enabled: false });

    refused(await h.api('PATCH', '/sharing', { enabled: true }));
    refused(await h.api('PATCH', '/sharing', { aiGuestDefault: 'read' }));
    refused(await h.api('PATCH', '/sharing', { enabled: false, aiGuestDefault: 'full' }));
    refused(await h.api('POST', '/sharing/pause', { paused: false }));
    expect(await h.ok('GET', '/sharing')).toMatchObject({ enabled: false, paused: true, aiGuestDefault: 'excluded' });

    await h.signInAgain();
    await h.ok('PATCH', '/sharing', { enabled: true, aiGuestDefault: 'full' });
    await h.ok('POST', '/sharing/pause', { paused: false });
  });

  it('asks before "Treat as mine" removes a guest mark, and not when there is none', async () => {
    const h = await start();
    const [marked, clean] = [h.item('g1'), h.item('c1')];
    h.sdb.db.prepare("UPDATE items SET title_guest_id = 'guest', title_guest_shares = '[]' WHERE id = ?").run(marked);
    h.clock.t += 5 * 60_000;
    await h.ok('POST', '/sharing/treat-as-mine', { kind: 'item', itemId: clean });
    refused(await h.api('POST', '/sharing/treat-as-mine', { kind: 'item', itemId: marked }));
    expect(h.sdbRows("SELECT id FROM items WHERE title_guest_id IS NOT NULL")).toEqual([{ id: marked }]);
    await h.signInAgain();
    await h.ok('POST', '/sharing/treat-as-mine', { kind: 'item', itemId: marked });
    expect(h.sdbRows("SELECT id FROM items WHERE title_guest_id IS NOT NULL")).toEqual([]);
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import { createGuestStore } from '../auth/guest/guest-store.js';
import type { GuestStore } from '../auth/guest/guest-store.js';
import type { FakeAccount } from '../auth/oidc/fake-idp.js';
import { OIDC_MAX_ACTIVE_FLOWS, OIDC_MAX_GUEST_FLOWS_PER_ADDRESS } from '../auth/oidc/constants.js';
import { createOidcFlows } from '../auth/oidc/flows.js';
import { ensureLayout } from '../config/data-dir.js';
import { openSaveSphereDb } from '../savesphere-db/open.js';
import type { SaveSphereDb } from '../savesphere-db/open.js';
import { writeSharingSettings } from '../savesphere/sharing/sharing-settings.js';
import { PASSWORD } from './auth-test-helpers.js';
import type { ApiResult } from './auth-test-helpers.js';
import { hubLoggerOptions } from './logger.js';
import { CROSS_SITE_NAVIGATION, OWNER_ACCOUNT, startOidcHub } from './oidc-test-helpers.js';
import type { OidcHub } from './oidc-test-helpers.js';
import { tempDir } from './test-helpers.js';

/** Guest invite redemption, returning sign-in and guest sessions over the real Hub and the fake provider (32-SS6, Milestone 1055, PD-269, PD-270). */
const FRIEND: FakeAccount = { sub: 'google-sub-friend', email: 'friend@example.com' };
const OPEN = { perMinute: 600_000, burst: 100_000 };

interface GuestHub extends OidcHub {
  sdb: SaveSphereDb;
  store: GuestStore;
  logs: string[];
  share(enabled: boolean, paused?: boolean): void;
  invite(email?: string): { token: string; guestId: string; inviteId: string };
  /** Plays the browser from a start response through the provider to the callback, sending that start's binding cookie (or `cookie` instead; null for none). */
  finish(start: ApiResult, account: FakeAccount, cookie?: string | null): Promise<ApiResult>;
  redeem(token: string, account: FakeAccount): Promise<ApiResult>;
  guestSignIn(account: FakeAccount): Promise<ApiResult>;
  asGuest(method: string, path: string, cookie: string, options?: { csrf?: string; headers?: Record<string, string> }): Promise<ApiResult>;
}

const open: Array<() => Promise<void>> = [];
afterEach(async () => { while (open.length > 0) await open.pop()!(); });

const cookiesOf = (res: ApiResult): string[] => [res.raw.headers['set-cookie'] ?? []].flat();
const guestCookieOf = (res: ApiResult): string => /__Host-dude_guest=([^;]*)/.exec(cookiesOf(res).join('\n'))?.[1] ?? '';
const locationOf = (res: ApiResult): string => String(res.raw.headers['location']);
/** The `name=value` of the browser-binding cookie a start set. */
const bindingOf = (res: ApiResult): string => /__Host-dude_gflow_[0-9a-f]{16}=[^;]+/.exec(cookiesOf(res).join('\n'))?.[0] ?? '';
const sessionSet = (res: ApiResult): boolean => cookiesOf(res).some((c) => c.startsWith('__Host-dude_guest=') || c.startsWith('__Host-dude_session='));

async function start(options: { sharing?: boolean; rateLimit?: boolean } = {}): Promise<GuestHub> {
  const opened = openSaveSphereDb(ensureLayout(tempDir('hub-guest-ss-')));
  if (opened.status !== 'ready') throw new Error('savesphere.db not ready');
  const sdb = opened.store;
  const logs: string[] = [];
  const h = await startOidcHub({
    hub: {
      saveSphereSharing: { db: sdb.db },
      logger: hubLoggerOptions({ write: (chunk: string) => { logs.push(chunk); } }, { DUDE_HUB_LOG_LEVEL: 'trace' }),
      ...(options.rateLimit === true ? {} : { rateLimit: { guestAddress: OPEN, guestSignIn: OPEN, guest: OPEN } }),
    },
  });
  open.push(async () => { await h.close(); sdb.close(); });
  const store = createGuestStore({ db: h.hub.hub.db, now: () => h.clock.t });
  const share = (enabled: boolean, paused = false): void => writeSharingSettings(sdb.db, { enabled, paused, aiGuestDefault: 'read' }, h.clock.t);
  if (options.sharing !== false) share(true);

  const finish = async (startRes: ApiResult, account: FakeAccount, cookie: string | null = bindingOf(startRes)): Promise<ApiResult> => {
    const { callbackUrl } = h.idp.authorize(startRes.json.authorizationUrl, { account });
    const url = new URL(callbackUrl);
    return h.call('GET', `${url.pathname.replace('/api/v1', '')}${url.search}`, { headers: { ...CROSS_SITE_NAVIGATION, ...(cookie === null ? {} : { cookie }) } });
  };
  return {
    ...h, sdb, store, logs, share, finish,
    invite(email = FRIEND.email!) {
      const created = store.createInvite({ email, shareId: 'share-1', ownerId: h.ownerId });
      if (created.status !== 'ok') throw new Error(created.status);
      return { token: created.token, guestId: created.guest.guestId, inviteId: created.invite.inviteId };
    },
    async redeem(token, account) { return finish(await h.call('POST', '/guest/invite/start', { body: { inviteToken: token } }), account); },
    async guestSignIn(account) { return finish(await h.call('POST', '/guest/sign-in/start', { body: {} }), account); },
    asGuest: (method, path, cookie, extra = {}) =>
      h.call(method, path, { ...(extra.csrf === undefined ? {} : { csrf: extra.csrf }), headers: { cookie: `__Host-dude_guest=${cookie}`, ...extra.headers } }),
  };
}

const count = (h: GuestHub, sql: string): number => Number((h.hub.hub.db.prepare(sql).get() as { n: number }).n);
const ownerSessions = (h: GuestHub): number => count(h, 'SELECT COUNT(*) AS n FROM sessions');
const guestSessions = (h: GuestHub): number => count(h, 'SELECT COUNT(*) AS n FROM guest_sessions');
const audits = (h: GuestHub): Array<{ event: string; outcome: string; actor_kind: string; detail_json: string | null }> =>
  h.hub.hub.db.prepare("SELECT event, outcome, actor_kind, detail_json FROM audit_events WHERE event LIKE 'guest.%' OR event LIKE 'owner.sign-in%' OR event LIKE 'oidc.%' ORDER BY rowid").all() as never;
const reasons = (h: GuestHub): unknown[] => audits(h).filter((a) => a.event === 'guest.refused').map((a) => JSON.parse(a.detail_json!).reason);

describe('guest invite redemption', () => {
  it('redeems into a guest cookie only, lands on /shared and never an owner session', async () => {
    const h = await start();
    const { token, guestId } = h.invite();
    const before = ownerSessions(h);
    const begin = await h.call('POST', '/guest/invite/start', { body: { inviteToken: token } });
    expect(begin.status).toBe(200);
    expect(Object.keys(begin.json).sort()).toEqual(['authorizationUrl', 'expiresAt']);
    expect(begin.json.authorizationUrl).not.toContain(token);
    const callback = await h.finish(begin, FRIEND);
    expect(callback.status).toBe(302);
    expect(locationOf(callback)).toBe('/shared');
    const cookies = cookiesOf(callback);
    expect(cookies).toHaveLength(2);
    expect(cookies[0]).toBe(`${bindingOf(begin).split('=')[0]}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`);
    expect(cookies[1]).toMatch(/^__Host-dude_guest=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=2592000$/);
    expect(ownerSessions(h)).toBe(before);

    const session = await h.asGuest('GET', '/guest/session', guestCookieOf(callback));
    expect(session.status).toBe(200);
    expect(session.json).toMatchObject({ guest: { email: FRIEND.email, displayName: '' } });
    expect(session.json.csrfToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(audits(h).filter((a) => a.event === 'guest.redeemed')).toMatchObject([{ outcome: 'success', actor_kind: 'guest' }]);
    expect(h.store.findBySubject(FRIEND.sub)?.guestId).toBe(guestId);
  });

  it('is one-time: a spent, expired, revoked or made-up token is the same refusal', async () => {
    const h = await start();
    const spent = h.invite();
    await h.redeem(spent.token, FRIEND);
    const expired = h.invite('late@example.com');
    const revoked = h.invite('gone@example.com');
    h.store.revokeGuest(revoked.guestId, { ownerId: h.ownerId });
    h.clock.t += 7 * 24 * 60 * 60_000;
    const bodies = new Set<string>();
    for (const token of [spent.token, expired.token, revoked.token, 'x'.repeat(43)]) {
      const res = await h.call('POST', '/guest/invite/start', { body: { inviteToken: token } });
      expect(res.status).toBe(403);
      bodies.add(res.json.error.message);
    }
    expect(bodies.size).toBe(1);
  });

  it('refuses an invite spent, expired or revoked between the start and the callback', async () => {
    const h = await start();
    const invite = h.invite();
    const first = await h.call('POST', '/guest/invite/start', { body: { inviteToken: invite.token } });
    const second = await h.call('POST', '/guest/invite/start', { body: { inviteToken: invite.token } });
    expect(locationOf(await h.finish(first, FRIEND))).toBe('/shared');
    const late = await h.finish(second, FRIEND);
    expect(locationOf(late)).toBe('/shared?signIn=failed');
    expect(sessionSet(late)).toBe(false);
    const other = h.invite('gone@example.com');
    const pending = await h.call('POST', '/guest/invite/start', { body: { inviteToken: other.token } });
    h.store.revokeGuest(other.guestId, { ownerId: h.ownerId });
    expect(locationOf(await h.finish(pending, { sub: 'google-sub-gone', email: 'gone@example.com' }))).toBe('/shared?signIn=failed');
    expect(reasons(h)).toEqual(['invite-consumed', 'invite-revoked']);
    expect(guestSessions(h)).toBe(1);
  });

  it('refuses another address, an unverified one and the string "true"; a refusal leaves the invite usable', async () => {
    const h = await start();
    const { token } = h.invite();
    for (const account of [
      { sub: 's1', email: 'other@example.com' },
      { sub: 's2', email: 'fri.end@example.com' },
      { sub: 's3', email: FRIEND.email!, emailVerified: false },
      { sub: 's4', email: FRIEND.email!, emailVerified: 'true' as const },
      { sub: 's5' },
    ]) {
      const res = await h.redeem(token, account);
      expect(locationOf(res), account.sub).toBe('/shared?signIn=failed');
      expect(sessionSet(res), account.sub).toBe(false);
    }
    expect(reasons(h)).toEqual(['email-mismatch', 'email-mismatch', 'email-unverified', 'email-unverified', 'email-unverified']);
    expect(guestSessions(h)).toBe(0);
    h.clock.t += 16 * 60_000; // past the per-address throttle
    expect(locationOf(await h.redeem(token, { sub: FRIEND.sub, email: 'Friend@Example.COM' }))).toBe('/shared');
  });

  it('logs and audits neither the token nor an address', async () => {
    const h = await start();
    const { token } = h.invite();
    await h.redeem(token, { sub: 's1', email: 'other@example.com' });
    const ok = await h.redeem(token, FRIEND);
    const everything = `${h.logs.join('')}${JSON.stringify(h.hub.hub.db.prepare('SELECT * FROM audit_events').all())}`;
    for (const secret of [token, guestCookieOf(ok), 'friend@example.com', 'other@example.com']) expect(everything).not.toContain(secret);
  });

  it('never takes the token from the path or the query', async () => {
    const h = await start();
    const { token } = h.invite();
    expect((await h.call('GET', `/guest/invite/start?inviteToken=${token}`)).status).toBe(404);
    expect((await h.call('POST', `/guest/invite/start?inviteToken=${token}`, { body: {} })).status).toBe(400);
  });

  it('refuses a foreign page: a cross-origin start is 403', async () => {
    const h = await start();
    const res = await h.call('POST', '/guest/sign-in/start', { body: {}, headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' } });
    expect(res.status).toBe(403);
  });
});

describe('the browser that started a guest flow', () => {
  it('sets a short-lived Lax binding cookie at each start, and keeps only its hash', async () => {
    const h = await start();
    for (const [path, body] of [['/guest/invite/start', { inviteToken: h.invite().token }], ['/guest/sign-in/start', {}]] as const) {
      const res = await h.call('POST', path, { body });
      expect(cookiesOf(res)).toHaveLength(1);
      expect(cookiesOf(res)[0]).toMatch(/^__Host-dude_gflow_[0-9a-f]{16}=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=600$/);
      expect(JSON.stringify(h.hub.hub.db.prepare('SELECT * FROM oidc_flows').all())).not.toContain(bindingOf(res).split('=')[1]);
    }
  });

  it('refuses a callback without the cookie, with another browser\'s or with a forged one; nothing is spent', async () => {
    const h = await start();
    const { token } = h.invite();
    const mine = await h.call('POST', '/guest/invite/start', { body: { inviteToken: token } });
    const theirs = await h.call('POST', '/guest/invite/start', { body: { inviteToken: token } });
    const name = bindingOf(mine).split('=')[0]!;
    for (const cookie of [null, bindingOf(theirs), `${name}=${bindingOf(theirs).split('=')[1]}`]) {
      const res = await h.finish(mine, FRIEND, cookie);
      expect(locationOf(res), String(cookie)).toBe('/shared?signIn=retry');
      expect(sessionSet(res)).toBe(false);
    }
    expect(guestSessions(h)).toBe(0);
    expect(reasons(h)).toEqual(['browser-mismatch', 'browser-mismatch', 'browser-mismatch']);
    expect(count(h, 'SELECT COUNT(*) AS n FROM guest_invites WHERE consumed_at IS NOT NULL')).toBe(0);
    expect(count(h, 'SELECT COUNT(*) AS n FROM oidc_flows WHERE consumed_at IS NOT NULL')).toBe(0);
    // The browser that started it can still finish.
    expect(locationOf(await h.finish(mine, FRIEND))).toBe('/shared');
  });

  it('refuses a returning sign-in the same way, and a provider error without the cookie', async () => {
    const h = await start();
    await h.redeem(h.invite().token, FRIEND);
    const begin = await h.call('POST', '/guest/sign-in/start', { body: {} });
    const state = new URL(begin.json.authorizationUrl).searchParams.get('state')!;
    const denied = await h.call('GET', `/auth/oidc/callback?state=${state}&error=access_denied`, { headers: { ...CROSS_SITE_NAVIGATION } });
    expect(locationOf(denied)).toBe('/shared?signIn=retry');
    const res = await h.finish(begin, FRIEND, null);
    expect(locationOf(res)).toBe('/shared?signIn=retry');
    expect(sessionSet(res)).toBe(false);
    expect(guestSessions(h)).toBe(1);
  });

  it('keeps two tabs of one browser working, each with its own cookie, even when both are sent', async () => {
    const h = await start();
    await h.redeem(h.invite().token, FRIEND);
    const first = await h.call('POST', '/guest/sign-in/start', { body: {} });
    const second = await h.call('POST', '/guest/sign-in/start', { body: {} });
    const jar = `${bindingOf(first)}; ${bindingOf(second)}`;
    const a = await h.finish(first, FRIEND, jar);
    expect(locationOf(a)).toBe('/shared');
    expect(cookiesOf(a).join('\n')).not.toContain(bindingOf(second).split('=')[0]);
    expect(locationOf(await h.finish(second, FRIEND, bindingOf(second)))).toBe('/shared');
  });

  it('sends a guest to the guest page even when the owner\'s Google sign-in is locked, or the flow has been swept', async () => {
    const h = await start();
    await h.redeem(h.invite().token, FRIEND);
    for (let i = 0; i < 8; i += 1) await h.call('GET', `/auth/oidc/callback?state=${'z'.repeat(43)}`, { headers: { ...CROSS_SITE_NAVIGATION } });
    expect(locationOf(await h.call('GET', `/auth/oidc/callback?state=${'z'.repeat(43)}`, { headers: { ...CROSS_SITE_NAVIGATION } }))).toBe('/hub/sign-in?oidc=locked');
    expect(locationOf(await h.guestSignIn(FRIEND))).toBe('/shared');
    const begin = await h.call('POST', '/guest/sign-in/start', { body: {} });
    h.hub.hub.db.exec('DELETE FROM oidc_flows');
    const swept = await h.finish(begin, FRIEND);
    expect(locationOf(swept)).toBe('/shared?signIn=retry');
    expect(sessionSet(swept)).toBe(false);
  });

  it('asks nothing new of the owner\'s own flows, and no handler sees an owner cookie at the callback', async () => {
    const h = await start();
    const owner = await h.signIn();
    await h.linkAccount(owner, OWNER_ACCOUNT);
    const signedIn = await h.signInWithGoogle(OWNER_ACCOUNT);
    expect(signedIn.start.setCookie).toBeUndefined();
    expect(locationOf(signedIn.callback)).toBe('/');
    expect(signedIn.callback.setCookie).toContain('__Host-dude_session=');
    expect(h.hub.hub.db.prepare("SELECT COUNT(*) AS n FROM oidc_flows WHERE purpose IN ('signin', 'link') AND browser_hash IS NOT NULL").get()).toEqual({ n: 0 });
  });
});

describe('a returning guest', () => {
  it('signs in by subject only, whatever the address now says', async () => {
    const h = await start();
    const { token, guestId } = h.invite();
    await h.redeem(token, FRIEND);
    const again = await h.guestSignIn({ sub: FRIEND.sub, email: 'renamed@example.com', emailVerified: false });
    expect(locationOf(again)).toBe('/shared');
    expect((await h.asGuest('GET', '/guest/session', guestCookieOf(again))).status).toBe(200);
    expect(audits(h).filter((a) => a.event === 'guest.signed-in')).toHaveLength(1);
    expect(h.store.listSessions(guestId)).toHaveLength(2);
  });

  it('refuses an unknown subject (even with the invited address), a revoked guest and the owner\'s own account', async () => {
    const h = await start();
    const { token, guestId } = h.invite();
    const before = ownerSessions(h);
    for (const account of [FRIEND, OWNER_ACCOUNT]) {
      const res = await h.guestSignIn(account);
      expect(locationOf(res)).toBe('/shared?signIn=failed');
      expect(sessionSet(res)).toBe(false);
    }
    await h.redeem(token, FRIEND);
    h.store.revokeGuest(guestId, { ownerId: h.ownerId });
    expect(locationOf(await h.guestSignIn(FRIEND))).toBe('/shared?signIn=failed');
    expect(reasons(h)).toEqual(['unknown-account', 'unknown-account', 'unknown-account']);
    expect(ownerSessions(h)).toBe(before);
  });
});

describe('the two sides never cross', () => {
  it('an owner Google sign-in by a guest account fails, and a guest flow by the linked owner account never signs the owner in', async () => {
    const h = await start();
    const owner = await h.signIn();
    await h.linkAccount(owner, OWNER_ACCOUNT);
    const { token } = h.invite();
    await h.redeem(token, FRIEND);
    const sessions = ownerSessions(h);

    const asOwner = await h.signInWithGoogle(FRIEND);
    expect(locationOf(asOwner.callback)).toBe('/hub/sign-in?oidc=refused');
    expect(sessionSet(asOwner.callback)).toBe(false);

    const viaGuest = await h.guestSignIn(OWNER_ACCOUNT);
    expect(locationOf(viaGuest)).toBe('/shared?signIn=failed');
    expect(sessionSet(viaGuest)).toBe(false);
    expect(ownerSessions(h)).toBe(sessions);
  });

  it('a flow keeps the purpose it was started with: changing the query or replaying it changes nothing', async () => {
    const h = await start();
    const owner = await h.signIn();
    await h.linkAccount(owner, OWNER_ACCOUNT);
    const startRes = await h.call('POST', '/guest/sign-in/start', { body: {} });
    const state = new URL(startRes.json.authorizationUrl).searchParams.get('state')!;
    expect(h.hub.hub.db.prepare("SELECT purpose, owner_id, session_hash, return_to FROM oidc_flows WHERE consumed_at IS NULL").get()).toEqual({ purpose: 'guest', owner_id: null, session_hash: null, return_to: '/shared' });
    const sessions = ownerSessions(h);
    const denied = await h.call('GET', `/auth/oidc/callback?state=${state}&error=access_denied`, { headers: { ...CROSS_SITE_NAVIGATION, cookie: bindingOf(startRes) } });
    expect(locationOf(denied)).toBe('/shared?signIn=failed');
    // A replayed guest flow is still known as one: it goes back to the guest page and signs nobody in.
    const replayed = await h.finish(startRes, OWNER_ACCOUNT);
    expect(locationOf(replayed)).toBe('/shared?signIn=failed');
    expect(sessionSet(replayed)).toBe(false);
    expect(ownerSessions(h)).toBe(sessions);
    // The owner's link completion does not accept anything from a guest flow.
    expect(count(h, "SELECT COUNT(*) AS n FROM oidc_flows WHERE purpose = 'guest' AND link_token_hash IS NOT NULL")).toBe(0);
  });

  it('the owner cookie is not a guest credential, the guest cookie not an owner one, and no Authorization header is taken', async () => {
    const h = await start();
    const owner = await h.signIn();
    const cookie = guestCookieOf(await h.redeem(h.invite().token, FRIEND));
    expect((await h.call('GET', '/guest/session', { cookie: owner.cookie })).status).toBe(401);
    expect((await h.asGuest('GET', '/guest/session', owner.cookie)).status).toBe(401);
    expect((await h.call('GET', '/sessions', { cookie: cookie })).status).toBe(401);
    expect((await h.asGuest('GET', '/sessions', cookie)).status).toBe(401);
    expect((await h.call('GET', '/sessions', { bearer: cookie })).status).toBe(401);
    expect((await h.asGuest('GET', '/guest/session', cookie, { headers: { authorization: `Bearer ${cookie}` } })).status).toBe(401);
    // Both cookies in one browser: each side sees only its own.
    const both = { headers: { cookie: `__Host-dude_session=${owner.cookie}; __Host-dude_guest=${cookie}` } };
    expect((await h.call('GET', '/sessions', both)).status).toBe(200);
    expect((await h.call('GET', '/guest/session', both)).json.guest.email).toBe(FRIEND.email);
    expect((await h.call('GET', '/guest/session', { headers: { cookie: `__Host-dude_guest=${cookie}; __Host-dude_guest=${cookie}` } })).status).toBe(400);
  });
});

describe('guest sessions', () => {
  it('sign-out needs the CSRF value of that session, ends it and clears the cookie', async () => {
    const h = await start();
    const owner = await h.signIn();
    const first = guestCookieOf(await h.redeem(h.invite().token, FRIEND));
    const second = guestCookieOf(await h.guestSignIn(FRIEND));
    const csrf = (await h.asGuest('GET', '/guest/session', first)).json.csrfToken as string;
    const otherCsrf = (await h.asGuest('GET', '/guest/session', second)).json.csrfToken as string;
    for (const bad of [undefined, otherCsrf, owner.csrf]) {
      expect((await h.asGuest('POST', '/guest/sign-out', first, bad === undefined ? {} : { csrf: bad })).status).toBe(403);
    }
    const out = await h.asGuest('POST', '/guest/sign-out', first, { csrf });
    expect(out.status).toBe(200);
    expect(cookiesOf(out)).toEqual(['__Host-dude_guest=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0']);
    expect((await h.asGuest('GET', '/guest/session', first)).status).toBe(401);
    expect((await h.asGuest('GET', '/guest/session', second)).status).toBe(200);
    expect(audits(h).filter((a) => a.event === 'guest.session-revoked')).toMatchObject([{ actor_kind: 'guest' }]);
  });

  it('rolls 30 days and re-sends the cookie; unused it expires', async () => {
    const h = await start();
    const cookie = guestCookieOf(await h.redeem(h.invite().token, FRIEND));
    h.clock.t += 29 * 24 * 60 * 60_000;
    const used = await h.asGuest('GET', '/guest/session', cookie);
    expect(used.status).toBe(200);
    expect(guestCookieOf(used)).toBe(cookie);
    h.clock.t += 31 * 24 * 60 * 60_000;
    expect((await h.asGuest('GET', '/guest/session', cookie)).status).toBe(401);
  });

  it('is metered per guest', async () => {
    const h = await start({ rateLimit: true });
    const cookie = guestCookieOf(await h.redeem(h.invite().token, FRIEND));
    const statuses: number[] = [];
    for (let i = 0; i < 45; i += 1) statuses.push((await h.asGuest('GET', '/guest/session', cookie)).status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(40);
    expect(statuses.at(-1)).toBe(429);
    // The owner is untouched.
    expect((await h.call('POST', '/auth/sign-in', { body: { password: PASSWORD } })).status).toBe(200);
  });
});

describe('guest abuse bounds', () => {
  it('bounds anonymous starts per address without touching the owner\'s buckets', async () => {
    const h = await start({ rateLimit: true });
    const statuses: number[] = [];
    for (let i = 0; i < 12; i += 1) statuses.push((await h.call('POST', '/guest/sign-in/start', { body: {} })).status);
    expect(statuses).toEqual([...Array<number>(10).fill(200), 429, 429]);
    expect((await h.call('POST', '/auth/sign-in', { body: { password: PASSWORD } })).status).toBe(200);
  });

  it('locks an address that keeps presenting bad tokens, on a guest counter only', async () => {
    const h = await start();
    let locked: ApiResult | undefined;
    for (let i = 0; i < 20 && locked === undefined; i += 1) {
      const res = await h.call('POST', '/guest/invite/start', { body: { inviteToken: 'x'.repeat(43) } });
      if (res.status === 423) locked = res;
      else expect(res.status).toBe(403);
    }
    expect(locked).toBeDefined();
    expect((await h.call('POST', '/guest/sign-in/start', { body: {} })).status).toBe(423);
    expect((await h.call('POST', '/auth/sign-in', { body: { password: PASSWORD } })).status).toBe(200);
    expect((await h.call('POST', '/auth/oidc/start', { body: {} })).status).toBe(200);
    const kinds = (h.hub.hub.db.prepare('SELECT throttle_key FROM throttle').all() as Array<{ throttle_key: string }>).map((r) => r.throttle_key).filter((k) => k.startsWith('oidc') || k.startsWith('password'));
    expect(kinds).toEqual([]);
  });

  it('a flood of guest starts cannot fill the owner\'s flow slots', async () => {
    const h = await start();
    const flows = createOidcFlows({ db: h.hub.hub.db, now: () => h.clock.t });
    const { inviteId } = h.invite();
    for (let i = 0; i < OIDC_MAX_ACTIVE_FLOWS; i += 1) expect(flows.start({ purpose: 'invite', inviteId, browserHash: 'a'.repeat(64), address: `10.0.${i}.1` }).status).toBe('ok');
    expect((await h.call('POST', '/guest/sign-in/start', { body: {} })).status).toBe(503);
    expect((await h.call('POST', '/auth/oidc/start', { body: {} })).status).toBe(200);
  });

  it('one address holds only a few sign-in flows, and can still redeem an invite', async () => {
    const h = await start();
    const statuses: number[] = [];
    for (let i = 0; i < OIDC_MAX_GUEST_FLOWS_PER_ADDRESS + 2; i += 1) statuses.push((await h.call('POST', '/guest/sign-in/start', { body: {} })).status);
    expect(statuses).toEqual([...Array<number>(OIDC_MAX_GUEST_FLOWS_PER_ADDRESS).fill(200), 503, 503]);
    expect((await h.redeem(h.invite().token, FRIEND)).status).toBe(302);
    expect((await h.call('POST', '/auth/oidc/start', { body: {} })).status).toBe(200);
  });
});

describe('sharing off', () => {
  it('refuses every guest sign-in until it is turned on, and again while paused', async () => {
    const h = await start({ sharing: false });
    const { token } = h.invite();
    for (const [enabled, paused] of [[false, false], [true, true]] as const) {
      h.share(enabled, paused);
      for (const res of [
        await h.call('POST', '/guest/invite/start', { body: { inviteToken: token } }),
        await h.call('POST', '/guest/invite/start', { body: { inviteToken: 'x'.repeat(43) } }),
        await h.call('POST', '/guest/sign-in/start', { body: {} }),
      ]) {
        expect(res.status).toBe(403);
        expect(res.json.error.message).toBe('Sharing is not turned on.');
      }
    }
    expect(count(h, 'SELECT COUNT(*) AS n FROM oidc_flows')).toBe(0);
  });

  it('pausing refuses a pending callback and a live session, which can still sign out, and resuming restores it', async () => {
    const h = await start();
    const { token } = h.invite();
    const pending = await h.call('POST', '/guest/invite/start', { body: { inviteToken: token } });
    h.share(true, true);
    const refused = await h.finish(pending, FRIEND);
    expect(locationOf(refused)).toBe('/shared?signIn=unavailable');
    expect(sessionSet(refused)).toBe(false);
    h.share(true);
    const cookie = guestCookieOf(await h.redeem(token, FRIEND));
    const csrf = (await h.asGuest('GET', '/guest/session', cookie)).json.csrfToken as string;
    h.share(true, true);
    expect((await h.asGuest('GET', '/guest/session', cookie)).status).toBe(403);
    h.share(true);
    expect((await h.asGuest('GET', '/guest/session', cookie)).status).toBe(200);
    h.share(false);
    expect((await h.asGuest('POST', '/guest/sign-out', cookie, { csrf })).status).toBe(200);
  });
});

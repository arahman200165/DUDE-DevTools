import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PHONE_OWNER_CREDENTIAL_TTL_MS, PHONE_OWNER_TOKEN_TTL_MS } from '@dude-devtools/contracts/hub';
import { resolveOwner } from '../auth/owner-auth.js';
import type { OwnerContext } from '../auth/owner-auth.js';
import { resolvePhoneToken } from '../auth/phone-owner.js';
import { enteredPasswordRecently, isSteppedUp, STEP_UP_WINDOW_MS } from '../auth/sessions.js';
import { PASSWORD, startAuthHub } from './auth-test-helpers.js';
import type { AuthHub, Signed } from './auth-test-helpers.js';
import { enrolled, newDevice } from './device-test-helpers.js';

const P = '/auth/owner/phone';
const SIGN_INS = '/owner/phone-sign-ins';
/** A listed route with no side effects and no SaveSphere needed: any answer but 401 or 403 means the credential was accepted. */
const LISTED = '/savesphere/summaries?targetKind=item&targetId=x';
const WRONG = 'wrong password entirely';

type Phone = Awaited<ReturnType<typeof enrolled>>;

describe('Android owner sign-in (PD-283)', () => {
  let hub: AuthHub;
  let owner: Signed;
  let phone: Phone;
  let laptop: Phone;
  let start: number;

  beforeAll(async () => {
    hub = await startAuthHub({});
    owner = await hub.signIn();
    phone = await enrolled(hub, owner, newDevice(), { platform: 'android' });
    laptop = await enrolled(hub, owner);
    start = hub.clock.t;
  });
  afterAll(async () => { await hub.close(); });
  beforeEach(() => { hub.clock.t = start; hub.hub.hub.db.prepare('DELETE FROM throttle').run(); });

  const signInPhone = (persist = true, device: Phone = phone, password = PASSWORD) => hub.call('POST', `${P}/sign-in`, { bearer: device.token, body: { password, persist } });
  const exchange = (secret: string, device: Phone = phone) => hub.call('POST', `${P}/token`, { bearer: device.token, body: { secret } });
  const use = (token: string) => hub.call('GET', LISTED, { bearer: token });
  const contextOf = (token: string): OwnerContext => {
    const resolved = resolveOwner(
      { headers: { authorization: `Bearer ${token}` }, method: 'GET', routeOptions: { url: '/api/v1/savesphere/summaries' } } as never,
      { db: hub.hub.hub.db, now: () => hub.clock.t },
    );
    if (!resolved.ok) throw new Error(resolved.message);
    return resolved.owner;
  };

  it('mints with the password, exchanges the secret for a 15-minute token, and stores only hashes', async () => {
    const res = await signInPhone();
    expect(res.status).toBe(200);
    expect(res.raw.headers['cache-control']).toBe('no-store');
    expect(res.json.secret).toMatch(/^dpc_/);
    expect(Date.parse(res.json.credentialExpiresAt)).toBe(hub.clock.t + PHONE_OWNER_CREDENTIAL_TTL_MS);
    const next = await exchange(res.json.secret);
    expect(next.status).toBe(200);
    expect(Date.parse(next.json.expiresAt)).toBe(hub.clock.t + PHONE_OWNER_TOKEN_TTL_MS);
    expect([401, 403]).not.toContain((await use(next.json.accessToken)).status);
    const db = hub.hub.hub.db;
    const dump = JSON.stringify(['phone_owner_credentials', 'phone_owner_tokens', 'audit_events'].map((table) => db.prepare(`SELECT * FROM ${table}`).all()));
    for (const raw of [res.json.secret, res.json.accessToken, next.json.accessToken, PASSWORD]) expect(dump).not.toContain(raw);
  });

  it('refuses a wrong password, a device that is not a phone, another device\'s secret and a caller with no device token', async () => {
    expect((await signInPhone(true, phone, WRONG)).status).toBe(403);
    expect((await signInPhone(true, laptop)).status).toBe(403);
    const minted = await signInPhone();
    expect((await exchange(minted.json.secret, laptop)).status).toBe(401);
    expect((await hub.call('POST', `${P}/token`, { body: { secret: minted.json.secret } })).status).toBe(401);
  });

  it('keeps no credential for a password-only sign-in', async () => {
    const res = await signInPhone(false);
    expect(res.json.secret).toBeNull();
    expect((await hub.call('GET', SIGN_INS, { cookie: owner.cookie })).json).toEqual([]);
    expect([401, 403]).not.toContain((await use(res.json.accessToken)).status);
    hub.clock.t += PHONE_OWNER_TOKEN_TTL_MS;
    expect((await use(res.json.accessToken)).status).toBe(401);
  });

  it('is stepped up only by a password entry, for five minutes', async () => {
    const res = await signInPhone();
    const token: string = (await exchange(res.json.secret)).json.accessToken;
    const stepped = (): boolean => {
      const { session } = contextOf(token);
      expect(isSteppedUp(session, hub.clock.t)).toBe(enteredPasswordRecently(session, hub.clock.t));
      return isSteppedUp(session, hub.clock.t);
    };
    expect(stepped()).toBe(false);
    expect((await hub.call('POST', `${P}/step-up`, { bearer: token, body: { password: WRONG } })).status).toBe(403);
    expect(stepped()).toBe(false);
    expect((await hub.call('POST', `${P}/step-up`, { bearer: token, body: { password: PASSWORD } })).status).toBe(200);
    expect(stepped()).toBe(true);
    hub.clock.t += STEP_UP_WINDOW_MS;
    expect(stepped()).toBe(false);
    // The web's step-up is not the phone's route, and the phone's is not the web's.
    expect((await hub.call('POST', `${P}/step-up`, { cookie: owner.cookie, csrf: owner.csrf, body: { password: PASSWORD } })).status).toBe(403);
    expect((await hub.call('POST', '/auth/step-up', { bearer: token, body: { password: PASSWORD } })).status).toBe(403);
  });

  it('ends with a new sign-in, the phone\'s sign-out, a Devices revoke, 30 days and "sign out everywhere"', async () => {
    const live = async (): Promise<{ secret: string; token: string }> => {
      const res = await signInPhone();
      return { secret: res.json.secret, token: res.json.accessToken };
    };
    const dead = async (s: { secret: string; token: string }): Promise<void> => {
      expect((await use(s.token)).status).toBe(401);
      expect((await exchange(s.secret)).status).toBe(401);
    };

    const first = await live();
    const second = await live();
    await dead(first);
    expect((await hub.call('POST', `${P}/sign-out`, { bearer: phone.token })).status).toBe(200);
    await dead(second);

    const third = await live();
    const rows = (await hub.call('GET', SIGN_INS, { cookie: owner.cookie })).json as Array<{ credentialId: string; deviceId: string }>;
    expect(rows.map((r) => r.deviceId)).toEqual([phone.device.deviceId]);
    expect((await hub.call('GET', SIGN_INS, { bearer: third.token })).status).toBe(403);
    const revoke = `${SIGN_INS}/${rows[0]!.credentialId}/revoke`;
    expect((await hub.call('POST', revoke, { cookie: owner.cookie, csrf: owner.csrf })).status).toBe(200);
    expect((await hub.call('POST', revoke, { cookie: owner.cookie, csrf: owner.csrf })).status).toBe(404);
    await dead(third);

    const fourth = await live();
    expect(resolvePhoneToken(hub.hub.hub.db, fourth.token, hub.clock.t)).not.toBeNull();
    expect(resolvePhoneToken(hub.hub.hub.db, fourth.token, hub.clock.t + PHONE_OWNER_CREDENTIAL_TTL_MS)).toBeNull();

    const signedIn = await hub.signIn();
    const session = { cookie: signedIn.cookie, csrf: signedIn.csrf };
    const preview = await hub.call('POST', '/sessions/revoke-all/preview', session);
    expect((await hub.call('POST', '/sessions/revoke-all', { ...session, body: { confirmToken: preview.json.confirmToken } })).status).toBe(200);
    await dead(fourth);
    owner = signedIn;
  });

  it('ends when the device is revoked', async () => {
    const other = await enrolled(hub, owner, newDevice(), { platform: 'android' });
    const res = await signInPhone(true, other);
    const session = { cookie: owner.cookie, csrf: owner.csrf };
    const preview = await hub.call('POST', `/devices/${other.device.deviceId}/revoke/preview`, session);
    expect((await hub.call('POST', `/devices/${other.device.deviceId}/revoke`, { ...session, body: { confirmToken: preview.json.confirmToken } })).status).toBe(200);
    expect((await use(res.json.accessToken)).status).toBe(401);
    expect((await exchange(res.json.secret, other)).status).toBe(401);
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import { ensureLayout } from '../config/data-dir.js';
import { openSaveSphereDb } from '../savesphere-db/open.js';
import { createNotesServices } from '../savesphere/index.js';
import { PASSWORD, startAuthHub } from './auth-test-helpers.js';
import type { ApiResult, AuthHub, CallOptions, Signed } from './auth-test-helpers.js';
import { enrolled } from './device-test-helpers.js';
import { hubLoggerOptions } from './logger.js';
import { tempDir } from './test-helpers.js';

/** Public links over the real Hub (32-SS6, Milestone 1061, PD-277, PD-279, PD-281): the owner's routes and the anonymous open and visit routes. */
const OPEN = { perMinute: 600_000, burst: 100_000 };
const LINK_PASSWORD = 'a password for the link';

const open: Array<() => Promise<void>> = [];
afterEach(async () => { while (open.length > 0) await open.pop()!(); });

async function start(limits: { publicOpen?: { perMinute: number; burst: number } } = {}) {
  const opened = openSaveSphereDb(ensureLayout(tempDir('hub-links-')));
  if (opened.status !== 'ready') throw new Error('savesphere.db not ready');
  const sdb = opened.store;
  const logs: string[] = [];
  let h!: AuthHub;
  const services = createNotesServices({ db: sdb.db, now: () => h.clock.t });
  h = await startAuthHub({
    saveSphereSharing: { db: sdb.db },
    saveSphereNotes: { services },
    logger: hubLoggerOptions({ write: (chunk: string) => { logs.push(chunk); } }, { DUDE_HUB_LOG_LEVEL: 'trace' }),
    rateLimit: { publicAddress: OPEN, publicOpen: limits.publicOpen ?? OPEN },
  });
  open.push(async () => { await h.close(); sdb.close(); });
  let owner: Signed = await h.signIn();
  const api = (method: string, path: string, body?: unknown, extra: CallOptions = {}): Promise<ApiResult> =>
    h.call(method, `/savesphere${path}`, { cookie: owner.cookie, csrf: owner.csrf, ...(body === undefined ? {} : { body }), ...extra });
  const ok = async (method: string, path: string, body?: unknown, status = 200): Promise<any> => {
    const res = await api(method, path, body);
    expect(res.status, res.raw.body).toBe(status);
    return res.json;
  };
  const item = (id: string, type = 'note'): string => {
    sdb.db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, ?, ?, '2026-03-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z')").run(id, type, id);
    return id;
  };
  const make = async (extra: Record<string, unknown> = {}): Promise<{ link: any; token: string; path: string; url: string | null }> => {
    const made = await ok('POST', '/public-links', { target: { kind: 'item', id: item(`n${Math.random().toString(36).slice(2, 10)}`) }, ...extra }, 201);
    return { ...made, token: made.path.slice(made.path.indexOf('#') + 1) };
  };
  const visitorOpen = (body: unknown, extra: CallOptions = {}): Promise<ApiResult> => h.call('POST', '/public/open', { body, ...extra });
  const visitorGet = (linkId: string, cookie: string, extra: Record<string, string> = {}): Promise<ApiResult> => h.call('GET', `/public/links/${linkId}/visit`, { headers: { cookie, ...extra } });
  const cookieOf = (res: ApiResult): string => /__Host-dude_visit_[^;]+/.exec([res.raw.headers['set-cookie'] ?? []].flat().join('\n'))?.[0] ?? '';
  return {
    ...h, sdb, logs, api, ok, item, make, visitorOpen, visitorGet, cookieOf,
    owner: () => owner,
    signInAgain: async () => { owner = await h.signIn(); },
    enable: () => ok('PATCH', '/sharing', { enabled: true }),
    audits: (): string => JSON.stringify([h.hub.hub.db.prepare('SELECT event, detail_json FROM audit_events').all(), sdb.db.prepare('SELECT event, payload_json FROM audit_outbox').all()]),
    events: (): string[] => [
      ...(h.hub.hub.db.prepare("SELECT event FROM audit_events WHERE event LIKE 'public-link.%' ORDER BY seq").all() as Array<{ event: string }>),
      ...(sdb.db.prepare("SELECT event FROM audit_outbox WHERE event LIKE 'public-link.%' ORDER BY id").all() as Array<{ event: string }>),
    ].map((r) => r.event),
  };
}

describe('owner public-link routes', () => {
  it('serves the owner cookie with CSRF and the owner bearer, never a device or a stranger', async () => {
    const h = await start();
    expect((await h.call('GET', '/savesphere/public-links')).status).toBe(401);
    const body = { target: { kind: 'item', id: h.item('a') } };
    expect((await h.call('POST', '/savesphere/public-links', { cookie: h.owner().cookie, body })).status).toBe(403);
    const device = await enrolled(h, h.owner());
    expect((await h.call('GET', '/savesphere/public-links', { bearer: device.token })).status).toBe(403);
    const bearer = (await h.call('POST', '/auth/owner/bearer', { bearer: device.token, body: { password: PASSWORD } })).json.accessToken as string;
    expect((await h.call('POST', '/savesphere/public-links', { bearer, body })).status).toBe(201);
  });

  it('needs a password entry within 5 minutes to make a link, on both session kinds, and not to change or revoke it', async () => {
    const h = await start();
    const device = await enrolled(h, h.owner());
    const bearer = (await h.call('POST', '/auth/owner/bearer', { bearer: device.token, body: { password: PASSWORD } })).json.accessToken as string;
    const made = await h.make();
    h.clock.t += 5 * 60_000;
    const body = { target: { kind: 'item', id: h.item('a') } };
    for (const res of [await h.api('POST', '/public-links', body), await h.call('POST', '/savesphere/public-links', { bearer, body })]) {
      expect([res.status, res.json.error.code]).toEqual([403, 'step-up-required']);
    }
    const changed = await h.ok('PATCH', `/public-links/${made.link.id}`, { basedOnRevision: 1, hideDownloads: true });
    expect(changed).toMatchObject({ hideDownloads: true, revision: 2 });
    expect((await h.ok('POST', `/public-links/${made.link.id}/revoke`)).state).toBe('revoked');
  });

  it('needs that password entry to widen a link, on both session kinds, and never to narrow one', async () => {
    const h = await start();
    const device = await enrolled(h, h.owner());
    const bearer = (await h.call('POST', '/auth/owner/bearer', { bearer: device.token, body: { password: PASSWORD } })).json.accessToken as string;
    const have = h.item('have');
    const more = h.item('more');
    const made = await h.make({ includedItemIds: [have], password: 'first link password', viewLimit: 5, stripMetadata: true, hideDownloads: true });
    const path = `/public-links/${made.link.id}`;
    h.clock.t += 5 * 60_000;
    const widenings: Array<Record<string, unknown>> = [
      { includedItemIds: [have, more] }, { password: null }, { password: 'second link password' }, { expiresInDays: 60 }, { expiresInDays: null },
      { viewLimit: 6 }, { viewLimit: null }, { stripMetadata: false }, { hideDownloads: false },
      // One widening field refuses the whole change.
      { viewLimit: 1, hideDownloads: false },
    ];
    for (const change of widenings) {
      const body = { basedOnRevision: 1, ...change };
      for (const res of [await h.api('PATCH', path, body), await h.call('PATCH', `/savesphere${path}`, { bearer, body })]) {
        expect([res.status, res.json.error.code], JSON.stringify(change)).toEqual([403, 'step-up-required']);
      }
    }
    expect(await h.ok('GET', path), 'a refused change writes nothing').toEqual(made.link);

    // Narrowing, and repeating what is already so, stays free.
    let revision = 1;
    for (const change of [{ includedItemIds: [have] }, { includedItemIds: [] }, { expiresInDays: 7 }, { viewLimit: 3 }, { viewLimit: 3 }, { stripMetadata: true }, { hideDownloads: true }]) {
      revision = (await h.ok('PATCH', path, { basedOnRevision: revision, ...change })).revision;
    }
    // A first password narrows.
    const open = await h.api('POST', '/public-links', { target: { kind: 'item', id: have } });
    expect(open.status).toBe(403);
    await h.signInAgain();
    const unprotected = await h.make({ expiresInDays: null });
    h.clock.t += 5 * 60_000;
    const unprotectedPath = `/public-links/${unprotected.link.id}`;
    expect(await h.ok('PATCH', unprotectedPath, { basedOnRevision: 1, password: 'a new link password' })).toMatchObject({ hasPassword: true });
    expect(await h.ok('PATCH', unprotectedPath, { basedOnRevision: 2, expiresInDays: 90, viewLimit: 2 })).toMatchObject({ viewLimit: 2 });

    // With the password just entered, a widening goes through.
    await h.signInAgain();
    expect(await h.ok('PATCH', path, { basedOnRevision: revision, includedItemIds: [have, more], password: null, expiresInDays: null, viewLimit: null, stripMetadata: false, hideDownloads: false }))
      .toMatchObject({ includedItemIds: expect.arrayContaining([have, more]), hasPassword: false, expiresAt: null, viewLimit: null, stripMetadata: false, hideDownloads: false });
  });

  it('answers the token once, in the fragment, with the PD-277 defaults', async () => {
    const h = await start();
    const made = await h.make();
    expect(made.path).toMatch(/^\/s\/#[A-Za-z0-9_-]{43}$/);
    expect(made.link).toMatchObject({ hasPassword: false, viewLimit: null, viewCount: 0, stripMetadata: true, hideDownloads: false, state: 'live', revision: 1 });
    expect(Date.parse(made.link.expiresAt) - h.clock.t).toBe(30 * 86_400_000);
    expect((await h.make({ expiresInDays: null })).link.expiresAt).toBeNull();
    const listed = JSON.stringify([await h.ok('GET', '/public-links'), await h.ok('GET', `/public-links/${made.link.id}`)]);
    expect(listed).not.toContain(made.token);
    expect(JSON.stringify(h.sdb.db.prepare('SELECT * FROM public_links').all())).not.toContain(made.token);
    expect(h.audits()).not.toContain(made.token);
  });

  it('refuses what can never be shared, bad bounds and stale or ended links', async () => {
    const h = await start();
    for (const type of ['journal', 'flashcard']) {
      expect((await h.api('POST', '/public-links', { target: { kind: 'item', id: h.item(type, type) } })).status).toBe(400);
    }
    expect((await h.api('POST', '/public-links', { target: { kind: 'item', id: 'no-such-item' } })).status).toBe(404);
    const body = (extra: object) => ({ target: { kind: 'item', id: h.item(`i${Math.random().toString(36).slice(2, 8)}`) }, ...extra });
    for (const bad of [{ password: 'short' }, { password: '        ' }, { expiresInDays: 0 }, { expiresInDays: 4000 }, { viewLimit: 0 }]) {
      expect((await h.api('POST', '/public-links', body(bad))).status, JSON.stringify(bad)).toBe(400);
    }
    const made = await h.make();
    expect((await h.api('PATCH', `/public-links/${made.link.id}`, { basedOnRevision: 7, viewLimit: 3 })).status).toBe(409);
    await h.ok('POST', `/public-links/${made.link.id}/revoke`);
    expect((await h.api('PATCH', `/public-links/${made.link.id}`, { basedOnRevision: 2, expiresInDays: null })).status).toBe(400);
    expect((await h.ok('GET', '/public-links')).links).toEqual([]);
    expect((await h.ok('GET', '/public-links?includeRevoked=true')).links).toHaveLength(1);
  });

  it('lists the items one step away and publishes only the ones ticked', async () => {
    const h = await start();
    await h.enable();
    const [shared, linked, other] = [h.item('shared'), h.item('linked'), h.item('other')];
    const secret = h.item('secret', 'journal');
    for (const to of [linked, other, secret]) {
      h.sdb.db.prepare("INSERT INTO links(id, from_item_id, to_item_id, kind, source, created_at) VALUES(?, ?, ?, 'related', 'manual', '2026-03-01T00:00:00.000Z')").run(`l-${to}`, shared, to);
    }
    const target = { kind: 'item', id: shared };
    const candidates = await h.ok('POST', '/public-links/candidates', { target });
    expect(candidates.items.map((i: { itemId: string }) => i.itemId).sort()).toEqual([linked, other]);
    for (const bad of [[secret], ['no-such-item']]) expect([400, 404]).toContain((await h.api('POST', '/public-links', { target, includedItemIds: bad })).status);
    expect((await h.ok('GET', '/public-links')).links).toEqual([]);

    const made = await h.ok('POST', '/public-links', { target, includedItemIds: [linked] }, 201);
    expect(made.link.includedItemIds).toEqual([linked]);
    const opened = await h.visitorOpen({ token: made.path.slice(made.path.indexOf('#') + 1) });
    const cookie = h.cookieOf(opened);
    const status = async (id: string): Promise<number> => (await h.call('GET', `/public/links/${made.link.id}/items/${id}`, { headers: { cookie } })).status;
    expect([await status(shared), await status(linked), await status(other), await status(secret)]).toEqual([200, 200, 404, 404]);

    const changed = await h.ok('PATCH', `/public-links/${made.link.id}`, { basedOnRevision: 1, includedItemIds: [other] });
    expect(changed).toMatchObject({ includedItemIds: [other], revision: 2 });
    expect([await status(linked), await status(other)]).toEqual([404, 200]);
    h.sdb.db.prepare("UPDATE items SET trashed_at = '2026-03-02T00:00:00.000Z' WHERE id = ?").run(other);
    expect(await status(other)).toBe(404);
    // A change that says nothing about the list keeps it, a trashed item on it included.
    expect((await h.ok('PATCH', `/public-links/${made.link.id}`, { basedOnRevision: 2, includedItemIds: [other], viewLimit: 9 })).includedItemIds).toEqual([other]);
    h.sdb.db.prepare('DELETE FROM items WHERE id = ?').run(other);
    expect((await h.ok('GET', `/public-links/${made.link.id}`)).includedItemIds).toEqual([]);
  });

  it('keeps at most 200 links live', async () => {
    const h = await start();
    const made = await h.make();
    const columns = 'token_hash, target_kind, item_id, created_at, updated_at';
    const id = (h.sdb.db.prepare('SELECT item_id FROM public_links').get() as { item_id: string }).item_id;
    for (let i = 1; i < 200; i += 1) {
      h.sdb.db.prepare(`INSERT INTO public_links(id, ${columns}) VALUES(?, ?, 'item', ?, '2026-03-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z')`).run(`x${i}`, `${i}`.padStart(64, '0'), id);
    }
    const body = { target: { kind: 'item', id: h.item('more') } };
    expect((await h.api('POST', '/public-links', body)).status).toBe(409);
    await h.ok('POST', `/public-links/${made.link.id}/revoke`);
    expect((await h.api('POST', '/public-links', body)).status).toBe(201);
  });
});

describe('a visitor', () => {
  it('opens a link with the token in the body, gets one visit cookie and is counted once', async () => {
    const h = await start();
    await h.enable();
    const made = await h.make();
    const first = await h.visitorOpen({ token: made.token });
    expect(first.status, first.raw.body).toBe(200);
    expect(first.json).toEqual({ status: 'open', visit: { linkId: made.link.id, expiresAt: new Date(h.clock.t + 3_600_000).toISOString(), hideDownloads: false } });
    expect(first.raw.headers['cache-control']).toBe('no-store');
    expect(first.setCookie).toMatch(new RegExp(`^__Host-dude_visit_${made.link.id}=[A-Za-z0-9_-]{43}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=3600$`));
    const cookie = h.cookieOf(first);
    const again = await h.visitorOpen({ token: made.token }, { headers: { cookie } });
    expect([again.status, again.setCookie]).toEqual([200, undefined]);
    expect((await h.visitorGet(made.link.id, cookie)).status).toBe(200);
    expect(await h.ok('GET', `/public-links/${made.link.id}`)).toMatchObject({ viewCount: 1 });
    expect((await h.ok('GET', `/public-links/${made.link.id}/access`)).days).toEqual([{ day: '2026-03-01', visits: 1, passwordFailures: 0 }]);
    for (const secret of [made.token, cookie.split('=')[1]!]) {
      expect(h.logs.join('')).not.toContain(secret);
      expect(h.audits()).not.toContain(secret);
    }
  });

  it('gets nothing while sharing is off or paused, and pause ends the visits', async () => {
    const h = await start();
    const made = await h.make();
    expect((await h.visitorOpen({ token: made.token })).status).toBe(403);
    await h.enable();
    const cookie = h.cookieOf(await h.visitorOpen({ token: made.token }));
    await h.ok('POST', '/sharing/pause', { paused: true });
    expect([(await h.visitorOpen({ token: made.token })).status, (await h.visitorGet(made.link.id, cookie)).status]).toEqual([403, 403]);
    await h.ok('POST', '/sharing/pause', { paused: false });
    expect((await h.visitorGet(made.link.id, cookie)).status).toBe(401);
    expect((await h.visitorOpen({ token: made.token })).status).toBe(200);
  });

  it('is cut off on the next request by revocation, expiry and a lowered view limit', async () => {
    const h = await start();
    await h.enable();
    const revoked = await h.make();
    const one = h.cookieOf(await h.visitorOpen({ token: revoked.token }));
    await h.ok('POST', `/public-links/${revoked.link.id}/revoke`);
    expect([(await h.visitorGet(revoked.link.id, one)).status, (await h.visitorOpen({ token: revoked.token })).status]).toEqual([401, 404]);

    const limited = await h.make({ viewLimit: 1 });
    const two = h.cookieOf(await h.visitorOpen({ token: limited.token }));
    expect((await h.visitorOpen({ token: limited.token })).status).toBe(404);
    expect((await h.visitorGet(limited.link.id, two)).status).toBe(200);

    const short = await h.make({ expiresInDays: 1 });
    h.clock.t += 86_400_000 - 60_000;
    const three = h.cookieOf(await h.visitorOpen({ token: short.token }));
    h.clock.t += 60_000;
    expect([(await h.visitorGet(short.link.id, three)).status, (await h.visitorOpen({ token: short.token })).status]).toEqual([401, 404]);
  });

  it('answers 404 once the target is trashed, and for a token nobody made', async () => {
    const h = await start();
    await h.enable();
    const made = await h.make();
    const cookie = h.cookieOf(await h.visitorOpen({ token: made.token }));
    h.sdb.db.prepare("UPDATE items SET trashed_at = '2026-03-01T00:00:00.000Z'").run();
    expect((await h.visitorGet(made.link.id, cookie)).status).toBe(404);
    const dead = await h.visitorOpen({ token: made.token });
    const unknown = await h.visitorOpen({ token: 'u'.repeat(43) });
    expect([dead.status, unknown.status]).toEqual([404, 404]);
    expect(dead.json.error).toEqual({ ...unknown.json.error });
  });

  it('asks for the password, locks after five wrong ones and never records it', async () => {
    const h = await start();
    await h.enable();
    const made = await h.make({ password: LINK_PASSWORD });
    expect(made.link.hasPassword).toBe(true);
    const asked = await h.visitorOpen({ token: made.token });
    expect([asked.status, asked.json, asked.setCookie]).toEqual([200, { status: 'password-required' }, undefined]);
    expect((await h.visitorOpen({ token: made.token, password: LINK_PASSWORD })).json.status).toBe('open');
    for (let i = 0; i < 5; i += 1) expect((await h.visitorOpen({ token: made.token, password: 'not the password' })).status).toBe(403);
    const locked = await h.visitorOpen({ token: made.token, password: LINK_PASSWORD });
    expect([locked.status, locked.raw.headers['retry-after']]).toEqual([423, '900']);
    // The owner signs in as before, and a new password opens the link again and ends the old visits.
    await h.signInAgain();
    await h.ok('PATCH', `/public-links/${made.link.id}`, { basedOnRevision: 1, password: 'another link password' });
    expect((await h.visitorOpen({ token: made.token, password: 'another link password' })).json.status).toBe('open');
    expect((await h.visitorOpen({ token: made.token, password: LINK_PASSWORD })).status).toBe(403);
    const everything = h.logs.join('') + h.audits();
    for (const secret of [LINK_PASSWORD, 'another link password', 'not the password']) expect(everything).not.toContain(secret);
    expect(h.events()).toContain('public-link.created');
    expect(h.events()).toContain('public-link.updated');
    expect(h.events()).toContain('public-link.refused');
  });

  it('is not the owner or a guest: other credentials are refused or ignored', async () => {
    const h = await start();
    await h.enable();
    const made = await h.make();
    expect((await h.visitorOpen({ token: made.token }, { headers: { authorization: 'Bearer something' } })).status).toBe(401);
    expect((await h.visitorGet(made.link.id, `__Host-dude_session=${h.owner().cookie}`)).status).toBe(401);
    const cookie = h.cookieOf(await h.visitorOpen({ token: made.token }));
    // The visit cookie reaches nothing of the owner's, and only its own link.
    expect((await h.call('GET', '/savesphere/public-links', { headers: { cookie } })).status).toBe(401);
    const other = await h.make();
    expect((await h.visitorGet(other.link.id, cookie.replace(made.link.id, other.link.id))).status).toBe(401);
    // A token in the path or query is not read.
    expect((await h.call('GET', `/public/links/${made.link.id}/visit?token=${made.token}`)).status).toBe(401);
    expect((await h.call('POST', `/public/open?token=${made.token}`, { body: {} })).status).toBe(400);
  });

  it('is rate limited when opening', async () => {
    const h = await start({ publicOpen: { perMinute: 30, burst: 3 } });
    await h.enable();
    const made = await h.make();
    const statuses: number[] = [];
    for (let i = 0; i < 5; i += 1) statuses.push((await h.visitorOpen({ token: made.token })).status);
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
  });
});

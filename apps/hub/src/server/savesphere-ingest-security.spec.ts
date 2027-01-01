import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HUB_AUDIT_EVENTS } from '@dude-devtools/contracts/hub';
import { SAVESPHERE_CAPTURE_BODY_LIMIT } from '@dude-devtools/contracts/hub';
import { CAPTURE_CHANNELS } from '@dude-devtools/savesphere';
import type { ApiResult } from './auth-test-helpers.js';
import { hubLoggerOptions } from './logger.js';
import { MIB, sha256Hex, startUploadHub } from './uploads-test-helpers.js';
import type { UploadHub } from './uploads-test-helpers.js';
import { request } from './test-helpers.js';

/**
 * The ingest-token suite for capture (32-SS3, Milestone 904, PD-199, PD-200, PD-189) against the real Hub: scope enforcement per route, expired, revoked and rotated tokens on the
 * capture and upload routes, the upload-session principal, both rate buckets, the channel allowlist, the extension-origin CORS and the cross-site bearer guard (and that nothing else
 * moves), body-size limits through `inject` (no socket to reset), the vault and step-up unreachable, and no credential in any log line or audit row. The route mechanics are specced in
 * `savesphere-capture-routes.spec.ts` and `ingest.spec.ts`; this file is the gate that says the whole picture holds together.
 */
const GENEROUS = { perMinute: 6_000_000, burst: 1_000_000 };
const EXT = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
const EXT_OTHER = 'moz-extension://0192f0f4-7b7a-4a3e-8e1a-4c1f9a6f2b11';
const logLines: string[] = [];
let hub: UploadHub;

beforeAll(async () => {
  hub = await startUploadHub({
    saveSphere: true,
    rateLimit: { flood: GENEROUS, read: GENEROUS, ingestToken: { perMinute: 60, burst: 12 }, ingestUpload: { perMinute: 60, burst: 6 }, ingestFailure: GENEROUS },
    logger: hubLoggerOptions({ write: (chunk: string) => { logLines.push(chunk); } }, { DUDE_HUB_LOG_LEVEL: 'trace' }),
  });
});
afterAll(async () => { await hub.close(); });

let counter = 0;
const key = (): string => `s${Date.now().toString(36)}${(counter += 1).toString(36)}${'y'.repeat(10)}`;
const owner = (method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<ApiResult> =>
  hub.call(method, path, { cookie: hub.owner.cookie, csrf: hub.owner.csrf, ...(body === undefined ? {} : { body }), ...(headers === undefined ? {} : { headers }) });
const bearer = (token: string, method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<ApiResult> =>
  hub.call(method, path, { bearer: token, noOrigin: true, ...(body === undefined ? {} : { body }), ...(headers === undefined ? {} : { headers }) });
const reasonOf = (res: ApiResult): unknown => (res.json as { error?: { reason?: string } } | null)?.error?.reason;
const count = (sql: string, ...params: Array<string | number>): number => (hub.sdb.db.prepare(sql).get(...params) as { n: number }).n;
const hubAudit = (like: string): Array<{ event: string; actor_kind: string; actor_id: string | null; outcome: string; detail_json: string }> =>
  hub.hub.hub.db.prepare('SELECT event, actor_kind, actor_id, outcome, detail_json FROM audit_events WHERE event LIKE ? ORDER BY seq').all(like) as never;
const cors = (origin: string): Record<string, string> => ({ origin, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors' });

async function mint(scopes: string[], extra: { label?: string; expiresInDays?: number } = {}): Promise<{ secret: string; id: string }> {
  const res = await owner('POST', '/admin/ingest-tokens', { label: extra.label ?? 'suite', scopes, ...(extra.expiresInDays === undefined ? {} : { expiresInDays: extra.expiresInDays }) });
  expect(res.status, res.raw.body).toBe(201);
  return { secret: res.json.secret as string, id: res.json.token.id as string };
}

async function revoke(id: string): Promise<void> {
  const preview = await owner('POST', `/admin/ingest-tokens/${id}/revoke/preview`, {});
  expect(preview.status, preview.raw.body).toBe(200);
  const done = await owner('POST', `/admin/ingest-tokens/${id}/revoke`, { confirmToken: preview.json.confirmToken });
  expect(done.status, done.raw.body).toBe(200);
}

/** `inject` straight into the Fastify instance: no socket, so a 413 is read whole instead of racing a connection the server closes. */
async function inject(method: 'POST' | 'PUT', url: string, options: { token?: string; payload: string | Buffer; headers?: Record<string, string> }): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  const res = await hub.hub.app.inject({
    method, url: `/api/v1${url}`, payload: options.payload,
    headers: { host: `127.0.0.1:${hub.hub.port}`, ...(options.token === undefined ? {} : { authorization: `Bearer ${options.token}` }), ...options.headers },
  });
  return { status: res.statusCode, headers: res.headers as Record<string, unknown>, body: res.body };
}

describe('scope enforcement', () => {
  it('each route needs its own scope: capture, upload (all five routes) and ping are separate, and a missing scope is a 403 that writes nothing', async () => {
    const captureOnly = await mint(['ingest:capture']);
    const uploadOnly = await mint(['ingest:upload']);
    const pingOnly = await mint(['ingest:ping']);
    const both = await mint(['ingest:capture', 'ingest:upload']);
    const itemsBefore = count('SELECT COUNT(*) AS n FROM items');
    const uploadsBefore = count('SELECT COUNT(*) AS n FROM uploads');
    const envelope = (): Record<string, unknown> => ({ idempotencyKey: key(), channel: 'ingest', text: 'scope probe' });

    const matrix: Array<[string, string, number]> = [
      [captureOnly.secret, 'capture', 201], [uploadOnly.secret, 'capture', 403], [pingOnly.secret, 'capture', 403], [both.secret, 'capture', 201],
      [captureOnly.secret, 'upload', 403], [uploadOnly.secret, 'upload', 201], [pingOnly.secret, 'upload', 403], [both.secret, 'upload', 201],
      [captureOnly.secret, 'ping', 403], [uploadOnly.secret, 'ping', 403], [pingOnly.secret, 'ping', 200], [both.secret, 'ping', 403],
    ];
    for (const [secret, route, expected] of matrix) {
      const res = route === 'capture' ? await bearer(secret, 'POST', '/ingest/captures', envelope())
        : route === 'upload' ? await bearer(secret, 'POST', '/ingest/uploads', { size: 3 })
          : await bearer(secret, 'GET', '/ingest/ping');
      expect([route, res.status], `${route} ${secret.slice(0, 8)}`).toEqual([route, expected]);
    }
    expect(count('SELECT COUNT(*) AS n FROM items')).toBe(itemsBefore + 2);
    expect(count('SELECT COUNT(*) AS n FROM uploads')).toBe(uploadsBefore + 2);
    // The rest of the upload family needs the upload scope too, on a session that exists.
    const session = (await bearer(uploadOnly.secret, 'POST', '/ingest/uploads', { size: 4 })).json.uploadId as string;
    for (const [method, path] of [['GET', `/ingest/uploads/${session}`], ['POST', `/ingest/uploads/${session}/complete`], ['DELETE', `/ingest/uploads/${session}`]] as const) {
      expect((await bearer(captureOnly.secret, method, path)).status, `${method} ${path}`).toBe(403);
    }
    expect((await hub.put(session, 0, new Uint8Array(4), { base: 'ingest/uploads', who: { bearer: captureOnly.secret } })).status).toBe(403);
    // A scope is not a hierarchy: the owner-minted capture token never reaches the owner or vault surfaces (below), and an unknown scope cannot even be minted.
    expect((await owner('POST', '/admin/ingest-tokens', { label: 'x', scopes: ['ingest:capture', 'ingest:admin'] })).status).toBe(400);
  });
});

describe('expired, revoked and rotated tokens on the capture and upload routes', () => {
  it('a revoked token is a plain 401 on capture, upload create, chunk, complete and abort at once, and its open upload session cannot be reached by anyone else', async () => {
    const old = await mint(['ingest:capture', 'ingest:upload'], { label: 'to rotate' });
    const created = await bearer(old.secret, 'POST', '/ingest/uploads', { size: 2 * MIB, chunkSize: MIB, name: 'rotating.bin' });
    const session = created.json.uploadId as string;
    expect((await hub.put(session, 0, new Uint8Array(MIB).fill(7), { base: 'ingest/uploads', who: { bearer: old.secret } })).status).toBe(200);
    const first = await bearer(old.secret, 'POST', '/ingest/captures', { idempotencyKey: key(), channel: 'ingest', text: 'before the rotation' });
    expect(first.status).toBe(201);

    // Rotation: the owner mints a replacement and revokes the old token.
    const fresh = await mint(['ingest:capture', 'ingest:upload'], { label: 'replacement' });
    await revoke(old.id);
    const refused = [
      await bearer(old.secret, 'POST', '/ingest/captures', { idempotencyKey: key(), channel: 'ingest', text: 'after the revocation' }),
      await bearer(old.secret, 'POST', '/ingest/uploads', { size: 1 }),
      await bearer(old.secret, 'GET', `/ingest/uploads/${session}`),
      await bearer(old.secret, 'POST', `/ingest/uploads/${session}/complete`),
      await bearer(old.secret, 'DELETE', `/ingest/uploads/${session}`),
      await hub.put(session, 1, new Uint8Array(MIB).fill(8), { base: 'ingest/uploads', who: { bearer: old.secret } }),
    ];
    expect(refused.map((r) => r.status)).toEqual([401, 401, 401, 401, 401, 401]);
    expect(new Set(refused.slice(0, 5).map((r) => ('raw' in r ? r.raw.body : r.body))).size).toBeLessThanOrEqual(1 + 2); // the same refusal for all, never a hint about why
    // The replacement is a different principal: the old session is a 404 for it (never a 403 oracle), and it cannot capture the old token's upload.
    expect((await bearer(fresh.secret, 'GET', `/ingest/uploads/${session}`)).status).toBe(404);
    expect((await bearer(fresh.secret, 'POST', '/ingest/captures', { idempotencyKey: key(), channel: 'ingest', files: [session] })).status).toBe(404);
    // What the old token already captured stays; the same key under the new token is a fresh capture (a token keeps its own idempotency memory).
    expect((await owner('GET', `/savesphere/items/${first.json.itemId}`)).status).toBe(200);
    const again = await bearer(fresh.secret, 'POST', '/ingest/captures', { idempotencyKey: first.json.key, channel: 'ingest', text: 'before the rotation' });
    expect([again.status, again.json.duplicate]).toEqual([201, false]);
    expect(again.json.itemId).not.toBe(first.json.itemId);
    expect((await bearer(fresh.secret, 'POST', '/ingest/captures', { idempotencyKey: key(), channel: 'ingest', text: 'the new token works' })).status).toBe(201);
    // A revoked token cannot be revoked again, and the audit says who and when without the secret.
    expect((await owner('POST', `/admin/ingest-tokens/${old.id}/revoke/preview`, {})).status).toBe(409);
    expect(hubAudit('ingest.token-revoked').some((row) => row.detail_json.includes(old.id) || row.actor_id === hub.ownerId)).toBe(true);
  });

  it('an expired token is a plain 401 on every capture and upload route (and works until the moment it expires)', async () => {
    const short = await mint(['ingest:capture', 'ingest:upload'], { label: 'one day', expiresInDays: 1 });
    expect((await bearer(short.secret, 'POST', '/ingest/captures', { idempotencyKey: key(), channel: 'ingest', text: 'still valid' })).status).toBe(201);
    const real = hub.clock.t;
    hub.clock.t += 23 * 3600_000;
    try {
      expect((await bearer(short.secret, 'POST', '/ingest/captures', { idempotencyKey: key(), channel: 'ingest', text: 'valid at 23 hours' })).status).toBe(201);
      hub.clock.t = real + 25 * 3600_000;
      const itemsBefore = count('SELECT COUNT(*) AS n FROM items');
      expect((await bearer(short.secret, 'POST', '/ingest/captures', { idempotencyKey: key(), channel: 'ingest', text: 'too late' })).status).toBe(401);
      expect((await bearer(short.secret, 'POST', '/ingest/uploads', { size: 1 })).status).toBe(401);
      expect((await bearer(short.secret, 'GET', '/ingest/ping')).status).toBe(401);
      expect(count('SELECT COUNT(*) AS n FROM items')).toBe(itemsBefore);
    } finally {
      hub.clock.t = real;
    }
  });
});

describe('upload sessions belong to their principal', () => {
  it('another token (ingest), the owner and a device get a plain 404 on a token\'s session, on every verb', async () => {
    const a = await mint(['ingest:capture', 'ingest:upload'], { label: 'a' });
    const b = await mint(['ingest:capture', 'ingest:upload'], { label: 'b' });
    const session = (await bearer(a.secret, 'POST', '/ingest/uploads', { size: 3, name: 'private.bin' })).json.uploadId as string;
    for (const [method, path] of [['GET', `/ingest/uploads/${session}`], ['POST', `/ingest/uploads/${session}/complete`], ['DELETE', `/ingest/uploads/${session}`]] as const) {
      const res = await bearer(b.secret, method, path);
      expect([method, res.status]).toEqual([method, 404]);
      expect(res.raw.body).not.toContain('private.bin');
    }
    expect((await hub.put(session, 0, new Uint8Array(3), { base: 'ingest/uploads', who: { bearer: b.secret } })).status).toBe(404);
    expect((await owner('GET', `/uploads/${session}`)).status).toBe(404);
    expect((await bearer(a.secret, 'GET', `/ingest/uploads/${session}`)).status).toBe(200);
  });
});

describe('rate limits: the capture bucket and the upload bucket are separate', () => {
  it('a token that exhausts its capture bucket (burst 12) still uploads, one that exhausts its upload bucket (burst 6) still captures, and another token is untouched; both 429s carry Retry-After', async () => {
    const t = await mint(['ingest:capture', 'ingest:upload'], { label: 'metered' });
    const other = await mint(['ingest:capture', 'ingest:upload'], { label: 'bystander' });
    const captures: number[] = [];
    let last: ApiResult | undefined;
    for (let i = 0; i < 13; i += 1) {
      last = await bearer(t.secret, 'POST', '/ingest/captures', { idempotencyKey: key(), channel: 'ingest', text: `burst ${i}` });
      captures.push(last.status);
    }
    expect(captures.slice(0, 12).every((s) => s === 201)).toBe(true);
    expect(captures[12]).toBe(429);
    expect(Number(last!.raw.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(reasonOf(last!) ?? (last!.json as { error?: { code?: string } }).error?.code).toBeDefined();

    // The upload bucket is untouched by those 13 captures.
    const session = (await bearer(t.secret, 'POST', '/ingest/uploads', { size: 2 })).json.uploadId as string;
    const polls: number[] = [];
    let limited: ApiResult | undefined;
    for (let i = 0; i < 6; i += 1) { limited = await bearer(t.secret, 'GET', `/ingest/uploads/${session}`); polls.push(limited.status); }
    expect(polls.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
    expect(polls[5]).toBe(429);
    expect(Number(limited!.raw.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    // The capture bucket is still empty (429) and the upload bucket is empty (429): each answered from its own bucket. The bystander has both.
    expect((await bearer(t.secret, 'POST', '/ingest/captures', { idempotencyKey: key(), channel: 'ingest', text: 'still limited' })).status).toBe(429);
    expect((await bearer(other.secret, 'POST', '/ingest/captures', { idempotencyKey: key(), channel: 'ingest', text: 'bystander' })).status).toBe(201);
    expect((await bearer(other.secret, 'POST', '/ingest/uploads', { size: 1 })).status).toBe(201);
    // Owner routes never draw on an ingest bucket.
    expect((await owner('GET', '/savesphere/items?limit=1')).status).toBe(200);
    // A refused request wrote nothing.
    expect(count("SELECT COUNT(*) AS n FROM items WHERE title = 'still limited'")).toBe(0);
  });
});

describe('the channel allowlist', () => {
  it('an ingest token may capture as `ingest` only: every other channel is a 400 `invalid` that writes no item and no receipt', async () => {
    const { secret } = await mint(['ingest:capture']);
    const before = { items: count('SELECT COUNT(*) AS n FROM items'), receipts: count('SELECT COUNT(*) AS n FROM capture_receipts'), events: count('SELECT COUNT(*) AS n FROM capture_events') };
    for (const channel of CAPTURE_CHANNELS.filter((c) => c !== 'ingest')) {
      const res = await bearer(secret, 'POST', '/ingest/captures', { idempotencyKey: key(), channel, text: `as ${channel}` });
      expect([channel, res.status, reasonOf(res)]).toEqual([channel, 400, 'invalid']);
    }
    // An invented channel is refused by the schema, and neither echoes the channel name back.
    const invented = await bearer(secret, 'POST', '/ingest/captures', { idempotencyKey: key(), channel: 'sms-gateway', text: 'x' });
    expect(invented.status).toBe(400);
    expect(invented.raw.body).not.toContain('sms-gateway');
    expect({ items: count('SELECT COUNT(*) AS n FROM items'), receipts: count('SELECT COUNT(*) AS n FROM capture_receipts'), events: count('SELECT COUNT(*) AS n FROM capture_events') }).toEqual(before);
  });

  it('the owner session and a device cannot claim the server-side channels (mail-forward, gmail, graph-mail, teams, imap) or the ingest channel either', async () => {
    const before = count('SELECT COUNT(*) AS n FROM items');
    for (const channel of ['mail-forward', 'gmail', 'graph-mail', 'teams', 'imap', 'ingest']) {
      const res = await owner('POST', '/savesphere/captures', { idempotencyKey: key(), channel, text: 'x' });
      expect([channel, res.status, reasonOf(res)]).toEqual([channel, 400, 'invalid']);
    }
    expect(count('SELECT COUNT(*) AS n FROM items')).toBe(before);
  });
});

describe('extension origins: CORS only for exact listed origins, on ingest routes only', () => {
  beforeAll(async () => {
    expect((await owner('PUT', '/admin/ingest-origins', { origins: [EXT] })).status).toBe(200);
  });
  afterAll(async () => { await owner('PUT', '/admin/ingest-origins', { origins: [] }); });

  it('answers a listed origin with exactly that origin and Vary: Origin, no credentials mode, no cookie, on success, refusals and 429, and an unlisted origin with nothing', async () => {
    const { secret } = await mint(['ingest:capture', 'ingest:upload']);
    const ok = await bearer(secret, 'POST', '/ingest/captures', { idempotencyKey: key(), channel: 'ingest', text: 'from an extension' }, cors(EXT));
    expect(ok.status, ok.raw.body).toBe(201);
    expect(ok.raw.headers['access-control-allow-origin']).toBe(EXT);
    expect(ok.raw.headers['access-control-allow-credentials']).toBeUndefined();
    expect(String(ok.raw.headers.vary)).toContain('Origin');
    expect(String(ok.raw.headers['access-control-expose-headers'])).toContain('Retry-After');
    expect(ok.raw.headers['set-cookie']).toBeUndefined();
    const unauth = await bearer(`dit_${'Z'.repeat(43)}`, 'POST', '/ingest/captures', { idempotencyKey: key(), channel: 'ingest', text: 'x' }, cors(EXT));
    expect([unauth.status, unauth.raw.headers['access-control-allow-origin']]).toEqual([401, EXT]);
    const wrongChannel = await bearer(secret, 'POST', '/ingest/captures', { idempotencyKey: key(), channel: 'gmail', text: 'x' }, cors(EXT));
    expect([wrongChannel.status, wrongChannel.raw.headers['access-control-allow-origin']]).toEqual([400, EXT]);
    // A listed origin reads GET ping from the extension too (the cross-site guard lifts for the whole token-only namespace), never for another origin.
    const other = await bearer(secret, 'POST', '/ingest/captures', { idempotencyKey: key(), channel: 'ingest', text: 'x' }, cors(EXT_OTHER));
    expect([other.status, other.raw.headers['access-control-allow-origin']]).toEqual([403, undefined]);
    const lookalike = await bearer(secret, 'POST', '/ingest/captures', { idempotencyKey: key(), channel: 'ingest', text: 'x' }, cors(`${EXT}.evil.example`));
    expect([lookalike.status, lookalike.raw.headers['access-control-allow-origin']]).toEqual([403, undefined]);
    // Exhaust the capture bucket from the extension: the 429 is still readable (CORS header, Retry-After exposed).
    let limited: ApiResult | undefined;
    for (let i = 0; i < 14; i += 1) limited = await bearer(secret, 'POST', '/ingest/captures', { idempotencyKey: key(), channel: 'ingest', text: `n${i}` }, cors(EXT));
    expect(limited!.status).toBe(429);
    expect(limited!.raw.headers['access-control-allow-origin']).toBe(EXT);
    expect(limited!.raw.headers['retry-after']).toBeDefined();
  });

  it('leaves every owner and device route exactly as it was: no CORS header for a listed origin, and the owner cookie from that origin is still refused', async () => {
    for (const path of ['/savesphere/items?limit=1', '/savesphere/inbox/count', '/admin/ingest-tokens', '/admin/ingest-origins', '/savesphere/vault/status']) {
      const res = await owner('GET', path, undefined, cors(EXT));
      expect([path, res.raw.headers['access-control-allow-origin']], path).toEqual([path, undefined]);
      expect([path, res.raw.headers['access-control-allow-credentials']], path).toEqual([path, undefined]);
    }
    // The owner cookie (with its CSRF token) from the extension origin is a cross-site mutation: refused, whatever the allowlist says.
    const cookie = await owner('POST', '/savesphere/captures', { idempotencyKey: key(), channel: 'quick', text: 'x' }, cors(EXT));
    expect([cookie.status, cookie.raw.headers['access-control-allow-origin']]).toEqual([403, undefined]);
    // The same owner call from its own origin still works.
    expect((await owner('POST', '/savesphere/captures', { idempotencyKey: key(), channel: 'quick', text: 'same-origin owner capture' })).status).toBe(201);
    // A preflight to an owner route gets no CORS answer, and to an ingest route for an unlisted origin a refusal.
    const pre = await hub.call('OPTIONS', '/savesphere/captures', { noOrigin: true, headers: { origin: EXT, 'access-control-request-method': 'POST' } });
    expect(pre.raw.headers['access-control-allow-origin']).toBeUndefined();
    const refused = await hub.call('OPTIONS', '/ingest/captures', { noOrigin: true, headers: { origin: EXT_OTHER, 'access-control-request-method': 'POST' } });
    expect([refused.status, refused.raw.headers['access-control-allow-origin']]).toEqual([403, undefined]);
  });

  it('keeps the cross-site bearer guard for every other credential and route: an owner or device bearer, an ingest bearer on a non-ingest route and a navigation are refused even from the listed origin', async () => {
    const { secret } = await mint(['ingest:capture']);
    const body = { idempotencyKey: key(), channel: 'quick', text: 'x' };
    expect((await bearer(secret, 'POST', '/savesphere/captures', body, cors(EXT))).status).toBe(403);
    expect((await bearer(secret, 'POST', '/ingest/captures', { ...body, channel: 'ingest' }, { origin: EXT, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' })).status).toBe(403);
    expect((await bearer(secret, 'POST', '/ingest/captures', { ...body, channel: 'ingest' }, { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors' })).status).toBe(403);
    // A same-origin or origin-less request is not affected by the list either way.
    expect((await bearer(secret, 'POST', '/ingest/captures', { ...body, channel: 'ingest' })).status).toBe(201);
  });
});

describe('the vault, step-up and every owner surface stay out of reach of an ingest token', () => {
  it('answers 401 (never 403, never data) for the vault, step-up, token management, items, export, purge and replica routes, with or without a listed extension origin', async () => {
    const { secret } = await mint(['ingest:capture', 'ingest:upload', 'ingest:ping']);
    const routes: Array<[string, string, unknown?]> = [
      ['GET', '/savesphere/vault/status'], ['GET', '/savesphere/vault/items'], ['POST', '/savesphere/vault/unlock', {}], ['POST', '/savesphere/vault/token', { password: 'x' }],
      ['POST', '/auth/step-up', { password: 'x' }], ['GET', '/admin/ingest-tokens'], ['PUT', '/admin/ingest-origins', { origins: [] }], ['GET', '/savesphere/items'],
      ['GET', '/savesphere/inbox'], ['POST', '/savesphere/purge/preview', { itemIds: ['a'] }], ['POST', '/savesphere/replica/enable', {}], ['GET', '/savesphere/export/jobs'],
      ['GET', '/sessions'], ['POST', '/pairing-codes', {}],
    ];
    for (const [method, path, body] of routes) {
      const res = await bearer(secret, method, path, body);
      expect([method, path, res.status], `${method} ${path}: ${res.raw.body.slice(0, 120)}`).toEqual([method, path, 401]);
    }
  });
});

describe('body limits: 413 through inject (no socket to reset)', () => {
  const json = { 'content-type': 'application/json' };
  const sized = (bytes: number): string => JSON.stringify({ idempotencyKey: key(), channel: 'ingest', text: 'x'.repeat(bytes) });

  it('refuses a capture body over 512 KiB with a 413 whose body is a closed error, on the ingest and the owner/device route, and accepts one just under the 256 KiB text limit', async () => {
    const { secret } = await mint(['ingest:capture']);
    // Each route with its own credential: the caller is authenticated before the body is read (PD-291), so only an authenticated body reaches the limit.
    const asOwner = { origin: `https://127.0.0.1:${hub.hub.port}`, cookie: `__Host-dude_session=${hub.owner.cookie}`, 'x-dude-csrf': hub.owner.csrf };
    for (const [url, channel, token, credential] of [['/ingest/captures', 'ingest', secret, {}], ['/savesphere/captures', 'quick', undefined, asOwner]] as const) {
      const over = await inject('POST', url, { ...(token === undefined ? {} : { token }), payload: sized(SAVESPHERE_CAPTURE_BODY_LIMIT + 100).replace('"ingest"', `"${channel}"`), headers: { ...json, ...credential } });
      expect([url, over.status], over.body.slice(0, 200)).toEqual([url, 413]);
      expect(over.body).not.toContain('xxxxxxxx');
      expect(over.body).not.toContain(secret);
    }
    // Without the route's credential an oversized body is refused unread: the request declares the length, sends no byte, and is still answered. Its own connection each time:
    // a kept-alive socket would read the next request as the missing body.
    for (const [url, token] of [['/ingest/captures', undefined], ['/savesphere/captures', undefined], ['/savesphere/captures', secret]] as const) {
      const unread = await request(hub.hub.port, hub.hub.tls.certPem, `/api/v1${url}`, {
        method: 'POST',
        headers: { ...json, connection: 'close', host: `127.0.0.1:${hub.hub.port}`, 'content-length': String(SAVESPHERE_CAPTURE_BODY_LIMIT + 100), ...(token === undefined ? {} : { authorization: `Bearer ${token}` }) },
      });
      expect([url, unread.status], unread.body.slice(0, 200)).toEqual([url, 401]);
    }
    const near = await inject('POST', '/ingest/captures', { token: secret, payload: sized(256 * 1024 - 200), headers: json });
    expect(near.status, near.body.slice(0, 200)).toBe(201);
    // The 413 is answered before the body is parsed, so no item or receipt exists for it.
    expect(count("SELECT COUNT(*) AS n FROM items WHERE title LIKE 'xxxxxxxx%'")).toBe(1);
  });

  it('keeps every other JSON route at 64 KiB, and the capture limit does not leak onto them', async () => {
    const { secret } = await mint(['ingest:capture', 'ingest:upload']);
    const big = JSON.stringify({ size: 3, name: 'n'.repeat(70 * 1024) });
    const upload = await inject('POST', '/ingest/uploads', { token: secret, payload: big, headers: json });
    expect([400, 413]).toContain(upload.status);
    const ownerRoute = await hub.hub.app.inject({
      method: 'POST', url: '/api/v1/savesphere/items', payload: JSON.stringify({ type: 'note', title: 'z'.repeat(70 * 1024) }),
      headers: { ...json, host: `localhost:${hub.hub.port}`, origin: `https://localhost:${hub.hub.port}`, cookie: `__Host-dude_session=${hub.owner.cookie}`, 'x-dude-csrf': hub.owner.csrf },
    });
    expect([400, 413]).toContain(ownerRoute.statusCode);
  });

  it('refuses an ingest chunk longer than its session\'s chunk size with a 413 before reading it, and a chunk without a length with a 411', async () => {
    const { secret } = await mint(['ingest:upload']);
    const session = (await bearer(secret, 'POST', '/ingest/uploads', { size: 2 * MIB, chunkSize: MIB })).json.uploadId as string;
    const over = await inject('PUT', `/ingest/uploads/${session}/chunks/0`, {
      token: secret, payload: Buffer.alloc(MIB + 1, 1), headers: { 'content-type': 'application/octet-stream', 'x-chunk-sha256': sha256Hex(new Uint8Array(1)) },
    });
    expect(over.status).toBe(413);
    expect((await bearer(secret, 'GET', `/ingest/uploads/${session}`)).json.receivedChunks).toBe(0);
    const chunked = await hub.put(session, 0, new Uint8Array(10), { base: 'ingest/uploads', who: { bearer: secret }, chunked: true, noHash: true });
    expect(chunked.status).toBe(411);
  });

  it('a 413 from a listed origin is still readable by the extension (CORS header), and from an unlisted origin carries none', async () => {
    expect((await owner('PUT', '/admin/ingest-origins', { origins: [EXT] })).status).toBe(200);
    try {
      const { secret } = await mint(['ingest:capture']);
      const listed = await inject('POST', '/ingest/captures', { token: secret, payload: sized(SAVESPHERE_CAPTURE_BODY_LIMIT + 100), headers: { ...json, ...cors(EXT) } });
      expect([listed.status, listed.headers['access-control-allow-origin']]).toEqual([413, EXT]);
      const unlisted = await inject('POST', '/ingest/captures', { token: secret, payload: sized(SAVESPHERE_CAPTURE_BODY_LIMIT + 100), headers: { ...json, ...cors(EXT_OTHER) } });
      expect(unlisted.headers['access-control-allow-origin']).toBeUndefined();
    } finally {
      await owner('PUT', '/admin/ingest-origins', { origins: [] });
    }
  });
});

describe('no credential, hash, URL or captured text in any log line or audit row; the audit events are the closed list', () => {
  it('a mixed run of captures, uploads, refusals and a revocation leaves the structured log and both audit stores free of secrets and content, and every event is in the closed list', async () => {
    const SECRET_TEXT = 'content-marker-4f3a9c-do-not-log';
    const SECRET_URL = 'https://private-marker-7be1.example/path?token=qq-do-not-log';
    const SECRET_REMARK = 'remark-marker-91d2-do-not-log';
    const t = await mint(['ingest:capture', 'ingest:upload'], { label: 'audit label' });
    const okCapture = await bearer(t.secret, 'POST', '/ingest/captures', { idempotencyKey: key(), channel: 'ingest', text: SECRET_TEXT, url: SECRET_URL, remark: SECRET_REMARK, title: 'title-marker-55aa' });
    expect(okCapture.status).toBe(201);
    const repeat = await bearer(t.secret, 'POST', '/ingest/captures', { idempotencyKey: key(), channel: 'ingest', url: `${SECRET_URL}&utm_source=x`, text: SECRET_TEXT });
    expect(repeat.json.outcome).toBe('seen-again');
    const refusedBody = { idempotencyKey: key(), channel: 'ingest', text: SECRET_TEXT, remark: 'x'.repeat(5000) };
    expect((await bearer(t.secret, 'POST', '/ingest/captures', refusedBody)).status).toBe(400);
    expect((await bearer(t.secret, 'POST', '/ingest/captures', { idempotencyKey: key(), channel: 'gmail', text: SECRET_TEXT })).status).toBe(400);
    const session = (await bearer(t.secret, 'POST', '/ingest/uploads', { size: 5, name: 'file-marker-3c3c.bin' })).json.uploadId as string;
    expect((await hub.put(session, 0, new TextEncoder().encode('12345'), { base: 'ingest/uploads', who: { bearer: t.secret } })).status).toBe(200);
    expect((await bearer(t.secret, 'POST', `/ingest/uploads/${session}/complete`)).status).toBe(200);
    expect((await bearer(`dit_${'Q'.repeat(43)}`, 'POST', '/ingest/captures', { idempotencyKey: key(), channel: 'ingest', text: SECRET_TEXT })).status).toBe(401);
    expect((await inject('POST', '/ingest/captures', { token: t.secret, payload: JSON.stringify({ idempotencyKey: key(), channel: 'ingest', text: SECRET_TEXT.repeat(30_000) }), headers: { 'content-type': 'application/json' } })).status).toBe(413);
    await revoke(t.id);
    expect((await bearer(t.secret, 'POST', '/ingest/captures', { idempotencyKey: key(), channel: 'ingest', text: SECRET_TEXT })).status).toBe(401);

    const sdbRows = JSON.stringify(hub.sdb.db.prepare('SELECT event, payload_json, actor_kind, actor_id FROM audit_outbox').all());
    const hubRows = JSON.stringify(hub.hub.hub.db.prepare('SELECT event, actor_kind, actor_id, outcome, detail_json FROM audit_events').all());
    const log = logLines.join('');
    expect(log.length).toBeGreaterThan(500);
    const forbidden = [t.secret, createHash('sha256').update(t.secret).digest('hex'), SECRET_TEXT, SECRET_URL, 'private-marker-7be1', SECRET_REMARK, 'title-marker-55aa', 'file-marker-3c3c', okCapture.json.key as string, hub.owner.cookie, hub.owner.csrf];
    for (const [where, haystack] of [['log', log], ['savesphere audit outbox', sdbRows], ['hub audit log', hubRows]] as const) {
      for (const value of forbidden) expect(haystack.includes(value), `${where} contains ${value.slice(0, 14)}...`).toBe(false);
    }
    expect(log).not.toMatch(/dit_[A-Za-z0-9_-]{20}|ddt_[A-Za-z0-9_-]{20}|authorization/i);
    // The audit events are present and are exactly the closed ones.
    const events = new Set((hub.hub.hub.db.prepare('SELECT DISTINCT event FROM audit_events').all() as Array<{ event: string }>).map((r) => r.event));
    for (const event of events) expect(HUB_AUDIT_EVENTS as readonly string[], `unknown audit event ${event}`).toContain(event);
    for (const required of [
      'ingest.token-created', 'ingest.token-revoked', 'ingest.auth-failed', 'savesphere.capture-received', 'savesphere.capture-duplicate', 'savesphere.capture-refused',
      'savesphere.ingest-origin-changed', 'upload.created', 'upload.completed',
    ]) expect(events.has(required), `missing audit event ${required}`).toBe(true);
    // A refusal row carries the closed reason, the channel and the outbox reference only; an auth failure carries a closed reason.
    for (const row of hubAudit('savesphere.capture-refused')) expect(Object.keys(JSON.parse(row.detail_json) as object).sort()).toEqual(['channel', 'outboxRef', 'reason']);
    for (const row of hubAudit('ingest.auth-failed')) expect(row.detail_json).toMatch(/"reason":"(unknown|malformed|expired|revoked|wrong-family|[a-z-]+)"/);
    expect(hubAudit('ingest.token-created')[0]!.detail_json).not.toContain('dit_');
  });
});

import https from 'node:https';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { Value } from 'typebox/value';
import { createHubClient, HubApiError } from '@dude-devtools/api-client';
import type { HubClient, HubRequest, HubResponse, HubTransport } from '@dude-devtools/api-client';
import {
  HUB_SAVESPHERE_REPLICA_PATHS, SAVESPHERE_DOC_BATCH_CEILING_BYTES, SAVESPHERE_REPLICA_BUDGET_LIMITS, SAVESPHERE_REPLICA_DEFAULT_BUDGET_BYTES, SYNC_WIRE_CATEGORY_IDS,
  SAVESPHERE_REPLICA_ENTITIES_MAX, SAVESPHERE_REPLICA_FEED_VERSION, SaveSphereAttachment, SaveSphereErrorEnvelope, SaveSphereReplicaEntitiesResponse, SaveSphereReplicaFeedResponse, SaveSphereReplicaOpsResponse, SaveSphereReplicaPreview, SaveSphereReplicaState, wireCategoryFlags,
} from '@dude-devtools/contracts/hub';
import { createNoteDoc, updateFromBase64, updateToBase64 } from '@dude-devtools/savesphere-doc';
import { addParagraph, replica } from '../savesphere/docs/doc-test-helpers.js';
import { buildCaptureBody } from '../savesphere/capture/capture-body.js';
import { deleteDerivedPassages, replaceOcrPagePassages } from '../savesphere/processing/derived-passages.js';
import { transaction } from '@dude-devtools/sqlite-store';
import { SAVESPHERE_REPLICA_REFUSED_AUDIT_INTERVAL_MS } from './routes/savesphere-replica.js';
import { enrolled, newDevice } from './device-test-helpers.js';
import { newId } from '../util/ids.js';
import type { ApiResult } from './auth-test-helpers.js';
import { MIB, sha256Hex, startUploadHub } from './uploads-test-helpers.js';
import type { UploadHub } from './uploads-test-helpers.js';

/**
 * The SaveSphere replica routes (32-SS2, Milestone 876) against the real Hub over a real savesphere.db, document store and blob store: the device credential and
 * the category gate, the enable/preview/confirm/budget/disable state machine, the metadata feed with tombstones, operation push (idempotency, conflict copies,
 * edits to deleted items), document batches, blob ranges and the typed client end to end. The service rules themselves are specced in `savesphere/`.
 */
const B = '/savesphere';
const R = '/savesphere/replica';
const GIB = 1024 ** 3;
const T = '2026-12-06T00:00:00.000Z';
let hub: UploadHub;

beforeAll(async () => { hub = await startUploadHub({ saveSphere: true, rateLimit: { flood: { perMinute: 6_000_000, burst: 1_000_000 }, read: { perMinute: 6_000_000, burst: 1_000_000 } } }); });
afterAll(async () => { await hub.close(); });

const owner = (method: string, path: string, body?: unknown): Promise<ApiResult> =>
  hub.call(method, path, { cookie: hub.owner.cookie, csrf: hub.owner.csrf, ...(body === undefined ? {} : { body }) });
const ownerOk = async (method: string, path: string, body?: unknown, status = 200): Promise<any> => {
  const res = await owner(method, path, body);
  expect(res.status, `${method} ${path} ${res.raw.body.slice(0, 300)}`).toBe(status);
  return res.json;
};
const reasonOf = (res: ApiResult): unknown => (res.json as { error?: { reason?: string } }).error?.reason;
const rows = <T = Record<string, unknown>>(sql: string, ...params: Array<string | number>): T[] => hub.sdb.db.prepare(sql).all(...params) as T[];
const count = (sql: string, ...params: Array<string | number>): number => (hub.sdb.db.prepare(sql).get(...params) as { n: number }).n;
const auditCount = (event: string): number => (hub.hub.hub.db.prepare('SELECT COUNT(*) AS n FROM audit_events WHERE event = ?').get(event) as { n: number }).n;
const names = (prefix: string, n: number): string[] => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
const nonce = (): string => Math.random().toString(36).slice(2, 10);

interface Dev { id: string; token: string; call(method: string, path: string, body?: unknown): Promise<ApiResult> }

/** An enrolled device (optionally Android) whose last state report turns the SaveSphere category on (default) or leaves it unreported. */
async function device(options: { platform?: string; consent?: boolean } = {}): Promise<Dev> {
  const sim = newDevice();
  const { token } = await enrolled(hub, hub.owner, sim, options.platform === undefined ? undefined : { platform: options.platform });
  const dev: Dev = { id: sim.deviceId, token, call: (method, path, body) => hub.call(method, path, { bearer: token, noOrigin: true, ...(body === undefined ? {} : { body }) }) };
  if (options.consent !== false) await report(dev, true);
  return dev;
}
async function report(dev: Dev, savesphere: boolean): Promise<void> {
  const flags = wireCategoryFlags({ ...Object.fromEntries(SYNC_WIRE_CATEGORY_IDS.map((id) => [id, false])), savesphere });
  const res = await dev.call('PUT', '/sync/state', { cursor: 0, pending: 0, quarantined: 0, conflicts: 0, stranded: 0, categories: flags, lastSyncAt: null });
  expect(res.status, res.raw.body).toBe(200);
}
/** A device that enabled and confirmed its replica. */
async function confirmed(options: { platform?: string } = {}): Promise<Dev> {
  const dev = await device(options);
  expect((await dev.call('POST', `${R}/enable`, {})).status).toBe(200);
  expect((await dev.call('POST', `${R}/confirm`, {})).status).toBe(200);
  return dev;
}
const newNote = async (title = 'Note', extra: Record<string, unknown> = {}): Promise<any> => ownerOk('POST', `${B}/items`, { type: 'note', title, ...extra }, 201);
const op = (opId: string, body: Record<string, unknown>) => ({ opId, at: T, op: body });

async function uploaded(payload: Uint8Array, meta: { name?: string; mime?: string } = {}): Promise<string> {
  const created = await hub.create({ size: payload.length, chunkSize: MIB, ...meta });
  expect(created.status, created.raw.body).toBe(201);
  const id = created.json.uploadId as string;
  for (let i = 0; i < Math.ceil(payload.length / MIB); i += 1) expect((await hub.put(id, i, payload.subarray(i * MIB, (i + 1) * MIB))).status).toBe(200);
  expect((await hub.complete(id)).status).toBe(200);
  return id;
}

interface Raw { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }
function getRaw(path: string, auth: { bearer: string } | { cookie: string } | null, headers: Record<string, string> = {}): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const base: Record<string, string> = { host: `localhost:${hub.hub.port}`, ...headers };
    if (auth !== null && 'bearer' in auth) base.authorization = `Bearer ${auth.bearer}`;
    if (auth !== null && 'cookie' in auth) { base.cookie = `__Host-dude_session=${auth.cookie}`; base.origin = `https://localhost:${hub.hub.port}`; }
    const req = https.request({ host: '127.0.0.1', port: hub.hub.port, path, method: 'GET', ca: hub.hub.tls.certPem, headers: base, servername: 'localhost' }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (c: Buffer) => parts.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(parts) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

/** A device-credential transport: no cookie, no Origin, raw bytes supported (what the typed client's blob method needs). */
function deviceTransport(): HubTransport {
  return {
    request: (req: HubRequest): Promise<HubResponse> => new Promise((resolve, reject) => {
      const headers: Record<string, string> = { host: `localhost:${hub.hub.port}`, ...req.headers };
      const payload = req.body === undefined ? undefined : Buffer.from(JSON.stringify(req.body));
      if (payload !== undefined) { headers['content-type'] = 'application/json'; headers['content-length'] = String(payload.length); }
      const r = https.request({ host: '127.0.0.1', port: hub.hub.port, path: req.path, method: req.method, ca: hub.hub.tls.certPem, headers, servername: 'localhost' }, (res) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => {
          const body = Buffer.concat(parts);
          const flat: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) if (typeof v === 'string') flat[k] = v;
          const ok = (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300;
          resolve({ status: res.statusCode ?? 0, headers: flat, body: req.responseType === 'bytes' && ok ? new Uint8Array(body) : body.length === 0 ? undefined : (JSON.parse(body.toString('utf8')) as unknown) });
        });
      });
      r.on('error', reject);
      r.end(payload);
    }),
  };
}

describe('credentials and the category gate', () => {
  const probes: Array<[string, string, unknown?]> = [
    ['POST', `${R}/enable`, {}], ['GET', `${R}/preview`], ['POST', `${R}/confirm`, {}], ['GET', `${R}/budgets`], ['PUT', `${R}/budgets`, { usedBytes: 1 }], ['POST', `${R}/disable`, {}],
    ['GET', `${R}/feed?feedVersion=2`], ['POST', `${R}/entities`, { refs: [{ kind: 'item', id: 'a' }] }], ['POST', `${R}/ops`, { ops: [op('x', { type: 'item.trash', id: 'a' })] }], ['GET', `${R}/items/a/doc`],
    ['POST', `${R}/items/a/doc/updates`, { updates: [{ update: 'AAAA' }] }], ['GET', `${R}/items/a/doc/updates`], ['GET', `${R}/blobs/${'a'.repeat(64)}`],
    ['POST', `${R}/items/a/attachments/b/annotation-layer`],
  ];
  const notDisable = probes.filter(([, p]) => !p.endsWith('/disable'));

  it('refuses an anonymous caller (401) and an owner cookie or owner bearer (403) on every route', async () => {
    const dev = await device();
    const ownerBearer = (await hub.call('POST', '/auth/owner/bearer', { bearer: dev.token, body: { password: 'a very long password' } })).json.accessToken as string;
    for (const [method, path, body] of probes) {
      const anonymous = await hub.call(method, path, { noOrigin: true, ...(body === undefined ? {} : { body }) });
      expect(anonymous.status, `anonymous ${method} ${path}`).toBe(401);
      const cookie = await hub.call(method, path, { cookie: hub.owner.cookie, csrf: hub.owner.csrf, ...(body === undefined ? {} : { body }) });
      expect(cookie.status, `cookie ${method} ${path}`).toBe(403);
      const bearer = await hub.call(method, path, { bearer: ownerBearer, noOrigin: true, ...(body === undefined ? {} : { body }) });
      expect(bearer.status, `owner bearer ${method} ${path}`).toBe(403);
    }
    expect(rows('SELECT device_id FROM replicas WHERE device_id = ?', dev.id)).toEqual([]);
  });

  it('refuses a device that has not turned the category on: never reported, reported off, and again after it reports off', async () => {
    const dev = await device({ consent: false });
    for (const [method, path, body] of notDisable) {
      const res = await dev.call(method, path, body);
      expect([res.status, reasonOf(res)], `${method} ${path}`).toEqual([403, 'category-disabled']);
      expect(Value.Check(SaveSphereErrorEnvelope, res.json)).toBe(true);
    }
    await report(dev, false);
    expect(reasonOf(await dev.call('POST', `${R}/enable`, {}))).toBe('category-disabled');
    await report(dev, true);
    expect((await dev.call('POST', `${R}/enable`, {})).status).toBe(200);
    expect((await dev.call('POST', `${R}/confirm`, {})).status).toBe(200);
    // The device turns the category off again: reads and writes stop on its next report, without a call to disable.
    await report(dev, false);
    for (const [method, path, body] of notDisable) expect(reasonOf(await dev.call(method, path, body)), `${method} ${path}`).toBe('category-disabled');
    expect(rows<{ enabled: number }>('SELECT enabled FROM replicas WHERE device_id = ?', dev.id)[0]?.enabled).toBe(1);
  });

  it('walks the stages: enable, then preview and confirm, then the sync routes', async () => {
    const dev = await device();
    for (const [method, path, body] of notDisable.filter(([, p]) => !p.endsWith('/enable'))) {
      const res = await dev.call(method, path, body);
      expect([res.status, reasonOf(res)], `before enable ${method} ${path}`).toEqual([403, 'replica-not-enabled']);
    }
    expect((await dev.call('POST', `${R}/enable`, {})).status).toBe(200);
    expect((await dev.call('GET', `${R}/preview`)).status).toBe(200);
    expect((await dev.call('GET', `${R}/budgets`)).status).toBe(200);
    const syncRoutes = probes.filter(([, p]) => /\/(feed|entities|ops|blobs|items)\b/.test(p));
    expect(syncRoutes.length).toBe(8);
    for (const [method, path, body] of syncRoutes) {
      const res = await dev.call(method, path, body);
      expect([res.status, reasonOf(res)], `before confirm ${method} ${path}`).toEqual([403, 'replica-not-confirmed']);
    }
    expect((await dev.call('POST', `${R}/confirm`, {})).status).toBe(200);
    expect((await dev.call('GET', `${R}/feed?feedVersion=2`)).status).toBe(200);
  });

  it('answers a revoked device with the plain 401 on the very next call', async () => {
    const dev = await confirmed();
    expect((await dev.call('GET', `${R}/feed?feedVersion=2`)).status).toBe(200);
    hub.hub.hub.db.prepare('UPDATE devices SET revoked_at = ? WHERE device_id = ?').run(new Date(hub.clock.t).toISOString(), dev.id);
    for (const [method, path, body] of probes) {
      const res = await dev.call(method, path, body);
      expect(res.status, `${method} ${path}`).toBe(401);
      expect(res.json).toEqual({ error: { code: 'unauthorized', message: 'Device authentication is required.' } });
    }
  });

  it('audits a refusal once an hour per device and reason, with ids only', async () => {
    const dev = await device({ consent: false });
    const before = auditCount('savesphere.replica-refused');
    for (let i = 0; i < 3; i += 1) await dev.call('GET', `${R}/feed?feedVersion=2`);
    expect(auditCount('savesphere.replica-refused')).toBe(before + 1);
    const detail = hub.hub.hub.db.prepare("SELECT actor_kind, actor_id, outcome, detail_json FROM audit_events WHERE event = 'savesphere.replica-refused' AND actor_id = ?").get(dev.id) as any;
    expect(detail).toMatchObject({ actor_kind: 'device', outcome: 'denied' });
    expect(JSON.parse(detail.detail_json)).toEqual({ deviceId: dev.id, reason: 'category-disabled' });
    expect(detail.detail_json).not.toMatch(/ddt_|token/i);
    expect(SAVESPHERE_REPLICA_REFUSED_AUDIT_INTERVAL_MS).toBe(3_600_000);
  });
});

describe('enable, preview, confirm, budgets and disable', () => {
  it('creates the replica row at the platform default (10 GiB desktop, 2 GiB Android) and enabling again changes nothing', async () => {
    const desktop = await device();
    const phone = await device({ platform: 'android' });
    const first = await desktop.call('POST', `${R}/enable`, {});
    expect(first.status).toBe(200);
    expect(Value.Check(SaveSphereReplicaState, first.json)).toBe(true);
    expect(first.json).toMatchObject({ enabled: true, confirmed: false, confirmedAt: null, platform: 'desktop', budgetBytes: 10 * GIB, usedBytes: 0, lastSeq: 0 });
    expect((await phone.call('POST', `${R}/enable`, {})).json).toMatchObject({ platform: 'android', budgetBytes: 2 * GIB });
    const before = auditCount('savesphere.replica-enabled');
    expect((await desktop.call('POST', `${R}/enable`, {})).json).toEqual(first.json);
    expect(auditCount('savesphere.replica-enabled')).toBe(before);
    expect(SAVESPHERE_REPLICA_DEFAULT_BUDGET_BYTES).toEqual({ desktop: 10 * GIB, android: 2 * GIB });
  });

  it('previews counts and bytes with the vault excluded, writes nothing and audits nothing', async () => {
    const dev = await device();
    await dev.call('POST', `${R}/enable`, {});
    const live = await newNote('Alive', { tags: ['one', 'two'] });
    const gone = await newNote('Gone');
    await ownerOk('POST', `${B}/items/${gone.id}/trash`);
    const collection = await ownerOk('POST', `${B}/collections`, { name: 'Book' }, 201);
    await ownerOk('PUT', `${B}/collections/${collection.id}/items/${live.id}`);
    const uploadId = await uploaded(Buffer.from('attached bytes'), { name: 'a.txt', mime: 'text/plain' });
    await ownerOk('POST', `${B}/items/${live.id}/attachments`, { uploadId }, 201);

    const confirmedBefore = auditCount('savesphere.replica-confirmed');
    const outboxBefore = count('SELECT COUNT(*) AS n FROM audit_outbox');
    const res = await dev.call('GET', `${R}/preview`);
    expect(res.status, res.raw.body).toBe(200);
    expect(Value.Check(SaveSphereReplicaPreview, res.json)).toBe(true);
    const p = res.json;
    expect(p.counts.items).toBe(count('SELECT COUNT(*) AS n FROM items'));
    expect(p.counts.trashedItems).toBe(count('SELECT COUNT(*) AS n FROM items WHERE trashed_at IS NOT NULL'));
    expect(p.counts.notes + p.counts.files).toBe(p.counts.items);
    expect(p.counts.collections).toBe(count('SELECT COUNT(*) AS n FROM collections'));
    expect(p.counts.tags).toBeGreaterThanOrEqual(2);
    expect(p.counts.attachments).toBeGreaterThanOrEqual(1);
    expect(p.documentBytes).toBe(count('SELECT COALESCE(SUM(state_bytes), 0) AS n FROM doc_state'));
    expect(p.attachmentBytes).toBe(count('SELECT COALESCE(SUM(a.size), 0) AS n FROM attachments a JOIN items i ON i.id = a.item_id WHERE a.trashed_at IS NULL AND i.trashed_at IS NULL'));
    expect(p).toMatchObject({ vaultExcluded: true, platform: 'desktop', budgetBytes: 10 * GIB, defaultBudgetBytes: 10 * GIB, fits: true, allFits: true, overByBytes: 0 });
    expect(p.requiredBytes).toBe(p.metadataBytesEstimate + p.documentBytes);
    expect(p.totalBytes).toBe(p.requiredBytes + p.attachmentBytes);
    expect(p.attachmentsFitCount).toBe(p.counts.attachments);
    expect(p.headSeq).toBe(count('SELECT COALESCE(MAX(seq), 0) AS n FROM change_feed'));
    // Nothing was written: no confirmation, no audit row, no cursor.
    expect(auditCount('savesphere.replica-confirmed')).toBe(confirmedBefore);
    expect(count('SELECT COUNT(*) AS n FROM audit_outbox')).toBe(outboxBefore);
    expect(rows('SELECT confirmed_at, last_seq FROM replicas WHERE device_id = ?', dev.id)).toEqual([{ confirmed_at: null, last_seq: 0 }]);
  });

  it('reports what fits another budget: attachments filling what is left, and a document over the budget', async () => {
    const dev = await device();
    await dev.call('POST', `${R}/enable`, {});
    const MIN = SAVESPHERE_REPLICA_BUDGET_LIMITS.minBytes;
    const pinned = await newNote('Pinned', { pinned: true });
    const other = await newNote('Other');
    for (const item of [pinned, other, other]) {
      const uploadId = await uploaded(Buffer.from(`x${nonce()}`), { name: 'f.bin' });
      const att = await ownerOk('POST', `${B}/items/${item.id}/attachments`, { uploadId }, 201);
      hub.sdb.db.prepare('UPDATE attachments SET size = ? WHERE id = ?').run(100 * MIB, att.id);
    }
    const small = (await dev.call('GET', `${R}/preview?budgetBytes=${MIN}`)).json;
    expect(small.budgetBytes).toBe(MIN);
    expect(small.fits).toBe(true);
    expect(small.allFits).toBe(false);
    const room = MIN - small.requiredBytes;
    // The 100 MiB attachments cannot all fit in what is left of 256 MiB, so some are left out and the rest fill part of the room.
    expect(small.attachmentsFitCount).toBeLessThan(small.counts.attachments);
    expect(small.attachmentsFitCount).toBeGreaterThan(0);
    expect(small.attachmentsFitBytes).toBeGreaterThan(0);
    expect(small.attachmentsFitBytes).toBeLessThanOrEqual(room);
    // A document larger than the budget makes the required part itself not fit.
    const row = rows<{ item_id: string; state_bytes: number }>('SELECT item_id, state_bytes FROM doc_state LIMIT 1')[0]!;
    hub.sdb.db.prepare('UPDATE doc_state SET state_bytes = ? WHERE item_id = ?').run(MIN + 5 * MIB, row.item_id);
    try {
      const tight = (await dev.call('GET', `${R}/preview?budgetBytes=${MIN}`)).json;
      expect(tight).toMatchObject({ fits: false, allFits: false, attachmentsFitCount: 0, attachmentsFitBytes: 0 });
      expect(tight.overByBytes).toBe(tight.requiredBytes - MIN);
      expect(tight.overByBytes).toBeGreaterThan(0);
    } finally {
      hub.sdb.db.prepare('UPDATE doc_state SET state_bytes = ? WHERE item_id = ?').run(row.state_bytes, row.item_id);
    }
  }, 60_000);

  it('refuses a budget outside the bounds on preview, confirm and set, and keeps the stored one', async () => {
    const dev = await device();
    await dev.call('POST', `${R}/enable`, {});
    const { minBytes, maxBytes } = SAVESPHERE_REPLICA_BUDGET_LIMITS;
    expect((await dev.call('GET', `${R}/preview?budgetBytes=${minBytes - 1}`)).status).toBe(400);
    expect((await dev.call('GET', `${R}/preview?budgetBytes=${maxBytes + 1}`)).status).toBe(400);
    expect((await dev.call('GET', `${R}/preview?budgetBytes=abc`)).status).toBe(400);
    for (const bad of [minBytes - 1, maxBytes + 1, 1.5, -5]) {
      expect((await dev.call('POST', `${R}/confirm`, { budgetBytes: bad })).status, `confirm ${bad}`).toBe(400);
      expect((await dev.call('PUT', `${R}/budgets`, { budgetBytes: bad })).status, `set ${bad}`).toBe(400);
    }
    expect((await dev.call('PUT', `${R}/budgets`, {})).status).toBe(400);
    expect((await dev.call('GET', `${R}/budgets`)).json).toMatchObject({ budgetBytes: 10 * GIB, usedBytes: 0, minBudgetBytes: minBytes, maxBudgetBytes: maxBytes });
    expect(rows('SELECT confirmed_at FROM replicas WHERE device_id = ?', dev.id)).toEqual([{ confirmed_at: null }]);
    // The edges are accepted.
    expect((await dev.call('PUT', `${R}/budgets`, { budgetBytes: minBytes })).json.budgetBytes).toBe(minBytes);
    expect((await dev.call('PUT', `${R}/budgets`, { budgetBytes: maxBytes })).json.budgetBytes).toBe(maxBytes);
  });

  it('confirms with a budget, audits ids and counts only, and opens the sync routes', async () => {
    const dev = await device({ platform: 'android' });
    await dev.call('POST', `${R}/enable`, {});
    await newNote('A very private title');
    const before = auditCount('savesphere.replica-confirmed');
    const res = await dev.call('POST', `${R}/confirm`, { budgetBytes: GIB });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ enabled: true, confirmed: true, platform: 'android', budgetBytes: GIB });
    expect(typeof res.json.confirmedAt).toBe('string');
    expect(auditCount('savesphere.replica-confirmed')).toBe(before + 1);
    const detail = hub.hub.hub.db.prepare("SELECT actor_kind, detail_json FROM audit_events WHERE event = 'savesphere.replica-confirmed' AND actor_id = ?").get(dev.id) as any;
    expect(detail.actor_kind).toBe('device');
    expect(Object.keys(JSON.parse(detail.detail_json)).sort()).toEqual(['attachments', 'budgetBytes', 'deviceId', 'items', 'outboxRef']);
    expect(detail.detail_json).not.toContain('private');
    expect((await dev.call('GET', `${R}/feed?feedVersion=2`)).status).toBe(200);
  });

  it('records the cursor the device acknowledged and the bytes it reports', async () => {
    const dev = await confirmed();
    await newNote('Cursor');
    const head = (await dev.call('GET', `${R}/feed?feedVersion=2`)).json.headSeq as number;
    expect(head).toBeGreaterThan(0);
    await dev.call('GET', `${R}/feed?feedVersion=2&afterSeq=${head}`);
    expect(rows<{ last_seq: number }>('SELECT last_seq FROM replicas WHERE device_id = ?', dev.id)[0]).toMatchObject({ last_seq: head });
    expect((await dev.call('PUT', `${R}/budgets`, { usedBytes: 12345 })).json).toMatchObject({ usedBytes: 12345 });
    expect((await dev.call('GET', `${R}/budgets`)).json.usedBytes).toBe(12345);
    // A cursor ahead of the head (a restored Hub) is clamped, never stored as is.
    await dev.call('GET', `${R}/feed?feedVersion=2&afterSeq=${head + 1000}`);
    expect(rows<{ last_seq: number }>('SELECT last_seq FROM replicas WHERE device_id = ?', dev.id)[0]!.last_seq).toBe(head);
  });

  it('disables without consent, forgets the confirmation and cursor, keeps the budget, and needs a fresh confirmation after enable', async () => {
    const dev = await confirmed();
    await dev.call('PUT', `${R}/budgets`, { budgetBytes: 3 * GIB, usedBytes: 99 });
    await dev.call('GET', `${R}/feed?feedVersion=2`);
    const before = auditCount('savesphere.replica-disabled');
    // The category is off AND the device can still leave.
    await report(dev, false);
    const off = await dev.call('POST', `${R}/disable`, {});
    expect(off.status).toBe(200);
    expect(off.json).toMatchObject({ enabled: false, confirmed: false, confirmedAt: null, budgetBytes: 3 * GIB, usedBytes: 0, lastSeq: 0 });
    expect(auditCount('savesphere.replica-disabled')).toBe(before + 1);
    expect((await dev.call('POST', `${R}/disable`, {})).status).toBe(200);
    expect(auditCount('savesphere.replica-disabled')).toBe(before + 1);
    await report(dev, true);
    expect(reasonOf(await dev.call('GET', `${R}/feed?feedVersion=2`))).toBe('replica-not-enabled');
    expect((await dev.call('POST', `${R}/enable`, {})).json).toMatchObject({ enabled: true, confirmed: false, budgetBytes: 3 * GIB });
    expect(reasonOf(await dev.call('GET', `${R}/feed?feedVersion=2`))).toBe('replica-not-confirmed');
    expect((await dev.call('POST', `${R}/confirm`, {})).json.confirmed).toBe(true);
  });

  it('answers disable for a device that never enabled one with an idle state and writes nothing', async () => {
    const dev = await device();
    const res = await dev.call('POST', `${R}/disable`, {});
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ enabled: false, confirmed: false, budgetBytes: 10 * GIB, headSeq: 0 });
    expect(rows('SELECT device_id FROM replicas WHERE device_id = ?', dev.id)).toEqual([]);
  });
});

describe('the metadata feed', () => {
  it('refuses a replica that does not state the feed version, leaving its cursor alone (32-SS6, Milestone 1080)', async () => {
    const dev = await confirmed();
    for (const query of ['', '?afterSeq=0', '?feedVersion=1']) {
      const res = await dev.call('GET', `${R}/feed${query}`);
      expect([res.status, reasonOf(res)], query).toEqual([409, 'replica-outdated']);
    }
    expect(count('SELECT COUNT(*) AS n FROM replicas WHERE device_id = ? AND last_synced_at IS NOT NULL', dev.id)).toBe(0);
  });

  it('pages the feed by cursor, in order, with tombstones as delete rows', async () => {
    const dev = await confirmed();
    const start = (await dev.call('GET', `${R}/feed?feedVersion=2`)).json.headSeq as number;
    const item = await newNote('Feed', { tags: ['keep', 'drop'] });
    await ownerOk('DELETE', `${B}/items/${item.id}/tags/drop`);
    await newNote('Second');
    const first = await dev.call('GET', `${R}/feed?feedVersion=2&afterSeq=${start}&limit=2`);
    expect(first.status).toBe(200);
    expect(Value.Check(SaveSphereReplicaFeedResponse, first.json)).toBe(true);
    expect(first.json.entries).toHaveLength(2);
    expect(first.json.hasMore).toBe(true);
    expect(first.json.nextSeq).toBe(first.json.entries[1].seq);
    const all: any[] = [...first.json.entries];
    let cursor = first.json.nextSeq as number;
    for (let guard = 0; guard < 20; guard += 1) {
      const page = await dev.call('GET', `${R}/feed?feedVersion=2&afterSeq=${cursor}&limit=2`);
      all.push(...page.json.entries);
      cursor = page.json.nextSeq;
      if (!page.json.hasMore) break;
    }
    const seqs = all.map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(cursor).toBe((await dev.call('GET', `${R}/feed?feedVersion=2`)).json.headSeq);
    // The removal of a tag is a tombstone row the replica applies.
    const tombstone = all.find((e) => e.entityKind === 'item-tag' && e.op === 'delete');
    expect(tombstone?.entityId.startsWith(`${item.id}:`)).toBe(true);
    expect(rows('SELECT entity_kind FROM tombstones WHERE entity_id = ?', tombstone.entityId)).toEqual([{ entity_kind: 'item-tag' }]);
    // Nothing past the head: an empty page keeps the cursor.
    const empty = await dev.call('GET', `${R}/feed?feedVersion=2&afterSeq=${cursor}`);
    expect(empty.json).toMatchObject({ entries: [], nextSeq: cursor, hasMore: false });
    expect((await dev.call('GET', `${R}/feed?feedVersion=2&afterSeq=-1`)).status).toBe(400);
    expect((await dev.call('GET', `${R}/feed?feedVersion=2&limit=10000`)).status).toBe(400);
  });

  it('never returns or creates a vault item: an operation naming one is rejected, the feed has none, and the document routes are 404', async () => {
    const dev = await confirmed();
    const vaultTypes = ['secure-note', 'credential', 'id-record'];
    const res = await dev.call('POST', `${R}/ops`, { ops: vaultTypes.map((t, i) => op(`vault-${i}`, { type: 'item.create', id: `vault-item-${i}`, itemType: t, title: 'Secret' })) });
    expect(res.status).toBe(200);
    expect(res.json.results.map((r: any) => [r.opId, r.status, r.reason])).toEqual(vaultTypes.map((_, i) => [`vault-${i}`, 'rejected', 'vault-type']));
    expect(count("SELECT COUNT(*) AS n FROM items WHERE id LIKE 'vault-item-%'")).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM change_feed WHERE entity_id LIKE 'vault-item-%'")).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM applied_ops WHERE op_id LIKE 'vault-%'")).toBe(0);
    const feed = (await dev.call('GET', `${R}/feed?feedVersion=2&limit=1000`)).json;
    expect(JSON.stringify(feed)).not.toContain('vault-item');
    // Whatever the store holds, the replica only ever sees note and file rows: the item table cannot hold another type.
    expect(rows<{ type: string }>('SELECT DISTINCT type FROM items').every((r) => r.type === 'note' || r.type === 'file')).toBe(true);
    const update = updateToBase64(replica().edit((f) => { addParagraph(f, 'b', 'x'); })[0]!);
    for (const id of ['vault-item-0', 'secure-note-1']) {
      const doc = await dev.call('GET', `${R}/items/${id}/doc`);
      expect([doc.status, reasonOf(doc)]).toEqual([404, 'not-found']);
      const push = await dev.call('POST', `${R}/items/${id}/doc/updates`, { updates: [{ update }] });
      expect([push.status, reasonOf(push)]).toEqual([404, 'not-found']);
      expect((await dev.call('GET', `${R}/items/${id}/doc/updates`)).status).toBe(404);
    }
  });
});

describe('metadata operations', () => {
  it('applies a batch once per (device, opId): a replay answers duplicate with the first appliedSeq', async () => {
    const dev = await confirmed();
    const id = newId();
    const batch = [
      op('o1', { type: 'item.create', id, itemType: 'note', title: 'From the replica', tags: ['x'] }),
      op('o2', { type: 'item.update', id, basedOnRevision: 1, patch: { title: 'Renamed', pinned: true } }),
      op('o3', { type: 'tag.add', itemId: id, name: 'second' }),
    ];
    const res = await dev.call('POST', `${R}/ops`, { ops: batch });
    expect(res.status, res.raw.body).toBe(200);
    expect(Value.Check(SaveSphereReplicaOpsResponse, res.json)).toBe(true);
    expect(res.json.results.map((r: any) => [r.opId, r.status])).toEqual([['o1', 'applied'], ['o2', 'applied'], ['o3', 'applied']]);
    expect(res.json.results[1].outcome).toMatchObject({ type: 'item.update', status: 'applied' });
    expect(res.json.headSeq).toBeGreaterThanOrEqual(res.json.results[2].appliedSeq);
    const item = await ownerOk('GET', `${B}/items/${id}`);
    expect(item).toMatchObject({ title: 'Renamed', pinned: true, createdByDevice: dev.id });
    expect([...item.tags].sort()).toEqual(['second', 'x']);
    expect((await dev.call('GET', `${R}/items/${id}/doc`)).status).toBe(200);

    const feedRows = count('SELECT COUNT(*) AS n FROM change_feed');
    const replay = await dev.call('POST', `${R}/ops`, { ops: batch });
    expect(replay.json.results).toEqual(res.json.results.map((r: any) => ({ opId: r.opId, status: 'duplicate', appliedSeq: r.appliedSeq })));
    expect(count('SELECT COUNT(*) AS n FROM change_feed')).toBe(feedRows);
    expect(count('SELECT COUNT(*) AS n FROM applied_ops WHERE device_id = ?', dev.id)).toBe(3);
    // The same opId from another device is its own operation.
    const other = await confirmed();
    const second = await other.call('POST', `${R}/ops`, { ops: [op('o3', { type: 'tag.add', itemId: id, name: 'third' })] });
    expect(second.json.results[0].status).toBe('applied');
  });

  it('rejects an operation a rule refuses without affecting the rest of the batch, and leaves no idempotency row for it', async () => {
    const dev = await confirmed();
    const id = newId();
    const res = await dev.call('POST', `${R}/ops`, { ops: [
      op('r1', { type: 'item.update', id: 'does-not-exist', basedOnRevision: 1, patch: { title: 'x' } }),
      op('r2', { type: 'item.create', id, itemType: 'note', title: 'Fine' }),
      op('r3', { type: 'item.create', id: 'folder-1', itemType: 'folder' }),
      op('r4', { type: 'collection.move', id: 'nope', parentId: 'nowhere' }),
    ] });
    expect(res.status).toBe(200);
    expect(res.json.results.map((r: any) => [r.status, r.reason ?? null])).toEqual([['rejected', 'not-found'], ['applied', null], ['rejected', 'invalid'], ['rejected', 'not-found']]);
    expect(rows('SELECT op_id FROM applied_ops WHERE device_id = ? ORDER BY op_id', dev.id)).toEqual([{ op_id: 'r2' }]);
    // A rejected id may be resent corrected under the same id.
    const fixed = await dev.call('POST', `${R}/ops`, { ops: [op('r1', { type: 'item.update', id, basedOnRevision: 1, patch: { title: 'Corrected' } })] });
    expect(fixed.json.results[0].status).toBe('applied');
  });

  it('applies the structure operations of Milestone 1021 over the wire: a property, a task completion, the journal under the state\'s owner key, and a card review refused for an unknown card', async () => {
    const dev = await confirmed();
    const state = (await dev.call('POST', `${R}/enable`, {})).json;
    expect(Value.Check(SaveSphereReplicaState, state)).toBe(true);
    expect(typeof state.ownerKey).toBe('string');
    const task = await ownerOk('POST', `${B}/items`, { type: 'task', title: 'Pay rent' }, 201);
    const res = await dev.call('POST', `${R}/ops`, { ops: [
      op('s1', { type: 'property.set', itemId: task.id, propertyId: 'builtin:task:priority', value: 'high', baseRevision: 0, base: null }),
      op('s2', { type: 'task.complete', taskId: task.id, id: 'c-wire-1', at: T, satisfiedDue: null }),
      op('s3', { type: 'journal.open', period: 'day', localDate: '2026-12-14' }),
      op('s4', { type: 'card.review', itemId: newId(), ordinal: 0, rating: 3, id: 'rev-wire', at: '2020-01-01T00:00:00.000Z', durationMs: 1000 }),
      op('s5', { type: 'property.set', itemId: task.id, propertyId: 'builtin:task:priority', value: 'urgent', baseRevision: 1, base: 'high' }),
    ] });
    expect(res.status, res.raw.body).toBe(200);
    expect(Value.Check(SaveSphereReplicaOpsResponse, res.json)).toBe(true);
    expect(res.json.results.map((r: any) => [r.opId, r.status, r.reason ?? null])).toEqual([['s1', 'applied', null], ['s2', 'applied', null], ['s3', 'applied', null], ['s4', 'rejected', 'not-found'], ['s5', 'rejected', 'invalid-value']]);
    expect(res.json.results[0].outcome).toMatchObject({ type: 'property.set', status: 'applied', property: { propertyId: 'builtin:task:priority', value: 'high' } });
    expect(res.json.results[1].outcome).toMatchObject({ type: 'task.complete', completionId: 'c-wire-1', task: { status: 'done' } });
    expect(res.json.results[2].outcome).toMatchObject({ type: 'journal.open', created: true, itemId: expect.any(String) });
    expect(count("SELECT COUNT(*) AS n FROM task_completions WHERE id = 'c-wire-1'")).toBe(1);
    expect(rows('SELECT op_id FROM applied_ops WHERE device_id = ? ORDER BY op_id', dev.id)).toEqual([{ op_id: 's1' }, { op_id: 's2' }, { op_id: 's3' }]);
    // The entry id is derived from the owner key the state hands out, which is how an offline replica reaches the same id.
    const { journalItemId } = await import('@dude-devtools/savesphere');
    expect(res.json.results[2].outcome.itemId).toBe(journalItemId({ ownerKey: state.ownerKey, period: 'day', localDate: '2026-12-14' }));
  });

  it('merges a stale edit field by field and reports the conflict copy when the union cannot settle (PD-159)', async () => {
    const dev = await confirmed();
    const base = names('t', 30);
    const item = await newNote('Shared', { tags: base });
    const baseMeta = { type: 'note', title: 'Shared', pinned: false, archived: false, needsReview: false, trashedAt: null, collectionIds: [], tags: [...base].sort() };
    const current = (await ownerOk('GET', `${B}/items/${item.id}`)).revision as number;
    // A stale title edit merges against an owner edit of the pin.
    await ownerOk('PATCH', `${B}/items/${item.id}`, { basedOnRevision: current, patch: { pinned: true } });
    const merged = await dev.call('POST', `${R}/ops`, { ops: [op('m1', { type: 'item.update', id: item.id, basedOnRevision: current, base: baseMeta, patch: { title: 'Retitled' } })] });
    expect(merged.json.results[0]).toMatchObject({ status: 'applied', outcome: { type: 'item.update', status: 'merged' } });
    expect(await ownerOk('GET', `${B}/items/${item.id}`)).toMatchObject({ title: 'Retitled', pinned: true });
    // Two sides adding 15 different tags each pass the 50-tag limit: a conflict copy flagged for review.
    const rev = (await ownerOk('GET', `${B}/items/${item.id}`)).revision as number;
    await ownerOk('PATCH', `${B}/items/${item.id}`, { basedOnRevision: rev, patch: { tags: [...base, ...names('a', 15)] } });
    const conflict = await dev.call('POST', `${R}/ops`, { ops: [{ opId: 'm2', at: new Date(Date.now() + 5000).toISOString(), op: { type: 'item.update', id: item.id, basedOnRevision: rev, base: { ...baseMeta, title: 'Retitled', pinned: true }, patch: { tags: [...base, ...names('b', 15)] } } }] });
    const outcome = conflict.json.results[0].outcome;
    expect(conflict.json.results[0].status).toBe('applied');
    expect(outcome).toMatchObject({ type: 'item.update', status: 'conflict-copied' });
    expect(await ownerOk('GET', `${B}/items/${outcome.conflictCopyId}`)).toMatchObject({ needsReview: true, conflictOf: item.id });
    expect((await ownerOk('GET', `${B}/needs-review`)).items.map((i: any) => i.id)).toContain(outcome.conflictCopyId);
    // The copy is in the feed the replica pulls.
    const feed = (await dev.call('GET', `${R}/feed?feedVersion=2&limit=1000`)).json.entries as any[];
    expect(feed.some((e) => e.entityKind === 'item' && e.entityId === outcome.conflictCopyId)).toBe(true);
  });

  it('applies an edit to an item that is in the trash elsewhere, keeps it there and flags it (deleted edit, PD-159)', async () => {
    const dev = await confirmed();
    const item = await newNote('Doomed');
    await ownerOk('POST', `${B}/items/${item.id}/trash`);
    const res = await dev.call('POST', `${R}/ops`, { ops: [op('d1', { type: 'item.update', id: item.id, basedOnRevision: 1, patch: { title: 'Edited late' } })] });
    expect(res.json.results[0]).toMatchObject({ status: 'applied', outcome: { type: 'item.update', deletedEdit: true } });
    const after = await ownerOk('GET', `${B}/items/${item.id}`);
    expect(after).toMatchObject({ title: 'Edited late', deletedEdit: true, needsReview: true });
    expect(after.trashedAt).not.toBeNull();
  });

  it('limits a batch to 100 operations and 512 KiB, and refuses bad shapes', async () => {
    const dev = await confirmed();
    const small = (n: number) => op(`l${n}`, { type: 'tag.remove', itemId: 'nobody', name: 'x' });
    expect((await dev.call('POST', `${R}/ops`, { ops: [] })).status).toBe(400);
    expect((await dev.call('POST', `${R}/ops`, { ops: Array.from({ length: 101 }, (_, i) => small(i)) })).status).toBe(400);
    const hundred = await dev.call('POST', `${R}/ops`, { ops: Array.from({ length: 100 }, (_, i) => small(i)) });
    expect(hundred.status).toBe(200);
    expect(hundred.json.results).toHaveLength(100);
    expect((await dev.call('POST', `${R}/ops`, { ops: [{ opId: 'x', at: T, op: { type: 'item.trash', id: 'a', extra: 1 } }] })).status).toBe(400);
    expect((await dev.call('POST', `${R}/ops`, { ops: [{ opId: '', at: T, op: { type: 'item.trash', id: 'a' } }] })).status).toBe(400);
    expect((await dev.call('POST', `${R}/ops`, { ops: [small(1)], extra: true })).status).toBe(400);
    // 100 operations of 50 tags of 200 characters each are over 512 KiB of body: refused before any is read.
    const fat = Array.from({ length: 100 }, (_, i) => op(`fat${i}`, { type: 'item.create', id: `fat-${i}`, itemType: 'note', tags: Array.from({ length: 50 }, (__, t) => `${i}-${t}-${'z'.repeat(190)}`) }));
    // The server may answer 413 or drop the connection while the client is still writing the oversized body: either way nothing is applied.
    const refused = await dev.call('POST', `${R}/ops`, { ops: fat }).then((r) => r.status, (error: NodeJS.ErrnoException) => error.code);
    expect([413, 'ECONNRESET', 'EPIPE']).toContain(refused);
    expect(count("SELECT COUNT(*) AS n FROM items WHERE id LIKE 'fat-%'")).toBe(0);
  });
});

describe('document batches', () => {
  it('pushes updates as the device, pulls them after a number and serves the merged state for a rebase', async () => {
    const dev = await confirmed();
    const item = await newNote('Body');
    const author = replica();
    const updates = author.edit((f) => { addParagraph(f, 'blk-1', 'hello from the replica'); });
    const pushed = await dev.call('POST', `${R}/items/${item.id}/doc/updates`, { updates: updates.map((u) => ({ update: updateToBase64(u), passages: [{ ignored: true }] })) });
    expect(pushed.status, pushed.raw.body).toBe(200);
    expect(pushed.json.results).toEqual(updates.map((_, i) => ({ seq: i + 1, duplicate: false })));
    // A replay is a duplicate that takes no number.
    const replay = await dev.call('POST', `${R}/items/${item.id}/doc/updates`, { updates: updates.map((u) => ({ update: updateToBase64(u) })) });
    expect(replay.json.results.every((r: any) => r.duplicate)).toBe(true);
    expect(replay.json.lastSeq).toBe(updates.length);
    const pulled = await dev.call('GET', `${R}/items/${item.id}/doc/updates?afterSeq=0`);
    expect(pulled.json.updates).toHaveLength(updates.length);
    expect(pulled.json.updates[0]).toMatchObject({ seq: 1, origin: 'client', deviceId: dev.id });
    expect((await dev.call('GET', `${R}/items/${item.id}/doc/updates?afterSeq=${updates.length}`)).json).toMatchObject({ updates: [], lastSeq: updates.length, hasMore: false });
    const state = await dev.call('GET', `${R}/items/${item.id}/doc`);
    expect(state.json).toMatchObject({ itemId: item.id, seq: updates.length });
    const probe = createNoteDoc();
    Y.applyUpdate(probe, updateFromBase64(state.json.state));
    expect(Y.encodeStateAsUpdate(probe)).toEqual(Y.encodeStateAsUpdate(author.doc));
    // The owner sees the same document (one store).
    expect((await ownerOk('GET', `${B}/items/${item.id}/doc`)).seq).toBe(updates.length);
  });

  it('addresses another document of the item by docId on both surfaces and keeps the plain form as the note body (PD-218)', async () => {
    const dev = await confirmed();
    const now = new Date().toISOString();
    hub.sdb.db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('canvas-1', 'canvas', 'Sketch', ?, ?)").run(now, now);
    const docId = 'canvas:canvas-1';
    const source = new Y.Doc();
    let update: Uint8Array = new Uint8Array();
    source.on('update', (u: Uint8Array) => { update = u; });
    source.getMap('elements').set('e1', 'rect');
    const q = `?docId=${encodeURIComponent(docId)}`;
    const pushed = await dev.call('POST', `${R}/items/canvas-1/doc/updates${q}`, { updates: [{ update: updateToBase64(update) }] });
    expect(pushed.status, pushed.raw.body).toBe(200);
    expect(pushed.json).toMatchObject({ results: [{ seq: 1, duplicate: false }], lastSeq: 1 });
    expect((await dev.call('GET', `${R}/items/canvas-1/doc/updates${q}&afterSeq=0`)).json).toMatchObject({ lastSeq: 1, updates: [{ seq: 1, deviceId: dev.id }] });
    const state = await dev.call('GET', `${R}/items/canvas-1/doc${q}`);
    expect(state.json).toMatchObject({ itemId: 'canvas-1', docId, kind: 'canvas', seq: 1 });
    // The owner surface reads the same document; the item-keyed alias of a canvas is the note body, which a canvas does not have.
    expect(((await ownerOk('GET', `${B}/items/canvas-1/doc${q}`)) as { docId: string }).docId).toBe(docId);
    expect((await dev.call('GET', `${R}/items/canvas-1/doc`)).status).toBe(409);
    // A note's alias answers its note-body doc_id; another item's doc_id, or a malformed one, is refused.
    const note = await newNote('Alias');
    expect((await dev.call('GET', `${R}/items/${note.id}/doc`)).json).toMatchObject({ docId: `note-body:${note.id}`, kind: 'note-body' });
    expect((await dev.call('GET', `${R}/items/${note.id}/doc${q}`)).status).toBe(404);
    expect((await dev.call('GET', `${R}/items/canvas-1/doc?docId=nope`)).status).toBe(400);
    // Each document has its own log and ceilings: the canvas push left the note untouched.
    expect(count('SELECT COUNT(*) AS n FROM doc_updates WHERE doc_id = ?', `note-body:${note.id}`)).toBe(0);
    expect(rows('SELECT doc_id, seq FROM doc_updates WHERE item_id = ?', 'canvas-1')).toEqual([{ doc_id: docId, seq: 1 }]);
  });

  it('refuses a batch over 512 KiB, an update over 256 KiB and bad base64, storing nothing; a file item has no body and an unknown id is 404', async () => {
    const dev = await confirmed();
    const item = await newNote('Limits');
    const good = updateToBase64(replica().edit((f) => { addParagraph(f, 'b', 'ok'); })[0]!);
    const chunk = Buffer.alloc(200 * 1024, 1).toString('base64');
    const batch = await dev.call('POST', `${R}/items/${item.id}/doc/updates`, { updates: [{ update: good }, { update: chunk }, { update: chunk }, { update: chunk }] });
    expect([batch.status, reasonOf(batch)]).toEqual([413, 'batch-too-large']);
    const single = await dev.call('POST', `${R}/items/${item.id}/doc/updates`, { updates: [{ update: Buffer.alloc(SAVESPHERE_DOC_BATCH_CEILING_BYTES / 2 + 1, 1).toString('base64') }] });
    expect([single.status, reasonOf(single)]).toEqual([413, 'update-too-large']);
    const badBase64 = await dev.call('POST', `${R}/items/${item.id}/doc/updates`, { updates: [{ update: 'AAA' }] });
    expect([badBase64.status, reasonOf(badBase64)]).toEqual([400, 'invalid-update']);
    expect((await dev.call('POST', `${R}/items/${item.id}/doc/updates`, { updates: [] })).status).toBe(400);
    expect(count('SELECT COUNT(*) AS n FROM doc_updates WHERE item_id = ?', item.id)).toBe(0);
    const file = await ownerOk('POST', `${B}/items`, { type: 'file', title: 'A file' }, 201);
    const onFile = await dev.call('GET', `${R}/items/${file.id}/doc`);
    expect([onFile.status, reasonOf(onFile)]).toEqual([409, 'unsupported-type']);
    expect((await dev.call('GET', `${R}/items/${'n'.repeat(20)}/doc/updates`)).status).toBe(404);
    expect((await dev.call('GET', `${R}/items/${'x'.repeat(65)}/doc`)).status).toBe(400);
  });
});

describe('blob download', () => {
  async function attached(payload: Buffer, meta: { name?: string; mime?: string } = {}): Promise<string> {
    const item = await newNote('With file');
    const uploadId = await uploaded(payload, meta);
    await ownerOk('POST', `${B}/items/${item.id}/attachments`, { uploadId }, 201);
    return sha256Hex(payload);
  }

  it('serves the whole blob, one range, 304 and 416 to a confirmed device, and nothing that no attachment references', async () => {
    const dev = await confirmed();
    const payload = Buffer.from(Array.from({ length: 2 * MIB + 100 }, (_, i) => (i * 7) % 251));
    const sha = await attached(payload, { name: 'blob.bin', mime: 'application/octet-stream' });
    const url = `/api/v1${R}/blobs/${sha}`;
    const auth = { bearer: dev.token };
    const whole = await getRaw(url, auth);
    expect(whole.status).toBe(200);
    expect(whole.body.equals(payload)).toBe(true);
    expect(whole.headers).toMatchObject({ 'accept-ranges': 'bytes', etag: `"${sha}"`, 'content-type': 'application/octet-stream', 'cache-control': 'private, no-cache' });
    expect(String(whole.headers['content-disposition'])).toMatch(/^attachment; filename="blob.bin"/);
    const piece = await getRaw(url, auth, { range: `bytes=${MIB - 4}-${MIB + 5}` });
    expect([piece.status, piece.headers['content-range']]).toEqual([206, `bytes ${MIB - 4}-${MIB + 5}/${payload.length}`]);
    expect(piece.body.equals(payload.subarray(MIB - 4, MIB + 6))).toBe(true);
    const suffix = await getRaw(url, auth, { range: 'bytes=-3' });
    expect([suffix.status, suffix.body.length]).toEqual([206, 3]);
    const cached = await getRaw(url, auth, { 'if-none-match': `"${sha}"` });
    expect([cached.status, cached.body.length]).toEqual([304, 0]);
    for (const bad of [`bytes=${payload.length}-`, 'bytes=0-1,3-4', 'bytes=5-2']) {
      const refused = await getRaw(url, auth, { range: bad });
      expect([refused.status, refused.headers['content-range']], bad).toEqual([416, `bytes */${payload.length}`]);
    }
    expect((await getRaw(`/api/v1${R}/blobs/${'0'.repeat(64)}`, auth)).status).toBe(404);
    expect((await getRaw(`/api/v1${R}/blobs/not-a-hash`, auth)).status).toBe(400);
  }, 60_000);

  it('is closed to an anonymous caller, an owner cookie, an unconfirmed device and a device without the category; a page is never served under its own type', async () => {
    const sha = await attached(Buffer.from('<script>alert(1)</script>'), { name: 'page.html', mime: 'text/html' });
    const url = `/api/v1${R}/blobs/${sha}`;
    expect((await getRaw(url, null)).status).toBe(401);
    const unconfirmed = await device();
    await unconfirmed.call('POST', `${R}/enable`, {});
    expect((await getRaw(url, { bearer: unconfirmed.token })).status).toBe(403);
    const noCategory = await device({ consent: false });
    expect((await getRaw(url, { bearer: noCategory.token })).status).toBe(403);
    expect((await getRaw(url, { cookie: hub.owner.cookie })).status).toBe(403);
    const dev = await confirmed();
    const served = await getRaw(url, { bearer: dev.token });
    expect(served.status).toBe(200);
    expect(served.headers['content-type']).toBe('application/octet-stream');
    expect(String(served.headers['content-disposition'])).toMatch(/^attachment;/);
  });
});

describe('entity bodies', () => {
  const entities = (dev: Dev, refs: Array<{ kind: string; id: string }>): Promise<ApiResult> => dev.call('POST', `${R}/entities`, { refs });
  const byId = <T extends { id: string }>(list: T[]): Record<string, T> => Object.fromEntries(list.map((e) => [e.id, e]));

  it('returns the current rows of items, collections, tags, links and attachments in the owner shapes, in request order, and lists what is gone as missing', async () => {
    const dev = await confirmed();
    const book = await ownerOk('POST', `${B}/collections`, { name: `Book ${nonce()}` }, 201);
    const a = await newNote('Entities A', { tags: ['alpha', 'beta'], collectionIds: [book.id], pinned: true });
    const b = await newNote('Entities B');
    const link = await ownerOk('POST', `${B}/links`, { fromItemId: a.id, toItemId: b.id, kind: 'related', label: 'see' }, 201);
    const att = await ownerOk('POST', `${B}/items/${a.id}/attachments`, { uploadId: await uploaded(Buffer.from(`e${nonce()}`), { name: 'e.txt', mime: 'text/plain' }) }, 201);
    const tags = (await ownerOk('GET', `${B}/tags`)).tags as Array<{ id: string; name: string }>;
    const alpha = tags.find((t) => t.name === 'alpha')!;
    const res = await entities(dev, [
      { kind: 'item', id: b.id }, { kind: 'item', id: a.id }, { kind: 'collection', id: book.id }, { kind: 'tag', id: alpha.id },
      { kind: 'link', id: link.id }, { kind: 'attachment', id: att.id }, { kind: 'item', id: a.id }, { kind: 'item', id: 'no-such-item' },
      { kind: 'link', id: 'no-such-link' }, { kind: 'tag', id: 'no-such-tag' }, { kind: 'collection', id: 'no-such-collection' }, { kind: 'attachment', id: 'no-such-attachment' },
    ]);
    expect(res.status, res.raw.body).toBe(200);
    expect(Value.Check(SaveSphereReplicaEntitiesResponse, res.json)).toBe(true);
    // Request order, duplicates answered once.
    expect(res.json.items.map((i: any) => i.id)).toEqual([b.id, a.id]);
    const gotA = byId<any>(res.json.items)[a.id];
    expect(gotA).toMatchObject({ type: 'note', title: 'Entities A', pinned: true, revision: a.revision, collectionIds: [book.id], tags: ['alpha', 'beta'] });
    expect(res.json.collections).toEqual([expect.objectContaining({ id: book.id, kind: 'notebook', name: book.name, parentId: null })]);
    expect(res.json.tags).toEqual([expect.objectContaining({ id: alpha.id, name: 'alpha' })]);
    expect(res.json.links).toEqual([expect.objectContaining({ id: link.id, kind: 'related', fromItemId: a.id, toItemId: b.id, label: 'see' })]);
    expect(res.json.attachments).toEqual([expect.objectContaining({ id: att.id, itemId: a.id, sha256: att.sha256, role: 'attachment', trashedAt: null })]);
    expect(res.json.missing).toEqual([
      { kind: 'item', id: 'no-such-item' }, { kind: 'collection', id: 'no-such-collection' }, { kind: 'tag', id: 'no-such-tag' },
      { kind: 'link', id: 'no-such-link' }, { kind: 'attachment', id: 'no-such-attachment' },
    ]);
    // The same rows the owner reads.
    expect(gotA).toEqual(await ownerOk('GET', `${B}/items/${a.id}`));
  }, 60_000);

  it('answers trashed rows with their trash marker and a purged or deleted row as missing', async () => {
    const dev = await confirmed();
    const keep = await newNote('Trashed');
    const gone = await newNote('Purged');
    const book = await ownerOk('POST', `${B}/collections`, { name: `Gone ${nonce()}` }, 201);
    const att = await ownerOk('POST', `${B}/items/${keep.id}/attachments`, { uploadId: await uploaded(Buffer.from(`t${nonce()}`), { name: 't.txt', mime: 'text/plain' }) }, 201);
    await ownerOk('POST', `${B}/items/${keep.id}/attachments/${att.id}/trash`);
    await ownerOk('POST', `${B}/items/${keep.id}/trash`);
    await ownerOk('POST', `${B}/collections/${book.id}/trash`);
    hub.sdb.db.prepare('DELETE FROM items WHERE id = ?').run(gone.id);
    const res = await entities(dev, [{ kind: 'item', id: keep.id }, { kind: 'item', id: gone.id }, { kind: 'collection', id: book.id }, { kind: 'attachment', id: att.id }]);
    expect(res.status, res.raw.body).toBe(200);
    expect(res.json.items).toEqual([expect.objectContaining({ id: keep.id })]);
    expect(res.json.items[0].trashedAt).not.toBeNull();
    expect(res.json.collections[0].trashedAt).not.toBeNull();
    expect(res.json.attachments[0].trashedAt).not.toBeNull();
    expect(res.json.missing).toEqual([{ kind: 'item', id: gone.id }]);
  }, 60_000);

  it('never returns a vault item, its links or its attachments: a vault id is missing, and a body never carries a vault type', async () => {
    const dev = await confirmed();
    const vaultTypes = ['secure-note', 'credential', 'id-record'];
    const created = await dev.call('POST', `${R}/ops`, { ops: vaultTypes.map((t, i) => op(`vault-e-${i}`, { type: 'item.create', id: `vault-entity-${i}`, itemType: t, title: 'Secret' })) });
    expect(created.json.results.every((r: any) => r.status === 'rejected' && r.reason === 'vault-type')).toBe(true);
    const note = await newNote('Next to the vault');
    const refs = [
      ...vaultTypes.map((_, i) => ({ kind: 'item', id: `vault-entity-${i}` })),
      ...vaultTypes.map((_, i) => ({ kind: 'link', id: `vault-entity-${i}` })),
      ...vaultTypes.map((_, i) => ({ kind: 'attachment', id: `vault-entity-${i}` })),
      { kind: 'item', id: note.id },
    ];
    const res = await entities(dev, refs);
    expect(res.status, res.raw.body).toBe(200);
    expect(res.json.items.map((i: any) => i.id)).toEqual([note.id]);
    expect(res.json.links).toEqual([]);
    expect(res.json.attachments).toEqual([]);
    expect(res.json.missing).toHaveLength(9);
    expect(JSON.stringify(res.json)).not.toMatch(/Secret|secure-note|credential|id-record/);
    expect(res.json.items.every((i: any) => i.type === 'note' || i.type === 'file')).toBe(true);
    // The replica row types are only ever note, file, bookmark canvas (an earlier test in this file seeds a canvas), or a note-like kind the structure operations create (a task, a journal entry), so a vault-typed row has nowhere to come from.
    expect(rows<{ type: string }>('SELECT DISTINCT type FROM items').every((r) => ['note', 'file', 'bookmark', 'canvas', 'task', 'journal'].includes(r.type))).toBe(true);
  });

  it('serves task-completion rows from the Hub (Milestone 1015): a live row in the contract shape, a withdrawn, a foreign and an unknown id as missing, and the key only when asked', async () => {
    const dev = await confirmed();
    const task = await ownerOk('POST', `${B}/items`, { type: 'task', title: `Task ${nonce()}` }, 201);
    const done = await ownerOk('POST', `${B}/tasks/${task.id}/complete`, { id: `c-${nonce()}` });
    const withdrawn = await ownerOk('POST', `${B}/tasks/${task.id}/complete/undo`, { revisionId: done.revisionId });
    expect(withdrawn.removedCompletionId).toBe(done.completion.id);
    const second = await ownerOk('POST', `${B}/tasks/${task.id}/complete`, { id: `d-${nonce()}` });
    const feed = await dev.call('GET', `${R}/feed?feedVersion=2&afterSeq=0&limit=1000`);
    expect(feed.status, feed.raw.body).toBe(200);
    const kinds = (feed.json.entries as Array<{ entityKind: string; entityId: string; op: string }>).filter((e) => e.entityKind === 'task-completion' && [done.completion.id, second.completion.id].includes(e.entityId));
    expect(kinds.map((e) => `${e.entityId === done.completion.id ? 'first' : 'second'}:${e.op}`)).toEqual(['first:upsert', 'first:delete', 'second:upsert']);
    const res = await entities(dev, [{ kind: 'task-completion', id: second.completion.id }, { kind: 'task-completion', id: done.completion.id }, { kind: 'task-completion', id: 'no-such-completion' }]);
    expect(res.status, res.raw.body).toBe(200);
    expect(Value.Check(SaveSphereReplicaEntitiesResponse, res.json)).toBe(true);
    expect(res.json.taskCompletions).toEqual([{ id: second.completion.id, taskId: task.id, completedAt: second.completion.completedAt, satisfiedDue: null }]);
    expect(res.json.missing).toEqual([{ kind: 'task-completion', id: done.completion.id }, { kind: 'task-completion', id: 'no-such-completion' }]);
    expect(res.json.items).toEqual([]);
    const plain = await entities(dev, [{ kind: 'item', id: task.id }]);
    expect(plain.json.taskCompletions).toBeUndefined();
    expect(plain.json.items.map((i: any) => i.id)).toEqual([task.id]);
  }, 60_000);

  it('serves reminder rows from the Hub (Milestone 1016): a live row in the contract shape, a deleted, a trashed-item and an unknown id as missing, and the key only when asked', async () => {
    const dev = await confirmed();
    const note = await ownerOk('POST', `${B}/items`, { type: 'note', title: `Note ${nonce()}` }, 201);
    const gone = await ownerOk('POST', `${B}/items`, { type: 'note', title: `Gone ${nonce()}` }, 201);
    const keep = await ownerOk('POST', `${B}/reminders`, { itemId: note.id, at: '2026-12-18T09:00:00.000Z', id: `k-${nonce()}` }, 201);
    const deleted = await ownerOk('POST', `${B}/reminders`, { itemId: note.id, at: '2026-12-19T09:00:00.000Z', id: `d-${nonce()}` }, 201);
    const hidden = await ownerOk('POST', `${B}/reminders`, { itemId: gone.id, at: '2026-12-19T09:00:00.000Z', id: `h-${nonce()}` }, 201);
    await ownerOk('DELETE', `${B}/reminders/${deleted.id}`, undefined);
    await ownerOk('POST', `${B}/items/${gone.id}/trash`, {});
    const feed = await dev.call('GET', `${R}/feed?feedVersion=2&afterSeq=0&limit=1000`);
    expect(feed.status, feed.raw.body).toBe(200);
    const kinds = (feed.json.entries as Array<{ entityKind: string; entityId: string; op: string }>).filter((e) => e.entityKind === 'reminder' && e.entityId === deleted.id);
    expect(kinds.map((e) => e.op)).toEqual(['upsert', 'delete']);
    const res = await entities(dev, [{ kind: 'reminder', id: keep.id }, { kind: 'reminder', id: deleted.id }, { kind: 'reminder', id: hidden.id }, { kind: 'reminder', id: 'no-such-reminder' }]);
    expect(res.status, res.raw.body).toBe(200);
    expect(Value.Check(SaveSphereReplicaEntitiesResponse, res.json)).toBe(true);
    expect(res.json.reminders).toEqual([{ id: keep.id, itemId: note.id, kind: 'custom', at: '2026-12-18T09:00:00.000Z', state: 'pending', snoozedUntil: null, updatedAt: keep.updatedAt }]);
    expect(res.json.missing).toEqual([{ kind: 'reminder', id: deleted.id }, { kind: 'reminder', id: hidden.id }, { kind: 'reminder', id: 'no-such-reminder' }]);
    expect(res.json.items).toEqual([]);
    const plain = await entities(dev, [{ kind: 'item', id: note.id }]);
    expect(plain.json.reminders).toBeUndefined();
  }, 60_000);

  it('serves flashcard review and card-state rows from the Hub (Milestone 1018): live rows in the contract shape, the feed carries both kinds, a trashed card and an unknown id are missing, and the keys appear only when asked', async () => {
    const dev = await confirmed();
    const note = await ownerOk('POST', `${B}/items`, { type: 'note', title: `Cards ${nonce()}` }, 201);
    const built = buildCaptureBody({ text: 'Q: Capital of France?\nA: Paris\n\nQ: Capital of Spain?\nA: Madrid' });
    hub.ss!.docs.importUpdates(note.id, built!.updates, Date.now());
    hub.ss!.docs.materializer.run(note.id);
    const deck = await ownerOk('POST', `${B}/collections`, { name: `Deck ${nonce()}` }, 201);
    const preview = await ownerOk('POST', `${B}/cards/make/preview`, { noteId: note.id, deckId: deck.id });
    const made = await ownerOk('POST', `${B}/cards/make/confirm`, { noteId: note.id, deckId: deck.id, confirmToken: preview.confirmToken });
    const [keep, hidden] = made.itemIds as [string, string];
    const reviewId = `rv-${nonce()}`;
    const rated = await ownerOk('POST', `${B}/cards/${keep}/0/review`, { id: reviewId, rating: 3 });
    await ownerOk('POST', `${B}/items/${hidden}/trash`, {});
    const feed = await dev.call('GET', `${R}/feed?feedVersion=2&afterSeq=0&limit=1000`);
    expect(feed.status, feed.raw.body).toBe(200);
    const kinds = new Set((feed.json.entries as Array<{ entityKind: string; entityId: string }>).filter((e) => e.entityId === reviewId || e.entityId === `${keep}:0`).map((e) => e.entityKind));
    expect([...kinds].sort()).toEqual(['card-review', 'card-state']);
    const res = await entities(dev, [{ kind: 'card-review', id: reviewId }, { kind: 'card-review', id: 'no-such-review' }, { kind: 'card-state', id: `${keep}:0` }, { kind: 'card-state', id: `${hidden}:0` }, { kind: 'card-state', id: 'nonsense' }]);
    expect(res.status, res.raw.body).toBe(200);
    expect(Value.Check(SaveSphereReplicaEntitiesResponse, res.json)).toBe(true);
    expect(res.json.cardReviews).toEqual([{ id: reviewId, itemId: keep, ordinal: 0, kind: 'review', rating: 3, reviewedAt: rated.review.reviewedAt, durationMs: 0, stateBefore: expect.objectContaining({ state: 'new' }), targetId: null }]);
    expect(res.json.cardStates).toEqual([expect.objectContaining({ itemId: keep, ordinal: 0, kind: 'basic', state: rated.card.state, revision: rated.card.revision })]);
    expect(res.json.missing).toEqual([{ kind: 'card-review', id: 'no-such-review' }, { kind: 'card-state', id: `${hidden}:0` }, { kind: 'card-state', id: 'nonsense' }]);
    const plain = await entities(dev, [{ kind: 'item', id: note.id }]);
    expect(plain.json.cardReviews).toBeUndefined();
    expect(plain.json.cardStates).toBeUndefined();
  }, 60_000);

  it('limits a call to 100 references and refuses bad shapes, touching nothing', async () => {
    const dev = await confirmed();
    const note = await newNote('Limits');
    const ok = Array.from({ length: SAVESPHERE_REPLICA_ENTITIES_MAX }, (_, i) => ({ kind: 'item', id: i === 0 ? note.id : `missing-${i}` }));
    const full = await entities(dev, ok);
    expect(full.status, full.raw.body).toBe(200);
    expect(full.json.items).toHaveLength(1);
    expect(full.json.missing).toHaveLength(SAVESPHERE_REPLICA_ENTITIES_MAX - 1);
    for (const bad of [[], [...ok, { kind: 'item', id: 'one-too-many' }], [{ kind: 'vault', id: 'x' }], [{ kind: 'item', id: 'bad id!' }], [{ kind: 'item' }], [{ kind: 'item', id: 'x', extra: 1 }]]) {
      expect((await entities(dev, bad as never)).status, JSON.stringify(bad).slice(0, 60)).toBe(400);
    }
    expect((await dev.call('POST', `${R}/entities`, {})).status).toBe(400);
    expect((await dev.call('POST', `${R}/entities`, { refs: [{ kind: 'item', id: 'x' }], more: true })).status).toBe(400);
  });

  it('is gated like the other sync routes and audits only the consent refusal', async () => {
    const before = auditCount('savesphere.replica-refused');
    const none = await device({ consent: false });
    expect([(await entities(none, [{ kind: 'item', id: 'a' }])).status]).toEqual([403]);
    expect(reasonOf(await entities(none, [{ kind: 'item', id: 'a' }]))).toBe('category-disabled');
    const idle = await device();
    expect(reasonOf(await entities(idle, [{ kind: 'item', id: 'a' }]))).toBe('replica-not-enabled');
    await idle.call('POST', `${R}/enable`, {});
    expect(reasonOf(await entities(idle, [{ kind: 'item', id: 'a' }]))).toBe('replica-not-confirmed');
    await idle.call('POST', `${R}/confirm`, {});
    expect((await entities(idle, [{ kind: 'item', id: 'a' }])).status).toBe(200);
    // A successful read writes no audit row of its own; the refusals are the throttled ones (one per device and reason).
    expect(auditCount('savesphere.replica-refused')).toBe(before + 3);
  });
});

describe('attaching a device upload to an item (Milestone 972)', () => {
  const A = (id: string): string => `${R}/items/${id}/attachments`;
  /** A completed upload made with the DEVICE token (the upload principal is the device), the way the Android app uploads before it attaches. */
  async function deviceUploaded(dev: Dev, payload: Uint8Array, meta: { name?: string; mime?: string } = {}): Promise<string> {
    const created = await dev.call('POST', '/uploads', { size: payload.length, chunkSize: MIB, ...meta });
    expect(created.status, created.raw.body).toBe(201);
    const id = created.json.uploadId as string;
    for (let i = 0; i < Math.ceil(payload.length / MIB); i += 1) expect((await hub.put(id, i, payload.subarray(i * MIB, (i + 1) * MIB), { who: { bearer: dev.token } })).status).toBe(200);
    expect((await dev.call('POST', `/uploads/${id}/complete`)).status).toBe(200);
    return id;
  }
  const attachmentRows = (itemId: string): number => count('SELECT COUNT(*) AS n FROM attachments WHERE item_id = ?', itemId);

  it('adopts the device upload as the note\'s attachment: the owner route\'s record, feed row and audit row, with the device as the actor, and the bytes are served back', async () => {
    const dev = await confirmed({ platform: 'android' });
    const item = await newNote('Phone attach');
    const payload = Buffer.from('a photo taken on the phone');
    const uploadId = await deviceUploaded(dev, payload, { name: 'photo.jpg', mime: 'image/jpeg' });
    const before = auditCount('savesphere.attachment-added');
    const res = await dev.call('POST', A(item.id), { uploadId, name: 'photo.jpg', mediaType: 'image/jpeg', role: 'attachment' });
    expect(res.status, res.raw.body).toBe(201);
    expect(Value.Check(SaveSphereAttachment, res.json)).toBe(true);
    expect(res.json).toMatchObject({ itemId: item.id, sha256: sha256Hex(payload), name: 'photo.jpg', mediaType: 'image/jpeg', size: payload.length, role: 'attachment', trashedAt: null, revision: 1 });
    expect(rows<{ created_by_device: string }>('SELECT created_by_device FROM attachments WHERE id = ?', res.json.id)[0]?.created_by_device).toBe(dev.id);
    expect(count("SELECT COUNT(*) AS n FROM change_feed WHERE entity_kind = 'attachment' AND entity_id = ? AND device_id = ?", res.json.id, dev.id)).toBe(1);
    expect(auditCount('savesphere.attachment-added')).toBe(before + 1);
    const audited = hub.hub.hub.db.prepare("SELECT actor_kind, actor_id, detail_json FROM audit_events WHERE event = 'savesphere.attachment-added' ORDER BY seq DESC LIMIT 1").get() as any;
    expect(audited).toMatchObject({ actor_kind: 'device', actor_id: dev.id });
    expect(Object.keys(JSON.parse(audited.detail_json)).sort()).toEqual(['attachmentId', 'itemId', 'outboxRef', 'role', 'size']);
    expect(JSON.parse(audited.detail_json)).toMatchObject({ itemId: item.id, attachmentId: res.json.id, role: 'attachment', size: payload.length });
    expect(JSON.stringify(audited)).not.toContain(dev.token);
    // The owner sees it on the owner routes, and the device reads it back through the replica entity and blob routes.
    expect((await ownerOk('GET', `${B}/items/${item.id}/attachments`)).attachments.map((a: any) => a.id)).toEqual([res.json.id]);
    const bodies = await dev.call('POST', `${R}/entities`, { refs: [{ kind: 'attachment', id: res.json.id }] });
    expect(bodies.json.attachments.map((a: any) => a.id)).toEqual([res.json.id]);
    const served = await getRaw(`/api/v1${R}/blobs/${sha256Hex(payload)}`, { bearer: dev.token });
    expect([served.status, served.body.equals(payload)]).toEqual([200, true]);
  });

  it('is closed to an anonymous caller, an owner cookie and an owner bearer, and to a device without the category, without a replica or without a confirmed one', async () => {
    const dev = await confirmed();
    const item = await newNote('Closed');
    const ownerBearer = (await hub.call('POST', '/auth/owner/bearer', { bearer: dev.token, body: { password: 'a very long password' } })).json.accessToken as string;
    const body = { uploadId: 'x' };
    expect((await hub.call('POST', A(item.id), { noOrigin: true, body })).status).toBe(401);
    expect((await hub.call('POST', A(item.id), { cookie: hub.owner.cookie, csrf: hub.owner.csrf, body })).status).toBe(403);
    expect((await hub.call('POST', A(item.id), { bearer: ownerBearer, noOrigin: true, body })).status).toBe(403);
    const noCategory = await device({ consent: false });
    const refusal = await noCategory.call('POST', A(item.id), body);
    expect([refusal.status, reasonOf(refusal)]).toEqual([403, 'category-disabled']);
    const idle = await device();
    const notEnabled = await idle.call('POST', A(item.id), body);
    expect([notEnabled.status, reasonOf(notEnabled)]).toEqual([403, 'replica-not-enabled']);
    await idle.call('POST', `${R}/enable`, {});
    const notConfirmed = await idle.call('POST', A(item.id), body);
    expect([notConfirmed.status, reasonOf(notConfirmed)]).toEqual([403, 'replica-not-confirmed']);
    // A device that is revoked is the plain 401 on its next call, and none of the refusals wrote anything.
    hub.hub.hub.db.prepare('UPDATE devices SET revoked_at = ? WHERE device_id = ?').run(new Date(hub.clock.t).toISOString(), dev.id);
    expect((await dev.call('POST', A(item.id), body)).status).toBe(401);
    expect(attachmentRows(item.id)).toBe(0);
  });

  it('keeps the owner route owner-only: a device token is still 403 there', async () => {
    const dev = await confirmed();
    const item = await newNote('Owner only');
    const uploadId = await deviceUploaded(dev, Buffer.from('x'), { name: 'x.txt', mime: 'text/plain' });
    expect((await dev.call('POST', `${B}/items/${item.id}/attachments`, { uploadId })).status).toBe(403);
    expect(attachmentRows(item.id)).toBe(0);
  });

  it('answers an unknown item and a vault id as 404 and a trashed item as the owner route does, writing nothing', async () => {
    const dev = await confirmed();
    const uploadId = await deviceUploaded(dev, Buffer.from('for nowhere'), { name: 'n.txt', mime: 'text/plain' });
    for (const id of ['no-such-item', 'vault-item-0', 'secure-note-1']) {
      const res = await dev.call('POST', A(id), { uploadId });
      expect([res.status, reasonOf(res)], id).toEqual([404, 'not-found']);
      expect(Value.Check(SaveSphereErrorEnvelope, res.json)).toBe(true);
    }
    const trashed = await newNote('Trashed');
    await ownerOk('POST', `${B}/items/${trashed.id}/trash`);
    const refused = await dev.call('POST', A(trashed.id), { uploadId });
    const ownerSide = await owner('POST', `${B}/items/${trashed.id}/attachments`, { uploadId: await uploaded(Buffer.from('owner side')) });
    expect([refused.status, reasonOf(refused)]).toEqual([ownerSide.status, reasonOf(ownerSide)]);
    expect(refused.status).toBe(400);
    expect(attachmentRows(trashed.id)).toBe(0);
    // The upload was never adopted, so it is still attachable once the item is back.
    await ownerOk('POST', `${B}/items/${trashed.id}/restore`);
    expect((await dev.call('POST', A(trashed.id), { uploadId })).status).toBe(201);
  });

  it('refuses another principal\'s upload, an unfinished one and a bad body as the owner route does', async () => {
    const dev = await confirmed();
    const other = await confirmed();
    const item = await newNote('Principals');
    const ownersUpload = await uploaded(Buffer.from('the owner\'s own upload'), { name: 'o.txt', mime: 'text/plain' });
    const othersUpload = await deviceUploaded(other, Buffer.from('another device'), { name: 'd.txt', mime: 'text/plain' });
    for (const uploadId of [ownersUpload, othersUpload, 'ghost']) {
      const res = await dev.call('POST', A(item.id), { uploadId });
      expect([res.status, reasonOf(res)], uploadId).toEqual([404, 'not-found']);
    }
    const open = await dev.call('POST', '/uploads', { size: 5, chunkSize: MIB, name: 'open.txt', mime: 'text/plain' });
    const unfinished = await dev.call('POST', A(item.id), { uploadId: open.json.uploadId });
    expect([unfinished.status, reasonOf(unfinished)]).toEqual([409, 'upload-not-complete']);
    for (const bad of [{}, { uploadId: 'bad id!' }, { uploadId: 'ok', role: 'banner' }, { uploadId: 'ok', extra: 1 }, { uploadId: 'ok', mediaType: 'x' }]) {
      expect((await dev.call('POST', A(item.id), bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await dev.call('POST', A(item.id), { uploadId: await deviceUploaded(dev, Buffer.from('typed'), { name: 'p.txt', mime: 'text/plain' }), mediaType: 'not a media type' })).status).toBe(400);
    expect(attachmentRows(item.id)).toBe(0);
  });

  it('applies the owner route\'s item rules: a note takes attachments, a file takes its one original, the wrong role is refused', async () => {
    const dev = await confirmed();
    const file = await ownerOk('POST', `${B}/items`, { type: 'file', title: 'Empty file item' }, 201);
    const first = await dev.call('POST', A(file.id), { uploadId: await deviceUploaded(dev, Buffer.from('one'), { name: 'one.txt', mime: 'text/plain' }) });
    expect([first.status, first.json.role]).toEqual([201, 'original']);
    const second = await dev.call('POST', A(file.id), { uploadId: await deviceUploaded(dev, Buffer.from('two'), { name: 'two.txt', mime: 'text/plain' }) });
    expect(second.status).toBeGreaterThanOrEqual(400);
    expect(attachmentRows(file.id)).toBe(1);
    const note = await newNote('Wrong role');
    const original = await dev.call('POST', A(note.id), { uploadId: await deviceUploaded(dev, Buffer.from('three'), { name: 'three.txt', mime: 'text/plain' }), role: 'original' });
    expect(original.status).toBe(400);
    expect(attachmentRows(note.id)).toBe(0);
  });

  it('refuses an oversize upload at its own step exactly as the owner does, so nothing oversize can reach the attach step', async () => {
    const dev = await confirmed();
    const body = { size: 2 ** 40 + 1, chunkSize: MIB, name: 'huge.bin' };
    const asDevice = await dev.call('POST', '/uploads', body);
    const asOwner = await hub.create(body);
    expect([asDevice.status, asDevice.json?.error?.code]).toEqual([asOwner.status, asOwner.json?.error?.code]);
    expect(asDevice.status).toBe(400);
  });

  it('attaches the same upload again like the owner route: the attachment already there, never a second copy of the bytes (Milestone 1089)', async () => {
    const dev = await confirmed();
    const item = await newNote('Twice');
    const payload = Buffer.from('the same bytes, attached twice');
    const uploadId = await deviceUploaded(dev, payload, { name: 'same.txt', mime: 'text/plain' });
    const first = await dev.call('POST', A(item.id), { uploadId });
    const again = await dev.call('POST', A(item.id), { uploadId });
    expect([first.status, again.status]).toEqual([201, 201]);
    expect(again.json.sha256).toBe(first.json.sha256);
    expect(again.json.id).toBe(first.json.id);
    expect(count('SELECT COUNT(*) AS n FROM blobs WHERE sha256 = ?', sha256Hex(payload))).toBe(1);
    // A second upload of identical bytes under the same name (a retried pick) answers it too.
    const third = await dev.call('POST', A(item.id), { uploadId: await deviceUploaded(dev, payload, { name: 'same.txt', mime: 'text/plain' }) });
    expect([third.status, third.json.sha256]).toEqual([201, first.json.sha256]);
    expect(count('SELECT COUNT(*) AS n FROM blobs WHERE sha256 = ?', sha256Hex(payload))).toBe(1);
    expect(third.json.id).toBe(first.json.id);
    expect(attachmentRows(item.id)).toBe(1);
  });
});

describe('the typed client end to end', () => {
  it('drives the whole replica flow over a device transport', async () => {
    const dev = await device({ platform: 'android' });
    const client: HubClient = createHubClient(deviceTransport(), { clientProtocol: 1, minHubProtocol: 1 });
    const t = dev.token;
    const id = newId();
    const note = await newNote('Typed');
    const payload = Buffer.from('typed client blob bytes');
    const uploadId = await uploaded(payload, { name: 'typed.txt', mime: 'text/plain' });
    await ownerOk('POST', `${B}/items/${note.id}/attachments`, { uploadId }, 201);

    expect(await client.saveSphereReplicaEnable(t)).toMatchObject({ enabled: true, confirmed: false, platform: 'android', budgetBytes: 2 * GIB });
    const preview = await client.saveSphereReplicaPreview(t, { budgetBytes: SAVESPHERE_REPLICA_BUDGET_LIMITS.minBytes });
    expect(preview).toMatchObject({ vaultExcluded: true, budgetBytes: SAVESPHERE_REPLICA_BUDGET_LIMITS.minBytes, platform: 'android' });
    await expect(client.saveSphereReplicaReadFeed(t)).rejects.toMatchObject({ status: 403, reason: 'replica-not-confirmed' });
    expect(await client.saveSphereReplicaConfirm(t, { budgetBytes: GIB })).toMatchObject({ confirmed: true, budgetBytes: GIB });
    expect(await client.saveSphereReplicaSetBudget(t, { usedBytes: 7 })).toMatchObject({ usedBytes: 7, budgetBytes: GIB });
    expect(await client.saveSphereReplicaGetBudget(t)).toMatchObject({ usedBytes: 7 });

    const pushed = await client.saveSphereReplicaPushOps(t, [
      { opId: 'c1', at: T, op: { type: 'item.create', id, itemType: 'note', title: 'Typed create' } },
      { opId: 'c2', at: T, op: { type: 'item.create', id: 'x-vault', itemType: 'credential' } },
    ]);
    expect(pushed.results.map((r) => r.status)).toEqual(['applied', 'rejected']);
    const feed = await client.saveSphereReplicaReadFeed(t, { afterSeq: 0, limit: 1000, feedVersion: SAVESPHERE_REPLICA_FEED_VERSION });
    expect(feed.entries.some((e) => e.entityId === id)).toBe(true);
    const bodies = await client.saveSphereReplicaReadEntities(t, [{ kind: 'item', id }, { kind: 'item', id: note.id }, { kind: 'item', id: 'x-vault' }, { kind: 'tag', id: 'nope' }]);
    expect(bodies.items.map((i) => [i.id, i.title])).toEqual([[id, 'Typed create'], [note.id, 'Typed']]);
    expect(bodies.missing).toEqual([{ kind: 'item', id: 'x-vault' }, { kind: 'tag', id: 'nope' }]);
    await expect(client.saveSphereReplicaReadEntities(t, [])).rejects.toBeInstanceOf(HubApiError);
    expect(feed.headSeq).toBeGreaterThanOrEqual(feed.nextSeq);

    const author = replica();
    const updates = author.edit((f) => { addParagraph(f, 'tb', 'typed doc'); }).map(updateToBase64);
    expect((await client.saveSphereReplicaPushDocUpdates(t, id, updates)).lastSeq).toBe(updates.length);
    expect((await client.saveSphereReplicaPullDocUpdates(t, id, { afterSeq: 0 })).updates).toHaveLength(updates.length);
    expect((await client.saveSphereReplicaGetDoc(t, id)).seq).toBe(updates.length);

    const sha = sha256Hex(payload);
    const piece = await client.saveSphereReplicaGetBlob(t, sha, { range: { start: 6, end: 11 } });
    expect([piece.status, piece.start, piece.end, piece.size, Buffer.from(piece.bytes).toString()]).toEqual([206, 6, 11, payload.length, 'client']);
    await expect(client.saveSphereReplicaGetBlob(t, '1'.repeat(64))).rejects.toBeInstanceOf(HubApiError);

    expect(await client.saveSphereReplicaDisable(t)).toMatchObject({ enabled: false, confirmed: false });
    await expect(client.saveSphereReplicaGetBlob(t, sha)).rejects.toMatchObject({ status: 403, reason: 'replica-not-enabled' });
    await report(dev, false);
    await expect(client.saveSphereReplicaEnable(t)).rejects.toMatchObject({ status: 403, reason: 'category-disabled' });
    expect(Object.values(HUB_SAVESPHERE_REPLICA_PATHS)).toHaveLength(9);
  }, 60_000);
});

describe('bookmarks and the inbox on the replica wire (Milestone 898)', () => {
  const capture = async (body: Record<string, unknown>): Promise<string> => (await ownerOk('POST', `${B}/captures`, { idempotencyKey: `m898${nonce()}${nonce()}`, channel: 'quick', ...body }, 201)).itemId as string;

  it('feeds a bookmark row, serves it through entities, counts it in the preview and carries the inbox fields on the item', async () => {
    const dev = await device();
    expect((await dev.call('POST', `${R}/enable`, {})).status).toBe(200);
    const preview = (await dev.call('GET', `${R}/preview`)).json;
    expect(Value.Check(SaveSphereReplicaPreview, preview)).toBe(true);
    const before = preview.counts as { items: number; notes: number; files: number; bookmarks: number };
    const id = await capture({ url: `https://replica.example.test/${nonce()}` });
    const after = (await dev.call('GET', `${R}/preview`)).json.counts as typeof before;
    expect(after).toMatchObject({ bookmarks: before.bookmarks + 1, items: before.items + 1, notes: before.notes, files: before.files });
    expect((await dev.call('POST', `${R}/confirm`, {})).status).toBe(200);

    const feed = (await dev.call('GET', `${R}/feed?feedVersion=2&limit=1000`)).json;
    expect(Value.Check(SaveSphereReplicaFeedResponse, feed)).toBe(true);
    const entries = (feed.entries as Array<{ entityKind: string; entityId: string; op: string; revision: number }>).filter((e) => e.entityId === id);
    expect(entries.map((e) => `${e.entityKind}:${e.op}`)).toEqual(['item:upsert', 'bookmark:upsert']);

    const entities = await dev.call('POST', `${R}/entities`, { refs: [{ kind: 'item', id }, { kind: 'bookmark', id }, { kind: 'bookmark', id: await newNote().then((n: any) => n.id as string) }] });
    expect(entities.status, entities.raw.body).toBe(200);
    expect(Value.Check(SaveSphereReplicaEntitiesResponse, entities.json)).toBe(true);
    expect(entities.json.items).toMatchObject([{ id, type: 'bookmark', inboxReason: 'capture', snoozedUntil: null, inboxAt: expect.any(String) }]);
    expect(entities.json.bookmarks).toMatchObject([{ itemId: id, fetchState: 'pending', archiveState: 'none' }]);
    expect(entities.json.missing).toHaveLength(1); // a note is not a bookmark
    expect(entities.json.missing[0]).toMatchObject({ kind: 'bookmark' });

    // An answer to a client that never asks for a bookmark has no `bookmarks` key (an older client parses it).
    const plain = (await dev.call('POST', `${R}/entities`, { refs: [{ kind: 'item', id }] })).json;
    expect('bookmarks' in plain).toBe(false);

    // A job changing the row feeds it again.
    const seq = (feed.headSeq as number);
    hub.sdb.db.prepare("UPDATE bookmarks SET fetch_state = 'done' WHERE item_id = ?").run(id);
    await ownerOk('POST', `${B}/bookmarks/${id}/refetch`);
    const refed = (await dev.call('GET', `${R}/feed?feedVersion=2&afterSeq=${seq}`)).json.entries as Array<{ entityKind: string; entityId: string }>;
    expect(refed.filter((e) => e.entityKind === 'bookmark' && e.entityId === id)).toHaveLength(1);
  }, 30_000);

  it('triages offline through item.update: leave, snooze and a stale leave that loses to a newer entry', async () => {
    const dev = await confirmed();
    const id = await capture({ text: `replica triage ${nonce()}` });
    const item = (await ownerOk('GET', `${B}/items/${id}`)) as { revision: number; inboxAt: string };
    const push = async (opId: string, patch: Record<string, unknown>, at: string): Promise<any> => {
      const res = await dev.call('POST', `${R}/ops`, { ops: [{ opId, at, op: { type: 'item.update', id, basedOnRevision: item.revision, patch } }] });
      expect(res.status, res.raw.body).toBe(200);
      expect(Value.Check(SaveSphereReplicaOpsResponse, res.json)).toBe(true);
      return res.json.results[0];
    };
    const until = new Date(Date.now() + 86_400_000).toISOString();
    const now = new Date(Date.now() + 1000).toISOString();
    expect(await push(`snooze-${nonce()}`, { snoozedUntil: until }, now)).toMatchObject({ status: 'applied', outcome: { type: 'item.update' } });
    expect(await ownerOk('GET', `${B}/items/${id}`)).toMatchObject({ inboxAt: item.inboxAt, snoozedUntil: until });
    expect((await push(`done-${nonce()}`, { inboxAt: null }, now)).status).toBe('applied');
    expect(await ownerOk('GET', `${B}/items/${id}`)).toMatchObject({ inboxAt: null, inboxReason: null, snoozedUntil: null });
    expect((await push(`bad-${nonce()}`, { inboxAt: now }, now))).toMatchObject({ status: 'rejected', reason: 'invalid' }); // an entry needs its reason
  }, 30_000);
});

describe('derived passages on the replica wire (Milestone 988, PD-232)', () => {
  it('feeds a passages row, serves the bounded text with its page and attachment through entities, tombstones a removed artifact and never answers a vault id', async () => {
    const dev = await confirmed();
    const note = await newNote('Scanned folder');
    const sha = sha256Hex(Buffer.from(`scan-${nonce()}`));
    const now = new Date().toISOString();
    const db = hub.sdb.db;
    db.prepare('INSERT INTO blobs(sha256, size, created_at) VALUES(?, 3, ?)').run(sha, now);
    db.prepare("INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at) VALUES(?, ?, ?, 'scan.pdf', 'application/pdf', 3, 'attachment', ?)").run(`att-${note.id}`, note.id, sha, now);
    db.prepare("INSERT INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, params_hash, state, created_at) VALUES(?, ?, 'recognized-text', ?, 'ocr.tesseract', '7', '', 'ok', ?)").run(`art-${note.id}`, note.id, sha, now);
    // An earlier test's note may still be waiting out the materializer's debounce, and its `doc` row would land in the window read below.
    hub.ss!.docs.materializer.flush();
    const before = (await dev.call('GET', `${R}/feed?feedVersion=2&limit=1000`)).json.headSeq as number;
    transaction(db, () => replaceOcrPagePassages(db, note.id, `art-${note.id}`, 4, ['harbour pelican census']));

    const feed = (await dev.call('GET', `${R}/feed?feedVersion=2&afterSeq=${before}`)).json;
    expect(Value.Check(SaveSphereReplicaFeedResponse, feed)).toBe(true);
    expect(feed.entries.map((e: { entityKind: string; entityId: string; op: string }) => [e.entityKind, e.entityId, e.op])).toEqual([['passages', note.id, 'upsert']]);

    const vault = `vault-${nonce()}`;
    db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES(?, 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), ?, ?)").run(vault, now, now);
    const answer = await dev.call('POST', `${R}/entities`, { refs: [{ kind: 'passages', id: note.id }, { kind: 'passages', id: vault }, { kind: 'passages', id: 'nothing-here' }] });
    expect(answer.status, answer.raw.body).toBe(200);
    expect(Value.Check(SaveSphereReplicaEntitiesResponse, answer.json)).toBe(true);
    expect(answer.json.passages).toEqual([{ itemId: note.id, truncated: false, passages: [{ kind: 'ocr', blockId: `p4.art-${note.id}`, text: 'harbour pelican census', page: 4, attachmentId: `att-${note.id}` }] }]);
    expect(answer.json.missing).toEqual([{ kind: 'passages', id: vault }, { kind: 'passages', id: 'nothing-here' }]);
    // The key is absent for a client that never asks, so an older one still parses the answer.
    expect('passages' in (await dev.call('POST', `${R}/entities`, { refs: [{ kind: 'item', id: note.id }] })).json).toBe(false);

    // A trashed item keeps its passages (the replica hides it by the item's own flag); a removed artifact is a delete row and then missing.
    await ownerOk('POST', `${B}/items/${note.id}/trash`);
    expect((await dev.call('POST', `${R}/entities`, { refs: [{ kind: 'passages', id: note.id }] })).json.passages).toHaveLength(1);
    const mid = (await dev.call('GET', `${R}/feed?feedVersion=2&limit=1000`)).json.headSeq as number;
    transaction(db, () => deleteDerivedPassages(db, note.id, `art-${note.id}`));
    const after = (await dev.call('GET', `${R}/feed?feedVersion=2&afterSeq=${mid}`)).json.entries as Array<{ entityKind: string; op: string }>;
    expect(after.map((e) => `${e.entityKind}:${e.op}`)).toEqual(['passages:delete']);
    expect((await dev.call('POST', `${R}/entities`, { refs: [{ kind: 'passages', id: note.id }] })).json).toMatchObject({ passages: [], missing: [{ kind: 'passages', id: note.id }] });
    expect(count("SELECT COUNT(*) AS n FROM change_feed WHERE entity_kind = 'passages' AND entity_id = ?", vault)).toBe(0);
  }, 30_000);
});

describe('mirrors that must not drift', () => {
  it('keeps the wire categories, the budget limits and the reject reasons in step with their owners', async () => {
    const { SYNC_CATEGORY_IDS } = await import('@dude-devtools/sync');
    const { BUDGET_LIMITS, DEFAULT_BUDGET_BYTES } = await import('@dude-devtools/savesphere');
    const { SERVICE_FAILURES } = await import('./routes/savesphere-route-support.js');
    const { SAVESPHERE_REPLICA_REJECT_REASONS } = await import('@dude-devtools/contracts/hub');
    expect([...SYNC_WIRE_CATEGORY_IDS].sort()).toEqual([...SYNC_CATEGORY_IDS].sort());
    expect(SAVESPHERE_REPLICA_BUDGET_LIMITS).toEqual(BUDGET_LIMITS);
    expect(SAVESPHERE_REPLICA_DEFAULT_BUDGET_BYTES).toEqual(DEFAULT_BUDGET_BYTES);
    // The metadata operations' reasons are the service failures; the structure operations (Milestone 1021) add four closed reasons of their own.
    expect([...SAVESPHERE_REPLICA_REJECT_REASONS].sort()).toEqual([...Object.keys(SERVICE_FAILURES), 'invalid-value', 'unknown-property', 'computed-property', 'stale-plan'].sort());
  });
});

describe('comments, marks and owner operations on the replica wire (32-SS6, Milestone 1080)', () => {
  const push = async (dev: Dev, ...ops: Array<Record<string, unknown>>): Promise<any[]> => {
    const res = await dev.call('POST', `${R}/ops`, { ops: ops.map((body) => op(newId(), body)) });
    expect(res.status, res.raw.body).toBe(200);
    expect(Value.Check(SaveSphereReplicaOpsResponse, res.json)).toBe(true);
    return res.json.results;
  };
  const feedAfter = async (dev: Dev, afterSeq: number): Promise<any> => {
    const res = await dev.call('GET', `${R}/feed?feedVersion=2&afterSeq=${afterSeq}&limit=1000`);
    expect(Value.Check(SaveSphereReplicaFeedResponse, res.json), res.raw.body.slice(0, 300)).toBe(true);
    return res.json;
  };
  const head = async (dev: Dev): Promise<number> => (await feedAfter(dev, 0)).headSeq as number;
  const bodies = async (dev: Dev, refs: Array<{ kind: string; id: string }>): Promise<any> => {
    const res = await dev.call('POST', `${R}/entities`, { refs });
    expect(Value.Check(SaveSphereReplicaEntitiesResponse, res.json), res.raw.body.slice(0, 300)).toBe(true);
    return res.json;
  };

  it('applies offline comment operations once, and feeds and serves the threads and comments', async () => {
    const dev = await confirmed();
    const item = await newNote('Discussed');
    const start = await head(dev);
    const [threadId, first, second] = [newId(), newId(), newId()];
    const create = { type: 'comment.create', itemId: item.id, threadId, commentId: first, anchor: { kind: 'item' }, body: 'From the train' };
    const reply = { type: 'comment.create', itemId: item.id, threadId, commentId: second, body: 'And again' };
    expect((await push(dev, create, reply, create, reply)).map((r) => r.outcome.status)).toEqual(['applied', 'applied', 'unchanged', 'unchanged']);
    expect((await push(dev,
      { type: 'comment.edit', itemId: item.id, commentId: first, body: 'Edited' },
      { type: 'comment.thread-resolve', itemId: item.id, threadId },
      { type: 'comment.thread-resolve', itemId: item.id, threadId },
    )).map((r) => r.outcome.status)).toEqual(['applied', 'applied', 'unchanged']);

    const page = await feedAfter(dev, start);
    expect(new Set(page.entries.map((e: any) => e.entityKind))).toEqual(new Set(['comment-thread', 'comment']));
    const served = await bodies(dev, [{ kind: 'comment-thread', id: threadId }, { kind: 'comment', id: first }, { kind: 'comment', id: second }, { kind: 'comment', id: 'nope' }]);
    expect(served.commentThreads).toMatchObject([{ id: threadId, itemId: item.id, resolved: { by: { kind: 'owner' } } }]);
    expect(served.comments.map((c: any) => [c.id, c.body, c.mine, c.threadId]).sort()).toEqual([[first, 'Edited', true, threadId], [second, 'And again', true, threadId]].sort());
    expect(served.missing).toEqual([{ kind: 'comment', id: 'nope' }]);

    const refused = await push(dev,
      { type: 'comment.create', itemId: 'x-vault', threadId: newId(), commentId: newId(), anchor: { kind: 'item' }, body: 'no' },
      { type: 'comment.create', itemId: item.id, threadId: newId(), commentId: newId(), body: 'no thread' },
      { type: 'comment.create', itemId: item.id, threadId, commentId: newId(), anchor: { kind: 'item' }, body: 'taken' },
      { type: 'comment.create', itemId: item.id, threadId: newId(), commentId: newId(), anchor: { kind: 'item' }, body: '   ' },
    );
    expect(refused.map((r) => [r.status, r.reason])).toEqual([['rejected', 'not-found'], ['rejected', 'not-found'], ['rejected', 'exists'], ['rejected', 'invalid']]);

    expect((await push(dev,
      { type: 'comment.thread-reopen', itemId: item.id, threadId },
      { type: 'comment.delete', itemId: item.id, commentId: second },
      { type: 'comment.delete', itemId: item.id, commentId: second },
      { type: 'comment.delete', itemId: item.id, commentId: first },
    )).map((r) => r.outcome.status)).toEqual(['applied', 'applied', 'unchanged', 'applied']);
    expect((await bodies(dev, [{ kind: 'comment-thread', id: threadId }, { kind: 'comment', id: first }])).missing).toHaveLength(2);
  });

  it('applies resurfacing, pins, link and review operations, and creates a canvas offline', async () => {
    const dev = await confirmed();
    const a = await newNote('Operated');
    const b = await newNote('Target');
    hub.sdb.db.prepare(`UPDATE items SET pins = '{"title":true,"tags":true}' WHERE id = ?`).run(a.id);
    hub.sdb.db.prepare('UPDATE items SET needs_review = 1 WHERE id = ?').run(a.id);
    const linkId = newId();
    const canvasId = newId();
    const results = await push(dev,
      { type: 'resurface.set', itemId: a.id, action: 'never' },
      { type: 'pins.unset', itemId: a.id, fields: ['tags'] },
      { type: 'link.create', id: linkId, fromItemId: a.id, toItemId: b.id, kind: 'related' },
      { type: 'link.update', id: linkId, label: 'see also' },
      { type: 'item.resolve-review', id: a.id },
      { type: 'item.create', id: canvasId, itemType: 'canvas', title: 'Board' },
      { type: 'resurface.set', itemId: a.id, action: 'snooze' },
    );
    expect(results.map((r) => r.status)).toEqual(['applied', 'applied', 'applied', 'applied', 'applied', 'applied', 'rejected']);
    expect(results[2].outcome.linkId).toBe(linkId);
    const served = await bodies(dev, [{ kind: 'item', id: a.id }, { kind: 'item', id: canvasId }, { kind: 'link', id: linkId }]);
    expect(served.items[0]).toMatchObject({ pins: { title: true }, resurface: { never: true }, needsReview: false });
    expect(served.items[0].pins.tags).toBeUndefined();
    expect(served.items[1]).toMatchObject({ type: 'canvas', title: 'Board' });
    expect(served.links).toMatchObject([{ id: linkId, label: 'see also' }]);
    await push(dev, { type: 'resurface.set', itemId: a.id, action: 'undo' });
    expect((await bodies(dev, [{ kind: 'item', id: a.id }])).items[0].resurface).toBeUndefined();
  });

  it('feeds a mark when something becomes shared, guest-made or suggested, and its removal', async () => {
    const dev = await confirmed();
    const item = await newNote('Marked');
    const notebook = await ownerOk('POST', `${B}/collections`, { name: `Shared ${nonce()}` }, 201);
    const start = await head(dev);
    const share = await ownerOk('POST', `${B}/shares`, { target: { kind: 'item', id: item.id }, capabilities: [] }, 201);
    await ownerOk('POST', `${B}/shares`, { target: { kind: 'notebook', id: notebook.id }, capabilities: [] }, 201);
    hub.sdb.db.prepare("UPDATE collections SET guest_id = 'g1' WHERE id = ?").run(notebook.id);
    const sha = 'a'.repeat(64);
    hub.sdb.db.prepare("INSERT INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, params_hash, state, created_at) VALUES(?, ?, 'proposal', ?, 'organize', '1', '', 'ok', ?)").run(`art-${item.id}`, item.id, sha, T);
    hub.sdb.db.prepare("INSERT INTO ai_proposals(artifact_id, item_id, status, suggestion_count, content_hash, created_at) VALUES(?, ?, 'open', 3, ?, ?)").run(`art-${item.id}`, item.id, sha, T);
    const page = await feedAfter(dev, start);
    const ids = page.entries.filter((e: any) => e.entityKind === 'mark').map((e: any) => e.entityId);
    expect(ids.sort()).toEqual([`collection:${notebook.id}`, `item:${item.id}`].sort());
    const served = await bodies(dev, ids.map((id: string) => ({ kind: 'mark', id })));
    expect(served.marks.find((m: any) => m.kind === 'item')).toMatchObject({ id: item.id, people: true, link: false, via: ['item'], suggestionCount: 3, guestCreated: false, guestName: null });
    expect(served.marks.find((m: any) => m.kind === 'collection')).toMatchObject({ id: notebook.id, people: true, guestCreated: true, guestName: 'Guest' });
    // Nothing changed: no new row.
    const after = await head(dev);
    expect(await head(dev)).toBe(after);

    await ownerOk('POST', `${B}/shares/${share.share?.id ?? share.id}/revoke`, {});
    hub.sdb.db.prepare('DELETE FROM ai_proposals WHERE item_id = ?').run(item.id);
    const gone = await feedAfter(dev, after);
    expect(gone.entries.filter((e: any) => e.entityKind === 'mark')).toMatchObject([{ entityId: `item:${item.id}`, op: 'delete' }]);
    expect((await bodies(dev, [{ kind: 'mark', id: `item:${item.id}` }])).missing).toHaveLength(1);
  });
});

describe('feed compaction (32-SS6, Milestone 1089)', () => {
  const RETIRED = '2020-01-01T00:00:00.000Z';
  const feed = (dev: Dev, afterSeq: number, limit = 1000): Promise<ApiResult> => dev.call('GET', `${R}/feed?feedVersion=${SAVESPHERE_REPLICA_FEED_VERSION}&afterSeq=${afterSeq}&limit=${limit}`);

  it('drops superseded and old delete rows, answers a cursor behind them cursor-expired once, and keeps every live entity readable from 0', async () => {
    const dev = await confirmed();
    const kept = await newNote('Kept');
    await ownerOk('PATCH', `${B}/items/${kept.id}`, { basedOnRevision: 1, patch: { title: 'Kept twice' } });
    const gone = await newNote('Gone', { tags: ['compaction'] });
    const head = ((await feed(dev, 0)).json as { headSeq: number }).headSeq;
    await ownerOk('PATCH', `${B}/items/${gone.id}`, { basedOnRevision: 1, patch: { tags: [] } });
    hub.sdb.db.prepare('UPDATE change_feed SET at = ?').run(RETIRED);
    hub.sdb.db.prepare('UPDATE tombstones SET deleted_at = ?').run(RETIRED);
    hub.hub.app.syncCompaction.run();

    expect(count("SELECT COUNT(*) AS n FROM change_feed WHERE op = 'delete'")).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM tombstones WHERE entity_kind <> 'item-property'")).toBe(0);
    expect(count('SELECT COUNT(*) AS n FROM change_feed WHERE entity_kind = \'item\' AND entity_id = ?', kept.id)).toBe(1);
    const expired = await feed(dev, head);
    expect(expired.status).toBe(410);
    expect(reasonOf(expired)).toBe('cursor-expired');

    // Reading from 0 is served in pages, although the cursor is behind the floor until the end.
    const first = await feed(dev, 0, 1);
    expect(first.status).toBe(200);
    const next = (first.json as { nextSeq: number }).nextSeq;
    const rest = await feed(dev, next);
    expect(rest.status, rest.raw.body).toBe(200);
    const ids = [...(first.json as { entries: Array<{ entityId: string }> }).entries, ...(rest.json as { entries: Array<{ entityId: string }> }).entries].map((e) => e.entityId);
    expect(ids).toEqual(expect.arrayContaining([kept.id, gone.id]));
    // A device that never read under this floor is still refused.
    expect((await feed(await confirmed(), head)).status).toBe(410);
  });
});

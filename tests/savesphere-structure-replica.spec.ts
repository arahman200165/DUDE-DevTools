// 32-SS5, Milestone 1007: structure entities reach a replica through the feed. One Android replica (the real mobile replica over a real SQLite file, the real sync engine and the real typed
// `@dude-devtools/api-client` through `createMobileReplicaHubPort`) against ONE real in-process Hub (the Hub's own test harness over a real savesphere.db): the owner defines a type and properties and
// writes values through the owner routes, the replica syncs the feed, then reads the entity bodies (`itemTypes`, `propertyDefs`, `itemProperties`) from `POST /replica/entities`. A clear and a
// purge reach it as `delete` rows. Run by `npm run test:electron` (vitest.electron.config.mts includes tests/savesphere-*.spec.ts). Pure Node: no device, no network beyond loopback.
import { DatabaseSync } from 'node:sqlite';
import https from 'node:https';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHubClient } from '@dude-devtools/api-client';
import type { HubClient, HubRequest, HubResponse, HubTransport } from '@dude-devtools/api-client';
import { SYNC_WIRE_CATEGORY_IDS, wireCategoryFlags } from '@dude-devtools/contracts/hub';
import { createUuidv7Generator } from '@dude-devtools/savesphere';
import { deviceToken, enrolled, newDevice } from '../apps/hub/src/server/device-test-helpers.js';
import { TRASH_RETENTION_MS } from '../apps/hub/src/savesphere/items-service.js';
import { MIB, startUploadHub } from '../apps/hub/src/server/uploads-test-helpers.js';
import type { UploadHub } from '../apps/hub/src/server/uploads-test-helpers.js';
import type { ApiResult } from '../apps/hub/src/server/auth-test-helpers.js';
import { migrateMobileDatabase } from '../apps/mobile/src/storage/migrations.js';
import type { SqlConnection, SqlDatabase, SqlValue } from '../apps/mobile/src/storage/sql.js';
import { createMobileReplicaHubPort } from '../apps/mobile/src/savesphere/hub-port.js';
import { createMobileReplica } from '../apps/mobile/src/savesphere/replica.js';
import type { MobileReplica } from '../apps/mobile/src/savesphere/replica.js';
import { createMobileReplicaEngine } from '../apps/mobile/src/savesphere/sync-engine.js';
import type { MobileReplicaEngine, ReplicaEngineFiles } from '../apps/mobile/src/savesphere/sync-engine.js';

const B = '/savesphere';
const BUDGET = 512 * MIB;
const OPTIONS = { options: [{ id: 'todo', name: 'To do', color: null }, { id: 'done', name: 'Done', color: null }] };

class NodeSql implements SqlDatabase {
  readonly db: DatabaseSync;
  private queue = Promise.resolve();
  constructor(file: string) { this.db = new DatabaseSync(file); }
  async exec(sql: string): Promise<void> { this.db.exec(sql); }
  async run(sql: string, ...values: SqlValue[]): Promise<void> { this.db.prepare(sql).run(...values); }
  async all<T>(sql: string, ...values: SqlValue[]): Promise<T[]> { return this.db.prepare(sql).all(...values) as T[]; }
  async first<T>(sql: string, ...values: SqlValue[]): Promise<T | null> { return (this.db.prepare(sql).get(...values) as T | undefined) ?? null; }
  async exclusive<T>(work: (tx: SqlConnection) => Promise<T>): Promise<T> {
    const previous = this.queue; let release!: () => void; this.queue = new Promise((resolve) => { release = resolve; }); await previous;
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = await work(this); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; } finally { release(); }
  }
  async close(): Promise<void> { this.db.close(); }
}

/** No attachments are involved: the file layer is never asked for a byte. */
const NO_FILES: ReplicaEngineFiles = {
  async delete() { /* nothing */ }, async partialSize() { return 0; }, async append() { throw new Error('no blob expected'); }, async readPartial() { throw new Error('no blob expected'); },
  async commit() { throw new Error('no blob expected'); }, async discardPartial() { /* nothing */ },
};

let hub: UploadHub;
let root = '';
let db: NodeSql;
let replica: MobileReplica;
let engine: MobileReplicaEngine;
let client: HubClient;
let token = '';
let tokenAt = -Infinity;
let sim: ReturnType<typeof newDevice>;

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
          resolve({ status: res.statusCode ?? 0, headers: flat, body: body.length === 0 ? undefined : (JSON.parse(body.toString('utf8')) as unknown) });
        });
      });
      r.on('error', reject);
      r.end(payload);
    }),
  };
}

const freshToken = async (): Promise<string> => {
  if (token === '' || hub.clock.t - tokenAt > 5 * 60_000) { token = (await deviceToken(hub, sim)).token; tokenAt = hub.clock.t; }
  return token;
};
const owner = (method: string, p: string, body?: unknown): Promise<ApiResult> => hub.call(method, p, { cookie: hub.owner.cookie, csrf: hub.owner.csrf, ...(body === undefined ? {} : { body }) });
const ownerOk = async (method: string, p: string, body?: unknown, status = 200): Promise<any> => {
  const res = await owner(method, p, body);
  expect(res.status, `${method} ${p} ${res.raw.body.slice(0, 300)}`).toBe(status);
  return res.json;
};
const sync = async (): Promise<void> => {
  hub.ss!.docs.materializer.flush();
  for (let run = 0; run < 6; run += 1) {
    const status = await engine.syncOnce({ assertActive() { /* foreground */ } });
    if (status.error !== null || status.outcome !== 'ok') throw new Error(`sync ended ${status.outcome}: ${JSON.stringify(status.error)}`);
    if (!status.moreToDo) return;
  }
};

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'dude-structure-replica-'));
  hub = await startUploadHub({ saveSphere: true, rateLimit: { flood: { perMinute: 6_000_000, burst: 1_000_000 }, read: { perMinute: 6_000_000, burst: 1_000_000 } } });
  sim = newDevice();
  await enrolled(hub, hub.owner, sim, { platform: 'android' });
  db = new NodeSql(path.join(root, 'dude-devtools-mobile.db'));
  await migrateMobileDatabase(db);
  client = createHubClient(deviceTransport(), { clientProtocol: 1, minHubProtocol: 1 });
  const newId = createUuidv7Generator(() => Date.now(), () => crypto.getRandomValues(new Uint8Array(10)));
  replica = createMobileReplica({ db, now: () => new Date(hub.clock.t), newId, blobFiles: NO_FILES });
  const port = createMobileReplicaHubPort({ withToken: async (fn) => fn(client, await freshToken()) });
  engine = createMobileReplicaEngine({ replica, hub: port, files: NO_FILES, consent: () => true, now: () => new Date(hub.clock.t), backoff: { minMs: 1000, maxMs: 60_000, rateLimitMinMs: 5000 } });
  const flags = wireCategoryFlags({ ...Object.fromEntries(SYNC_WIRE_CATEGORY_IDS.map((id) => [id, false])), savesphere: true });
  const state = await hub.call('PUT', '/sync/state', { bearer: await freshToken(), noOrigin: true, body: { cursor: 0, pending: 0, quarantined: 0, conflicts: 0, stranded: 0, categories: flags, lastSyncAt: null } });
  expect(state.status, state.raw.body).toBe(200);
  await engine.enable();
  await engine.confirm(BUDGET);
});
afterAll(async () => {
  try { await db?.close(); } catch { /* closed */ }
  await hub?.close();
  try { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* a leftover temp directory is harmless */ }
});

describe('structure entities through the replica feed', () => {
  it('a type, its definitions and a stored value reach the replica; an owner type change and a clear follow; the seeded built-ins are already there', async () => {
    expect((await replica.listItemTypes()).map((t) => t.id)).toEqual(['builtin:note', 'builtin:file', 'builtin:bookmark', 'builtin:canvas', 'builtin:task', 'builtin:journal', 'builtin:flashcard', 'builtin:person', 'builtin:event']);

    const type = await ownerOk('POST', `${B}/types`, { name: 'Project', icon: 'flag', bodyTemplate: '## Goal' }, 201);
    const status = await ownerOk('POST', `${B}/properties`, { typeId: type.id, name: 'Status', kind: 'select', config: OPTIONS }, 201);
    const notes = await ownerOk('POST', `${B}/properties`, { typeId: type.id, name: 'Notes', kind: 'text' }, 201);
    const item = await ownerOk('POST', `${B}/items`, { type: 'note', title: 'Typed note' }, 201);
    hub.ss!.notes.ctx.db.prepare('UPDATE items SET type_id = ? WHERE id = ?').run(type.id, item.id);
    await ownerOk('PATCH', `${B}/items/${item.id}/properties`, { changes: [{ propertyId: status.id, value: 'done', basedOnRevision: 0 }, { propertyId: notes.id, value: 'first', basedOnRevision: 0 }] });
    await sync();

    expect((await replica.listItemTypes()).find((t) => t.id === type.id)).toMatchObject({ name: 'Project', icon: 'flag', baseKind: 'note', builtin: false, bodyTemplate: '## Goal', revision: 1 });
    expect((await replica.listPropertyDefs(type.id)).map((d) => [d.id, d.name, d.kind])).toEqual([[status.id, 'Status', 'select'], [notes.id, 'Notes', 'text']]);
    const stored = await replica.listItemProperties([item.id]);
    expect(stored.map((v) => [v.propertyId, v.value, v.revision]).sort()).toEqual([[status.id, 'done', 1], [notes.id, 'first', 1]].sort());
    expect((await replica.getItem(item.id))!.id).toBe(item.id);

    // A rename, a value change and a clear reach it too (field-level rows, the clear as a delete with its tombstone).
    await ownerOk('PATCH', `${B}/types/${type.id}`, { name: 'Roadmap' });
    await ownerOk('PUT', `${B}/items/${item.id}/properties/${status.id}`, { value: 'todo', basedOnRevision: 1 });
    await ownerOk('PUT', `${B}/items/${item.id}/properties/${notes.id}`, { value: null, basedOnRevision: 1 });
    await sync();
    expect((await replica.listItemTypes()).find((t) => t.id === type.id)).toMatchObject({ name: 'Roadmap', revision: 2 });
    expect((await replica.listItemProperties([item.id])).map((v) => [v.propertyId, v.value, v.revision])).toEqual([[status.id, 'todo', 2]]);

    // A soft-deleted definition arrives with its deletedAt (the replica hides it); the replica never holds a computed value.
    await ownerOk('DELETE', `${B}/properties/${notes.id}`);
    await sync();
    expect((await replica.listPropertyDefs(type.id)).map((d) => d.id)).toEqual([status.id]);
    expect((await replica.listPropertyDefs(type.id, { includeDeleted: true })).find((d) => d.id === notes.id)!.deletedAt).not.toBeNull();
  });

  it('the structure kinds are in the entity contract: the Hub answers them with their own lists, and a vault-like or unknown id is missing', async () => {
    const type = (await ownerOk('GET', `${B}/types`)).types.find((t: any) => t.name === 'Roadmap');
    const res = await client.saveSphereReplicaReadEntities(await freshToken(), [
      { kind: 'item-type', id: type.id }, { kind: 'item-type', id: 'builtin:task' }, { kind: 'property-def', id: '0198f8a0-0000-7000-8000-000000000000' }, { kind: 'item-property', id: 'x:y' },
    ]);
    expect(res.itemTypes!.map((t) => t.id)).toEqual([type.id, 'builtin:task']);
    expect(res.propertyDefs).toEqual([]);
    expect(res.itemProperties).toEqual([]);
    expect(res.views).toBeUndefined();
    expect(res.missing).toEqual([{ kind: 'property-def', id: '0198f8a0-0000-7000-8000-000000000000' }, { kind: 'item-property', id: 'x:y' }]);
    // An older client that asks only for notes entities still gets none of the structure lists.
    const plain = await client.saveSphereReplicaReadEntities(await freshToken(), [{ kind: 'item', id: '0198f8a0-0000-7000-8000-000000000001' }]);
    expect(plain.itemTypes).toBeUndefined();
  });

  it('Milestone 1009: a task item and its built-in property values reach the replica like a note; the builtin definitions are read by their well-known ids', async () => {
    const task = await ownerOk('POST', `${B}/items`, { type: 'task', title: 'Pay rent', typeId: 'builtin:task' }, 201);
    const person = await ownerOk('POST', `${B}/items`, { type: 'person', title: 'Ada' }, 201);
    await ownerOk('PATCH', `${B}/items/${task.id}/properties`, {
      changes: [{ propertyId: 'builtin:task:status', value: 'doing', basedOnRevision: 0 }, { propertyId: 'builtin:task:due', value: '2026-12-20', basedOnRevision: 0 }, { propertyId: 'builtin:task:project', value: [person.id], basedOnRevision: 0 }],
    });
    await sync();
    expect(await replica.getItem(task.id)).toMatchObject({ id: task.id, type: 'task', title: 'Pay rent' });
    expect(await replica.getItem(person.id)).toMatchObject({ type: 'person' });
    const stored = await replica.listItemProperties([task.id]);
    expect(stored.map((v) => [v.propertyId, v.value]).sort()).toEqual([['builtin:task:due', '2026-12-20'], ['builtin:task:project', [person.id]], ['builtin:task:status', 'doing']]);

    // The body (a document) is pulled exactly as a note's: the Hub serves it for the task item, and the seeded definitions come back by id.
    const doc = await hub.call('GET', `/savesphere/replica/items/${task.id}/doc`, { bearer: await freshToken(), noOrigin: true });
    expect(doc.status, doc.raw.body.slice(0, 200)).toBe(200);
    const res = await client.saveSphereReplicaReadEntities(await freshToken(), [
      { kind: 'item', id: task.id }, { kind: 'property-def', id: 'builtin:task:status' }, { kind: 'property-def', id: 'builtin:event:attendees' }, { kind: 'item-property', id: `${task.id}:builtin:task:status` },
    ]);
    expect(res.items.map((i) => [i.id, i.type])).toEqual([[task.id, 'task']]);
    expect(res.propertyDefs!.map((d) => [d.id, d.builtin, d.kind])).toEqual([['builtin:task:status', true, 'select'], ['builtin:event:attendees', true, 'relation']]);
    expect(res.itemProperties!.map((v) => v.value)).toEqual(['doing']);
    // The replica read the built-in definitions because creating the first task announced them (one revision-1 feed row per task definition); it holds them locally now.
    const defs = await replica.listPropertyDefs('builtin:task');
    expect(defs.map((d) => d.id)).toEqual([
      'builtin:task:status', 'builtin:task:due', 'builtin:task:start', 'builtin:task:priority',
      'builtin:task:completed_at', 'builtin:task:parent', 'builtin:task:project', 'builtin:task:recurrence',
    ]);
    expect(defs.every((d) => d.builtin)).toBe(true);

    // An owner edit of a built-in definition IS a feed row, and reaches the replica's read of it.
    await ownerOk('PATCH', `${B}/properties/${encodeURIComponent('builtin:task:due')}`, { name: 'Deadline' });
    await sync();
    const again = await client.saveSphereReplicaReadEntities(await freshToken(), [{ kind: 'property-def', id: 'builtin:task:due' }]);
    expect(again.propertyDefs![0]).toMatchObject({ name: 'Deadline', revision: 2, builtin: true });
  });

  it('a purge of the item removes its values on the replica (field-level tombstones), and the colon-carrying ids pass the reference pattern', async () => {
    const type = (await ownerOk('GET', `${B}/types`)).types.find((t: any) => t.name === 'Roadmap');
    const status = (await ownerOk('GET', `${B}/properties?typeId=${type.id}`)).properties[0];
    const item = await ownerOk('POST', `${B}/items`, { type: 'note', title: 'Doomed' }, 201);
    hub.ss!.notes.ctx.db.prepare('UPDATE items SET type_id = ? WHERE id = ?').run(type.id, item.id);
    await ownerOk('PUT', `${B}/items/${item.id}/properties/${status.id}`, { value: 'done', basedOnRevision: 0 });
    await sync();
    expect((await replica.listItemProperties([item.id])).map((v) => v.value)).toEqual(['done']);
    await ownerOk('POST', `${B}/items/${item.id}/trash`);
    // The permanent purge (the owner route needs step-up and a previewed token, specced in the purge route specs; this is the same service removal): trash expiry marks it, the purge removes it.
    hub.clock.t += TRASH_RETENTION_MS + 60_000;
    hub.ss!.purge.markExpired();
    const plan = hub.ss!.purge.plan({ itemIds: [item.id] });
    await hub.ss!.purge.apply(plan, { kind: 'owner', id: 'owner-1' });
    const tombstones = hub.ss!.notes.ctx.db.prepare("SELECT entity_id FROM tombstones WHERE entity_kind = 'item-property'").all() as Array<{ entity_id: string }>;
    expect(tombstones.map((t) => t.entity_id)).toContain(`${item.id}:${status.id}`);
    await sync();
    expect(await replica.listItemProperties([item.id])).toEqual([]);
    expect(await replica.getItem(item.id)).toBeNull();
  });
});

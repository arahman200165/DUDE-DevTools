import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { Value } from 'typebox/value';
import { HUB_API_PREFIX, HUB_SAVESPHERE_PATHS, HUB_AUDIT_EVENTS, SaveSphereCanvasCreateRequest, SaveSphereItem } from '@dude-devtools/contracts/hub';
import { canvasDocId } from '@dude-devtools/savesphere';
import { CanvasStore } from '@dude-devtools/savesphere-canvas';
import { captureUpdates, updateToBase64 } from '@dude-devtools/savesphere-doc';
import type { ApiResult } from './auth-test-helpers.js';
import { newDevice, enrolled } from './device-test-helpers.js';
import { startUploadHub } from './uploads-test-helpers.js';
import type { UploadHub } from './uploads-test-helpers.js';

/**
 * Canvas creation (32-SS4, Milestone 990, PD-218, PD-233) against the real Hub over a real savesphere.db: the owner route makes a `canvas` item and its empty `canvas` document in one transaction, audits
 * `savesphere.canvas-created` with identifiers and counts only, refuses every other credential, never makes a vault item, and the document it made syncs through the document routes by `docId`.
 */
const B = '/savesphere';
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
const auditRows = (event: string): Array<{ actor_kind: string; detail_json: string }> =>
  hub.hub.hub.db.prepare('SELECT actor_kind, detail_json FROM audit_events WHERE event = ? ORDER BY seq').all(event) as Array<{ actor_kind: string; detail_json: string }>;

describe('POST /savesphere/canvases', () => {
  it('names the route in the contract and the closed audit list', () => {
    expect(HUB_SAVESPHERE_PATHS.canvases).toBe(`${HUB_API_PREFIX}${B}/canvases`);
    expect(HUB_AUDIT_EVENTS).toContain('savesphere.canvas-created');
    expect(Value.Check(SaveSphereCanvasCreateRequest, {})).toBe(true);
    expect(Value.Check(SaveSphereCanvasCreateRequest, { type: 'note' })).toBe(false);
    expect(Value.Check(SaveSphereCanvasCreateRequest, { file: { uploadId: 'u' } })).toBe(false);
  });

  it('creates a canvas item and its empty canvas document, and audits it once with ids and counts only', async () => {
    const notebook = await ownerOk('POST', `${B}/collections`, { name: 'Boards' }, 201);
    const before = auditRows('savesphere.canvas-created').length;
    const created = await owner('POST', `${B}/canvases`, { title: 'Roadmap sketch', tags: ['plan', 'q3'], collectionIds: [notebook.id], pinned: true });
    expect(created.status, created.raw.body).toBe(201);
    expect(Value.Check(SaveSphereItem, created.json)).toBe(true);
    expect(created.json).toMatchObject({ type: 'canvas', title: 'Roadmap sketch', pinned: true, archived: false, tags: ['plan', 'q3'], collectionIds: [notebook.id], revision: 1, trashedAt: null });
    const id = created.json.id as string;

    // the document exists, empty, under its own kind
    expect(hub.sdb.db.prepare('SELECT doc_id, kind, last_seq FROM doc_state WHERE item_id = ?').all(id)).toEqual([{ doc_id: canvasDocId(id), kind: 'canvas', last_seq: 0 }]);
    const doc = await ownerOk('GET', `${B}/items/${id}/doc?docId=${encodeURIComponent(canvasDocId(id))}`);
    expect(doc).toMatchObject({ docId: canvasDocId(id), kind: 'canvas', seq: 0 });
    // it is not a note: the item-keyed alias (the note body) is refused
    expect((await owner('GET', `${B}/items/${id}/doc`)).status).toBeGreaterThanOrEqual(400);

    const rows = auditRows('savesphere.canvas-created');
    expect(rows).toHaveLength(before + 1);
    expect(rows.at(-1)!.actor_kind).toBe('owner');
    expect(JSON.parse(rows.at(-1)!.detail_json)).toEqual({ itemId: id, tags: 2, collections: 1, outboxRef: `canvas.created:${id}` });
    expect(rows.at(-1)!.detail_json).not.toContain('Roadmap');

    // one metadata feed row for the item, and it reads back like any item
    const fetched = await ownerOk('GET', `${B}/items/${id}`);
    expect(fetched).toMatchObject({ id, type: 'canvas', title: 'Roadmap sketch' });
    const feed = await ownerOk('GET', `${B}/feed?afterSeq=0&limit=500`);
    expect((feed.entries as Array<{ entityKind: string; entityId: string }>).filter((e) => e.entityKind === 'item' && e.entityId === id)).toHaveLength(1);
  });

  it('takes no body at all and gives an untitled canvas', async () => {
    const created = await owner('POST', `${B}/canvases`, {});
    expect(created.status, created.raw.body).toBe(201);
    expect(created.json).toMatchObject({ type: 'canvas', title: '', tags: [], collectionIds: [] });
  });

  it('takes a replica-minted id once and refuses a second use of it', async () => {
    const id = '0199abcd-ef01-7123-8abc-0123456789ab';
    const first = await owner('POST', `${B}/canvases`, { id, title: 'Offline board' });
    expect(first.status, first.raw.body).toBe(201);
    expect(first.json.id).toBe(id);
    const again = await owner('POST', `${B}/canvases`, { id });
    expect([again.status, reasonOf(again)]).toEqual([409, 'exists']);
    const bad = await owner('POST', `${B}/canvases`, { id: 'not a uuid v7' });
    expect(bad.status).toBe(400);
  });

  it('refuses a malformed body, a title that is too long and an unknown collection, and writes nothing', async () => {
    const count = (): number => (hub.sdb.db.prepare("SELECT COUNT(*) AS n FROM items WHERE type = 'canvas'").get() as { n: number }).n;
    const before = count();
    const audits = auditRows('savesphere.canvas-created').length;
    for (const body of [{ type: 'canvas' }, { title: 'x'.repeat(301) }, { tags: 'plan' }, { extra: 1 }, { collectionIds: ['x'.repeat(65)] }]) {
      expect((await owner('POST', `${B}/canvases`, body)).status, JSON.stringify(body).slice(0, 60)).toBe(400);
    }
    const unknown = await owner('POST', `${B}/canvases`, { title: 'orphan', collectionIds: ['nope'] });
    expect(unknown.status).toBeGreaterThanOrEqual(400);
    expect(count()).toBe(before);
    expect(auditRows('savesphere.canvas-created')).toHaveLength(audits);
  });

  it('is never a vault item: the item route still refuses the type and the vault types, and the vault list holds none', async () => {
    const asItem = await owner('POST', `${B}/items`, { type: 'canvas' });
    expect([asItem.status, reasonOf(asItem)]).toEqual([400, 'invalid']);
    const asVault = await owner('POST', `${B}/items`, { type: 'credential' });
    expect([asVault.status, reasonOf(asVault)]).toEqual([400, 'vault-type']);
    const created = await ownerOk('POST', `${B}/canvases`, { title: 'plain' }, 201);
    expect(hub.sdb.db.prepare('SELECT COUNT(*) AS n FROM items WHERE id = ? AND type IN (\'secure-note\', \'credential\', \'id-record\')').get(created.id)).toEqual({ n: 0 });
  });

  it('refuses an anonymous caller (401), a device token (403) and a missing CSRF header', async () => {
    expect((await hub.call('POST', `${B}/canvases`, { noOrigin: true, body: {} })).status).toBe(401);
    const sim = newDevice();
    const { token } = await enrolled(hub, hub.owner, sim);
    const dev = await hub.call('POST', `${B}/canvases`, { bearer: token, noOrigin: true, body: {} });
    expect(dev.status).toBe(403);
    const noCsrf = await hub.call('POST', `${B}/canvases`, { cookie: hub.owner.cookie, body: {} });
    expect(noCsrf.status).toBeGreaterThanOrEqual(400);
  });

  it('syncs the canvas document by docId, as a canvas and not as a note', async () => {
    const created = await ownerOk('POST', `${B}/canvases`, { title: 'Synced' }, 201);
    const id = created.id as string;
    const doc = `?docId=${encodeURIComponent(canvasDocId(id))}`;
    const client = new Y.Doc({ gc: true });
    const store = new CanvasStore(client);
    const updates = captureUpdates(client, () => {
      store.add({ id: 'r1', kind: 'shape', transform: [10, 20], w: 80, h: 40, data: { shape: 'rectangle' } });
      store.add({ id: 't1', kind: 'text', transform: [10, 90], w: 120, h: 30, text: 'hello board' });
    });
    const pushed = await ownerOk('POST', `${B}/items/${id}/doc/updates${doc}`, { updates: updates.map((update) => ({ update: updateToBase64(update) })) });
    expect(pushed.results.every((r: { duplicate: boolean }) => !r.duplicate)).toBe(true);
    const pulled = await ownerOk('GET', `${B}/items/${id}/doc/updates${doc}&afterSeq=0`);
    const replica = new Y.Doc({ gc: true });
    for (const u of pulled.updates as Array<{ update: string }>) Y.applyUpdate(replica, new Uint8Array(Buffer.from(u.update, 'base64')));
    const loaded = new CanvasStore(replica);
    expect(loaded.ids().sort()).toEqual(['r1', 't1']);
    expect(loaded.text('t1')).toBe('hello board');
    // a trashed canvas leaves the live list but keeps its document
    await ownerOk('POST', `${B}/items/${id}/trash`);
    expect(hub.sdb.db.prepare('SELECT last_seq FROM doc_state WHERE doc_id = ?').get(canvasDocId(id))).toMatchObject({ last_seq: expect.any(Number) });
  });
});

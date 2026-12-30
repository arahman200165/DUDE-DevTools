import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { HUB_SAVESPHERE_SEARCH_PATH, SAVESPHERE_REPLICA_ENTITY_KINDS, SAVESPHERE_REPLICA_FEED_VERSION, SYNC_WIRE_CATEGORY_IDS, wireCategoryFlags } from '@dude-devtools/contracts/hub';
import { HUB_SNAPSHOT_SPEC, SAVESPHERE_SNAPSHOT_SPEC, createScrubbedSnapshotFile } from '../backup/snapshot.js';
import { V, asBearer, asOwner, auditRows, mintVaultToken, startVaultHub, vaultDevice } from './savesphere-vault-test-helpers.js';
import type { UploadHub } from './uploads-test-helpers.js';

/**
 * The vault never leaks (32-SS2, Milestone 883, PD-156, PD-175, PD-176): after a vault holds items whose titles and fields carry a marker, the marker is absent from
 * every ordinary route (items, search, feed, collections, tags, history, documents), the replica routes of a confirmed device, the document socket, `change_feed`, the
 * audit rows (`dude-devtools.db` and the `savesphere.db` outbox), the raw bytes of both databases, and a plaintext backup snapshot. A positive control (an ordinary note's title
 * IS found everywhere the marker must not be) proves each probe can see what it looks for.
 */
const MARK = `leakmarker${randomBytes(6).toString('hex')}`;
const CONTROL = `controlnote${randomBytes(6).toString('hex')}`;
const S = '/savesphere';
const R = '/savesphere/replica';

let hub: UploadHub;
let recoveryKey: string;
let vaultIds: string[];
let ordinaryId: string;
let deviceToken: string;
let work: string;

beforeAll(async () => {
  hub = await startVaultHub();
  work = mkdtempSync(path.join(os.tmpdir(), 'ss-vault-leak-'));
  const feedBefore = (hub.sdb.db.prepare('SELECT COUNT(*) AS n FROM change_feed').get() as { n: number }).n;
  const ordinary = await asOwner(hub, 'POST', `${S}/items`, { type: 'note', title: CONTROL });
  expect(ordinary.status, ordinary.raw.body).toBe(201);
  ordinaryId = ordinary.json.id as string;

  const make = await asOwner(hub, 'POST', `${V}/create`, {});
  recoveryKey = make.json.recoveryKey as string;
  const bank = await asOwner(hub, 'POST', `${V}/items`, { type: 'credential', title: `${MARK} bank`, fields: { username: `${MARK}-user`, password: `${MARK}-password`, url: `https://${MARK}.example`, notes: `${MARK}-notes` } });
  const note = await asOwner(hub, 'POST', `${V}/items`, { type: 'secure-note', title: `${MARK} note`, fields: { body: `${MARK} body text` } });
  const passport = await asOwner(hub, 'POST', `${V}/items`, { type: 'id-record', title: `${MARK} passport`, fields: { number: `${MARK}-number`, holder: MARK } });
  expect([bank.status, note.status, passport.status]).toEqual([201, 201, 201]);
  vaultIds = [bank.json.id, note.json.id, passport.json.id] as string[];
  await asOwner(hub, 'PATCH', `${V}/items/${vaultIds[0]}`, { fields: { password: `${MARK}-password-two` } });
  await asOwner(hub, 'POST', `${V}/items/${vaultIds[1]}/trash`, {});
  await asOwner(hub, 'POST', `${V}/items/${vaultIds[0]}/copy`, { field: 'password' });
  // The vault changed no change_feed row: only the ordinary note did.
  expect((hub.sdb.db.prepare('SELECT COUNT(*) AS n FROM change_feed').get() as { n: number }).n).toBe(feedBefore + 1);

  // A confirmed replica device (the Android app).
  const dev = await vaultDevice(hub);
  deviceToken = dev.token;
  const flags = wireCategoryFlags({ ...Object.fromEntries(SYNC_WIRE_CATEGORY_IDS.map((id) => [id, false])), savesphere: true });
  expect((await asBearer(hub, deviceToken, 'PUT', '/sync/state', { cursor: 0, pending: 0, quarantined: 0, conflicts: 0, stranded: 0, categories: flags, lastSyncAt: null })).status).toBe(200);
  expect((await asBearer(hub, deviceToken, 'POST', `${R}/enable`, {})).status).toBe(200);
  expect((await asBearer(hub, deviceToken, 'POST', `${R}/confirm`, {})).status).toBe(200);
});
afterAll(async () => {
  await hub.close();
  rmSync(work, { recursive: true, force: true });
});

const fileText = (file: string): string => readFileSync(file).toString('latin1');
const filePath = (db: { prepare(sql: string): { all(): unknown[] } }): string => (db.prepare('PRAGMA database_list').all() as Array<{ file: string }>)[0]!.file;

/** What must be absent from anything ordinary: the marker, every vault item id and the recovery key. */
function expectClean(text: string, label: string): void {
  expect(text, label).not.toContain(MARK);
  expect(text, label).not.toContain(recoveryKey);
  for (const id of vaultIds) expect(text, `${label}: vault item id`).not.toContain(id);
}

describe('the probes can see what they look for (positive controls)', () => {
  it('the vault routes do return the marker to the owner, and the ordinary routes return the ordinary note', async () => {
    expect((await asOwner(hub, 'GET', `${V}/items/${vaultIds[0]}`)).raw.body).toContain(MARK);
    expect((await asOwner(hub, 'GET', `${S}/items`)).raw.body).toContain(CONTROL);
    expect((await asOwner(hub, 'GET', `${HUB_SAVESPHERE_SEARCH_PATH.replace('/api/v1', '')}?q=${CONTROL}`)).raw.body).toContain(ordinaryId);
    hub.sdb.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    expect(fileText(hub.hub.paths.saveSphereDbPath)).toContain(CONTROL);
  });
});

describe('a vault item is in no ordinary route', () => {
  it('is absent from the item list, the search, the feed, collections, tags, the review list and the single-item routes', async () => {
    const lists = [
      `${S}/items`, `${S}/items?trashed=any&archived=any`, `${S}/items?type=note`, `${S}/items?type=file`, `${S}/items?needsReview=true`, `${S}/feed`, `${S}/collections`, `${S}/collections/tree`,
      `${S}/tags`, `${S}/needs-review`, `${S}/trash`, `${S}/settings/history`,
      `${S}/search?q=${MARK}`, `${S}/search?q=${MARK}&trashed=any`, `${S}/search?q=bank`, `${S}/search?q=passport`, `${S}/search?q=body`,
    ];
    for (const route of lists) {
      const res = await asOwner(hub, 'GET', route);
      expect(res.status, `${route} ${res.raw.body.slice(0, 100)}`).toBeLessThan(500);
      expectClean(res.raw.body, route);
    }
    for (const id of vaultIds) {
      for (const route of [`${S}/items/${id}`, `${S}/items/${id}/doc`, `${S}/items/${id}/doc/updates`, `${S}/items/${id}/history`, `${S}/items/${id}/attachments`, `${S}/items/${id}/links`, `${S}/items/${id}/backlinks`]) {
        const res = await asOwner(hub, 'GET', route);
        expect([res.status, route].join(' ')).toMatch(/^404 /);
        expectClean(res.raw.body, route);
      }
      for (const [route, body] of [[`${S}/items/${id}/trash`, {}], [`${S}/items/${id}/tags`, { name: 'x' }]] as const) {
        const res = await asOwner(hub, 'POST', route, body);
        expect(res.status, route).toBe(404);
      }
      expect((await asOwner(hub, 'PATCH', `${S}/items/${id}`, { basedOnRevision: 1, patch: { title: 'x' } })).status).toBe(404);
    }
    // A vault type cannot be made through the ordinary route either.
    for (const type of ['credential', 'secure-note', 'id-record']) expect((await asOwner(hub, 'POST', `${S}/items`, { type, title: 'x' })).status).toBe(400);
  });

  it('is absent from the replica routes of a confirmed device', async () => {
    const feedPath = `${R}/feed?feedVersion=${SAVESPHERE_REPLICA_FEED_VERSION}&afterSeq=0&limit=500`;
    const feed = await asBearer(hub, deviceToken, 'GET', feedPath);
    expect(feed.status, feed.raw.body).toBe(200);
    expectClean(feed.raw.body, 'replica feed');
    expect(feed.raw.body).toContain(ordinaryId);
    expect(feed.json.hasMore, 'the page is the whole feed, so the absence covers all of it').toBe(false);
    // An older replica is refused, and the refusal says nothing either.
    const outdated = await asBearer(hub, deviceToken, 'GET', `${R}/feed?afterSeq=0&limit=500`);
    expect(outdated.status).toBe(409);
    expectClean(outdated.raw.body, 'refused replica feed');
    const entities = await asBearer(hub, deviceToken, 'POST', `${R}/entities`, { refs: [{ kind: 'item', id: ordinaryId }, ...vaultIds.map((id) => ({ kind: 'item', id }))] });
    expect(entities.status, entities.raw.body).toBe(200);
    expect(entities.json.missing).toHaveLength(3);
    expect(entities.raw.body).toContain(CONTROL);
    const text = entities.raw.body.replaceAll(CONTROL, '');
    expect(text).not.toContain(MARK);
    for (const id of vaultIds) {
      expect((await asBearer(hub, deviceToken, 'GET', `${R}/items/${id}/doc`)).status).toBe(404);
      expect((await asBearer(hub, deviceToken, 'GET', `${R}/items/${id}/doc/updates?afterSeq=0`)).status).toBe(404);
    }
    // Every entity kind a replica can ask for (comments and marks included) answers a vault id as missing and nothing else.
    for (const id of vaultIds) {
      const refs = SAVESPHERE_REPLICA_ENTITY_KINDS.map((kind) => ({ kind, id: kind === 'mark' ? `item:${id}` : kind === 'item-property' ? `${id}:${id}` : id }));
      const all = await asBearer(hub, deviceToken, 'POST', `${R}/entities`, { refs });
      expect(all.status, all.raw.body).toBe(200);
      const { missing, ...found } = all.json as unknown as Record<string, unknown[]>;
      expect(missing).toHaveLength(refs.length);
      expect(Object.values(found).flat()).toEqual([]);
      expect(all.raw.body).not.toContain(MARK);
    }
    // The owner operations of 32-SS6 cannot attach anything to a vault item either.
    const at = '2026-12-06T00:00:00.000Z';
    const item = vaultIds[0]!;
    const ownerOps = [
      { type: 'comment.create', itemId: item, threadId: ordinaryId, commentId: ordinaryId, body: 'x' },
      { type: 'resurface.set', itemId: item, action: 'never' },
      { type: 'pins.unset', itemId: item, fields: ['title'] },
      { type: 'item.resolve-review', id: item },
    ];
    const owned = await asBearer(hub, deviceToken, 'POST', `${R}/ops`, { ops: ownerOps.map((op, i) => ({ opId: `v${i}`, at, op })) });
    expect(owned.status, owned.raw.body).toBe(200);
    expect((owned.json.results as Array<{ status: string }>).map((r) => r.status)).toEqual(ownerOps.map(() => 'rejected'));
    expect(owned.raw.body).not.toContain(MARK);
    const after = await asBearer(hub, deviceToken, 'GET', feedPath);
    expect(after.status).toBe(200);
    expectClean(after.raw.body, 'replica feed after the operations');
    const ops = await asBearer(hub, deviceToken, 'POST', `${R}/ops`, { ops: [{ opId: 'o1', at: '2026-12-06T00:00:00.000Z', op: { type: 'item.create', id: 'vaultish1', itemType: 'credential', title: `${MARK} try` } }] });
    expect(ops.status, ops.raw.body).toBe(200);
    expect(ops.json.results[0]).toMatchObject({ status: 'rejected', reason: 'vault-type' });
    expect(hub.sdb.db.prepare("SELECT COUNT(*) AS n FROM items WHERE id = 'vaultish1'").get()).toEqual({ n: 0 });
  });

  it('is absent from the document socket: opening a vault item id is refused and nothing in the transcript names the marker', async () => {
    const transcript: string[] = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`wss://127.0.0.1:${hub.hub.port}/api/v1/savesphere/doc`, {
        ca: hub.hub.tls.certPem, headers: { cookie: `__Host-dude_session=${hub.owner.cookie}`, origin: `https://127.0.0.1:${hub.hub.port}` },
      });
      const timer = setTimeout(() => { ws.terminate(); reject(new Error(`timed out: ${transcript.join(' | ')}`)); }, 5000);
      let channel = 0;
      ws.on('message', (data: Buffer, isBinary: boolean) => {
        if (isBinary) { transcript.push(`binary:${data.toString('latin1')}`); return; }
        const text = data.toString('utf8');
        transcript.push(text);
        const message = JSON.parse(text) as { type: string; channel?: number };
        if (message.type === 'welcome') { channel += 1; ws.send(JSON.stringify({ type: 'open', channel, item: vaultIds[channel - 1] })); }
        if (message.type === 'opened') { clearTimeout(timer); ws.terminate(); reject(new Error('a vault item was opened over the document socket')); }
        if (message.type === 'doc-error') {
          if (channel < vaultIds.length) { channel += 1; ws.send(JSON.stringify({ type: 'open', channel, item: vaultIds[channel - 1] })); return; }
          clearTimeout(timer);
          ws.close();
          resolve();
        }
      });
      ws.on('error', reject);
      ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', protocolVersion: 3, minHubProtocol: 1 })));
    });
    expect(transcript.filter((t) => t.includes('doc-error'))).toHaveLength(3);
    expect(transcript.join('\n')).not.toContain(MARK);
  });
});

describe('a vault item is in no stored plaintext', () => {
  it('has no row in the ordinary tables and no change_feed, document or search row', () => {
    const db = hub.sdb.db;
    const feed = JSON.stringify(db.prepare('SELECT * FROM change_feed').all());
    expectClean(feed, 'change_feed');
    for (const table of ['items', 'doc_state', 'doc_updates', 'doc_snapshots', 'doc_blocks', 'tombstones', 'applied_ops', 'tags', 'links', 'collections', 'blob_refs']) {
      const text = JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all());
      expectClean(text, table);
    }
    expect(JSON.stringify(db.prepare("SELECT * FROM doc_blocks_fts WHERE doc_blocks_fts MATCH 'leakmarker*'").all())).toBe('[]');
    expect(db.prepare('SELECT COUNT(*) AS n FROM vault_items').get()).toEqual({ n: 3 });
  });

  it('is not in the audit rows of either database', () => {
    const rows = hub.hub.hub.db.prepare('SELECT * FROM audit_events').all() as Array<{ event: string; detail_json: string }>;
    const hubAudit = JSON.stringify(rows);
    expect(hubAudit).not.toContain(MARK);
    expect(hubAudit).not.toContain(recoveryKey);
    // An item id (never a title) is named only by the copy row: the one audited vault read.
    for (const id of vaultIds) expect(rows.filter((r) => r.detail_json.includes(id)).map((r) => r.event)).toSatisfy((events: string[]) => events.every((e) => e === 'savesphere.vault-secret-copied'));
    expect(auditRows(hub, 'savesphere.vault-%').length).toBeGreaterThanOrEqual(2);
    const outbox = JSON.stringify(hub.sdb.db.prepare('SELECT * FROM audit_outbox').all());
    expect(outbox).not.toContain(MARK);
    expect(outbox).not.toContain(recoveryKey);
  });

  it('is not in the raw bytes of savesphere.db or dude-devtools.db, WAL checkpointed (while the vault is unlocked)', async () => {
    expect((await asOwner(hub, 'GET', `${V}/status`)).json.state).toBe('unlocked');
    for (const db of [hub.sdb.db, hub.hub.hub.db]) db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    for (const file of [filePath(hub.sdb.db), filePath(hub.hub.hub.db)]) {
      const text = fileText(file);
      expect(text, file).not.toContain(MARK);
      expect(text, file).not.toContain(recoveryKey);
    }
    expect(fileText(filePath(hub.sdb.db))).toContain(CONTROL);
  });

  it('is not in a plaintext backup snapshot, and the snapshot keeps ciphertext but not the machine-bound wrap', async () => {
    const snapshot = await createScrubbedSnapshotFile(hub.sdb.db, work, SAVESPHERE_SNAPSHOT_SPEC);
    try {
      const text = fileText(snapshot.file);
      expect(text).not.toContain(MARK);
      expect(text).not.toContain(recoveryKey);
      expect(text).toContain(CONTROL);
      const copy = new DatabaseSync(snapshot.file);
      try {
        expect(copy.prepare('SELECT COUNT(*) AS n FROM vault_items').get()).toEqual({ n: 3 });
        expect(copy.prepare('SELECT COUNT(*) AS n FROM vault_header').get()).toEqual({ n: 1 });
        expect(copy.prepare('SELECT COUNT(*) AS n FROM vault_primary_wrap').get()).toEqual({ n: 0 });
        expect(copy.prepare('SELECT COUNT(*) AS n FROM audit_outbox').get()).toEqual({ n: 0 });
      } finally { copy.close(); }
    } finally { snapshot.dispose(); }
  });

  it('keeps no vault token in a backup of dude-devtools.db: the table is scrubbed', async () => {
    const dev = await vaultDevice(hub);
    const { token } = await mintVaultToken(hub, dev);
    expect((hub.hub.hub.db.prepare('SELECT COUNT(*) AS n FROM vault_tokens').get() as { n: number }).n).toBeGreaterThan(0);
    const snapshot = await createScrubbedSnapshotFile(hub.hub.hub.db, work, HUB_SNAPSHOT_SPEC);
    try {
      const copy = new DatabaseSync(snapshot.file);
      try { expect(copy.prepare('SELECT COUNT(*) AS n FROM vault_tokens').get()).toEqual({ n: 0 }); } finally { copy.close(); }
      const text = fileText(snapshot.file);
      expect(text).not.toContain(token);
      expect(text).not.toContain(createHash('sha256').update(token).digest('hex'));
    } finally { snapshot.dispose(); }
  });
});

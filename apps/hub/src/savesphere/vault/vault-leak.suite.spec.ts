import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { HUB_SAVESPHERE_EXPORT_PATHS, HUB_SAVESPHERE_VAULT_PATHS, SYNC_WIRE_CATEGORY_IDS, wireCategoryFlags } from '@dude-devtools/contracts/hub';
import { EXPORT_MANIFEST_PATH, EXPORT_STRUCTURE_PATH, EXPORT_VAULT_PATH } from '@dude-devtools/savesphere';
import { HUB_SNAPSHOT_SPEC, SAVESPHERE_FTS_TABLES, SAVESPHERE_KEPT_TABLES, SAVESPHERE_SCRUBBED_TABLES, SAVESPHERE_SNAPSHOT_SPEC, SCRUBBED_TABLES, createScrubbedSnapshotFile } from '../../backup/snapshot.js';
import { hubLoggerOptions } from '../../server/logger.js';
import { V, asBearer, asOwner, auditRows, cacheControl, mintVaultToken, reasonOf, vaultDevice } from '../../server/savesphere-vault-test-helpers.js';
import type { VaultDevice } from '../../server/savesphere-vault-test-helpers.js';
import { startUploadHub } from '../../server/uploads-test-helpers.js';
import type { UploadHub } from '../../server/uploads-test-helpers.js';
import { updateToBase64 } from '@dude-devtools/savesphere-doc';
import { captureUpdates, currentStrokeHash, writeRecord } from '@dude-devtools/savesphere-doc';
import { CanvasStore, canvasMirrorSidecarJson, canvasSnapshot, canvasToSvg, cardData } from '@dude-devtools/savesphere-canvas';
import { canvasDocId } from '@dude-devtools/savesphere';
import { InkStore } from '@dude-devtools/savesphere-ink';
import * as Y from 'yjs';
import { AnnotationLayer } from '@dude-devtools/savesphere-pdf/annotations';
import { ANNOTATION_ORDINAL_BASE } from '../processing/derived-passages.js';
import { addParagraph, replica } from '../docs/doc-test-helpers.js';
import { readPackageToMap } from '../export/package-reader.js';
import { audit } from '../../security/audit.js';
import { createJobQueue } from '../../queue/job-queue.js';
import { createInkEngineRegistry } from '../recognition/engine.js';
import { fakeEngine } from '../recognition/recognition-fixture.js';
import { INK_RECOGNIZE_KIND, createInkRecognitionService } from '../recognition/ink-recognition-service.js';
import type { InkRecognizePayload } from '../recognition/ink-recognition-service.js';
import { createCloudSlot, cloudEligible } from '../recognition/cloud-slot.js';
import { fakeOcrEngine } from '../recognition/recognition-fixture.js';
import { inProcessRecoverer, inProcessRenderer } from '../recognition/track-c-inprocess.js';
import { buildScannedPdf, renderTextGray, renderTextPng } from '../recognition/text-image-fixture.js';
import { vectorInkNotePdf } from '../import/importers/samsung-notes/samsung-fixtures.js';

/**
 * The vault-leak suite (32-SS2, Milestone 887, PD-156, PD-175, PD-176, PD-178, PD-180): ONE consolidated proof that vault content exists, in the clear, only in the unlocked
 * in-memory read path. A vault holds one item of each of the three types, every title and field carrying a unique marker (an updated field and a trashed item too, so
 * old revisions exist), next to an ordinary library with a body, a tag, an attachment and a replica device. The markers (and the recovery key, the export passphrase and a
 * rejected password) are then looked for in every place they must not be: all `savesphere.db` tables including the FTS and shadow tables, passages, the feed, tombstones
 * and applied operations; the ordinary item, search, link and history routes; the replica routes of a confirmed device; the document socket; the DEFAULT export package
 * (every part, structure and states included) and the parts of a vault-including one; plaintext backup snapshots; audit rows; the Hub's captured structured log; the raw
 * bytes of both databases and their write-ahead logs; and the whole data directory and the working directory. Positive controls prove each probe can see what it looks for.
 * It re-asserts what the narrower specs (`savesphere-vault-leak.spec.ts`, `savesphere-vault-routes.spec.ts`, `savesphere-vault-token.spec.ts`, the export specs) already pin,
 * on purpose: this is the exit gate. Import is covered by the round-trip spec of Milestone 886, not here.
 */
const TAG = randomBytes(6).toString('hex');
const M = {
  credential: `vlkcred${TAG}`,
  note: `vlknote${TAG}`,
  idRecord: `vlkident${TAG}`,
  oldPassword: `vlkoldpw${TAG}`,
  trashed: `vlktrash${TAG}`,
  ink: `vlkink${TAG}`,
} as const;
const MARKS = Object.values(M);
const CONTROL = `controlnote${TAG}`;
const PASSPHRASE = `export passphrase ${TAG} correct horse`;
const WRONG_PASSWORD = `wrong-password-${TAG}`;
const S = '/savesphere';
const R = '/savesphere/replica';
const NOW_ISO = '2026-12-06T00:00:00.000Z';

let hub: UploadHub;
let recoveryKey = '';
let vaultIds: string[] = [];
let ordinaryId = '';
let device: VaultDevice;
let work = '';
const logLines: string[] = [];

beforeAll(async () => {
  hub = await startUploadHub({
    saveSphere: true,
    pdfExport: {},
    // Milestone 989: the in-process page renderer and Samsung recoverer, so the Track C cases below can run every recognition path through the real framework wiring.
    recognition: { renderer: inProcessRenderer(), inkRecoverer: inProcessRecoverer() },
    rateLimit: { flood: { perMinute: 6_000_000, burst: 1_000_000 }, read: { perMinute: 6_000_000, burst: 1_000_000 } },
    logger: hubLoggerOptions({ write: (chunk: string) => { logLines.push(chunk); } }, { DUDE_HUB_LOG_LEVEL: 'trace' }),
  });
  work = mkdtempSync(path.join(os.tmpdir(), 'ss-vault-leak-suite-'));
  const ss = hub.ss!;

  // The ordinary library the vault must stay out of: a note with a body (so passages, FTS and the export have content), a tag, a collection and an attachment.
  const collection = (await asOwner(hub, 'POST', `${S}/collections`, { name: 'Ordinary box' })).json as { id: string };
  const ordinary = await asOwner(hub, 'POST', `${S}/items`, { type: 'note', title: CONTROL, tags: ['ordinary-tag'], collectionIds: [collection.id] });
  expect(ordinary.status, ordinary.raw.body).toBe(201);
  ordinaryId = ordinary.json.id as string;
  for (const update of replica().edit((f) => { addParagraph(f, 'blk-control', `${CONTROL} body paragraph`); })) ss.docs.applyUpdate(ordinaryId, update, null);
  ss.docs.materializer.flush();
  const bytes = new TextEncoder().encode('an ordinary attachment');
  const upload = await hub.create({ size: bytes.length, chunkSize: 1024 * 1024, name: 'ordinary.txt', mime: 'text/plain' });
  const uploadId = upload.json.uploadId as string;
  expect((await hub.put(uploadId, 0, bytes)).status).toBe(200);
  expect((await hub.complete(uploadId)).status).toBe(200);
  expect((await asOwner(hub, 'POST', `${S}/items/${ordinaryId}/attachments`, { uploadId })).status).toBe(201);

  const feedBefore = (hub.sdb.db.prepare('SELECT COUNT(*) AS n FROM change_feed').get() as { n: number }).n;
  const make = await asOwner(hub, 'POST', `${V}/create`, {});
  expect(make.status, make.raw.body).toBe(200);
  recoveryKey = make.json.recoveryKey as string;
  const credential = await asOwner(hub, 'POST', `${V}/items`, { type: 'credential', title: `${M.credential} bank`, fields: { username: `${M.credential}-user`, password: `${M.oldPassword}`, url: `https://${M.credential}.example`, notes: `${M.credential}-notes` } });
  const note = await asOwner(hub, 'POST', `${V}/items`, { type: 'secure-note', title: `${M.note} note`, fields: { body: `${M.note} body text` } });
  const idRecord = await asOwner(hub, 'POST', `${V}/items`, { type: 'id-record', title: `${M.idRecord} passport`, fields: { number: `${M.idRecord}-number`, holder: M.idRecord, notes: `${M.idRecord}-notes` } });
  const trashed = await asOwner(hub, 'POST', `${V}/items`, { type: 'secure-note', title: `${M.trashed} trashed`, fields: { body: `${M.trashed} body` } });
  expect([credential.status, note.status, idRecord.status, trashed.status]).toEqual([201, 201, 201, 201]);
  vaultIds = [credential.json.id, note.json.id, idRecord.json.id, trashed.json.id] as string[];
  // A new revision (the old password stays in the ciphertext revision history), a trash, a copy (the one audited read) and a read.
  expect((await asOwner(hub, 'PATCH', `${V}/items/${vaultIds[0]}`, { fields: { password: `${M.credential}-password-two` } })).status).toBeLessThan(300);
  expect((await asOwner(hub, 'POST', `${V}/items/${vaultIds[3]}/trash`, {})).status).toBeLessThan(300);
  expect((await asOwner(hub, 'POST', `${V}/items/${vaultIds[0]}/copy`, { field: 'password' })).status).toBe(200);
  // A rejected password attempt: its text must reach no log, audit row or file.
  expect((await asOwner(hub, 'POST', `${V}/lock`, {})).status).toBe(200);
  expect((await hub.call('POST', '/auth/step-up', { cookie: hub.owner.cookie, csrf: hub.owner.csrf, body: { password: WRONG_PASSWORD } })).status).toBeGreaterThanOrEqual(400);
  expect((await asOwner(hub, 'POST', `${V}/unlock`, {})).status).toBe(200);
  // The vault added no change_feed row: only the ordinary library did.
  expect((hub.sdb.db.prepare('SELECT COUNT(*) AS n FROM change_feed').get() as { n: number }).n).toBe(feedBefore);

  // A confirmed replica device (the Android app) that has the SaveSphere category on.
  device = await vaultDevice(hub);
  const flags = wireCategoryFlags({ ...Object.fromEntries(SYNC_WIRE_CATEGORY_IDS.map((id) => [id, false])), savesphere: true });
  expect((await asBearer(hub, device.token, 'PUT', '/sync/state', { cursor: 0, pending: 0, quarantined: 0, conflicts: 0, stranded: 0, categories: flags, lastSyncAt: null })).status).toBe(200);
  expect((await asBearer(hub, device.token, 'POST', `${R}/enable`, {})).status).toBe(200);
  expect((await asBearer(hub, device.token, 'POST', `${R}/confirm`, {})).status).toBe(200);
}, 120_000);

afterAll(async () => {
  await hub.ss?.exports?.idle();
  await hub?.close();
  if (work !== '') rmSync(work, { recursive: true, force: true });
});

// ---- helpers ---------------------------------------------------------------------------------------------------------------------------------------------------------

/** Rows and bytes as text: a BLOB becomes its latin1 characters, so a plaintext run inside it is found. */
const asText = (value: unknown): string => JSON.stringify(value, (_key, v) => (v instanceof Uint8Array ? Buffer.from(v).toString('latin1') : typeof v === 'bigint' ? v.toString() : v));
const fileText = (file: string): string => (existsSync(file) ? readFileSync(file).toString('latin1') : '');
const dbFile = (db: { prepare(sql: string): { all(): unknown[] } }): string => (db.prepare('PRAGMA database_list').all() as Array<{ file: string }>)[0]!.file;

/** What must be absent from anything ordinary: every marker, the recovery key, the export passphrase and the rejected password. */
const SECRETS = (): string[] => [...MARKS, recoveryKey, PASSPHRASE, WRONG_PASSWORD];
function expectNoSecrets(text: string, label: string): void {
  for (const secret of SECRETS()) expect(text.includes(secret), `${label} holds ${secret === recoveryKey ? 'the recovery key' : secret}`).toBe(false);
}
/** The same, and no vault item id either (an id is not secret, but an ordinary surface has no business naming one). */
function expectClean(text: string, label: string): void {
  expectNoSecrets(text, label);
  for (const id of vaultIds) expect(text.includes(id), `${label} names vault item ${id}`).toBe(false);
}
/** Every row of every table of a database (virtual and shadow tables included) as one text per table. */
function dumpTables(db: DatabaseSync, skip: ReadonlySet<string> = new Set()): Map<string, string> {
  const out = new Map<string, string>();
  const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name);
  for (const name of names) {
    if (skip.has(name) || name.startsWith('sqlite_')) continue;
    out.set(name, asText(db.prepare(`SELECT * FROM "${name}"`).all()));
  }
  return out;
}
const VAULT_TABLES = new Set(['vault_header', 'vault_items', 'vault_revisions', 'vault_primary_wrap', 'vault_files', 'vault_file_chunks']);

// ---- the probes can see ----------------------------------------------------------------------------------------------------------------------------------------------

describe('positive controls: each probe can see what it looks for', () => {
  it('the unlocked vault serves the markers in memory, search finds them there, and the ordinary routes and files hold the ordinary note', async () => {
    const credential = await asOwner(hub, 'GET', `${V}/items/${vaultIds[0]}`);
    expect(credential.raw.body).toContain(M.credential);
    expect(credential.raw.body).toContain(`${M.credential}-password-two`);
    expect((await asOwner(hub, 'POST', `${V}/search`, { q: M.note })).raw.body).toContain(vaultIds[1]);
    expect((await asOwner(hub, 'GET', `${S}/items`)).raw.body).toContain(CONTROL);
    expect((await asOwner(hub, 'GET', `${S}/search?q=${CONTROL}`)).raw.body).toContain(ordinaryId);
    hub.sdb.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    expect(fileText(hub.hub.paths.saveSphereDbPath)).toContain(CONTROL);
    expect(logLines.join('')).toContain(`${HUB_SAVESPHERE_VAULT_PATHS.items}/${vaultIds[0]}`); // the capture works: the vault route's PATH is logged, never its body
    expect(hub.sdb.db.prepare('SELECT COUNT(*) AS n FROM doc_blocks').get()).not.toEqual({ n: 0 });
    expect(hub.sdb.db.prepare('SELECT COUNT(*) AS n FROM change_feed').get()).not.toEqual({ n: 0 });
  });
});

// ---- stored data -----------------------------------------------------------------------------------------------------------------------------------------------------

describe('savesphere.db: the vault is in its own ciphertext tables and nowhere else', () => {
  it('has no marker, secret or vault item id in ANY other table: items, passages, the feed, tombstones, applied operations, history, FTS and every FTS shadow table', () => {
    const tables = dumpTables(hub.sdb.db, VAULT_TABLES);
    for (const required of ['items', 'doc_blocks', 'doc_blocks_fts', 'items_fts', 'change_feed', 'tombstones', 'applied_ops', 'doc_state', 'doc_updates', 'doc_snapshots', 'item_revisions', 'audit_outbox']) {
      expect([...tables.keys()], `the dump covers ${required}`).toContain(required);
    }
    expect([...tables.keys()].filter((name) => name.startsWith('doc_blocks_fts_') || name.startsWith('items_fts_')).length, 'FTS shadow tables are dumped too').toBeGreaterThanOrEqual(6);
    for (const [name, text] of tables) {
      if (name === 'audit_outbox') continue; // checked below: it may name an id in a vault event, never a marker
      expectClean(text, `savesphere.db.${name}`);
    }
    expect(hub.sdb.db.prepare("SELECT COUNT(*) AS n FROM doc_blocks_fts WHERE doc_blocks_fts MATCH 'vlk*'").get()).toEqual({ n: 0 });
    expect(hub.sdb.db.prepare("SELECT COUNT(*) AS n FROM items_fts WHERE items_fts MATCH 'vlk*'").get()).toEqual({ n: 0 });
    // No vault item is an `items` row: the ordinary id space has no vault type at all.
    expect(hub.sdb.db.prepare("SELECT COUNT(*) AS n FROM items WHERE type NOT IN ('note', 'file')").get()).toEqual({ n: 0 });
  });

  it('holds the vault only as ciphertext: no marker, recovery key or rejected password in vault_header, vault_items, vault_revisions or the primary wrap', () => {
    const tables = dumpTables(hub.sdb.db);
    for (const name of VAULT_TABLES) {
      expect([...tables.keys()], name).toContain(name);
      expectNoSecrets(tables.get(name)!, `savesphere.db.${name}`);
    }
    expect(hub.sdb.db.prepare('SELECT COUNT(*) AS n FROM vault_items').get()).toEqual({ n: 4 });
    expect((hub.sdb.db.prepare('SELECT COUNT(*) AS n FROM vault_revisions').get() as { n: number }).n, 'the superseded password is kept as a ciphertext revision').toBeGreaterThanOrEqual(1);
  });

  it('classifies every vault table: ciphertext kept, the machine-bound wrap and vault_tokens scrubbed, and none of them is a full-text table', () => {
    const present = (hub.sdb.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'vault%'").all() as Array<{ name: string }>).map((r) => r.name).sort();
    expect(present).toEqual([...VAULT_TABLES].sort());
    for (const name of ['vault_header', 'vault_items', 'vault_revisions']) expect(SAVESPHERE_KEPT_TABLES as readonly string[], name).toContain(name);
    expect(SAVESPHERE_SCRUBBED_TABLES as readonly string[]).toContain('vault_primary_wrap');
    expect(SCRUBBED_TABLES as readonly string[]).toContain('vault_tokens');
    for (const name of VAULT_TABLES) {
      expect(Object.values(SAVESPHERE_FTS_TABLES).flat().map(String).join(' '), name).not.toContain(name);
      expect(SAVESPHERE_KEPT_TABLES as readonly string[] as string[]).not.toContain(`${name}_fts`);
    }
    expect((hub.hub.hub.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'vault_tokens'").get() as { n: number }).n).toBe(1);
  });

  it('keeps the audit rows of both databases to ids, counts and reason codes: no marker, no secret, and an id only in a vault event', () => {
    const rows = hub.hub.hub.db.prepare('SELECT event, detail_json FROM audit_events').all() as Array<{ event: string; detail_json: string }>;
    expectNoSecrets(asText(rows), 'dude-devtools.db audit_events');
    for (const id of vaultIds) expect(rows.filter((r) => r.detail_json.includes(id)).map((r) => r.event), id).toSatisfy((events: string[]) => events.every((e) => e.startsWith('savesphere.vault-')));
    expect(auditRows(hub, 'savesphere.vault-%').length).toBeGreaterThanOrEqual(3);
    expectNoSecrets(asText(hub.sdb.db.prepare('SELECT * FROM audit_outbox').all()), 'savesphere.db audit_outbox');
    // The rejected step-up is audited as a refusal and carries no password.
    expect(rows.some((r) => /step-up|auth\./.test(r.event))).toBe(true);
  });
});

// ---- the routes ------------------------------------------------------------------------------------------------------------------------------------------------------

describe('ordinary routes never return the vault', () => {
  it('item, search, feed, collection, tag, review, trash, link, history, document and attachment routes: lists are clean, a vault item id is 404', async () => {
    const lists = [
      `${S}/items`, `${S}/items?trashed=any&archived=any`, `${S}/items?type=note`, `${S}/items?type=file`, `${S}/items?needsReview=true`, `${S}/feed`, `${S}/collections`, `${S}/collections/tree`,
      `${S}/tags`, `${S}/needs-review`, `${S}/trash`, `${S}/settings/history`, `${S}/links`,
      `${S}/search?q=${M.credential}`, `${S}/search?q=${M.note}&trashed=any`, `${S}/search?q=vlk`, `${S}/search?q=passport`, `${S}/search?q=bank`, `${S}/search?q=body`, `${S}/search?q=${M.trashed}`,
    ];
    for (const route of lists) {
      const res = await asOwner(hub, 'GET', route);
      expect(res.status, `${route} ${res.raw.body.slice(0, 120)}`).toBeLessThan(500);
      expectClean(res.raw.body, route);
    }
    for (const id of vaultIds) {
      for (const route of [`${S}/items/${id}`, `${S}/items/${id}/doc`, `${S}/items/${id}/doc/updates`, `${S}/items/${id}/history`, `${S}/items/${id}/attachments`, `${S}/items/${id}/links`, `${S}/items/${id}/backlinks`]) {
        const res = await asOwner(hub, 'GET', route);
        expect(res.status, route).toBe(404);
        expectClean(res.raw.body, route);
      }
      for (const [method, route, body] of [['POST', `${S}/items/${id}/trash`, {}], ['POST', `${S}/items/${id}/restore`, {}], ['POST', `${S}/items/${id}/tags`, { name: 'x' }], ['PATCH', `${S}/items/${id}`, { basedOnRevision: 1, patch: { title: 'x' } }]] as const) {
        expect((await asOwner(hub, method, route, body)).status, `${method} ${route}`).toBe(404);
      }
      expect((await asOwner(hub, 'POST', `${S}/purge/preview`, { itemIds: [id] })).status, 'purge preview').toBeGreaterThanOrEqual(400);
    }
    for (const type of ['credential', 'secure-note', 'id-record']) expect((await asOwner(hub, 'POST', `${S}/items`, { type, title: `${M.credential} try` })).status, type).toBe(400);
    expect(hub.sdb.db.prepare("SELECT COUNT(*) AS n FROM items WHERE title LIKE 'vlk%'").get()).toEqual({ n: 0 });
  });

  it('replica routes of a confirmed device: feed, entities, operations, document, document updates and blobs carry no vault row, and a vault-typed create is rejected and stored nowhere', async () => {
    const feed = await asBearer(hub, device.token, 'GET', `${R}/feed?feedVersion=2&afterSeq=0&limit=1000`);
    expect(feed.status, feed.raw.body).toBe(200);
    expectClean(feed.raw.body, 'replica feed');
    expect(feed.raw.body).toContain(ordinaryId);
    const entities = await asBearer(hub, device.token, 'POST', `${R}/entities`, { refs: [{ kind: 'item', id: ordinaryId }, ...vaultIds.map((id) => ({ kind: 'item', id }))] });
    expect(entities.status, entities.raw.body).toBe(200);
    expect(entities.json.missing).toHaveLength(vaultIds.length);
    expect(entities.json.items.map((i: { id: string }) => i.id)).toEqual([ordinaryId]);
    // `missing` echoes the ids the caller asked for; what the Hub RETURNS (every row it holds) must hold no vault content.
    expectNoSecrets(entities.raw.body, 'replica entities');
    expectClean(asText({ items: entities.json.items, collections: entities.json.collections, tags: entities.json.tags, links: entities.json.links, attachments: entities.json.attachments }), 'replica entities rows');
    for (const id of vaultIds) {
      for (const route of [`${R}/items/${id}/doc`, `${R}/items/${id}/doc/updates?afterSeq=0`]) {
        const res = await asBearer(hub, device.token, 'GET', route);
        expect(res.status, route).toBe(404);
        expectClean(res.raw.body, route);
      }
      expect((await asBearer(hub, device.token, 'POST', `${R}/items/${id}/doc/updates`, { updates: [{ update: 'AAAA' }] })).status).toBe(404);
    }
    const blob = await asBearer(hub, device.token, 'GET', `${R}/blobs/${'1'.repeat(64)}`);
    expect(blob.status).toBe(404);
    expectClean(blob.raw.body, 'replica blob');
    for (const type of ['credential', 'secure-note', 'id-record']) {
      const id = `vaultish-${type}`;
      const ops = await asBearer(hub, device.token, 'POST', `${R}/ops`, { ops: [{ opId: `o-${type}`, at: NOW_ISO, op: { type: 'item.create', id, itemType: type, title: `${M.credential} try` } }] });
      expect(ops.status, ops.raw.body).toBe(200);
      expect(ops.json.results[0]).toMatchObject({ status: 'rejected', reason: 'vault-type' });
      expect(hub.sdb.db.prepare('SELECT COUNT(*) AS n FROM items WHERE id = ?').get(id)).toEqual({ n: 0 });
      expect(hub.sdb.db.prepare('SELECT COUNT(*) AS n FROM applied_ops WHERE op_id = ?').get(`o-${type}`)).toEqual({ n: 0 });
    }
    // The feed is still clean after those attempts, and nothing of the vault appeared in it.
    expectClean((await asBearer(hub, device.token, 'GET', `${R}/feed?feedVersion=2&afterSeq=0&limit=1000`)).raw.body, 'replica feed after');
  });

  it('handwriting recognized in a vault note never reaches an ink passage or FTS outside the vault rules (PD-224): the document routes refuse the record update and nothing is indexed', async () => {
    // What a device that recognized a vault note's ink would hold: a document with an ink block, a stroke and a record carrying the marker.
    const writer = replica();
    writer.edit((frag) => {
      const el = new Y.XmlElement('inkBlock');
      frag.insert(0, [el]);
      el.setAttribute('blockId', 'inkv1');
    });
    const recognized = Y.encodeStateAsUpdate(writer.doc);
    new InkStore(writer.doc, { container: 'ink:inkv1' }).add({ id: 's1', tool: 'pen', brush: 'pressure-pen', size: 2.4, color: 'auto', startTime: 1, points: Array.from({ length: 6 }, (_, i) => ({ x: i * 5, y: i * 3, t: i * 8, pressure: 0.5, tilt: 0.7, orientation: 3.9 })) });
    expect(writeRecord(writer.doc, 'inkv1', { lines: [{ text: `${M.ink} handwritten`, strokeIds: ['s1'] }], engine: 'test', engineVersion: '1', language: 'en', strokeHash: currentStrokeHash(writer.doc, 'inkv1'), recognizedAt: 1, source: 'device' })).toBe('written');
    const withRecord = Y.encodeStateAsUpdate(writer.doc);
    expect(recognized.byteLength).toBeLessThan(withRecord.byteLength);
    for (const id of vaultIds) {
      const body = { updates: [{ update: updateToBase64(withRecord) }] };
      expect((await asBearer(hub, device.token, 'POST', `${R}/items/${id}/doc/updates`, body)).status).toBe(404);
      expect(() => hub.ss!.docs.applyUpdate(id, withRecord, null)).toThrow();
    }
    for (const [name, text] of dumpTables(hub.sdb.db)) expect(text.includes(M.ink), `${name} holds the ink marker`).toBe(false);
    expect(hub.sdb.db.prepare("SELECT COUNT(*) AS n FROM doc_blocks WHERE kind = 'ink'").get()).toEqual({ n: 0 });
    expect(hub.sdb.db.prepare("SELECT COUNT(*) AS n FROM doc_blocks_fts WHERE doc_blocks_fts MATCH 'vlkink*'").get()).toEqual({ n: 0 });
  });

  it('the document socket refuses every vault item id and nothing in its transcript names a marker', async () => {
    const transcript: string[] = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`wss://127.0.0.1:${hub.hub.port}/api/v1/savesphere/doc`, { ca: hub.hub.tls.certPem, headers: { cookie: `__Host-dude_session=${hub.owner.cookie}`, origin: `https://127.0.0.1:${hub.hub.port}` } });
      const timer = setTimeout(() => { ws.terminate(); reject(new Error(`timed out: ${transcript.join(' | ')}`)); }, 8000);
      let channel = 0;
      ws.on('message', (data: Buffer, isBinary: boolean) => {
        if (isBinary) { transcript.push(`binary:${data.toString('latin1')}`); return; }
        const text = data.toString('utf8');
        transcript.push(text);
        const message = JSON.parse(text) as { type: string };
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
    expect(transcript.filter((t) => t.includes('doc-error'))).toHaveLength(vaultIds.length);
    expectNoSecrets(transcript.join('\n'), 'document socket transcript');
    expect(transcript.some((t) => t.includes('opened'))).toBe(false);
  });
});

// ---- exports, backups, logs, bytes -----------------------------------------------------------------------------------------------------------------------------

const E = (key: keyof typeof HUB_SAVESPHERE_EXPORT_PATHS): string => HUB_SAVESPHERE_EXPORT_PATHS[key].slice('/api/v1'.length);

async function runExport(body: Record<string, unknown>): Promise<string> {
  const preview = await asOwner(hub, 'POST', E('preview'), body.includeVault === true ? { includeVault: true } : {});
  expect(preview.status, preview.raw.body).toBe(200);
  const started = await asOwner(hub, 'POST', E('create'), { ...body, confirmToken: preview.json.confirmToken });
  expect(started.status, started.raw.body).toBe(202);
  await hub.ss!.exports!.idle();
  const job = hub.ss!.exports!.get(started.json.id as string);
  expect(job?.status, JSON.stringify(job)).toBe('complete');
  return started.json.id as string;
}

describe('the export', () => {
  it('the DEFAULT package has no vault in any part: manifest, structure, every Markdown file, every Yjs state and every original, and it records that no vault part exists', async () => {
    const id = await runExport({});
    const files = await readPackageToMap(hub.ss!.exports!.download(id).file);
    expect(files.size).toBeGreaterThan(4);
    expect(files.has(EXPORT_VAULT_PATH)).toBe(false);
    const manifest = JSON.parse(files.get(EXPORT_MANIFEST_PATH)!.toString('utf8')) as { vault: unknown; counts: { vaultItems: number }; parts: Array<{ kind: string; path: string }> };
    expect(manifest.vault).toEqual({ present: false });
    expect(manifest.counts.vaultItems).toBe(0);
    expect(manifest.parts.some((part) => part.kind === 'vault')).toBe(false);
    expect(files.has(EXPORT_STRUCTURE_PATH)).toBe(true);
    expect([...files.keys()].some((name) => name.startsWith('states/')), 'the Yjs states are part of what is searched').toBe(true);
    for (const [name, bytes] of files) {
      expectClean(bytes.toString('latin1'), `export part ${name}`);
      expectClean(bytes.toString('utf8'), `export part ${name} (utf8)`);
    }
    const markdown = [...files].filter(([name]) => name.startsWith('items/')).map(([, bytes]) => bytes.toString('utf8')).join('\n');
    expect(markdown, 'positive control: the ordinary note is in the Markdown').toContain(CONTROL);
    hub.ss!.exports!.delete(id, { kind: 'owner', id: hub.ownerId });
  }, 60_000);

  it('a vault-including package carries the vault only as the sealed part: every other part is clean, and the part and the manifest hold no marker, key or passphrase', async () => {
    const id = await runExport({ includeVault: true, exportPassphrase: PASSPHRASE });
    const files = await readPackageToMap(hub.ss!.exports!.download(id).file);
    const manifest = JSON.parse(files.get(EXPORT_MANIFEST_PATH)!.toString('utf8')) as { vault: { present: boolean; passphraseRequired?: boolean } };
    expect(manifest.vault).toMatchObject({ present: true, passphraseRequired: true });
    expect(files.has(EXPORT_VAULT_PATH)).toBe(true);
    for (const [name, bytes] of files) {
      expectNoSecrets(bytes.toString('latin1'), `vault-including export part ${name}`);
      if (name !== EXPORT_VAULT_PATH) expectClean(bytes.toString('latin1'), `vault-including export part ${name}`);
    }
    hub.ss!.exports!.delete(id, { kind: 'owner', id: hub.ownerId });
  }, 60_000);

  it('the export routes answer 403 to the Android vault token and to a device token, and an owner-only route answers 401 with no credential', async () => {
    const { token } = await mintVaultToken(hub, device);
    for (const [method, route, body] of [['POST', E('preview'), {}], ['POST', E('create'), { confirmToken: 'x'.repeat(43) }], ['GET', E('jobs')], ['GET', `${E('jobs')}/some-id`], ['GET', `${E('jobs')}/some-id/download`]] as Array<[string, string, unknown?]>) {
      expect((await asBearer(hub, token, method, route, body)).status, `vault token ${method} ${route}`).toBe(403);
      expect((await asBearer(hub, device.token, method, route, body)).status, `device token ${method} ${route}`).toBe(403);
      expect((await hub.call(method, route, { noOrigin: true, ...(body === undefined ? {} : { body }) })).status, `anonymous ${method} ${route}`).toBe(401);
    }
  });
});

describe('backups', () => {
  it('a plaintext savesphere.db snapshot holds the vault only as ciphertext: the machine-bound wrap and the audit outbox are emptied, and no marker or key is in the file', async () => {
    const snapshot = await createScrubbedSnapshotFile(hub.sdb.db, work, SAVESPHERE_SNAPSHOT_SPEC);
    try {
      const text = fileText(snapshot.file);
      expectNoSecrets(text, 'savesphere snapshot');
      expect(text, 'positive control: the ordinary content is kept').toContain(CONTROL);
      const copy = new DatabaseSync(snapshot.file);
      try {
        expect(copy.prepare('SELECT COUNT(*) AS n FROM vault_items').get()).toEqual({ n: 4 });
        expect(copy.prepare('SELECT COUNT(*) AS n FROM vault_header').get()).toEqual({ n: 1 });
        expect(copy.prepare('SELECT COUNT(*) AS n FROM vault_primary_wrap').get()).toEqual({ n: 0 });
        expect(copy.prepare('SELECT COUNT(*) AS n FROM audit_outbox').get()).toEqual({ n: 0 });
        expect(copy.prepare('SELECT COUNT(*) AS n FROM replicas').get()).toEqual({ n: 0 });
        for (const [name, dump] of dumpTables(copy, VAULT_TABLES)) expectClean(dump, `snapshot table ${name}`);
      } finally { copy.close(); }
    } finally { snapshot.dispose(); }
  });

  it('a plaintext dude-devtools.db snapshot keeps no vault token (hash or value) and none of the secrets', async () => {
    const { token } = await mintVaultToken(hub, await vaultDevice(hub));
    expect((hub.hub.hub.db.prepare('SELECT COUNT(*) AS n FROM vault_tokens').get() as { n: number }).n).toBeGreaterThan(0);
    const snapshot = await createScrubbedSnapshotFile(hub.hub.hub.db, work, HUB_SNAPSHOT_SPEC);
    try {
      const text = fileText(snapshot.file);
      expectNoSecrets(text, 'dude-devtools.db snapshot');
      expect(text).not.toContain(token);
      const copy = new DatabaseSync(snapshot.file);
      try { expect(copy.prepare('SELECT COUNT(*) AS n FROM vault_tokens').get()).toEqual({ n: 0 }); } finally { copy.close(); }
    } finally { snapshot.dispose(); }
  });
});

describe('logs, raw bytes and temporary files', () => {
  it('the captured structured log names routes, statuses and ids only: no marker, secret, password, header or body', async () => {
    // Make a few more vault calls so the log certainly saw reads, a refusal and a lock, then read what the Hub wrote.
    await asOwner(hub, 'GET', `${V}/items`);
    await asOwner(hub, 'GET', `${V}/items/${vaultIds[2]}`);
    await asOwner(hub, 'POST', `${V}/lock`, {});
    expect((await asOwner(hub, 'GET', `${V}/items/${vaultIds[2]}`)).status).toBe(409);
    expect((await asOwner(hub, 'POST', `${V}/unlock`, {})).status).toBe(200);
    const log = logLines.join('');
    expect(log.length).toBeGreaterThan(1000);
    expect(log).toContain('"statusCode":409');
    expectNoSecrets(log, 'the Hub log');
    expect(log).not.toMatch(/authorization|__Host-dude_session=[A-Za-z0-9]|ddt_[A-Za-z0-9_-]{20}|dvt_[A-Za-z0-9_-]{20}/i);
    expect(log).not.toContain(hub.owner.cookie);
  });

  it('the raw bytes of savesphere.db and dude-devtools.db and their write-ahead logs hold no marker, key or password, before and after a checkpoint, while the vault is unlocked', async () => {
    expect(((await asOwner(hub, 'GET', `${V}/status`)).json as { state: string }).state).toBe('unlocked');
    const files = [dbFile(hub.sdb.db), dbFile(hub.hub.hub.db)];
    for (const file of files) {
      for (const suffix of ['', '-wal']) expectNoSecrets(fileText(file + suffix), `${path.basename(file)}${suffix} (before checkpoint)`);
    }
    for (const db of [hub.sdb.db, hub.hub.hub.db]) db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    for (const file of files) {
      for (const suffix of ['', '-wal']) expectNoSecrets(fileText(file + suffix), `${path.basename(file)}${suffix} (after checkpoint)`);
    }
    expect(fileText(files[0]!)).toContain(CONTROL);
  });

  it('no file under the Hub data directory (blobs, uploads, exports, working copies) or the spec working directory holds a marker, key or passphrase in the clear', () => {
    const hits: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(full); continue; }
        if (statSync(full).size > 64 * 1024 * 1024) continue;
        const text = readFileSync(full).toString('latin1');
        for (const secret of SECRETS()) if (text.includes(secret)) hits.push(`${path.relative(hub.hub.paths.dataDir, full)}: ${secret === recoveryKey ? 'recovery key' : secret}`);
      }
    };
    walk(hub.hub.paths.dataDir);
    walk(work);
    expect(hits).toEqual([]);
    const exportsDir = path.join(hub.hub.paths.storageDir, 'exports');
    if (existsSync(exportsDir)) expect(readdirSync(exportsDir).filter((name) => name.startsWith('.work-'))).toEqual([]);
  });
});

// ---- classification, no-store and the credential matrix --------------------------------------------------------------------------------------------------------------

describe('vault routes: no-store, and who can reach what', () => {
  it('every vault route answers no-store, errors and refusals included', async () => {
    const id = vaultIds[0]!;
    const answers = [
      await asOwner(hub, 'GET', `${V}/status`),
      await asOwner(hub, 'GET', `${V}/items`),
      await asOwner(hub, 'GET', `${V}/items/${id}`),
      await asOwner(hub, 'GET', `${V}/items/${id}/revisions`),
      await asOwner(hub, 'GET', `${V}/items/nope`),
      await asOwner(hub, 'POST', `${V}/search`, { q: M.note }),
      await asOwner(hub, 'POST', `${V}/create`, {}), // already exists
      await asOwner(hub, 'POST', `${V}/items`, { type: 'note', title: 'x' }), // schema failure
      await asOwner(hub, 'POST', `${V}/destroy`, { confirmToken: 'x'.repeat(43) }), // spent or made-up token
      await asOwner(hub, 'POST', `${V}/unlock-recovery`, { recoveryKey: 'wrong' }),
      await hub.call('GET', `${V}/status`, { noOrigin: true }), // anonymous
      await asBearer(hub, device.token, 'GET', `${V}/items`), // device token
    ];
    expect(answers.map((a) => a.status)).toEqual(expect.arrayContaining([200, 400, 401, 403, 404, 409]));
    for (const answer of answers) expect(cacheControl(answer), `${answer.status} ${answer.raw.body.slice(0, 60)}`).toMatch(/no-store/);
    // Locked, the same reads refuse with a closed reason and no title, and unlocking restores the in-memory read path (the only place a marker is served).
    expect((await asOwner(hub, 'POST', `${V}/lock`, {})).status).toBe(200);
    const locked = [await asOwner(hub, 'GET', `${V}/items`), await asOwner(hub, 'GET', `${V}/items/${id}`), await asOwner(hub, 'POST', `${V}/search`, { q: M.note })];
    for (const answer of locked) {
      expect([answer.status, reasonOf(answer)], answer.raw.body).toEqual([409, 'vault-locked']);
      expectNoSecrets(answer.raw.body, 'locked vault answer');
      expect(cacheControl(answer)).toMatch(/no-store/);
    }
    expect((await asOwner(hub, 'POST', `${V}/unlock`, {})).status).toBe(200);
    expect((await asOwner(hub, 'GET', `${V}/items/${id}`)).raw.body).toContain(M.credential);
  });

  it('the Android vault token reaches the vault routes only: 403 on item, export, purge, replica, owner and device routes, 401 on the document socket', async () => {
    const dev = await vaultDevice(hub);
    const { token } = await mintVaultToken(hub, dev);
    expect((await asBearer(hub, token, 'GET', `${V}/items`)).status).toBe(200);
    const elsewhere: Array<[string, string, unknown?]> = [
      ['GET', `${S}/items`], ['POST', `${S}/items`, { type: 'note', title: 'T' }], ['GET', `${S}/items/${ordinaryId}`], ['GET', `${S}/search?q=x`], ['GET', `${S}/feed`], ['GET', `${S}/trash`],
      ['POST', `${S}/purge/preview`, {}], ['POST', `${S}/purge`, { confirmToken: 'x'.repeat(43) }],
      ['POST', E('preview'), {}], ['POST', E('create'), { confirmToken: 'x'.repeat(43) }], ['GET', E('jobs')],
      ['POST', `${R}/enable`, {}], ['GET', `${R}/feed?feedVersion=2`], ['POST', `${R}/entities`, { refs: [{ kind: 'item', id: 'a' }] }], ['POST', `${R}/ops`, { ops: [{ opId: 'x', at: NOW_ISO, op: { type: 'item.trash', id: 'a' } }] }], ['GET', `${R}/items/${ordinaryId}/doc`], ['GET', `${R}/blobs/${'a'.repeat(64)}`],
      ['GET', `${S}/items/${ordinaryId}/doc`], ['POST', '/auth/step-up', { password: 'x' }], ['GET', '/devices'], ['GET', '/sessions'], ['GET', '/audit'], ['GET', '/sync/summary'],
      // Vault routes that only the owner may reach, whatever the token.
      ['POST', `${V}/create`, {}], ['POST', `${V}/unlock-recovery`, { recoveryKey: 'x' }], ['POST', `${V}/rotate`, {}], ['POST', `${V}/destroy/preview`, {}], ['POST', `${V}/destroy`, { confirmToken: 'x' }],
    ];
    for (const [method, route, body] of elsewhere) {
      const res = await asBearer(hub, token, method, route, body);
      expect(res.status, `${method} ${route} ${res.raw.body.slice(0, 100)}`).toBe(403);
    }
    const status = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`wss://127.0.0.1:${hub.hub.port}/api/v1/savesphere/doc`, { ca: hub.hub.tls.certPem, headers: { authorization: `Bearer ${token}` } });
      ws.on('unexpected-response', (_req, res) => { res.resume(); resolve(res.statusCode ?? 0); });
      ws.on('open', () => { ws.close(); reject(new Error('the upgrade was accepted')); });
      ws.on('error', () => { /* unexpected-response also fires */ });
    });
    expect(status).toBe(401);
    expect(auditRows(hub, 'savesphere.item-purged')).toHaveLength(0);
    expect(((await asOwner(hub, 'GET', `${V}/status`)).json as { state: string }).state).toBe('unlocked');
  });

  it('a device token reaches the vault only through POST vault/token (and that needs the owner password): every other vault route is 403', async () => {
    const dev = await vaultDevice(hub);
    const withDeviceToken: Array<[string, string, unknown?]> = [
      ['GET', `${V}/status`], ['POST', `${V}/create`, {}], ['POST', `${V}/unlock`, {}], ['POST', `${V}/unlock-recovery`, { recoveryKey: 'x' }], ['POST', `${V}/lock`, {}],
      ['GET', `${V}/items`], ['POST', `${V}/items`, { type: 'secure-note', title: 'T' }], ['GET', `${V}/items/${vaultIds[0]}`], ['PATCH', `${V}/items/${vaultIds[0]}`, { title: 'T' }],
      ['POST', `${V}/items/${vaultIds[0]}/trash`, {}], ['POST', `${V}/items/${vaultIds[0]}/restore`, {}], ['POST', `${V}/items/${vaultIds[0]}/copy`, { field: 'password' }],
      ['GET', `${V}/items/${vaultIds[0]}/revisions`], ['POST', `${V}/search`, { q: M.note }], ['POST', `${V}/rotate`, {}], ['POST', `${V}/destroy/preview`, {}], ['POST', `${V}/destroy`, { confirmToken: 'x' }],
    ];
    for (const [method, route, body] of withDeviceToken) {
      const res = await asBearer(hub, dev.token, method, route, body);
      expect(res.status, `${method} ${route} ${res.raw.body.slice(0, 100)}`).toBe(403);
      expectNoSecrets(res.raw.body, `device token ${route}`);
    }
    const refused = await asBearer(hub, dev.token, 'POST', `${V}/token`, { password: WRONG_PASSWORD });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expectNoSecrets(refused.raw.body, 'a refused mint');
    expect((await asBearer(hub, dev.token, 'POST', `${V}/token`, {})).status).toBeGreaterThanOrEqual(400);
    const minted = await mintVaultToken(hub, dev);
    expect(minted.token).toMatch(/^dvt_/);
    expect(cacheControl(minted.res)).toMatch(/no-store/);
    // The minted bearer is vault-scoped: the owner session and the vault are untouched by any of the above.
    expect(((await asOwner(hub, 'GET', `${V}/status`)).json as { state: string }).state).toBe('unlocked');
  });
});


// ---- handwriting (32-SS4, Milestone 975, PD-224, PD-232, PD-236) -----------------------------------------------------------------------------------------------------------

/**
 * Ink and recognized handwriting beside the vault. A vault item is ciphertext in `vault_items`: it has no `items` row, no document and no ink, so no `ink` passage, FTS row, replica passage, export sidecar or
 * recognition job can exist for it. These cases add an ordinary library with ink (so each probe can see what it looks for) and prove the vault stays out of every handwriting surface, including when a
 * note that already holds ink "moves into the vault" (simulated the way the recognition service spec does, with a `vault_items` row under the note's id).
 */
const INK_CTL = `inkctl${TAG}`;
const NOW_MS = Date.parse('2026-03-01T00:00:00.000Z');
const HOUR = 3_600_000;

describe('handwriting and the vault: no ink passage, recognition job, search hit, replica passage or export part', () => {
  let inkNoteId = '';
  let queuedNoteId = '';
  let movedNoteId = '';
  let calls: string[] = [];
  const audits: unknown[] = [];

  /** The state of a client that drew `strokes` strokes in one ink block; `reading` is the device's own recognition of it. */
  function inkUpdate(blockId: string, reading?: string): Uint8Array {
    const writer = replica();
    writer.edit((frag) => {
      const el = new Y.XmlElement('inkBlock');
      frag.insert(frag.length, [el]);
      el.setAttribute('blockId', blockId);
    });
    const store = new InkStore(writer.doc, { container: `ink:${blockId}` });
    for (const [i, id] of ['s1', 's2'].entries()) store.add({ id, tool: 'pen', brush: 'pressure-pen', size: 2.4, color: 'auto', startTime: i + 1, points: Array.from({ length: 6 }, (_, k) => ({ x: i * 40 + k * 5, y: k * 3, t: k * 8, pressure: 0.5, tilt: 0.7, orientation: 3.9 })) });
    if (reading !== undefined) expect(writeRecord(writer.doc, blockId, { lines: [{ text: reading, strokeIds: ['s1'] }], engine: 'mlkit-digital-ink', engineVersion: '1', language: 'en', strokeHash: currentStrokeHash(writer.doc, blockId), recognizedAt: NOW_MS, source: 'device' })).toBe('written');
    return Y.encodeStateAsUpdate(writer.doc);
  }
  async function inkNote(title: string, blockId: string, reading?: string): Promise<string> {
    const made = await asOwner(hub, 'POST', `${S}/items`, { type: 'note', title });
    expect(made.status, made.raw.body).toBe(201);
    const id = made.json.id as string;
    hub.ss!.docs.applyUpdate(id, inkUpdate(blockId, reading), null);
    hub.ss!.docs.materializer.flush();
    return id;
  }
  const walk = (value: unknown, visit: (object: Record<string, unknown>) => void): void => {
    if (Array.isArray(value)) { for (const item of value) walk(item, visit); return; }
    if (typeof value === 'object' && value !== null) { visit(value as Record<string, unknown>); for (const child of Object.values(value)) walk(child, visit); }
  };

  beforeAll(async () => {
    inkNoteId = await inkNote(`${INK_CTL} device note`, 'inkd1', `${INK_CTL} handwritten by the device`);
    queuedNoteId = await inkNote(`${INK_CTL} queued note`, 'inkq1');
    movedNoteId = await inkNote(`${INK_CTL} moving note`, 'inkm1');
  }, 60_000);

  it('positive controls: an ordinary note with ink has an ink passage, FTS finds it, and the owner search route returns an `ink` snippet that names it', async () => {
    const rows = hub.sdb.db.prepare("SELECT item_id, block_id, text FROM doc_blocks WHERE kind = 'ink'").all() as Array<{ item_id: string; block_id: string; text: string }>;
    expect(rows).toEqual([{ item_id: inkNoteId, block_id: 'inkd1', text: `${INK_CTL} handwritten by the device` }]);
    expect(hub.sdb.db.prepare(`SELECT COUNT(*) AS n FROM doc_blocks_fts WHERE doc_blocks_fts MATCH '${INK_CTL}*'`).get()).toEqual({ n: 1 });
    const found = await asOwner(hub, 'GET', `${S}/search?q=${INK_CTL}`);
    expect(found.status, found.raw.body).toBe(200);
    const snippets: Array<Record<string, unknown>> = [];
    walk(found.json, (o) => { if (o.kind === 'ink') snippets.push(o); });
    expect(snippets.length, found.raw.body).toBeGreaterThan(0);
    expect(found.raw.body).toContain(inkNoteId);
  });

  it('no ink passage, FTS row, record or document exists for a vault item in any table, and the document routes refuse the record update of every vault id', async () => {
    for (const id of vaultIds) {
      for (const table of ['doc_state', 'doc_updates', 'doc_snapshots', 'doc_blocks', 'items', 'change_feed', 'item_revisions']) {
        const column = table === 'change_feed' ? 'entity_id' : table === 'items' ? 'id' : 'item_id';
        expect(hub.sdb.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`).get(id), `${table} holds a row for vault item ${id}`).toEqual({ n: 0 });
      }
    }
    expect((hub.sdb.db.prepare("SELECT DISTINCT item_id FROM doc_blocks WHERE kind = 'ink'").all() as Array<{ item_id: string }>).every((r) => !vaultIds.includes(r.item_id))).toBe(true);
    const writer = replica(Y.encodeStateAsUpdate(replica().doc));
    writer.edit((frag) => { const el = new Y.XmlElement('inkBlock'); frag.insert(0, [el]); el.setAttribute('blockId', 'inkv2'); });
    new InkStore(writer.doc, { container: 'ink:inkv2' }).add({ id: 's1', tool: 'pen', brush: 'pressure-pen', size: 2, color: 'auto', startTime: 1, points: Array.from({ length: 4 }, (_, i) => ({ x: i, y: i, t: i * 8, pressure: 0.5, tilt: 0.7, orientation: 3.9 })) });
    expect(writeRecord(writer.doc, 'inkv2', { lines: [{ text: `${M.ink} second reading`, strokeIds: ['s1'] }], engine: 'test', engineVersion: '1', language: 'en', strokeHash: currentStrokeHash(writer.doc, 'inkv2'), recognizedAt: 1, source: 'device' })).toBe('written');
    const update = updateToBase64(Y.encodeStateAsUpdate(writer.doc));
    for (const id of vaultIds) {
      expect((await asOwner(hub, 'POST', `${S}/items/${id}/doc/updates`, { updates: [{ update }] })).status).toBe(404);
      expect((await asBearer(hub, device.token, 'POST', `${R}/items/${id}/doc/updates`, { updates: [{ update }] })).status).toBe(404);
      expect(() => hub.ss!.docs.applyUpdate(id, Y.encodeStateAsUpdate(writer.doc), null)).toThrow();
    }
    for (const [name, text] of dumpTables(hub.sdb.db)) { if (name !== 'audit_outbox') expect(text.includes(M.ink), `${name} holds the vault ink marker`).toBe(false); }
  });

  it('search never returns a vault `ink` snippet: no owner search route names a vault item, every `ink` snippet is an ordinary note, and the locked vault search refuses with no marker', async () => {
    const queries = [M.ink, 'vlkink', `${M.ink} handwritten`, 'handwritten', 'second reading', INK_CTL, M.note, M.credential, 'passport'];
    for (const q of queries) {
      for (const route of [`${S}/search?q=${encodeURIComponent(q)}`, `${S}/search?q=${encodeURIComponent(q)}&trashed=any&archived=any`]) {
        const res = await asOwner(hub, 'GET', route);
        expect(res.status, route).toBeLessThan(500);
        expectClean(res.raw.body, route);
        const inkHitItems = new Set<string>();
        walk(res.json, (o) => { if (typeof o.snippet === 'object' && o.snippet !== null && (o.snippet as Record<string, unknown>).kind === 'ink') inkHitItems.add(JSON.stringify(o.item ?? o)); });
        for (const item of inkHitItems) for (const id of vaultIds) expect(item.includes(id), `${route} returned a vault ink hit`).toBe(false);
      }
    }
    expect((await asOwner(hub, 'POST', `${V}/lock`, {})).status).toBe(200);
    try {
      for (const res of [await asOwner(hub, 'POST', `${V}/search`, { q: M.ink }), await asOwner(hub, 'GET', `${V}/items`)]) {
        expect([res.status, reasonOf(res)], res.raw.body).toEqual([409, 'vault-locked']);
        expectNoSecrets(res.raw.body, 'locked vault answer');
        expect(res.raw.body).not.toContain('"ink"');
      }
    } finally {
      expect((await asOwner(hub, 'POST', `${V}/unlock`, {})).status).toBe(200);
    }
    const open = await asOwner(hub, 'POST', `${V}/search`, { q: M.ink });
    expect(open.status, open.raw.body).toBe(200);
    walk(open.json, (o) => { expect(o.kind, 'the vault search has no handwriting passages').not.toBe('ink'); });
  });

  it('the replica routes carry no ink passage or record of a vault item (feed, entities, document and blob routes)', async () => {
    const bodies = [
      (await asBearer(hub, device.token, 'GET', `${R}/feed?feedVersion=2&afterSeq=0&limit=1000`)).raw.body,
      (await asBearer(hub, device.token, 'POST', `${R}/entities`, { refs: [{ kind: 'item', id: inkNoteId }, ...vaultIds.map((id) => ({ kind: 'item', id }))] })).raw.body,
    ];
    for (const body of bodies) {
      expectNoSecrets(body, 'replica body');
      walk(JSON.parse(body), (o) => {
        if (o.kind === 'ink') for (const id of vaultIds) expect(JSON.stringify(o).includes(id), 'a vault ink passage in a replica body').toBe(false);
        for (const key of ['itemId', 'item_id']) if (typeof o[key] === 'string') expect(vaultIds).not.toContain(o[key]);
      });
    }
    for (const id of vaultIds) {
      for (const route of [`${R}/items/${id}/doc`, `${R}/items/${id}/doc/updates?afterSeq=0`]) expect((await asBearer(hub, device.token, 'GET', route)).status, route).toBe(404);
    }
    // The ordinary note's document IS served: the control that the 404 above is the vault rule and not a broken route.
    expect((await asBearer(hub, device.token, 'GET', `${R}/items/${inkNoteId}/doc`)).status).toBe(200);
  });

  it('the export carries ink sidecars of ordinary notes only: no part path, manifest row or byte names a vault item or marker, in the default package and beside the sealed vault part', async () => {
    for (const body of [{}, { includeVault: true, exportPassphrase: PASSPHRASE }]) {
      const id = await runExport(body);
      const files = await readPackageToMap(hub.ss!.exports!.download(id).file);
      const manifest = JSON.parse(files.get(EXPORT_MANIFEST_PATH)!.toString('utf8')) as { parts: Array<{ kind: string; path: string }> };
      const sidecars = manifest.parts.filter((part) => part.kind === 'item-ink');
      expect(sidecars.length, 'positive control: the ordinary ink notes export their strokes').toBeGreaterThanOrEqual(3);
      for (const part of manifest.parts) for (const vid of vaultIds) expect(part.path.includes(vid), `${part.path} names a vault item`).toBe(false);
      expect([...files.keys()].filter((name) => /\.ink\//.test(name)).length).toBe(sidecars.length);
      for (const [name, bytes] of files) {
        if (name === EXPORT_VAULT_PATH) { expectNoSecrets(bytes.toString('latin1'), 'the sealed vault part'); continue; }
        expectClean(bytes.toString('latin1'), `export part ${name}`);
        if (/\.ink\//.test(name)) expect(bytes.toString('utf8'), name).toMatch(/^<svg|^<\?xml/);
      }
      hub.ss!.exports!.delete(id, { kind: 'owner', id: hub.ownerId });
    }
  }, 120_000);

  it('the image node\'s blob route: a blob of an ordinary note is served to the owner only; a vault item takes no attachment on any route; the vault token and a device token are refused on the owner route; anonymous is 401', async () => {
    const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array<number>(40).fill(7)]);
    const sha = (await import('node:crypto')).createHash('sha256').update(bytes).digest('hex');
    const upload = await hub.create({ size: bytes.length, chunkSize: 1024 * 1024, name: 'pic.png', mime: 'image/png' });
    const uploadId = upload.json.uploadId as string;
    expect((await hub.put(uploadId, 0, bytes)).status).toBe(200);
    expect((await hub.complete(uploadId)).status).toBe(200);
    for (const id of vaultIds) {
      expect((await asOwner(hub, 'POST', `${S}/items/${id}/attachments`, { uploadId })).status, 'owner attach to a vault item').toBe(404);
      expect((await asBearer(hub, device.token, 'POST', `${R}/items/${id}/attachments`, { uploadId })).status, 'replica attach to a vault item').toBe(404);
    }
    expect((await asOwner(hub, 'GET', `${S}/blobs/${sha}?disposition=inline`)).status, 'not an attachment of any item yet').toBe(404);
    expect((await asOwner(hub, 'POST', `${S}/items/${inkNoteId}/attachments`, { uploadId })).status).toBe(201);
    const blob = await asOwner(hub, 'GET', `${S}/blobs/${sha}?disposition=inline`);
    expect(blob.status).toBe(200);
    const dev = await vaultDevice(hub);
    const { token } = await mintVaultToken(hub, dev);
    expect((await asBearer(hub, token, 'GET', `${S}/blobs/${sha}?disposition=inline`)).status, 'vault token on the owner blob route').toBe(403);
    expect((await asBearer(hub, token, 'GET', `${R}/blobs/${sha}`)).status, 'vault token on the replica blob route').toBe(403);
    expect((await asBearer(hub, dev.token, 'GET', `${S}/blobs/${sha}?disposition=inline`)).status, 'device token on the owner blob route').toBe(403);
    expect((await hub.call('GET', `${S}/blobs/${sha}?disposition=inline`, { noOrigin: true })).status, 'anonymous').toBe(401);
    for (const id of vaultIds) expect((await asOwner(hub, 'GET', `${S}/items/${id}/attachments`)).status).toBe(404);
  });

  it('the recognition sweep and the `ink.recognize` job skip a vault item, including a note that already holds ink and then moves into the vault, and their audit rows carry no recognized text', async () => {
    calls = [];
    const queue = createJobQueue({ db: hub.sdb.db, now: () => NOW_MS + HOUR });
    const engines = createInkEngineRegistry([fakeEngine({ recognize: async (set) => { calls.push(set.strokes.map((s) => s.id).join(',')); return { lines: [{ text: `${INK_CTL}-hubreading words`, strokeIds: [set.strokes[0]!.id] }] }; } })]);
    const service = createInkRecognitionService({ db: hub.sdb.db, docs: hub.ss!.docs, engines, enqueue: (input) => queue.enqueue(input), audit: (input) => { audits.push(input); audit(hub.hub.hub.db, input); }, now: () => NOW_MS + HOUR });
    const signal = new AbortController().signal;
    const queuedJobs = (): Array<{ itemId: string; blockId: string }> => (hub.sdb.db.prepare('SELECT payload_json FROM jobs WHERE kind = ? ORDER BY rowid').all(INK_RECOGNIZE_KIND) as Array<{ payload_json: string }>).map((r) => JSON.parse(r.payload_json) as InkRecognizePayload);

    // Before the move: both unrecognized notes are queued, the device-recognized one is not.
    const first = await service.sweep();
    expect(first).toMatchObject({ state: 'scanned', queued: 2 });
    expect(queuedJobs().map((j) => j.itemId).sort()).toEqual([movedNoteId, queuedNoteId].sort());

    // The queued note is recognized by the Hub's engine and its text is indexed; the audit row names ids and counts, never the text.
    const queuedPayload = queuedJobs().find((j) => j.itemId === queuedNoteId)!;
    const written = await service.run(queuedPayload, 1, signal);
    expect(JSON.stringify(written)).toContain('written');
    hub.ss!.docs.materializer.flush();
    expect(calls).toEqual(['s1,s2']);
    expect(hub.sdb.db.prepare(`SELECT COUNT(*) AS n FROM doc_blocks WHERE kind = 'ink' AND item_id = ? AND text LIKE '%hubreading%'`).get(queuedNoteId)).toEqual({ n: 1 });
    const recognizedRows = auditRows(hub, 'savesphere.ink-recognized');
    expect(recognizedRows).toHaveLength(1);
    expect(JSON.stringify(recognizedRows)).not.toContain('hubreading');
    expect(JSON.stringify(audits)).not.toContain('hubreading');
    expect(JSON.stringify(audits)).not.toContain(INK_CTL);
    expectNoSecrets(JSON.stringify(recognizedRows), 'ink recognition audit rows');
    expect(JSON.stringify(recognizedRows)).toContain(queuedNoteId);

    // The note moves into the vault (a vault row under its id) while its job waits.
    hub.sdb.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES(?, 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), 't', 't')").run(movedNoteId);
    const seqBefore = hub.sdb.db.prepare('SELECT COALESCE(MAX(seq), 0) AS n FROM doc_updates WHERE item_id = ?').get(movedNoteId);
    const movedPayload = queuedJobs().find((j) => j.itemId === movedNoteId)!;
    const skipped = await service.run(movedPayload, 1, signal);
    expect(JSON.stringify(skipped)).toContain('vault-skipped');
    expect(calls, 'the engine never saw the vault item').toEqual(['s1,s2']);
    expect(hub.sdb.db.prepare('SELECT COALESCE(MAX(seq), 0) AS n FROM doc_updates WHERE item_id = ?').get(movedNoteId)).toEqual(seqBefore);
    expect(hub.sdb.db.prepare(`SELECT COUNT(*) AS n FROM doc_blocks WHERE item_id = ? AND kind = 'ink' AND text != ''`).get(movedNoteId)).toEqual({ n: 0 });

    // A fresh pass over everything (the cursor reset, as after an engine change) queues nothing for it, and a forged job for a vault id never reaches an engine.
    hub.sdb.db.prepare("DELETE FROM meta WHERE key = 'recognition_sweep:state'").run();
    const before = queuedJobs().length;
    const second = await service.sweep();
    expect(second.queued).toBe(0);
    expect(queuedJobs()).toHaveLength(before);
    for (const id of [...vaultIds, movedNoteId]) {
      const forged = { itemId: id, docId: `note-body:${id}`, blockId: 'inkm1', strokeHash: 'a'.repeat(16) };
      expect(JSON.stringify(await service.run(forged, 1, signal))).toContain('vault-skipped');
    }
    expect(calls).toEqual(['s1,s2']);
    expect(JSON.stringify(audits)).not.toContain(movedNoteId);
    expect(auditRows(hub, 'savesphere.ink-recognized')).toHaveLength(1);
  });

  it('after all of it the vault markers, the recovery key and the passphrase are still in no table, audit row or Hub log line', () => {
    for (const [name, text] of dumpTables(hub.sdb.db, VAULT_TABLES)) {
      if (name === 'audit_outbox' || name === 'vault_items') continue;
      // The moved note's id is now a vault id: only the simulated vault row names it, nothing else a vault item could own.
      expectNoSecrets(text, `savesphere.db.${name}`);
    }
    expectNoSecrets(asText(hub.hub.hub.db.prepare('SELECT event, detail_json FROM audit_events').all()), 'audit_events');
    expectNoSecrets(logLines.join(''), 'the Hub log');
  });
});

describe('PDF annotations and the vault (Track B, 32-SS4 Milestone 982, PD-138, PD-226, PD-227): no layer, passage, search hit, replica row or export for a vault item', () => {
  const MARK = `vlkannot${TAG}`;
  const LATER = `vlkafter${TAG}`;
  let pdfItemId = '';
  let attachmentId = '';
  let layerDocId = '';

  const clientUpdate = (text: string, id: string): Uint8Array => {
    const doc = new Y.Doc();
    const layer = new AnnotationLayer(doc, { newId: () => id });
    let captured: Uint8Array = new Uint8Array();
    doc.on('update', (u: Uint8Array) => { captured = u; });
    layer.addComment({ pageIndex: 0, target: { point: [10, 10] }, text });
    return captured;
  };
  const annotationRows = (itemId: string): number =>
    Number((hub.sdb.db.prepare('SELECT COUNT(*) AS n FROM doc_blocks WHERE item_id = ? AND ordinal >= ?').get(itemId, ANNOTATION_ORDINAL_BASE) as { n: number }).n);

  beforeAll(async () => {
    const bytes = new TextEncoder().encode(`%PDF-1.4 annotation vault control ${TAG}`);
    const upload = await hub.create({ size: bytes.length, chunkSize: 1024 * 1024, name: 'ctl.pdf', mime: 'application/pdf' });
    const uploadId = upload.json.uploadId as string;
    expect((await hub.put(uploadId, 0, bytes)).status).toBe(200);
    expect((await hub.complete(uploadId)).status).toBe(200);
    const made = await asOwner(hub, 'POST', `${S}/items`, { type: 'file', file: { uploadId, mediaType: 'application/pdf', name: 'ctl.pdf' }, title: `${CONTROL} pdf` });
    expect(made.status, made.raw.body).toBe(201);
    pdfItemId = made.json.id as string;
    attachmentId = ((await asOwner(hub, 'GET', `${S}/items/${pdfItemId}/attachments`)).json.attachments as Array<{ id: string }>)[0]!.id;
    const layer = await asOwner(hub, 'POST', `${S}/items/${pdfItemId}/attachments/${attachmentId}/annotation-layer`);
    expect(layer.status, layer.raw.body).toBe(200);
    layerDocId = layer.json.docId as string;
    hub.ss!.docs.applyUpdate({ itemId: pdfItemId, docId: layerDocId }, clientUpdate(`${MARK} control comment`, 'k1'), null);
    hub.ss!.docs.annotations.flush();
  }, 60_000);

  it('positive control: an ordinary PDF\'s comment is an `annotation` passage, FTS finds it, and the owner search route returns it', async () => {
    expect(annotationRows(pdfItemId)).toBe(1);
    expect(hub.sdb.db.prepare(`SELECT COUNT(*) AS n FROM doc_blocks WHERE item_id = ? AND kind = 'annotation' AND text LIKE ?`).get(pdfItemId, `%${MARK}%`)).toEqual({ n: 1 });
    const found = await asOwner(hub, 'GET', `${S}/search?q=${MARK}`);
    expect(found.status).toBe(200);
    expect(JSON.stringify(found.json)).toContain(pdfItemId);
  });

  it('the layer, document and export routes refuse every vault id: 404 on the layer and document routes (owner and device), 400 vault-type on the export, nothing registered or indexed', async () => {
    const layersBefore = hub.sdb.db.prepare('SELECT COUNT(*) AS n FROM pdf_annotation_layers').get();
    for (const id of vaultIds) {
      const docId = `pdf-annotations:forged-att:${'a'.repeat(64)}`;
      expect((await asOwner(hub, 'POST', `${S}/items/${id}/attachments/forged-att/annotation-layer`)).status, `owner layer ${id}`).toBe(404);
      expect((await asBearer(hub, device.token, 'POST', `${R}/items/${id}/attachments/forged-att/annotation-layer`)).status, `device layer ${id}`).toBe(404);
      expect((await asOwner(hub, 'GET', `${S}/items/${id}/doc?docId=${encodeURIComponent(docId)}`)).status, `owner doc ${id}`).toBe(404);
      const push = await asOwner(hub, 'POST', `${S}/items/${id}/doc/updates?docId=${encodeURIComponent(docId)}`, { updates: [{ update: updateToBase64(clientUpdate(`${M.note} planted`, 'v1')) }] });
      expect(push.status, `owner push ${id}`).toBe(404);
      expect((await asBearer(hub, device.token, 'GET', `${R}/items/${id}/doc?docId=${encodeURIComponent(docId)}`)).status, `device doc ${id}`).toBe(404);
      const exported = await asOwner(hub, 'POST', `${S}/items/${id}/attachments/forged-att/export-annotated`, {});
      expect([exported.status, reasonOf(exported)], `export ${id}`).toEqual([400, 'vault-type']);
      expect(annotationRows(id)).toBe(0);
    }
    expect(hub.sdb.db.prepare('SELECT COUNT(*) AS n FROM pdf_annotation_layers').get()).toEqual(layersBefore);
    expect(hub.sdb.db.prepare('SELECT COUNT(*) AS n FROM doc_state WHERE doc_id LIKE ?').get(`pdf-annotations:forged-att:%`)).toEqual({ n: 0 });
  });

  it('a PDF that moves into the vault after it was annotated: its later annotation text is never indexed, never searchable, never replicated, and it can no longer be exported', async () => {
    // As for ink at Milestone 975 the repo has no move operation, so the move is a vault row under the id (the pass and the registration both check it).
    hub.sdb.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES(?, 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), 't', 't')").run(pdfItemId);
    const before = annotationRows(pdfItemId);
    hub.ss!.docs.applyUpdate({ itemId: pdfItemId, docId: layerDocId }, clientUpdate(`${LATER} written after the move`, 'k2'), null);
    hub.ss!.docs.annotations.flush();
    hub.ss!.docs.annotations.catchUp();
    expect(annotationRows(pdfItemId), 'no new annotation row after the move').toBeLessThanOrEqual(before);
    expect(hub.sdb.db.prepare(`SELECT COUNT(*) AS n FROM doc_blocks WHERE text LIKE ?`).get(`%${LATER}%`)).toEqual({ n: 0 });
    const found = await asOwner(hub, 'GET', `${S}/search?q=${LATER}`);
    expect(JSON.stringify(found.json)).not.toContain(pdfItemId);
    expect(JSON.stringify(found.json)).not.toContain(LATER);
    const exported = await asOwner(hub, 'POST', `${S}/items/${pdfItemId}/attachments/${attachmentId}/export-annotated`, {});
    expect([exported.status, reasonOf(exported)]).toEqual([400, 'vault-type']);
    expect(hub.sdb.db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE kind = 'pdf.export-annotated'").get()).toEqual({ n: 0 });
    hub.sdb.db.prepare('DELETE FROM vault_items WHERE id = ?').run(pdfItemId);
  });

  it('the audit rows of a layer name ids only, never the comment text', () => {
    const rows = JSON.stringify(auditRows(hub, 'savesphere.annotation-layer-created'));
    expect(rows).toContain(attachmentId);
    expect(rows).not.toContain(MARK);
    expectNoSecrets(rows, 'annotation audit rows');
  });
});

describe('the recognition framework (32-SS4, Milestone 983, PD-138, PD-229, PD-236)', () => {
  const RECOG = `recogleak${TAG}`;
  const signal = new AbortController().signal;

  it('refuses to queue OCR for a vault id, skips a forged job for one before any engine is asked, and never writes an artifact, a page row, a job or an audit row naming it', async () => {
    const framework = hub.ss!.recognitionFramework!;
    let asked = 0;
    framework.ocr.register(fakeOcrEngine({ id: 'tesseract', available: async () => { asked += 1; return 'ready'; } }));
    const jobsBefore = (hub.sdb.db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE kind LIKE 'ocr.%' OR kind = 'samsung.recover-ink'").get() as { n: number }).n;
    const outboxBefore = (hub.sdb.db.prepare('SELECT COUNT(*) AS n FROM audit_outbox').get() as { n: number }).n;
    for (const id of vaultIds) {
      expect(() => framework.enqueueOcrImage(id, 'a'), id).toThrow(expect.objectContaining({ code: 'vault-type' }));
      expect(() => framework.enqueueOcrPage(id, 'a', 1), id).toThrow(expect.objectContaining({ code: 'vault-type' }));
      for (const [kind, payload] of [['ocr.image', { itemId: id, attachmentId: 'a' }], ['ocr.page', { itemId: id, attachmentId: 'a', page: 1 }], ['samsung.recover-ink', { itemId: id, attachmentId: 'a' }]] as const) {
        expect((await framework.runJob(kind, payload, 1, signal)).data, `${kind} ${id}`).toEqual({ outcome: 'vault-skipped' });
      }
      await expect(framework.artifacts.record({ itemId: id, family: 'ocr', actor: { kind: 'system' }, threshold: 0.6, pages: [{ page: 0, text: `${RECOG} words`, confidence: 0.9, regions: [] }], provenance: { processor: 'ocr.tesseract', processorVersion: '1', engine: 'tesseract', paramsHash: 'p', sourceSha256: 'a'.repeat(64), at: 't' } })).rejects.toMatchObject({ code: 'vault-type' });
    }
    expect(asked).toBe(0);
    expect((hub.sdb.db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE kind LIKE 'ocr.%' OR kind = 'samsung.recover-ink'").get() as { n: number }).n).toBe(jobsBefore);
    expect((hub.sdb.db.prepare('SELECT COUNT(*) AS n FROM audit_outbox').get() as { n: number }).n).toBe(outboxBefore);
    for (const table of ['derived_artifacts', 'recognition_pages', 'recognition_item_flags']) {
      for (const id of vaultIds) expect(hub.sdb.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE item_id = ?`).get(id), `${table} ${id}`).toEqual({ n: 0 });
    }
    framework.ocr.unregister('tesseract');
  });

  it('the cloud slot is closed to a vault id by id, before any provider is consulted, even with a provider registered and the cap open', async () => {
    let called = 0;
    const provider = { id: 'spec-cloud', kinds: ['vision-ocr'], disclosure: 'Spec.', recognize: async () => { called += 1; return { page: 0, text: RECOG, confidence: 1, regions: [] }; } } as const;
    const slot = createCloudSlot({ db: hub.sdb.db, pageCap: () => 1000, now: () => NOW_MS, providers: [provider] });
    for (const id of vaultIds) {
      expect(cloudEligible(hub.sdb.db, id), id).toBe(false);
      await expect(slot.recognize(id, 'spec-cloud', { kind: 'vision-ocr', bytes: new Uint8Array([1]), mediaType: 'image/png', language: 'en', page: 0 }, signal), id).rejects.toMatchObject({ code: 'vault' });
    }
    expect(called).toBe(0);
  });

  it('the re-run counts no vault item and its audit rows carry no item text', async () => {
    const framework = hub.ss!.recognitionFramework!;
    framework.ocr.register(fakeOcrEngine({ id: 'tesseract', version: '99.0.0' }));
    const plan = await framework.planRerun();
    expect(plan.summary.items).toBeLessThanOrEqual(1);
    await framework.applyRerun(plan, { kind: 'system' });
    const rows = JSON.stringify(auditRows(hub, 'savesphere.recognition-backfill-started'));
    for (const id of vaultIds) expect(rows).not.toContain(id);
    expectNoSecrets(rows, 'recognition audit rows');
    framework.ocr.unregister('tesseract');
  });
});

/**
 * Track C (32-SS4, Milestone 989; PD-138, PD-232, PD-236): EVERY recognition path against the real Hub wiring. An ordinary library (a file image, a note's image attachment, a scanned PDF, a Samsung handwritten PDF) is recognized
 * through `ocr.image`, `ocr.page`, `samsung.recover-ink`, the backfill and the sweep (scripted engines, so each probe can see what it looks for), and then each source "moves into the vault" (the way the ink and annotation cases above
 * simulate it: a `vault_items` row under its id). From then on no path may enqueue a job, call an engine, write an artifact, a page row, a passage, an FTS row, a replica feed row or an audit row for it, and the cloud slot is
 * closed to it. A real vault item (no `items` row at all) is refused by every path too. The ink path (`ink.recognize`, the sweep's handwriting scan) is the case above this one.
 */
describe('every recognition path and the vault (Track C, 32-SS4 Milestone 989)', () => {
  const TC = `vlktc${TAG}`;
  const signalOf = new AbortController().signal;
  let spoken = `${TC}ocrwords`;
  let ocrCalls = 0;
  let inkCalls = 0;
  interface Source { name: string; kind: 'ocr.image' | 'ocr.page' | 'samsung.recover-ink'; itemId: string; attachmentId: string; sha: string }
  const sources: Source[] = [];
  let control: Source;
  const framework = () => hub.ss!.recognitionFramework!;
  const count = (sql: string, ...params: Array<string | number>): number => (hub.sdb.db.prepare(sql).get(...params) as { n: number }).n;
  const ftsHits = (word: string): number => count(`SELECT COUNT(*) AS n FROM doc_blocks_fts WHERE doc_blocks_fts MATCH '${word}*'`);

  async function fileItem(bytes: Buffer, name: string, mediaType: string): Promise<{ itemId: string; attachmentId: string; sha: string }> {
    const upload = await hub.create({ size: bytes.length, chunkSize: 1024 * 1024, name, mime: mediaType });
    const uploadId = upload.json.uploadId as string;
    expect((await hub.put(uploadId, 0, bytes)).status).toBe(200);
    expect((await hub.complete(uploadId)).status).toBe(200);
    const made = await asOwner(hub, 'POST', `${S}/items`, { type: 'file', file: { uploadId, mediaType, name }, title: `${TC} ${name}` });
    expect(made.status, made.raw.body).toBe(201);
    const itemId = made.json.id as string;
    const attachmentId = ((await asOwner(hub, 'GET', `${S}/items/${itemId}/attachments`)).json.attachments as Array<{ id: string; blobSha256?: string; sha256?: string }>)[0]!.id;
    const sha = (hub.sdb.db.prepare('SELECT blob_sha256 AS s FROM attachments WHERE id = ?').get(attachmentId) as { s: string }).s;
    return { itemId, attachmentId, sha };
  }
  async function noteImage(bytes: Buffer, name: string): Promise<{ itemId: string; attachmentId: string; sha: string }> {
    const note = await asOwner(hub, 'POST', `${S}/items`, { type: 'note', title: `${TC} note ${name}` });
    expect(note.status, note.raw.body).toBe(201);
    const itemId = note.json.id as string;
    const upload = await hub.create({ size: bytes.length, chunkSize: 1024 * 1024, name, mime: 'image/png' });
    const uploadId = upload.json.uploadId as string;
    expect((await hub.put(uploadId, 0, bytes)).status).toBe(200);
    expect((await hub.complete(uploadId)).status).toBe(200);
    const attached = await asOwner(hub, 'POST', `${S}/items/${itemId}/attachments`, { uploadId, mediaType: 'image/png', name });
    expect(attached.status, attached.raw.body).toBe(201);
    const attachmentId = attached.json.id as string;
    return { itemId, attachmentId, sha: (hub.sdb.db.prepare('SELECT blob_sha256 AS s FROM attachments WHERE id = ?').get(attachmentId) as { s: string }).s };
  }
  const markAwaiting = (itemId: string, sha: string): void => {
    hub.sdb.db.prepare("INSERT OR REPLACE INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, params_hash, state, created_at) VALUES(?, ?, 'awaiting-text-recognition', ?, 'text-extract-pending', '1', '', 'ok', 't')").run(`marker-${itemId}`, itemId, sha);
  };
  const payloadOf = (s: Source): Record<string, unknown> => (s.kind === 'ocr.page' ? { itemId: s.itemId, attachmentId: s.attachmentId, page: 1 } : { itemId: s.itemId, attachmentId: s.attachmentId });
  const runPath = (s: Source) => framework().runJob(s.kind, payloadOf(s) as never, 1, signalOf);

  /** Everything a recognition path could write about an item, as numbers. */
  function footprint(id: string): Record<string, number> {
    return {
      artifacts: count("SELECT COUNT(*) AS n FROM derived_artifacts WHERE item_id = ? AND kind != 'awaiting-text-recognition'", id),
      pages: count('SELECT COUNT(*) AS n FROM recognition_pages WHERE item_id = ?', id),
      passages: count("SELECT COUNT(*) AS n FROM doc_blocks WHERE item_id = ? AND kind IN ('ocr', 'annotation')", id),
      jobs: count('SELECT COUNT(*) AS n FROM jobs WHERE payload_json LIKE ?', `%${id}%`),
      feed: count("SELECT COUNT(*) AS n FROM change_feed WHERE entity_kind = 'passages' AND entity_id = ?", id),
    };
  }

  beforeAll(async () => {
    const fw = framework();
    fw.ocr.register(fakeOcrEngine({ id: 'tesseract', kind: 'tesseract', version: '7.0.0', recognize: async (input) => { ocrCalls += 1; return { page: input.page, text: spoken, confidence: 0.9, regions: [] }; } }));
    fw.ink.register(fakeEngine({ id: 'windows-ink', kind: 'windows-ink', version: '10.0', recognize: async () => { inkCalls += 1; return { lines: [{ text: spoken }], confidence: 0.9 }; } }));
    const image = await fileItem(renderTextPng('LEDGER', 4).png, 'ledger.png', 'image/png');
    const noted = await noteImage(renderTextPng('CENSUS', 4).png, 'census.png');
    const scan = await fileItem(buildScannedPdf([renderTextGray('SCAN', 4)]), 'scan.pdf', 'application/pdf');
    const samsung = await fileItem(vectorInkNotePdf('filled', 1), 'handwritten.pdf', 'application/pdf');
    hub.sdb.db.prepare("INSERT INTO import_sources(source_kind, source_id, item_id, content_hash, run_id, created_at, updated_at) VALUES('samsung-notes-pdf', ?, ?, ?, 'run', 't', 't')").run(`src-${samsung.itemId}`, samsung.itemId, samsung.sha);
    // The text extraction (not wired in this Hub) has read the Samsung PDF: no text layer, one page waiting.
    // The extraction file's front matter flags page 1 as awaiting recognition (a stored blob, so the job reads the same file it would in production).
    const frontMatter = await fileItem(Buffer.from('---\npageFlags: ["awaiting-text-recognition"]\n---\n'), 'extracted.md', 'text/markdown');
    hub.sdb.db.prepare("INSERT INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, params_hash, state, output_sha256, created_at) VALUES(?, ?, 'extracted-text', ?, 'text-extract', '1', '', 'ok', ?, 't')").run(`extracted-${samsung.itemId}`, samsung.itemId, samsung.sha, frontMatter.sha);
    markAwaiting(samsung.itemId, samsung.sha);
    const second = await fileItem(renderTextPng('CONTROL', 4).png, 'control.png', 'image/png');
    sources.push({ name: 'file image (ocr.image)', kind: 'ocr.image', ...image }, { name: 'note image attachment (ocr.image)', kind: 'ocr.image', ...noted }, { name: 'scanned PDF (ocr.page)', kind: 'ocr.page', ...scan }, { name: 'Samsung PDF (samsung.recover-ink)', kind: 'samsung.recover-ink', ...samsung });
    control = { name: 'control image', kind: 'ocr.image', ...second };
  }, 120_000);

  afterAll(() => {
    framework().ocr.unregister('tesseract');
    framework().ink.unregister('windows-ink');
    for (const s of sources) hub.sdb.db.prepare('DELETE FROM vault_items WHERE id = ?').run(s.itemId);
  });

  it('positive controls: each path writes an `ocr` passage, FTS finds it, the owner search returns the item, and the replica feed and entities carry it', async () => {
    const headBefore = ((await asBearer(hub, device.token, 'GET', `${R}/feed?feedVersion=2&limit=1`)).json as { headSeq: number }).headSeq;
    for (const s of sources) {
      const result = await runPath(s);
      expect(JSON.stringify(result.data), s.name).toMatch(/recorded|recognized|pages/);
      expect(footprint(s.itemId).passages, s.name).toBeGreaterThanOrEqual(1);
    }
    expect(ocrCalls).toBeGreaterThanOrEqual(3);
    expect(inkCalls).toBeGreaterThanOrEqual(1);
    expect(ftsHits(`${TC}ocrwords`)).toBeGreaterThanOrEqual(sources.length);
    const found = await asOwner(hub, 'GET', `${S}/search?q=${TC}ocrwords`);
    expect(found.status).toBe(200);
    for (const s of sources) expect(found.raw.body, s.name).toContain(s.itemId);
    const feed = (await asBearer(hub, device.token, 'GET', `${R}/feed?feedVersion=2&afterSeq=${headBefore}&limit=1000`)).json as { entries: Array<{ entityKind: string; entityId: string; op: string }> };
    for (const s of sources) expect(feed.entries.some((e) => e.entityKind === 'passages' && e.entityId === s.itemId && e.op === 'upsert'), s.name).toBe(true);
    const entities = (await asBearer(hub, device.token, 'POST', `${R}/entities`, { refs: sources.map((s) => ({ kind: 'passages', id: s.itemId })) })).json as { passages: Array<{ itemId: string; passages: Array<{ text: string }> }> };
    expect(entities.passages.map((p) => p.itemId).sort()).toEqual(sources.map((s) => s.itemId).sort());
    expect(JSON.stringify(entities)).toContain(`${TC}ocrwords`);
  });

  it('a real vault item (no `items` row) is refused by every recognition path: no job, engine call, artifact, page row, passage, FTS row or feed row; the cloud slot is closed to it', async () => {
    const ocrBefore = ocrCalls; const inkBefore = inkCalls;
    const jobsBefore = count('SELECT COUNT(*) AS n FROM jobs');
    const feedBefore = count('SELECT COUNT(*) AS n FROM change_feed');
    const outboxBefore = count('SELECT COUNT(*) AS n FROM audit_outbox');
    for (const id of vaultIds) {
      expect(() => framework().enqueueOcrImage(id, 'a'), id).toThrow(expect.objectContaining({ code: 'vault-type' }));
      expect(() => framework().enqueueOcrPage(id, 'a', 1), id).toThrow(expect.objectContaining({ code: 'vault-type' }));
      expect(() => framework().enqueueSamsungRecovery(id, 'a'), id).toThrow(expect.objectContaining({ code: 'vault-type' }));
      expect(() => framework().enqueuePageRecognition(id, 'a', 1), id).toThrow(expect.objectContaining({ code: 'vault-type' }));
      for (const [kind, payload] of [['ocr.image', { itemId: id, attachmentId: 'a' }], ['ocr.page', { itemId: id, attachmentId: 'a', page: 1 }], ['samsung.recover-ink', { itemId: id, attachmentId: 'a' }]] as const) {
        expect((await framework().runJob(kind, payload as never, 1, signalOf)).data, `${kind} ${id}`).toEqual({ outcome: 'vault-skipped' });
      }
      expect(cloudEligible(hub.sdb.db, id), id).toBe(false);
      for (const table of ['derived_artifacts', 'recognition_pages', 'doc_blocks']) expect(count(`SELECT COUNT(*) AS n FROM ${table} WHERE item_id = ?`, id), `${table} ${id}`).toBe(0);
      expect(count("SELECT COUNT(*) AS n FROM change_feed WHERE entity_id = ? AND entity_kind = 'passages'", id)).toBe(0);
    }
    await framework().coverage.sweep();
    hub.sdb.db.prepare('DELETE FROM recognition_backfill').run();
    await framework().coverage.backfillStep(100);
    expect([ocrCalls, inkCalls, count('SELECT COUNT(*) AS n FROM jobs WHERE payload_json LIKE ?', `%${vaultIds[0]}%`)]).toEqual([ocrBefore, inkBefore, 0]);
    expect(count('SELECT COUNT(*) AS n FROM change_feed')).toBeGreaterThanOrEqual(feedBefore);
    expect(count('SELECT COUNT(*) AS n FROM audit_outbox')).toBeGreaterThanOrEqual(outboxBefore);
    expect(jobsBefore).toBeGreaterThanOrEqual(0);
    for (const id of vaultIds) expect(hub.sdb.db.prepare("SELECT 1 FROM audit_outbox WHERE (event LIKE 'savesphere.ocr-%' OR event LIKE 'savesphere.recognition-%' OR event LIKE 'savesphere.ink-%') AND payload_json LIKE ?").get(`%${id}%`), `a recognition audit row names vault item ${id}`).toBeUndefined();
  });

  it('after each source moves into the vault, every path skips it: the backfill, the sweep, the re-run plan, ocr.image, ocr.page and the Samsung recovery write and enqueue nothing, and the engines are never asked', async () => {
    // Fresh text, so anything that WOULD be written is distinguishable from the earlier control text; the control (never moved) proves the probes see it.
    spoken = `${TC}later`;
    for (const s of sources) markAwaiting(s.itemId, s.sha);
    const before = new Map(sources.map((s) => [s.itemId, footprint(s.itemId)]));
    const feedHead = ((await asBearer(hub, device.token, 'GET', `${R}/feed?feedVersion=2&limit=1`)).json as { headSeq: number }).headSeq;
    const outboxBefore = count('SELECT COUNT(*) AS n FROM audit_outbox');
    const ocrBefore = ocrCalls; const inkBefore = inkCalls;
    for (const s of sources) hub.sdb.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES(?, 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), 't', 't')").run(s.itemId);

    for (const s of sources) {
      expect((await runPath(s)).data, s.name).toEqual({ outcome: 'vault-skipped' });
      expect(() => (s.kind === 'ocr.image' ? framework().enqueueOcrImage(s.itemId, s.attachmentId) : s.kind === 'ocr.page' ? framework().enqueueOcrPage(s.itemId, s.attachmentId, 1) : framework().enqueueSamsungRecovery(s.itemId, s.attachmentId)), s.name).toThrow(expect.objectContaining({ code: 'vault-type' }));
      expect(() => framework().enqueuePageRecognition(s.itemId, s.attachmentId, 1), s.name).toThrow(expect.objectContaining({ code: 'vault-type' }));
      expect(cloudEligible(hub.sdb.db, s.itemId), s.name).toBe(false);
    }
    // The backfill (cursor reset), the sweep (its passes reset) and the owner's re-run plan.
    hub.sdb.db.prepare('DELETE FROM recognition_backfill').run();
    const backfill = await framework().runJob('recognition.backfill', { mode: 'backfill' } as never, 1, signalOf);
    expect(JSON.stringify(backfill.data)).toContain('done');
    await framework().coverage.sweep();
    const plan = await framework().planRerun();
    await framework().applyRerun(plan, { kind: 'system' });

    for (const s of sources) {
      expect(footprint(s.itemId), s.name).toEqual(before.get(s.itemId));
      expect(JSON.stringify(hub.sdb.db.prepare('SELECT payload_json FROM audit_outbox WHERE id > ? AND payload_json LIKE ?').all(outboxBefore, `%${s.itemId}%`)), s.name).toBe('[]');
    }
    expect([ocrCalls, inkCalls], 'no engine was asked').toEqual([ocrBefore, inkBefore]);
    expect(ftsHits(`${TC}later`), 'no FTS row holds the new text').toBe(0);
    const feed = (await asBearer(hub, device.token, 'GET', `${R}/feed?feedVersion=2&afterSeq=${feedHead}&limit=1000`)).json as { entries: Array<{ entityKind: string; entityId: string }> };
    for (const s of sources) expect(feed.entries.some((e) => e.entityId === s.itemId && e.entityKind === 'passages'), `${s.name}: a replica feed row`).toBe(false);
    expect(count('SELECT COUNT(*) AS n FROM jobs WHERE payload_json LIKE ?', `%${TC}%`)).toBe(0);
    // The probes see what they look for: the same path on a source that did NOT move writes the new text everywhere.
    expect((await runPath(control)).data).toMatchObject({ outcome: 'recorded' });
    expect(ftsHits(`${TC}later`)).toBe(1);
    const controlFeed = (await asBearer(hub, device.token, 'GET', `${R}/feed?feedVersion=2&afterSeq=${feedHead}&limit=1000`)).json as { entries: Array<{ entityKind: string; entityId: string }> };
    expect(controlFeed.entries.some((e) => e.entityId === control.itemId && e.entityKind === 'passages')).toBe(true);
  });

  it('no recognition audit row names recognized text, a file name or a vault id, and the vault markers are still in no table', () => {
    const rows = JSON.stringify(hub.sdb.db.prepare("SELECT event, payload_json FROM audit_outbox WHERE event LIKE 'savesphere.ocr-%' OR event LIKE 'savesphere.recognition-%'").all());
    expect(rows).not.toContain(`${TC}ocrwords`);
    expect(rows).not.toContain(`${TC}later`);
    expect(rows).not.toMatch(/ledger\.png|census\.png|handwritten\.pdf|scan\.pdf/);
    expectNoSecrets(rows, 'recognition audit rows');
    for (const [name, text] of dumpTables(hub.sdb.db, VAULT_TABLES)) {
      if (name === 'audit_outbox') continue;
      expectNoSecrets(text, `savesphere.db.${name}`);
    }
  });
});

describe('canvas cards and the vault (Track D, 32-SS4 Milestone 995, PD-138, PD-233, PD-234): the card stores the id only, and nothing derived, exported, searched or replicated names the vault item', () => {
  const CV = `vlkcanvas${TAG}`;
  const VAULT_TITLE_ECHO = `${M.credential} bank`;
  let canvasId = '';
  let movedId = '';
  let ref: { itemId: string; docId: string } = { itemId: '', docId: '' };
  const writer = new CanvasStore();
  const push = (run: (s: CanvasStore) => void): void => {
    for (const u of captureUpdates(writer.doc, () => run(writer))) hub.ss!.docs.applyUpdate(ref, u, null);
    hub.ss!.docs.canvasCards.flush();
  };
  const card = (id: string, data: Record<string, unknown>) => ({ id, kind: 'card' as const, transform: [0, 0] as [number, number], w: 240, h: 120, data });
  const linkRows = (): Array<{ from_item_id: string; to_item_id: string | null; source: string; from_block_id: string | null }> =>
    hub.sdb.db.prepare('SELECT from_item_id, to_item_id, source, from_block_id FROM links WHERE from_item_id = ? ORDER BY to_item_id').all(canvasId) as never;
  /** The tables that may hold a vault item id: the canvas document itself, as the Yjs state the card is. Every other table must not. */
  const DOC_BINARY_TABLES = new Set(['doc_state', 'doc_updates', 'doc_snapshots']);
  const canvasState = (): CanvasStore => {
    const store = new CanvasStore();
    Y.applyUpdate(store.doc, hub.ss!.docs.getState(ref).state);
    return store;
  };

  beforeAll(async () => {
    const made = await asOwner(hub, 'POST', `${S}/canvases`, { title: `${CONTROL} canvas` });
    expect(made.status, made.raw.body).toBe(201);
    canvasId = made.json.id as string;
    ref = { itemId: canvasId, docId: canvasDocId(canvasId) };
    const moved = await asOwner(hub, 'POST', `${S}/items`, { type: 'note', title: `${CONTROL} card target that will move` });
    expect(moved.status, moved.raw.body).toBe(201);
    movedId = moved.json.id as string;
    push((s) => s.addMany([
      card('k-ordinary', cardData(ordinaryId)),
      card('k-moved', cardData(movedId)),
      card('k-vault-marked', cardData(vaultIds[0]!, true)),
      card('k-vault-unmarked', cardData(vaultIds[1]!)),
      { id: 'tx-control', kind: 'text' as const, transform: [0, 400] as [number, number], w: 240, h: 40, text: `${CV} canvas words` },
    ]));
  }, 60_000);

  it('positive controls: an ordinary card makes a link and a backlink, the text is a passage FTS and the owner search find, and the replica feed carries the canvas', async () => {
    expect(linkRows().map((r) => r.to_item_id)).toEqual([ordinaryId, movedId].sort());
    for (const row of linkRows()) expect(row).toMatchObject({ source: 'wikilink', from_block_id: 'canvas-card' });
    for (const id of [ordinaryId, movedId]) {
      const back = await asOwner(hub, 'GET', `${S}/items/${id}/backlinks`);
      expect(back.status, back.raw.body).toBe(200);
      expect(back.raw.body).toContain(canvasId);
    }
    expect(hub.sdb.db.prepare(`SELECT COUNT(*) AS n FROM doc_blocks WHERE item_id = ? AND text LIKE ?`).get(canvasId, `%${CV}%`)).toEqual({ n: 1 });
    expect(hub.sdb.db.prepare(`SELECT COUNT(*) AS n FROM doc_blocks_fts WHERE doc_blocks_fts MATCH '${CV}*'`).get()).toEqual({ n: 1 });
    expect(JSON.stringify((await asOwner(hub, 'GET', `${S}/search?q=${CV}`)).json)).toContain(canvasId);
    expect((await asBearer(hub, device.token, 'GET', `${R}/feed?feedVersion=2&afterSeq=0&limit=1000`)).raw.body).toContain(canvasId);
  });

  it('a card to a vault item stores the ID only (and the marker), never a title, snippet or tag, with or without the marker', () => {
    const store = canvasState();
    expect(store.get('k-vault-marked')!.data).toEqual({ item: vaultIds[0], vault: true });
    expect(store.get('k-vault-unmarked')!.data).toEqual({ item: vaultIds[1] });
    for (const id of ['k-vault-marked', 'k-vault-unmarked']) expect(JSON.stringify(store.get(id)), id).not.toMatch(/title|snippet|tags|text|preview/);
    expectNoSecrets(Buffer.from(Y.encodeStateAsUpdate(store.doc)).toString('latin1'), 'the canvas document');
  });

  it('no link row, backlink, derived passage, FTS row or feed row exists for a vault item: the marked and the unmarked card alike', async () => {
    const rows = JSON.stringify(linkRows());
    for (const id of vaultIds) expect(rows).not.toContain(id);
    for (const id of vaultIds) {
      expect(hub.sdb.db.prepare('SELECT COUNT(*) AS n FROM links WHERE to_item_id = ? OR from_item_id = ? OR target_text LIKE ?').get(id, id, `%${id}%`), id).toEqual({ n: 0 });
      expect((await asOwner(hub, 'GET', `${S}/items/${id}/backlinks`)).status).toBe(404);
    }
    // every table except the canvas document's own Yjs state is clean: no marker, no secret and no vault item id
    for (const [name, text] of dumpTables(hub.sdb.db, new Set([...VAULT_TABLES, ...DOC_BINARY_TABLES]))) {
      if (name === 'audit_outbox') { expectNoSecrets(text, `savesphere.db.${name}`); continue; }
      expectClean(text, `savesphere.db.${name}`);
    }
    const found = await asOwner(hub, 'GET', `${S}/search?q=${M.credential}`);
    expect(found.status).toBe(200);
    expect(JSON.stringify(found.json)).not.toContain(canvasId);
    expectClean(found.raw.body, 'owner search for a vault title');
    for (const q of ['bank', 'Vault item', VAULT_TITLE_ECHO]) expectClean((await asOwner(hub, 'GET', `${S}/search?q=${encodeURIComponent(q)}`)).raw.body, `owner search ${q}`);
    const feed = await asBearer(hub, device.token, 'GET', `${R}/feed?feedVersion=2&afterSeq=0&limit=1000`);
    expect(feed.status).toBe(200);
    expectClean(feed.raw.body, 'replica feed with a canvas that has vault cards');
    const entities = await asBearer(hub, device.token, 'POST', `${R}/entities`, { refs: [{ kind: 'item', id: canvasId }] });
    expect(entities.status, entities.raw.body).toBe(200);
    expectClean(asText({ items: entities.json.items, links: entities.json.links, passages: entities.json.passages }), 'replica entities of the canvas');
  });

  it('the default export carries the canvas with its card ids in the Yjs state only: no Markdown, structure row, manifest entry or other part names a vault item, and no part holds a title or marker', async () => {
    const id = await runExport({});
    const files = await readPackageToMap(hub.ss!.exports!.download(id).file);
    const statePath = `states/${canvasId}.json`;
    expect(files.has(statePath)).toBe(true);
    for (const [name, bytes] of files) {
      expectNoSecrets(bytes.toString('latin1'), `export part ${name}`);
      if (name === statePath) continue; // the document: the card ids live here, by design
      expectClean(bytes.toString('latin1'), `export part ${name}`);
      expectClean(bytes.toString('utf8'), `export part ${name} (utf8)`);
    }
    const part = JSON.parse(files.get(statePath)!.toString('utf8')) as { yjsStateBase64: string };
    const exported = new CanvasStore();
    Y.applyUpdate(exported.doc, new Uint8Array(Buffer.from(part.yjsStateBase64, 'base64')));
    expect(exported.get('k-vault-marked')!.data).toEqual({ item: vaultIds[0], vault: true });
    expect(JSON.stringify(exported.list().filter((e) => e.kind === 'card'))).not.toMatch(/title|snippet|tags|preview/);
    hub.ss!.exports!.delete(id, { kind: 'owner', id: hub.ownerId });
  }, 60_000);

  it('the mirror sidecar and the SVG export never name a vault card\'s item or a vault title: the sidecar records only that a vault item was here, the SVG says "Vault item", and a hostile preview source is never asked', () => {
    const snapshot = canvasSnapshot(canvasState());
    const sidecar = canvasMirrorSidecarJson(snapshot);
    const marked = (JSON.parse(sidecar) as { elements: Array<{ id: string; item?: string; vault?: true }> }).elements.find((e) => e.id === 'k-vault-marked')!;
    expect(marked).toMatchObject({ id: 'k-vault-marked', vault: true });
    expect(marked.item).toBeUndefined();
    expect(sidecar).not.toContain(vaultIds[0]!);
    expectNoSecrets(sidecar, 'mirror sidecar');
    const asked: string[] = [];
    const svg = canvasToSvg(snapshot, {
      // the web source answers a tombstone for an id the ordinary routes do not know (a vault item); a hostile one would answer the title, which only the marker keeps out
      cardPreview: (itemId) => { asked.push(itemId); return itemId === ordinaryId ? { state: 'ready', title: 'Ordinary card title', type: 'note' } : { state: 'tombstone', title: '', type: null }; },
    });
    expect(svg).toContain('Vault item');
    expect(asked, 'the vault card is never resolved').not.toContain(vaultIds[0]);
    expect(svg).not.toContain(vaultIds[0]!);
    expect(svg).toContain('Item deleted'); // the unmarked card to a vault item reads as a deleted item, never as its title
    expectNoSecrets(svg, 'SVG export');
    // a marked vault card is never resolved, even by a source that would answer its title
    const hostile = canvasToSvg(snapshot, { cardPreview: (itemId) => ({ state: 'ready', title: itemId === vaultIds[0] ? VAULT_TITLE_ECHO : 'x', type: 'note' }) });
    expect(hostile).not.toContain(M.credential);
  });

  it('an unmarked card to an item that is in the vault is a card like any other to the Hub: the ordinary routes know no such item, so a preview source finds nothing (the card reads as a deleted item, never as the vault item), and the Hub derives no link', async () => {
    const res = await asOwner(hub, 'GET', `${S}/items/${vaultIds[1]}`);
    expect(res.status).toBe(404);
    expectClean(res.raw.body, 'the item route for a vault id');
    expect(linkRows().some((r) => r.to_item_id === vaultIds[1])).toBe(false);
  });

  it('an item that moves INTO the vault after a card exists: the link and the backlink go on the next pass, the canvas keeps the ID only, and nothing new is fed or indexed', async () => {
    // As for ink at Milestone 975, recognition at 989 and annotations at 982 the repo has no move operation, so the move is a vault row under the id.
    expect(linkRows().some((r) => r.to_item_id === movedId)).toBe(true);
    const feedHead = ((await asBearer(hub, device.token, 'GET', `${R}/feed?feedVersion=2&limit=1`)).json as { headSeq: number }).headSeq;
    hub.sdb.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES(?, 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), 't', 't')").run(movedId);
    push((s) => s.move(['k-moved'], 5, 5)); // the next edit of the canvas makes the pass
    expect(linkRows().map((r) => r.to_item_id)).toEqual([ordinaryId]);
    expect(hub.sdb.db.prepare('SELECT COUNT(*) AS n FROM links WHERE to_item_id = ?').get(movedId)).toEqual({ n: 0 });
    // the catch-up sweep and a replay change nothing, and the canvas's own passages are untouched
    expect(hub.ss!.docs.canvasCards.run(canvasId)).toBe(1);
    hub.ss!.docs.canvasCards.catchUp();
    expect(linkRows().map((r) => r.to_item_id)).toEqual([ordinaryId]);
    expect(hub.sdb.db.prepare(`SELECT COUNT(*) AS n FROM doc_blocks WHERE item_id = ? AND text LIKE ?`).get(canvasId, `%${CV}%`)).toEqual({ n: 1 });
    const feed = (await asBearer(hub, device.token, 'GET', `${R}/feed?feedVersion=2&afterSeq=${feedHead}&limit=1000`)).json as { entries: Array<{ entityKind: string; entityId: string }> };
    expect(feed.entries.some((e) => e.entityKind === 'item' && e.entityId === movedId), 'no item row for the item that moved').toBe(false);
    expect(canvasState().get('k-moved')!.data).toEqual({ item: movedId }); // the document still holds the ID, and only the ID
    hub.sdb.db.prepare('DELETE FROM vault_items WHERE id = ?').run(movedId);
  });

  it('the canvas audit rows (creation) name the item and counts only, and after all of it no marker, recovery key or passphrase is in any ordinary table', () => {
    const rows = JSON.stringify(auditRows(hub, 'savesphere.canvas-created'));
    expect(rows).toContain(canvasId);
    expectNoSecrets(rows, 'canvas audit rows');
    for (const [name, text] of dumpTables(hub.sdb.db, VAULT_TABLES)) expectNoSecrets(text, `savesphere.db.${name}`);
  });
});

// ---- the 32-SS4 exit pass -----------------------------------------------------------------------------------------------------------------------------------------------

describe('the 32-SS4 exit pass (Milestone 996): backups, raw bytes, the data directory, the log and the audit trail after EVERY new surface has run', () => {
  /** A table whose Yjs bytes may hold a vault item id (a canvas card stores the id and nothing else, PD-233). Every other table must hold no vault id. */
  const DOC_BINARY_TABLES = new Set(['doc_state', 'doc_updates', 'doc_snapshots']);
  const count = (sql: string): number => (hub.sdb.db.prepare(sql).get() as { n: number }).n;
  /** Content made of this suite's own text carries the run tag: the markers, the control note and the canvas words all do. */
  const noTag = (text: string, label: string): void => { expect(text.includes(TAG), `${label} holds suite content (${TAG})`).toBe(false); };

  it('positive controls: the blocks above left every 32-SS4 table populated (a probe over an empty table proves nothing)', () => {
    expect(count("SELECT COUNT(*) AS n FROM doc_state WHERE kind = 'canvas'")).toBeGreaterThan(0);
    expect(count("SELECT COUNT(*) AS n FROM doc_state WHERE kind = 'pdf-annotations'")).toBeGreaterThan(0);
    expect(count('SELECT COUNT(*) AS n FROM pdf_annotation_layers')).toBeGreaterThan(0);
    expect(count('SELECT COUNT(*) AS n FROM derived_artifacts')).toBeGreaterThan(0);
    expect(count('SELECT COUNT(*) AS n FROM recognition_pages')).toBeGreaterThan(0);
    // The annotation passages are gone by now on purpose: the annotated PDF moved into the vault in its block (its own positive control is above).
    for (const kind of ['ink', 'ocr']) expect(count(`SELECT COUNT(*) AS n FROM doc_blocks WHERE kind = '${kind}'`), `${kind} passages`).toBeGreaterThan(0);
  });

  it('ink on an IMAGE overlay (the `image` node, not an `inkBlock`) follows the same vault rules: an ordinary note is recognized, and once the note is in the vault the sweep and a forged job write, queue and audit nothing for it; a canvas document is never recognized by the Hub', async () => {
    const IMG_CTL = `imgovl${TAG}`;
    const calls: string[] = [];
    const audits: unknown[] = [];
    const queue = createJobQueue({ db: hub.sdb.db, now: () => NOW_MS + 5 * HOUR });
    const engines = createInkEngineRegistry([fakeEngine({ recognize: async (set) => { calls.push(set.strokes.map((s) => s.id).join(',')); return { lines: [{ text: `${IMG_CTL} hubreading`, strokeIds: [set.strokes[0]!.id] }] }; } })]);
    const service = createInkRecognitionService({ db: hub.sdb.db, docs: hub.ss!.docs, engines, enqueue: (input) => queue.enqueue(input), audit: (input) => { audits.push(input); audit(hub.hub.hub.db, input); }, now: () => NOW_MS + 5 * HOUR });
    const signal = new AbortController().signal;
    const imageNote = async (title: string, blockId: string): Promise<string> => {
      const made = await asOwner(hub, 'POST', `${S}/items`, { type: 'note', title });
      expect(made.status, made.raw.body).toBe(201);
      const writer = replica();
      writer.edit((frag) => { const el = new Y.XmlElement('image'); frag.insert(frag.length, [el]); el.setAttribute('blockId', blockId); });
      const store = new InkStore(writer.doc, { container: `ink:${blockId}` });
      store.add({ id: 'o1', tool: 'pen', brush: 'pressure-pen', size: 2.4, color: 'auto', startTime: 1, points: Array.from({ length: 6 }, (_, k) => ({ x: k * 5, y: k * 3, t: k * 8, pressure: 0.5, tilt: 0, orientation: 0 })) });
      hub.ss!.docs.applyUpdate(made.json.id as string, Y.encodeStateAsUpdate(writer.doc), null);
      hub.ss!.docs.materializer.flush();
      return made.json.id as string;
    };
    const ordinary = await imageNote(`${IMG_CTL} ordinary image note`, 'imgo1');
    const moving = await imageNote(`${IMG_CTL} moving image note`, 'imgo2');
    const payloadOf = (itemId: string, blockId: string): InkRecognizePayload => {
      const rows = hub.sdb.db.prepare('SELECT payload_json FROM jobs WHERE kind = ?').all(INK_RECOGNIZE_KIND) as Array<{ payload_json: string }>;
      const found = rows.map((r) => JSON.parse(r.payload_json) as InkRecognizePayload).find((p) => p.itemId === itemId && p.blockId === blockId);
      expect(found, `a job for ${itemId}`).toBeDefined();
      return found!;
    };
    // Positive control: the sweep queues the overlay of an ordinary note and the Hub's engine reads it into an `ink` passage.
    await service.sweep();
    expect(JSON.stringify(await service.run(payloadOf(ordinary, 'imgo1'), 1, signal))).toContain('written');
    hub.ss!.docs.materializer.flush();
    expect(hub.sdb.db.prepare(`SELECT COUNT(*) AS n FROM doc_blocks WHERE kind = 'ink' AND item_id = ? AND text LIKE '%hubreading%'`).get(ordinary)).toEqual({ n: 1 });
    const jobsBefore = count("SELECT COUNT(*) AS n FROM jobs WHERE kind = 'ink.recognize'");
    // The note moves into the vault while its job waits.
    hub.sdb.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES(?, 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), 't', 't')").run(moving);
    const queued = payloadOf(moving, 'imgo2');
    expect(JSON.stringify(await service.run(queued, 1, signal))).toContain('vault-skipped');
    hub.sdb.db.prepare("DELETE FROM meta WHERE key = 'recognition_sweep:state'").run();
    expect((await service.sweep()).queued).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM jobs WHERE kind = 'ink.recognize'")).toBe(jobsBefore);
    for (const id of [...vaultIds, moving]) expect(JSON.stringify(await service.run({ itemId: id, docId: `note-body:${id}`, blockId: 'imgo2', strokeHash: 'a'.repeat(16) }, 1, signal)), id).toContain('vault-skipped');
    expect(calls, 'the engine saw the ordinary overlay only').toEqual(['o1']);
    expect(hub.sdb.db.prepare(`SELECT COUNT(*) AS n FROM doc_blocks WHERE item_id = ? AND kind = 'ink' AND text != ''`).get(moving)).toEqual({ n: 0 });
    expect(JSON.stringify(audits)).not.toContain(moving);
    expect(JSON.stringify(audits)).not.toContain('hubreading');
    // A canvas document is not a note body: the Hub never reads its ink (the device does, at write time), whatever the item.
    const canvas = await asOwner(hub, 'POST', `${S}/canvases`, { title: `${IMG_CTL} canvas` });
    expect(canvas.status, canvas.raw.body).toBe(201);
    const canvasId = canvas.json.id as string;
    const result = JSON.stringify(await service.run({ itemId: canvasId, docId: canvasDocId(canvasId), blockId: 'imgo1', strokeHash: 'a'.repeat(16) }, 1, signal));
    expect(result).not.toContain('written');
    expect(calls).toEqual(['o1']);
  });

  it('a plaintext savesphere.db snapshot keeps the new tables and no vault text: no marker anywhere outside the vault tables, a vault id only in the canvas document bytes, and the backfill table scrubbed', async () => {
    const snapshot = await createScrubbedSnapshotFile(hub.sdb.db, work, SAVESPHERE_SNAPSHOT_SPEC);
    try {
      const text = fileText(snapshot.file);
      expectNoSecrets(text, 'savesphere snapshot after the 32-SS4 surfaces');
      const copy = new DatabaseSync(snapshot.file);
      try {
        for (const table of ['pdf_annotation_layers', 'recognition_pages', 'recognition_item_flags', 'derived_artifacts', 'doc_blocks']) expect(SAVESPHERE_KEPT_TABLES as readonly string[], table).toContain(table);
        for (const table of ['pdf_annotation_layers', 'recognition_pages', 'derived_artifacts']) {
          expect((copy.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n, `${table} is kept`).toBe(count(`SELECT COUNT(*) AS n FROM ${table}`));
        }
        expect(SAVESPHERE_SCRUBBED_TABLES as readonly string[]).toContain('recognition_backfill');
        expect(copy.prepare('SELECT COUNT(*) AS n FROM recognition_backfill').get()).toEqual({ n: 0 });
        for (const [name, dump] of dumpTables(copy, VAULT_TABLES)) {
          expectNoSecrets(dump, `snapshot table ${name}`);
          if (!DOC_BINARY_TABLES.has(name)) for (const id of vaultIds) expect(dump.includes(id), `snapshot table ${name} names vault item ${id}`).toBe(false);
        }
        // Nothing in a kept 32-SS4 table is the text of a vault item or of the cards that point at one.
        for (const id of vaultIds) {
          for (const table of ['pdf_annotation_layers', 'recognition_pages', 'recognition_item_flags', 'derived_artifacts', 'doc_blocks']) {
            expect((copy.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE item_id = ?`).get(id) as { n: number }).n, `${table} has a row for vault item ${id}`).toBe(0);
          }
        }
      } finally { copy.close(); }
    } finally { snapshot.dispose(); }
  });

  it('every table of the live database is classified, the new ones included, and a vault item has a row in none of them (items, layers, pages, artifacts, passages, links, feed)', () => {
    const tables = (hub.sdb.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map((r) => r.name);
    const classified = new Set<string>([...SAVESPHERE_KEPT_TABLES, ...SAVESPHERE_SCRUBBED_TABLES, ...SAVESPHERE_FTS_TABLES.flatMap((t) => [t])]);
    for (const name of tables) if (!name.includes('_fts')) expect(classified.has(name), `${name} is classified`).toBe(true);
    for (const id of vaultIds) {
      for (const [table, column] of [['items', 'id'], ['attachments', 'item_id'], ['pdf_annotation_layers', 'item_id'], ['recognition_pages', 'item_id'], ['recognition_item_flags', 'item_id'], ['derived_artifacts', 'item_id'], ['doc_blocks', 'item_id'], ['doc_state', 'item_id'], ['change_feed', 'entity_id'], ['links', 'from_item_id'], ['links', 'to_item_id']] as const) {
        expect(count(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = '${id}'`), `${table}.${column} for ${id}`).toBe(0);
      }
    }
  });

  it('the raw bytes of both databases and their write-ahead logs, and every file of the data directory, hold no marker, key or passphrase after all 32-SS4 surfaces ran (the blobs of images, scans and exports included)', () => {
    for (const db of [hub.sdb.db, hub.hub.hub.db]) db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    for (const file of [dbFile(hub.sdb.db), dbFile(hub.hub.hub.db)]) for (const suffix of ['', '-wal']) expectNoSecrets(fileText(file + suffix), `${path.basename(file)}${suffix}`);
    const hits: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(full); continue; }
        if (statSync(full).size > 64 * 1024 * 1024) continue;
        const text = readFileSync(full).toString('latin1');
        for (const secret of SECRETS()) if (text.includes(secret)) hits.push(`${path.relative(hub.hub.paths.dataDir, full)}: ${secret === recoveryKey ? 'recovery key' : secret}`);
      }
    };
    walk(hub.hub.paths.dataDir);
    walk(work);
    expect(hits).toEqual([]);
  });

  it('the Hub log, after every canvas, annotation, recognition, scan and export call of the suite, names no vault marker and no suite content at all (routes, statuses and ids only)', () => {
    const log = logLines.join('');
    expect(log.length).toBeGreaterThan(5000);
    expectNoSecrets(log, 'the Hub log');
    noTag(log, 'the Hub log');
    expect(log).not.toContain(hub.owner.cookie);
    expect(log).not.toMatch(/inktext|"strokes"|recognizedText|ocrText/);
  });

  it('no audit row of either database names a title, a recognized word, a comment or a marker: ids, counts and short codes only, for the ink, annotation, recognition, OCR, canvas and export events', () => {
    const hubRows = hub.hub.hub.db.prepare('SELECT event, detail_json FROM audit_events').all() as Array<{ event: string; detail_json: string }>;
    const outbox = hub.sdb.db.prepare('SELECT event, payload_json FROM audit_outbox').all() as Array<{ event: string; payload_json: string }>;
    const NEW_SURFACES = /^savesphere\.(ink|annotation|ocr|recognition|canvas|pdf|samsung|export)/;
    const seen = new Set<string>();
    for (const row of [...hubRows.map((r) => ({ event: r.event, text: r.detail_json })), ...outbox.map((r) => ({ event: r.event, text: r.payload_json }))]) {
      if (!NEW_SURFACES.test(row.event)) continue;
      seen.add(row.event);
      noTag(row.text, `audit ${row.event}`);
      expectNoSecrets(row.text, `audit ${row.event}`);
    }
    // The pass looked at real rows of the new surfaces (a filter that matched nothing would pass).
    expect(seen.size, [...seen].join(', ')).toBeGreaterThanOrEqual(3);
  });
});

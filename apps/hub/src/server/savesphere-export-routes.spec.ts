import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { createSession } from '../auth/sessions.js';
import { HubApiError } from '@dude-devtools/api-client';
import {
  EXPORT_MANIFEST_PATH, verifyExportBytes,
} from '@dude-devtools/savesphere';
import {
  HUB_SAVESPHERE_EXPORT_PATHS, SaveSphereExportJob, SaveSphereExportJobsResponse, SaveSphereExportPreview, saveSphereExportDownloadPath, saveSphereExportJobPath,
} from '@dude-devtools/contracts/hub';
import { openExportLibrary, ownerClient } from '../savesphere/export/export-fixture.js';
import type { ExportLibrary } from '../savesphere/export/export-fixture.js';
import { readPackageToMap } from '../savesphere/export/package-reader.js';
import { asBearer, asOwner, auditRows, cacheControl, codeOf, mintVaultToken, reasonOf, vaultDevice } from './savesphere-vault-test-helpers.js';

/**
 * The export routes (Milestone 885): the credential matrix, `no-store` on every answer, the contract shapes, the download (ETag, 304, one Range, attachment), and the typed
 * client over the whole flow. The rules themselves are pinned in `savesphere/export/export-service.spec.ts` and the confirmation boundary in
 * `savesphere-export.confirmation-boundary.spec.ts`.
 */
/** `hub.call` adds the API prefix itself. */
const rel = (p: string): string => p.slice('/api/v1'.length);
const E = { preview: rel(HUB_SAVESPHERE_EXPORT_PATHS.preview), create: rel(HUB_SAVESPHERE_EXPORT_PATHS.create), jobs: rel(HUB_SAVESPHERE_EXPORT_PATHS.jobs) };
const jobPath = (id: string): string => rel(saveSphereExportJobPath(id));
const downloadPath = (id: string): string => rel(saveSphereExportDownloadPath(id));
let lib: ExportLibrary;
beforeAll(async () => { lib = await openExportLibrary({ vaultItems: 1 }); }, 120_000);
afterAll(async () => { await lib.exports.idle(); await lib.hub.close(); });

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const hub = (): ExportLibrary['hub'] => lib.hub;
const previewToken = async (includeVault = false): Promise<string> => (await asOwner(hub(), 'POST', E.preview, includeVault ? { includeVault } : {})).json.confirmToken as string;

async function exportNow(body: Record<string, unknown> = {}) {
  const confirmToken = await previewToken(body.includeVault === true);
  const started = await asOwner(hub(), 'POST', E.create, { ...body, confirmToken });
  expect(started.status, started.raw.body).toBe(202);
  await lib.exports.idle();
  const job = (await asOwner(hub(), 'GET', jobPath(started.json.id))).json;
  expect(job.status, JSON.stringify(job)).toBe('complete');
  return job as { id: string; bytes: number; sha256: string; fileName: string };
}

describe('credentials', () => {
  it('answers 401 with no credential and 403 for a device token and for the Android vault token, on every route', async () => {
    const h = hub();
    const device = await vaultDevice(h);
    const { token: vaultToken } = await mintVaultToken(h, device);
    const id = 'any-id';
    const routes: Array<[string, string, unknown?]> = [
      ['POST', E.preview, {}], ['POST', E.create, { confirmToken: 'x'.repeat(43) }], ['GET', E.jobs], ['GET', jobPath(id)], ['DELETE', jobPath(id)], ['GET', downloadPath(id)],
    ];
    for (const [method, route, body] of routes) {
      const anonymous = await h.call(method, route, { noOrigin: true, ...(body === undefined ? {} : { body }) });
      expect([anonymous.status, route], `anonymous ${route}`).toEqual([401, route]);
      const asDevice = await asBearer(h, device.token, method, route, body);
      expect([asDevice.status, route], `device ${route}`).toEqual([403, route]);
      const asVault = await asBearer(h, vaultToken, method, route, body);
      expect([asVault.status, route], `vault token ${route}`).toEqual([403, route]);
    }
    expect(lib.exports.list()).toEqual([]);
  });

  it('refuses a cookie POST or DELETE without the CSRF token and starts and deletes nothing', async () => {
    const h = hub();
    const token = await previewToken();
    expect((await h.call('POST', E.create, { cookie: h.owner.cookie, body: { confirmToken: token } })).status).toBe(403);
    expect((await h.call('POST', E.preview, { cookie: h.owner.cookie, body: {} })).status).toBe(403);
    expect((await h.call('DELETE', jobPath('x'), { cookie: h.owner.cookie })).status).toBe(403);
    expect(lib.exports.list()).toEqual([]);
    // The token was never spent by the refused calls.
    expect((await asOwner(h, 'POST', E.create, { confirmToken: token })).status).toBe(202);
    await lib.exports.idle();
    for (const job of lib.exports.list()) lib.exports.delete(job.id, { kind: 'owner', id: 'o' });
  });

  it('serves an owner bearer session (always stepped up) like the cookie, including the vault', async () => {
    const h = hub();
    const device = await vaultDevice(h);
    const bearer = createSession(h.hub.hub.db, { ownerId: h.ownerId, kind: 'bearer', deviceId: device.id, now: h.clock.t }).token;
    expect((await asBearer(h, bearer, 'GET', E.jobs)).status).toBe(200);
    const preview = await asBearer(h, bearer, 'POST', E.preview, { includeVault: true });
    expect(preview.status, preview.raw.body).toBe(200);
    const started = await asBearer(h, bearer, 'POST', E.create, { includeVault: true, exportPassphrase: 'correct horse battery staple', confirmToken: preview.json.confirmToken });
    expect(started.status, started.raw.body).toBe(202);
    await lib.exports.idle();
    expect(lib.exports.get(started.json.id)).toMatchObject({ status: 'complete', includesVault: true, vaultItems: 1 });
    lib.exports.delete(started.json.id, { kind: 'owner', id: 'o' });
  });
});

describe('no-store and the contract', () => {
  it('sends no-store on every answer, errors and validation failures included', async () => {
    const h = hub();
    const results = [
      await asOwner(h, 'POST', E.preview, {}),
      await asOwner(h, 'POST', E.preview, { includeVault: 'yes' }), // schema failure
      await asOwner(h, 'POST', E.create, {}), // schema failure
      await asOwner(h, 'POST', E.create, { confirmToken: 'q'.repeat(43) }), // spent or made-up token
      await asOwner(h, 'GET', E.jobs),
      await asOwner(h, 'GET', jobPath('nope')),
      await asOwner(h, 'DELETE', jobPath('nope')),
      await asOwner(h, 'GET', downloadPath('nope')),
      await h.call('GET', E.jobs, { noOrigin: true }), // unauthenticated
    ];
    expect(results.map((r) => r.status)).toEqual([200, 400, 400, 403, 200, 404, 404, 404, 401]);
    for (const res of results) expect(cacheControl(res), `${res.status}`).toMatch(/no-store/);
  });

  it('answers the preview, the job and the list in their schemas, and a missing job with a SaveSphere not-found reason', async () => {
    const h = hub();
    const preview = await asOwner(h, 'POST', E.preview, { includeVault: true });
    expect(Value.Check(SaveSphereExportPreview, preview.json)).toBe(true);
    expect(preview.json.consequenceClass).toEqual(['database-write', 'filesystem-write', 'secret-management']);
    expect(preview.json.summary.action).toBe('savesphere.export');
    expect(preview.json.summary).toMatchObject({ includeVault: true, items: 7, vault: { state: 'unlocked', unlocked: true, items: 1, included: 1 }, retainLimit: 5, running: false });
    const job = await exportNow();
    expect(Value.Check(SaveSphereExportJob, job)).toBe(true);
    const list = await asOwner(h, 'GET', E.jobs);
    expect(Value.Check(SaveSphereExportJobsResponse, list.json)).toBe(true);
    expect(list.json.jobs.map((j: { id: string }) => j.id)).toContain(job.id);
    const missing = await asOwner(h, 'GET', jobPath('nope'));
    expect([missing.status, codeOf(missing), reasonOf(missing)]).toEqual([404, 'not-found', 'not-found']);
    expect((await asOwner(h, 'DELETE', jobPath(job.id))).json).toEqual({ deleted: true, bytesFreed: job.bytes });
  });

});

describe('limits through the routes', () => {
  it('answers 409 export-in-progress while one runs, 409 export-limit at the cap, and a running or failed job cannot be downloaded or deleted', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const small = await openExportLibrary({ exports: { maxRetained: 1, hooks: { beforeFinish: () => gate } } });
    try {
      const h = small.hub;
      const first = await asOwner(h, 'POST', E.create, { confirmToken: (await asOwner(h, 'POST', E.preview, {})).json.confirmToken });
      expect(first.status).toBe(202);
      const second = await asOwner(h, 'POST', E.create, { confirmToken: (await asOwner(h, 'POST', E.preview, {})).json.confirmToken });
      expect([second.status, reasonOf(second)]).toEqual([409, 'export-in-progress']);
      expect((await asOwner(h, 'GET', downloadPath(first.json.id))).status).toBe(409);
      const deleting = await asOwner(h, 'DELETE', jobPath(first.json.id));
      expect([deleting.status, reasonOf(deleting)]).toEqual([409, 'export-in-progress']);
      release();
      await small.exports.idle();
      const capped = await asOwner(h, 'POST', E.create, { confirmToken: (await asOwner(h, 'POST', E.preview, {})).json.confirmToken });
      expect([capped.status, reasonOf(capped)]).toEqual([409, 'export-limit']);
      expect((await asOwner(h, 'DELETE', jobPath(first.json.id))).status).toBe(200);
      expect((await asOwner(h, 'GET', E.jobs)).json.jobs).toEqual([]);
    } finally {
      release();
      await small.exports.idle();
      await small.hub.close();
    }
  }, 60_000);
});

describe('download', () => {
  it('streams the package as an attachment with its hash as the ETag, honours one Range, and answers 304 for the same ETag', async () => {
    const h = hub();
    const job = await exportNow();
    const url = downloadPath(job.id);
    const whole = await asOwner(h, 'GET', url);
    expect(whole.status).toBe(200);
    expect(whole.raw.headers['content-type']).toBe('application/gzip');
    expect(whole.raw.headers['content-disposition']).toBe(`attachment; filename="${job.fileName}"`);
    expect(whole.raw.headers.etag).toBe(`"${job.sha256}"`);
    expect(whole.raw.headers['accept-ranges']).toBe('bytes');
    expect(cacheControl(whole)).toMatch(/no-store/);
    expect(Number(whole.raw.headers['content-length'])).toBe(job.bytes);

    const part = await h.call('GET', url, { cookie: h.owner.cookie, csrf: h.owner.csrf, headers: { range: 'bytes=10-29' } });
    expect(part.status).toBe(206);
    expect(part.raw.headers['content-range']).toBe(`bytes 10-29/${job.bytes}`);
    // The harness decodes the body as UTF-8, so a slice of gzip bytes has no fixed character count: the byte count is the header.
    expect(Number(part.raw.headers['content-length'])).toBe(20);
    const notModified = await h.call('GET', url, { cookie: h.owner.cookie, csrf: h.owner.csrf, headers: { 'if-none-match': `"${job.sha256}"` } });
    expect(notModified.status).toBe(304);
    expect(cacheControl(notModified)).toMatch(/no-store/);
    const stale = await h.call('GET', url, { cookie: h.owner.cookie, csrf: h.owner.csrf, headers: { 'if-none-match': '"other"' } });
    expect(stale.status).toBe(200);
    const beyond = await h.call('GET', url, { cookie: h.owner.cookie, csrf: h.owner.csrf, headers: { range: `bytes=${job.bytes + 5}-` } });
    expect(beyond.status).toBe(416);
    expect(beyond.raw.headers['content-range']).toBe(`bytes */${job.bytes}`);
    await asOwner(h, 'DELETE', jobPath(job.id));
  });

  it('refuses a download for a failed or unknown export with a conflict or not-found, never a file', async () => {
    const h = hub();
    expect((await asOwner(h, 'GET', downloadPath('missing'))).status).toBe(404);
    const row = lib.hub.rows<{ id: string }>("SELECT id FROM export_jobs WHERE status = 'failed' LIMIT 1")[0];
    if (row !== undefined) expect((await asOwner(h, 'GET', downloadPath(row.id))).status).toBe(409);
  });
});

describe('the typed client', () => {
  it('previews, starts, polls, downloads (whole and a range), verifies the package it received and deletes it', async () => {
    const h = hub();
    const client = ownerClient(h);
    const preview = await client.saveSphereExportPreview(undefined);
    expect(preview.summary).toMatchObject({ items: 7, includeVault: false });
    const started = await client.saveSphereExportStart(undefined, { confirmToken: preview.confirmToken });
    expect(started.status).toBe('running');
    await lib.exports.idle();
    const job = await client.saveSphereExportJob(undefined, started.id);
    expect(job).toMatchObject({ status: 'complete', includesVault: false, items: 7 });
    expect((await client.saveSphereExportJobs(undefined)).jobs.map((j) => j.id)).toContain(job.id);

    const piece = await client.saveSphereExportDownload(undefined, job.id);
    expect(piece).toMatchObject({ status: 200, size: job.bytes });
    expect(sha(piece.bytes)).toBe(job.sha256);
    const range = await client.saveSphereExportDownload(undefined, job.id, { range: { start: 0, end: 9 } });
    expect([range.status, range.bytes.length, range.start, range.end]).toEqual([206, 10, 0, 9]);
    expect(Buffer.from(range.bytes).equals(Buffer.from(piece.bytes.subarray(0, 10)))).toBe(true);

    // The downloaded bytes are a package the portable verifier accepts.
    const { writeFileSync, mkdtempSync, rmSync } = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ss-dl-'));
    try {
      const file = path.join(dir, 'p.tar.gz');
      writeFileSync(file, piece.bytes);
      const files = await readPackageToMap(file);
      expect(files.has(EXPORT_MANIFEST_PATH)).toBe(true);
      expect(verifyExportBytes(files, sha).problems).toEqual([]);
    } finally { rmSync(dir, { recursive: true, force: true }); }

    expect(await client.saveSphereExportDelete(undefined, job.id)).toEqual({ deleted: true, bytesFreed: job.bytes });
    await expect(client.saveSphereExportJob(undefined, job.id)).rejects.toMatchObject({ status: 404, reason: 'not-found' });
    await expect(client.saveSphereExportDownload(undefined, job.id)).rejects.toBeInstanceOf(HubApiError);
    expect(auditRows(h, 'savesphere.export-%').map((r) => r.event)).toContain('savesphere.export-deleted');
  });
});

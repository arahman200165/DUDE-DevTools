import { afterEach, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import {
  SAVESPHERE_RECOGNITION_CLOUD_DISCLOSURE, SAVESPHERE_RECOGNITION_RERUN_ACTION, SAVESPHERE_RECOGNITION_RERUN_CONSEQUENCE_CLASS, SaveSphereRecognitionRerunPreview, SaveSphereRecognitionRerunResponse,
  SaveSphereRecognitionSettings, SaveSphereRecognitionStatus,
} from '@dude-devtools/contracts/hub';
import { createSession, STEP_UP_WINDOW_MS } from '../auth/sessions.js';
import { CONFIRMATION_TTL_MS } from '../security/confirmation-store.js';
import { fakeOcrEngine } from '../savesphere/recognition/recognition-fixture.js';
import { RECOGNITION_PIPELINE_VERSION, recognitionParamsHash } from '../savesphere/recognition/processors.js';
import { OWNER } from '../savesphere/notes-fixture.js';
import { enrolled } from './device-test-helpers.js';
import { MIB, sha256Hex, startUploadHub } from './uploads-test-helpers.js';
import type { UploadHub } from './uploads-test-helpers.js';
import type { Signed } from './auth-test-helpers.js';

/**
 * The recognition routes and the Destructive-Action Contract for "Re-run recognition" (32-SS4, Milestone 983, PD-229, PD-235, PD-236). The re-run is two-step like the purge: `rerun/preview` writes and audits
 * nothing and issues a single-use, 60-second token bound to the session and to the digest of the engine and the counts; `rerun` needs step-up and that token, spends it on every attempt, queues ONE
 * `recognition.backfill` job and audits `savesphere.recognition-backfill-started`. Consequence class: database-write. A new engine or version never re-runs anything by itself. Every refusal below queues nothing
 * and leaves the stored text exactly as it was.
 */
const open: UploadHub[] = [];
afterEach(async () => { while (open.length > 0) await open.pop()!.close(); });

const B = '/savesphere/recognition';
const call = (hub: UploadHub, who: Signed, method: string, route: string, body?: unknown) => hub.call(method, route, { cookie: who.cookie, csrf: who.csrf, ...(body === undefined ? {} : { body }) });
const preview = (hub: UploadHub, who: Signed) => call(hub, who, 'POST', `${B}/rerun/preview`, {});
const apply = (hub: UploadHub, who: Signed, confirmToken: string) => call(hub, who, 'POST', `${B}/rerun`, { confirmToken });
const jobs = (hub: UploadHub): number => (hub.rows<{ n: number }>("SELECT COUNT(*) AS n FROM jobs WHERE kind = 'recognition.backfill'")[0]!.n);
const auditCount = (hub: UploadHub, event: string): number => (hub.hub.hub.db.prepare('SELECT COUNT(*) AS n FROM audit_events WHERE event = ?').get(event) as { n: number }).n;
const auditRows = (hub: UploadHub, event: string): Array<{ actor_kind: string; detail_json: string }> => hub.hub.hub.db.prepare('SELECT actor_kind, detail_json FROM audit_events WHERE event = ? ORDER BY seq').all(event) as Array<{ actor_kind: string; detail_json: string }>;
const storedText = (hub: UploadHub): string => JSON.stringify(hub.rows("SELECT item_id, processor, processor_version FROM derived_artifacts WHERE kind = 'recognized-text' ORDER BY id"));

/** A Hub with the framework wired, one file item whose text came from an OLDER engine version, and (when `engine`) a newer Tesseract registered. */
async function world(options: { engine?: boolean } = {}): Promise<{ hub: UploadHub; s: Signed; itemId: string }> {
  const hub = await startUploadHub({ saveSphere: true, recognition: {} });
  open.push(hub);
  const bytes = new TextEncoder().encode('scanned page bytes');
  const created = await hub.create({ size: bytes.length, chunkSize: MIB, name: 'scan.png', mime: 'image/png' });
  const uploadId = created.json.uploadId as string;
  expect((await hub.put(uploadId, 0, bytes)).status).toBe(200);
  expect((await hub.complete(uploadId)).status).toBe(200);
  const item = (await call(hub, hub.owner, 'POST', '/savesphere/items', { type: 'file', file: { uploadId, mediaType: 'image/png', name: 'scan.png' }, title: 'A scan' })).json as { id: string };
  const framework = hub.ss!.recognitionFramework!;
  const recorded = await framework.artifacts.record({
    itemId: item.id, family: 'ocr', actor: OWNER, threshold: 0.6, pages: [{ page: 0, text: 'old engine words', confidence: 0.9, regions: [] }],
    provenance: { processor: 'ocr.tesseract', processorVersion: '6.0.0', engine: 'tesseract', paramsHash: recognitionParamsHash({ language: 'en', threshold: 0.6, pipeline: RECOGNITION_PIPELINE_VERSION }), sourceSha256: sha256Hex(bytes), at: '2026-12-01T00:00:00.000Z' },
  });
  expect(recorded.state).toBe('recorded');
  if (options.engine !== false) framework.ocr.register(fakeOcrEngine({ id: 'tesseract', kind: 'tesseract', version: '7.0.0' }));
  return { hub, s: await hub.signIn(), itemId: item.id };
}

describe('the recognition routes', () => {
  it('are owner only: anonymous 401, a device token 403, a cookie without CSRF 403 on every write, owner cookie works', async () => {
    const { hub, s } = await world();
    const device = (await enrolled(hub, s)).token;
    const probes: Array<[string, string, unknown?]> = [['GET', B], ['PUT', `${B}/settings`, { confidenceThreshold: 0.5 }], ['POST', `${B}/rerun/preview`, {}], ['POST', `${B}/rerun`, { confirmToken: 'x'.repeat(43) }]];
    for (const [method, route, body] of probes) {
      expect((await hub.call(method, route, { noOrigin: true, ...(body === undefined ? {} : { body }) })).status, `anonymous ${method} ${route}`).toBe(401);
      expect((await hub.call(method, route, { bearer: device, noOrigin: true, ...(body === undefined ? {} : { body }) })).status, `device ${method} ${route}`).toBe(403);
      if (method !== 'GET') expect((await hub.call(method, route, { cookie: s.cookie, ...(body === undefined ? {} : { body }) })).status, `no csrf ${method} ${route}`).toBe(403);
    }
    expect((await call(hub, s, 'GET', B)).status).toBe(200);
  });

  it('answer 409 unavailable on a Hub with SaveSphere but no recognition framework', async () => {
    const hub = await startUploadHub({ saveSphere: true });
    open.push(hub);
    const res = await call(hub, hub.owner, 'GET', B);
    expect(res.status).toBe(409);
    expect((res.json as { error: { reason: string } }).error.reason).toBe('unavailable');
  });

  it('report the engines, the active engine and why, the settings, the cloud slot and the awaiting count, with a schema-valid body and no audit row', async () => {
    const { hub, s } = await world({ engine: false });
    const before = auditCount(hub, 'savesphere.settings-changed');
    const res = await call(hub, s, 'GET', B);
    expect(res.status, res.raw.body).toBe(200);
    expect(Value.Check(SaveSphereRecognitionStatus, res.json)).toBe(true);
    expect(res.json.engines.map((e: { id: string; state: string }) => [e.id, e.state])).toEqual([['ocr.tesseract', 'not-installed'], ['ink.windows-ink', 'not-installed'], ['ink.tesseract', 'not-installed']]);
    expect(res.json.active).toEqual({ ocr: null, ink: null });
    expect(res.json.settings).toEqual({ language: 'en', confidenceThreshold: 0.6, cloudProvider: 'none', cloudMonthlyPageCap: 0 });
    expect(res.json.cloud).toEqual({ provider: 'none', available: false, disclosure: SAVESPHERE_RECOGNITION_CLOUD_DISCLOSURE, providerLabel: null, pagesThisMonth: 0 });
    expect(res.raw.headers['cache-control']).toBe('no-store');
    expect(auditCount(hub, 'savesphere.settings-changed')).toBe(before);
    const withEngine = await world();
    const active = await call(withEngine.hub, withEngine.s, 'GET', B);
    expect(active.json.active.ocr).toBe('ocr.tesseract');
    expect(active.json.activeReason.ocr).toContain('default');
  });

  it('change settings with a partial body, audit settings-changed with names and values, and refuse anything out of range or unknown', async () => {
    const { hub, s } = await world({ engine: false });
    const ok = await call(hub, s, 'PUT', `${B}/settings`, { confidenceThreshold: 0.8, cloudMonthlyPageCap: 25 });
    expect(ok.status, ok.raw.body).toBe(200);
    expect(Value.Check(SaveSphereRecognitionSettings, ok.json)).toBe(true);
    expect(ok.json).toEqual({ language: 'en', confidenceThreshold: 0.8, cloudProvider: 'none', cloudMonthlyPageCap: 25 });
    expect((await call(hub, s, 'GET', B)).json.settings).toEqual(ok.json);
    const rows = auditRows(hub, 'savesphere.settings-changed');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actor_kind).toBe('owner');
    expect(JSON.parse(rows[0]!.detail_json)).toMatchObject({ setting: 'recognition', confidenceThreshold: 0.8, cloudMonthlyPageCap: 25 });
    for (const bad of [{}, { confidenceThreshold: 2 }, { confidenceThreshold: 'x' }, { language: 'fr' }, { cloudProvider: 'openai' }, { cloudMonthlyPageCap: -1 }, { unknown: true }]) {
      expect((await call(hub, s, 'PUT', `${B}/settings`, bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect(auditRows(hub, 'savesphere.settings-changed')).toHaveLength(1);
  });
});

describe('Re-run recognition confirmation boundary', () => {
  it('is tagged database-write; with no engine installed the preview is refused (409 unavailable), issues no token and queues nothing', async () => {
    expect(SAVESPHERE_RECOGNITION_RERUN_ACTION).toBe('savesphere.recognition-rerun');
    expect([...SAVESPHERE_RECOGNITION_RERUN_CONSEQUENCE_CLASS]).toEqual(['database-write']);
    const { hub, s } = await world({ engine: false });
    const res = await preview(hub, s);
    expect([res.status, res.json.error.reason]).toEqual([409, 'unavailable']);
    expect(res.json.confirmToken).toBeUndefined();
    expect(jobs(hub)).toBe(0);
  });

  it('the preview counts what is stale, changes and audits nothing, and queues nothing', async () => {
    const { hub, s } = await world();
    const before = [jobs(hub), auditCount(hub, 'savesphere.recognition-backfill-started'), storedText(hub), hub.rows('SELECT COUNT(*) AS n FROM audit_outbox')];
    const res = await preview(hub, s);
    expect(res.status, res.raw.body).toBe(200);
    expect(Value.Check(SaveSphereRecognitionRerunPreview, res.json)).toBe(true);
    expect(res.json.consequenceClass).toEqual(['database-write']);
    expect(res.json.confirmToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Date.parse(res.json.expiresAt)).toBe(hub.clock.t + CONFIRMATION_TTL_MS);
    expect(res.json.summary).toEqual({ action: 'savesphere.recognition-rerun', engine: 'ocr.tesseract@7.0.0', items: 1, pages: 1, awaitingItems: 0 });
    expect([jobs(hub), auditCount(hub, 'savesphere.recognition-backfill-started'), storedText(hub), hub.rows('SELECT COUNT(*) AS n FROM audit_outbox')]).toEqual(before);
  });

  it('nothing runs without a preview: no token, a made-up token and a missing token queue nothing', async () => {
    const { hub, s } = await world();
    expect((await call(hub, s, 'POST', `${B}/rerun`, {})).status).toBe(400);
    expect((await apply(hub, s, 'q'.repeat(43))).status).toBe(403);
    expect(jobs(hub)).toBe(0);
  });

  it('applies only with the token: single use, 60 seconds; the one job is queued, the stored text is untouched and one started row names counts only', async () => {
    const { hub, s } = await world();
    const stale = (await preview(hub, s)).json.confirmToken as string;
    hub.clock.t += CONFIRMATION_TTL_MS + 1;
    expect((await apply(hub, s, stale)).status).toBe(403);
    expect(jobs(hub)).toBe(0);
    const text = storedText(hub);
    const good = (await preview(hub, s)).json.confirmToken as string;
    const done = await apply(hub, s, good);
    expect(done.status, done.raw.body).toBe(200);
    expect(Value.Check(SaveSphereRecognitionRerunResponse, done.json)).toBe(true);
    expect(done.json).toMatchObject({ created: true, engine: 'ocr.tesseract@7.0.0' });
    expect(jobs(hub)).toBe(1);
    expect(storedText(hub)).toBe(text);
    expect((await apply(hub, s, good)).status).toBe(403);
    expect(jobs(hub)).toBe(1);
    const rows = auditRows(hub, 'savesphere.recognition-backfill-started');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actor_kind).toBe('owner');
    expect(JSON.parse(rows[0]!.detail_json)).toMatchObject({ mode: 'rerun', engine: 'ocr.tesseract@7.0.0', items: 1, pages: 1 });
    expect(rows[0]!.detail_json).not.toMatch(/old engine words|scan\.png|A scan/);
  });

  it('a second confirmed re-run for the same engine answers the same job and queues no second one', async () => {
    const { hub, s } = await world();
    const first = await apply(hub, s, (await preview(hub, s)).json.confirmToken as string);
    const second = await apply(hub, s, (await preview(hub, s)).json.confirmToken as string);
    expect(second.json).toMatchObject({ created: false, jobId: first.json.jobId });
    expect(jobs(hub)).toBe(1);
    expect(auditRows(hub, 'savesphere.recognition-backfill-started')).toHaveLength(1);
  });

  it('a token is bound to the engine and the counts: a different engine version or a changed library is refused and the token is spent', async () => {
    const { hub, s } = await world();
    const framework = hub.ss!.recognitionFramework!;
    const token = (await preview(hub, s)).json.confirmToken as string;
    framework.ocr.register(fakeOcrEngine({ id: 'tesseract', kind: 'tesseract', version: '7.1.0' }));
    const refused = await apply(hub, s, token);
    expect([refused.status, refused.json.error.code]).toEqual([409, 'conflict']);
    expect(jobs(hub)).toBe(0);
    expect((await apply(hub, s, token)).status).toBe(403);
    // The engine goes away between preview and apply: the plan cannot be made, so the digest cannot match.
    const again = (await preview(hub, s)).json.confirmToken as string;
    framework.ocr.unregister('tesseract');
    expect((await apply(hub, s, again)).status).toBe(409);
    expect(jobs(hub)).toBe(0);
  });

  it('a token is bound to the session that previewed it', async () => {
    const { hub, s } = await world();
    const other = await hub.signIn();
    const token = (await preview(hub, s)).json.confirmToken as string;
    expect((await apply(hub, other, token)).status).toBe(403);
    expect((await apply(hub, s, token)).status).toBe(403);
    expect(jobs(hub)).toBe(0);
  });

  it('needs step-up on both steps: a session that never confirmed the password and a lapsed one are refused', async () => {
    const { hub, s } = await world();
    const created = createSession(hub.hub.hub.db, { ownerId: hub.ownerId, kind: 'cookie', now: hub.clock.t, steppedUp: false });
    const unstepped: Signed = { cookie: created.token, csrf: created.csrfToken!, body: {}, setCookie: '', res: undefined as never };
    for (const res of [await preview(hub, unstepped), await apply(hub, unstepped, 'x'.repeat(43))]) expect([res.status, res.json.error.code]).toEqual([403, 'step-up-required']);
    const token = (await preview(hub, s)).json.confirmToken as string;
    hub.clock.t += STEP_UP_WINDOW_MS + 1;
    const lapsed = await apply(hub, s, token);
    expect([lapsed.status, lapsed.json.error.code]).toEqual([403, 'step-up-required']);
    expect(jobs(hub)).toBe(0);
    const fresh = await hub.signIn();
    expect((await apply(hub, fresh, (await preview(hub, fresh)).json.confirmToken as string)).status).toBe(200);
  });

  it('never counts a vault item, and a job for a vault id is skipped by the queue handler', async () => {
    const { hub, s } = await world();
    hub.sdb.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES('vault-r', 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), 't', 't')").run();
    expect((await preview(hub, s)).json.summary).toMatchObject({ items: 1, pages: 1 });
    const skipped = await hub.ss!.recognitionFramework!.runJob('ocr.image', { itemId: 'vault-r', attachmentId: 'a' }, 1, new AbortController().signal);
    expect(skipped.data).toEqual({ outcome: 'vault-skipped' });
  });
});

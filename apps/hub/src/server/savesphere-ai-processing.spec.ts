import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import {
  SAVESPHERE_AI_JOB_KINDS, SaveSphereAiProcessingStatus, SaveSphereItemDerivedResponse,
} from '@dude-devtools/contracts/hub';
import { AI_JOB_KINDS } from '../savesphere/ai/pipeline/job-kinds.js';
import { contentHashOfItem } from '../savesphere/ai/pipeline/source.js';
import { listAudit } from '../security/audit.js';
import { B, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/** The AI processing routes (32-SS5, Milestone 1027) against the real Hub over a real savesphere.db and queue: credentials, the status contract, pause, resume, cancel and the per-item derived list. */
let t: StructureHub;
beforeAll(async () => { t = await startStructureHub({ ai: true, aiPipeline: true }); });
afterAll(async () => { await t.close(); });
const P = `${B}/ai/processing`;

describe('credentials', () => {
  it('refuses anonymous (401), a cookie without CSRF on writes (403) and a device token (403) on every route', async () => {
    const probes: Array<[string, string, unknown?]> = [['GET', P], ['POST', `${P}/pause`], ['POST', `${P}/resume`], ['POST', `${P}/cancel`, { kind: 'ai.embed' }], ['GET', `${B}/items/abc/derived`]];
    for (const [method, path, body] of probes) {
      const extra = body === undefined ? {} : { body };
      expect((await t.h.call(method, path, { noOrigin: true, ...extra })).status, `anonymous ${method} ${path}`).toBe(401);
      if (method !== 'GET') expect((await t.h.call(method, path, { cookie: t.owner.cookie, ...extra })).status, `no csrf ${method} ${path}`).toBe(403);
      expect((await t.h.call(method, path, { bearer: t.device, noOrigin: true, ...extra })).status, `device ${method} ${path}`).toBe(403);
    }
  });
});

describe('the status, pause, resume and cancel', () => {
  it('serves a status that matches the contract with every kind, and the contract kind list equals the Hub list', async () => {
    expect([...SAVESPHERE_AI_JOB_KINDS]).toEqual([...AI_JOB_KINDS]);
    const status = await t.ok('GET', P);
    expect(Value.Check(SaveSphereAiProcessingStatus, status)).toBe(true);
    expect(status.kinds.map((k: { kind: string }) => k.kind)).toEqual([...AI_JOB_KINDS]);
    expect(status).toMatchObject({ paused: false, queued: 0 });
    expect(status.kinds.every((k: { taskState: string; engine: string }) => k.taskState === 'disabled')).toBe(true);
  });

  it('pauses and resumes through the AI settings (one audit event each) and cancels the queued jobs of one kind', async () => {
    expect((await t.ok('POST', `${P}/pause`))).toEqual({ paused: true });
    expect((await t.ok('GET', P)).paused).toBe(true);
    expect((await t.ok('POST', `${P}/resume`))).toEqual({ paused: false });
    expect((await t.ok('GET', P)).paused).toBe(false);
    const events = listAudit(t.h.hub.hub.db, { limit: 200 }).filter((r) => r.event === 'savesphere.settings-changed');
    expect(events.length).toBeGreaterThanOrEqual(2);
    const owner = { kind: 'owner' as const, id: 'owner-1' };
    const item = t.ss.notes.items.create({ type: 'note', title: 'n' }, owner);
    t.sdb.db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, 0, 'b0', 'paragraph', 'hello', ?)").run(item.id, 'a'.repeat(64));
    t.ai!.settings.addProvider({ id: 'fake', kind: 'local-openai', label: 'Fake', baseUrl: 'http://127.0.0.1:1', models: ['m'] }, owner);
    t.ai!.settings.update({ tasks: { summaries: { enabled: true, providerId: 'fake', model: 'm' } } }, owner);
    expect(t.pipeline!.enqueueTarget('ai.summarize', { itemId: item.id, contentHash: contentHashOfItem(t.sdb.db, item.id) })).toMatchObject({ state: 'queued' });
    const busy = await t.ok('GET', P);
    expect(busy.kinds.find((k: { kind: string }) => k.kind === 'ai.summarize')).toMatchObject({ queued: 1, taskState: 'enabled', engine: 'ready', processor: 'summarize.chat@1' });
    expect(await t.ok('POST', `${P}/cancel`, { kind: 'ai.summarize' })).toEqual({ cancelled: 1 });
    expect((await t.ok('GET', P)).queued).toBe(0);
    expect(listAudit(t.h.hub.hub.db, { limit: 200 }).some((r) => r.event === 'savesphere.settings-changed' && (r.detail as { changed?: string }).changed === 'queue-cancel')).toBe(true);
    expect((await t.call('POST', `${P}/cancel`, { kind: 'jobs.purge' })).status).toBe(400);
  });
});

describe('the derived list of an item', () => {
  it('answers an empty list for an item with none and never carries content', async () => {
    const item = t.ss.notes.items.create({ type: 'note', title: 'd' }, { kind: 'owner', id: 'owner-1' });
    const res = await t.ok('GET', `${B}/items/${item.id}/derived`);
    expect(Value.Check(SaveSphereItemDerivedResponse, res)).toBe(true);
    expect(res).toEqual({ artifacts: [] });
  });
});

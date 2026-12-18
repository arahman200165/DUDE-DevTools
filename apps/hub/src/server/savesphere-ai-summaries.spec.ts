import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { createFakeProvider } from '@dude-devtools/savesphere-ai';
import type { ChatRequest } from '@dude-devtools/savesphere-ai';
import {
  HUB_AUDIT_EVENTS, SaveSphereRelatedResponse, SaveSphereSummarizeResponse, SaveSphereSummaryDeleteResponse, SaveSphereSummaryGetResponse, SaveSphereSummaryPreviewResponse,
} from '@dude-devtools/contracts/hub';
import { OUTBOX_REF_DETAIL_KEY } from '../savesphere-db/audit-outbox.js';
import { listAudit } from '../security/audit.js';
import { reasonOf, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * The summary and related-items routes (32-SS5, Milestone 1037) against the real Hub, with the real services over a FAKE chat provider: credentials on every route, the 409 of a Hub without the services, the contract
 * shapes, the closed refusals as 409 with a `reason`, the stale marker over HTTP, the preview (no provider call) and the audit trail (counts only: no summary, title or passage text).
 */
const SENTINEL = 'SENTINEL-SUMMARY-ROUTE-48113';
const owner = { kind: 'owner' as const, id: 'owner-1' };
const P = '/savesphere/summaries';
let answer = '';
let calls = 0;
let t: StructureHub;
let bare: StructureHub;

beforeAll(async () => {
  t = await startStructureHub({ ai: true, summaries: true });
  bare = await startStructureHub({});
  t.ai!.providers.register(createFakeProvider({
    id: 'fake', egress: 'local', slots: ['chat'], models: [{ id: 'fake-model', slots: ['chat'], contextLimit: 100_000 }],
    chatAnswer: (_request: ChatRequest) => { calls += 1; return answer; },
  }));
  t.ai!.settings.addProvider({ id: 'fake', kind: 'local-openai', label: 'Fake', baseUrl: 'http://127.0.0.1:1', models: ['fake-model'] }, owner);
});
afterAll(async () => { await t.close(); await bare.close(); });

const note = (title = 'Pad thai', text = `${SENTINEL} fry the noodles with tamarind`): string => {
  const item = t.ss.notes.items.create({ type: 'note', title }, owner);
  t.sdb.db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, 0, 'b0', 'paragraph', ?, ?)").run(item.id, text, 'a'.repeat(64));
  return item.id;
};
const events = (event: string): Array<{ detail: Record<string, unknown> }> => listAudit(t.h.hub.hub.db, { limit: 500 }).filter((r) => r.event === event) as never;
const enable = (on: boolean): void => { t.ai!.settings.update({ tasks: { summaries: on ? { enabled: true, providerId: 'fake', model: 'fake-model' } : { enabled: false } } }, owner); };

describe('credentials', () => {
  it('refuses anonymous (401), a cookie without CSRF (403) and a device token (403) on every route', async () => {
    const id = '01890000-0000-7000-8000-00000000000a';
    const target = { kind: 'item', id };
    const routes: Array<[string, string, unknown?]> = [
      ['POST', P, { target }], ['POST', `${P}/preview`, { target }], ['GET', `${P}?targetKind=item&targetId=${id}`], ['DELETE', `${P}/${id}`], ['GET', `/savesphere/items/${id}/related`],
    ];
    for (const [method, path, body] of routes) {
      const options = body === undefined ? {} : { body };
      expect((await t.h.call(method, path, { noOrigin: true, ...options })).status, `anonymous ${method} ${path}`).toBe(401);
      if (method !== 'GET') expect((await t.h.call(method, path, { cookie: t.owner.cookie, ...options })).status, `no csrf ${method} ${path}`).toBe(403);
      expect((await t.h.call(method, path, { bearer: t.device, noOrigin: true, ...options })).status, `device ${method} ${path}`).toBe(403);
    }
  });

  it('a Hub without the services answers 409 unavailable, no-store', async () => {
    const res = await bare.call('GET', `${P}?targetKind=item&targetId=01890000-0000-7000-8000-00000000000a`);
    expect([res.status, reasonOf(res)]).toEqual([409, 'unavailable']);
    expect(res.raw.headers['cache-control']).toBe('no-store');
  });
});

describe('the owner flow', () => {
  it('refuses while the task is off, previews with no model call, summarizes with a verified citation, reads, goes stale on an edit and deletes', async () => {
    const id = note();
    const target = { kind: 'item', id };
    const off = await t.call('POST', P, { target });
    expect([off.status, reasonOf(off)]).toEqual([409, 'task-disabled']);
    expect(off.raw.headers['cache-control']).toBe('no-store');
    enable(true);

    const preview = await t.ok('POST', `${P}/preview`, { target });
    expect(Value.Check(SaveSphereSummaryPreviewResponse, preview)).toBe(true);
    expect(preview).toMatchObject({ passageCount: 1, itemCount: 1, refusal: null, egress: 'local', existing: false, items: [{ itemId: id, title: 'Pad thai', passages: 1 }] });
    expect(calls).toBe(0);
    expect(t.rows('SELECT * FROM ai_disclosures')).toHaveLength(0);
    expect(await t.ok('GET', `${P}?targetKind=item&targetId=${id}`)).toEqual({ summary: null });

    answer = JSON.stringify({ summary: 'Fry the noodles with tamarind.', points: [{ text: 'Fry the noodles with tamarind', handles: [1] }] });
    const result = await t.ok('POST', P, { target });
    expect(Value.Check(SaveSphereSummarizeResponse, result)).toBe(true);
    expect(result.summary).toMatchObject({ stale: false, source: 'notes', points: [{ unsupported: false, citations: [{ itemId: id, blockId: 'b0', title: 'Pad thai' }] }] });
    expect(calls).toBe(1);

    const read = await t.ok('GET', `${P}?targetKind=item&targetId=${id}`);
    expect(Value.Check(SaveSphereSummaryGetResponse, read)).toBe(true);
    expect(read.summary.id).toBe(result.summary.id);
    expect(read.summary.stale).toBe(false);
    t.sdb.db.prepare("UPDATE doc_blocks SET hash = ? WHERE item_id = ?").run('b'.repeat(64), id);
    expect((await t.ok('GET', `${P}?targetKind=item&targetId=${id}`)).summary.stale).toBe(true);
    expect(JSON.stringify(t.rows('SELECT * FROM summaries'))).not.toContain(SENTINEL);

    const del = await t.ok('DELETE', `${P}/${result.summary.id}`);
    expect(Value.Check(SaveSphereSummaryDeleteResponse, del)).toBe(true);
    expect(del).toEqual({ deleted: 1 });
    expect((await t.call('DELETE', `${P}/${result.summary.id}`)).status).toBe(404);
    enable(false);
  });

  it('answers 409 with the closed reason for no sources, a bad answer and a vault id, 404 for a missing item, and 400 for an unknown field', async () => {
    enable(true);
    const empty = t.ss.notes.items.create({ type: 'note', title: 'Empty' }, owner).id;
    expect(reasonOf(await t.call('POST', P, { target: { kind: 'item', id: empty } }))).toBe('no-sources');
    const id = note('Another');
    answer = 'not json';
    expect(reasonOf(await t.call('POST', P, { target: { kind: 'item', id } }))).toBe('bad-answer');
    expect((await t.call('POST', P, { target: { kind: 'item', id }, extra: 1 })).status).toBe(400);
    expect((await t.call('POST', P, { target: { kind: 'item', id: '01890000-0000-7000-8000-0000000000ff' } })).status).toBe(404);
    expect((await t.call('GET', `${P}?targetKind=item`)).status).toBe(400);
    enable(false);
  });

  it('returns the related items with their reasons and no provider call', async () => {
    const a = note('Subject', 'subject text');
    const b = note('Target', 'target text');
    t.sdb.db.prepare("INSERT INTO links(id, from_item_id, to_item_id, kind, source, created_at) VALUES('l1', ?, ?, 'related', 'manual', ?)").run(a, b, '2026-12-17T00:00:00.000Z');
    const before = calls;
    const res = await t.ok('GET', `/savesphere/items/${a}/related`);
    expect(Value.Check(SaveSphereRelatedResponse, res)).toBe(true);
    expect(res).toEqual({ items: [{ itemId: b, title: 'Target', reason: 'linked', similarity: null }], degraded: 'no-embeddings' });
    expect((await t.ok('GET', `/savesphere/items/${b}/related`)).items).toEqual([{ itemId: a, title: 'Subject', reason: 'backlink', similarity: null }]);
    expect((await t.call('GET', '/savesphere/items/01890000-0000-7000-8000-0000000000ff/related')).status).toBe(404);
    expect(calls).toBe(before);
  });
});

describe('what the audit keeps', () => {
  it('the two events are closed and carry counts and flags only: no summary, title or passage text', () => {
    expect(HUB_AUDIT_EVENTS).toEqual(expect.arrayContaining(['savesphere.summary-created', 'savesphere.summary-deleted']));
    const all = JSON.stringify(listAudit(t.h.hub.hub.db, { limit: 500 }));
    for (const text of [SENTINEL, 'tamarind', 'Pad thai', 'Fry the noodles']) expect(all).not.toContain(text);
    for (const event of ['savesphere.summary-created', 'savesphere.summary-deleted']) {
      const rows = events(event);
      expect(rows.length, event).toBeGreaterThan(0);
      for (const row of rows) for (const [key, value] of Object.entries(row.detail)) if (key !== OUTBOX_REF_DETAIL_KEY) expect(['number', 'boolean'], key).toContain(typeof value);
    }
    expect(JSON.stringify([t.rows('SELECT * FROM ai_disclosures'), t.rows('SELECT * FROM ai_ledger'), t.rows('SELECT * FROM audit_outbox')])).not.toContain(SENTINEL);
  });
});

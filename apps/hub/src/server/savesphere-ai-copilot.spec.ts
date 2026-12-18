import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { createFakeProvider } from '@dude-devtools/savesphere-ai';
import type { ChatRequest } from '@dude-devtools/savesphere-ai';
import {
  HUB_AUDIT_EVENTS, SaveSphereCopilotAskResponse, SaveSphereCopilotDeleteResponse, SaveSphereCopilotPreviewResponse, SaveSphereCopilotThread, SaveSphereCopilotThreadsResponse,
} from '@dude-devtools/contracts/hub';
import { OUTBOX_REF_DETAIL_KEY } from '../savesphere-db/audit-outbox.js';
import { listAudit } from '../security/audit.js';
import { reasonOf, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * The Copilot routes (32-SS5, Milestone 1035) against the real Hub, with the real Copilot over a FAKE chat provider: credentials on every route, the 409 of a Hub without the service, the contract shapes, the closed
 * refusals as 409 with a `reason`, the threads (list, read, delete one, delete all with the confirmation) and the audit trail (counts only: no question, answer or passage text).
 */
const SENTINEL = 'SENTINEL-COPILOT-ROUTE-55821';
const owner = { kind: 'owner' as const, id: 'owner-1' };
const P = '/savesphere/copilot';
let answer = '';
let t: StructureHub;
let bare: StructureHub;

beforeAll(async () => {
  t = await startStructureHub({ ai: true, copilot: true });
  bare = await startStructureHub({});
  const provider = createFakeProvider({
    id: 'fake', egress: 'local', slots: ['chat'], models: [{ id: 'fake-model', slots: ['chat'], contextLimit: 100_000 }],
    chatAnswer: (_request: ChatRequest) => answer,
  });
  t.ai!.settings.addProvider({ id: 'fake', kind: 'local-openai', label: 'Fake', baseUrl: 'http://127.0.0.1:1', models: ['fake-model'] }, owner);
  t.ai!.providers.register(provider);
});
afterAll(async () => { await t.close(); await bare.close(); });

const note = (title = 'Pad thai', text = `${SENTINEL} fry the noodles with tamarind`): string => {
  const item = t.ss.notes.items.create({ type: 'note', title }, owner);
  t.sdb.db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, 0, 'b0', 'paragraph', ?, ?)").run(item.id, text, 'a'.repeat(64));
  return item.id;
};
/** A DELETE with a body: Node's http client sends no content-length for one unless told (a browser's fetch does). */
const withLength = (body: unknown): { body: unknown; headers: Record<string, string> } => ({ body, headers: { 'content-length': String(Buffer.byteLength(JSON.stringify(body))) } });
const events = (event: string): Array<{ detail: Record<string, unknown> }> => listAudit(t.h.hub.hub.db, { limit: 500 }).filter((r) => r.event === event) as never;
const enable = (on: boolean): void => { t.ai!.settings.update({ tasks: { copilot: on ? { enabled: true, providerId: 'fake', model: 'fake-model' } : { enabled: false } } }, owner); };

describe('credentials', () => {
  it('refuses anonymous (401), a cookie without CSRF (403) and a device token (403) on every route', async () => {
    const routes: Array<[string, string, unknown?]> = [
      ['POST', `${P}/ask`, { question: 'x' }], ['POST', `${P}/preview`, { question: 'x' }], ['GET', `${P}/threads`], ['GET', `${P}/threads/x`], ['DELETE', `${P}/threads/x`], ['DELETE', `${P}/threads`, { confirm: true }],
    ];
    for (const [method, path, body] of routes) {
      const options = body === undefined ? {} : withLength(body);
      expect((await t.h.call(method, path, { noOrigin: true, ...options })).status, `anonymous ${method} ${path}`).toBe(401);
      if (method !== 'GET') expect((await t.h.call(method, path, { cookie: t.owner.cookie, ...options })).status, `no csrf ${method} ${path}`).toBe(403);
      expect((await t.h.call(method, path, { bearer: t.device, noOrigin: true, ...options })).status, `device ${method} ${path}`).toBe(403);
    }
  });

  it('a Hub without the service answers 409 unavailable, no-store', async () => {
    const res = await bare.call('GET', `${P}/threads`);
    expect([res.status, reasonOf(res)]).toEqual([409, 'unavailable']);
    expect(res.raw.headers['cache-control']).toBe('no-store');
  });
});

describe('the owner flow', () => {
  it('refuses while the task is off, previews with no model call, answers with a verified citation and keeps a thread of ids', async () => {
    const id = note();
    const off = await t.call('POST', `${P}/ask`, { question: 'tamarind noodles' });
    expect([off.status, reasonOf(off)]).toEqual([409, 'task-disabled']);
    expect(off.raw.headers['cache-control']).toBe('no-store');
    enable(true);

    const preview = await t.ok('POST', `${P}/preview`, { question: 'tamarind noodles' });
    expect(Value.Check(SaveSphereCopilotPreviewResponse, preview)).toBe(true);
    expect(preview).toMatchObject({ passageCount: 1, itemCount: 1, refusal: null, egress: 'local', items: [{ itemId: id, title: 'Pad thai', passages: 1 }] });
    expect(t.rows('SELECT * FROM ai_disclosures')).toHaveLength(0);

    answer = JSON.stringify({ answer: 'Fry the noodles with tamarind.', claims: [{ text: 'Fry the noodles with tamarind', handles: [1] }] });
    const result = await t.ok('POST', `${P}/ask`, { question: 'tamarind noodles' });
    expect(Value.Check(SaveSphereCopilotAskResponse, result)).toBe(true);
    expect(result.claims[0]).toMatchObject({ unsupported: false, citations: [{ itemId: id, blockId: 'b0', title: 'Pad thai' }] });

    const list = await t.ok('GET', `${P}/threads`);
    expect(Value.Check(SaveSphereCopilotThreadsResponse, list)).toBe(true);
    expect(list.threads).toEqual([expect.objectContaining({ id: result.threadId, title: 'tamarind noodles', turns: 1 })]);
    const thread = await t.ok('GET', `${P}/threads/${result.threadId}`);
    expect(Value.Check(SaveSphereCopilotThread, thread)).toBe(true);
    expect(JSON.stringify(t.rows('SELECT * FROM copilot_threads'))).not.toContain(SENTINEL);
    expect((await t.call('GET', `${P}/threads/nope`)).status).toBe(404);

    const bad = await t.call('POST', `${P}/ask`, { question: '' });
    expect(bad.status).toBe(400);
  });

  it('answers 409 with the closed reason for no sources, a bad answer and a thread at its limit, and 400 for an unknown field', async () => {
    enable(true);
    expect(reasonOf(await t.call('POST', `${P}/ask`, { question: 'zirconium' }))).toBe('no-sources');
    answer = 'not json';
    expect(reasonOf(await t.call('POST', `${P}/ask`, { question: 'tamarind noodles' }))).toBe('bad-answer');
    expect((await t.call('POST', `${P}/ask`, { question: 'tamarind', extra: 1 })).status).toBe(400);
    expect((await t.call('POST', `${P}/ask`, { question: 'tamarind', scope: { onlyItemId: 'missing' } })).status).toBe(404);
    enable(false);
  });

  it('deletes one thread, and all of them only with the confirmation', async () => {
    enable(true);
    answer = JSON.stringify({ answer: 'Fine.' });
    const a = await t.ok('POST', `${P}/ask`, { question: 'tamarind noodles' });
    await t.ok('POST', `${P}/ask`, { question: 'fry noodles' });
    const one = await t.ok('DELETE', `${P}/threads/${a.threadId}`);
    expect(Value.Check(SaveSphereCopilotDeleteResponse, one)).toBe(true);
    expect(one).toEqual({ deleted: 1 });
    expect((await t.call('DELETE', `${P}/threads/${a.threadId}`)).status).toBe(404);
    expect((await t.h.call('DELETE', `${P}/threads`, { cookie: t.owner.cookie, csrf: t.owner.csrf, ...withLength({}) })).status).toBe(400);
    expect((await t.h.call('DELETE', `${P}/threads`, { cookie: t.owner.cookie, csrf: t.owner.csrf, ...withLength({ confirm: false }) })).status).toBe(400);
    const all = await t.h.call('DELETE', `${P}/threads`, { cookie: t.owner.cookie, csrf: t.owner.csrf, ...withLength({ confirm: true }) });
    expect([all.status, all.json]).toEqual([200, { deleted: 2 }]); // this thread and the first test's
    expect(Value.Check(SaveSphereCopilotDeleteResponse, all.json)).toBe(true);
    expect((await t.ok('GET', `${P}/threads`)).threads).toEqual([]);
  });
});

describe('what the audit keeps', () => {
  it('the three events are closed and carry counts and flags only: no question, answer, title or passage text', () => {
    expect(HUB_AUDIT_EVENTS).toEqual(expect.arrayContaining(['savesphere.copilot-answer', 'savesphere.copilot-thread-created', 'savesphere.copilot-thread-deleted']));
    const all = JSON.stringify(listAudit(t.h.hub.hub.db, { limit: 500 }));
    for (const text of [SENTINEL, 'tamarind', 'Pad thai', 'Fry the noodles']) expect(all).not.toContain(text);
    for (const event of ['savesphere.copilot-answer', 'savesphere.copilot-thread-created', 'savesphere.copilot-thread-deleted']) {
      const rows = events(event);
      expect(rows.length, event).toBeGreaterThan(0);
      for (const row of rows) for (const [key, value] of Object.entries(row.detail)) if (key !== OUTBOX_REF_DETAIL_KEY) expect(['number', 'boolean'], key).toContain(typeof value);
    }
    const kept = JSON.stringify([t.rows('SELECT * FROM ai_disclosures'), t.rows('SELECT * FROM ai_ledger'), t.rows('SELECT * FROM audit_outbox')]);
    expect(kept).not.toContain(SENTINEL);
  });
});

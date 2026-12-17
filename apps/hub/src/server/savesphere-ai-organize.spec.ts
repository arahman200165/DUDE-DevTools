import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { createFakeProvider } from '@dude-devtools/savesphere-ai';
import type { ChatRequest } from '@dude-devtools/savesphere-ai';
import {
  HUB_AUDIT_EVENTS, SaveSphereAcceptProposalResponse, SaveSphereInboxListResponse, SaveSphereItemProposalResponse, SaveSphereNearDuplicatesResponse, SaveSphereOrganizeRequestResponse, SaveSpherePinsResponse,
  SaveSphereProposalsResponse, SaveSphereRejectProposalResponse, SaveSphereUndoProposalResponse,
} from '@dude-devtools/contracts/hub';
import { listAudit } from '../security/audit.js';
import { contentHashOfItem } from '../savesphere/ai/pipeline/source.js';
import { B, reasonOf, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * The organization routes (32-SS5, Milestone 1032) against the real Hub, with the real organization stack over a FAKE chat provider: credentials, the 409 of a Hub without the service, the contract shapes, the whole
 * owner flow (request, run, list, accept, history attribution, inbox badge, undo, reject, pins), the audit events (ids and counts only) and the proof that the item's text reaches the model but nothing of it reaches the audit.
 */
const SENTINEL = 'SENTINEL-ROUTE-TEXT-99120';
const owner = { kind: 'owner' as const, id: 'owner-1' };
const ok = { confidence: 0.9, reason: 'a reason' };
const prompts: string[] = [];
let answer = JSON.stringify({ title: { value: 'Thai noodles', ...ok }, tags: { values: [{ name: 'cooking', isNew: true, ...ok }] } });
let t: StructureHub;
let bare: StructureHub;

beforeAll(async () => {
  t = await startStructureHub({ ai: true, aiPipeline: true, organize: true });
  bare = await startStructureHub({});
  const provider = createFakeProvider({
    id: 'fake', egress: 'local', slots: ['chat'], models: [{ id: 'fake-model', slots: ['chat'], contextLimit: 100_000 }],
    chatAnswer: (request: ChatRequest) => { prompts.push(request.messages.map((m) => m.content).join('\n')); return answer; },
  });
  t.ai!.settings.addProvider({ id: 'fake', kind: 'local-openai', label: 'Fake', baseUrl: 'http://127.0.0.1:1', models: ['fake-model'] }, owner);
  t.ai!.providers.register(provider);
  t.ai!.settings.update({ tasks: { organization: { enabled: true, providerId: 'fake', model: 'fake-model' } } }, owner);
});
afterAll(async () => { await t.close(); await bare.close(); });

const P = `${B}/ai/proposals`;
const note = (title = 'Pad thai', text = `${SENTINEL} fry the noodles`): string => {
  const item = t.ss.notes.items.create({ type: 'note', title }, owner);
  t.sdb.db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, 0, 'b0', 'paragraph', ?, ?)").run(item.id, text, 'a'.repeat(64));
  t.sdb.db.prepare("UPDATE items SET inbox_at = ?, inbox_reason = 'capture' WHERE id = ?").run('2026-12-17T10:00:00.000Z', item.id);
  return item.id;
};
const runJob = async (itemId: string): Promise<void> => {
  await t.pipeline!.runJob('ai.organize', { itemId, contentHash: contentHashOfItem(t.sdb.db, itemId), processor: 'organize.llm@organize-v1.p1' }, 1, new AbortController().signal);
};
const events = (event: string): Array<{ detail: Record<string, unknown> }> => listAudit(t.h.hub.hub.db, { limit: 500 }).filter((r) => r.event === event) as never;

describe('credentials', () => {
  it('refuses anonymous (401), a cookie without CSRF (403) and a device token (403) on every route', async () => {
    const routes: Array<[string, string, unknown?]> = [
      ['GET', P], ['GET', `${B}/items/x/proposal`], ['POST', `${P}/x/accept`, {}], ['POST', `${P}/x/reject`, {}], ['POST', `${P}/x/undo`, {}],
      ['PUT', `${B}/items/x/pins`, { pins: { title: true } }], ['POST', `${B}/items/x/organize`, {}], ['GET', `${B}/items/x/near-duplicates`],
    ];
    for (const [method, path, body] of routes) {
      const options = body === undefined ? {} : { body };
      expect((await t.h.call(method, path, { noOrigin: true, ...options })).status, `anonymous ${method} ${path}`).toBe(401);
      if (method !== 'GET') expect((await t.h.call(method, path, { cookie: t.owner.cookie, ...options })).status, `no csrf ${method} ${path}`).toBe(403);
      expect((await t.h.call(method, path, { bearer: t.device, noOrigin: true, ...options })).status, `device ${method} ${path}`).toBe(403);
    }
  });

  it('a Hub without the service answers 409 unavailable, no-store', async () => {
    const res = await bare.call('GET', P);
    expect([res.status, reasonOf(res)]).toEqual([409, 'unavailable']);
    expect(res.raw.headers['cache-control']).toBe('no-store');
  });
});

describe('the owner flow', () => {
  it('request, run, list, accept (one AI revision in the history), inbox badge, undo', async () => {
    const id = note();
    const requested = await t.ok('POST', `${B}/items/${id}/organize`, {});
    expect(Value.Check(SaveSphereOrganizeRequestResponse, requested)).toBe(true);
    expect(requested).toEqual({ itemId: id, queued: true });
    expect(await t.ok('POST', `${B}/items/${id}/organize`, {})).toEqual({ itemId: id, queued: false, reason: 'already-queued' });
    await runJob(id);

    const prompt = prompts[prompts.length - 1]!;
    expect(prompt).toContain(SENTINEL);

    const list = await t.ok('GET', `${P}?itemId=${id}`);
    expect(Value.Check(SaveSphereProposalsResponse, list)).toBe(true);
    expect(list.proposals).toHaveLength(1);
    const proposal = list.proposals[0];
    expect(proposal).toMatchObject({ itemId: id, status: 'open', stale: false, suggestionCount: 2, fields: { title: { value: 'Thai noodles' } } });
    const one = await t.ok('GET', `${B}/items/${id}/proposal`);
    expect(Value.Check(SaveSphereItemProposalResponse, one)).toBe(true);
    expect(one.proposal.id).toBe(proposal.id);
    expect((await t.ok('GET', `${B}/items/${note('Other')}/proposal`)).proposal).toBeNull();

    // The inbox carries the count and nothing else of the suggestion.
    const inbox = await t.ok('GET', `${B}/inbox`);
    expect(Value.Check(SaveSphereInboxListResponse, inbox)).toBe(true);
    const entry = inbox.entries.find((e: { item: { id: string } }) => e.item.id === id);
    expect(entry.suggestionCount).toBe(2);
    expect(JSON.stringify(inbox)).not.toContain('Thai noodles');

    const startRevision = t.ss.notes.items.get(id)!.revision;
    const accepted = await t.ok('POST', `${P}/${proposal.id}/accept`, {});
    expect(Value.Check(SaveSphereAcceptProposalResponse, accepted)).toBe(true);
    expect(accepted).toMatchObject({ proposalId: proposal.id, itemId: id, mode: 'suggest', status: 'applied' });
    expect(t.ss.notes.items.get(id)).toMatchObject({ title: 'Thai noodles', tags: ['cooking'] });
    expect((await t.call('POST', `${P}/${proposal.id}/accept`, {})).status).toBe(409);

    expect(t.rows(`SELECT actor FROM item_revisions WHERE item_id = '${id}' AND revision > ${startRevision}`).every((r: { actor: string | null }) => r.actor === 'ai')).toBe(true);
    expect((await t.ok('GET', `${B}/inbox`)).entries.find((e: { item: { id: string } }) => e.item.id === id)?.suggestionCount).toBeUndefined();

    const undone = await t.ok('POST', `${P}/${proposal.id}/undo`, {});
    expect(Value.Check(SaveSphereUndoProposalResponse, undone)).toBe(true);
    expect(undone).toMatchObject({ restored: 2, skipped: 0 });
    expect(t.ss.notes.items.get(id)).toMatchObject({ title: 'Pad thai', tags: [] });
    expect((await t.call('POST', `${P}/${proposal.id}/undo`, {})).status).toBeGreaterThanOrEqual(400);
  });

  it('reject records the prior, pins and refuses a second decision; unknown ids are 404', async () => {
    answer = JSON.stringify({ title: { value: 'Another', ...ok } });
    const id = note('Reject me');
    await t.ok('POST', `${B}/items/${id}/organize`, {});
    await runJob(id);
    const proposal = (await t.ok('GET', `${B}/items/${id}/proposal`)).proposal;
    const rejected = await t.ok('POST', `${P}/${proposal.id}/reject`, { neverSuggestTags: ['x'] });
    expect(Value.Check(SaveSphereRejectProposalResponse, rejected)).toBe(true);
    expect(rejected).toMatchObject({ rejected: ['title'], pinned: ['title'], blockedTags: 1, status: 'rejected' });
    expect((await t.call('POST', `${P}/${proposal.id}/reject`, {})).status).toBe(409);
    expect((await t.call('POST', `${P}/nope/accept`, {})).status).toBe(404);
    expect((await t.call('GET', `${B}/items/nope/proposal`)).status).toBe(404);
  });

  it('pins: set through the route, audited with counts only', async () => {
    const id = note('Pin me');
    const res = await t.ok('PUT', `${B}/items/${id}/pins`, { pins: { type: true, destination: true } });
    expect(Value.Check(SaveSpherePinsResponse, res)).toBe(true);
    expect(res.pins).toEqual({ type: true, destination: true });
    expect(t.ss.notes.items.get(id)!.pins).toEqual({ type: true, destination: true });
    expect((await t.call('PUT', `${B}/items/${id}/pins`, { pins: { title: false } })).status).toBe(400);
    expect((await t.call('PUT', `${B}/items/${id}/pins`, { pins: { body: true } })).status).toBe(400);
    expect(events('savesphere.ai-pin-set').some((e) => e.detail['itemId'] === id)).toBe(true);
  });

  it('near-duplicates: the contract shape with a reason when there are no vectors, and no model call', async () => {
    const id = note('Dupe');
    const before = prompts.length;
    const res = await t.ok('GET', `${B}/items/${id}/near-duplicates`);
    expect(Value.Check(SaveSphereNearDuplicatesResponse, res)).toBe(true);
    expect(res).toMatchObject({ itemId: id, duplicates: [], reason: 'vectors-unavailable', mergeHint: { flow: 'merge-by-hand' } });
    expect(prompts.length).toBe(before);
  });

  it('a vault or trashed item is 404 on the item routes, and a disabled task says why', async () => {
    const id = note('Trash me');
    t.ss.notes.items.trash(id, owner);
    for (const [method, path, body] of [['POST', `${B}/items/${id}/organize`, {}], ['GET', `${B}/items/${id}/proposal`], ['GET', `${B}/items/${id}/near-duplicates`], ['PUT', `${B}/items/${id}/pins`, { pins: { title: true } }]] as const) {
      expect((await t.call(method, path, body)).status, `${method} ${path}`).toBe(404);
    }
    t.ai!.settings.update({ tasks: { organization: { enabled: false } } }, owner);
    expect(await t.ok('POST', `${B}/items/${note('Off')}/organize`, {})).toMatchObject({ queued: false, reason: 'task-disabled' });
    t.ai!.settings.update({ tasks: { organization: { enabled: true, providerId: 'fake', model: 'fake-model' } } }, owner);
  });
});

describe('what the audit and the logs keep', () => {
  it('the four events are closed, carry ids and counts only, and no item text reaches the audit trail', () => {
    expect(HUB_AUDIT_EVENTS).toEqual(expect.arrayContaining(['savesphere.ai-proposal-applied', 'savesphere.ai-proposal-rejected', 'savesphere.ai-proposal-undone', 'savesphere.ai-pin-set']));
    const all = JSON.stringify(listAudit(t.h.hub.hub.db, { limit: 500 }));
    for (const text of [SENTINEL, 'Thai noodles', 'fry the noodles', 'cooking']) expect(all).not.toContain(text);
    const applied = events('savesphere.ai-proposal-applied');
    expect(applied.length).toBeGreaterThan(0);
    for (const e of applied) for (const value of Object.values(e.detail)) expect(['string', 'number', 'boolean']).toContain(typeof value);
    expect(applied[0]!.detail).toMatchObject({ mode: 'suggest', fields: 2 });
    const kept = JSON.stringify([t.rows('SELECT * FROM ai_disclosures'), t.rows('SELECT * FROM ai_ledger'), t.rows('SELECT payload_json, result_json, last_error FROM jobs'), t.rows('SELECT * FROM audit_outbox')]);
    expect(kept).not.toContain(SENTINEL);
  });
});

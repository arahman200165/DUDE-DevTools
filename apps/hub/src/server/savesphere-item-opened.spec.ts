import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { SaveSphereItemComputedResponse, SaveSphereItemOpenedResponse } from '@dude-devtools/contracts/hub';
import { listAudit } from '../security/audit.js';
import { startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/** The last-opened signal and the Hub-computed values of one item (32-SS6, Milestone 1097). */
const owner = { kind: 'owner' as const, id: 'owner-1' };
const missing = '01890000-0000-7000-8000-0000000000ff';
let t: StructureHub;
beforeAll(async () => { t = await startStructureHub({}); });
afterAll(async () => { await t.close(); });

const reasonFor = async (itemId: string): Promise<string | undefined> =>
  ((await t.call('GET', '/savesphere/resurface?mode=review')).json as { candidates: Array<{ itemId: string; reason: string }> }).candidates.find((c) => c.itemId === itemId)?.reason;

describe('POST /items/:id/opened', () => {
  it('records once a day, moves no revision, and takes the item off the stale list', async () => {
    const item = t.ss.notes.items.create({ type: 'note', title: 'Old' }, owner);
    const stamp = new Date(Date.now() - 90 * 86_400_000).toISOString();
    t.sdb.db.prepare('UPDATE items SET updated_at = ?, created_at = ? WHERE id = ?').run(stamp, stamp, item.id);
    expect(await reasonFor(item.id)).toMatch(/Not changed/);

    const first = await t.call('POST', `/savesphere/items/${item.id}/opened`);
    expect(first.status).toBe(200);
    expect(Value.Check(SaveSphereItemOpenedResponse, first.json)).toBe(true);
    expect(first.json).toEqual({ recorded: true });
    expect((await t.call('POST', `/savesphere/items/${item.id}/opened`)).json).toEqual({ recorded: false });
    expect(await reasonFor(item.id)).toBeUndefined();
    expect(t.ss.notes.items.get(item.id)).toMatchObject({ revision: item.revision, updatedAt: stamp });
    expect(listAudit(t.h.hub.hub.db, { limit: 500 }).filter((r) => r.event === 'savesphere.item-opened')).toHaveLength(1);
  });

  it('is 404 for an unknown item (so for a vault item, which has no items row) and 403 for a device', async () => {
    expect((await t.call('POST', `/savesphere/items/${missing}/opened`)).status).toBe(404);
    expect((await t.h.call('POST', `/savesphere/items/${missing}/opened`, { bearer: t.device, noOrigin: true })).status).toBe(403);
  });
});

describe('GET /items/:id/computed', () => {
  it('answers the computed values of the item type, and 404 for an unknown item', async () => {
    const note = t.ss.notes.items.create({ type: 'note', title: 'N' }, owner);
    const points = (await t.call('POST', '/savesphere/properties', { typeId: 'builtin:note', name: 'Points', kind: 'number' })).json as { id: string };
    const twice = (await t.call('POST', '/savesphere/properties', { typeId: 'builtin:note', name: 'Twice', kind: 'formula', config: { source: `prop("${points.id}") * 2` } })).json as { id: string };
    await t.call('PATCH', `/savesphere/items/${note.id}/properties`, { changes: [{ propertyId: points.id, value: 4, basedOnRevision: 0 }] });
    const res = await t.call('GET', `/savesphere/items/${note.id}/computed`);
    expect(res.status).toBe(200);
    expect(Value.Check(SaveSphereItemComputedResponse, res.json)).toBe(true);
    expect((res.json as { computed: Record<string, unknown> }).computed[twice.id]).toEqual({ ok: true, value: 8 });
    expect((await t.call('GET', `/savesphere/items/${missing}/computed`)).status).toBe(404);
  });
});

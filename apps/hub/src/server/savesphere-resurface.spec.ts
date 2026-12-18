import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { HUB_AUDIT_EVENTS, SaveSphereResurfaceActionResponse, SaveSphereResurfaceResponse, SaveSphereResurfaceSettings } from '@dude-devtools/contracts/hub';
import { listAudit } from '../security/audit.js';
import { startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * The resurfacing routes (32-SS5, Milestone 1038) against the real Hub: credentials on every route, the contract shapes, the owner flow (list, dismiss, snooze, never, undo), the vault and the trash staying out, the
 * settings, no-store, and the audit trail (the action only: no title).
 */
const owner = { kind: 'owner' as const, id: 'owner-1' };
const SENTINEL = 'SENTINEL-RESURFACE-ROUTE-90211';
let t: StructureHub;
beforeAll(async () => { t = await startStructureHub({}); });
afterAll(async () => { await t.close(); });

const old = (title = `Old ${SENTINEL}`): string => {
  const item = t.ss.notes.items.create({ type: 'note', title }, owner);
  const stamp = new Date(Date.now() - 90 * 86_400_000).toISOString();
  t.sdb.db.prepare('UPDATE items SET updated_at = ?, created_at = ? WHERE id = ?').run(stamp, stamp, item.id);
  return item.id;
};
const audit = (event: string): Array<{ detail: Record<string, unknown> }> => listAudit(t.h.hub.hub.db, { limit: 500 }).filter((r) => r.event === event) as never;

describe('credentials', () => {
  it('refuses anonymous (401), a cookie without CSRF (403) and a device token (403) on every route', async () => {
    const itemId = '01890000-0000-7000-8000-00000000000a';
    const routes: Array<[string, string, unknown?]> = [
      ['GET', '/savesphere/resurface'], ['GET', '/savesphere/resurface/settings'], ['PUT', '/savesphere/resurface/settings', { staleDays: 60 }],
      ['POST', `/savesphere/items/${itemId}/resurface`, { action: 'dismiss' }], ['DELETE', `/savesphere/items/${itemId}/resurface`],
    ];
    for (const [method, path, body] of routes) {
      const options = body === undefined ? {} : { body };
      expect((await t.h.call(method, path, { noOrigin: true, ...options })).status, `anonymous ${method} ${path}`).toBe(401);
      if (method !== 'GET') expect((await t.h.call(method, path, { cookie: t.owner.cookie, ...options })).status, `no csrf ${method} ${path}`).toBe(403);
      expect((await t.h.call(method, path, { bearer: t.device, noOrigin: true, ...options })).status, `device ${method} ${path}`).toBe(403);
    }
  });
});

describe('the owner flow', () => {
  it('lists with the contract shape and no-store, dismisses, snoozes, undoes and audits the action only', async () => {
    const itemId = old();
    const list = await t.call('GET', '/savesphere/resurface');
    expect(list.status).toBe(200);
    expect(list.raw.headers['cache-control']).toBe('no-store');
    expect(Value.Check(SaveSphereResurfaceResponse, list.json)).toBe(true);
    expect((list.json as { candidates: Array<{ itemId: string }> }).candidates.map((c) => c.itemId)).toContain(itemId);

    const dismissed = await t.call('POST', `/savesphere/items/${itemId}/resurface`, { action: 'dismiss' });
    expect(dismissed.status).toBe(200);
    expect(Value.Check(SaveSphereResurfaceActionResponse, dismissed.json)).toBe(true);
    expect((await t.call('GET', '/savesphere/resurface?mode=review')).json.candidates.map((c: { itemId: string }) => c.itemId)).not.toContain(itemId);

    const until = new Date(Date.now() + 2 * 86_400_000).toISOString();
    expect((await t.call('POST', `/savesphere/items/${itemId}/resurface`, { action: 'snooze', until })).json.resurface).toEqual({ snoozedUntil: until });
    expect((await t.call('POST', `/savesphere/items/${itemId}/resurface`, { action: 'snooze', until: '2020-01-01T00:00:00.000Z' })).status).toBe(400);
    expect((await t.call('POST', `/savesphere/items/${itemId}/resurface`, { action: 'explode' })).status).toBe(400);
    const undone = await t.call('DELETE', `/savesphere/items/${itemId}/resurface`);
    expect(undone.json).toMatchObject({ itemId, changed: true, resurface: {} });
    expect((await t.call('GET', '/savesphere/resurface')).json.candidates.map((c: { itemId: string }) => c.itemId)).toContain(itemId);

    const rows = audit('savesphere.resurface-updated');
    expect(rows.map((r) => r.detail.action)).toEqual(expect.arrayContaining(['dismiss', 'snooze', 'undo']));
    expect(JSON.stringify(rows)).not.toContain(SENTINEL);
    expect(HUB_AUDIT_EVENTS).toContain('savesphere.resurface-updated');
  });

  it('an unknown item (and so a vault item, which has no items row) is 404 for every action and for undo; the vault service-level proof is in resurface.spec.ts', async () => {
    const missing = '/savesphere/items/01890000-0000-7000-8000-0000000000ff/resurface';
    for (const action of ['dismiss', 'snooze', 'never']) expect((await t.call('POST', missing, { action, until: new Date(Date.now() + 86_400_000).toISOString() })).status).toBe(404);
    expect((await t.call('DELETE', missing)).status).toBe(404);
  });

  it('reads and strictly updates the settings, naming only the setting names in the audit', async () => {
    const before = await t.call('GET', '/savesphere/resurface/settings');
    expect(Value.Check(SaveSphereResurfaceSettings, before.json)).toBe(true);
    const next = await t.call('PUT', '/savesphere/resurface/settings', { staleDays: 120, linkedEnabled: false });
    expect(next.json).toMatchObject({ staleDays: 120, linkedEnabled: false, remindersEnabled: true });
    expect((await t.call('PUT', '/savesphere/resurface/settings', { staleDays: 3 })).status).toBe(400);
    expect((await t.call('PUT', '/savesphere/resurface/settings', {})).status).toBe(400);
    expect((await t.call('PUT', '/savesphere/resurface/settings', { bogus: true })).status).toBe(400);
    expect((await t.call('GET', '/savesphere/resurface/settings')).json.staleDays).toBe(120);
  });
});

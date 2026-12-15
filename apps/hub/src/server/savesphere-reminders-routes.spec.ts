import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { SaveSphereReminder, SaveSphereReminderDeleteResponse, SaveSphereReminderSettings, SaveSphereRemindersRescheduleResponse, SaveSphereRemindersResponse } from '@dude-devtools/contracts/hub';
import { listAudit } from '../security/audit.js';
import { B, reasonOf, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * The SaveSphere reminder routes (32-SS5, Milestone 1016, PD-248) against the real Hub over a real savesphere.db: credentials (owner only; device 403; anonymous 401; CSRF), the contract shapes, derivation from a task's
 * due, custom reminders and their limit, snooze and dismiss, reschedule on a zone change, the settings, the typed refusals and the audit trail (ids and counts only). The service rules are specced in
 * `savesphere/structure/reminders-service.spec.ts`.
 */
let t: StructureHub;
beforeAll(async () => { t = await startStructureHub(); });
afterAll(async () => { await t.close(); });

const GONE = '0198f8a0-0000-7000-8000-000000000000';
const count = (table: string): number => t.rows(`SELECT COUNT(*) AS n FROM ${table}`)[0].n as number;
const AT = '2026-12-18T09:00:00.000Z';
const newNote = async (title = 'Plan the trip'): Promise<any> => t.ok('POST', `${B}/items`, { type: 'note', title }, 201);
const dueTask = async (due: string, title = 'Pay rent'): Promise<any> => {
  const task = await t.ok('POST', `${B}/items`, { type: 'task', title }, 201);
  await t.ok('PUT', `${B}/items/${task.id}/properties/builtin:task:due`, { value: due, basedOnRevision: 0 });
  return task;
};

describe('credentials', () => {
  it('reports SaveSphere ready when an owner browser attaches to a provisioned Hub', async () => {
    const attach = await t.ok('POST', '/web/attach', { installationId: 'reminders-browser', label: 'Browser' });
    expect(attach.saveSphereReady).toBe(true);
  });

  it('refuses anonymous (401), a cookie without CSRF (403) and a device token (403) on every route; accepts the owner bearer', async () => {
    const note = await newNote();
    const probes: Array<[string, string, unknown?]> = [
      ['GET', `${B}/reminders`], ['POST', `${B}/reminders`, { itemId: note.id, at: AT }], ['PATCH', `${B}/reminders/r1`, { state: 'dismissed' }], ['DELETE', `${B}/reminders/r1`],
      ['POST', `${B}/reminders/reschedule`, { kind: 'time-set' }], ['GET', `${B}/reminders/settings`], ['PUT', `${B}/reminders/settings`, { quietHours: null }],
    ];
    const before = [count('change_feed'), count('reminders'), count('audit_outbox')];
    for (const [method, path, body] of probes) {
      const extra = body === undefined ? {} : { body };
      expect((await t.h.call(method, path, { noOrigin: true, ...extra })).status, `anonymous ${method} ${path}`).toBe(401);
      if (method !== 'GET') expect((await t.h.call(method, path, { cookie: t.owner.cookie, ...extra })).status, `no csrf ${method} ${path}`).toBe(403);
      expect((await t.h.call(method, path, { bearer: t.device, noOrigin: true, ...extra })).status, `device ${method} ${path}`).toBe(403);
    }
    expect([count('change_feed'), count('reminders'), count('audit_outbox')]).toEqual(before);
    expect((await t.h.call('GET', `${B}/reminders`, { bearer: t.bearer, noOrigin: true })).status).toBe(200);
  });
});

describe('derived and custom reminders', () => {
  it('lists the reminder a task due derives, creates, snoozes, dismisses and deletes a custom one, with contract shapes and ids-only audit rows', async () => {
    const task = await dueTask('2026-12-20', 'Secret title for the audit check');
    const derived = await t.ok('GET', `${B}/reminders?itemId=${task.id}`);
    expect(Value.Check(SaveSphereRemindersResponse, derived)).toBe(true);
    expect(derived.reminders).toEqual([expect.objectContaining({ id: `rem:${task.id}:due:0`, kind: 'due', at: '2026-12-20T09:00:00.000Z', state: 'pending' })]);

    const note = await newNote('Secret note title');
    const made = await t.ok('POST', `${B}/reminders`, { itemId: note.id, at: AT, id: 'route-r1' }, 201);
    expect(Value.Check(SaveSphereReminder, made)).toBe(true);
    expect(made).toMatchObject({ id: 'route-r1', itemId: note.id, kind: 'custom', at: AT, state: 'pending', snoozedUntil: null });
    const snoozed = await t.ok('PATCH', `${B}/reminders/route-r1`, { state: 'snoozed', snoozedUntil: '2026-12-18T10:00:00.000Z' });
    expect(snoozed).toMatchObject({ state: 'snoozed', snoozedUntil: '2026-12-18T10:00:00.000Z' });
    const dismissed = await t.ok('PATCH', `${B}/reminders/route-r1`, { state: 'dismissed' });
    expect(dismissed).toMatchObject({ state: 'dismissed', snoozedUntil: null });
    expect((await t.ok('GET', `${B}/reminders?state=dismissed&itemId=${note.id}`)).reminders).toHaveLength(1);
    const deleted = await t.ok('DELETE', `${B}/reminders/route-r1`);
    expect(Value.Check(SaveSphereReminderDeleteResponse, deleted)).toBe(true);
    expect((await t.ok('GET', `${B}/reminders?itemId=${note.id}`)).reminders).toEqual([]);

    const events = listAudit(t.h.hub.hub.db, { limit: 500 }).filter((row) => row.event.startsWith('savesphere.reminder-') && JSON.stringify(row).includes('route-r1'));
    expect(events.map((row) => row.event).sort()).toEqual(['savesphere.reminder-created', 'savesphere.reminder-deleted', 'savesphere.reminder-updated', 'savesphere.reminder-updated']);
    expect(JSON.stringify(events)).not.toContain('Secret');
  });

  it('limits an item to ten reminders (400 limit-exceeded) and pages the list', async () => {
    const note = await newNote();
    for (let i = 0; i < 10; i += 1) await t.ok('POST', `${B}/reminders`, { itemId: note.id, at: `2027-01-${String(10 + i)}T09:00:00.000Z` }, 201);
    const over = await t.call('POST', `${B}/reminders`, { itemId: note.id, at: '2027-02-01T09:00:00.000Z' });
    expect([over.status, reasonOf(over)]).toEqual([400, 'limit-exceeded']);
    const first = await t.ok('GET', `${B}/reminders?itemId=${note.id}&limit=4`);
    expect(first.reminders).toHaveLength(4);
    const next = await t.ok('GET', `${B}/reminders?itemId=${note.id}&limit=4&cursor=${encodeURIComponent(first.nextCursor)}`);
    expect(next.reminders[0].at > first.reminders[3].at).toBe(true);
  });

  it('reschedules on a zone change (counts only, the zone is stored) and reads and writes the settings', async () => {
    const task = await dueTask('2026-12-24');
    const result = await t.ok('POST', `${B}/reminders/reschedule`, { kind: 'zone-changed', newTz: 'America/New_York' });
    expect(Value.Check(SaveSphereRemindersRescheduleResponse, result)).toBe(true);
    expect(result.tasks).toBeGreaterThanOrEqual(1);
    expect((await t.ok('GET', `${B}/reminders?itemId=${task.id}`)).reminders[0].at).toBe('2026-12-24T14:00:00.000Z');
    const settings = await t.ok('GET', `${B}/reminders/settings`);
    expect(Value.Check(SaveSphereReminderSettings, settings)).toBe(true);
    expect(settings).toMatchObject({ ownerTimeZone: 'America/New_York', quietHours: null });
    const put = await t.ok('PUT', `${B}/reminders/settings`, { defaultOffsetsMinutes: [0, 60], quietHours: { start: '22:00', end: '07:00', tz: 'Europe/Paris' } });
    expect(put).toEqual({ defaultOffsetsMinutes: [0, 60], quietHours: { start: '22:00', end: '07:00', tz: 'Europe/Paris' }, ownerTimeZone: 'America/New_York' });
    expect((await t.ok('GET', `${B}/reminders?itemId=${task.id}`)).reminders).toHaveLength(2);
    await t.ok('PUT', `${B}/reminders/settings`, { defaultOffsetsMinutes: [0], quietHours: null });
  });
});

describe('refusals', () => {
  it('maps unknown, trashed and vault-shaped ids to 404, derived delete and move and bad input to 400, and writes nothing', async () => {
    const task = await dueTask('2026-12-20');
    const note = await newNote();
    const trashed = await newNote();
    await t.ok('POST', `${B}/items/${trashed.id}/trash`, {});
    const derivedId = `rem:${task.id}:due:0`;
    const before = [count('change_feed'), count('reminders'), count('audit_outbox')];
    const unknown = await t.call('POST', `${B}/reminders`, { itemId: GONE, at: AT });
    expect([unknown.status, reasonOf(unknown)]).toEqual([404, 'not-found']);
    expect((await t.call('POST', `${B}/reminders`, { itemId: trashed.id, at: AT })).status).toBe(404);
    expect((await t.call('PATCH', `${B}/reminders/nope`, { state: 'dismissed' })).status).toBe(404);
    expect((await t.call('DELETE', `${B}/reminders/nope`)).status).toBe(404);
    expect((await t.call('DELETE', `${B}/reminders/${encodeURIComponent(derivedId)}`)).status).toBe(400);
    expect((await t.call('PATCH', `${B}/reminders/${encodeURIComponent(derivedId)}`, { at: AT })).status).toBe(400);
    expect((await t.call('PATCH', `${B}/reminders/${encodeURIComponent(derivedId)}`, { state: 'snoozed' })).status).toBe(400); // a snooze needs its end
    expect((await t.call('POST', `${B}/reminders`, { itemId: note.id, at: 'someday' })).status).toBe(400);
    expect((await t.call('POST', `${B}/reminders`, { itemId: note.id, at: AT, kind: 'due' })).status).toBe(400);
    expect((await t.call('POST', `${B}/reminders`, { itemId: note.id, at: AT, id: 'bad id!' })).status).toBe(400);
    expect((await t.call('PATCH', `${B}/reminders/${encodeURIComponent(derivedId)}`, {})).status).toBe(400);
    expect((await t.call('POST', `${B}/reminders/reschedule`, { kind: 'zone-changed' })).status).toBe(400);
    expect((await t.call('POST', `${B}/reminders/reschedule`, { kind: 'zone-changed', newTz: 'Mars/Base' })).status).toBe(400);
    expect((await t.call('POST', `${B}/reminders/reschedule`, { kind: 'due-changed' })).status).toBe(400);
    expect((await t.call('PUT', `${B}/reminders/settings`, {})).status).toBe(400);
    expect((await t.call('PUT', `${B}/reminders/settings`, { defaultOffsetsMinutes: [1, 1] })).status).toBe(400);
    expect((await t.call('PUT', `${B}/reminders/settings`, { ownerTimeZone: 'Mars/Base' })).status).toBe(400);
    expect((await t.call('GET', `${B}/reminders?limit=abc`)).status).toBe(400);
    expect((await t.call('GET', `${B}/reminders?from=soon`)).status).toBe(400);
    expect((await t.call('GET', `${B}/reminders?cursor=%%%`)).status).toBe(400);
    expect([count('change_feed'), count('reminders'), count('audit_outbox')]).toEqual(before);
  });
});

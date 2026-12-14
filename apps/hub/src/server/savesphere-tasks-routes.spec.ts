import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { SaveSphereTaskCompleteResponse, SaveSphereTaskCompleteUndoResponse, SaveSphereTaskCompletionsResponse, SaveSphereTaskSkipResponse, SaveSphereTaskSkipUndoResponse, SaveSphereTasksSummary } from '@dude-devtools/contracts/hub';
import { listAudit } from '../security/audit.js';
import { B, reasonOf, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * The SaveSphere task routes (32-SS5, Milestone 1015, PD-247) against the real Hub over a real savesphere.db: credentials (owner only; device 403; anonymous 401; CSRF), the contract shapes, the typed refusals
 * (404 unknown, trashed and vault-shaped ids, 400 non-task and malformed, 409 stale undo), the completion log paging and the audit trail (ids and counts only). The service rules are specced in
 * `savesphere/structure/tasks-service.spec.ts`.
 */
let t: StructureHub;
beforeAll(async () => { t = await startStructureHub(); });
afterAll(async () => { await t.close(); });

const GONE = '0198f8a0-0000-7000-8000-000000000000';
const newTask = async (title = 'Pay rent'): Promise<any> => t.ok('POST', `${B}/items`, { type: 'task', title }, 201);
const count = (table: string): number => t.rows(`SELECT COUNT(*) AS n FROM ${table}`)[0].n as number;

describe('credentials', () => {
  it('refuses anonymous (401), a cookie without CSRF (403) and a device token (403) on all four routes; accepts the owner bearer', async () => {
    const task = await newTask();
    const probes: Array<[string, string, unknown?]> = [
      ['POST', `${B}/tasks/${task.id}/complete`, {}], ['POST', `${B}/tasks/${task.id}/complete/undo`, { revisionId: 'x' }], ['GET', `${B}/tasks/${task.id}/completions`], ['GET', `${B}/tasks/summary`],
    ];
    const before = [count('change_feed'), count('task_completions'), count('structure_revisions')];
    for (const [method, path, body] of probes) {
      const anonymous = await t.h.call(method, path, { noOrigin: true, ...(body === undefined ? {} : { body }) });
      expect(anonymous.status, `anonymous ${method} ${path}`).toBe(401);
      if (method !== 'GET') {
        const noCsrf = await t.h.call(method, path, { cookie: t.owner.cookie, ...(body === undefined ? {} : { body }) });
        expect(noCsrf.status, `no csrf ${method} ${path}`).toBe(403);
      }
      const asDevice = await t.h.call(method, path, { bearer: t.device, noOrigin: true, ...(body === undefined ? {} : { body }) });
      expect(asDevice.status, `device ${method} ${path}`).toBe(403);
    }
    expect([count('change_feed'), count('task_completions'), count('structure_revisions')]).toEqual(before);
    expect((await t.h.call('GET', `${B}/tasks/summary`, { bearer: t.bearer, noOrigin: true })).status).toBe(200);
    const viaBearer = await t.h.call('POST', `${B}/tasks/${task.id}/complete`, { bearer: t.bearer, noOrigin: true, body: {} });
    expect(viaBearer.status, viaBearer.raw.body).toBe(200);
  });
});

describe('complete, undo and the log', () => {
  it('completes with the contract shape, reads the log, undoes, and writes one audit row per change with ids only', async () => {
    const task = await newTask('Secret title for the audit check');
    const done = await t.ok('POST', `${B}/tasks/${task.id}/complete`, {});
    expect(Value.Check(SaveSphereTaskCompleteResponse, done)).toBe(true);
    expect(done).toMatchObject({ advanced: false, replayed: false, task: { itemId: task.id, status: 'done', due: null }, completion: { taskId: task.id, satisfiedDue: null } });
    expect(done.task.completedAt).toBe(done.completion.completedAt);
    // The item is readable and its stored properties are the ordinary ones.
    const props = await t.ok('GET', `${B}/items/${task.id}/properties`);
    expect(props.values.map((v: any) => [v.propertyId, v.value]).sort()).toEqual([['builtin:task:completed_at', done.task.completedAt], ['builtin:task:status', 'done']]);

    const log = await t.ok('GET', `${B}/tasks/${task.id}/completions`);
    expect(Value.Check(SaveSphereTaskCompletionsResponse, log)).toBe(true);
    expect(log).toEqual({ completions: [done.completion], nextCursor: null });

    const undone = await t.ok('POST', `${B}/tasks/${task.id}/complete/undo`, { revisionId: done.revisionId });
    expect(Value.Check(SaveSphereTaskCompleteUndoResponse, undone)).toBe(true);
    expect(undone).toMatchObject({ removedCompletionId: done.completion.id, task: { status: 'todo', completedAt: null } });
    expect((await t.ok('GET', `${B}/tasks/${task.id}/completions`)).completions).toEqual([]);

    const events = listAudit(t.h.hub.hub.db, { limit: 300 }).filter((row) => row.event.startsWith('savesphere.task-') && JSON.stringify(row).includes(task.id));
    expect(events.map((row) => row.event).sort()).toEqual(['savesphere.task-completed', 'savesphere.task-completion-undone']);
    expect(JSON.stringify(events)).not.toContain('Secret title');
    expect(JSON.stringify(events)).toContain(task.id);
  });

  it('replays an idempotent completion id, and pages the log newest first', async () => {
    const task = await newTask();
    const first = await t.ok('POST', `${B}/tasks/${task.id}/complete`, { id: 'route-c1' });
    const replay = await t.ok('POST', `${B}/tasks/${task.id}/complete`, { id: 'route-c1' });
    expect(replay).toMatchObject({ replayed: true, revisionId: first.revisionId, completion: first.completion });
    expect(t.rows(`SELECT COUNT(*) AS n FROM task_completions WHERE task_id = '${task.id}'`)).toEqual([{ n: 1 }]);
    t.sdb.db.exec(`INSERT INTO task_completions(id, task_id, completed_at, created_at) VALUES ('page-a', '${task.id}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'), ('page-b', '${task.id}', '2026-01-02T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`);
    const one = await t.ok('GET', `${B}/tasks/${task.id}/completions?limit=2`);
    expect(one.completions).toHaveLength(2);
    expect(one.completions[0].id).toBe('route-c1'); // today is newer than the seeded rows
    expect(one.nextCursor).toEqual(expect.any(String));
    const two = await t.ok('GET', `${B}/tasks/${task.id}/completions?limit=2&cursor=${encodeURIComponent(one.nextCursor)}`);
    expect(two).toEqual({ completions: [expect.objectContaining({ id: 'page-a' })], nextCursor: null });
  });

  it('answers the summary with the soft limit', async () => {
    await newTask();
    const summary = await t.ok('GET', `${B}/tasks/summary`);
    expect(Value.Check(SaveSphereTasksSummary, summary)).toBe(true);
    expect(summary).toMatchObject({ softLimit: 20000, overSoftLimit: false });
    expect(summary.total).toBeGreaterThanOrEqual(1);
  });
});

describe('refusals', () => {
  it('maps unknown and trashed ids to 404, a non-task, a done task and bad input to 400, a stale undo to 409, and writes nothing', async () => {
    const note = await t.ok('POST', `${B}/items`, { type: 'note', title: 'Just a note' }, 201);
    const trashed = await newTask();
    await t.ok('POST', `${B}/items/${trashed.id}/trash`, {});
    const finished = await newTask();
    const done = await t.ok('POST', `${B}/tasks/${finished.id}/complete`, {});
    const before = [count('change_feed'), count('task_completions'), count('structure_revisions'), count('audit_outbox')];

    const unknown = await t.call('POST', `${B}/tasks/${GONE}/complete`, {});
    expect([unknown.status, reasonOf(unknown)]).toEqual([404, 'not-found']);
    expect((await t.call('GET', `${B}/tasks/${GONE}/completions`)).status).toBe(404);
    expect((await t.call('POST', `${B}/tasks/${trashed.id}/complete`, {})).status).toBe(404);
    expect((await t.call('POST', `${B}/tasks/${GONE}/complete/undo`, { revisionId: 'x' })).status).toBe(404);
    const notTask = await t.call('POST', `${B}/tasks/${note.id}/complete`, {});
    expect([notTask.status, reasonOf(notTask)]).toEqual([400, 'invalid']);
    const already = await t.call('POST', `${B}/tasks/${finished.id}/complete`, {});
    expect([already.status, reasonOf(already)]).toEqual([400, 'invalid']);
    // Schema refusals: a malformed id, extra fields, an empty or doubled undo.
    expect((await t.call('POST', `${B}/tasks/${finished.id}/complete`, { id: 'bad id!' })).status).toBe(400);
    expect((await t.call('POST', `${B}/tasks/${finished.id}/complete`, { extra: 1 })).status).toBe(400);
    expect((await t.call('POST', `${B}/tasks/bad%20id/complete`, {})).status).toBe(400);
    expect((await t.call('POST', `${B}/tasks/${finished.id}/complete/undo`, {})).status).toBe(400);
    expect((await t.call('POST', `${B}/tasks/${finished.id}/complete/undo`, { revisionId: done.revisionId, completionId: 'x' })).status).toBe(400);
    expect((await t.call('GET', `${B}/tasks/${finished.id}/completions?limit=abc`)).status).toBe(400);
    expect((await t.call('GET', `${B}/tasks/${finished.id}/completions?cursor=%%%`)).status).toBe(400);
    expect([count('change_feed'), count('task_completions'), count('structure_revisions'), count('audit_outbox')]).toEqual(before);

    // The task changed since the completion: the undo is a 409 stale-plan and changes nothing.
    const status = (await t.ok('GET', `${B}/items/${finished.id}/properties`)).values.find((v: any) => v.propertyId === 'builtin:task:status');
    await t.ok('PUT', `${B}/items/${finished.id}/properties/builtin:task:status`, { value: 'doing', basedOnRevision: status.revision });
    const afterEdit = [count('change_feed'), count('task_completions')];
    const stale = await t.call('POST', `${B}/tasks/${finished.id}/complete/undo`, { revisionId: done.revisionId });
    expect([stale.status, reasonOf(stale)]).toEqual([409, 'stale-plan']);
    expect([count('change_feed'), count('task_completions')]).toEqual(afterEdit);
  });
});

describe('recurrence: complete with a zone, skip and its undo (Milestone 1016, PD-248)', () => {
  const setProperty = async (id: string, propertyId: string, value: string): Promise<void> => {
    const current = (await t.ok('GET', `${B}/items/${id}/properties`)).values.find((v: any) => v.propertyId === propertyId);
    await t.ok('PUT', `${B}/items/${id}/properties/${propertyId}`, { value, basedOnRevision: current?.revision ?? 0 });
  };
  const recurring = async (due: string, rule: string): Promise<any> => {
    const task = await newTask('Water the plants');
    await setProperty(task.id, 'builtin:task:due', due);
    await setProperty(task.id, 'builtin:task:recurrence', rule);
    return task;
  };

  it('completes a recurring task in the request zone (advanced, still todo), and refuses an unknown zone and an invalid rule', async () => {
    const task = await recurring('2026-03-07T14:00:00.000Z', 'FREQ=DAILY');
    const bad = await t.call('POST', `${B}/tasks/${task.id}/complete`, { tz: 'Mars/Base' });
    expect([bad.status, reasonOf(bad)]).toEqual([400, 'invalid']);
    expect((await t.call('POST', `${B}/tasks/${task.id}/complete`, { tz: 'not a zone' })).status).toBe(400);
    const done = await t.ok('POST', `${B}/tasks/${task.id}/complete`, { tz: 'America/New_York' });
    expect(Value.Check(SaveSphereTaskCompleteResponse, done)).toBe(true);
    expect(done).toMatchObject({ advanced: true, task: { status: 'todo', due: '2026-03-08T13:00:00.000Z' }, completion: { satisfiedDue: '2026-03-07T14:00:00.000Z' } });
    const refused = await t.call('PUT', `${B}/items/${task.id}/properties/builtin:task:recurrence`, { value: 'every sunday', basedOnRevision: 1 });
    expect(refused.status).toBe(400);
  });

  it('skips with no completion row, answers the contract shape, undoes, and audits ids only', async () => {
    const task = await recurring('2026-10-24', 'FREQ=WEEKLY');
    const skipped = await t.ok('POST', `${B}/tasks/${task.id}/skip`, {});
    expect(Value.Check(SaveSphereTaskSkipResponse, skipped)).toBe(true);
    expect(skipped).toMatchObject({ skippedDue: '2026-10-24', task: { itemId: task.id, status: 'todo' } });
    expect(skipped.task.due > '2026-10-24').toBe(true);
    expect(t.rows(`SELECT COUNT(*) AS n FROM task_completions WHERE task_id = '${task.id}'`)).toEqual([{ n: 0 }]);
    const undone = await t.ok('POST', `${B}/tasks/${task.id}/skip/undo`, { revisionId: skipped.revisionId });
    expect(Value.Check(SaveSphereTaskSkipUndoResponse, undone)).toBe(true);
    expect(undone.task.due).toBe('2026-10-24');
    const events = listAudit(t.h.hub.hub.db, { limit: 400 }).filter((row) => row.event.startsWith('savesphere.task-skip') && JSON.stringify(row).includes(task.id));
    expect(events.map((row) => row.event).sort()).toEqual(['savesphere.task-skip-undone', 'savesphere.task-skipped']);
    expect(JSON.stringify(events)).not.toContain('Water the plants');
  });

  it('maps a task that does not recur, an unknown id, a stale undo and bad input to typed refusals and writes nothing', async () => {
    const plain = await newTask();
    await setProperty(plain.id, 'builtin:task:due', '2026-12-20');
    const task = await recurring('2026-10-24', 'FREQ=WEEKLY');
    const skipped = await t.ok('POST', `${B}/tasks/${task.id}/skip`, {});
    await setProperty(task.id, 'builtin:task:due', '2027-01-01');
    const before = [count('change_feed'), count('structure_revisions'), count('audit_outbox')];
    const notRecurring = await t.call('POST', `${B}/tasks/${plain.id}/skip`, {});
    expect([notRecurring.status, reasonOf(notRecurring)]).toEqual([400, 'invalid']);
    expect((await t.call('POST', `${B}/tasks/${GONE}/skip`, {})).status).toBe(404);
    expect((await t.call('POST', `${B}/tasks/${task.id}/skip`, { tz: 'Mars/Base' })).status).toBe(400);
    expect((await t.call('POST', `${B}/tasks/${task.id}/skip`, { now: 'x' })).status).toBe(400);
    expect((await t.call('POST', `${B}/tasks/${task.id}/skip/undo`, {})).status).toBe(400);
    expect((await t.call('POST', `${B}/tasks/${task.id}/skip/undo`, { revisionId: 'nope' })).status).toBe(404);
    const stale = await t.call('POST', `${B}/tasks/${task.id}/skip/undo`, { revisionId: skipped.revisionId });
    expect([stale.status, reasonOf(stale)]).toEqual([409, 'stale-plan']);
    expect([count('change_feed'), count('structure_revisions'), count('audit_outbox')]).toEqual(before);
  });

  it('refuses anonymous (401), a cookie without CSRF (403) and a device token (403) on both skip routes', async () => {
    const task = await recurring('2026-10-24', 'FREQ=WEEKLY');
    for (const [path, body] of [[`${B}/tasks/${task.id}/skip`, {}], [`${B}/tasks/${task.id}/skip/undo`, { revisionId: 'x' }]] as const) {
      expect((await t.h.call('POST', path, { noOrigin: true, body })).status).toBe(401);
      expect((await t.h.call('POST', path, { cookie: t.owner.cookie, body })).status).toBe(403);
      expect((await t.h.call('POST', path, { bearer: t.device, noOrigin: true, body })).status).toBe(403);
    }
    expect(count('task_completions') >= 0 && t.rows(`SELECT COUNT(*) AS n FROM structure_revisions WHERE kind = 'task-skip' AND entity_id = '${task.id}'`)).toEqual([{ n: 0 }]);
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import { TASKS_SOFT_LIMIT, TASK_COMPLETION_LOG_LIMIT } from '@dude-devtools/savesphere';
import { SAVESPHERE_TASKS_SOFT_LIMIT, SAVESPHERE_TASK_COMPLETION_LOG_LIMIT } from '@dude-devtools/contracts/hub';
import { createItemsService } from '../items-service.js';
import { OWNER as VAULT_OWNER, openVaultFixture } from '../vault/vault-fixture.js';
import { createStructureServices } from './index.js';
import { fail, openStructureFixture } from './structure-fixture.js';

let fx: ReturnType<typeof openStructureFixture>;
afterEach(() => fx?.close());

const STATUS = 'builtin:task:status';
const DUE = 'builtin:task:due';
const DONE_AT = 'builtin:task:completed_at';

const task = (title = 'Pay rent') => fx.items.create({ type: 'task', title }, fx.owner);
const value = (itemId: string, propertyId: string): unknown => fx.structure.itemProperties.get(itemId).values.find((v) => v.propertyId === propertyId)?.value ?? null;
const write = (itemId: string, propertyId: string, v: string | null): void => {
  const current = fx.structure.itemProperties.get(itemId).values.find((x) => x.propertyId === propertyId);
  fx.structure.itemProperties.write(itemId, [{ propertyId, value: v, basedOnRevision: current?.revision ?? 0 }], fx.owner);
};
const rows = (sql: string): any[] => fx.db.prepare(sql).all() as any[];
const feedOf = (kind: string): Array<{ entity_id: string; op: string; revision: number }> => rows(`SELECT entity_id, op, revision FROM change_feed WHERE entity_kind = '${kind}' ORDER BY seq`);

describe('tasks service: complete', () => {
  it('sets status and completed_at through the ordinary write path, appends the log row and its feed row, and writes one undoable revision and one audit row', () => {
    fx = openStructureFixture();
    const t = task();
    write(t.id, DUE, '2026-12-20');
    fx.advance();
    const before = fx.items.get(t.id)!;
    const feedBefore = rows('SELECT COUNT(*) AS n FROM change_feed')[0].n;
    const result = fx.structure.tasks.complete(t.id, {}, fx.owner);
    const now = new Date(fx.now()).toISOString();
    expect(result).toMatchObject({ advanced: false, replayed: false, task: { itemId: t.id, status: 'done', due: '2026-12-20', completedAt: now } });
    expect(result.completion).toMatchObject({ taskId: t.id, completedAt: now, satisfiedDue: '2026-12-20' });
    expect(result.revisionId).toEqual(expect.any(String));
    expect([value(t.id, STATUS), value(t.id, DONE_AT), value(t.id, DUE)]).toEqual(['done', now, '2026-12-20']);
    expect(fx.items.get(t.id)!.revision).toBe(before.revision + 1); // one bump for the property write
    expect(rows('SELECT id, task_id, completed_at, satisfied_due, prior_status, revision FROM task_completions')).toEqual([
      { id: result.completion.id, task_id: t.id, completed_at: now, satisfied_due: '2026-12-20', prior_status: 'todo', revision: 1 },
    ]);
    // The feed: the two ordinary item-property rows, the item row, the derived due reminder the completion withdraws (Milestone 1016), and the completion row.
    expect(rows(`SELECT entity_kind, entity_id, op FROM change_feed WHERE seq > ${feedBefore} ORDER BY seq`).map((r) => `${r.entity_kind}:${r.op}`)).toEqual(['item-property:upsert', 'item-property:upsert', 'item:upsert', 'reminder:delete', 'task-completion:upsert']);
    expect(feedOf('task-completion')).toEqual([{ entity_id: result.completion.id, op: 'upsert', revision: 1 }]);
    expect(rows("SELECT kind, entity_id, affected, undone_at FROM structure_revisions WHERE kind = 'task-complete'")).toEqual([{ kind: 'task-complete', entity_id: t.id, affected: 1, undone_at: null }]);
    const audit = fx.outbox().filter((row) => row.event === 'savesphere.task-completed');
    expect(audit).toHaveLength(1);
    expect(JSON.parse(audit[0]!.payload_json ?? '{}')).toMatchObject({ taskId: t.id, completionId: result.completion.id, advanced: false });
    expect(audit[0]!.payload_json).not.toContain('Pay rent');
  });

  it('advances a recurring task through the advanceDue injection point (Milestone 1016): due moves, the task stays todo, the log keeps the due it satisfied', () => {
    fx = openStructureFixture();
    const structure = createStructureServices(fx.ctx, { items: fx.items, tasks: { advanceDue: (t) => (t.due === '2026-12-20' ? '2026-12-27' : null) } });
    const t = task();
    write(t.id, DUE, '2026-12-20');
    fx.advance();
    const result = structure.tasks.complete(t.id, {}, fx.owner);
    expect(result).toMatchObject({ advanced: true, task: { status: 'todo', due: '2026-12-27' } });
    expect(result.completion.satisfiedDue).toBe('2026-12-20');
    // The series ends when the callback says so.
    fx.advance();
    expect(structure.tasks.complete(t.id, {}, fx.owner)).toMatchObject({ advanced: false, task: { status: 'done' } });
  });

  it('is idempotent by completion id: a replay changes nothing and names the same revision', () => {
    fx = openStructureFixture();
    const t = task();
    const first = fx.structure.tasks.complete(t.id, { id: 'done-1' }, fx.owner);
    fx.advance();
    const feed = rows('SELECT COUNT(*) AS n FROM change_feed')[0].n;
    const again = fx.structure.tasks.complete(t.id, { id: 'done-1' }, fx.owner);
    expect(again).toMatchObject({ replayed: true, revisionId: first.revisionId, completion: first.completion });
    expect(rows('SELECT COUNT(*) AS n FROM change_feed')[0].n).toBe(feed);
    expect(rows('SELECT COUNT(*) AS n FROM task_completions')[0].n).toBe(1);
    expect(rows("SELECT COUNT(*) AS n FROM structure_revisions WHERE kind = 'task-complete'")[0].n).toBe(1);
    expect(fx.outbox().filter((row) => row.event === 'savesphere.task-completed')).toHaveLength(1);
    // Another task cannot reuse the id.
    expect(fail(() => fx.structure.tasks.complete(task('Other').id, { id: 'done-1' }, fx.owner)).code).toBe('exists');
  });

  it('refuses an unknown, a trashed, a vault and a non-task item, a malformed id and a task that is already done', () => {
    fx = openStructureFixture();
    const t = task();
    expect(fail(() => fx.structure.tasks.complete('01890000-0000-7000-8000-00000000dead', {}, fx.owner)).code).toBe('not-found');
    expect(fail(() => fx.structure.tasks.complete(fx.note('A note').id, {}, fx.owner))).toMatchObject({ code: 'invalid' });
    expect(fail(() => fx.structure.tasks.complete(t.id, { id: 'bad id!' }, fx.owner)).code).toBe('invalid');
    fx.items.trash(t.id, fx.owner);
    expect(fail(() => fx.structure.tasks.complete(t.id, {}, fx.owner)).code).toBe('not-found');
    const open = task('Open');
    fx.structure.tasks.complete(open.id, {}, fx.owner);
    expect(fail(() => fx.structure.tasks.complete(open.id, {}, fx.owner)).code).toBe('invalid');
    expect(rows('SELECT COUNT(*) AS n FROM task_completions')[0].n).toBe(1); // every refusal wrote nothing
  });

  it('answers a vault item (and any unknown item) with not-found and writes nothing', () => {
    const vault = openVaultFixture();
    try {
      const structure = createStructureServices(vault.ctx, { items: createItemsService(vault.ctx, { docs: () => undefined }) });
      vault.vault.create(vault.caller());
      const secret = vault.vault.createItem(VAULT_OWNER, { type: 'secure-note', title: 'Wifi', fields: { body: 'router: tulip-8841' } });
      const owner = { kind: 'owner', id: 'o' } as const;
      expect(fail(() => structure.tasks.complete(secret.id, {}, owner)).code).toBe('not-found');
      expect(fail(() => structure.tasks.listCompletions(secret.id)).code).toBe('not-found');
      expect(fail(() => structure.tasks.appendCompletion({ id: 'c1', taskId: secret.id, completedAt: '2026-12-14T00:00:00.000Z', satisfiedDue: null }, owner)).code).toBe('not-found');
      expect(vault.db.prepare('SELECT COUNT(*) AS n FROM task_completions').get()).toEqual({ n: 0 });
      expect(vault.db.prepare("SELECT COUNT(*) AS n FROM change_feed WHERE entity_kind = 'task-completion'").get()).toEqual({ n: 0 });
    } finally { vault.close(); }
  });

  it('prunes the log to the newest 1,000 per task, keeping other tasks untouched', () => {
    fx = openStructureFixture();
    expect([TASK_COMPLETION_LOG_LIMIT, TASKS_SOFT_LIMIT]).toEqual([SAVESPHERE_TASK_COMPLETION_LOG_LIMIT, SAVESPHERE_TASKS_SOFT_LIMIT]);
    const t = task();
    const other = task('Other');
    const insert = fx.db.prepare('INSERT INTO task_completions(id, task_id, completed_at, satisfied_due, created_at) VALUES(?, ?, ?, NULL, ?)');
    fx.db.exec('BEGIN');
    for (let i = 0; i < TASK_COMPLETION_LOG_LIMIT; i++) insert.run(`old-${String(i).padStart(4, '0')}`, t.id, new Date(Date.parse('2026-01-01T00:00:00.000Z') + i * 60_000).toISOString(), '2026-12-01T00:00:00.000Z');
    for (let i = 0; i < 3; i++) insert.run(`other-${i}`, other.id, '2026-01-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
    fx.db.exec('COMMIT');
    const result = fx.structure.tasks.complete(t.id, {}, fx.owner);
    expect(rows('SELECT COUNT(*) AS n FROM task_completions WHERE task_id = ?'.replace('?', `'${t.id}'`))[0].n).toBe(TASK_COMPLETION_LOG_LIMIT);
    expect(rows(`SELECT id FROM task_completions WHERE task_id = '${t.id}' AND id = 'old-0000'`)).toEqual([]); // the oldest went
    expect(rows(`SELECT id FROM task_completions WHERE id = '${result.completion.id}'`)).toHaveLength(1);
    expect(rows(`SELECT COUNT(*) AS n FROM task_completions WHERE task_id = '${other.id}'`)[0].n).toBe(3);
    expect(JSON.parse(fx.outbox().filter((row) => row.event === 'savesphere.task-completed')[0]!.payload_json ?? '{}')).toMatchObject({ pruned: 1 });
  });
});

describe('tasks service: undo', () => {
  it('restores status, completed_at and due, withdraws the log row with a feed delete, and cannot be undone twice', () => {
    fx = openStructureFixture();
    const t = task();
    write(t.id, DUE, '2026-12-20');
    fx.advance();
    const done = fx.structure.tasks.complete(t.id, {}, fx.owner);
    fx.advance();
    const undone = fx.structure.tasks.undoComplete(t.id, { revisionId: done.revisionId! }, fx.owner);
    expect(undone).toMatchObject({ removedCompletionId: done.completion.id, task: { status: 'todo', completedAt: null, due: '2026-12-20' } });
    expect([value(t.id, STATUS), value(t.id, DONE_AT), value(t.id, DUE)]).toEqual([null, null, '2026-12-20']); // it had no stored status before, so it has none again
    expect(rows('SELECT COUNT(*) AS n FROM task_completions')[0].n).toBe(0);
    expect(feedOf('task-completion').map((r) => r.op)).toEqual(['upsert', 'delete']);
    expect(rows(`SELECT 1 AS x FROM tombstones WHERE entity_kind = 'task-completion' AND entity_id = '${done.completion.id}'`)).toHaveLength(1);
    expect(rows("SELECT undone_at FROM structure_revisions WHERE kind = 'task-complete'")[0].undone_at).not.toBeNull();
    expect(fx.outbox().filter((row) => row.event === 'savesphere.task-completion-undone')).toHaveLength(1);
    expect(fail(() => fx.structure.tasks.undoComplete(t.id, { revisionId: done.revisionId! }, fx.owner)).code).toBe('invalid');
    // The task can be completed again.
    fx.advance();
    expect(fx.structure.tasks.complete(t.id, {}, fx.owner).task.status).toBe('done');
  });

  it('undoes by completion id, and restores an explicit previous status', () => {
    fx = openStructureFixture();
    const t = task();
    write(t.id, STATUS, 'doing');
    fx.advance();
    const done = fx.structure.tasks.complete(t.id, { id: 'c-1' }, fx.owner);
    expect(value(t.id, STATUS)).toBe('done');
    fx.structure.tasks.undoComplete(t.id, { completionId: 'c-1' }, fx.owner);
    expect(value(t.id, STATUS)).toBe('doing');
    expect(done.revisionId).not.toBeNull();
    expect(fail(() => fx.structure.tasks.undoComplete(t.id, { completionId: 'c-1' }, fx.owner)).code).toBe('not-found'); // already undone: no live revision for it
  });

  it('is refused with stale-plan once the task changed since, and then changes nothing', () => {
    fx = openStructureFixture();
    const t = task();
    fx.advance();
    const done = fx.structure.tasks.complete(t.id, {}, fx.owner);
    fx.advance();
    write(t.id, STATUS, 'doing'); // the owner reopened it
    const feed = rows('SELECT COUNT(*) AS n FROM change_feed')[0].n;
    expect(fail(() => fx.structure.tasks.undoComplete(t.id, { revisionId: done.revisionId! }, fx.owner)).code).toBe('stale-plan');
    expect(rows('SELECT COUNT(*) AS n FROM change_feed')[0].n).toBe(feed);
    expect(rows('SELECT COUNT(*) AS n FROM task_completions')[0].n).toBe(1);
    expect(rows("SELECT undone_at FROM structure_revisions WHERE kind = 'task-complete'")[0].undone_at).toBeNull();
    // A title edit is not a change of what the completion wrote.
    const u = task('Other');
    fx.advance();
    const doneU = fx.structure.tasks.complete(u.id, {}, fx.owner);
    fx.items.update(u.id, { basedOnRevision: fx.items.get(u.id)!.revision, patch: { title: 'Renamed' } }, fx.owner);
    expect(fx.structure.tasks.undoComplete(u.id, { revisionId: doneU.revisionId! }, fx.owner).task.status).toBe('todo');
  });

  it('refuses a request that names neither or both, an unknown revision, and the revision of another task', () => {
    fx = openStructureFixture();
    const t = task();
    const other = task('Other');
    const done = fx.structure.tasks.complete(t.id, {}, fx.owner);
    expect(fail(() => fx.structure.tasks.undoComplete(t.id, {}, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.tasks.undoComplete(t.id, { revisionId: done.revisionId!, completionId: 'x' }, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.tasks.undoComplete(t.id, { revisionId: 'nope' }, fx.owner)).code).toBe('not-found');
    expect(fail(() => fx.structure.tasks.undoComplete(other.id, { revisionId: done.revisionId! }, fx.owner)).code).toBe('not-found');
  });

  it('still restores the task when the completion row was pruned away', () => {
    fx = openStructureFixture();
    const t = task();
    fx.advance();
    const done = fx.structure.tasks.complete(t.id, {}, fx.owner);
    fx.db.prepare('DELETE FROM task_completions').run();
    const undone = fx.structure.tasks.undoComplete(t.id, { revisionId: done.revisionId! }, fx.owner);
    expect(undone.task.status).toBe('todo');
    expect(feedOf('task-completion').map((r) => r.op)).toEqual(['upsert']); // no row to withdraw, so no delete
  });
});

describe('tasks service: log and counts', () => {
  it('lists the log newest first in pages with a keyset cursor', () => {
    fx = openStructureFixture();
    const t = task();
    const insert = fx.db.prepare('INSERT INTO task_completions(id, task_id, completed_at, satisfied_due, created_at) VALUES(?, ?, ?, NULL, ?)');
    for (let i = 0; i < 5; i++) insert.run(`c${i}`, t.id, `2026-12-1${i}T00:00:00.000Z`, '2026-12-14T00:00:00.000Z');
    insert.run('c5', t.id, '2026-12-14T00:00:00.000Z', '2026-12-14T00:00:00.000Z'); // same instant as c4: the id breaks the tie
    const first = fx.structure.tasks.listCompletions(t.id, { limit: 4 });
    expect(first.completions.map((c) => c.id)).toEqual(['c5', 'c4', 'c3', 'c2']);
    expect(first.nextCursor).not.toBeNull();
    const second = fx.structure.tasks.listCompletions(t.id, { limit: 4, cursor: first.nextCursor! });
    expect(second.completions.map((c) => c.id)).toEqual(['c1', 'c0']);
    expect(second.nextCursor).toBeNull();
    expect(fail(() => fx.structure.tasks.listCompletions(t.id, { cursor: 'not a cursor' })).code).toBe('invalid');
    expect(fail(() => fx.structure.tasks.listCompletions(fx.note('N').id)).code).toBe('not-found');
    expect(fx.structure.tasks.listCompletions(task('Empty').id)).toEqual({ completions: [], nextCursor: null });
  });

  it('counts live tasks against the soft limit and never refuses a write past it', () => {
    fx = openStructureFixture();
    expect(fx.structure.tasks.counts()).toEqual({ total: 0, softLimit: 20000, overSoftLimit: false });
    const a = task('A');
    task('B');
    fx.note('Not a task');
    fx.items.trash(a.id, fx.owner);
    expect(fx.structure.tasks.counts()).toMatchObject({ total: 1, overSoftLimit: false });
  });

  it('appends a completion recorded elsewhere once, idempotently, without touching the task', () => {
    fx = openStructureFixture();
    const t = task();
    const rev = fx.items.get(t.id)!.revision;
    const record = { id: 'remote-1', taskId: t.id, completedAt: '2026-12-14T08:00:00.000Z', satisfiedDue: '2026-12-14' };
    expect(fx.structure.tasks.appendCompletion(record, { kind: 'device', id: 'device-a' })).toBe(true);
    expect(fx.structure.tasks.appendCompletion(record, { kind: 'device', id: 'device-a' })).toBe(false);
    expect(fx.structure.tasks.listCompletions(t.id).completions).toEqual([record]);
    expect(fx.items.get(t.id)!.revision).toBe(rev);
    expect(value(t.id, STATUS)).toBeNull();
    expect(feedOf('task-completion')).toEqual([{ entity_id: 'remote-1', op: 'upsert', revision: 1 }]);
    expect(rows("SELECT device_id FROM change_feed WHERE entity_kind = 'task-completion'")).toEqual([{ device_id: 'device-a' }]);
    expect(fail(() => fx.structure.tasks.appendCompletion({ ...record, taskId: task('Other').id }, fx.owner)).code).toBe('exists');
    expect(fail(() => fx.structure.tasks.appendCompletion({ ...record, id: 'bad id' }, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.tasks.appendCompletion({ ...record, id: 'r2', taskId: fx.note('N').id }, fx.owner)).code).toBe('not-found');
  });
});

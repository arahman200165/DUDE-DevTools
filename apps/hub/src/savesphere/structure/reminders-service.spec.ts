import { afterEach, describe, expect, it } from 'vitest';
import { RECURRENCE_PROPERTY_ID, REMINDERS_PER_ITEM_LIMIT } from '@dude-devtools/savesphere';
import { createStructureServices } from './index.js';
import { OWNER as VAULT_OWNER, openVaultFixture } from '../vault/vault-fixture.js';
import { createItemsService } from '../items-service.js';
import { DEVICE_A, DEVICE_B, fail, openStructureFixture } from './structure-fixture.js';

/**
 * Reminders on the Hub (32-SS5, Milestone 1016, PD-248): derivation from a task's due and the owner's offsets inside the write that moved it, preservation of a resolved reminder, reschedule on a zone change (a
 * DST zone), custom reminders and their limit, the vault refusal, and snooze or dismiss merged last-writer-wins so two actors converge. The pure derivation is specced in `packages/savesphere/src/reminder.spec.ts`.
 */
let fx: ReturnType<typeof openStructureFixture>;
afterEach(() => fx?.close());

const DUE = 'builtin:task:due';
const STATUS = 'builtin:task:status';
const task = (title = 'Pay rent') => fx.items.create({ type: 'task', title }, fx.owner);
const write = (itemId: string, propertyId: string, v: string | null): void => {
  const current = fx.structure.itemProperties.get(itemId).values.find((x) => x.propertyId === propertyId);
  fx.structure.itemProperties.write(itemId, [{ propertyId, value: v, basedOnRevision: current?.revision ?? 0 }], fx.owner);
};
const rows = (sql: string): any[] => fx.db.prepare(sql).all() as any[];
const list = (itemId?: string) => fx.structure.reminders.list(itemId === undefined ? {} : { itemId }).reminders;
const feedOf = (kind: string) => rows(`SELECT entity_id, op, revision FROM change_feed WHERE entity_kind = '${kind}' ORDER BY seq`);

describe('derivation', () => {
  it('a task with a due gets a due reminder at the all-day time in the owner zone, in the write that set it; a changed due reschedules it; no due removes it', () => {
    fx = openStructureFixture();
    const t = task();
    expect(list(t.id)).toEqual([]);
    write(t.id, DUE, '2026-12-20');
    expect(list(t.id)).toEqual([{ id: `rem:${t.id}:due:0`, itemId: t.id, kind: 'due', at: '2026-12-20T09:00:00.000Z', state: 'pending', snoozedUntil: null, updatedAt: expect.any(String) }]);
    expect(feedOf('reminder')).toEqual([{ entity_id: `rem:${t.id}:due:0`, op: 'upsert', revision: 1 }]);
    fx.advance();
    write(t.id, DUE, '2026-12-22');
    expect(list(t.id)[0]).toMatchObject({ at: '2026-12-22T09:00:00.000Z', state: 'pending' });
    expect(feedOf('reminder').map((r) => `${r.op}:${r.revision}`)).toEqual(['upsert:1', 'upsert:2']);
    write(t.id, DUE, null);
    expect(list(t.id)).toEqual([]);
    expect(feedOf('reminder').at(-1)).toEqual({ entity_id: `rem:${t.id}:due:0`, op: 'delete', revision: 3 });
    expect(rows("SELECT COUNT(*) AS n FROM tombstones WHERE entity_kind = 'reminder'")[0].n).toBe(1);
  });

  it('is idempotent: a write that does not move the due or status adds no reminder feed row, and a re-derivation changes nothing', () => {
    fx = openStructureFixture();
    const t = task();
    write(t.id, DUE, '2026-12-20');
    write(t.id, 'builtin:task:priority', 'high');
    write(t.id, DUE, '2026-12-20'); // unchanged value
    expect(feedOf('reminder')).toHaveLength(1);
    expect(fx.structure.reminders.recomputeTask(t.id, fx.now(), null)).toEqual({ upserted: 0, removed: 0 });
  });

  it('a done or cancelled task has none, and reopening it derives them again; a note never has a derived one', () => {
    fx = openStructureFixture();
    const t = task();
    write(t.id, DUE, '2026-12-20');
    write(t.id, STATUS, 'done');
    expect(list(t.id)).toEqual([]);
    write(t.id, STATUS, 'todo');
    expect(list(t.id)).toHaveLength(1);
    write(t.id, STATUS, 'cancelled');
    expect(list(t.id)).toEqual([]);
    const note = fx.note();
    expect(fx.structure.reminders.recomputeTask(note.id, fx.now(), null)).toEqual({ upserted: 0, removed: 0 });
  });

  it('derives due and before rows from the default offsets (at most the per-item limit) and preserves a dismissed one while its instant is unchanged', () => {
    fx = openStructureFixture();
    fx.structure.reminders.updateSettings({ defaultOffsetsMinutes: [0, 60, 1440] }, fx.owner);
    const t = task();
    write(t.id, DUE, '2026-12-20');
    expect(list(t.id).map((r) => [r.id.split(':').slice(2).join(':'), r.kind, r.at])).toEqual([
      ['before:1440', 'before', '2026-12-19T09:00:00.000Z'], ['before:60', 'before', '2026-12-20T08:00:00.000Z'], ['due:0', 'due', '2026-12-20T09:00:00.000Z'],
    ]);
    const due = list(t.id).find((r) => r.kind === 'due')!;
    fx.advance();
    fx.structure.reminders.update(due.id, { state: 'dismissed' }, fx.owner);
    fx.advance();
    write(t.id, 'builtin:task:priority', 'low');
    write(t.id, STATUS, 'doing'); // a status write re-derives: the instant is unchanged, so the dismissal stays
    expect(list(t.id).find((r) => r.kind === 'due')).toMatchObject({ state: 'dismissed' });
    fx.advance();
    write(t.id, DUE, '2026-12-21'); // the due moved: every row is pending again at its new instant
    expect(list(t.id).map((r) => r.state)).toEqual(['pending', 'pending', 'pending']);
    expect(list(t.id).find((r) => r.kind === 'due')!.at).toBe('2026-12-21T09:00:00.000Z');
  });

  it('completing and undoing a task withdraws and restores its derived reminders; a recurring completion moves them to the next due', () => {
    fx = openStructureFixture();
    const t = task();
    write(t.id, DUE, '2026-12-20');
    const done = fx.structure.tasks.complete(t.id, {}, fx.owner);
    expect(list(t.id)).toEqual([]);
    fx.advance();
    fx.structure.tasks.undoComplete(t.id, { revisionId: done.revisionId! }, fx.owner);
    expect(list(t.id)[0]).toMatchObject({ at: '2026-12-20T09:00:00.000Z', state: 'pending' });
    write(t.id, RECURRENCE_PROPERTY_ID, 'FREQ=WEEKLY');
    fx.advance();
    expect(fx.structure.tasks.complete(t.id, {}, fx.owner).advanced).toBe(true);
    expect(list(t.id)).toHaveLength(1);
    expect(list(t.id)[0]!.at).toBe('2026-12-27T09:00:00.000Z');
  });
});

describe('reschedule and settings', () => {
  it('a zone change recomputes the all-day reminder in the new zone, keeps a dismissed state, stores the zone and answers counts only (DST: EST)', () => {
    fx = openStructureFixture();
    const a = task('A');
    const b = task('B');
    write(a.id, DUE, '2026-12-20');
    write(b.id, DUE, '2026-12-24');
    fx.advance();
    fx.structure.reminders.update(`rem:${a.id}:due:0`, { state: 'dismissed' }, fx.owner);
    fx.advance();
    const result = fx.structure.reminders.reschedule({ kind: 'zone-changed', newTz: 'America/New_York' }, fx.owner);
    expect(result).toEqual({ tasks: 2, upserted: 2, removed: 0 });
    expect(list(a.id)[0]).toMatchObject({ at: '2026-12-20T14:00:00.000Z', state: 'dismissed' });
    expect(list(b.id)[0]).toMatchObject({ at: '2026-12-24T14:00:00.000Z', state: 'pending' });
    expect(fx.structure.reminders.settings().ownerTimeZone).toBe('America/New_York');
    expect(fx.structure.reminders.reschedule({ kind: 'zone-changed', newTz: 'America/New_York' }, fx.owner)).toEqual({ tasks: 2, upserted: 0, removed: 0 }); // idempotent
    const audit = fx.outbox().filter((row) => row.event === 'savesphere.reminder-updated' && row.payload_json.includes('zone-changed'));
    expect(audit).toHaveLength(2);
    expect(audit[0]!.payload_json).not.toContain('Pay rent');
  });

  it('a zone with a DST change moves a summer due by the summer offset', () => {
    fx = openStructureFixture();
    fx.structure.reminders.updateSettings({ ownerTimeZone: 'America/New_York' }, fx.owner);
    const t = task();
    write(t.id, DUE, '2026-07-04');
    expect(list(t.id)[0]!.at).toBe('2026-07-04T13:00:00.000Z'); // 09:00 EDT
    write(t.id, DUE, '2026-12-25');
    expect(list(t.id)[0]!.at).toBe('2026-12-25T14:00:00.000Z'); // 09:00 EST
  });

  it('a clock set changes no instant; an unknown zone and a zone change with no zone are refused and write nothing', () => {
    fx = openStructureFixture();
    const t = task();
    write(t.id, DUE, '2026-12-20');
    expect(fx.structure.reminders.reschedule({ kind: 'time-set' }, fx.owner)).toEqual({ tasks: 1, upserted: 0, removed: 0 });
    const before = feedOf('reminder').length;
    expect(fail(() => fx.structure.reminders.reschedule({ kind: 'zone-changed', newTz: 'Mars/Base' }, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.reminders.reschedule({ kind: 'zone-changed' }, fx.owner)).code).toBe('invalid');
    expect(feedOf('reminder')).toHaveLength(before);
    expect(fx.structure.reminders.settings().ownerTimeZone).toBe('UTC');
  });

  it('the settings read their defaults, validate strictly, store one row and audit counts and names only', () => {
    fx = openStructureFixture();
    expect(fx.structure.reminders.settings()).toEqual({ defaultOffsetsMinutes: [0], quietHours: null, ownerTimeZone: 'UTC' });
    expect(fail(() => fx.structure.reminders.updateSettings({ defaultOffsetsMinutes: [0, 0] }, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.reminders.updateSettings({ quietHours: { start: '25:00', end: '07:00', tz: 'UTC' } }, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.reminders.updateSettings({ ownerTimeZone: 'Mars/Base' }, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.reminders.updateSettings({ nope: 1 }, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.reminders.updateSettings({}, fx.owner)).code).toBe('invalid');
    const out = fx.structure.reminders.updateSettings({ quietHours: { start: '22:00', end: '07:00', tz: 'Europe/Paris' }, defaultOffsetsMinutes: [30, 0] }, fx.owner);
    expect(out.settings).toEqual({ defaultOffsetsMinutes: [0, 30], quietHours: { start: '22:00', end: '07:00', tz: 'Europe/Paris' }, ownerTimeZone: 'UTC' });
    expect(fx.structure.reminders.updateSettings({ quietHours: null }, fx.owner).settings.quietHours).toBeNull();
    expect(rows("SELECT COUNT(*) AS n FROM settings WHERE key = 'reminders'")[0].n).toBe(1);
    expect(fx.outbox().filter((row) => row.event === 'savesphere.settings-changed')).toHaveLength(2);
  });
});

describe('custom reminders', () => {
  it('creates one on any live note (writer id replays), at most ten per item, and deletes it with a tombstone', () => {
    fx = openStructureFixture();
    const note = fx.note('Plan the trip');
    const mine = fx.structure.reminders.createCustom(note.id, { at: '2026-12-18T10:00:00+01:00', id: 'friday' }, fx.owner);
    expect(mine).toEqual({ id: 'friday', itemId: note.id, kind: 'custom', at: '2026-12-18T09:00:00.000Z', state: 'pending', snoozedUntil: null, updatedAt: expect.any(String) });
    expect(fx.structure.reminders.createCustom(note.id, { at: '2026-12-18T10:00:00Z', id: 'friday' }, fx.owner)).toEqual(mine); // a replay
    expect(feedOf('reminder')).toHaveLength(1);
    for (let i = 1; i < REMINDERS_PER_ITEM_LIMIT; i += 1) fx.structure.reminders.createCustom(note.id, { at: `2026-12-${10 + i}T10:00:00Z` }, fx.owner);
    expect(fail(() => fx.structure.reminders.createCustom(note.id, { at: '2026-12-30T10:00:00Z' }, fx.owner)).code).toBe('limit-exceeded');
    expect(list(note.id)).toHaveLength(REMINDERS_PER_ITEM_LIMIT);
    expect(fx.structure.reminders.delete('friday', fx.owner)).toEqual({ id: 'friday', deleted: true });
    expect(feedOf('reminder').at(-1)).toMatchObject({ entity_id: 'friday', op: 'delete' });
    expect(fail(() => fx.structure.reminders.delete('friday', fx.owner)).code).toBe('not-found');
    const events = fx.outbox().map((row) => row.event).filter((event) => event.startsWith('savesphere.reminder-'));
    expect(events.filter((e) => e === 'savesphere.reminder-created')).toHaveLength(REMINDERS_PER_ITEM_LIMIT);
    expect(events.filter((e) => e === 'savesphere.reminder-deleted')).toHaveLength(1);
    expect(JSON.stringify(fx.outbox())).not.toContain('Plan the trip');
  });

  it('counts derived rows toward the limit (a task keeps the smallest offsets), refuses a derived delete or move, and a bad time or id', () => {
    fx = openStructureFixture();
    const t = task();
    write(t.id, DUE, '2026-12-20');
    const derived = list(t.id)[0]!;
    expect(fail(() => fx.structure.reminders.delete(derived.id, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.reminders.update(derived.id, { at: '2026-12-21T00:00:00Z' }, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.reminders.createCustom(t.id, { at: 'someday' }, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.reminders.createCustom(t.id, { at: '2026-12-21T00:00:00Z', id: 'bad id' }, fx.owner)).code).toBe('invalid');
    fx.structure.reminders.createCustom(t.id, { at: '2026-12-21T00:00:00Z', id: 'x' }, fx.owner);
    expect(fail(() => fx.structure.reminders.createCustom(fx.note().id, { at: '2026-12-21T00:00:00Z', id: 'x' }, fx.owner)).code).toBe('exists');
  });

  it('refuses a trashed item and an unknown id, and never gives a vault item a reminder', () => {
    fx = openStructureFixture();
    const note = fx.note();
    fx.items.trash(note.id, fx.owner);
    expect(fail(() => fx.structure.reminders.createCustom(note.id, { at: '2026-12-21T00:00:00Z' }, fx.owner)).code).toBe('not-found');
    expect(fail(() => fx.structure.reminders.createCustom('0198f8a0-0000-7000-8000-000000000000', { at: '2026-12-21T00:00:00Z' }, fx.owner)).code).toBe('not-found');
    const vault = openVaultFixture();
    try {
      const structure = createStructureServices(vault.ctx, { items: createItemsService(vault.ctx, { docs: () => undefined }) });
      vault.vault.create(vault.caller());
      const secret = vault.vault.createItem(VAULT_OWNER, { type: 'secure-note', title: 'Wifi', fields: { body: 'router: tulip-8841' } });
      const owner = { kind: 'owner', id: 'o' } as const;
      expect(fail(() => structure.reminders.createCustom(secret.id, { at: '2026-12-21T00:00:00Z' }, owner)).code).toBe('not-found');
      expect(structure.reminders.recomputeTask(secret.id, Date.now(), null)).toEqual({ upserted: 0, removed: 0 });
      expect(vault.db.prepare('SELECT COUNT(*) AS n FROM reminders').get()).toEqual({ n: 0 });
      expect(vault.db.prepare("SELECT COUNT(*) AS n FROM change_feed WHERE entity_kind = 'reminder'").get()).toEqual({ n: 0 });
    } finally { vault.close(); }
  });
});

describe('snooze, dismiss and merge', () => {
  const custom = () => fx.structure.reminders.createCustom(fx.note().id, { at: '2026-12-18T09:00:00Z', id: 'r1' }, fx.owner);

  it('snoozes, fires, dismisses and resets; a replay changes nothing and writes no feed row', () => {
    fx = openStructureFixture();
    custom();
    fx.advance();
    const snoozed = fx.structure.reminders.update('r1', { state: 'snoozed', snoozedUntil: '2026-12-18T10:00:00Z' }, fx.owner);
    expect(snoozed).toMatchObject({ state: 'snoozed', snoozedUntil: '2026-12-18T10:00:00.000Z' });
    const feedAfter = feedOf('reminder').length;
    expect(fx.structure.reminders.update('r1', { state: 'snoozed', snoozedUntil: '2026-12-18T10:00:00Z' }, fx.owner, { now: fx.now() - 5000 })).toEqual(snoozed); // an older replay loses
    expect(feedOf('reminder')).toHaveLength(feedAfter);
    fx.advance();
    expect(fx.structure.reminders.update('r1', { state: 'fired' }, fx.owner)).toMatchObject({ state: 'fired', snoozedUntil: null });
    fx.advance();
    expect(fx.structure.reminders.update('r1', { state: 'dismissed' }, fx.owner).state).toBe('dismissed');
    const afterDismiss = feedOf('reminder').length;
    fx.advance();
    fx.structure.reminders.update('r1', { state: 'fired' }, fx.owner); // fire never undoes a dismissal
    fx.structure.reminders.update('r1', { state: 'dismissed' }, fx.owner);
    expect(feedOf('reminder')).toHaveLength(afterDismiss);
    fx.advance();
    expect(fx.structure.reminders.update('r1', { state: 'pending' }, fx.owner)).toMatchObject({ state: 'pending', snoozedUntil: null });
    expect(fail(() => fx.structure.reminders.update('r1', { state: 'snoozed' }, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.reminders.update('r1', {}, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.reminders.update('nope', { state: 'dismissed' }, DEVICE_A)).code).toBe('not-found');
  });

  it('moving a custom reminder resets it to pending at the new instant', () => {
    fx = openStructureFixture();
    custom();
    fx.advance();
    fx.structure.reminders.update('r1', { state: 'dismissed' }, fx.owner);
    fx.advance();
    expect(fx.structure.reminders.update('r1', { at: '2026-12-19T09:00:00Z' }, fx.owner)).toMatchObject({ at: '2026-12-19T09:00:00.000Z', state: 'pending' });
  });

  it('two actors that snooze and dismiss converge on the later write, in either arrival order', () => {
    const finals: unknown[] = [];
    for (const order of [['a', 'b'], ['b', 'a']] as const) {
      fx = openStructureFixture();
      custom();
      const base = fx.now();
      const acts = {
        a: () => fx.structure.reminders.update('r1', { state: 'snoozed', snoozedUntil: '2026-12-18T11:00:00Z' }, DEVICE_A, { now: base + 1000 }),
        b: () => fx.structure.reminders.update('r1', { state: 'dismissed' }, DEVICE_B, { now: base + 2000 }),
      };
      for (const who of order) acts[who]();
      finals.push({ ...fx.structure.reminders.get('r1'), itemId: 'same' }); // each run has its own note id
      fx.close();
    }
    expect(finals[0]).toEqual(finals[1]);
    expect(finals[0]).toMatchObject({ state: 'dismissed', snoozedUntil: null });
    fx = openStructureFixture();
  });
});

describe('listing', () => {
  it('pages soonest first with item, state and range filters and leaves out the reminders of a trashed item', () => {
    fx = openStructureFixture();
    const a = fx.note('A');
    const b = fx.note('B');
    for (const [id, at] of [['r3', '2026-12-03'], ['r1', '2026-12-01'], ['r2', '2026-12-02']] as const) fx.structure.reminders.createCustom(id === 'r2' ? b.id : a.id, { at: `${at}T09:00:00Z`, id }, fx.owner);
    fx.structure.reminders.update('r2', { state: 'dismissed' }, fx.owner);
    const first = fx.structure.reminders.list({ limit: 2 });
    expect(first.reminders.map((r) => r.id)).toEqual(['r1', 'r2']);
    expect(fx.structure.reminders.list({ limit: 2, cursor: first.nextCursor! })).toEqual({ reminders: [expect.objectContaining({ id: 'r3' })], nextCursor: null });
    expect(fx.structure.reminders.list({ itemId: a.id }).reminders.map((r) => r.id)).toEqual(['r1', 'r3']);
    expect(fx.structure.reminders.list({ state: 'dismissed' }).reminders.map((r) => r.id)).toEqual(['r2']);
    expect(fx.structure.reminders.list({ from: '2026-12-02T00:00:00Z', to: '2026-12-02T23:59:59Z' }).reminders.map((r) => r.id)).toEqual(['r2']);
    expect(fail(() => fx.structure.reminders.list({ from: 'soon' })).code).toBe('invalid');
    fx.items.trash(b.id, fx.owner);
    expect(fx.structure.reminders.list().reminders.map((r) => r.id)).toEqual(['r1', 'r3']);
    expect(fx.structure.reminders.get('r2')).toBeDefined(); // the row is kept for a restore
  });
});

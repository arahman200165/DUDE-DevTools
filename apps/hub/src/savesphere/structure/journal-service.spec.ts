import { afterEach, describe, expect, it } from 'vitest';
import { BUILTIN_BODY_TEMPLATES, journalItemId, isItemId } from '@dude-devtools/savesphere';
import { DEVICE_A, DEVICE_B, openNotesFixture } from '../notes-fixture.js';
import { fail } from './structure-fixture.js';
import { JOURNAL_DATE_PROPERTY, JOURNAL_PERIOD_PROPERTY } from './journal-service.js';

/**
 * The journal service (32-SS5, Milestone 1017, PD-249): the deterministic entry id, idempotent open and create, restore from the trash, the calendar's entry dates, "On this day", and the merge of two replicas
 * that created the same day's entry offline (PD-159: an open, never a duplicate or a conflict copy).
 */
let fx: ReturnType<typeof openNotesFixture>;
afterEach(() => fx?.close());

const OWNER_KEY = 'owner-1';
const owner = { kind: 'owner', id: OWNER_KEY } as const;
const idOf = (period: 'day' | 'week', localDate: string): string => journalItemId({ ownerKey: OWNER_KEY, period, localDate });
const open = (period: 'day' | 'week', localDate: string, actor: typeof owner | typeof DEVICE_A = owner) => fx.structure.journal.open({ period, localDate, ownerKey: OWNER_KEY }, actor);
const rows = (sql: string): any[] => fx.db.prepare(sql).all() as any[];
const value = (itemId: string, propertyId: string): unknown => fx.structure.itemProperties.get(itemId).values.find((v) => v.propertyId === propertyId)?.value ?? null;
const countItems = (): number => rows("SELECT COUNT(*) AS n FROM items WHERE type = 'journal'")[0].n;

describe('open', () => {
  it('creates the entry under its deterministic id with its title and its date and period properties, and audits ids only', () => {
    fx = openNotesFixture();
    const result = open('day', '2026-12-14');
    expect(result).toMatchObject({ period: 'day', localDate: '2026-12-14', created: true, restored: false });
    expect(result.item).toMatchObject({ id: idOf('day', '2026-12-14'), type: 'journal', title: 'Monday, 14 December 2026', trashedAt: null });
    expect(isItemId(result.item.id)).toBe(true);
    expect(result.item.typeId).toBeUndefined(); // a built-in type row is addressed by the kind
    expect(value(result.item.id, JOURNAL_DATE_PROPERTY)).toBe('2026-12-14');
    expect(value(result.item.id, JOURNAL_PERIOD_PROPERTY)).toBe('day');
    // The feed carries the item and its two ordinary property rows; no new entity kind.
    expect(rows(`SELECT entity_kind, op FROM change_feed WHERE entity_id = '${result.item.id}' OR entity_id LIKE '${result.item.id}:%' ORDER BY seq`).map((r) => `${r.entity_kind}:${r.op}`))
      .toEqual(['item:upsert', 'item-property:upsert', 'item:upsert', 'item-property:upsert', 'item:upsert']);
    const audit = fx.outbox().filter((row) => row.event === 'savesphere.journal-opened' || row.event === 'savesphere.item-created');
    expect(audit.map((row) => row.event)).toEqual(['savesphere.item-created', 'savesphere.journal-opened']);
    expect(JSON.parse(audit[1]!.payload_json)).toMatchObject({ itemId: result.item.id, period: 'day', created: true, restored: false });
    expect(audit[1]!.payload_json).not.toContain('December');
  });

  it('hands back the effective template: the built-in one, then the owner\'s own once they edit it', () => {
    fx = openNotesFixture();
    expect(open('day', '2026-12-14').template).toBe(BUILTIN_BODY_TEMPLATES['builtin:journal']);
    fx.structure.types.update('builtin:journal', { bodyTemplate: '## {{date}}\n' }, owner);
    expect(open('day', '2026-12-15').template).toBe('## {{date}}\n');
  });

  it('is idempotent: opening again returns the same item, creates nothing, writes no item or property row and reports created false', () => {
    fx = openNotesFixture();
    const first = open('day', '2026-12-14');
    const feedBefore = rows('SELECT COUNT(*) AS n FROM change_feed')[0].n;
    fx.advance();
    const again = open('day', '2026-12-14');
    expect(again).toMatchObject({ created: false, restored: false, item: { id: first.item.id, revision: first.item.revision } });
    expect(countItems()).toBe(1);
    expect(rows('SELECT COUNT(*) AS n FROM change_feed')[0].n).toBe(feedBefore);
    expect(fx.outbox().filter((row) => row.event === 'savesphere.journal-opened').map((row) => JSON.parse(row.payload_json).created)).toEqual([true, false]);
    expect(fx.outbox().filter((row) => row.event === 'savesphere.item-created')).toHaveLength(1);
  });

  it('keys a week by its Monday: any date of the week opens the same entry, titled by ISO week, apart from the Monday\'s day entry', () => {
    fx = openNotesFixture();
    const week = open('week', '2026-12-17');
    expect(week).toMatchObject({ period: 'week', localDate: '2026-12-14', created: true, item: { title: 'Week 51, 2026' } });
    expect(value(week.item.id, JOURNAL_DATE_PROPERTY)).toBe('2026-12-14');
    expect(value(week.item.id, JOURNAL_PERIOD_PROPERTY)).toBe('week');
    expect(open('week', '2026-12-20')).toMatchObject({ created: false, item: { id: week.item.id } });
    expect(open('week', '2026-12-21').item.id).not.toBe(week.item.id);
    const day = open('day', '2026-12-14');
    expect(day.created).toBe(true);
    expect(day.item.id).not.toBe(week.item.id);
    expect(open('week', '2021-01-03').item.title).toBe('Week 53, 2020');
  });

  it('restores a trashed entry of that day (the same item, not a new one) and says so', () => {
    fx = openNotesFixture();
    const first = open('day', '2026-12-14');
    fx.advance();
    fx.items.trash(first.item.id, owner);
    expect(fx.items.get(first.item.id)!.trashedAt).not.toBeNull();
    fx.advance();
    const again = open('day', '2026-12-14');
    expect(again).toMatchObject({ created: false, restored: true, item: { id: first.item.id, trashedAt: null } });
    expect(countItems()).toBe(1);
    expect(fx.outbox().filter((row) => row.event === 'savesphere.item-restored')).toHaveLength(1);
  });

  it('fills a missing date or period on an existing entry (a replica made the item without them) and never overwrites an owner\'s edit', () => {
    fx = openNotesFixture();
    const id = idOf('day', '2026-12-14');
    fx.items.create({ id, type: 'journal', title: 'made elsewhere' }, DEVICE_A);
    expect(value(id, JOURNAL_DATE_PROPERTY)).toBeNull();
    const result = open('day', '2026-12-14');
    expect(result).toMatchObject({ created: false, item: { id, title: 'made elsewhere' } });
    expect(value(id, JOURNAL_DATE_PROPERTY)).toBe('2026-12-14');
    expect(value(id, JOURNAL_PERIOD_PROPERTY)).toBe('day');
    fx.structure.itemProperties.write(id, [{ propertyId: JOURNAL_DATE_PROPERTY, value: '2026-12-15', basedOnRevision: 1 }], owner);
    open('day', '2026-12-14');
    expect(value(id, JOURNAL_DATE_PROPERTY)).toBe('2026-12-15');
  });

  it('refuses an id that another kind of item holds, and a bad period, date or owner key, creating nothing', () => {
    fx = openNotesFixture();
    fx.items.create({ id: idOf('day', '2026-12-14'), type: 'note', title: 'squatter' }, owner);
    expect(fail(() => open('day', '2026-12-14')).code).toBe('exists');
    for (const bad of ['2026-02-30', '1969-12-31', '2026-12-14T00:00:00Z', '', 'today']) expect(fail(() => open('day', bad)).code, bad).toBe('invalid');
    expect(fail(() => fx.structure.journal.open({ period: 'month' as 'day', localDate: '2026-12-14', ownerKey: OWNER_KEY }, owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.journal.open({ period: 'day', localDate: '2026-12-14', ownerKey: '' }, owner)).code).toBe('invalid');
    expect(countItems()).toBe(0);
  });

  it('another owner key is another entry for the same day', () => {
    fx = openNotesFixture();
    const a = open('day', '2026-12-14');
    const b = fx.structure.journal.open({ period: 'day', localDate: '2026-12-14', ownerKey: 'owner-2' }, owner);
    expect(b.created).toBe(true);
    expect(b.item.id).not.toBe(a.item.id);
  });
});

describe('list', () => {
  it('lists live day and week entries in a range by key date with ids and dates only, newest last, without trashed items or other kinds', () => {
    fx = openNotesFixture();
    const d14 = open('day', '2026-12-14').item.id;
    const d15 = open('day', '2026-12-15').item.id;
    const w51 = open('week', '2026-12-16').item.id;
    const gone = open('day', '2026-12-20').item.id;
    open('day', '2027-01-05');
    fx.items.create({ type: 'note', title: 'not a journal' }, owner);
    fx.items.trash(gone, owner);
    const entries = fx.structure.journal.list({ from: '2026-12-01', to: '2026-12-31' });
    expect(entries).toEqual([{ id: d14, date: '2026-12-14', period: 'day' }, { id: w51, date: '2026-12-14', period: 'week' }, { id: d15, date: '2026-12-15', period: 'day' }].sort((a, b) => (a.date + a.id < b.date + b.id ? -1 : 1)));
    for (const entry of entries) expect(Object.keys(entry).sort()).toEqual(['date', 'id', 'period']);
    expect(fx.structure.journal.list({ from: '2027-01-01', to: '2027-01-31' }).map((e) => e.date)).toEqual(['2027-01-05']);
    expect(fx.structure.journal.list({ from: '2026-12-14', to: '2026-12-14' })).toHaveLength(2);
  });

  it('refuses a malformed range, a range that ends before it starts and one over 400 days', () => {
    fx = openNotesFixture();
    expect(fail(() => fx.structure.journal.list({ from: '2026-12-31', to: '2026-12-01' })).code).toBe('invalid');
    expect(fail(() => fx.structure.journal.list({ from: '2026-13-01', to: '2026-12-01' })).code).toBe('invalid');
    expect(fail(() => fx.structure.journal.list({ from: '2025-01-01', to: '2026-12-31' })).code).toBe('invalid');
    expect(fx.structure.journal.list({ from: '2026-01-01', to: '2027-02-04' })).toEqual([]); // exactly 400 days
    expect(fail(() => fx.structure.journal.list({ from: '2026-01-01', to: '2027-02-05' })).code).toBe('invalid');
  });
});

describe('onThisDay', () => {
  it('lists prior years\' day entries on today\'s month and day, most recent first, without week entries, trashed ones, today and the future', () => {
    fx = openNotesFixture();
    const y25 = open('day', '2025-12-14').item.id;
    const y24 = open('day', '2024-12-14').item.id;
    const trashed = open('day', '2023-12-14').item.id;
    fx.items.trash(trashed, owner);
    open('day', '2026-12-14');
    open('day', '2027-12-14');
    open('day', '2025-12-15');
    open('week', '2025-12-14'); // a week entry keyed by Monday 2025-12-08 is not on this day
    open('week', '2020-12-14'); // a Monday: the week entry of 2020-12-14 must not appear either
    expect(fx.structure.journal.onThisDay({ today: '2026-12-14' })).toEqual([{ id: y25, date: '2025-12-14', yearsAgo: 1 }, { id: y24, date: '2024-12-14', yearsAgo: 2 }]);
    expect(fx.structure.journal.onThisDay({ today: '2026-12-14', maxYears: 1 })).toEqual([{ id: y25, date: '2025-12-14', yearsAgo: 1 }]);
    expect(fx.structure.journal.onThisDay({ today: '2026-12-14', maxYears: 0 })).toEqual([]);
  });

  it('shows a February 29 entry on February 28 of a year without one', () => {
    fx = openNotesFixture();
    const leap = open('day', '2024-02-29').item.id;
    const feb28 = open('day', '2025-02-28').item.id;
    expect(fx.structure.journal.onThisDay({ today: '2026-02-28' })).toEqual([{ id: feb28, date: '2025-02-28', yearsAgo: 1 }, { id: leap, date: '2024-02-29', yearsAgo: 2 }]);
    expect(fx.structure.journal.onThisDay({ today: '2028-02-28' })).toEqual([{ id: feb28, date: '2025-02-28', yearsAgo: 3 }]);
    expect(fx.structure.journal.onThisDay({ today: '2028-02-29' })).toEqual([{ id: leap, date: '2024-02-29', yearsAgo: 4 }]);
  });

  it('refuses a bad date or look-back', () => {
    fx = openNotesFixture();
    expect(fail(() => fx.structure.journal.onThisDay({ today: 'x' })).code).toBe('invalid');
    expect(fail(() => fx.structure.journal.onThisDay({ today: '2026-12-14', maxYears: 51 })).code).toBe('invalid');
    expect(fail(() => fx.structure.journal.onThisDay({ today: '2026-12-14', maxYears: -1 })).code).toBe('invalid');
  });
});

describe('two replicas that created the same day\'s entry offline (PD-159)', () => {
  const TODAY = '2026-12-14';
  const create = (device: string, opId: string, itemId: string, itemType = 'journal') => fx.ops.apply(device, { opId, at: new Date(fx.now()).toISOString(), op: { type: 'item.create', id: itemId, itemType, title: `from ${device}` } });
  const props = (itemId: string, actor: typeof DEVICE_A) => fx.structure.itemProperties.write(itemId, [
    { propertyId: JOURNAL_DATE_PROPERTY, value: TODAY, basedOnRevision: 0 }, { propertyId: JOURNAL_PERIOD_PROPERTY, value: 'day', basedOnRevision: 0 },
  ], actor);

  it('merges into one item: the second create is an open, with no `exists` refusal, no duplicate and no conflict-of copy, and equal property writes merge cleanly', () => {
    fx = openNotesFixture();
    const id = idOf('day', TODAY);
    create('device-a', 'op-a1', id);
    const a = props(id, DEVICE_A);
    expect(a.results.map((r) => r.status)).toEqual(['applied', 'applied']);
    fx.advance();
    expect(() => create('device-b', 'op-b1', id)).not.toThrow();
    const b = props(id, DEVICE_B);
    expect(b.results.map((r) => r.status)).toEqual(['unchanged', 'unchanged']);
    expect(b.results.every((r) => r.conflict === null)).toBe(true);
    expect(countItems()).toBe(1);
    expect(rows('SELECT COUNT(*) AS n FROM items WHERE conflict_of IS NOT NULL')[0].n).toBe(0);
    expect(rows("SELECT COUNT(*) AS n FROM links WHERE kind = 'conflict-of'")[0].n).toBe(0);
    expect(fx.items.get(id)!).toMatchObject({ title: 'from device-a', needsReview: false });
    expect(fx.structure.journal.list({ from: TODAY, to: TODAY })).toEqual([{ id, date: TODAY, period: 'day' }]);
    // The same op id replays harmlessly, as before.
    expect(() => create('device-b', 'op-b1', id)).not.toThrow();
  });

  it('the Hub\'s own open and a replica\'s create of the same day are one item in either order', () => {
    fx = openNotesFixture();
    const id = idOf('day', TODAY);
    create('device-a', 'op-a1', id);
    props(id, DEVICE_A);
    const opened = open('day', TODAY);
    expect(opened).toMatchObject({ created: false, item: { id } });
    const other = idOf('day', '2026-12-15');
    open('day', '2026-12-15');
    expect(() => create('device-a', 'op-a2', other)).not.toThrow();
    expect(countItems()).toBe(2);
  });

  it('a replica create of an entry the Hub trashed restores it (an open), as `open` does', () => {
    fx = openNotesFixture();
    const id = open('day', TODAY).item.id;
    fx.items.trash(id, owner);
    create('device-a', 'op-a1', id);
    expect(fx.items.get(id)!.trashedAt).toBeNull();
    expect(countItems()).toBe(1);
  });

  it('is limited to the journal kind: a note create of an existing id still refuses `exists`, and a vault type is still refused', () => {
    fx = openNotesFixture();
    const id = open('day', TODAY).item.id;
    expect(fail(() => create('device-a', 'op-n1', id, 'note')).code).toBe('exists');
    expect(fail(() => create('device-a', 'op-v1', idOf('day', '2026-12-16'), 'secure-note')).code).toBe('vault-type');
    expect(countItems()).toBe(1);
    // A journal create whose id the Hub holds as a NOTE is not a merge either.
    const noteId = idOf('day', '2026-12-17');
    fx.items.create({ id: noteId, type: 'note', title: 'n' }, owner);
    expect(fail(() => create('device-a', 'op-j1', noteId)).code).toBe('exists');
  });
});

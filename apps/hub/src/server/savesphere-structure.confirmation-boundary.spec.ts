import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SAVESPHERE_PROPERTY_KIND_CHANGE_ACTION, SAVESPHERE_PROPERTY_KIND_CHANGE_CONSEQUENCE_CLASS, SAVESPHERE_TYPE_MOVE_ACTION, SAVESPHERE_TYPE_MOVE_CONSEQUENCE_CLASS,
} from '@dude-devtools/contracts/hub';
import { CONFIRMATION_TTL_MS } from '../security/confirmation-store.js';
import { B, reasonOf, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * Destructive-Action Contract for the two bulk structure operations (32-SS5, Milestone 1007, PD-243, PD-244): the move of items between types and the kind change of a property. Both are two-step:
 * the preview changes and audits NOTHING and issues a single-use, 60-second token bound to the session, the action and the digest of the exact plan; the confirmation re-plans, spends the token on every
 * attempt and applies only when the digest still matches. Consequence class: database-write. Every refusal below leaves the items, the values, the definitions, the feed, the undo log and the audit trail
 * exactly as they were.
 */
let t: StructureHub;
beforeAll(async () => { t = await startStructureHub(); });
afterAll(async () => { await t.close(); });

const OPTIONS = { options: [{ id: 'todo', name: 'To do', color: null }] };

async function world() {
  const suffix = Math.random().toString(36).slice(2, 8);
  const from = await t.ok('POST', `${B}/types`, { name: `From ${suffix}` }, 201);
  const to = await t.ok('POST', `${B}/types`, { name: `To ${suffix}` }, 201);
  const fromNote = await t.ok('POST', `${B}/properties`, { typeId: from.id, name: 'Notes', kind: 'text' }, 201);
  const fromStatus = await t.ok('POST', `${B}/properties`, { typeId: from.id, name: 'Status', kind: 'select', config: OPTIONS }, 201);
  await t.ok('POST', `${B}/properties`, { typeId: to.id, name: 'Status', kind: 'select', config: OPTIONS }, 201);
  const items: any[] = [];
  for (const text of ['10', 'abc']) {
    const item = await t.ok('POST', `${B}/items`, { type: 'note', title: `N ${text}` }, 201);
    t.sdb.db.prepare('UPDATE items SET type_id = ? WHERE id = ?').run(from.id, item.id);
    await t.ok('PATCH', `${B}/items/${item.id}/properties`, { changes: [{ propertyId: fromNote.id, value: text, basedOnRevision: 0 }, { propertyId: fromStatus.id, value: 'todo', basedOnRevision: 0 }] });
    items.push(item);
  }
  return { from, to, fromNote, fromStatus, items };
}

const count = (table: string): number => t.rows(`SELECT COUNT(*) AS n FROM ${table}`)[0].n as number;
/** Everything either operation could change. */
const snapshot = (): string => JSON.stringify([
  t.rows('SELECT id, type_id, revision FROM items ORDER BY id'), t.rows('SELECT item_id, property_id, value_text, value_number, value_json, revision FROM item_properties ORDER BY item_id, property_id'),
  t.rows('SELECT id, kind, revision FROM property_defs ORDER BY id'), count('change_feed'), count('tombstones'), count('structure_revisions'), count('audit_outbox'),
  (t.h.hub.hub.db.prepare('SELECT COUNT(*) AS n FROM audit_events').get() as { n: number }).n,
]);

describe('move items between types: confirmation boundary', () => {
  const preview = (id: string, body: unknown, who = t.owner) => t.call('POST', `${B}/types/${id}/move-items/preview`, body, who);
  const apply = (id: string, body: Record<string, unknown>, token: string, who = t.owner) => t.call('POST', `${B}/types/${id}/move-items`, { ...body, confirmToken: token }, who);

  it('is tagged database-write, and the preview changes and audits nothing', async () => {
    const w = await world();
    expect(SAVESPHERE_TYPE_MOVE_ACTION).toBe('savesphere.type-move-items');
    expect([...SAVESPHERE_TYPE_MOVE_CONSEQUENCE_CLASS]).toEqual(['database-write']);
    const before = snapshot();
    const res = await preview(w.from.id, { toTypeId: w.to.id });
    expect(res.status).toBe(200);
    expect(res.json.consequenceClass).toEqual(['database-write']);
    expect(res.json.confirmToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Date.parse(res.json.expiresAt)).toBe(t.h.clock.t + CONFIRMATION_TTL_MS);
    expect(res.json.summary).toMatchObject({ action: SAVESPHERE_TYPE_MOVE_ACTION, fromTypeId: w.from.id, toTypeId: w.to.id, items: 2, valuesKept: 2, valuesDropped: 2 });
    expect(snapshot()).toBe(before);
  });

  it('nothing moves without a valid token: none, made-up, another action\'s, another session\'s, another selection\'s, spent, expired', async () => {
    const w = await world();
    const other = await t.h.signIn(); // a second session (its sign-in is audited, so it is made before the snapshot)
    const before = snapshot();
    expect((await t.call('POST', `${B}/types/${w.from.id}/move-items`, { toTypeId: w.to.id })).status).toBe(400);
    const made = await apply(w.from.id, { toTypeId: w.to.id }, 'q'.repeat(43));
    expect([made.status, reasonOf(made)]).toEqual([403, 'confirmation-required']);

    const forSession = (await preview(w.from.id, { toTypeId: w.to.id })).json.confirmToken as string;
    expect((await apply(w.from.id, { toTypeId: w.to.id }, forSession, other)).status).toBe(403);
    // The token was spent by that attempt (even from the wrong session).
    expect((await apply(w.from.id, { toTypeId: w.to.id }, forSession)).status).toBe(403);

    const forKindChange = (await t.call('POST', `${B}/properties/${w.fromNote.id}/kind-change/preview`, { kind: 'number' })).json.confirmToken as string;
    expect((await apply(w.from.id, { toTypeId: w.to.id }, forKindChange)).status).toBe(403);

    const forAll = (await preview(w.from.id, { toTypeId: w.to.id })).json.confirmToken as string;
    const wrongSelection = await apply(w.from.id, { toTypeId: w.to.id, itemIds: [w.items[0].id] }, forAll);
    expect([wrongSelection.status, reasonOf(wrongSelection)]).toEqual([409, 'stale-plan']);
    expect((await apply(w.from.id, { toTypeId: w.to.id }, forAll)).status).toBe(403);

    const slow = (await preview(w.from.id, { toTypeId: w.to.id })).json.confirmToken as string;
    t.h.clock.t += CONFIRMATION_TTL_MS + 1;
    expect((await apply(w.from.id, { toTypeId: w.to.id }, slow)).status).toBe(403);
    expect(snapshot()).toBe(before);
  });

  it('a plan that moved since the preview (an item edited) is 409 stale-plan and changes nothing; a fresh preview then moves, once', async () => {
    const w = await world();
    const token = (await preview(w.from.id, { toTypeId: w.to.id })).json.confirmToken as string;
    await t.ok('PUT', `${B}/items/${w.items[0].id}/properties/${w.fromNote.id}`, { value: '11', basedOnRevision: 1 });
    const before = snapshot();
    const stale = await apply(w.from.id, { toTypeId: w.to.id }, token);
    expect([stale.status, reasonOf(stale)]).toEqual([409, 'stale-plan']);
    expect(snapshot()).toBe(before);

    const fresh = (await preview(w.from.id, { toTypeId: w.to.id })).json.confirmToken as string;
    const done = await apply(w.from.id, { toTypeId: w.to.id }, fresh);
    expect(done.status).toBe(200);
    expect(done.json).toEqual({ moved: 2, valuesKept: 2, valuesDropped: 2, remaining: 0 });
    expect(t.rows(`SELECT COUNT(*) AS n FROM items WHERE type_id = '${w.to.id}'`)).toEqual([{ n: 2 }]);
    expect(t.rows('SELECT kind, entity_id, affected FROM structure_revisions ORDER BY created_at DESC LIMIT 1')).toEqual([{ kind: 'type-move', entity_id: w.from.id, affected: 2 }]);
    expect((await apply(w.from.id, { toTypeId: w.to.id }, fresh)).status).toBe(403);
    // The delete the move unblocked is a plain soft delete.
    expect((await t.ok('DELETE', `${B}/types/${w.from.id}`)).deletedAt).not.toBeNull();
  });

  it('refuses a target of another base kind at the preview (type-immutable) and issues no token', async () => {
    const w = await world();
    const res = await preview(w.from.id, { toTypeId: 'builtin:task' });
    expect([res.status, reasonOf(res)]).toEqual([409, 'type-immutable']);
    expect(res.json.confirmToken).toBeUndefined();
  });
});

describe('property kind change: confirmation boundary', () => {
  const preview = (id: string, body: unknown, who = t.owner) => t.call('POST', `${B}/properties/${id}/kind-change/preview`, body, who);
  const apply = (id: string, body: Record<string, unknown>, token: string, who = t.owner) => t.call('POST', `${B}/properties/${id}/kind-change`, { ...body, confirmToken: token }, who);

  it('is tagged database-write, and the preview changes and audits nothing', async () => {
    const w = await world();
    expect(SAVESPHERE_PROPERTY_KIND_CHANGE_ACTION).toBe('savesphere.property-kind-change');
    expect([...SAVESPHERE_PROPERTY_KIND_CHANGE_CONSEQUENCE_CLASS]).toEqual(['database-write']);
    const before = snapshot();
    const res = await preview(w.fromNote.id, { kind: 'number' });
    expect(res.status).toBe(200);
    expect(res.json.consequenceClass).toEqual(['database-write']);
    expect(res.json.confirmToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(res.json.summary).toMatchObject({ action: SAVESPHERE_PROPERTY_KIND_CHANGE_ACTION, propertyId: w.fromNote.id, fromKind: 'text', toKind: 'number', total: 2, convertible: 1, dropped: 1, noop: false });
    expect(res.json.summary.samples.length).toBeGreaterThan(0);
    expect(snapshot()).toBe(before);
  });

  it('nothing changes without a valid token: none, made-up, another action\'s, another session\'s, another target kind\'s, spent, expired', async () => {
    const w = await world();
    const other = await t.h.signIn();
    const before = snapshot();
    expect((await t.call('POST', `${B}/properties/${w.fromNote.id}/kind-change`, { kind: 'number' })).status).toBe(400);
    const made = await apply(w.fromNote.id, { kind: 'number' }, 'q'.repeat(43));
    expect([made.status, reasonOf(made)]).toEqual([403, 'confirmation-required']);

    const token = (await preview(w.fromNote.id, { kind: 'number' })).json.confirmToken as string;
    expect((await apply(w.fromNote.id, { kind: 'number' }, token, other)).status).toBe(403);
    expect((await apply(w.fromNote.id, { kind: 'number' }, token)).status).toBe(403);

    const forMove = (await t.call('POST', `${B}/types/${w.from.id}/move-items/preview`, { toTypeId: w.to.id })).json.confirmToken as string;
    expect((await apply(w.fromNote.id, { kind: 'number' }, forMove)).status).toBe(403);

    const forNumber = (await preview(w.fromNote.id, { kind: 'number' })).json.confirmToken as string;
    const wrongKind = await apply(w.fromNote.id, { kind: 'url' }, forNumber);
    expect([wrongKind.status, reasonOf(wrongKind)]).toEqual([409, 'stale-plan']);
    expect((await apply(w.fromNote.id, { kind: 'number' }, forNumber)).status).toBe(403);

    const slow = (await preview(w.fromNote.id, { kind: 'number' })).json.confirmToken as string;
    t.h.clock.t += CONFIRMATION_TTL_MS + 1;
    expect((await apply(w.fromNote.id, { kind: 'number' }, slow)).status).toBe(403);
    expect(snapshot()).toBe(before);
    expect(t.rows(`SELECT kind FROM property_defs WHERE id = '${w.fromNote.id}'`)).toEqual([{ kind: 'text' }]);
  });

  it('a value that moved since the preview is 409 stale-plan and changes nothing; a fresh preview then converts in one transaction, once', async () => {
    const w = await world();
    const token = (await preview(w.fromNote.id, { kind: 'number' })).json.confirmToken as string;
    await t.ok('PUT', `${B}/items/${w.items[1].id}/properties/${w.fromNote.id}`, { value: '5', basedOnRevision: 1 });
    const before = snapshot();
    const stale = await apply(w.fromNote.id, { kind: 'number' }, token);
    expect([stale.status, reasonOf(stale)]).toEqual([409, 'stale-plan']);
    expect(snapshot()).toBe(before);

    const fresh = (await preview(w.fromNote.id, { kind: 'number' })).json;
    expect(fresh.summary).toMatchObject({ total: 2, convertible: 2, dropped: 0 });
    const done = await apply(w.fromNote.id, { kind: 'number' }, fresh.confirmToken);
    expect(done.status).toBe(200);
    expect(done.json).toMatchObject({ total: 2, converted: 2, lossy: 0, dropped: 0, property: { id: w.fromNote.id, kind: 'number', revision: 2 } });
    expect(t.rows(`SELECT value_number FROM item_properties WHERE property_id = '${w.fromNote.id}' ORDER BY value_number`)).toEqual([{ value_number: 5 }, { value_number: 10 }]);
    expect(t.rows('SELECT kind, entity_id, affected FROM structure_revisions ORDER BY created_at DESC LIMIT 1')).toEqual([{ kind: 'property-kind-change', entity_id: w.fromNote.id, affected: 2 }]);
    expect((await apply(w.fromNote.id, { kind: 'number' }, fresh.confirmToken)).status).toBe(403);
  });

  it('refuses at the preview what can never apply (a built-in property, a formula without a valid source) and issues no token', async () => {
    const w = await world();
    t.sdb.db.prepare('UPDATE property_defs SET builtin = 1 WHERE id = ?').run(w.fromStatus.id);
    const builtin = await preview(w.fromStatus.id, { kind: 'text' });
    expect([builtin.status, reasonOf(builtin)]).toEqual([409, 'builtin-protected']);
    const formula = await preview(w.fromNote.id, { kind: 'formula' });
    expect([formula.status, reasonOf(formula)]).toEqual([400, 'invalid-formula']);
    expect(builtin.json.confirmToken).toBeUndefined();
    expect(formula.json.confirmToken).toBeUndefined();
  });
});

describe('set one property on a selection: the preview', () => {
  it('reads only: it changes and audits nothing, and says what each item would base its write on', async () => {
    const w = await world();
    const before = snapshot();
    const ids = [...w.items.map((item) => item.id), 'missing'];
    const res = await t.call('POST', `${B}/properties/${w.fromNote.id}/bulk-set/preview`, { value: '10', itemIds: ids });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ total: 3, unchanged: 1, overwrites: 1, changes: [{ itemId: w.items[1].id, basedOnRevision: 1, base: 'abc' }], unreadable: [{ itemId: 'missing' }] });
    expect(snapshot()).toBe(before);
    const invalid = await t.call('POST', `${B}/properties/${w.fromStatus.id}/bulk-set/preview`, { value: 'nope', itemIds: ids });
    expect([invalid.status, reasonOf(invalid)]).toEqual([400, 'invalid-value']);
    expect(snapshot()).toBe(before);
  });
});

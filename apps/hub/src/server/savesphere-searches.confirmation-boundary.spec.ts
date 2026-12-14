import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SAVESPHERE_SMART_COLLECTION_FREEZE_ACTION, SAVESPHERE_SMART_COLLECTION_FREEZE_CONSEQUENCE_CLASS } from '@dude-devtools/contracts/hub';
import { CONFIRMATION_TTL_MS } from '../security/confirmation-store.js';
import { B, reasonOf, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * Destructive-Action Contract for the freeze of a smart collection (32-SS5, Milestone 1013, PD-246): "a bulk, undoable, two-step action". The preview changes and audits NOTHING and issues a single-use, 60-second
 * token bound to the session, the action and the digest of the exact plan (the collection, its saved search and the ordered members); the confirmation re-plans, spends the token on every attempt and applies only
 * when the digest still matches. Consequence class: database-write. Every refusal below leaves the items, the memberships, the collections, the saved searches, the feed, the undo log and the audit trail
 * exactly as they were.
 */
let t: StructureHub;
beforeAll(async () => { t = await startStructureHub(); });
afterAll(async () => { await t.close(); });

const OPTIONS = { options: [{ id: 'todo', name: 'To do', color: null }, { id: 'done', name: 'Done', color: null }] };

async function world() {
  const suffix = Math.random().toString(36).slice(2, 8);
  const type = await t.ok('POST', `${B}/types`, { name: `Freeze ${suffix}` }, 201);
  const status = await t.ok('POST', `${B}/properties`, { typeId: type.id, name: 'Status', kind: 'select', config: OPTIONS }, 201);
  const items: any[] = [];
  for (let i = 0; i < 3; i++) {
    const item = await t.ok('POST', `${B}/items`, { type: 'note', title: `F ${suffix} ${i}`, typeId: type.id }, 201);
    await t.ok('PUT', `${B}/items/${item.id}/properties/${status.id}`, { value: 'todo', basedOnRevision: 0 });
    items.push(item);
  }
  const search = await t.ok('POST', `${B}/saved-searches`, { name: `Open ${suffix}`, query: { filters: [{ conditions: [{ field: 'property', propertyId: status.id, op: 'is', value: 'todo' }] }] } }, 201);
  const { collection } = await t.ok('POST', `${B}/saved-searches/${search.id}/smart-collection`, {}, 201);
  return { type, status, items, search, collection };
}

const count = (table: string): number => t.rows(`SELECT COUNT(*) AS n FROM ${table}`)[0].n as number;
/** Everything the freeze could change. */
const snapshot = (): string => JSON.stringify([
  t.rows('SELECT id, revision, inbox_at FROM items ORDER BY id'), t.rows('SELECT item_id, collection_id FROM collection_members ORDER BY item_id, collection_id'),
  t.rows('SELECT id, revision, parent_id, trashed_at FROM collections ORDER BY id'), t.rows('SELECT id, revision, smart_collection_of, deleted_at FROM saved_searches ORDER BY id'),
  count('change_feed'), count('tombstones'), count('structure_revisions'), count('audit_outbox'), (t.h.hub.hub.db.prepare('SELECT COUNT(*) AS n FROM audit_events').get() as { n: number }).n,
]);

const preview = (id: string, who = t.owner) => t.call('POST', `${B}/collections/${id}/freeze/preview`, {}, who);
const confirm = (id: string, token: string, who = t.owner) => t.call('POST', `${B}/collections/${id}/freeze/confirm`, { confirmToken: token }, who);

describe('freeze a smart collection: confirmation boundary', () => {
  it('is tagged database-write, and the preview changes and audits nothing', async () => {
    const w = await world();
    expect(SAVESPHERE_SMART_COLLECTION_FREEZE_ACTION).toBe('savesphere.smart-collection-freeze');
    expect([...SAVESPHERE_SMART_COLLECTION_FREEZE_CONSEQUENCE_CLASS]).toEqual(['database-write']);
    const before = snapshot();
    const res = await preview(w.collection.id);
    expect(res.status).toBe(200);
    expect(res.json.consequenceClass).toEqual(['database-write']);
    expect(res.json.confirmToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Date.parse(res.json.expiresAt)).toBe(t.h.clock.t + CONFIRMATION_TTL_MS);
    expect(res.json.summary).toMatchObject({ action: SAVESPHERE_SMART_COLLECTION_FREEZE_ACTION, collectionId: w.collection.id, savedSearchId: w.search.id, members: 3, truncated: false });
    expect(snapshot()).toBe(before);
    // Previewing again is as harmless, and the members read is read-only too.
    expect((await preview(w.collection.id)).status).toBe(200);
    expect((await t.call('GET', `${B}/collections/${w.collection.id}/members`)).status).toBe(200);
    expect(snapshot()).toBe(before);
  });

  it('nothing freezes without a valid token: none, made-up, another action\'s, another session\'s, another collection\'s, spent, expired', async () => {
    const w = await world();
    const other = await t.h.signIn(); // a second session (its sign-in is audited, so it is made before the snapshot)
    const sibling = await world();
    const before = snapshot();
    expect((await t.call('POST', `${B}/collections/${w.collection.id}/freeze/confirm`, {})).status).toBe(400);
    const made = await confirm(w.collection.id, 'q'.repeat(43));
    expect([made.status, reasonOf(made)]).toEqual([403, 'confirmation-required']);

    const forSession = (await preview(w.collection.id)).json.confirmToken as string;
    expect((await confirm(w.collection.id, forSession, other)).status).toBe(403);
    // The token was spent by that attempt (even from the wrong session).
    expect((await confirm(w.collection.id, forSession)).status).toBe(403);

    const forMove = (await t.call('POST', `${B}/types/${w.type.id}/move-items/preview`, { toTypeId: 'builtin:note' })).json?.confirmToken as string | undefined;
    if (forMove !== undefined) expect((await confirm(w.collection.id, forMove)).status).toBe(403);
    const forKindChange = (await t.call('POST', `${B}/properties/${w.status.id}/kind-change/preview`, { kind: 'text' })).json?.confirmToken as string | undefined;
    if (forKindChange !== undefined) expect((await confirm(w.collection.id, forKindChange)).status).toBe(403);

    const forSibling = (await preview(sibling.collection.id)).json.confirmToken as string;
    const wrongCollection = await confirm(w.collection.id, forSibling);
    expect([wrongCollection.status, reasonOf(wrongCollection)]).toEqual([409, 'stale-plan']);
    expect((await confirm(sibling.collection.id, forSibling)).status).toBe(403);

    const slow = (await preview(w.collection.id)).json.confirmToken as string;
    t.h.clock.t += CONFIRMATION_TTL_MS + 1;
    expect((await confirm(w.collection.id, slow)).status).toBe(403);
    expect(snapshot()).toBe(before);
  });

  it('a plan that moved since the preview (a member added) is 409 stale-plan and changes nothing; a fresh preview then freezes, once', async () => {
    const w = await world();
    const token = (await preview(w.collection.id)).json.confirmToken as string;
    const late = await t.ok('POST', `${B}/items`, { type: 'note', title: 'Late', typeId: w.type.id }, 201);
    await t.ok('PUT', `${B}/items/${late.id}/properties/${w.status.id}`, { value: 'todo', basedOnRevision: 0 });
    const before = snapshot();
    const stale = await confirm(w.collection.id, token);
    expect([stale.status, reasonOf(stale)]).toEqual([409, 'stale-plan']);
    expect(snapshot()).toBe(before);
    // The spent token cannot be replayed even though the plan could now match.
    expect((await confirm(w.collection.id, token)).status).toBe(403);

    const fresh = await preview(w.collection.id);
    expect(fresh.json.summary.members).toBe(4);
    const done = await confirm(w.collection.id, fresh.json.confirmToken);
    expect(done.status).toBe(200);
    expect(done.json).toMatchObject({ frozen: 4, skippedTrashed: 0, truncated: false });
    expect(t.rows(`SELECT COUNT(*) AS n FROM collection_members WHERE collection_id = '${w.collection.id}'`)).toEqual([{ n: 4 }]);
    expect(t.rows('SELECT kind, entity_id, affected FROM structure_revisions ORDER BY created_at DESC, id DESC LIMIT 1')).toEqual([{ kind: 'smart-collection-freeze', entity_id: w.collection.id, affected: 4 }]);
    // One use only: the same token cannot freeze again, and the collection is no longer smart.
    const replay = await confirm(w.collection.id, fresh.json.confirmToken);
    expect(replay.status).toBe(403);
    const after = snapshot();
    const again = await preview(w.collection.id);
    expect([again.status, reasonOf(again)]).toEqual([409, 'not-smart-collection']);
    expect(again.json.confirmToken).toBeUndefined();
    expect(snapshot()).toBe(after);
  });

  it('issues no token for a plain collection or an unknown one, and a confirm of a collection that stopped being smart is refused without a change', async () => {
    const plain = await t.ok('POST', `${B}/collections`, { name: 'Plain freeze' }, 201);
    const refused = await preview(plain.id);
    expect([refused.status, reasonOf(refused)]).toEqual([409, 'not-smart-collection']);
    expect(refused.json.confirmToken).toBeUndefined();
    expect((await preview('0198f8a0-0000-7000-8000-000000000000')).status).toBe(404);

    const w = await world();
    const token = (await preview(w.collection.id)).json.confirmToken as string;
    // The freeze lands through the proper route first; the older token then finds a plain collection.
    const fresh = (await preview(w.collection.id)).json.confirmToken as string;
    expect((await confirm(w.collection.id, fresh)).status).toBe(200);
    const before = snapshot();
    const late = await confirm(w.collection.id, token);
    expect([late.status, reasonOf(late)]).toEqual([409, 'stale-plan']);
    expect(snapshot()).toBe(before);
  });
});

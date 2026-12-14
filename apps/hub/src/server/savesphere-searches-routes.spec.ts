import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import {
  SaveSphereInvalidQueryBody, SaveSphereQueryResult, SaveSphereSavedSearch, SaveSphereSavedSearchesResponse, SaveSphereSmartCollection, SaveSphereSmartCollectionFreezePreview,
  SaveSphereSmartCollectionFreezeResponse, SaveSphereSmartCollectionFreezeUndoResponse,
} from '@dude-devtools/contracts/hub';
import { listAudit } from '../security/audit.js';
import { B, reasonOf, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * The SaveSphere saved-search and smart-collection routes (32-SS5, Milestone 1013, PD-246) against the real Hub over a real savesphere.db: credentials (owner only; device 403; anonymous 401; CSRF), the contract
 * shapes, the typed refusals, a smart collection's members and read-only membership, the freeze and its undo, and the audit trail (ids and counts only). The service rules are specced in
 * `savesphere/structure/saved-searches-service.spec.ts` and `smart-collections-service.spec.ts`; the freeze's confirmation boundary in `savesphere-searches.confirmation-boundary.spec.ts`.
 */
let t: StructureHub;
beforeAll(async () => { t = await startStructureHub(); });
afterAll(async () => { await t.close(); });

const GONE = '0198f8a0-0000-7000-8000-000000000000';
const OPTIONS = { options: [{ id: 'todo', name: 'To do', color: null }, { id: 'done', name: 'Done', color: null }] };

async function seed() {
  const type = await t.ok('POST', `${B}/types`, { name: `Searches ${Math.random().toString(36).slice(2, 7)}` }, 201);
  const status = await t.ok('POST', `${B}/properties`, { typeId: type.id, name: 'Status', kind: 'select', config: OPTIONS }, 201);
  const items: Array<{ id: string; state: string }> = [];
  for (let i = 0; i < 6; i++) {
    const item = await t.ok('POST', `${B}/items`, { type: 'note', title: `Row ${i}`, typeId: type.id }, 201);
    const state = i < 4 ? 'todo' : 'done';
    await t.ok('PUT', `${B}/items/${item.id}/properties/${status.id}`, { value: state, basedOnRevision: 0 });
    items.push({ id: item.id, state });
  }
  const query = { filters: [{ conditions: [{ field: 'property', propertyId: status.id, op: 'is', value: 'todo' }] }] };
  return { type, status, items, query, open: items.filter((i) => i.state === 'todo').map((i) => i.id) };
}

describe('credentials', () => {
  it('refuses anonymous (401), a cookie without CSRF (403) and a device token (403) on all 14 routes; accepts the owner bearer', async () => {
    const search = await t.ok('POST', `${B}/saved-searches`, { name: 'Guarded' }, 201);
    const probes: Array<[string, string, unknown?]> = [
      ['GET', `${B}/saved-searches`], ['GET', `${B}/saved-searches/${search.id}`], ['POST', `${B}/saved-searches`, { name: 'x' }], ['PATCH', `${B}/saved-searches/${search.id}`, { name: 'y' }],
      ['DELETE', `${B}/saved-searches/${search.id}`], ['POST', `${B}/saved-searches/reorder`, { orderedIds: [] }], ['POST', `${B}/saved-searches/${search.id}/evaluate`, {}],
      ['POST', `${B}/saved-searches/${search.id}/smart-collection`, {}], ['GET', `${B}/collections/${GONE}/members`], ['POST', `${B}/collections/${GONE}/freeze/preview`, {}],
      ['POST', `${B}/collections/${GONE}/freeze/confirm`, { confirmToken: 'x' }], ['POST', `${B}/collections/${GONE}/freeze/undo`, { revisionId: 'x' }],
    ];
    expect(probes).toHaveLength(12);
    const before = t.rows('SELECT COUNT(*) AS n FROM change_feed');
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
    expect(t.rows('SELECT COUNT(*) AS n FROM change_feed')).toEqual(before);
    expect((await t.h.call('GET', `${B}/saved-searches`, { bearer: t.bearer, noOrigin: true })).status).toBe(200);
    expect((await t.h.call('POST', `${B}/saved-searches/${search.id}/evaluate`, { bearer: t.bearer, noOrigin: true, body: { pageSize: 2 } })).status).toBe(200);
  });
});

describe('saved searches', () => {
  it('creates, reads, edits, reorders and soft-deletes with the contract shapes and one audit row per write', async () => {
    const created = await t.ok('POST', `${B}/saved-searches`, { name: 'Findings', query: { text: 'alpha' } }, 201);
    expect(Value.Check(SaveSphereSavedSearch, created)).toBe(true);
    expect(created).toMatchObject({ name: 'Findings', revision: 1, smartCollectionOf: null, query: { text: 'alpha' } });
    expect(Value.Check(SaveSphereSavedSearch, await t.ok('GET', `${B}/saved-searches/${created.id}`))).toBe(true);
    const list = await t.ok('GET', `${B}/saved-searches`);
    expect(Value.Check(SaveSphereSavedSearchesResponse, list)).toBe(true);
    expect(list.savedSearches.map((s: any) => s.id)).toContain(created.id);
    expect(await t.ok('PATCH', `${B}/saved-searches/${created.id}`, { name: 'Findings 2', basedOnRevision: 1 })).toMatchObject({ name: 'Findings 2', revision: 2 });
    const other = await t.ok('POST', `${B}/saved-searches`, { name: 'Other' }, 201);
    expect((await t.ok('POST', `${B}/saved-searches/reorder`, { orderedIds: [other.id] })).savedSearches[0].id).toBe(other.id);
    expect((await t.ok('DELETE', `${B}/saved-searches/${created.id}`)).deletedAt).not.toBeNull();
    expect((await t.ok('GET', `${B}/saved-searches`)).savedSearches.map((s: any) => s.id)).not.toContain(created.id);
    expect((await t.ok('GET', `${B}/saved-searches?includeDeleted=true`)).savedSearches.map((s: any) => s.id)).toContain(created.id);
    const audit = listAudit(t.h.hub.hub.db, { limit: 300 }).filter((row) => row.event.startsWith('savesphere.saved-search-'));
    expect(audit.map((row) => row.event)).toEqual(expect.arrayContaining(['savesphere.saved-search-created', 'savesphere.saved-search-updated', 'savesphere.saved-search-deleted']));
    const detail = JSON.stringify(audit);
    expect(detail).not.toContain('Findings');
    expect(detail).not.toContain('alpha');
    expect(t.rows(`SELECT COUNT(*) AS n FROM change_feed WHERE entity_kind = 'saved-search' AND entity_id = '${created.id}'`)).toEqual([{ n: 4 }]); // create, rename, the reorder that moved it down, the delete
  });

  it('answers 400 invalid-query with the closed issues, and writes nothing, for a bad stored query', async () => {
    const before = t.rows('SELECT COUNT(*) AS n FROM saved_searches');
    const res = await t.call('POST', `${B}/saved-searches`, { name: 'Bad', query: { filters: [{ conditions: [{ field: 'property', propertyId: GONE, op: 'empty' }] }] } });
    expect([res.status, reasonOf(res)]).toEqual([400, 'invalid-query']);
    expect(Value.Check(SaveSphereInvalidQueryBody, res.json)).toBe(true);
    expect(res.json.issues[0]).toMatchObject({ code: 'unknown-property' });
    expect(JSON.stringify(res.json)).not.toContain('Bad');
    expect(t.rows('SELECT COUNT(*) AS n FROM saved_searches')).toEqual(before);
  });

  it('answers the other typed refusals: 404, 400 empty patch, 400 schema (a source, a stray key), 409 limit-exceeded at 100', async () => {
    const search = await t.ok('POST', `${B}/saved-searches`, { name: 'Refusals' }, 201);
    const missing = await t.call('GET', `${B}/saved-searches/${GONE}`);
    expect([missing.status, reasonOf(missing)]).toEqual([404, 'not-found']);
    const empty = await t.call('PATCH', `${B}/saved-searches/${search.id}`, {});
    expect([empty.status, reasonOf(empty)]).toEqual([400, 'invalid']);
    expect((await t.call('POST', `${B}/saved-searches`, { name: '' })).status).toBe(400);
    expect((await t.call('POST', `${B}/saved-searches`, { name: 'x', source: { kind: 'all' } })).status).toBe(400);
    expect((await t.call('PATCH', `${B}/saved-searches/${search.id}`, { smartCollectionOf: GONE })).status).toBe(400);
    expect((await t.call('POST', `${B}/saved-searches/reorder`, { orderedIds: [GONE] })).status).toBe(400);
    expect((await t.call('DELETE', `${B}/saved-searches/${GONE}`)).status).toBe(404);
    const live = t.rows('SELECT COUNT(*) AS n FROM saved_searches WHERE deleted_at IS NULL')[0].n as number;
    const stamp = '2026-12-13T00:00:00.000Z';
    for (let i = live; i < 100; i++) t.sdb.db.prepare("INSERT INTO saved_searches(id, name, created_at, updated_at) VALUES(?, ?, ?, ?)").run(`filler-${i}`, `F${i}`, stamp, stamp);
    const res = await t.call('POST', `${B}/saved-searches`, { name: 'one too many' });
    expect([res.status, reasonOf(res)]).toEqual([409, 'limit-exceeded']);
    t.sdb.db.prepare("DELETE FROM saved_searches WHERE id LIKE 'filler-%'").run();
  });

  it('evaluates the stored query one page at a time with the contract shape, and audits nothing', async () => {
    const s = await seed();
    const search = await t.ok('POST', `${B}/saved-searches`, { name: 'Open', query: s.query }, 201);
    const audits = listAudit(t.h.hub.hub.db, { limit: 500 }).length;
    const first = await t.ok('POST', `${B}/saved-searches/${search.id}/evaluate`, { pageSize: 3, visibleProperties: [s.status.id] });
    expect(Value.Check(SaveSphereQueryResult, first)).toBe(true);
    expect(first.rows).toHaveLength(3);
    expect(first.rows[0].values[s.status.id]).toBe('todo');
    expect(first.nextCursor).not.toBeNull();
    const second = await t.ok('POST', `${B}/saved-searches/${search.id}/evaluate`, { pageSize: 3, cursor: first.nextCursor, visibleProperties: [s.status.id] });
    expect([...first.rows, ...second.rows].map((r: any) => r.item.id).sort()).toEqual([...s.open].sort());
    expect(second.nextCursor).toBeNull();
    expect(listAudit(t.h.hub.hub.db, { limit: 500 }).length).toBe(audits);
    const gone = await t.call('POST', `${B}/saved-searches/${GONE}/evaluate`, {});
    expect([gone.status, reasonOf(gone)]).toEqual([404, 'not-found']);
  });
});

describe('smart collections', () => {
  it('makes one (201 collection + search), refuses a second and the search\'s deletion, lists members, and refuses every add', async () => {
    const s = await seed();
    const search = await t.ok('POST', `${B}/saved-searches`, { name: 'Open smart', query: s.query }, 201);
    const made = await t.ok('POST', `${B}/saved-searches/${search.id}/smart-collection`, { name: 'Open (smart)' }, 201);
    expect(Value.Check(SaveSphereSmartCollection, made)).toBe(true);
    expect(made.collection).toMatchObject({ name: 'Open (smart)', parentId: null, kind: 'notebook' });
    expect(made.savedSearch).toMatchObject({ id: search.id, smartCollectionOf: made.collection.id });
    const again = await t.call('POST', `${B}/saved-searches/${search.id}/smart-collection`, {});
    expect([again.status, reasonOf(again)]).toEqual([409, 'saved-search-in-use']);
    const del = await t.call('DELETE', `${B}/saved-searches/${search.id}`);
    expect([del.status, reasonOf(del)]).toEqual([409, 'saved-search-in-use']);

    const first = await t.ok('GET', `${B}/collections/${made.collection.id}/members?pageSize=3`);
    expect(Value.Check(SaveSphereQueryResult, first)).toBe(true);
    expect(first.rows).toHaveLength(3);
    const second = await t.ok('GET', `${B}/collections/${made.collection.id}/members?pageSize=3&cursor=${encodeURIComponent(first.nextCursor)}`);
    expect([...first.rows, ...second.rows].map((r: any) => r.item.id).sort()).toEqual([...s.open].sort());
    expect(second.truncated).toBe(false);
    expect((await t.call('GET', `${B}/collections/${made.collection.id}/members?cursor=garbage`)).status).toBe(400);

    const put = await t.call('PUT', `${B}/collections/${made.collection.id}/items/${s.open[0]}`);
    expect([put.status, reasonOf(put)]).toEqual([409, 'smart-collection-readonly']);
    const create = await t.call('POST', `${B}/items`, { type: 'note', title: 'No', collectionIds: [made.collection.id] });
    expect([create.status, reasonOf(create)]).toEqual([409, 'smart-collection-readonly']);
    expect(t.rows(`SELECT COUNT(*) AS n FROM collection_members WHERE collection_id = '${made.collection.id}'`)).toEqual([{ n: 0 }]);
    expect((await t.ok('GET', `${B}/items/${s.open[0]}`)).collectionIds).toEqual([]);
  });

  it('answers 409 not-smart-collection for a plain collection and 404 for an unknown one', async () => {
    const plain = await t.ok('POST', `${B}/collections`, { name: 'Plain' }, 201);
    for (const [method, path, body] of [['GET', `${B}/collections/${plain.id}/members`], ['POST', `${B}/collections/${plain.id}/freeze/preview`, {}]] as const) {
      const res = await t.call(method, path, body);
      expect([res.status, reasonOf(res)], path).toEqual([409, 'not-smart-collection']);
    }
    expect((await t.call('GET', `${B}/collections/${GONE}/members`)).status).toBe(404);
    expect((await t.call('POST', `${B}/collections/${GONE}/freeze/preview`, {})).status).toBe(404);
  });

  it('freezes in two steps and undoes: contract shapes, normal membership afterwards, one audit row of counts', async () => {
    const s = await seed();
    const search = await t.ok('POST', `${B}/saved-searches`, { name: 'Freeze me', query: s.query }, 201);
    const { collection } = await t.ok('POST', `${B}/saved-searches/${search.id}/smart-collection`, {}, 201);
    const preview = await t.ok('POST', `${B}/collections/${collection.id}/freeze/preview`, {});
    expect(Value.Check(SaveSphereSmartCollectionFreezePreview, preview)).toBe(true);
    expect(preview.summary).toMatchObject({ collectionId: collection.id, savedSearchId: search.id, members: 4, skippedTrashed: 0, truncated: false, limit: 5000 });
    const done = await t.ok('POST', `${B}/collections/${collection.id}/freeze/confirm`, { confirmToken: preview.confirmToken });
    expect(Value.Check(SaveSphereSmartCollectionFreezeResponse, done)).toBe(true);
    expect(done).toMatchObject({ frozen: 4, skippedTrashed: 0, truncated: false });
    for (const id of s.open) expect((await t.ok('GET', `${B}/items/${id}`)).collectionIds).toEqual([collection.id]);
    expect((await t.ok('PUT', `${B}/collections/${collection.id}/items/${s.items[5]!.id}`)).added).toBe(true);
    expect((await t.call('GET', `${B}/collections/${collection.id}/members`)).status).toBe(409);
    expect((await t.ok('GET', `${B}/saved-searches?includeDeleted=true`)).savedSearches.find((x: any) => x.id === search.id)).toMatchObject({ smartCollectionOf: collection.id });
    expect((await t.ok('GET', `${B}/saved-searches`)).savedSearches.map((x: any) => x.id)).not.toContain(search.id);

    // The extra member blocks the undo (409 stale-plan); once it is removed the undo restores the smart collection.
    const blocked = await t.call('POST', `${B}/collections/${collection.id}/freeze/undo`, { revisionId: done.revisionId });
    expect([blocked.status, reasonOf(blocked)]).toEqual([409, 'stale-plan']);
    await t.ok('DELETE', `${B}/collections/${collection.id}/items/${s.items[5]!.id}`);
    const undone = await t.ok('POST', `${B}/collections/${collection.id}/freeze/undo`, { revisionId: done.revisionId });
    expect(Value.Check(SaveSphereSmartCollectionFreezeUndoResponse, undone)).toBe(true);
    expect(undone).toMatchObject({ removed: 4, savedSearch: { id: search.id, deletedAt: null, smartCollectionOf: collection.id } });
    expect((await t.ok('GET', `${B}/collections/${collection.id}/members`)).rows).toHaveLength(4);

    const events = listAudit(t.h.hub.hub.db, { limit: 500 }).filter((row) => row.event === 'savesphere.smart-collection-frozen');
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain('Freeze me');
  });
});

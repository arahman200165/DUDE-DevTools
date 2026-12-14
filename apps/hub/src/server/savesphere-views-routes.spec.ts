import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { SaveSphereInvalidQueryBody, SaveSphereQueryResult, SaveSphereView, SaveSphereViewsResponse } from '@dude-devtools/contracts/hub';
import { listAudit } from '../security/audit.js';
import { B, reasonOf, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * The SaveSphere views and query routes (32-SS5, Milestone 1011, PD-246) against the real Hub over a real savesphere.db: credentials (owner only; device 403; anonymous 401; CSRF), the contract shapes, the typed
 * refusals (400 `invalid-query` with the closed issues, 409 `limit-exceeded`), paging with the cursor through both plans, the vault, and the audit trail (view writes audit ids and counts only; evaluation audits
 * nothing). The service rules are specced in `savesphere/structure/views-service.spec.ts` and `query-service.spec.ts`.
 */
let t: StructureHub;
beforeAll(async () => { t = await startStructureHub(); });
afterAll(async () => { await t.close(); });

const settle = (): void => { while (!t.ss.notes.structure.computed.recomputeStep().done) { /* backfill */ } };
const prop = (id: string): string => `prop("${id}")`;

async function seed() {
  const type = await t.ok('POST', `${B}/types`, { name: 'Views Project' }, 201);
  const est = await t.ok('POST', `${B}/properties`, { typeId: type.id, name: 'Est', kind: 'number' }, 201);
  const dbl = await t.ok('POST', `${B}/properties`, { typeId: type.id, name: 'Dbl', kind: 'formula', config: { source: `${prop(est.id)} * 2` } }, 201);
  const items: Array<{ id: string; est: number }> = [];
  for (let i = 0; i < 12; i++) {
    const item = await t.ok('POST', `${B}/items`, { type: 'note', title: `Row ${String(i).padStart(2, '0')}`, typeId: type.id }, 201);
    await t.ok('PUT', `${B}/items/${item.id}/properties/${est.id}`, { value: i + 1, basedOnRevision: 0 });
    items.push({ id: item.id, est: i + 1 });
  }
  return { type, est, dbl, items };
}

describe('credentials', () => {
  it('refuses anonymous (401), a cookie without CSRF (403) and a device token (403) on all 8 routes; accepts the owner bearer', async () => {
    const view = await t.ok('POST', `${B}/views`, { name: 'Guarded', kind: 'list' }, 201);
    const probes: Array<[string, string, unknown?]> = [
      ['GET', `${B}/views`], ['GET', `${B}/views/${view.id}`], ['POST', `${B}/views`, { name: 'x', kind: 'list' }], ['PATCH', `${B}/views/${view.id}`, { name: 'y' }], ['DELETE', `${B}/views/${view.id}`],
      ['POST', `${B}/views/reorder`, { orderedIds: [] }], ['POST', `${B}/views/${view.id}/evaluate`, {}], ['POST', `${B}/query/evaluate`, {}],
    ];
    expect(probes).toHaveLength(8);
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
    expect((await t.h.call('GET', `${B}/views`, { bearer: t.bearer, noOrigin: true })).status).toBe(200);
    expect((await t.h.call('POST', `${B}/query/evaluate`, { bearer: t.bearer, noOrigin: true, body: { pageSize: 2 } })).status).toBe(200);
  });
});

describe('views', () => {
  it('creates, reads, edits, reorders and soft-deletes with the contract shapes and one audit row per write', async () => {
    const created = await t.ok('POST', `${B}/views`, { name: 'Board', kind: 'board', pageSize: 20 }, 201);
    expect(Value.Check(SaveSphereView, created)).toBe(true);
    expect(created).toMatchObject({ name: 'Board', kind: 'board', pageSize: 20, source: { kind: 'all' }, revision: 1 });
    expect(Value.Check(SaveSphereView, await t.ok('GET', `${B}/views/${created.id}`))).toBe(true);
    const list = await t.ok('GET', `${B}/views`);
    expect(Value.Check(SaveSphereViewsResponse, list)).toBe(true);
    expect(list.views.map((v: any) => v.id)).toContain(created.id);
    const edited = await t.ok('PATCH', `${B}/views/${created.id}`, { name: 'Board 2', basedOnRevision: 1 });
    expect(edited).toMatchObject({ name: 'Board 2', revision: 2 });
    const other = await t.ok('POST', `${B}/views`, { name: 'Other', kind: 'gallery' }, 201);
    const reordered = await t.ok('POST', `${B}/views/reorder`, { orderedIds: [other.id] });
    expect(reordered.views[0].id).toBe(other.id);
    const gone = await t.ok('DELETE', `${B}/views/${created.id}`);
    expect(gone.deletedAt).not.toBeNull();
    expect((await t.ok('GET', `${B}/views`)).views.map((v: any) => v.id)).not.toContain(created.id);
    expect((await t.ok('GET', `${B}/views?includeDeleted=true`)).views.map((v: any) => v.id)).toContain(created.id);
    const events = listAudit(t.h.hub.hub.db, { limit: 200 }).map((row) => row.event).filter((event) => event.startsWith('savesphere.view-'));
    expect(events).toEqual(expect.arrayContaining(['savesphere.view-created', 'savesphere.view-updated', 'savesphere.view-deleted']));
    const detail = JSON.stringify(listAudit(t.h.hub.hub.db, { limit: 200 }).filter((row) => row.event.startsWith('savesphere.view-')));
    expect(detail).not.toContain('Board');
  });

  it('answers 400 invalid-query with the closed issues, and writes nothing, for a bad stored query', async () => {
    const before = t.rows('SELECT COUNT(*) AS n FROM views');
    const res = await t.call('POST', `${B}/views`, { name: 'Bad', kind: 'table', query: { filters: [{ conditions: [{ field: 'property', propertyId: '0198f8a0-0000-7000-8000-000000000000', op: 'empty' }] }] } });
    expect([res.status, reasonOf(res)]).toEqual([400, 'invalid-query']);
    expect(Value.Check(SaveSphereInvalidQueryBody, res.json)).toBe(true);
    expect(res.json.issues[0]).toMatchObject({ code: 'unknown-property', path: 'filters[0].conditions[0].propertyId' });
    expect(res.json.error.code).toBe('bad-request');
    expect(JSON.stringify(res.json)).not.toContain('Bad');
    expect(t.rows('SELECT COUNT(*) AS n FROM views')).toEqual(before);
  });

  it('answers the other typed refusals: 404 not-found, 400 invalid (empty patch), 400 on a body that does not match the schema', async () => {
    const view = await t.ok('POST', `${B}/views`, { name: 'Refusals', kind: 'list' }, 201);
    const missing = await t.call('GET', `${B}/views/0198f8a0-0000-7000-8000-000000000000`);
    expect([missing.status, reasonOf(missing)]).toEqual([404, 'not-found']);
    const empty = await t.call('PATCH', `${B}/views/${view.id}`, {});
    expect([empty.status, reasonOf(empty)]).toEqual([400, 'invalid']);
    expect((await t.call('POST', `${B}/views`, { name: '', kind: 'list' })).status).toBe(400);
    expect((await t.call('POST', `${B}/views`, { name: 'x', kind: 'matrix' })).status).toBe(400);
    expect((await t.call('POST', `${B}/views/reorder`, { orderedIds: ['0198f8a0-0000-7000-8000-000000000000'] })).status).toBe(400);
    expect([(await t.call('DELETE', `${B}/views/0198f8a0-0000-7000-8000-000000000000`)).status]).toEqual([404]);
  });

  it('answers 409 limit-exceeded at 200 views', async () => {
    const live = t.rows('SELECT COUNT(*) AS n FROM views WHERE deleted_at IS NULL')[0].n as number;
    const stamp = '2026-12-13T00:00:00.000Z';
    for (let i = live; i < 200; i++) t.sdb.db.prepare("INSERT INTO views(id, name, kind, source, created_at, updated_at) VALUES(?, ?, 'list', '{\"kind\":\"all\"}', ?, ?)").run(`filler-${i}`, `F${i}`, stamp, stamp);
    const res = await t.call('POST', `${B}/views`, { name: 'one too many', kind: 'list' });
    expect([res.status, reasonOf(res)]).toEqual([409, 'limit-exceeded']);
    t.sdb.db.prepare("DELETE FROM views WHERE id LIKE 'filler-%'").run();
  });
});

describe('evaluation', () => {
  it('evaluates a stored view over a computed property: candidate scan first, then the sql plan, the same pages through the cursor, and no audit row', async () => {
    const s = await seed();
    const view = await t.ok('POST', `${B}/views`, {
      name: 'Computed', kind: 'table', pageSize: 5, visibleProperties: [s.est.id, s.dbl.id],
      query: { filters: [{ conditions: [{ field: 'property', propertyId: s.dbl.id, op: 'gt', value: 6 }] }], sorts: [{ by: 'property', propertyId: s.dbl.id, dir: 'desc' }] },
    }, 201);
    const auditBefore = listAudit(t.h.hub.hub.db, { limit: 500 }).length;
    const run = async (cursor: string | null) => t.ok('POST', `${B}/views/${view.id}/evaluate`, cursor === null ? {} : { cursor });
    const all = async (): Promise<{ ids: string[]; plans: string[] }> => {
      const ids: string[] = [];
      const plans: string[] = [];
      let cursor: string | null = null;
      for (let i = 0; i < 10; i++) {
        const page: any = await run(cursor);
        expect(Value.Check(SaveSphereQueryResult, page)).toBe(true);
        ids.push(...page.rows.map((r: any) => r.item.id));
        plans.push(page.plan);
        if (page.nextCursor === null) break;
        cursor = page.nextCursor;
      }
      return { ids, plans };
    };
    const expected = s.items.filter((i) => i.est * 2 > 6).sort((a, b) => b.est - a.est).map((i) => i.id);
    const scan = await all();
    expect(scan.ids).toEqual(expected);
    expect(new Set(scan.plans)).toEqual(new Set(['candidate-scan']));
    settle();
    const sql = await all();
    expect(sql.ids).toEqual(expected);
    expect(new Set(sql.plans)).toEqual(new Set(['sql']));
    const first: any = await run(null);
    expect(first.rows[0].values[s.est.id]).toBe(12);
    expect(first.rows[0].computed[s.dbl.id]).toEqual({ ok: true, value: 24 });
    expect(first.volatile).toBe(false);
    expect(listAudit(t.h.hub.hub.db, { limit: 500 }).length).toBe(auditBefore);
    // A cursor of this view is not a cursor of another query, and a missing view is 404.
    const mismatch = await t.call('POST', `${B}/query/evaluate`, { sorts: [{ by: 'title', dir: 'desc' }], cursor: first.nextCursor });
    expect([mismatch.status, reasonOf(mismatch)]).toEqual([400, 'invalid-query']);
    expect(mismatch.json.issues[0].code).toBe('cursor-mismatch');
    expect((await t.call('POST', `${B}/views/0198f8a0-0000-7000-8000-000000000000/evaluate`, {})).status).toBe(404);
    expect((await t.call('POST', `${B}/views/${view.id}/evaluate`, { pageSize: 201 })).status).toBe(400);
  });

  it('evaluates an ad hoc query, pages it, caps the page at 200 and reports a bad query as invalid-query', async () => {
    const page = await t.ok('POST', `${B}/query/evaluate`, { pageSize: 3, sorts: [{ by: 'title', dir: 'asc' }] });
    expect(Value.Check(SaveSphereQueryResult, page)).toBe(true);
    expect(page.rows).toHaveLength(3);
    expect(page.nextCursor).not.toBeNull();
    expect(page.plan).toBe('sql');
    const next = await t.ok('POST', `${B}/query/evaluate`, { pageSize: 3, sorts: [{ by: 'title', dir: 'asc' }], cursor: page.nextCursor });
    expect(next.rows[0].item.id).not.toBe(page.rows[0].item.id);
    const big = await t.call('POST', `${B}/query/evaluate`, { pageSize: 201 });
    expect(big.status).toBe(400);
    const bad = await t.call('POST', `${B}/query/evaluate`, { filters: [{ conditions: [{ field: 'tags', op: 'has' }] }] });
    expect([bad.status, reasonOf(bad)]).toEqual([400, 'invalid-query']);
    expect(Value.Check(SaveSphereInvalidQueryBody, bad.json)).toBe(true);
  });

  it('never returns or sources a vault item: a vault type source is refused and every row is one of the nine kinds', async () => {
    const vaultSource = await t.call('POST', `${B}/query/evaluate`, { source: { kind: 'type', id: 'builtin:secure-note' } });
    expect([vaultSource.status, reasonOf(vaultSource)]).toEqual([400, 'invalid-query']);
    expect(vaultSource.json.issues[0].code).toBe('invalid-source');
    const all = await t.ok('POST', `${B}/query/evaluate`, { pageSize: 200 });
    const kinds = new Set(['note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event']);
    expect(all.rows.every((r: any) => kinds.has(r.item.type))).toBe(true);
  });

  it('answers a saved-search source expanded server side', async () => {
    const stamp = '2026-12-13T00:00:00.000Z';
    t.sdb.db.prepare("INSERT INTO saved_searches(id, name, query, position, revision, created_at, updated_at) VALUES('01990000-0000-7000-8000-0000000000aa', 'S', ?, 0, 1, ?, ?)").run(JSON.stringify({ text: 'Row' }), stamp, stamp);
    const page = await t.ok('POST', `${B}/query/evaluate`, { source: { kind: 'saved-search', id: '01990000-0000-7000-8000-0000000000aa' }, pageSize: 200 });
    expect(page.rows.length).toBeGreaterThan(5);
    expect(page.rows.every((r: any) => r.item.title.startsWith('Row'))).toBe(true);
  });
});

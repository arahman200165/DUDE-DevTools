import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { SaveSphereGraphResponse } from '@dude-devtools/contracts/hub';
import { listAudit } from '../security/audit.js';
import { B, reasonOf, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * The SaveSphere graph routes (32-SS5, Milestone 1020, PD-251) against the real Hub over a real savesphere.db: credentials (owner only; device 403; anonymous 401; bearer accepted), the contract shape, the typed
 * refusals (404 unknown, trashed and vault ids, 400 a bad depth or query), the vault and the trash never in an answer, the cap and the aggregation, and that a read writes no audit row. The graph rules are specced in
 * `savesphere/graph/graph-service.spec.ts`.
 */
let t: StructureHub;
beforeAll(async () => { t = await startStructureHub(); });
afterAll(async () => { await t.close(); });

const STAMP = '2026-06-15T12:00:00.000Z';
const note = async (title: string, extra: Record<string, unknown> = {}): Promise<any> => t.ok('POST', `${B}/items`, { type: 'note', title, ...extra }, 201);
const relate = (from: string, to: string, id: string): void => { t.sdb.db.prepare("INSERT INTO links(id, from_item_id, to_item_id, kind, source, created_at) VALUES(?, ?, ?, 'related', 'manual', ?)").run(id, from, to, STAMP); };
const count = (table: string): number => t.rows(`SELECT COUNT(*) AS n FROM ${table}`)[0].n as number;
const GONE = '0198f8a0-0000-7000-8000-000000000000';

describe('credentials', () => {
  it('refuses anonymous (401) and a device token (403) on both routes, writes nothing, and accepts the owner cookie and bearer', async () => {
    const a = await note('Credential probe');
    const paths = [`${B}/graph/local/${a.id}`, `${B}/graph/global`];
    const before = [count('change_feed'), count('audit_outbox')];
    for (const path of paths) {
      expect((await t.h.call('GET', path, { noOrigin: true })).status, `anonymous ${path}`).toBe(401);
      expect((await t.h.call('GET', path, { bearer: t.device, noOrigin: true })).status, `device ${path}`).toBe(403);
      expect((await t.h.call('GET', path, { bearer: t.bearer, noOrigin: true })).status, `bearer ${path}`).toBe(200);
      expect((await t.call('GET', path)).status, `cookie ${path}`).toBe(200);
    }
    expect([count('change_feed'), count('audit_outbox')]).toEqual(before);
  });
});

describe('local graph', () => {
  it('answers the contract shape: the item, its neighbors, the depth and the cache key, and nothing from the trash', async () => {
    const a = await note('Alpha'); const b = await note('Beta'); const c = await note('Gamma'); const gone = await note('Trashed');
    relate(a.id, b.id, 'rg-ab'); relate(b.id, c.id, 'rg-bc'); relate(a.id, gone.id, 'rg-ag');
    await t.ok('POST', `${B}/items/${gone.id}/trash`, undefined, 200);
    const one = await t.ok('GET', `${B}/graph/local/${a.id}`);
    expect(Value.Check(SaveSphereGraphResponse, one)).toBe(true);
    expect(one).toMatchObject({ rootId: a.id, depth: 1, aggregated: false, truncated: false });
    expect(one.nodes.map((n: any) => n.title).sort()).toEqual(['Alpha', 'Beta']);
    expect(one.edges.map((e: any) => e.id)).toEqual(['rg-ab']);
    const two = await t.ok('GET', `${B}/graph/local/${a.id}?depth=2`);
    expect(two.nodes.map((n: any) => n.title).sort()).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(two.layoutCacheKey).not.toBe(one.layoutCacheKey);
    expect((await t.ok('GET', `${B}/graph/local/${a.id}?depth=2`)).layoutCacheKey).toBe(two.layoutCacheKey);
  });

  it('refuses an unknown, trashed or vault id (404 not-found) and a bad depth (400)', async () => {
    const a = await note('Soon trashed');
    await t.ok('POST', `${B}/items/${a.id}/trash`, undefined, 200);
    t.sdb.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES('vault-route-1', 'credential', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), ?, ?)").run(STAMP, STAMP);
    for (const id of [GONE, a.id, 'vault-route-1']) {
      const res = await t.call('GET', `${B}/graph/local/${id}`);
      expect(res.status, id).toBe(404);
      expect(reasonOf(res)).toBe('not-found');
    }
    for (const depth of ['0', '4', 'x', '1.5']) expect((await t.call('GET', `${B}/graph/local/${GONE}?depth=${depth}`)).status, depth).toBe(400);
  });
});

describe('global graph', () => {
  it('filters by type, tag, collection and text, hides orphans by default, never lists the vault, and validates the query', async () => {
    const col = await t.ok('POST', `${B}/collections`, { name: 'Garden' }, 201);
    const a = await note('Rose bed', { tags: ['plants'], collectionIds: [col.id] });
    const b = await t.ok('POST', `${B}/items`, { type: 'task', title: 'Water roses', tags: ['plants'] }, 201);
    const lonely = await note('Lonely graph note');
    relate(a.id, b.id, 'rg-global-1');
    t.sdb.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES('vault-route-2', 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), ?, ?)").run(STAMP, STAMP);
    const titles = (g: any): string[] => g.nodes.map((n: any) => n.title);
    const query = async (qs: string): Promise<any> => t.ok('GET', `${B}/graph/global${qs}`);
    const all = await query('?orphans=true');
    expect(Value.Check(SaveSphereGraphResponse, all)).toBe(true);
    expect(titles(all)).toContain('Lonely graph note');
    expect(JSON.stringify(all)).not.toContain('vault-route-2');
    expect(titles(await query('')).includes('Lonely graph note')).toBe(false);
    expect(titles(await query('?types=task'))).toEqual(['Water roses']); // its link is to a filtered-out note, but it is not an orphan: the orphan rule ignores the other filters
    expect(await query('?types=task')).toMatchObject({ edges: [] });
    expect(titles(await query('?tags=plants')).sort()).toEqual(['Rose bed', 'Water roses']);
    expect(titles(await query(`?collections=${col.id}`))).toEqual(['Rose bed']);
    expect(titles(await query('?q=ROSE&orphans=true')).sort()).toEqual(['Rose bed', 'Water roses']);
    expect((await query('?q=ROSE')).edges.map((e: any) => e.id)).toEqual(['rg-global-1']);
    expect(titles(await query('?types=vault,secure-note&orphans=true'))).toEqual([]);
    expect(all.nodes.find((n: any) => n.id === lonely.id)).toMatchObject({ orphan: true });
    for (const bad of ['?orphans=maybe', '?depth=2', `?q=${'x'.repeat(300)}`]) expect((await t.call('GET', `${B}/graph/global${bad}`)).status, bad).toBe(400);
  });

  it('aggregates over the cap, re-expands one collection, refuses what does not fit and keeps the cache key per answer', async () => {
    const big = await t.ok('POST', `${B}/collections`, { name: 'Big route collection' }, 201);
    const small = await t.ok('POST', `${B}/collections`, { name: 'Small route collection' }, 201);
    t.sdb.db.exec('BEGIN');
    const insert = t.sdb.db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, 'note', ?, ?, ?)");
    const member = t.sdb.db.prepare('INSERT INTO collection_members(item_id, collection_id, added_at) VALUES(?, ?, ?)');
    const link = t.sdb.db.prepare("INSERT INTO links(id, from_item_id, to_item_id, kind, source, created_at) VALUES(?, ?, ?, 'related', 'manual', ?)");
    for (let i = 0; i < 5200; i++) {
      const id = `cap-${String(i).padStart(5, '0')}`;
      insert.run(id, `Cap ${i}`, STAMP, STAMP);
      member.run(id, i < 4800 ? big.id : small.id, STAMP);
    }
    for (let i = 0; i < 5200; i++) {
      const id = `cap-${String(i).padStart(5, '0')}`;
      link.run(`cap-link-${i}`, id, `cap-${String((i + 1) % 5200).padStart(5, '0')}`, STAMP);
    }
    t.sdb.db.exec('COMMIT');
    const graph = await t.ok('GET', `${B}/graph/global`);
    expect(Value.Check(SaveSphereGraphResponse, graph)).toBe(true);
    expect(graph.aggregated).toBe(true);
    expect(graph.nodes.length).toBeLessThanOrEqual(5000);
    expect(graph.nodes.every((n: any) => n.type === 'cluster')).toBe(true);
    const keys = graph.clusters.map((c: any) => c.key);
    expect(keys).toContain(big.id);
    const small1 = await t.ok('GET', `${B}/graph/global?expand=${small.id}`);
    expect(small1.nodes.length).toBeGreaterThan(graph.nodes.length);
    expect(small1.nodes.length).toBeLessThanOrEqual(5000);
    expect(small1.refusedExpansions).toEqual([]);
    const both = await t.ok('GET', `${B}/graph/global?expand=${small.id},${big.id}`);
    expect(both.refusedExpansions).toEqual([big.id]);
    expect(both.edges.length).toBeLessThanOrEqual(20000);
    expect(small1.layoutCacheKey).not.toBe(graph.layoutCacheKey);
  });
});

describe('audit', () => {
  it('writes no audit row for a read', async () => {
    const before = listAudit(t.h.hub.hub.db, { limit: 1000 }).length;
    const a = await note('Audit probe');
    const afterCreate = listAudit(t.h.hub.hub.db, { limit: 1000 }).length;
    await t.ok('GET', `${B}/graph/local/${a.id}`);
    await t.ok('GET', `${B}/graph/global?orphans=true`);
    expect(listAudit(t.h.hub.hub.db, { limit: 1000 }).length).toBe(afterCreate);
    expect(afterCreate).toBeGreaterThanOrEqual(before);
  });
});

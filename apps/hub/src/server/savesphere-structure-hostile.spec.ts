import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HUB_SQL_DIALECT, compileQuerySql, queryInputFromStored, validateQuery } from '@dude-devtools/savesphere';
import { mulberry32 } from '@dude-devtools/savesphere/query-testing';
import { B, reasonOf, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * Hostile formulas and hostile stored queries against the REAL Hub (32-SS5, Milestone 1014, Track A suites, PD-245, PD-246). Everything below must come back as a TYPED refusal or a typed cell, never a thrown
 * exception, a 5xx, a hang or a changed database:
 *
 * - formulas through the property-definition save route: a 1,001-character source, a 999-character nesting bomb, stacked unary operators, a rollup chain of depth 4, a cycle through three properties, an unknown
 *   function and property, a unicode and NUL payload; a formula bomb that passes the type check and exhausts its step budget at evaluation (a typed `steps` cell), a stored relation of 1,100 ids
 *   (written behind the validator, as a hostile replica or a damaged row would) that a rollup reads as a typed `fanout` cell; the volatile `now()` formula is never materialized;
 * - a seeded fuzz over the JSON a stored view and saved search can hold (random and hostile shapes, `__proto__` keys, oversize arrays, SQL-looking strings in values, property ids and the text): the portable
 *   `queryInputFromStored` / `validateQuery` / `compileQuerySql` refuse or sanitize, the compiled SQL holds only bound parameters (no payload ever appears in the statement) and a canary table is untouched after
 *   running it; and the same rows written behind the validator into `views.query` and `saved_searches.query` evaluate through the ROUTES with a 2xx or a typed 4xx, never a 500.
 */
let t: StructureHub;
beforeAll(async () => { t = await startStructureHub({ rateLimit: { flood: { perMinute: 6_000_000, burst: 1_000_000 }, read: { perMinute: 6_000_000, burst: 1_000_000 } } }); }, 60_000);
afterAll(async () => { await t.close(); });

const prop = (id: string): string => `prop("${id}")`;
const post = (path: string, body: unknown) => t.call('POST', `${B}${path}`, body);
const patch = (path: string, body: unknown) => t.call('PATCH', `${B}${path}`, body);
const ids = { type: '', est: '', rel: '', multi: '' };

beforeAll(async () => {
  const type = await t.ok('POST', `${B}/types`, { name: 'Hostile' }, 201);
  ids.type = type.id;
  ids.est = (await t.ok('POST', `${B}/properties`, { typeId: type.id, name: 'Est', kind: 'number' }, 201)).id;
  ids.rel = (await t.ok('POST', `${B}/properties`, { typeId: type.id, name: 'Rel', kind: 'relation', config: { targetTypeId: type.id } }, 201)).id;
  ids.multi = (await t.ok('POST', `${B}/properties`, { typeId: type.id, name: 'Multi', kind: 'multi-select', config: { options: Array.from({ length: 100 }, (_, i) => ({ id: `o${i}`, name: `O${i}`, color: null })) } }, 201)).id;
});

const define = (name: string, kind: string, config: unknown) => post('/properties', { typeId: ids.type, name, kind, config });
const refused = (res: { status: number; json: unknown }, reason: string, status = 400): void => { expect(res.status).toBe(status); expect(reasonOf(res as never)).toBe(reason); };

describe('hostile formulas through the property-definition save route', () => {
  it('refuses a too-long source, a nesting bomb, stacked operators, an unknown function or property and a unicode payload with invalid-formula (never a 5xx), and saves nothing', async () => {
    const before = t.rows('SELECT COUNT(*) AS n FROM property_defs')[0].n;
    const sources = [
      '1'.repeat(1001),
      `${'('.repeat(499)}1${')'.repeat(499)}`,
      `${'-'.repeat(900)}1`,
      `${'['.repeat(400)}1${']'.repeat(400)}`,
      `${'abs('.repeat(190)}1${')'.repeat(190)}`,
      'nosuchfn(1)', prop('0198f8a0-0000-7000-8000-000000000000'), '"\u0000‮😀" + 1', "'; DROP TABLE property_defs; --", '1 +', '', '((((',
    ];
    for (const source of sources) {
      const started = performance.now();
      const res = await define(`F ${Math.random()}`, 'formula', { source });
      expect([400], `source of ${source.length} chars -> ${res.status} ${res.raw.body.slice(0, 160)}`).toContain(res.status);
      expect(['invalid-formula', 'invalid-config', 'bad-request', undefined]).toContain(reasonOf(res));
      expect(performance.now() - started).toBeLessThan(5000);
    }
    expect(t.rows('SELECT COUNT(*) AS n FROM property_defs')[0].n).toBe(before);
    expect(t.rows("SELECT name FROM sqlite_master WHERE name = 'property_defs'")).toHaveLength(1);
  });

  it('refuses a cycle through three properties (cycle) and a rollup chain of depth 4 (invalid-formula), leaving every definition as it was', async () => {
    const f1 = await t.ok('POST', `${B}/properties`, { typeId: ids.type, name: 'C1', kind: 'formula', config: { source: '1' } }, 201);
    const f2 = await t.ok('POST', `${B}/properties`, { typeId: ids.type, name: 'C2', kind: 'formula', config: { source: `${prop(f1.id)} + 1` } }, 201);
    const f3 = await t.ok('POST', `${B}/properties`, { typeId: ids.type, name: 'C3', kind: 'formula', config: { source: `${prop(f2.id)} + 1` } }, 201);
    const before = t.rows('SELECT id, config, revision FROM property_defs ORDER BY id');
    refused(await patch(`/properties/${f1.id}`, { config: { source: `${prop(f3.id)} + 1` } }), 'cycle', 409);
    expect(t.rows('SELECT id, config, revision FROM property_defs ORDER BY id')).toEqual(before);
    const roll = (target: string) => ({ relationPropertyId: ids.rel, targetPropertyId: target, aggregate: 'sum' });
    const r1 = await t.ok('POST', `${B}/properties`, { typeId: ids.type, name: 'R1', kind: 'rollup', config: roll(ids.est) }, 201);
    const r2 = await t.ok('POST', `${B}/properties`, { typeId: ids.type, name: 'R2', kind: 'rollup', config: roll(r1.id) }, 201);
    const r3 = await t.ok('POST', `${B}/properties`, { typeId: ids.type, name: 'R3', kind: 'rollup', config: roll(r2.id) }, 201);
    refused(await define('R4', 'rollup', roll(r3.id)), 'invalid-formula');
  });
});

describe('hostile formulas at evaluation', () => {
  it('a formula bomb that type-checks exhausts its step budget as a typed `steps` cell, and a 1,100-id relation read by a rollup is a typed `fanout` cell, in bounded time', async () => {
    const bomb = await t.ok('POST', `${B}/properties`, { typeId: ids.type, name: 'Bomb', kind: 'formula', config: { source: `count(map(${prop(ids.multi)}, a => count(map(${prop(ids.multi)}, b => 1))))` } }, 201);
    const fan = await t.ok('POST', `${B}/properties`, { typeId: ids.type, name: 'Fan', kind: 'rollup', config: { relationPropertyId: ids.rel, targetPropertyId: ids.est, aggregate: 'sum' } }, 201);
    const item = await t.ok('POST', `${B}/items`, { type: 'note', title: 'hostile', typeId: ids.type }, 201);
    await t.ok('PUT', `${B}/items/${item.id}/properties/${ids.multi}`, { value: Array.from({ length: 100 }, (_, i) => `o${i}`), basedOnRevision: 0 });
    const many = Array.from({ length: 1100 }, (_, i) => `r${String(i).padStart(5, '0')}`);
    t.sdb.db.prepare('INSERT INTO item_properties(item_id, property_id, value_json, revision, updated_at) VALUES(?, ?, ?, 1, ?)').run(item.id, ids.rel, JSON.stringify(many), '2026-10-31T00:00:00.000Z');
    const started = performance.now();
    const res = await post('/query/evaluate', { source: { kind: 'all' }, visibleProperties: [bomb.id, fan.id], pageSize: 50 });
    expect(res.status, res.raw.body.slice(0, 300)).toBe(200);
    const row = (res.json as { rows: Array<{ item: { id: string }; computed: Record<string, { ok: boolean; code?: string }> }> }).rows.find((r) => r.item.id === item.id)!;
    expect(row.computed[bomb.id]).toMatchObject({ ok: false, code: 'steps' });
    expect(row.computed[fan.id]).toMatchObject({ ok: false, code: 'fanout' });
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it('a volatile now() formula is never materialized: a view that sorts on it stays on the candidate scan with `volatile` true and the column list never names it', async () => {
    const volatile = await t.ok('POST', `${B}/properties`, { typeId: ids.type, name: 'Vol', kind: 'formula', config: { source: 'dateBetween(now(), now(), "days")' } }, 201);
    const view = await t.ok('POST', `${B}/views`, { name: 'Volatile', kind: 'table', query: { sorts: [{ by: 'property', propertyId: volatile.id, dir: 'asc' }] }, visibleProperties: [volatile.id] }, 201);
    while (!t.ss.notes.structure.computed.recomputeStep().done) { /* drain */ }
    expect(t.ss.notes.structure.computed.columns().map((c) => c.propertyId)).not.toContain(volatile.id);
    expect(t.rows('SELECT COUNT(*) AS n FROM computed_values WHERE property_id = ' + `'${volatile.id}'`)[0].n).toBe(0);
    const page = await t.ok('POST', `${B}/views/${view.id}/evaluate`, {});
    expect(page).toMatchObject({ plan: 'candidate-scan', volatile: true });
  });
});

// ---- A seeded fuzz over stored query JSON ------------------------------------------------------------------------------------------------------------

const PAYLOADS = [
  "'; DROP TABLE canary; --", '" OR 1=1 --', "' UNION SELECT id FROM canary --", '%', '_', '\\', "\\'", '\u0000', '__proto__', 'constructor', 'prototype', ') OR (1=1', "x'); DELETE FROM canary; --", '😀'.repeat(50), '0198f8a0-0000-7000-8000-000000000000',
];
const KEYS = ['source', 'text', 'filters', 'sorts', 'group', 'groupBy', 'visibleProperties', 'pageSize', 'cursor', 'field', 'op', 'value', 'values', 'conditions', 'mode', 'propertyId', 'by', 'dir', 'kind', 'id', '__proto__', 'constructor', 'from', 'to', 'relative', 'days', 'dateField', 'flag', 'state', 'bucket'];

function hostile(rand: () => number, ids: { est: string; multi: string; rel: string }, depth = 0): unknown {
  const pick = <T>(l: readonly T[]): T => l[Math.floor(rand() * l.length)] as T;
  const roll = rand();
  if (depth > 4 || roll < 0.3) {
    return pick<unknown>([...PAYLOADS, ids.est, ids.multi, ids.rel, 0, -1, 1e308, 7, true, false, null, '', 'a'.repeat(5000), 1.5, 'between', 'contains', 'is', 'property', 'tags']);
  }
  if (roll < 0.55) {
    const n = rand() < 0.1 && depth >= 2 ? 300 : Math.floor(rand() * 5);
    return Array.from({ length: n }, () => hostile(rand, ids, depth + 1));
  }
  const out: Record<string, unknown> = {};
  const n = Math.floor(rand() * 6);
  for (let i = 0; i < n; i++) {
    const key = pick(KEYS);
    Object.defineProperty(out, key, { value: hostile(rand, ids, depth + 1), enumerable: true, writable: true, configurable: true });
  }
  return out;
}

/** A plausible-shaped hostile query so the fuzz reaches the compiler, not only the shape check. */
function shaped(rand: () => number, ids: { est: string; multi: string; rel: string }): Record<string, unknown> {
  const pick = <T>(l: readonly T[]): T => l[Math.floor(rand() * l.length)] as T;
  const payload = () => pick(PAYLOADS);
  const cond = (): unknown => pick<unknown>([
    { field: 'property', propertyId: pick([ids.est, payload()]), op: pick(['eq', 'contains', 'between', 'empty', 'is', 'has']), value: pick<unknown>([payload(), 5, true]), values: [payload()], from: payload(), to: payload() },
    { field: 'tags', op: pick(['has', 'has-any']), value: payload(), values: [payload(), payload()] },
    { field: 'collections', op: 'in', values: [payload()] },
    { field: 'links', op: 'links-to', value: payload() },
    { field: 'type', op: pick(['kind-is', 'type-is']), values: [payload()] },
    { field: 'date', dateField: pick(['created', payload()]), op: 'before', value: payload() },
  ]);
  return {
    ...(rand() < 0.5 ? { text: payload() } : {}),
    filters: Array.from({ length: Math.floor(rand() * 4) }, () => ({ mode: pick(['and', 'or', payload()]), conditions: Array.from({ length: 1 + Math.floor(rand() * 3) }, cond) })),
    sorts: Array.from({ length: Math.floor(rand() * 4) }, () => ({ by: pick(['title', 'property', payload()]), propertyId: pick([ids.est, payload()]), dir: pick(['asc', 'desc', payload()]) })),
    ...(rand() < 0.4 ? { group: { propertyId: pick([ids.est, ids.multi, payload()]), bucket: pick(['day', payload()]) } } : {}),
    ...(rand() < 0.3 ? { visibleProperties: [pick([ids.est, payload()])] } : {}),
    ...(rand() < 0.3 ? { cursor: payload() } : {}),
  };
}

describe('a seeded fuzz over the portable query layer on the Hub database', () => {
  it('600 hostile and plausibly-shaped queries: validate refuses or sanitizes, the compiled SQL holds only bound parameters, nothing throws, and a canary table is untouched', () => {
    const db = t.sdb.db;
    db.exec('CREATE TABLE canary(id TEXT)');
    db.prepare('INSERT INTO canary(id) VALUES(?)').run('a');
    db.prepare('INSERT INTO canary(id) VALUES(?)').run('b');
    const defs = [
      { id: ids.est, kind: 'number' as const, config: {} }, { id: ids.multi, kind: 'multi-select' as const, config: { options: [{ id: 'o1', name: 'O1', color: null }] } }, { id: ids.rel, kind: 'relation' as const, config: { targetTypeId: null } },
    ];
    const rand = mulberry32(20261214);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all();
    const stats = { refused: 0, accepted: 0, compiled: 0, ran: 0 };
    const started = performance.now();
    for (let n = 0; n < 600; n++) {
      const raw = n % 3 === 0 ? hostile(rand, ids) : shaped(rand, ids);
      let checked;
      expect(() => { checked = validateQuery(raw, defs); }, `validate #${n}`).not.toThrow();
      if (!checked!.ok) { stats.refused += 1; continue; }
      stats.accepted += 1;
      const compiled = compileQuerySql(checked!.query, { dialect: HUB_SQL_DIALECT, now: '2026-12-13T12:00:00.000Z', defs, materialized: new Map() });
      if (!compiled.ok) { stats.refused += 1; continue; }
      stats.compiled += 1;
      // Only bound parameters: no payload text can be in the statement itself.
      for (const payload of [PAYLOADS[0]!, PAYLOADS[1]!, PAYLOADS[2]!, PAYLOADS[11]!, PAYLOADS[12]!]) expect(compiled.sql, `payload in SQL #${n}`).not.toContain(payload);
      expect(compiled.sql).not.toMatch(/canary/i);
      expect(compiled.sql.split(';').filter((s) => s.trim() !== '')).toHaveLength(1);
      try { db.prepare(compiled.sql).all(...compiled.params); stats.ran += 1; } catch (error) {
        // A statement the dialect cannot run (the compiler's own bug) fails the spec: a typed refusal is the only acceptable refusal.
        throw new Error(`#${n} the compiled SQL failed to run: ${(error as Error).message}`);
      }
    }
    expect(performance.now() - started).toBeLessThan(15_000);
    expect(stats.refused).toBeGreaterThan(100);
    expect(stats.compiled).toBeGreaterThan(5);
    expect(db.prepare('SELECT id FROM canary ORDER BY id').all()).toEqual([{ id: 'a' }, { id: 'b' }]);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()).toEqual(tables);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('queryInputFromStored survives any stored JSON shape (a __proto__ key, arrays of 300, scalars where objects belong) without throwing or polluting Object.prototype', () => {
    const rand = mulberry32(99);
    for (let n = 0; n < 300; n++) {
      const stored = hostile(rand, ids) as never;
      expect(() => queryInputFromStored({ source: hostile(rand, ids) as never, query: stored, visibleProperties: hostile(rand, ids) as never, pageSize: hostile(rand, ids) as never }), `stored #${n}`).not.toThrow();
    }
    expect(Object.keys(Object.prototype)).toEqual([]);
    expect(({} as { filters?: unknown }).filters).toBeUndefined();
    const parsed = JSON.parse('{"filters": [], "__proto__": {"polluted": true}}') as Record<string, unknown>;
    expect(() => queryInputFromStored({ source: { kind: 'all' }, query: parsed as never })).not.toThrow();
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
  });
});

describe('hostile stored rows through the routes', () => {
  async function sweep(label: string, view: { id: string }, search: { id: string }, bodies: string[], sources: string[], visible: string[]): Promise<{ ok: number; typed: number }> {
    let ok = 0;
    let typed = 0;
    let n = 0;
    for (const body of bodies) {
      t.sdb.db.prepare('UPDATE views SET query = ?, source = ?, visible_properties = ? WHERE id = ?').run(body, sources[n % sources.length]!, visible[n % visible.length]!, view.id);
      t.sdb.db.prepare('UPDATE saved_searches SET query = ? WHERE id = ?').run(body, search.id);
      n += 1;
      for (const path of [`/views/${view.id}/evaluate`, `/saved-searches/${search.id}/evaluate`]) {
        const res = await post(path, n % 3 === 0 ? { pageSize: 5 } : {});
        expect(res.status, `${label} ${path} with ${body.slice(0, 80)} -> ${res.raw.body.slice(0, 160)}`).toBeLessThan(500);
        if (res.status === 200) ok += 1; else typed += 1;
      }
      for (const path of [`${B}/views/${view.id}`, `${B}/saved-searches/${search.id}`, ...(n % 4 === 0 ? [`${B}/views`, `${B}/saved-searches`] : [])]) { const got = await t.call('GET', path); expect(got.status, `${label} GET ${path} with ${body.slice(0, 100)} -> ${got.raw.body.slice(0, 300)}`).toBeLessThan(500); }
    }
    return { ok, typed };
  }

  const objectBodies = (rand: () => number): string[] => {
    const out = ['{}', '{"filters": 5}', '{"filters": [null, 1, "a", {"conditions": "x"}]}', '{"__proto__": {"x": 1}, "filters": []}', `{"text": "${'a'.repeat(60_000)}"}`, '{"sorts": [{"by": "property", "propertyId": "\'; DROP TABLE canary; --"}]}', '{"groupBy": 5}', '{"groupBy": "__proto__"}'];
    for (let i = 0; i < 24; i++) {
      const q = i % 2 === 0 ? shaped(rand, ids) : hostile(rand, ids);
      const text = JSON.stringify(typeof q === 'object' && q !== null && !Array.isArray(q) ? q : { filters: q }) ?? '{}';
      if (text.length <= 65_000) out.push(text);
    }
    return out;
  };

  it('a view and a saved search whose stored JSON was changed behind the validator (within the table CHECKs) evaluate to a 2xx or a typed 4xx, never a 500, and the database is unchanged', async () => {
    const view = await t.ok('POST', `${B}/views`, { name: 'Damaged', kind: 'table' }, 201);
    const search = await t.ok('POST', `${B}/saved-searches`, { name: 'Damaged', query: { text: 'x' } }, 201);
    const tablesBefore = t.rows("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name");
    const sources = ['{"kind":"all"}', '{"kind":"saved-search","id":"nope"}', '{"kind":"collection"}', '{"kind":"type","id":"\'; DROP TABLE canary; --"}', '{"kind":5}', '{}'];
    const visible = ['[]', `["${ids.est}"]`, '[1, {"a": 2}, null]', '["\'; DROP TABLE canary; --"]', `["${ids.est}","${ids.est}"]`];
    const { ok, typed } = await sweep('checked', view, search, objectBodies(mulberry32(31337)), sources, visible);
    expect(ok + typed).toBeGreaterThan(40);
    expect(typed).toBeGreaterThan(10);
    expect(t.rows("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")).toEqual(tablesBefore);
  }, 90_000);

  it('the same with the table CHECKs switched off (a damaged file or a future writer): non-object queries, non-array visible properties and invalid JSON still end in a 2xx or a typed 4xx', async () => {
    const view = await t.ok('POST', `${B}/views`, { name: 'Damaged 2', kind: 'table' }, 201);
    const search = await t.ok('POST', `${B}/saved-searches`, { name: 'Damaged 2', query: { text: 'x' } }, 201);
    t.sdb.db.exec('PRAGMA ignore_check_constraints = ON');
    try {
      const bodies = ['{{{', 'null', '[]', '"text"', '123', 'true', '[1,2,3]', ...objectBodies(mulberry32(7)).slice(0, 12)];
      const sources = ['null', '[]', '5', '{{', '{"kind":"all"}'];
      const visible = ['{"a":1}', '5', 'null', '"x"', 'not json', '[]'];
      const { ok, typed } = await sweep('unchecked', view, search, bodies, sources, visible);
      expect(ok + typed).toBeGreaterThan(20);
    } finally {
      t.sdb.db.exec('PRAGMA ignore_check_constraints = OFF');
    }
  }, 90_000);

  it('hostile ad hoc bodies on POST /query/evaluate and the view write routes are schema or validation refusals (4xx), never a 5xx', async () => {
    const rand = mulberry32(4242);
    let refusedCount = 0;
    for (let i = 0; i < 40; i++) {
      let body = i % 2 === 0 ? shaped(rand, ids) : hostile(rand, ids);
      // The generator nests 300-element arrays of 5,000-character strings: a body past the Hub's body limit is a transport refusal, not what this case is about.
      if (JSON.stringify(body).length > 100_000) body = shaped(rand, ids);
      let res;
      try { res = await post('/query/evaluate', body); } catch (error) { throw new Error(`#${i} ${(error as Error).message}: ${JSON.stringify(body).length} bytes ${JSON.stringify(body).slice(0, 300)}`); }
      expect(res.status, `query/evaluate ${JSON.stringify(body).slice(0, 120)} -> ${res.raw.body.slice(0, 120)}`).toBeLessThan(500);
      if (res.status >= 400) refusedCount += 1;
      const write = await post('/views', { name: `Fuzz ${i}`, kind: 'table', query: body });
      expect(write.status, `views ${JSON.stringify(body).slice(0, 80)}`).toBeLessThan(500);
    }
    expect(refusedCount).toBeGreaterThan(10);
  }, 60_000);
});

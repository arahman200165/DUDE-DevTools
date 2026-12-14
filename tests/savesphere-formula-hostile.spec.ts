// 32-SS5, Milestone 1014 (Track A suites): hostile and cyclic computed definitions on the REPLICA evaluators. A replica never saves a definition (the Hub refuses these at save: `rollup-cycles.spec.ts`,
// `savesphere-structure-hostile.spec.ts`), but it receives definitions from the feed and evaluates them at read time, so a damaged or hostile Hub, a downgrade, or an old client must still get typed `cycle`,
// `rollup-depth`, `steps`, `fanout`, `too-long` or `broken` results, never a thrown exception or a hang. The same rows are seeded into the Agent replica and the Android replica (real migrations, real engine)
// and the same query asks for every computed property. Run by `npm run test:electron`.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@dude-devtools/savesphere-formula';
import { openRigs, runStatements } from './savesphere-structure-rigs.js';
import type { Rigs } from './savesphere-structure-rigs.js';

const NOW = Date.parse('2026-12-13T12:00:00.000Z');
const STAMP = '2026-12-13T00:00:00.000Z';
const id = (n: number): string => `0198f8a0-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const TYPE = id(1);
const P = { est: id(10), multi: id(11), rel: id(12), bomb: id(13), fan: id(14), c1: id(15), c2: id(16), c3: id(17), self: id(18), r1: id(19), r2: id(20), r3: id(21), r4: id(22), r5: id(23), dep: id(24), long: id(25), vol: id(26), nest: id(27), ok: id(28), sib: id(29) };
const prop = (p: string): string => `prop("${p}")`;
const roll = (relationPropertyId: string, targetPropertyId: string) => ({ relationPropertyId, targetPropertyId, aggregate: 'sum' });
const COMPUTED = ['bomb', 'fan', 'c1', 'c2', 'c3', 'self', 'r1', 'r2', 'r3', 'r4', 'r5', 'dep', 'long', 'vol', 'nest', 'ok'] as const;

const defs: Array<[string, string, string, unknown]> = [
  ['est', 'Est', 'number', {}],
  ['multi', 'Multi', 'multi-select', { options: Array.from({ length: 100 }, (_, i) => ({ id: `o${i}`, name: `O${i}`, color: null })) }],
  ['rel', 'Rel', 'relation', { targetTypeId: TYPE }],
  ['bomb', 'Bomb', 'formula', { source: `count(map(${prop(P.multi)}, a => count(map(${prop(P.multi)}, b => 1))))` }],
  ['fan', 'Fan', 'rollup', roll(P.rel, P.est)],
  ['c1', 'C1', 'formula', { source: `${prop(P.c2)} + 1` }],
  ['c2', 'C2', 'formula', { source: `${prop(P.c3)} + 1` }],
  ['c3', 'C3', 'formula', { source: `${prop(P.c1)} + 1` }],
  ['self', 'Self', 'formula', { source: `${prop(P.self)}` }],
  ['r1', 'R1', 'rollup', roll(P.rel, P.est)],
  ['r2', 'R2', 'rollup', roll(P.rel, P.r1)],
  ['r3', 'R3', 'rollup', roll(P.rel, P.r2)],
  ['r4', 'R4', 'rollup', roll(P.rel, P.r3)],
  ['r5', 'R5', 'rollup', roll(P.rel, P.r4)],
  ['dep', 'Dep', 'formula', { source: `${prop(id(999))} + 1` }],
  ['long', 'Long', 'formula', { source: `1${' + 1'.repeat(300)}` }],
  ['vol', 'Vol', 'formula', { source: 'dateBetween(now(), now(), "days")' }],
  ['nest', 'Nest', 'formula', { source: `${'('.repeat(499)}1${')'.repeat(499)}` }],
  ['ok', 'Ok', 'formula', { source: `${prop(P.est)} * 2` }],
  ['sib', 'Sib', 'formula', { source: `${prop(P.ok)} + 1` }],
];

const A = id(100);
const B = id(101);
const statements = (): Array<{ sql: string; params: Array<string | number | null> }> => {
  const out: Array<{ sql: string; params: Array<string | number | null> }> = [];
  out.push({ sql: "INSERT INTO item_types(id, name, icon, base_kind, builtin, position, revision, created_at, updated_at) VALUES (?, 'Hostile', '', 'note', 0, 9, 1, ?, ?)", params: [TYPE, STAMP, STAMP] });
  defs.forEach(([key, name, kind, config], position) => {
    out.push({ sql: 'INSERT INTO property_defs(id, type_id, name, kind, config, builtin, position, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, 1, ?, ?)', params: [P[key as keyof typeof P], TYPE, name, kind, JSON.stringify(config), position, STAMP, STAMP] });
  });
  for (const item of [A, B]) out.push({ sql: "INSERT INTO items(item_id, type, type_id, title, pinned, archived, needs_review, revision, created_at, updated_at) VALUES (?, 'note', ?, ?, 0, 0, 0, 1, ?, ?)", params: [item, TYPE, `Item ${item.slice(-3)}`, STAMP, STAMP] });
  const value = (item: string, propertyId: string, column: string, v: string | number): void => {
    out.push({ sql: `INSERT INTO item_properties(item_id, property_id, ${column}, revision, updated_at) VALUES (?, ?, ?, 1, ?)`, params: [item, propertyId, v, STAMP] });
  };
  value(A, P.est, 'value_number', 3);
  value(B, P.est, 'value_number', 5);
  value(A, P.multi, 'value_json', JSON.stringify(Array.from({ length: 100 }, (_, i) => `o${i}`)));
  value(A, P.rel, 'value_json', JSON.stringify([B]));
  value(B, P.rel, 'value_json', JSON.stringify([A]));
  return out;
};

let rigs: Rigs;
beforeAll(async () => {
  rigs = await openRigs(null, () => new Date(NOW));
  runStatements(rigs.agentDb as never, statements());
  runStatements(rigs.androidSql.db as never, statements());
});
afterAll(async () => { await rigs?.close(); });

type Cell = { ok: boolean; value?: unknown; code?: string } | undefined;
const QUERY = { source: { kind: 'all' }, visibleProperties: [...COMPUTED.map((k) => P[k])], pageSize: 50 };
const run = {
  agent: async (q: unknown) => rigs.agent.evaluateQuery(q),
  android: async (q: unknown) => rigs.android.evaluateQuery(q),
};
const cells = async (who: 'agent' | 'android', itemId: string, q: unknown = QUERY): Promise<Record<string, Cell>> => {
  const started = performance.now();
  const result = await run[who](q);
  expect(performance.now() - started, `${who} evaluation time`).toBeLessThan(10_000);
  const row = (result as { rows: Array<{ item: { id: string }; computed: Record<string, Cell> }> }).rows.find((r) => r.item.id === itemId)!;
  return Object.fromEntries(COMPUTED.map((k) => [k, row.computed[P[k]]]));
};

describe.each(['agent', 'android'] as const)('%s replica', (who) => {
  it('evaluates every hostile or cyclic computed definition to a typed error cell (or none) without throwing, and a healthy sibling still evaluates', async () => {
    const c = await cells(who, A);
    // As built every definition that does not compile has NO cell on either replica (and on the Hub): `appliesTo` is false without a compiled property, so no value and no coerced one; the `broken` code in
    // the cell is the engine's, reached only for a compiled-then-failing property (the step bomb, the fan-out).
    for (const key of COMPUTED) {
      const cell = c[key];
      if (cell === undefined) continue;
      if (!cell.ok) expect(ERROR_CODES as readonly string[], `${who} ${key}`).toContain(cell.code);
    }
    // The three-property cycle, the self reference, the depth-4 rollup chain and the unknown reference never produce a value.
    for (const key of ['c1', 'c2', 'c3', 'self', 'r4', 'r5', 'dep', 'long', 'nest'] as const) expect(c[key]?.ok ?? false, `${who} ${key} must not yield a value`).toBe(false);
    for (const key of ['c1', 'c2', 'c3', 'self'] as const) if (c[key] !== undefined) expect(['cycle', 'broken']).toContain(c[key]!.code);
    if (c.r4 !== undefined) expect(['rollup-depth', 'broken']).toContain(c.r4.code);
    if (c.long !== undefined) expect(['too-long', 'broken']).toContain(c.long.code);
    if (c.nest !== undefined) expect(['depth', 'broken', 'too-long']).toContain(c.nest.code);
    // A depth-3 chain and a healthy formula are unaffected by their broken neighbours.
    expect(c.r1).toEqual({ ok: true, value: 5 });
    expect(c.r3?.ok).toBe(true);
    expect(c.ok).toEqual({ ok: true, value: 6 });
  });

  it('the step bomb is a typed `steps` cell and the volatile now() formula is evaluated at read time (flagged volatile, never stored)', async () => {
    const c = await cells(who, A);
    expect(c.bomb).toMatchObject({ ok: false, code: 'steps' });
    expect(c.vol?.ok).toBe(true);
    const page = await run[who]({ source: { kind: 'all' }, sorts: [{ by: 'property', propertyId: P.vol, dir: 'asc' }] }) as { plan: string; volatile: boolean };
    expect(page).toMatchObject({ plan: 'candidate-scan', volatile: true });
  });

  it('a stored relation of 1,100 ids (written behind the validator) read by a rollup is a typed `fanout` cell; the same item with 100 ids is fine', async () => {
    const many = JSON.stringify(Array.from({ length: 1100 }, (_, i) => `r${String(i).padStart(5, '0')}`));
    const table = who === 'agent' ? rigs.agentDb : rigs.androidSql.db;
    (table as unknown as { prepare(s: string): { run(...p: unknown[]): unknown } }).prepare('UPDATE item_properties SET value_json = ? WHERE item_id = ? AND property_id = ?').run(many, B, P.rel);
    try {
      const c = await cells(who, B);
      expect(c.fan).toMatchObject({ ok: false, code: 'fanout' });
    } finally {
      (table as unknown as { prepare(s: string): { run(...p: unknown[]): unknown } }).prepare('UPDATE item_properties SET value_json = ? WHERE item_id = ? AND property_id = ?').run(JSON.stringify([A]), B, P.rel);
    }
    expect((await cells(who, B)).fan).toEqual({ ok: true, value: 3 });
  });

  it('a filter or a sort over a definition that does not compile is a typed refusal, never a guess or an exception', async () => {
    for (const key of ['c1', 'self', 'r5', 'dep'] as const) {
      let outcome: unknown;
      try { outcome = await run[who]({ filters: [{ conditions: [{ field: 'property', propertyId: P[key], op: 'not-empty' }] }] }); } catch (error) { outcome = error; }
      if (outcome instanceof Error) expect(outcome.name, `${who} ${key}`).toMatch(/Query/);
      else expect((outcome as { rows: unknown[] }).rows, `${who} ${key} must not match anything`).toEqual([]);
    }
  });
});

describe('the two replicas agree on every cell', () => {
  it('agent and Android give the same computed cells for the same hostile rows', async () => {
    for (const item of [A, B]) expect(await cells('android', item)).toEqual(await cells('agent', item));
  });
});

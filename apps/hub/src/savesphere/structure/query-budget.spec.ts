import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openStructureFixture } from './structure-fixture.js';

/**
 * The Hub query budget (32-SS5, Milestone 1011, PD-245, PD-246): over 50,000 items, a filtered and sorted first page of 200 on a MATERIALIZED computed column and on plain stored properties has a p95 target of
 * 1 s (the plan's Hub budget; the spike measured 0.25 ms for the materialized column on its own). The timings are LOGGED for the record; the assertions are deliberately generous (5 s) so a loaded CI machine
 * never flakes while a regression to a full per-row formula evaluation (seconds per page) still fails. The candidate-scan path is timed and logged too: it is capped at 5,000 candidates by design.
 */
const ITEMS = 50_000;
const RUNS = 15;
let fx: ReturnType<typeof openStructureFixture>;
let est: string;
let dbl: string;
let notes: string;
let viewId: string;

const p95 = (samples: number[]): number => [...samples].sort((a, b) => a - b)[Math.min(samples.length - 1, Math.ceil(samples.length * 0.95) - 1)] as number;
const time = (fn: () => unknown): number => { const start = performance.now(); fn(); return performance.now() - start; };

beforeAll(() => {
  fx = openStructureFixture();
  const type = fx.type('Budget');
  est = fx.property(type.id, 'Est', 'number').id;
  notes = fx.property(type.id, 'Notes', 'text').id;
  dbl = fx.property(type.id, 'Dbl', 'formula', { source: `prop("${est}") * 2` }).id;
  const stamp = '2026-01-01T00:00:00.000Z';
  const started = performance.now();
  fx.db.exec('BEGIN');
  const item = fx.db.prepare("INSERT INTO items(id, type, type_id, title, created_at, updated_at) VALUES(?, 'note', ?, ?, ?, ?)");
  const number = fx.db.prepare('INSERT INTO item_properties(item_id, property_id, value_number, revision, updated_at) VALUES(?, ?, ?, 1, ?)');
  const text = fx.db.prepare('INSERT INTO item_properties(item_id, property_id, value_text, revision, updated_at) VALUES(?, ?, ?, 1, ?)');
  for (let i = 0; i < ITEMS; i++) {
    const id = `budget-${String(i).padStart(6, '0')}`;
    item.run(id, type.id, `Item ${(i * 7919) % ITEMS}`, stamp, stamp);
    number.run(id, est, (i * 37) % 1000, stamp);
    if (i % 3 === 0) text.run(id, notes, `note ${i % 100}`, stamp);
  }
  fx.db.exec('COMMIT');
  console.log(`[query-budget] seeded ${ITEMS} items in ${Math.round(performance.now() - started)} ms`);
  viewId = fx.structure.views.create({
    name: 'Budget', kind: 'table', pageSize: 200, visibleProperties: [est],
    query: { filters: [{ conditions: [{ field: 'property', propertyId: dbl, op: 'gt', value: 800 }] }], sorts: [{ by: 'property', propertyId: dbl, dir: 'desc' }] },
  }, fx.owner).id;
}, 600_000);

afterAll(() => fx?.close());

describe('query budget over 50,000 items', { timeout: 600_000 }, () => {
  it('backfills the materialized column in bounded batches, then serves a filtered and sorted first page of 200 from it', () => {
    const scan = time(() => fx.structure.queries.evaluateView(viewId, {}));
    expect(fx.structure.queries.evaluateView(viewId, {}).plan).toBe('candidate-scan');
    const started = performance.now();
    let steps = 0;
    while (!fx.structure.computed.recomputeStep().done) steps += 1;
    const backfill = performance.now() - started;
    expect(fx.db.prepare('SELECT COUNT(*) AS n FROM computed_values').get()).toEqual({ n: ITEMS });
    const samples: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      let page!: ReturnType<typeof fx.structure.queries.evaluateView>;
      samples.push(time(() => { page = fx.structure.queries.evaluateView(viewId, {}); }));
      expect(page.plan).toBe('sql');
      expect(page.rows).toHaveLength(200);
    }
    console.log(`[query-budget] candidate scan first page (5,000 candidates, before the backfill): ${scan.toFixed(0)} ms; backfill ${ITEMS} items in ${backfill.toFixed(0)} ms (${steps} steps); materialized filtered+sorted page of 200: p95 ${p95(samples).toFixed(1)} ms, median ${[...samples].sort((a, b) => a - b)[RUNS >> 1]!.toFixed(1)} ms (target p95 1000 ms)`);
    expect(p95(samples)).toBeLessThan(5000);
  });

  it('serves a filtered and sorted first page of 200 on plain stored properties', () => {
    const samples: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      let page!: ReturnType<typeof fx.structure.queries.evaluate>;
      samples.push(time(() => { page = fx.structure.queries.evaluate({ pageSize: 200, filters: [{ conditions: [{ field: 'property', propertyId: est, op: 'gt', value: 800 }] }], sorts: [{ by: 'property', propertyId: est, dir: 'desc' }, { by: 'title', dir: 'asc' }], visibleProperties: [est, notes] }); }));
      expect(page.plan).toBe('sql');
      expect(page.rows).toHaveLength(200);
    }
    console.log(`[query-budget] plain-property filtered+sorted page of 200: p95 ${p95(samples).toFixed(1)} ms, median ${[...samples].sort((a, b) => a - b)[RUNS >> 1]!.toFixed(1)} ms (target p95 1000 ms)`);
    expect(p95(samples)).toBeLessThan(5000);
  });

  it('keeps maintenance cheap at this size: a property write refreshes one cell and the next page is still the sql plan', () => {
    const id = 'budget-000001';
    const write = time(() => fx.structure.itemProperties.write(id, [{ propertyId: est, value: 999, basedOnRevision: 1 }], fx.owner));
    const page = fx.structure.queries.evaluateView(viewId, {});
    expect(page.plan).toBe('sql');
    expect(page.rows[0]!.item.id).toBeDefined();
    console.log(`[query-budget] one property write with maintenance: ${write.toFixed(1)} ms`);
    expect(write).toBeLessThan(5000);
  });
});

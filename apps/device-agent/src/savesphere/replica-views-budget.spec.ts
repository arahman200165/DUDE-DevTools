import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VIEWS_NOW, createViewsPlan } from '@dude-devtools/savesphere/views-testing';
import type { ViewsPlan } from '@dude-devtools/savesphere/views-testing';
import { makeReplica } from './replica-fixtures.js';
import { seedViewsPlan } from './replica-views-fixtures.js';
import type { SaveSphereReplica } from './replica.js';

/**
 * The replica budget (32-SS5, Milestone 1013, PD-245, PD-246): a 200-row page of a computed filter and sort over a 50,000-item replica. The plan's budget is p95 at most 1 s on the owner's hardware; this spec
 * asserts a generous bound (CI machines are slower and noisier) and logs every timing so a regression is visible. The scan reads at most 5,000 candidates (the PD-246 cap), so the work does not grow with the
 * library; a query narrowed by stored conditions below 5,000 is complete, a wider one is `truncated`.
 */

const ITEMS = 50_000;
const RUNS = 12;
const BOUND_MS = 3_000;

let plan: ViewsPlan;
let replica: SaveSphereReplica;
let close: () => void;

beforeAll(() => {
  const started = performance.now();
  plan = createViewsPlan({ seed: 2026, items: ITEMS });
  const made = makeReplica({ now: () => new Date(VIEWS_NOW) });
  replica = made.replica;
  close = made.close;
  seedViewsPlan(replica.db, plan);
  console.log(`[budget] seeded ${ITEMS} items, ${plan.values.length} property values in ${Math.round(performance.now() - started)} ms`);
}, 300_000);
afterAll(() => close?.());

const cond = (propertyId: string, op: string, extra: Record<string, unknown> = {}) => ({ field: 'property', propertyId, op, ...extra });
const and = (...conditions: unknown[]) => ({ mode: 'and', conditions });

function measure(name: string, query: Record<string, unknown>): { p50: number; p95: number; result: ReturnType<SaveSphereReplica['evaluateQuery']> } {
  let result = replica.evaluateQuery(query); // warm: prepares the statements and the compiled schema
  const times: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now();
    result = replica.evaluateQuery(query);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const p50 = times[Math.floor(times.length / 2)] as number;
  const p95 = times[Math.min(times.length - 1, Math.ceil(times.length * 0.95) - 1)] as number;
  console.log(`[budget] ${name}: plan=${result.plan} rows=${result.rows.length} truncated=${result.truncated} p50=${p50.toFixed(1)} ms p95=${p95.toFixed(1)} ms max=${(times[times.length - 1] as number).toFixed(1)} ms`);
  return { p50, p95, result };
}

describe(`a 200-row page over ${ITEMS} items`, () => {
  it('computed filter and sort: the scan reads the 5,000-candidate cap and stays inside the bound', () => {
    const P = plan.prop;
    const { p95, result } = measure('formula filter + sort', { filters: [and(cond(P.dbl, 'gt', { value: 20 }))], sorts: [{ by: 'property', propertyId: P.dbl, dir: 'desc' }], visibleProperties: [P.dbl, P.total], pageSize: 200 });
    expect(result.plan).toBe('candidate-scan');
    expect(result.rows).toHaveLength(200);
    expect(result.truncated).toBe(true);
    expect(result.nextCursor).not.toBeNull();
    expect(p95).toBeLessThan(BOUND_MS);
  });

  it('computed rollup filter and sort', () => {
    const P = plan.prop;
    const { p95, result } = measure('rollup filter + sort', { filters: [and(cond(P.total, 'gt', { value: 10 }))], sorts: [{ by: 'property', propertyId: P.total, dir: 'desc' }, { by: 'title', dir: 'asc' }], pageSize: 200 });
    expect(result.plan).toBe('candidate-scan');
    expect(result.rows).toHaveLength(200);
    expect(p95).toBeLessThan(BOUND_MS);
  });

  it('a volatile today() filter and sort', () => {
    const P = plan.prop;
    const { p95, result } = measure('volatile today() filter + sort', { filters: [and(cond(P.soon, 'between', { from: -30, to: 30 }))], sorts: [{ by: 'property', propertyId: P.soon, dir: 'asc' }], visibleProperties: [P.soon], pageSize: 200 });
    expect(result.plan).toBe('candidate-scan');
    expect(result.volatile).toBe(true);
    expect(result.rows).toHaveLength(200);
    expect(p95).toBeLessThan(BOUND_MS);
  });

  it('a computed filter narrowed by stored conditions below the cap is complete (not truncated)', () => {
    const P = plan.prop;
    const { p95, result } = measure('narrowed formula filter + sort', {
      filters: [and(cond(P.status, 'is', { value: 'cancelled' }), cond(P.done, 'is', { value: true }), cond(P.big, 'is', { value: true }))], sorts: [{ by: 'property', propertyId: P.dbl, dir: 'asc' }], pageSize: 200,
    });
    expect(result.plan).toBe('candidate-scan');
    expect(result.truncated).toBe(false);
    expect(result.rows.length).toBeGreaterThan(0);
    expect(p95).toBeLessThan(BOUND_MS);
  });

  it('stored filter and sort stay one statement', () => {
    const P = plan.prop;
    const { p95, result } = measure('stored filter + sort (sql plan)', { filters: [and(cond(P.status, 'is', { value: 'todo' }))], sorts: [{ by: 'property', propertyId: P.estimate, dir: 'desc' }], pageSize: 200 });
    expect(result.plan).toBe('sql');
    expect(result.rows).toHaveLength(200);
    expect(p95).toBeLessThan(BOUND_MS);
  });
});

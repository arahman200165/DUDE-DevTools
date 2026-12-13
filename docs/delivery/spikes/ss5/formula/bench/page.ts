// Runs in Chromium. Same engine, same deterministic dataset, same page cases as bench/run-node.ts (memory source only: the WebView host holds property values in memory).
import { Evaluator, MemorySource } from '../src/index.ts';
import type { Memo } from '../src/index.ts';
import { NOW, buildDataset, compile, pageCases, pct, r3 } from './common.ts';

declare global { interface Window { __bench: unknown } }

const summ = (xs: number[]): Record<string, number> => ({ n: xs.length, p50: r3(pct(xs, 50)), p95: r3(pct(xs, 95)), min: r3(Math.min(...xs)), max: r3(Math.max(...xs)) });
function time(fn: () => unknown, runs: number, warmup: number): number[] {
  for (let i = 0; i < warmup; i++) fn();
  const out: number[] = [];
  for (let i = 0; i < runs; i++) { const t = performance.now(); fn(); out.push(performance.now() - t); }
  return out;
}

let ds: ReturnType<typeof buildDataset>;
let mem: MemorySource;
let ev: Evaluator;
let schema: NonNullable<ReturnType<typeof compile> & { ok: true }>['schema'];

window.__bench = {
  init(): unknown {
    const t0 = performance.now();
    ds = buildDataset();
    const t1 = performance.now();
    // round-trip through JSON so the objects have the shape of deserialised replica rows, as in the Node benchmark
    const rows = JSON.parse(JSON.stringify(ds.items)) as typeof ds.items;
    mem = new MemorySource(rows);
    const c = compile();
    if (!c.ok) throw new Error('schema');
    schema = c.schema;
    ev = new Evaluator(schema);
    return { ua: navigator.userAgent, cores: navigator.hardwareConcurrency, buildDatasetMs: r3(t1 - t0), indexMs: r3(performance.now() - t1), itemsChars: JSON.stringify(ds.items).length, heapMiB: (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory ? r3((performance as unknown as { memory: { usedJSHeapSize: number } }).memory.usedJSHeapSize / 2 ** 20) : null };
  },
  pages(runs: number, warmup: number): unknown[] {
    const rows: unknown[] = [];
    for (const pc of pageCases(ds)) {
      for (const memoMode of ['per-item', 'page-shared'] as const) {
        let errs = 0;
        const f = (): void => {
          errs = 0;
          const memo: Memo | undefined = memoMode === 'page-shared' ? new Map() : undefined;
          for (const id of pc.ids) for (const col of pc.columns) { const r = ev.evaluate(mem, schema.get(pc.type, col)!, id, memo ? { now: NOW, memo } : { now: NOW }); if (!r.ok) errs++; }
        };
        const xs = time(f, runs, warmup);
        rows.push({ case: pc.name, memo: memoMode, rows: pc.ids.length, columns: pc.columns.join('+'), ms: summ(xs), errorCells: errs });
      }
    }
    return rows;
  },
  scan(runs: number, warmup: number): unknown[] {
    const rows: unknown[] = [];
    for (const [name, types] of [['all-50000 rank', ['task', 'project', 'person', 'note']], ['task rank (40000)', ['task']]] as Array<[string, string[]]>) {
      for (const shared of [false, true]) {
        const f = (): { err: number; kept: number } => {
          const memo: Memo | undefined = shared ? new Map() : undefined;
          const vals: Array<[string, number]> = [];
          let err = 0;
          for (const it of mem.items.values()) {
            if (!types.includes(it.type)) continue;
            const r = ev.evaluate(mem, schema.get(it.type, 'rank')!, it.id, memo ? { now: NOW, memo } : { now: NOW });
            if (!r.ok) err++; else if (typeof r.value === 'number') vals.push([it.id, r.value]);
          }
          const kept = vals.filter((v) => v[1] > 20);
          kept.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
          kept.slice(0, 200);
          return { err, kept: kept.length };
        };
        const t0 = performance.now(); const first = f(); const firstMs = performance.now() - t0;
        const n = firstMs > 4000 ? Math.min(runs, 10) : runs;
        const xs = time(f, n, firstMs > 4000 ? 1 : warmup);
        rows.push({ case: name, source: 'memory', memo: shared ? 'scan-shared' : 'per-item', ms: summ(xs), errors: first.err, matchesAbove20: first.kept, firstRunMs: r3(firstMs) });
      }
    }
    return rows;
  },
};

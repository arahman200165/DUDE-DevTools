// node bench/run-node.ts [--section compile,page,scan,mat] [--runs 30] [--warmup 5] [--out out/node-results.json]
// Run under the machine-wide bench lock. Needs out/ss5.sqlite and out/dataset.json from `node bench/prepare.ts`.
import { copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { Evaluator, MemorySource } from '../src/index.ts';
import type { ItemRec, Memo, CProp, DataSource } from '../src/index.ts';
import { compileSchema } from '../src/compile.ts';
import { NOW, SCHEMA_DEFS, buildDataset, compile, pageCases, pct, r3 } from './common.ts';
import { SqliteSource, openDb } from './sqlite-source.ts';

const args = process.argv.slice(2);
const flag = (n: string, d: string): string => { const i = args.indexOf(n); return i >= 0 ? args[i + 1]! : d; };
const sections = flag('--section', 'compile,verify,page,scan,mat').split(',');
const RUNS = Number(flag('--runs', '30'));
const WARMUP = Number(flag('--warmup', '5'));
const outFile = flag('--out', 'out/node-results.json');
const path = (rel: string): string => new URL('../' + rel, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

const items = JSON.parse(readFileSync(path('out/dataset.json'), 'utf8')) as ItemRec[];
const ds = buildDataset(); // same seed: used only for the case selection helpers
const c = compile();
if (!c.ok) throw new Error('schema');
const schema = c.schema;
const ev = new Evaluator(schema);
const mem = new MemorySource(items);
const typeOf = new Map<string, string>(items.map((i) => [i.id, i.type]));
const cp = (t: string, n: string): CProp => schema.get(t, n)!;

const result: Record<string, unknown> = {
  when: new Date().toISOString(),
  host: { node: process.version, platform: `${process.platform} ${os.release()}`, cpu: os.cpus()[0]!.model, logicalCores: os.cpus().length, totalMemGiB: r3(os.totalmem() / 2 ** 30), loadAvg1m: os.loadavg()[0] },
  params: { runs: RUNS, warmup: WARMUP, now: new Date(NOW).toISOString() },
  dataset: ds.stats,
  rssAfterLoadMiB: r3(process.memoryUsage().rss / 2 ** 20),
};

function time(fn: () => unknown, runs: number, warmup: number): number[] {
  for (let i = 0; i < warmup; i++) fn();
  const out: number[] = [];
  for (let i = 0; i < runs; i++) { const t = performance.now(); fn(); out.push(performance.now() - t); }
  return out;
}
const summ = (xs: number[]): Record<string, number> => ({ n: xs.length, p50: r3(pct(xs, 50)), p95: r3(pct(xs, 95)), min: r3(Math.min(...xs)), max: r3(Math.max(...xs)) });

// ---------------------------------------------------------------------------------------------------------------------
if (sections.includes('compile')) {
  const xs = time(() => compileSchema(SCHEMA_DEFS), 200, 20);
  result.compile = { what: 'parse + type-check + validate the 4-type schema (5 formulas, 6 rollups; formulas up to ~110 chars)', ms: summ(xs) };
  console.log('compile', JSON.stringify(summ(xs)));
}

// ---------------------------------------------------------------------------------------------------------------------
if (sections.includes('verify')) {
  // Data sources and memo modes must give identical values, error codes and step counts. memory vs sqlite-pushdown: every item and every computed
  // property; sqlite point reads (slow) on every 10th sampled item. Sampling: every STRIDE-th item (--stride, default 10).
  const db = openDb(path('out/ss5.sqlite'), { readOnly: true });
  const push = new SqliteSource(db, true);
  const point = new SqliteSource(db);
  const STRIDE = Number(flag('--stride', '10'));
  const sharedMem: Memo = new Map(), sharedPush: Memo = new Map();
  let compared = 0, mismatches = 0, comparedPoint = 0, mismatchesPoint = 0;
  const firstMismatch: string[] = [];
  const cols: Record<string, string[]> = { task: ['rank', 'urgency', 'projBudget', 'projPct'], project: ['total', 'pct', 'latest', 'rank'], person: ['load', 'rank'], note: ['rank'] };
  const sig = (s: DataSource, t: string, col: string, id: string, memo?: Memo): string => { const o = memo ? { now: NOW, memo } : { now: NOW }; return JSON.stringify([ev.evaluate(s, cp(t, col), id, o), ev.stepsOf(s, cp(t, col), id, o)]); };
  let k = 0;
  for (const it of items) {
    k++;
    if (k % STRIDE !== 0) continue;
    for (const col of cols[it.type]!) {
      const a = sig(mem, it.type, col, it.id);
      const b = sig(push, it.type, col, it.id);
      const c1 = sig(mem, it.type, col, it.id, sharedMem); // shared memo: same value and same step count as a fresh evaluation
      const c2 = sig(push, it.type, col, it.id, sharedPush);
      compared++;
      if (a !== b || a !== c1 || a !== c2) { mismatches++; if (firstMismatch.length < 3) firstMismatch.push(`${it.type}.${col} ${it.id}: ${a} | ${b} | ${c1} | ${c2}`); }
      if (k % (STRIDE * 10) === 0) { comparedPoint++; if (sig(point, it.type, col, it.id) !== a) mismatchesPoint++; }
    }
  }
  result.verify = { comparedCells: compared, mismatches, comparedPointReadCells: comparedPoint, mismatchesPointRead: mismatchesPoint, firstMismatch };
  console.log('verify', JSON.stringify(result.verify));
  db.close();
}

// ---------------------------------------------------------------------------------------------------------------------
type Src = { name: string; src: DataSource & { reads?: number } };
const srcs = (db: ReturnType<typeof openDb>): Src[] => [{ name: 'memory', src: mem }, { name: 'sqlite-point-reads', src: new SqliteSource(db) }, { name: 'sqlite-rollup-pushdown', src: new SqliteSource(db, true) }];

if (sections.includes('page')) {
  const db = openDb(path('out/ss5.sqlite'), { readOnly: true });
  const rows: unknown[] = [];
  for (const pc of pageCases(ds)) {
    for (const s of srcs(db)) {
      for (const memoMode of ['per-item', 'page-shared'] as const) {
        const run = (): { err: number } => {
          let err = 0;
          const memo: Memo | undefined = memoMode === 'page-shared' ? new Map() : undefined;
          for (const id of pc.ids) for (const col of pc.columns) {
            const r = ev.evaluate(s.src, cp(pc.type, col), id, memo ? { now: NOW, memo } : { now: NOW });
            if (!r.ok) err++;
          }
          return { err };
        };
        // untimed pass: steps and errors
        let steps = 0; let errs = 0; let maxSteps = 0;
        { const memo: Memo | undefined = memoMode === 'page-shared' ? new Map() : undefined;
          for (const id of pc.ids) for (const col of pc.columns) { const o = memo ? { now: NOW, memo } : { now: NOW }; const st = ev.stepsOf(s.src, cp(pc.type, col), id, o); steps += st; maxSteps = Math.max(maxSteps, st); if (!ev.evaluate(s.src, cp(pc.type, col), id, o).ok) errs++; } }
        const xs = time(run, RUNS, WARMUP);
        const row = { case: pc.name, source: s.name, memo: memoMode, rows: pc.ids.length, columns: pc.columns.join('+'), ms: summ(xs), stepsTotal: steps, maxStepsOneCell: maxSteps, errorCells: errs };
        rows.push(row);
        console.log(JSON.stringify(row));
      }
    }
  }
  result.page = rows;
  db.close();
}

// ---------------------------------------------------------------------------------------------------------------------
function scan(src: DataSource, types: string[], column: string, shared: boolean, threshold: number | null): { ok: number; err: number; errByCode: Record<string, number>; kept: number; top: string[]; median: number } {
  const memo: Memo | undefined = shared ? new Map() : undefined;
  const vals: Array<[string, number | null]> = [];
  let ok = 0, err = 0;
  const errByCode: Record<string, number> = {};
  for (const it of items) {
    if (!types.includes(it.type)) continue;
    const r = ev.evaluate(src, cp(it.type, column), it.id, memo ? { now: NOW, memo } : { now: NOW });
    if (r.ok) { ok++; vals.push([it.id, r.value as number | null]); } else { err++; errByCode[r.error.code] = (errByCode[r.error.code] ?? 0) + 1; }
  }
  const nums = vals.filter((v): v is [string, number] => v[1] !== null);
  const sortedAll = nums.map((v) => v[1]).sort((a, b) => a - b);
  const median = sortedAll.length ? sortedAll[sortedAll.length >> 1]! : 0;
  const kept = threshold === null ? nums : nums.filter((v) => v[1] > threshold);
  kept.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  return { ok, err, errByCode, kept: kept.length, top: kept.slice(0, 200).map((k) => k[0]), median };
}

if (sections.includes('scan')) {
  const db = openDb(path('out/ss5.sqlite'), { readOnly: true });
  const rows: unknown[] = [];
  const specs: Array<{ name: string; types: string[]; column: string }> = [
    { name: 'all-50000 rank (formulas + rollups + rollup-of-rollup)', types: ['task', 'project', 'person', 'note'], column: 'rank' },
    { name: 'task rank (40000, stored-only formula)', types: ['task'], column: 'rank' },
    { name: 'project rank (2000, formula over a rollup)', types: ['project'], column: 'rank' },
    { name: 'person rank (3000, formula over a rollup of a rollup)', types: ['person'], column: 'rank' },
    { name: 'task urgency (40000, uses today(); not materialisable)', types: ['task'], column: 'urgency' },
  ];
  for (const sp of specs) {
    const probe = scan(mem, sp.types, sp.column, false, null);
    const threshold = probe.median;
    for (const s of srcs(db)) {
      // point reads over the person and all-item scans take minutes per run (rollup of rollup at 10,000 steps); the pushdown source stands for the Hub there
      if (s.name === 'sqlite-point-reads' && (sp.types.includes('person'))) continue;
      for (const shared of [false, true]) {
        const f = (): unknown => scan(s.src, sp.types, sp.column, shared, threshold);
        const t0 = performance.now(); f(); const first = performance.now() - t0;
        // runs: the full count unless one run is slow; the first run doubles as the warm-up and is not in the percentiles of a slow case
        const runs = first > 30000 ? 1 : first > 4000 ? 3 : RUNS;
        const xs = first > 30000 ? [first] : time(f, runs, first > 4000 ? 0 : WARMUP);
        const o = scan(s.src, sp.types, sp.column, shared, threshold);
        const row = { case: sp.name, source: s.name, memo: shared ? 'scan-shared' : 'per-item', ms: summ(xs), ok: o.ok, errors: o.err, errByCode: o.errByCode, matches: o.kept, threshold, firstRunMs: r3(first) };
        rows.push(row);
        console.log(JSON.stringify(row));
      }
    }
  }
  result.scan = rows;
  db.close();
}

// ---------------------------------------------------------------------------------------------------------------------
if (sections.includes('mat')) {
  const copy = path('out/ss5-mat.sqlite');
  for (const s of ['', '-wal', '-shm']) rmSync(copy + s, { force: true });
  copyFileSync(path('out/ss5.sqlite'), copy);
  const db = openDb(copy);
  const src = new SqliteSource(db);
  const upd = db.prepare('UPDATE items SET rank_mat = ? WHERE id = ?');
  const mat: Record<string, unknown> = {};

  // C1: backfill all 50,000 (compute over SQLite with a scan-shared memo, then write in one transaction)
  const backfill = (source: DataSource, write: boolean): { computeMs: number; writeMs: number; errors: number } => {
    const memo: Memo = new Map();
    const out: Array<[number | null, string]> = [];
    let errors = 0;
    const t0 = performance.now();
    for (const it of items) { const r = ev.evaluate(source, cp(it.type, 'rank'), it.id, { now: NOW, memo }); if (r.ok) out.push([r.value as number | null, it.id]); else { errors++; out.push([null, it.id]); } }
    const t1 = performance.now();
    if (write) { db.exec('BEGIN'); for (const [v, id] of out) upd.run(v, id); db.exec('COMMIT'); }
    return { computeMs: t1 - t0, writeMs: performance.now() - t1, errors };
  };
  const bfRuns = 10;
  const compMem: number[] = [], compSql: number[] = [], writeMs: number[] = [];
  let errs = 0;
  backfill(src, true);
  for (let i = 0; i < bfRuns; i++) { const a = backfill(mem, false); compMem.push(a.computeMs); const b = backfill(src, true); compSql.push(b.computeMs); writeMs.push(b.writeMs); errs = b.errors; }
  mat.backfill = { runs: bfRuns, computeMemoryMs: summ(compMem), computeSqliteMs: summ(compSql), writeSqliteMs: summ(writeMs), errorsStored_as_NULL: errs };
  console.log('backfill', JSON.stringify(mat.backfill));

  // index build and query
  const ti = performance.now(); db.exec('CREATE INDEX items_rank ON items (rank_mat)'); mat.indexBuildMs = r3(performance.now() - ti);
  const thr = Number((db.prepare('SELECT rank_mat AS m FROM items WHERE rank_mat IS NOT NULL ORDER BY rank_mat LIMIT 1 OFFSET (SELECT COUNT(*)/2 FROM items WHERE rank_mat IS NOT NULL)').get() as { m: number }).m);
  const q1 = db.prepare('SELECT id, rank_mat FROM items WHERE rank_mat > ? ORDER BY rank_mat DESC, id LIMIT 200');
  const q2 = db.prepare('SELECT id, rank_mat FROM items WHERE rank_mat > ? ORDER BY rank_mat DESC, id LIMIT 200 OFFSET 20000');
  const q3 = db.prepare('SELECT COUNT(*) AS n FROM items WHERE rank_mat > ?');
  const qt = db.prepare("SELECT id, rank_mat FROM items WHERE type = 'task' AND rank_mat > ? ORDER BY rank_mat DESC, id LIMIT 200");
  mat.threshold = thr;
  mat.query = {
    firstPage200: summ(time(() => q1.all(thr), RUNS, WARMUP)),
    page100_offset20000: summ(time(() => q2.all(thr), RUNS, WARMUP)),
    countMatches: summ(time(() => q3.get(thr), RUNS, WARMUP)),
    firstPage200_taskOnly: summ(time(() => qt.all(thr), RUNS, WARMUP)),
    matches: (q3.get(thr) as { n: number }).n,
  };
  console.log('query', JSON.stringify(mat.query));

  // C3 incremental maintenance on one task edit (estimate): write + recompute task.rank, project.rank, every person.rank that has the project
  const edit = db.prepare("UPDATE item_properties SET v_num = ? WHERE item_id = ? AND prop = 'estimate'");
  const persons = db.prepare("SELECT src FROM links WHERE dst = ? AND prop = 'projects'");
  const projOf = db.prepare("SELECT dst FROM links WHERE src = ? AND prop = 'project'");
  let seed = 4242; const rnd = (): number => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const onEdit = (taskId: string): { touched: number } => {
    const memo: Memo = new Map();
    edit.run(Math.floor(rnd() * 80) / 2, taskId);
    db.exec('BEGIN');
    const proj = (projOf.get(taskId) as { dst: string }).dst;
    const aff: Array<[string, string]> = [['task', taskId], ['project', proj]];
    for (const p of persons.all(proj) as Array<{ src: string }>) aff.push(['person', p.src]);
    for (const [t, id] of aff) { const r = ev.evaluate(src, cp(t, 'rank'), id, { now: NOW, memo }); upd.run(r.ok ? (r.value as number | null) : null, id); }
    db.exec('COMMIT');
    return { touched: aff.length };
  };
  const tasks = items.filter((i) => i.type === 'task');
  const typical = Array.from({ length: 60 }, () => tasks[Math.floor(rnd() * tasks.length)]!.id);
  const bigProj = ds.projectsBySize[0]!;
  const worst = tasks.filter((t) => t.r.project![0] === bigProj).slice(0, 60).map((t) => t.id);
  const meas = (ids: string[]): { ms: Record<string, number>; touchedP50: number; touchedMax: number } => {
    for (const id of ids.slice(0, 5)) onEdit(id);
    const ms: number[] = []; const touched: number[] = [];
    for (const id of ids.slice(5)) { const t = performance.now(); const o = onEdit(id); ms.push(performance.now() - t); touched.push(o.touched); }
    return { ms: summ(ms), touchedP50: pct(touched, 50), touchedMax: Math.max(...touched) };
  };
  mat.editMaintenance = { typicalRandomTask: meas(typical), taskInLargestProject: meas(worst) };
  const personsOfBig = (persons.all(bigProj) as unknown[]).length;
  (mat.editMaintenance as Record<string, unknown>).personsHoldingLargestProject = personsOfBig;
  console.log('edit', JSON.stringify(mat.editMaintenance));
  // an edit that nothing computed depends on is a plain write
  const plain = db.prepare("UPDATE item_properties SET v_txt = ? WHERE item_id = ? AND prop = 'title'");
  mat.plainWrite = summ(time(() => plain.run('x' + rnd(), typical[Math.floor(rnd() * typical.length)]!), RUNS, WARMUP));

  // C4 daily refresh of a today()-based value over 40,000 tasks
  const refresh = (): void => {
    const memo: Memo = new Map(); const out: Array<[number | null, string]> = [];
    for (const it of tasks) { const r = ev.evaluate(src, cp('task', 'urgency'), it.id, { now: NOW, memo }); out.push([r.ok ? (r.value as number | null) : null, it.id]); }
    db.exec('BEGIN'); for (const [v, id] of out) upd.run(v, id); db.exec('COMMIT');
  };
  mat.dailyRefreshUrgency40000 = summ(time(refresh, 10, 1));
  console.log('refresh', JSON.stringify(mat.dailyRefreshUrgency40000));
  db.close();
  for (const s of ['', '-wal', '-shm']) rmSync(copy + s, { force: true });
  result.mat = mat;
}

result.rssEndMiB = r3(process.memoryUsage().rss / 2 ** 20);
writeFileSync(path(outFile), JSON.stringify(result, null, 2));
console.log('wrote', outFile);

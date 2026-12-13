import { Evaluator, MemorySource } from '../src/index.ts';
import { NOW, buildDataset, compile, pageCases } from './common.ts';
let t = performance.now();
const ds = buildDataset();
console.log('build', (performance.now() - t).toFixed(0), 'ms', JSON.stringify(ds.stats));
const c = compile(); if (!c.ok) { console.log(c.errors); process.exit(1); }
const src = new MemorySource(ds.items);
const ev = new Evaluator(c.schema);
for (const pc of pageCases(ds)) {
  t = performance.now(); let errs = 0; let steps = 0;
  for (const id of pc.ids) for (const col of pc.columns) { const cp = c.schema.get(pc.type, col)!; const r = ev.evaluate(src, cp, id, { now: NOW }); if (!r.ok) errs++; steps += ev.stepsOf(src, cp, id, { now: NOW }); }
  console.log(pc.name, (performance.now() - t).toFixed(1), 'ms (incl. steps recount) errors', errs, 'steps', steps);
}

// node bench/prepare.ts : builds out/ss5.sqlite (50,000 items), out/dataset.json and out/data.js (for the Chromium page). Not timing-sensitive.
import { mkdirSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { buildDataset } from './common.ts';
import { DDL, openDb } from './sqlite-source.ts';

const out = new URL('../out/', import.meta.url);
mkdirSync(out, { recursive: true });
const file = new URL('../out/ss5.sqlite', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
for (const s of ['', '-wal', '-shm']) rmSync(file + s, { force: true });
const t0 = performance.now();
const ds = buildDataset();
const t1 = performance.now();
const db = openDb(file);
db.exec(DDL);
const kinds = new Map<string, Map<string, string>>();
const { SCHEMA_DEFS } = await import('./common.ts');
for (const t of SCHEMA_DEFS) kinds.set(t.id, new Map(t.props.map((p) => [p.name, p.kind])));
const insItem = db.prepare('INSERT INTO items (id, type) VALUES (?, ?)');
const insProp = db.prepare('INSERT INTO item_properties (item_id, prop, v_num, v_txt, v_json) VALUES (?, ?, ?, ?, ?)');
const insLink = db.prepare('INSERT INTO links (src, prop, dst) VALUES (?, ?, ?)');
db.exec('BEGIN');
let props = 0, links = 0;
for (const it of ds.items) {
  insItem.run(it.id, it.type);
  for (const [name, v] of Object.entries(it.v)) {
    if (v === null || v === undefined) continue;
    const kind = kinds.get(it.type)!.get(name)!;
    if (kind === 'number') insProp.run(it.id, name, v as number, null, null);
    else if (kind === 'checkbox') insProp.run(it.id, name, v ? 1 : 0, null, null);
    else if (kind === 'multi-select') insProp.run(it.id, name, null, null, JSON.stringify(v));
    else insProp.run(it.id, name, null, v as string, null);
    props++;
  }
  for (const [name, dsts] of Object.entries(it.r)) for (const d of dsts) { insLink.run(it.id, name, d); links++; }
}
db.exec('COMMIT');
db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
db.close();
const t2 = performance.now();
writeFileSync(new URL('../out/dataset.json', import.meta.url), JSON.stringify(ds.items));
writeFileSync(new URL('../out/data.js', import.meta.url), 'window.__ITEMS__ = ' + JSON.stringify(ds.items) + ';\n');
console.log(JSON.stringify({ generateMs: Math.round(t1 - t0), sqliteLoadMs: Math.round(t2 - t1), itemProperties: props, linkRows: links, sqliteBytes: statSync(file).size, datasetJsonBytes: statSync(new URL('../out/dataset.json', import.meta.url)).size, stats: ds.stats }, null, 1));

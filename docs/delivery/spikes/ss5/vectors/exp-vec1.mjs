// Raw node:sqlite experiments on a vec0 table (the Hub's binding is node:sqlite; the pinned vec0.dll is the repository's own build/vendor copy, verified by hash first).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';

const DLL = path.resolve(import.meta.dirname, '../../../../../build/vendor/sqlite-vec/vec0.dll');
const PIN = 'fcf98662a7ad9dce394b96a88f91032047823831b951c76636787c312a6476e6';
if (createHash('sha256').update(readFileSync(DLL)).digest('hex') !== PIN) throw new Error('vec0.dll hash mismatch');
const tmp = path.join(import.meta.dirname, '.tmp'); const f = (n) => path.join(tmp, n);
for (const n of ['src.db', 'copy-ext.db', 'copy-noext.db', 'copy2.db']) for (const s of ['', '-wal', '-shm']) rmSync(f(n) + s, { force: true });
const q = (s) => `'${s.replace(/'/g, "''")}'`;
const log = (label, fn) => { try { const r = fn(); console.log(`OK   ${label}`, r === undefined ? '' : JSON.stringify(r)); return { ok: true, r }; } catch (e) { console.log(`FAIL ${label}: ${e.message}`); return { ok: false, e: e.message }; } };
const open = (file, ext) => { const d = new DatabaseSync(file, { allowExtension: ext }); if (ext) { d.loadExtension(DLL); d.enableLoadExtension(false); } return d; };
const vec = (arr) => new Uint8Array(new Float32Array(arr).buffer);

// source: savesphere.db-shaped (an FTS5 external-content index, a plain table, a vec0 table), WAL, extension loaded
const src = new DatabaseSync(f('src.db'), { allowExtension: true }); src.exec('PRAGMA journal_mode=WAL'); src.loadExtension(DLL); src.enableLoadExtension(false);
console.log('vec_version', src.prepare('SELECT vec_version() v').get().v);
src.exec(`CREATE TABLE items(id TEXT PRIMARY KEY, title TEXT); CREATE TABLE doc_blocks(rowid INTEGER PRIMARY KEY, item_id TEXT, text TEXT);
CREATE VIRTUAL TABLE doc_blocks_fts USING fts5(text, content='doc_blocks', content_rowid='rowid', tokenize='porter');
CREATE VIRTUAL TABLE block_vec USING vec0(embedding float[8]);
CREATE VIRTUAL TABLE block_vec8 USING vec0(embedding int8[8]);
CREATE VIRTUAL TABLE block_vec_part USING vec0(item_id text partition key, +block_id text, embedding float[8]);`);
const ins = src.prepare('INSERT INTO block_vec(rowid, embedding) VALUES (?, ?)');
const ins8 = src.prepare('INSERT INTO block_vec8(rowid, embedding) VALUES (?, vec_int8(?))');
for (let i = 1; i <= 100; i++) { const v = Array.from({ length: 8 }, (_, k) => Math.sin(i * (k + 1))); ins.run(BigInt(i * 1000), vec(v)); ins8.run(BigInt(i * 1000), new Uint8Array(new Int8Array(v.map((x) => Math.round(x * 100))).buffer)); src.prepare('INSERT INTO block_vec_part(rowid,item_id,block_id,embedding) VALUES (?,?,?,?)').run(BigInt(i), `item${i % 5}`, `b${i}`, vec(v)); }
src.exec("INSERT INTO items VALUES('a','A'); INSERT INTO doc_blocks(rowid,item_id,text) VALUES (1,'a','herons nesting'); INSERT INTO doc_blocks_fts(doc_blocks_fts) VALUES('rebuild')");
console.log('src tables', src.prepare("SELECT name, type, rootpage FROM sqlite_master WHERE name LIKE 'block_vec%' ORDER BY name").all().map((r) => `${r.name}:${r.type}:${r.rootpage}`).join(' '));

console.log('\n--- A1. VACUUM INTO from a connection WITH the extension');
log('VACUUM INTO copy-ext', () => src.exec(`VACUUM INTO ${q(f('copy-ext.db'))}`));
console.log('size src/copy', statSync(f('src.db')).size, statSync(f('copy-ext.db')).size);
const withExt = open(f('copy-ext.db'), true);
log('copy: count block_vec', () => withExt.prepare('SELECT COUNT(*) n FROM block_vec').get());
log('copy: rowids preserved (min,max)', () => withExt.prepare('SELECT MIN(rowid) lo, MAX(rowid) hi FROM block_vec').get());
log('copy: knn k=3 identical to source', () => { const qv = vec(Array.from({ length: 8 }, (_, k) => Math.sin(7 * (k + 1)))); const a = src.prepare('SELECT rowid, distance FROM block_vec WHERE embedding MATCH ? AND k = 3').all(qv); const b = withExt.prepare('SELECT rowid, distance FROM block_vec WHERE embedding MATCH ? AND k = 3').all(qv); return { same: JSON.stringify(a) === JSON.stringify(b), a }; });
log('copy: int8 table knn', () => withExt.prepare('SELECT COUNT(*) n FROM block_vec8').get());
log('copy: partitioned table rows', () => withExt.prepare('SELECT COUNT(*) n FROM block_vec_part').get());
log('copy: shadow tables present', () => withExt.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'block_vec%' ORDER BY name").all().map((r) => r.name));
withExt.close();

console.log('\n--- A2. the copy opened WITHOUT the extension (what the backup scrub and a restore on a Hub with no vec0 do)');
const noExt = new DatabaseSync(f('copy-ext.db'));
log('open + quick_check', () => noExt.prepare('PRAGMA quick_check').all());
log('integrity_check', () => noExt.prepare('PRAGMA integrity_check').all());
log('read plain table (items)', () => noExt.prepare('SELECT COUNT(*) n FROM items').get());
log('read FTS5 table', () => noExt.prepare("SELECT COUNT(*) n FROM doc_blocks_fts WHERE doc_blocks_fts MATCH 'heron'").get());
log('read vec0 table', () => noExt.prepare('SELECT COUNT(*) n FROM block_vec').get());
log('DELETE FROM block_vec (the scrub idiom)', () => noExt.exec('DELETE FROM block_vec'));
log('DROP TABLE block_vec (virtual table, module missing)', () => noExt.exec('DROP TABLE block_vec'));
log('DELETE FROM shadow block_vec_chunks', () => noExt.exec('DELETE FROM block_vec_chunks'));
log('FTS5 delete-all (clearSearchIndex idiom)', () => noExt.exec("INSERT INTO doc_blocks_fts(doc_blocks_fts) VALUES('delete-all')"));
log('VACUUM INTO from a connection with a vec0 table and NO module', () => noExt.exec(`VACUUM INTO ${q(f('copy-noext.db'))}`));
log('plain VACUUM (no module)', () => noExt.exec('VACUUM'));
noExt.close();
if (existsSync(f('copy-noext.db'))) {
  const c = new DatabaseSync(f('copy-noext.db'));
  log('noext copy: tables', () => c.prepare("SELECT name,type,rootpage FROM sqlite_master WHERE name LIKE 'block_vec%' ORDER BY name").all().map((r) => `${r.name}:${r.type}:${r.rootpage}`));
  log('noext copy: shadow row counts', () => ({ chunks: c.prepare('SELECT COUNT(*) n FROM block_vec_chunks').get().n, rowids: c.prepare('SELECT COUNT(*) n FROM block_vec_rowids').get().n, vc: c.prepare('SELECT COUNT(*) n FROM block_vec_vector_chunks00').get().n }));
  c.close();
}

console.log('\n--- A3. dropping the vec0 tables from a copy: with and without the module');
{
  const w = new DatabaseSync(f('copy-ext.db'));
  log('no module: PRAGMA writable_schema + DELETE FROM sqlite_master', () => { w.exec('PRAGMA writable_schema = ON'); w.exec("DELETE FROM sqlite_master WHERE name LIKE 'block_vec%'"); });
  w.close();
}
{
  const w = open(f('copy-ext.db'), true);
  log('module loaded: DROP TABLE x3 then VACUUM INTO', () => { for (const t of ['block_vec', 'block_vec8', 'block_vec_part']) w.exec('DROP TABLE ' + t); w.exec('VACUUM INTO ' + q(f('copy2.db'))); });
  w.close();
  if (existsSync(f('copy2.db'))) { const c = new DatabaseSync(f('copy2.db')); log('copy2: integrity, leftover vec objects, file size', () => ({ ic: c.prepare('PRAGMA integrity_check').all(), left: c.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name LIKE 'block_vec%'").get().n, size: statSync(f('copy2.db')).size, fts: c.prepare("SELECT COUNT(*) n FROM doc_blocks_fts WHERE doc_blocks_fts MATCH 'heron'").get().n })); c.close(); }
}
src.close();

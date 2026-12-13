// The hostile Anki package corpus (32-SS5 spike 1005, PD-242 "an .apkg parser opens a hostile archive corpus ... and refuses each within limits with no crash and no write outside the staging
// directory"). `corpus({ outside })` returns cases { id, group, desc, expect: 'ok' | <refusal reason> | [reasons], big?, make(file) }. `make` writes the package file; names that aim at a path
// use `outside` (a canary directory next to the staging directory), so a write that escaped would be found there.
import { createDeflateRaw, zstdCompressSync } from 'node:zlib';
import { randomBytes as rnd } from 'node:crypto';
import { once } from 'node:events';
import { writeFileSync, readFileSync, existsSync, statSync, createWriteStream } from 'node:fs';
import { packageEntries, buildDb, sampleData, bulkData, tmpPath, PNG } from './fixtures.mjs';
import { buildZip } from './zipraw.mjs';
import { encodePackageMetadata, PACKAGE_VERSION, encodeMediaEntries } from './proto.mjs';
import { createHash } from 'node:crypto';

const MiB = 1024 * 1024;
const zstd = (b) => zstdCompressSync(b);
const sha1 = (b) => createHash('sha1').update(b).digest('hex');

/** Raw deflate of `total` zero bytes without holding them (about 1 KiB of output per MiB). */
async function deflateZeros(total, level = 9) {
  const d = createDeflateRaw({ level }); const chunks = []; d.on('data', (c) => chunks.push(c)); const end = once(d, 'end'); const block = Buffer.alloc(MiB);
  for (let i = 0; i < Math.floor(total / MiB); i++) if (!d.write(block)) await once(d, 'drain');
  d.end(); await end; return Buffer.concat(chunks);
}
const legacy = (extra = {}) => packageEntries('legacy1', sampleData(), { dbPath: tmpPath('h-legacy.db'), ...extra });
const latest = (extra = {}) => packageEntries('latest', sampleData(), { dbPath: tmpPath('h-latest.db'), ...extra });
const put = (file, entries, o) => writeFileSync(file, buildZip(entries, o));
const replace = (entries, name, patch) => entries.map((e) => (e.name === name ? { ...e, ...patch } : e));
const mediaMap = (obj) => ({ name: 'media', data: Buffer.from(typeof obj === 'string' ? obj : JSON.stringify(obj)), method: 8 });
const withMap = (entries, m) => [...entries.filter((e) => e.name !== 'media'), m];
const dbFrom = (build, schema = 11, o = {}) => { const p = tmpPath(`h-db-${Math.random().toString(36).slice(2)}.db`); build(p, schema, o); return readFileSync(p); };
const dbEntries = (bytes, schema = 11) => { const base = schema === 11 ? legacy() : latest(); return schema === 11 ? replace(base, 'collection.anki2', { data: bytes }) : replace(base, 'collection.anki21b', { data: zstd(bytes), method: 0 }); };
const tweak = (sql, schema = 11, data = sampleData()) => { const p = tmpPath(`h-tw-${Math.random().toString(36).slice(2)}.db`); buildDb(p, data, { schema, extraSql: sql }); return readFileSync(p); };

export function corpus({ outside }) {
  const C = [];
  const add = (id, group, desc, expect, make, extra = {}) => C.push({ id, group, desc, expect, make, ...extra });
  const out = outside.replace(/\\/g, '/');

  // ---- baselines (must import)
  add('b01-legacy1', 'baseline', 'valid legacy collection.anki2', 'ok', (f) => put(f, legacy()));
  add('b02-legacy2', 'baseline', 'valid collection.anki21 + stub collection.anki2 + meta v2', 'ok', (f) => put(f, packageEntries('legacy2', sampleData(), { dbPath: tmpPath('h-l2.db') })));
  add('b03-latest', 'baseline', 'valid collection.anki21b (zstd, schema 18, protobuf meta and media list)', 'ok', (f) => put(f, latest()));

  // ---- zip level
  add('z01-ratio-zeros-600MB', 'zip', 'collection.anki2 = 600 MiB of zeros, deflated (ratio about 1000), honest sizes', ['ratio', 'entry-too-large'], async (f) => { const body = await deflateZeros(600 * MiB); put(f, [{ name: 'collection.anki2', method: 8, rawDeflated: body, uncompressedSize: 600 * MiB }]); });
  add('z02-lying-header', 'zip', 'the same stream, headers claim 1,000 bytes uncompressed', ['ratio', 'entry-too-large', 'too-large'], async (f) => { const body = await deflateZeros(600 * MiB); put(f, [{ name: 'collection.anki2', method: 8, rawDeflated: body, uncompressedSize: 1000 }]); });
  add('z03-declared-3GiB', 'zip', 'central directory declares 3 GiB for a tiny entry', 'declared-too-large', (f) => put(f, [{ name: 'collection.anki2', method: 0, data: Buffer.from('x'), uncompressedSize: 3 * 1024 * MiB }]));
  add('z04-nested-zip-bomb', 'zip', 'media file 0 is a zip of 1 GiB of zeros (about 1 MB): opaque bytes, never opened', 'ok', async (f) => { const inner = buildZip([{ name: 'zeros.bin', method: 8, rawDeflated: await deflateZeros(1024 * MiB), uncompressedSize: 1024 * MiB }]); const e = legacy(); put(f, [...e.filter((x) => !['0', '1', '2', 'media'].includes(x.name)), { name: '0', data: inner, method: 0 }, mediaMap({ 0: 'bomb.zip' })]); });
  add('z05-zip-as-collection', 'zip', 'collection.anki2 is itself a zip', ['sqlite-malformed'], (f) => put(f, [{ name: 'collection.anki2', method: 8, data: buildZip([{ name: 'x', data: Buffer.alloc(4096) }]) }]));
  add('z06-10200-entries', 'zip', '10,200 tiny entries', 'too-many-entries', (f) => put(f, Array.from({ length: 10_200 }, (_, i) => ({ name: String(i), data: Buffer.from('x') }))));
  add('z07-media-10001', 'zip', 'valid collection with 10,001 media files', 'too-many-media', (f) => { const e = legacy().filter((x) => !['0', '1', '2', 'media'].includes(x.name)); const map = {}; for (let i = 0; i < 10_001; i++) { map[i] = `f${i}.png`; e.push({ name: String(i), data: Buffer.from('x') }); } put(f, [...e, mediaMap(map)]); }, { zipEntriesNote: '10,001 media + 2 = 10,003 entries, under the 10,100 entry cap, so the media-count cap is what fires' });
  add('z08-media-10000', 'zip', 'valid collection with exactly 10,000 media files (boundary)', 'ok', (f) => { const e = legacy().filter((x) => !['0', '1', '2', 'media'].includes(x.name)); const map = {}; for (let i = 0; i < 10_000; i++) { map[i] = `f${i}.png`; e.push({ name: String(i), data: Buffer.from('x') }); } put(f, [...e, mediaMap(map)]); });
  add('z09-expanded-520MB', 'zip', '520 MiB of compressible text (ratio about 3, 170 MB on disk) with a header that claims 1,000 bytes: over the 500 MB expanded cap, under the 200 MB compressed cap', ['too-large', 'entry-too-large'], async (f) => {
    const words = ['alpha', 'ledger', 'garden', 'recipe', 'trip', 'invoice', 'idea', 'draft', 'notes', 'plan', 'review', 'reading']; let s = ''; const r = rnd(4 * MiB); let o = ''; for (let i = 0; i < 4 * MiB && o.length < MiB; i++) o += words[r[i] % words.length] + (r[i] & 1 ? ' ' : '\n'); const block = Buffer.from(o.slice(0, MiB));
    const d = createDeflateRaw({ level: 1 }); const w = createWriteStream(f + '.body'); d.pipe(w); for (let i = 0; i < 520; i++) if (!d.write(block)) await once(d, 'drain'); d.end(); await once(w, 'close'); put(f, [{ name: 'collection.anki2', method: 8, rawDeflated: readFileSync(f + '.body'), uncompressedSize: 1000 }]); // lying header, so only the streaming caps can stop it
  }, { big: true });
  add('z10-compressed-201MB', 'zip', 'a 201 MB stored entry (over the 200 MB compressed cap)', 'too-large-compressed', (f) => put(f, [{ name: 'collection.anki2', method: 0, data: Buffer.alloc(201 * MiB) }]), { big: true });
  for (const [id, name, label] of [['z11-traversal-dotdot', '../outside/evil.txt', '../ segment'], ['z12-traversal-nested', 'a/../../outside/evil.txt', 'a/../../ segments'], ['z13-absolute-posix', `${out}/abs-evil.txt`, 'absolute path'], ['z14-drive-letter', 'C:\\Windows\\Temp\\evil.txt', 'drive-letter path'], ['z15-unc', '\\\\server\\share\\evil.txt', 'UNC path'], ['z16-unc-slashes', '//server/share/evil.txt', 'UNC path with forward slashes'], ['z17-backslash-dotdot', '..\\outside\\evil.txt', 'backslash ../ (Windows separators)'], ['z18-dotdot-trailing-dots', '.. /outside/evil.txt', '".. " segment (Windows strips trailing spaces)']])
    add(id, 'zip', `entry named with a ${label}, next to a valid package`, 'unsafe-path', (f) => put(f, [...legacy(), { name, data: Buffer.from('pwned') }]));
  add('z19-nul-in-name', 'zip', 'entry name with a NUL byte', 'unsafe-path', (f) => put(f, [...legacy(), { name: Buffer.from('ok\0../../outside/evil.txt'), data: Buffer.from('pwned') }]));
  add('z20-symlink', 'zip', 'media entry 0 is a unix symlink to /etc/passwd (mode 120777)', 'zip-symlink', (f) => put(f, replace(legacy(), '0', { data: Buffer.from('/etc/passwd'), unixMode: 0o120777 })));
  add('z21-duplicate-names', 'zip', 'two entries named collection.anki2', 'duplicate-path', (f) => put(f, [...legacy(), { name: 'collection.anki2', data: Buffer.from('second') }]));
  add('z22-encrypted-flag', 'zip', 'entry flagged as encrypted', 'zip-encrypted', (f) => put(f, replace(legacy(), 'collection.anki2', { encrypted: true })));
  add('z23-truncated', 'zip', 'a valid package cut at 60 %', 'malformed-zip', (f) => { const b = buildZip(legacy()); writeFileSync(f, b.subarray(0, Math.floor(b.length * 0.6))); });
  add('z24-not-a-zip', 'zip', '64 KiB of random bytes', 'malformed-zip', (f) => writeFileSync(f, rnd(65_536)));
  add('z25-empty-file', 'zip', 'zero-byte file', 'malformed-zip', (f) => writeFileSync(f, Buffer.alloc(0)));
  add('z26-reserved-entry-names', 'zip', 'entries named CON, NUL.txt, aux, LPT1, "foo.", a trailing-space name next to a valid package: unknown entries, drained, never used as paths', 'ok', (f) => put(f, [...legacy(), ...['CON', 'NUL.txt', 'aux', 'LPT1', 'foo.', 'bar ', 'ünïcode-ñame'].map((name) => ({ name, data: Buffer.from('x') }))]));
  add('z27-zip64-marker', 'zip', 'central directory with ZIP64 markers (0xFFFFFFFF offsets)', 'zip-unsupported', (f) => { const b = buildZip(legacy()); const at = b.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06])); b.writeUInt32LE(0xffffffff, at + 16); writeFileSync(f, b); });

  // ---- media map
  add('m01-json-pollution', 'media-map', 'media JSON with __proto__, constructor, prototype keys and "__proto__" as a file name', 'ok', (f) => put(f, withMap(legacy(), mediaMap('{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted":"yes"}},"prototype":"x","0":"cat.png","1":"__proto__","2":"purr.mp3"}'))));
  add('m02-json-oversized', 'media-map', 'media JSON of 20 MiB', ['media-map-invalid', 'ratio'], (f) => put(f, withMap(legacy(), mediaMap('{"0":"' + 'a'.repeat(20 * MiB) + '"}'))));
  add('m03-json-array', 'media-map', 'media JSON is an array', 'media-map-invalid', (f) => put(f, withMap(legacy(), mediaMap('["cat.png"]'))));
  add('m04-json-invalid', 'media-map', 'media JSON is not JSON', 'media-map-invalid', (f) => put(f, withMap(legacy(), mediaMap('{"0": cat.png'))));
  add('m05-json-deep', 'media-map', 'media JSON nested 200,000 levels deep', 'media-map-invalid', (f) => put(f, withMap(legacy(), mediaMap('['.repeat(200_000)))));
  add('m06-names-hostile', 'media-map', 'media names: NUL, CON, NUL.txt, ../../x.png, C:\\x, trailing dot, 300 characters, RTL override', 'ok', (f) => put(f, withMap(legacy(), mediaMap({ 0: 'a\0b.png', 1: 'CON', 2: 'NUL.txt', 3: '../../x.png', 4: 'C:\\x.png', 5: 'tail.', 6: 'x'.repeat(300) + '.png', 7: 'evil\u202egpj.exe', 8: 'cat.png', 9: 'purr.mp3' }))));
  add('m07-json-10001-keys', 'media-map', 'media JSON with 10,001 keys', 'too-many-media', (f) => { const m = {}; for (let i = 0; i < 10_001; i++) m[i] = `f${i}.png`; put(f, withMap(legacy(), mediaMap(m))); });
  add('m08-json-wrong-types', 'media-map', 'media values are objects, numbers, null and a non-numeric key', 'ok', (f) => put(f, withMap(legacy(), mediaMap({ 0: { a: 1 }, 1: 5, 2: null, x: 'cat.png' }))));

  // ---- sqlite
  const lie = (patch) => (f) => { const e = legacy(); const db = Buffer.from(e.find((x) => x.name === 'collection.anki2').data); patch(db); put(f, replace(e, 'collection.anki2', { data: db })); };
  add('s01-pagecount-lie', 'sqlite', 'header declares 2^31-1 pages (about 8 TB) in a 20 KB file', 'sqlite-too-large', lie((db) => db.writeUInt32BE(0x7fffffff, 28)));
  add('s02-pagecount-over-file', 'sqlite', 'header declares 1,000 pages, file holds 5', 'sqlite-malformed', lie((db) => db.writeUInt32BE(1000, 28)));
  add('s03-magic-then-garbage', 'sqlite', 'SQLite magic followed by random bytes', ['sqlite-malformed', 'sqlite-too-large'], (f) => put(f, replace(legacy(), 'collection.anki2', { data: Buffer.concat([Buffer.from('SQLite format 3\0'), rnd(20_000)]) })));
  add('s04-truncated-db', 'sqlite', 'collection cut in half', 'sqlite-malformed', (f) => { const e = legacy(); const db = e.find((x) => x.name === 'collection.anki2').data; put(f, replace(e, 'collection.anki2', { data: db.subarray(0, Math.floor(db.length / 2)) })); });
  add('s05-trigger', 'sqlite', 'a trigger on notes that deletes rows', 'sqlite-hostile-schema', (f) => put(f, dbEntries(tweak("CREATE TRIGGER t AFTER INSERT ON notes BEGIN DELETE FROM cards; END"))));
  add('s06-view', 'sqlite', 'an extra view over notes', 'sqlite-hostile-schema', (f) => put(f, dbEntries(tweak('CREATE VIEW v AS SELECT * FROM notes'))));
  add('s07-virtual-table', 'sqlite', 'a virtual table entry using a missing module (writable_schema)', 'sqlite-hostile-schema', (f) => put(f, dbEntries(tweak("PRAGMA writable_schema=on; INSERT INTO sqlite_master VALUES('table','vt','vt',0,'CREATE VIRTUAL TABLE vt USING nosuchmodule(x)'); PRAGMA writable_schema=off"))));
  add('s08-generated-column', 'sqlite', 'a VIRTUAL generated column on notes computing length(hex(zeroblob(400000000)))', 'sqlite-hostile-schema', (f) => put(f, dbEntries(tweak('ALTER TABLE notes ADD COLUMN g INTEGER GENERATED ALWAYS AS (length(hex(zeroblob(400000000)))) VIRTUAL'))));
  add('s09-5000-tables', 'sqlite', 'a schema with 5,000 extra tables (20 MB of repetitive SQL)', ['sqlite-hostile-schema', 'ratio'], (f) => put(f, dbEntries(tweak(Array.from({ length: 5000 }, (_, i) => `CREATE TABLE junk${i}(a)`).join(';')))));
  add('s10-missing-tables', 'sqlite', 'a SQLite file with only a col table', 'sqlite-not-anki', (f) => { const p = tmpPath('h-min.db'); buildDb(p, sampleData(), { schema: 11, extraSql: 'DROP TABLE notes; DROP TABLE cards; DROP TABLE revlog' }); put(f, dbEntries(readFileSync(p))); });
  add('s11-bogus-schema-sql', 'sqlite', 'sqlite_master text of cards replaced with garbage', ['sqlite-malformed', 'sqlite-not-anki'], (f) => put(f, dbEntries(tweak("PRAGMA writable_schema=on; UPDATE sqlite_master SET sql='garbage' WHERE name='cards'; PRAGMA writable_schema=off"))));
  add('s12-schema-newer-19', 'sqlite', 'col.ver = 19 (newer than any supported)', 'schema-too-new', (f) => put(f, dbEntries(tweak('UPDATE col SET ver=19'))));
  add('s13-schema-legacy-12', 'sqlite', 'legacy package with col.ver = 12', 'schema-unsupported', (f) => put(f, dbEntries(tweak('UPDATE col SET ver=12'))));
  add('s14-schema-latest-17', 'sqlite', 'latest package whose collection reports ver 17', 'schema-unsupported', (f) => put(f, dbEntries(tweak('UPDATE col SET ver=17', 18), 18)));
  add('s15-meta-version-4', 'sqlite', 'meta says package version 4 (newer than LATEST = 3)', 'package-too-new', (f) => put(f, replace(latest(), 'meta', { data: encodePackageMetadata(4) })));
  add('s16-50001-notes', 'sqlite', '50,001 notes', 'too-many-notes', (f) => put(f, dbEntries(readFileSync(buildDb(tmpPath('h-50001.db'), bulkData(50_001), { schema: 11 })))));
  add('s17-50000-notes', 'sqlite', 'exactly 50,000 notes (boundary)', 'ok', (f) => put(f, dbEntries(readFileSync(buildDb(tmpPath('h-50000.db'), bulkData(50_000), { schema: 11 })))));
  add('s18-2000001-revlog', 'sqlite', '2,000,001 revlog rows (generated in SQL)', 'too-many-reviews', (f) => put(f, dbEntries(readFileSync(buildDb(tmpPath('h-rev.db'), sampleData(), { schema: 11, bulkRevlog: 2_000_001 })))));
  add('s19-field-3MiB', 'sqlite', 'one note with a 3 MiB field (over the 1 MiB field cap): note skipped, import continues', 'ok', (f) => { const d = sampleData(); d.notes[0].fields[0] = 'x'.repeat(3 * MiB); put(f, dbEntries(readFileSync(buildDb(tmpPath('h-field.db'), d, { schema: 11 })))); });
  add('s20-html-nesting-bomb', 'sqlite', 'one field with 150,000 nested <div>', 'ok', (f) => { const d = sampleData(); d.notes[0].fields[0] = '<div>'.repeat(150_000); put(f, dbEntries(readFileSync(buildDb(tmpPath('h-nest.db'), d, { schema: 11 })))); });
  add('s21-html-tag-bomb', 'sqlite', 'one field with 400,000 tags and one 100,000-attribute tag', 'ok', (f) => { const d = sampleData(); d.notes[0].fields[0] = '<b>'.repeat(200_000) + '<i>x</i>'.repeat(50_000); d.notes[1].fields[0] = '<p ' + 'a=1 '.repeat(100_000) + '>x</p>'; put(f, dbEntries(readFileSync(buildDb(tmpPath('h-tags.db'), d, { schema: 11 })))); });
  add('s22-wal-mode-db', 'sqlite', 'collection whose header says WAL mode (read-only open may want -shm)', 'ok', (f) => { const p = tmpPath('h-wal.db'); buildDb(p, sampleData(), { schema: 11 }); const b = readFileSync(p); b[18] = 2; b[19] = 2; put(f, dbEntries(b)); });
  add('s23-huge-single-cell', 'sqlite', 'a 400 MB single field cell would need 400 MB RAM to read: the cell is never read (length() gate); built at 450 MiB', 'too-large', async (f) => { const d = sampleData(); d.notes[0].fields[0] = 'y'.repeat(2 * MiB); const p = tmpPath('h-cell.db'); buildDb(p, d, { schema: 11, extraSql: `UPDATE notes SET flds = zeroblob(0) WHERE 0` }); put(f, [{ name: 'collection.anki2', method: 8, rawDeflated: await deflateZeros(450 * MiB), uncompressedSize: 450 * MiB }]); }, { skip: true });

  // ---- latest format
  add('l01-zstd-bomb-collection', 'latest', 'collection.anki21b = zstd of 600 MiB of zeros', 'ratio', (f) => put(f, [{ name: 'meta', data: encodePackageMetadata(3) }, { name: 'collection.anki21b', method: 0, data: zstd(Buffer.alloc(600 * MiB)) }]));
  add('l02-zstd-bomb-media', 'latest', 'media file 0 = zstd of 200 MiB of zeros', 'ratio', (f) => { const e = latest().filter((x) => !['0', '1', '2'].includes(x.name)); put(f, [...e, { name: '0', method: 0, data: zstd(Buffer.alloc(200 * MiB)) }]); });
  add('l03-zstd-garbage-collection', 'latest', 'collection.anki21b is not zstd', ['malformed-zip', 'sqlite-malformed'], (f) => put(f, replace(latest(), 'collection.anki21b', { data: rnd(50_000) })));
  add('l04-media-hash-mismatch', 'latest', 'media list SHA-1 does not match the file', 'ok', (f) => { const e = latest(); const list = [{ name: 'cat.png', size: PNG.length, sha1: sha1(Buffer.from('other')) }, { name: 'purr.mp3', size: 20, sha1: sha1(Buffer.from('ID3-not-really-audio')) }, { name: 'unused.jpg', size: 4, sha1: sha1(Buffer.from([0xff, 0xd8, 0xff, 0xd9])) }]; put(f, replace(e, 'media', { data: zstd(encodeMediaEntries(list)) })); });
  add('l05-medialist-garbage', 'latest', 'zstd media list whose protobuf is garbage', 'media-map-invalid', (f) => put(f, replace(latest(), 'media', { data: zstd(rnd(500)) })));
  add('l06-meta-garbage', 'latest', 'meta is not protobuf', 'meta-invalid', (f) => put(f, replace(latest(), 'meta', { data: Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]) })));
  add('l07-latest-without-collection', 'latest', 'meta says latest, only collection.anki2 present', 'no-collection', (f) => put(f, [{ name: 'meta', data: encodePackageMetadata(3) }, ...legacy().filter((x) => x.name === 'collection.anki2')]));
  add('l08-media-list-10001', 'latest', 'zstd media list with 10,001 entries', 'too-many-media', (f) => { const list = Array.from({ length: 10_001 }, (_, i) => ({ name: `f${i}.png`, size: 1, sha1: sha1(Buffer.from('x')) })); put(f, replace(latest(), 'media', { data: zstd(encodeMediaEntries(list)) })); });
  return C.filter((c) => !c.skip);
}

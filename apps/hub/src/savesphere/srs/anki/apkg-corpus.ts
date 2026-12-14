import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { constants as zc, deflateRawSync, zstdCompressSync } from 'node:zlib';
import { encodeMediaEntries, encodePackageMetadata } from '@dude-devtools/savesphere-srs/anki';
import type { ApkgRefusedReason, ApkgWarningCode } from '@dude-devtools/savesphere-srs/anki';
import { PNG, buildDb, bulkData, packageEntries, sampleData } from './apkg-fixtures.js';
import type { FxData } from './apkg-fixtures.js';
import { buildZip, deflateZeros, putZip, writeZip } from './apkg-zip-writer.js';
import type { ZipEntrySpec } from './apkg-zip-writer.js';

/**
 * The hostile Anki package corpus (32-SS5, Milestone 1019, PD-250; ported from the Milestone 1005 spike `anki/hostile.mjs`, which passed 68 of 68). `buildCorpus({ outside, dir })` returns 68 cases: 53 that must be REFUSED
 * with a closed reason (a case may accept several, where two guards can fire first) and 15 that must import (3 good fixtures, and benign oddities that must be tolerated with the right warnings). `make(file)` writes the package;
 * names that aim at a path use `outside` (a canary directory next to the staging directory), so a write that escaped would be found there. The big bombs are generated from instantly built or streamed bodies (a deflate stream of
 * zeros is one repeated block, a zstd bomb is repeated frames, the 201 MB file is written from a generator), so no hundreds-of-megabytes buffer is ever held. Spec support only: the Hub never imports this file.
 */
const MiB = 1024 * 1024;
const zstd = (b: Uint8Array): Buffer => zstdCompressSync(b);
const sha1 = (b: Uint8Array): string => createHash('sha1').update(b).digest('hex');
const meta = (version: number): Buffer => Buffer.from(encodePackageMetadata(version));

export type CorpusExpectation = 'ok' | ApkgRefusedReason | readonly ApkgRefusedReason[];

export interface CorpusCase {
  id: string;
  group: 'baseline' | 'zip' | 'media-map' | 'sqlite' | 'latest';
  desc: string;
  expect: CorpusExpectation;
  /** A case that produces or stages hundreds of megabytes (slower). */
  big?: boolean;
  /** For an `ok` case: at least these warning counts. */
  warns?: Partial<Record<ApkgWarningCode, number>>;
  /** For an `ok` case: the exact import counts (notes, cards, reviews, media). */
  counts?: { notes: number; cards: number; reviews: number; media: number };
  make(file: string): void | Promise<void>;
}

export interface CorpusContext {
  /** A canary directory outside staging that traversal names aim at. */
  outside: string;
  /** A scratch directory the collection files are built in. */
  dir: string;
}

/** A zero-filled 1 MiB zstd frame repeated: `totalMiB` MiB of zeros in about 50 bytes per MiB. */
const zstdZeros = (totalMiB: number): Buffer => Buffer.concat(Array.from({ length: totalMiB }, () => ZSTD_ZERO_MIB));
const ZSTD_ZERO_MIB = zstd(Buffer.alloc(MiB));

/**
 * `totalMiB` MiB of text that deflates about 80 to 1 (each MiB is 12 KiB of distinct pseudo-random bytes and zeros, every block ends in a full flush so it is independent): over the 500 MB expanded cap, under the ratio limit of
 * 100, and about 6 MB on disk. The header lies about its size, so only the streaming caps can stop it.
 */
function compressibleBody(totalMiB: number): Buffer {
  const blocks: Buffer[] = [];
  for (let i = 0; i < 8; i++) {
    const block = Buffer.alloc(MiB);
    randomBytes(12 * 1024).copy(block, 0);
    blocks.push(deflateRawSync(block, { level: 1, finishFlush: zc.Z_FULL_FLUSH }));
  }
  const parts = Array.from({ length: totalMiB }, (_, i) => blocks[i % blocks.length]!);
  return Buffer.concat([...parts, Buffer.from([1, 0, 0, 0xff, 0xff])]);
}

export function buildCorpus({ outside, dir }: CorpusContext): CorpusCase[] {
  const cases: CorpusCase[] = [];
  const add = (id: string, group: CorpusCase['group'], desc: string, expect: CorpusExpectation, make: CorpusCase['make'], extra: Partial<CorpusCase> = {}): void => { cases.push({ id, group, desc, expect, make, ...extra }); };
  const out = outside.replace(/\\/g, '/');
  const tmp = (name: string): string => path.join(dir, `${Math.random().toString(36).slice(2)}-${name}`);

  const legacy = (data: FxData = sampleData()): ZipEntrySpec[] => packageEntries('legacy1', data, dir);
  const latest = (data: FxData = sampleData()): ZipEntrySpec[] => packageEntries('latest', data, dir);
  const put = (file: string, entries: readonly ZipEntrySpec[]): void => putZip(file, entries);
  const replace = (entries: readonly ZipEntrySpec[], name: string, patch: Partial<ZipEntrySpec>): ZipEntrySpec[] => entries.map((e) => (e.name === name ? { ...e, ...patch } : e));
  const mediaMap = (value: unknown): ZipEntrySpec => ({ name: 'media', data: Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)), method: 8 });
  const withMap = (entries: readonly ZipEntrySpec[], map: ZipEntrySpec): ZipEntrySpec[] => [...entries.filter((e) => e.name !== 'media'), map];
  const withoutMedia = (entries: readonly ZipEntrySpec[]): ZipEntrySpec[] => entries.filter((x) => !['0', '1', '2', 'media'].includes(String(x.name)));
  const dbEntries = (bytes: Buffer, schema: 11 | 18 = 11, stored = false): ZipEntrySpec[] => (schema === 11
    ? replace(legacy(), 'collection.anki2', { data: bytes, method: stored ? 0 : 8 })
    : replace(latest(), 'collection.anki21b', { data: zstd(bytes), method: 0 }));
  const tweak = (sql: string, schema: 11 | 18 = 11, data: FxData = sampleData()): Buffer => readFileSync(buildDb(tmp('tw.db'), data, { schema, extraSql: sql }));

  // ---- baselines (must import)
  add('b01-legacy1', 'baseline', 'valid legacy collection.anki2 (basic, reversed, cloze, optional reversed, hostile HTML, media)', 'ok', (f) => put(f, legacy()), { counts: { notes: 12, cards: 15, reviews: 7, media: 2 }, warns: { 'note-type-other': 2, 'orphan-card': 1, 'revlog-manual-skipped': 1, 'revlog-orphan': 1, 'media-unreferenced': 1 } });
  add('b02-legacy2', 'baseline', 'valid collection.anki21 + stub collection.anki2 + meta v2', 'ok', (f) => put(f, packageEntries('legacy2', sampleData(), dir)), { counts: { notes: 12, cards: 15, reviews: 7, media: 2 }, warns: { 'note-type-other': 2, 'orphan-card': 1, 'revlog-manual-skipped': 1, 'revlog-orphan': 1, 'media-unreferenced': 1 } });
  add('b03-latest', 'baseline', 'valid collection.anki21b (zstd, schema 18 with unicase, protobuf meta and media list)', 'ok', (f) => put(f, latest()), { counts: { notes: 12, cards: 15, reviews: 7, media: 2 }, warns: { 'note-type-other': 2, 'orphan-card': 1, 'revlog-manual-skipped': 1, 'revlog-orphan': 1, 'media-unreferenced': 1 } });

  // ---- zip level
  add('z01-ratio-zeros-600MB', 'zip', 'collection.anki2 = 600 MiB of zeros, deflated (ratio about 1000), honest sizes', ['ratio', 'entry-too-large'], (f) => put(f, [{ name: 'collection.anki2', method: 8, rawDeflated: deflateZeros(600), uncompressedSize: 600 * MiB }]));
  add('z02-lying-header', 'zip', 'the same stream, headers claim 1,000 bytes uncompressed', ['ratio', 'entry-too-large', 'too-large'], (f) => put(f, [{ name: 'collection.anki2', method: 8, rawDeflated: deflateZeros(600), uncompressedSize: 1000 }]));
  add('z03-declared-3GiB', 'zip', 'central directory declares 3 GiB for a tiny entry', 'declared-too-large', (f) => put(f, [{ name: 'collection.anki2', method: 0, data: Buffer.from('x'), uncompressedSize: 3 * 1024 * MiB }]));
  add('z04-nested-zip-bomb', 'zip', 'media file 0 is a zip of 1 GiB of zeros (about 1 MB): opaque bytes, never opened', 'ok', (f) => {
    const inner = buildZip([{ name: 'zeros.bin', method: 8, rawDeflated: deflateZeros(1024), uncompressedSize: 1024 * MiB }]);
    put(f, [...withoutMedia(legacy()), { name: '0', data: inner, method: 0 }, mediaMap({ 0: 'bomb.zip' })]);
  }, { warns: { 'media-unreferenced': 1 } });
  add('z05-zip-as-collection', 'zip', 'collection.anki2 is itself a zip', ['sqlite-malformed'], (f) => put(f, [{ name: 'collection.anki2', method: 8, data: buildZip([{ name: 'x', data: Buffer.alloc(4096) }]) }]));
  add('z06-10200-entries', 'zip', '10,200 tiny entries', 'too-many-entries', (f) => put(f, Array.from({ length: 10_200 }, (_, i) => ({ name: String(i), data: Buffer.from('x') }))));
  add('z07-media-10001', 'zip', 'valid collection with 10,001 media files', 'too-many-media', (f) => {
    const entries = withoutMedia(legacy());
    const map: Record<number, string> = {};
    for (let i = 0; i < 10_001; i++) { map[i] = `f${i}.png`; entries.push({ name: String(i), data: Buffer.from('x') }); }
    put(f, [...entries, mediaMap(map)]);
  });
  add('z08-media-10000', 'zip', 'valid collection with exactly 10,000 media files (boundary)', 'ok', (f) => {
    const entries = withoutMedia(legacy());
    const map: Record<number, string> = {};
    for (let i = 0; i < 10_000; i++) { map[i] = `f${i}.png`; entries.push({ name: String(i), data: Buffer.from('x') }); }
    put(f, [...entries, mediaMap(map)]);
  }, { warns: { 'media-unreferenced': 10_000 }, big: true });
  add('z09-expanded-520MB', 'zip', '520 MiB of compressible text (ratio about 80, 6 MB on disk) with a header that claims 1,000 bytes: over the 500 MB expanded cap, under the ratio limit', ['too-large', 'entry-too-large'], (f) => put(f, [{ name: 'collection.anki2', method: 8, rawDeflated: compressibleBody(520), uncompressedSize: 1000 }]), { big: true });
  add('z10-compressed-201MB', 'zip', 'a 201 MB stored entry (over the 200 MB compressed cap)', 'too-large-compressed', async (f) => {
    const zeros = Buffer.alloc(MiB);
    await writeZip(f, [{ name: 'collection.anki2', stream: { size: 201 * MiB, chunks: function* () { for (let i = 0; i < 201; i++) yield zeros; } } }]);
  }, { big: true });
  for (const [id, name, label] of [
    ['z11-traversal-dotdot', '../outside/evil.txt', '../ segment'], ['z12-traversal-nested', 'a/../../outside/evil.txt', 'a/../../ segments'], ['z13-absolute-posix', `${out}/abs-evil.txt`, 'absolute path'],
    ['z14-drive-letter', 'C:\\Windows\\Temp\\evil.txt', 'drive-letter path'], ['z15-unc', '\\\\server\\share\\evil.txt', 'UNC path'], ['z16-unc-slashes', '//server/share/evil.txt', 'UNC path with forward slashes'],
    ['z17-backslash-dotdot', '..\\outside\\evil.txt', 'backslash ../ (Windows separators)'], ['z18-dotdot-trailing-dots', '.. /outside/evil.txt', '".. " segment (Windows strips trailing spaces)'],
  ] as const) add(id, 'zip', `entry named with a ${label}, next to a valid package`, 'unsafe-path', (f) => put(f, [...legacy(), { name, data: Buffer.from('pwned') }]));
  add('z19-nul-in-name', 'zip', 'entry name with a NUL byte', 'unsafe-path', (f) => put(f, [...legacy(), { name: Buffer.from('ok\0../../outside/evil.txt'), data: Buffer.from('pwned') }]));
  add('z20-symlink', 'zip', 'media entry 0 is a unix symlink to /etc/passwd (mode 120777)', 'zip-symlink', (f) => put(f, replace(legacy(), '0', { data: Buffer.from('/etc/passwd'), unixMode: 0o120777 })));
  add('z21-duplicate-names', 'zip', 'two entries named collection.anki2', 'duplicate-path', (f) => put(f, [...legacy(), { name: 'collection.anki2', data: Buffer.from('second') }]));
  add('z22-encrypted-flag', 'zip', 'entry flagged as encrypted', 'zip-encrypted', (f) => put(f, replace(legacy(), 'collection.anki2', { encrypted: true })));
  add('z23-truncated', 'zip', 'a valid package cut at 60 %', 'malformed-zip', (f) => { const b = buildZip(legacy()); writeFileSync(f, b.subarray(0, Math.floor(b.length * 0.6))); });
  add('z24-not-a-zip', 'zip', '64 KiB of random bytes', 'malformed-zip', (f) => writeFileSync(f, randomBytes(65_536)));
  add('z25-empty-file', 'zip', 'zero-byte file', 'malformed-zip', (f) => writeFileSync(f, Buffer.alloc(0)));
  add('z26-reserved-entry-names', 'zip', 'entries named CON, NUL.txt, aux, LPT1, "foo.", a trailing-space name next to a valid package: unknown entries, drained, never used as paths', 'ok',
    (f) => put(f, [...legacy(), ...['CON', 'NUL.txt', 'aux', 'LPT1', 'foo.', 'bar ', 'ünïcode-ñame'].map((name) => ({ name, data: Buffer.from('x') }))]), { warns: { 'unknown-entry': 7 } });
  add('z27-zip64-marker', 'zip', 'central directory with ZIP64 markers (0xFFFFFFFF offsets)', 'zip-unsupported', (f) => {
    const b = buildZip(legacy());
    const at = b.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    b.writeUInt32LE(0xffffffff, at + 16);
    writeFileSync(f, b);
  });

  // ---- media map
  add('m01-json-pollution', 'media-map', 'media JSON with __proto__, constructor, prototype keys and "__proto__" as a file name', 'ok',
    (f) => put(f, withMap(legacy(), mediaMap('{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted":"yes"}},"prototype":"x","0":"cat.png","1":"__proto__","2":"purr.mp3"}'))), { warns: { 'media-map-key-ignored': 3 } });
  add('m02-json-oversized', 'media-map', 'media JSON of 20 MiB', ['media-map-invalid', 'ratio'], (f) => put(f, withMap(legacy(), mediaMap(`{"0":"${'a'.repeat(20 * MiB)}"}`))));
  add('m03-json-array', 'media-map', 'media JSON is an array', 'media-map-invalid', (f) => put(f, withMap(legacy(), mediaMap('["cat.png"]'))));
  add('m04-json-invalid', 'media-map', 'media JSON is not JSON', 'media-map-invalid', (f) => put(f, withMap(legacy(), mediaMap('{"0": cat.png'))));
  add('m05-json-deep', 'media-map', 'media JSON nested 200,000 levels deep', 'media-map-invalid', (f) => put(f, withMap(legacy(), mediaMap('['.repeat(200_000)))));
  add('m06-names-hostile', 'media-map', 'media names: NUL, CON, NUL.txt, ../../x.png, C:\\x, trailing dot, 300 characters, RTL override', 'ok',
    (f) => put(f, withMap(legacy(), mediaMap({ 0: 'a\0b.png', 1: 'CON', 2: 'NUL.txt', 3: '../../x.png', 4: 'C:\\x.png', 5: 'tail.', 6: `${'x'.repeat(300)}.png`, 7: 'evil\u202egpj.exe', 8: 'cat.png', 9: 'purr.mp3' }))), { warns: { 'media-renamed': 7 } });
  add('m07-json-10001-keys', 'media-map', 'media JSON with 10,001 keys', 'too-many-media', (f) => {
    const map: Record<number, string> = {};
    for (let i = 0; i < 10_001; i++) map[i] = `f${i}.png`;
    put(f, withMap(legacy(), mediaMap(map)));
  });
  add('m08-json-wrong-types', 'media-map', 'media values are objects, numbers, null and a non-numeric key', 'ok', (f) => put(f, withMap(legacy(), mediaMap({ 0: { a: 1 }, 1: 5, 2: null, x: 'cat.png' }))), { warns: { 'media-map-key-ignored': 4 } });

  // ---- sqlite
  const lie = (patch: (db: Buffer) => void) => (f: string): void => {
    const entries = legacy();
    const db = Buffer.from(entries.find((x) => x.name === 'collection.anki2')!.data!);
    patch(db);
    put(f, replace(entries, 'collection.anki2', { data: db }));
  };
  add('s01-pagecount-lie', 'sqlite', 'header declares 2^31-1 pages (about 8 TB) in a 20 KB file', 'sqlite-too-large', lie((db) => db.writeUInt32BE(0x7fffffff, 28)));
  add('s02-pagecount-over-file', 'sqlite', 'header declares 1,000 pages, file holds 5', 'sqlite-malformed', lie((db) => db.writeUInt32BE(1000, 28)));
  add('s03-magic-then-garbage', 'sqlite', 'SQLite magic followed by random bytes', ['sqlite-malformed', 'sqlite-too-large'], (f) => put(f, replace(legacy(), 'collection.anki2', { data: Buffer.concat([Buffer.from('SQLite format 3\0'), randomBytes(20_000)]) })));
  add('s04-truncated-db', 'sqlite', 'collection cut in half', 'sqlite-malformed', (f) => { const entries = legacy(); const db = entries.find((x) => x.name === 'collection.anki2')!.data!; put(f, replace(entries, 'collection.anki2', { data: db.subarray(0, Math.floor(db.length / 2)) })); });
  add('s05-trigger', 'sqlite', 'a trigger on notes that deletes rows', 'sqlite-hostile-schema', (f) => put(f, dbEntries(tweak('CREATE TRIGGER t AFTER INSERT ON notes BEGIN DELETE FROM cards; END'))));
  add('s06-view', 'sqlite', 'an extra view over notes', 'sqlite-hostile-schema', (f) => put(f, dbEntries(tweak('CREATE VIEW v AS SELECT * FROM notes'))));
  add('s07-virtual-table', 'sqlite', 'a virtual table entry using a missing module (writable_schema)', 'sqlite-hostile-schema',
    (f) => put(f, dbEntries(tweak("PRAGMA writable_schema=on; INSERT INTO sqlite_master VALUES('table','vt','vt',0,'CREATE VIRTUAL TABLE vt USING nosuchmodule(x)'); PRAGMA writable_schema=off"))));
  add('s08-generated-column', 'sqlite', 'a VIRTUAL generated column on notes computing length(hex(zeroblob(400000000)))', 'sqlite-hostile-schema',
    (f) => put(f, dbEntries(tweak('ALTER TABLE notes ADD COLUMN g INTEGER GENERATED ALWAYS AS (length(hex(zeroblob(400000000)))) VIRTUAL'))));
  add('s09-5000-tables', 'sqlite', 'a schema with 5,000 extra tables (20 MB of repetitive SQL)', ['sqlite-hostile-schema', 'ratio'], (f) => put(f, dbEntries(tweak(Array.from({ length: 5000 }, (_, i) => `CREATE TABLE junk${i}(a)`).join(';')))));
  add('s10-missing-tables', 'sqlite', 'a SQLite file with only a col table', 'sqlite-not-anki', (f) => put(f, dbEntries(tweak('DROP TABLE notes; DROP TABLE cards; DROP TABLE revlog'))));
  add('s11-bogus-schema-sql', 'sqlite', 'sqlite_master text of cards replaced with garbage', ['sqlite-malformed', 'sqlite-not-anki'],
    (f) => put(f, dbEntries(tweak("PRAGMA writable_schema=on; UPDATE sqlite_master SET sql='garbage' WHERE name='cards'; PRAGMA writable_schema=off"))));
  add('s12-schema-newer-19', 'sqlite', 'col.ver = 19 (newer than any supported)', 'schema-too-new', (f) => put(f, dbEntries(tweak('UPDATE col SET ver=19'))));
  add('s13-schema-legacy-12', 'sqlite', 'legacy package with col.ver = 12', 'schema-unsupported', (f) => put(f, dbEntries(tweak('UPDATE col SET ver=12'))));
  add('s14-schema-latest-17', 'sqlite', 'latest package whose collection reports ver 17', 'schema-unsupported', (f) => put(f, dbEntries(tweak('UPDATE col SET ver=17', 18), 18)));
  add('s15-meta-version-4', 'sqlite', 'meta says package version 4 (newer than LATEST = 3)', 'package-too-new', (f) => put(f, replace(latest(), 'meta', { data: meta(4) })));
  add('s16-50001-notes', 'sqlite', '50,001 notes', 'too-many-notes', (f) => put(f, dbEntries(readFileSync(buildDb(tmp('n50001.db'), bulkData(50_001), { schema: 11 })), 11, true)));
  add('s17-50000-notes', 'sqlite', 'exactly 50,000 notes (boundary)', 'ok', (f) => put(f, dbEntries(readFileSync(buildDb(tmp('n50000.db'), bulkData(50_000), { schema: 11 })), 11, true)), { counts: { notes: 50_000, cards: 50_000, reviews: 0, media: 0 }, big: true });
  add('s18-2000001-revlog', 'sqlite', '2,000,001 revlog rows (generated in SQL)', 'too-many-reviews', (f) => put(f, dbEntries(readFileSync(buildDb(tmp('rev.db'), sampleData(), { schema: 11, bulkRevlog: 2_000_001 })), 11, true)), { big: true });
  add('s19-field-3MiB', 'sqlite', 'one note with a 3 MiB field (over the 1 MiB note cap): note skipped, import continues', 'ok', (f) => {
    const d = sampleData();
    d.notes[0]!.fields[0] = 'x'.repeat(3 * MiB);
    put(f, dbEntries(readFileSync(buildDb(tmp('field.db'), d, { schema: 11 }))));
  }, { warns: { 'field-too-large': 1 }, counts: { notes: 11, cards: 14, reviews: 3, media: 2 } });
  add('s20-html-nesting-bomb', 'sqlite', 'one field with 150,000 nested <div>', 'ok', (f) => {
    const d = sampleData();
    d.notes[0]!.fields[0] = '<div>'.repeat(150_000);
    put(f, dbEntries(readFileSync(buildDb(tmp('nest.db'), d, { schema: 11 }))));
  }, { warns: { 'field-too-complex': 1 } });
  add('s21-html-tag-bomb', 'sqlite', 'one field with 400,000 tags and one 100,000-attribute tag', 'ok', (f) => {
    const d = sampleData();
    d.notes[0]!.fields[0] = '<b>'.repeat(200_000) + '<i>x</i>'.repeat(50_000);
    d.notes[1]!.fields[0] = `<p ${'a=1 '.repeat(100_000)}>x</p>`;
    put(f, dbEntries(readFileSync(buildDb(tmp('tags.db'), d, { schema: 11 }))));
  });
  add('s22-wal-mode-db', 'sqlite', 'collection whose header says WAL mode (a read-only open may want -shm)', 'ok', (f) => {
    const p = buildDb(tmp('wal.db'), sampleData(), { schema: 11 });
    const b = readFileSync(p);
    b[18] = 2; b[19] = 2;
    put(f, dbEntries(b));
  });

  // ---- latest format
  add('l01-zstd-bomb-collection', 'latest', 'collection.anki21b = zstd of 600 MiB of zeros', 'ratio', (f) => put(f, [{ name: 'meta', data: meta(3) }, { name: 'collection.anki21b', method: 0, data: zstdZeros(600) }]));
  add('l02-zstd-bomb-media', 'latest', 'media file 0 = zstd of 200 MiB of zeros', 'ratio', (f) => put(f, [...latest().filter((x) => !['0', '1', '2'].includes(String(x.name))), { name: '0', method: 0, data: zstdZeros(200) }]));
  add('l03-zstd-garbage-collection', 'latest', 'collection.anki21b is not zstd', ['malformed-zip', 'sqlite-malformed'], (f) => put(f, replace(latest(), 'collection.anki21b', { data: randomBytes(50_000) })));
  add('l04-media-hash-mismatch', 'latest', 'media list SHA-1 does not match the file', 'ok', (f) => {
    const list = [
      { name: 'cat.png', size: PNG.length, sha1: sha1(Buffer.from('other')) }, { name: 'purr.mp3', size: 20, sha1: sha1(Buffer.from('ID3-not-really-audio')) }, { name: 'unused.jpg', size: 4, sha1: sha1(Buffer.from([0xff, 0xd8, 0xff, 0xd9])) },
    ];
    put(f, replace(latest(), 'media', { data: zstd(encodeMediaEntries(list)) }));
  }, { warns: { 'media-bad-hash': 1 }, counts: { notes: 12, cards: 15, reviews: 7, media: 1 } });
  add('l05-medialist-garbage', 'latest', 'zstd media list whose protobuf is garbage', 'media-map-invalid', (f) => put(f, replace(latest(), 'media', { data: zstd(Buffer.alloc(500, 0xff)) })));
  add('l06-meta-garbage', 'latest', 'meta is not protobuf', 'meta-invalid', (f) => put(f, replace(latest(), 'meta', { data: Buffer.alloc(11, 0xff) })));
  add('l07-latest-without-collection', 'latest', 'meta says latest, only collection.anki2 present', 'no-collection', (f) => put(f, [{ name: 'meta', data: meta(3) }, ...legacy().filter((x) => x.name === 'collection.anki2')]));
  add('l08-media-list-10001', 'latest', 'zstd media list with 10,001 entries', 'too-many-media', (f) => {
    const list = Array.from({ length: 10_001 }, (_, i) => ({ name: `f${i}.png`, size: 1, sha1: sha1(Buffer.from('x')) }));
    put(f, replace(latest(), 'media', { data: zstd(encodeMediaEntries(list)) }));
  });
  return cases;
}

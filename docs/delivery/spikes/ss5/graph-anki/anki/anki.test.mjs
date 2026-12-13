import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { stageApkg, ApkgRefused, safeMediaName } from './parser.mjs';
import { buildPackage, sampleData, bulkData, tmpPath, buildDb, PNG } from './fixtures.mjs';
import { exportApkg } from './exporter.mjs';
import { decodePackageMetadata, encodePackageMetadata, decodeMediaEntries, encodeMediaEntries } from './proto.mjs';
import { buildZip } from './zipraw.mjs';
import { zstdCompressSync } from 'node:zlib';

const stage = async (buf, name, limits) => { const file = tmpPath(`t-${name}.apkg`); writeFileSync(file, buf); const dir = tmpPath(`t-${name}-stage`); rmSync(dir, { recursive: true, force: true }); return { dir, staged: await stageApkg(file, dir, { limits }) }; };
async function collect(staged) { const items = [], media = new Map(); await staged.commit({ item: (r) => { items.push(r); }, media: async (m, s) => { const parts = []; for await (const c of s) parts.push(c); media.set(m.index, { name: m.name, bytes: Buffer.concat(parts), mediaType: m.mediaType }); } }); return { items, media }; }
const refused = async (buf, name, limits) => { try { await stage(buf, name, limits); } catch (e) { assert.ok(e instanceof ApkgRefused, String(e?.stack)); return e.reason; } assert.fail('expected a refusal'); };
const FORMATS = ['legacy1', 'legacy2', 'legacy2-nometa', 'latest', 'latest-dummy'];

test('protobuf codec round trips (meta, media list)', () => {
  assert.equal(decodePackageMetadata(encodePackageMetadata(3)), 3);
  const list = [{ name: 'a.png', size: 5, sha1: '00'.repeat(20) }, { name: 'é.mp3', size: 70000, sha1: 'ff'.repeat(20) }];
  assert.deepEqual(decodeMediaEntries(encodeMediaEntries(list), 10).map((e) => [e.name, e.size, e.sha1]), list.map((e) => [e.name, e.size, e.sha1]));
});

test('all five package formats parse to the same records and media (legacy 1, legacy 2 with and without meta, latest with and without the dummy collection)', async () => {
  const results = {};
  for (const f of FORMATS) { const { staged } = await stage(buildPackage(f), f); results[f] = { preview: staged.preview(), ...(await collect(staged)) }; staged.discard(); }
  for (const f of FORMATS.slice(1)) { assert.deepEqual(results[f].items, results.legacy1.items, f); assert.deepEqual([...results[f].media.values()].map((m) => [m.name, m.bytes.toString('hex')]), [...results.legacy1.media.values()].map((m) => [m.name, m.bytes.toString('hex')]), f); }
  const p = results.latest.preview; assert.equal(p.schema, 18); assert.equal(results.legacy1.preview.schema, 11);
  assert.equal(p.notes, 12); assert.equal(p.cards, 15); assert.equal(p.reviews, 7); assert.equal(p.media, 2);
  assert.deepEqual(p.warnings, { 'revlog-manual-skipped': 1, 'revlog-orphan': 1, 'note-type-other': 2, 'card-dropped-other-template': 1, 'orphan-card': 1, 'media-unreferenced': 1 });
});

test('note types map to cards: basic, reversed (2 cards), cloze (card per cloze), other types imported as basic with a report line', async () => {
  const { staged } = await stage(buildPackage('latest'), 'map'); const { items } = await collect(staged); staged.discard();
  const by = (g) => items.find((i) => i.sourceId === `guid-${g}`);
  assert.equal(by(3001).kind, 'basic'); assert.equal(by(3004).kind, 'reversed'); assert.deepEqual(by(3004).cards.map((c) => c.ord), [0, 1]); assert.equal(by(3004).cards[1].legacy.suspended, true);
  assert.equal(by(3006).kind, 'cloze'); assert.equal(by(3006).front, '{{c1::Paris}} is the capital of {{c2::France}}'); assert.deepEqual(by(3006).cards.map((c) => c.ord), [0, 1]); assert.equal(by(3006).back, 'Extra: *Europe*');
  assert.equal(by(3008).kind, 'basic'); assert.equal(by(3009).cards.length, 1); // optional-reversed: imported as basic, ord 1 card dropped with a count
  assert.deepEqual(by(3001).tags, ['greetings', 'fr']); assert.deepEqual(by(3001).cards[0].deck, ['Spike', 'Languages']);
  assert.equal(by(3001).cards[0].legacy.state, 'review'); assert.equal(by(3001).cards[0].legacy.intervalDays, 12); assert.equal(by(3001).cards[0].legacy.easePermille, 2500);
});

test('review history maps to a review log; manual reschedules and orphans are counted, not imported', async () => {
  const { staged } = await stage(buildPackage('legacy2'), 'rev'); const { items } = await collect(staged); staged.discard();
  const c = items.find((i) => i.sourceId === 'guid-3001').cards[0]; assert.deepEqual(c.reviews.map((r) => [r.rating, r.kind]), [[3, 'learning'], [3, 'review'], [1, 'review'], [3, 'relearning']]);
  assert.equal(c.reviews[2].intervalSeconds, 600); assert.equal(c.reviews[0].at, new Date(1_700_100_000_001).toISOString()); assert.equal(c.reviews[0].durationMs, 4200);
  assert.equal(items.find((i) => i.sourceId === 'guid-3004').cards[0].reviews.length, 1); // the ease-0 manual reschedule is skipped
});

test('HTML fields are sanitised to Markdown or text: no script, style, handler, javascript: link or HTML survives', async () => {
  const { staged } = await stage(buildPackage('latest'), 'xss'); const { items } = await collect(staged); staged.discard();
  const text = JSON.stringify(items.filter((i) => ['guid-3010', 'guid-3011', 'guid-3012'].includes(i.sourceId)));
  for (const bad of ['onerror', 'onload', '<style', 'display:none', 'javascript:', '<iframe', '<svg', 'expression(', 'evil.example', 'document.cookie']) assert.ok(!text.toLowerCase().includes(bad.toLowerCase()), `${bad} leaked`);
  // the only angle brackets left are Markdown-escaped TEXT (an entity-encoded "&lt;script&gt;" typed by the user), never a tag
  for (const i of items.filter((i) => ['guid-3010', 'guid-3011', 'guid-3012'].includes(i.sourceId))) for (const f of [i.front, i.back]) assert.ok(!/(^|[^\\])</.test(f), `unescaped < in ${JSON.stringify(f)}`);
  const x = items.find((i) => i.sourceId === 'guid-3010'); assert.equal(x.front, 'safe text'); assert.equal(x.back, 'after');
  const l = items.find((i) => i.sourceId === 'guid-3011'); assert.equal(l.front, 'styled'); assert.match(l.back, /click.*\[ok\]\(https:\/\/example\.com\/p\)/);
  const t = items.find((i) => i.sourceId === 'guid-3012'); assert.equal(t.back, '\\<script\\>alert(2)\\</script\\>'); // "&lt;script&gt;" is text with escaped brackets, never a tag
  assert.equal(items.find((i) => i.sourceId === 'guid-3002').front, '**merci** *beaucoup*\ntwo lines');
});

test('media: referenced files become attachments with their bytes; images and sounds are references, never data URLs; unreferenced media is not imported', async () => {
  const { staged } = await stage(buildPackage('latest'), 'media'); const { items, media } = await collect(staged); staged.discard();
  const c = items.find((i) => i.sourceId === 'guid-3003'); assert.match(c.front, /un chat \[image: cat\.png\]\(media:\d+\)/); assert.match(c.back, /a cat \[audio: purr\.mp3\]\(media:\d+\)/);
  assert.deepEqual([...media.values()].map((m) => m.name).sort(), ['cat.png', 'purr.mp3']); assert.ok([...media.values()].find((m) => m.name === 'cat.png').bytes.equals(PNG));
});

test('nothing reaches the sink before commit; staging holds only generated names; discard removes it', async () => {
  const { staged, dir } = await stage(buildPackage('latest'), 'commit'); let calls = 0; staged.preview(); staged.preview(); assert.equal(calls, 0);
  const files = []; const walk = async (d) => { const { readdirSync, statSync } = await import('node:fs'); for (const e of readdirSync(d)) { const p = `${d}/${e}`; statSync(p).isDirectory() ? await walk(p) : files.push(p.slice(dir.length + 1)); } }; await walk(dir);
  assert.ok(files.every((f) => /^(db\/collection\.anki21b|items\.jsonl|media\/\d+\.bin)$/.test(f)), files.join(','));
  await staged.commit({ item: () => { calls++; }, media: async (_m, s) => { calls++; for await (const c of s) void c; } }); assert.ok(calls > 0);
  await assert.rejects(() => staged.commit({ item() {}, media() {} }), /already committed/); staged.discard(); assert.equal(existsSync(dir), false);
});

test('limits: 50,000 notes pass and 50,001 are refused; media count and expanded/compressed caps are enforced', async () => {
  const mk = (n) => buildPackage('legacy1', bulkData(n), { dbPath: tmpPath(`bulk-${n}.db`) });
  const { staged } = await stage(mk(50_000), 'n50000'); assert.equal(staged.preview().notes, 50_000); staged.discard();
  assert.equal(await refused(mk(50_001), 'n50001'), 'too-many-notes');
  assert.ok(['too-large', 'entry-too-large'].includes(await refused(buildPackage('legacy1'), 'cap-expanded', { expandedBytes: 10_000 })));
  assert.equal(await refused(buildPackage('legacy1'), 'cap-compressed', { compressedBytes: 1000 }), 'too-large-compressed');
  assert.equal(await refused(buildPackage('legacy1'), 'cap-media', { mediaFiles: 1 }), 'too-many-media');
  assert.equal(await refused(buildPackage('legacy1'), 'cap-cards', { cards: 3 }), 'too-many-cards');
});

test('hostile ZIP structure is refused: traversal, absolute, drive, UNC, NUL, symlink, duplicate, truncated', async () => {
  const base = () => { const d = sampleData(); return [{ name: 'collection.anki2', data: readFileSync(buildDb(tmpPath('t-h.db'), d, { schema: 11 })), method: 8 }, { name: 'media', data: Buffer.from('{}') }]; };
  for (const [name, reason] of [['../evil', 'unsafe-path'], ['/etc/evil', 'unsafe-path'], ['C:\\evil', 'unsafe-path'], ['\\\\srv\\sh\\evil', 'unsafe-path'], ['..\\evil', 'unsafe-path']]) assert.equal(await refused(buildZip([...base(), { name, data: Buffer.from('x') }]), 'h-' + reason), reason, name);
  assert.equal(await refused(buildZip([...base(), { name: Buffer.from('a\0b'), data: Buffer.from('x') }]), 'h-nul'), 'unsafe-path');
  assert.equal(await refused(buildZip([...base(), { name: '0', data: Buffer.from('/etc/passwd'), unixMode: 0o120777 }]), 'h-sym'), 'zip-symlink');
  assert.equal(await refused(buildZip([...base(), { name: 'collection.anki2', data: Buffer.from('x') }]), 'h-dup'), 'duplicate-path');
  const whole = buildZip(base()); assert.equal(await refused(whole.subarray(0, whole.length >> 1), 'h-trunc'), 'malformed-zip');
});

test('media map: prototype-polluting keys are inert, hostile names are only display names, oversize/invalid is refused', async () => {
  const d = sampleData(); const db = readFileSync(buildDb(tmpPath('t-m.db'), d, { schema: 11 }));
  const pkg = (map) => buildZip([{ name: 'collection.anki2', data: db, method: 8 }, { name: '0', data: PNG }, { name: 'media', data: Buffer.from(map) }]);
  const { staged } = await stage(pkg('{"__proto__":{"polluted":"yes"},"constructor":"x","0":"con.png","1":"__proto__"}'), 'm-pol'); staged.discard();
  assert.equal(({}).polluted, undefined); assert.equal(Object.keys(Object.prototype).length, 0);
  assert.equal(await refused(pkg('{"0":"' + 'a'.repeat(20 * 1024 * 1024) + '"}'), 'm-big'), 'media-map-invalid'); assert.equal(await refused(pkg('['.repeat(200_000)), 'm-deep'), 'media-map-invalid'); assert.equal(await refused(pkg('[]'), 'm-arr'), 'media-map-invalid');
  for (const [raw, ok] of [['CON', '_CON'], ['NUL.txt', '_NUL.txt'], ['../../x.png', '_.._x.png'], ['C:\\x.png', 'C__x.png'], ['tail.', 'tail'], ['a\0b.png', 'ab.png']]) assert.equal(safeMediaName(raw), ok, raw);
  assert.equal(safeMediaName('..'), null); assert.equal(safeMediaName(''), null); assert.equal(safeMediaName(5), null);
});

test('SQLite: hostile schema (trigger, view, virtual table, generated column), page-count lie and newer schemas are refused; header and col.ver gates', async () => {
  const pk = (sql, schema = 11) => { const p = tmpPath('t-s.db'); buildDb(p, sampleData(), { schema, extraSql: sql }); return buildZip(schema === 11 ? [{ name: 'collection.anki2', data: readFileSync(p), method: 8 }] : [{ name: 'meta', data: encodePackageMetadata(3) }, { name: 'collection.anki21b', data: zstdCompressSync(readFileSync(p)) }]); };
  assert.equal(await refused(pk('CREATE TRIGGER t AFTER INSERT ON notes BEGIN DELETE FROM cards; END'), 's-trg'), 'sqlite-hostile-schema');
  assert.equal(await refused(pk('CREATE VIEW v AS SELECT * FROM notes'), 's-view'), 'sqlite-hostile-schema');
  assert.equal(await refused(pk("PRAGMA writable_schema=on; INSERT INTO sqlite_master VALUES('table','vt','vt',0,'CREATE VIRTUAL TABLE vt USING nosuchmodule(x)'); PRAGMA writable_schema=off"), 's-vt'), 'sqlite-hostile-schema');
  assert.equal(await refused(pk('ALTER TABLE notes ADD COLUMN g INTEGER GENERATED ALWAYS AS (length(hex(zeroblob(400000000)))) VIRTUAL'), 's-gen'), 'sqlite-hostile-schema');
  assert.equal(await refused(pk('UPDATE col SET ver=19'), 's-v19'), 'schema-too-new'); assert.equal(await refused(pk('UPDATE col SET ver=12'), 's-v12'), 'schema-unsupported');
  const p = tmpPath('t-lie.db'); buildDb(p, sampleData(), { schema: 11 }); const b = readFileSync(p); b.writeUInt32BE(0x7fffffff, 28); assert.equal(await refused(buildZip([{ name: 'collection.anki2', data: b, method: 8 }]), 's-lie'), 'sqlite-too-large');
});

test('anki21b: a package from a newer Anki (meta version 4) is refused with a clear message', async () => {
  const e = await stage(buildPackage('latest'), 'v4-ok'); e.staged.discard();
  const { packageEntries } = await import('./fixtures.mjs'); const entries = packageEntries('latest', sampleData(), { dbPath: tmpPath('t-v4.db') }).map((x) => (x.name === 'meta' ? { ...x, data: encodePackageMetadata(4) } : x));
  try { await stage(buildZip(entries), 'v4'); assert.fail(); } catch (err) { assert.equal(err.reason, 'package-too-new'); assert.match(err.message, /newer Anki/); }
});

test('round trip: records -> exporter (latest, legacy2, legacy1) -> parser gives the same records, media bytes and review log', async () => {
  const { staged } = await stage(buildPackage('legacy2'), 'rt-src'); const preview = staged.preview(); const src = await collect(staged); staged.discard();
  for (const format of ['latest', 'legacy2', 'legacy1']) {
    const bytes = new Map([...src.media].map(([i, m]) => [i, { name: m.name, bytes: m.bytes }]));
    const pkg = exportApkg(src.items, bytes, { format, crt: preview.collectionCreated, dbPath: tmpPath(`rt-${format}.db`) });
    const { staged: s2 } = await stage(pkg, 'rt-' + format); const back = await collect(s2); const pv = s2.preview(); s2.discard();
    const norm = (items) => items.map((i) => ({ ...i, noteType: undefined })); // an 'other' note type (optional-reversed) is exported as plain Basic, so its type NAME differs; everything else must be equal
    assert.deepEqual(norm(back.items), norm(src.items), format);
    assert.deepEqual([...back.media.values()].map((m) => [m.name, m.bytes.toString('hex')]).sort(), [...src.media.values()].map((m) => [m.name, m.bytes.toString('hex')]).sort(), format);
    assert.equal(pv.reviews, preview.reviews - 0, format);
    // idempotence: a second export-import is a fixed point
    const again = exportApkg(back.items, new Map([...back.media].map(([i, m]) => [i, { name: m.name, bytes: m.bytes }])), { format, crt: preview.collectionCreated, dbPath: tmpPath(`rt2-${format}.db`) });
    const { staged: s3 } = await stage(again, 'rt2-' + format); const back2 = await collect(s3); s3.discard(); assert.deepEqual(back2.items, back.items, format + ' idempotent');
  }
});

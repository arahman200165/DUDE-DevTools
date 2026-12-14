import { createHash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { zstdCompressSync } from 'node:zlib';
import { encodeMediaEntries, encodeNotetypeConfig, encodePackageMetadata, encodeTemplateConfig, PACKAGE_VERSION } from '@dude-devtools/savesphere-srs/anki';
import { buildZip } from './apkg-zip-writer.js';
import type { ZipEntrySpec } from './apkg-zip-writer.js';

/**
 * Anki package fixtures (32-SS5, Milestone 1019; spec support only, ported from the Milestone 1005 spike `anki/fixtures.mjs`). Builds SQLite collections with `node:sqlite` and packages them with the spec zip writer, in the three
 * formats Anki writes (rslib `import_export/package/meta.rs`, read 2026-12-13):
 *
 * - `legacy1`: no `meta`, `collection.anki2` (schema 11, JSON `models` and `decks` in `col`), the `media` JSON map `{"0":"name"}`, media files named by index;
 * - `legacy2` ("Support older Anki versions"): `meta` (protobuf version 2), the real `collection.anki21` (schema 11) and a stub `collection.anki2`, `media` JSON and media files;
 * - `latest` (the Anki 2.1.50+ default): `meta` (version 3), `collection.anki21b` = zstd of SQLite schema 18 (`notetypes`, `fields`, `templates`, `decks` tables with protobuf configs and `COLLATE unicase` columns), `media` =
 *   zstd of the protobuf media list and each media file zstd-compressed.
 *
 * The data are synthetic, written from the Anki sources; real exports are an OWED-LIVE-PASS.
 */
export const FS = '\x1f';
export const sha1 = (bytes: Uint8Array): string => createHash('sha1').update(bytes).digest('hex');
/** A 1x1 transparent PNG. */
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

export interface FxNoteType { id: number; name: string; kind: 0 | 1; css: string; fields: string[]; templates: { name: string; qfmt: string; afmt: string }[] }
export interface FxNote { id: number; guid: string; mid: number; mod: number; tags: string; fields: string[] }
export interface FxCard { id: number; nid: number; did: number; ord: number; type: number; queue: number; due: number; ivl: number; factor: number; reps: number; lapses: number; odid?: number }
export interface FxRevlog { id: number; cid: number; ease: number; ivl: number; lastIvl: number; factor: number; time: number; type: number }
export interface FxData {
  notetypes: FxNoteType[];
  decks: { id: number; name: string }[];
  crt: number;
  notes: FxNote[];
  cards: FxCard[];
  revlog: FxRevlog[];
  media: { name: string; bytes: Buffer }[];
}

export function sampleData(): FxData {
  const BASIC: FxNoteType = { id: 1001, name: 'Basic', kind: 0, css: '.card{color:red}', fields: ['Front', 'Back'], templates: [{ name: 'Card 1', qfmt: '{{Front}}', afmt: '{{FrontSide}}<hr id=answer>{{Back}}' }] };
  const REV: FxNoteType = {
    id: 1002, name: 'Basic (and reversed card)', kind: 0, css: '', fields: ['Front', 'Back'],
    templates: [{ name: 'Card 1', qfmt: '{{Front}}', afmt: '{{FrontSide}}<hr id=answer>{{Back}}' }, { name: 'Card 2', qfmt: '{{Back}}', afmt: '{{FrontSide}}<hr id=answer>{{Front}}' }],
  };
  const CLOZE: FxNoteType = { id: 1003, name: 'Cloze', kind: 1, css: '', fields: ['Text', 'Back Extra'], templates: [{ name: 'Cloze', qfmt: '{{cloze:Text}}', afmt: '{{cloze:Text}}<br>{{Back Extra}}' }] };
  const OPT: FxNoteType = {
    id: 1004, name: 'Basic (optional reversed card)', kind: 0, css: '', fields: ['Front', 'Back', 'Add Reverse'],
    templates: [{ name: 'Card 1', qfmt: '{{Front}}', afmt: '{{Back}}' }, { name: 'Card 2', qfmt: '{{#Add Reverse}}{{Back}}{{/Add Reverse}}', afmt: '{{Front}}' }],
  };
  const decks = [{ id: 1, name: 'Default' }, { id: 2001, name: 'Spike::Languages' }, { id: 2002, name: 'Spike::Hostile' }];
  const crt = 1_700_006_400; // collection creation, a day boundary
  const note = (id: number, mid: number, fields: string[], tags = ''): FxNote => ({ id, guid: `guid-${id}`, mid, mod: 1_700_100_000 + id, tags, fields });
  const notes = [
    note(3001, 1001, ['bonjour', 'hello'], ' greetings fr '),
    note(3002, 1001, ['<b>merci</b> <i>beaucoup</i><br>two lines', '<ul><li>thanks</li><li>a lot</li></ul>'], ' fr '),
    note(3003, 1001, ['un chat <img src="cat.png">', 'a cat [sound:purr.mp3]'], ' animals '),
    note(3004, 1002, ['pomme', 'apple'], ' food '),
    note(3005, 1002, ['la <u>maison</u>', 'the house'], ' home '),
    note(3006, 1003, ['{{c1::Paris}} is the capital of {{c2::France}}', 'Extra: <i>Europe</i>'], ' geo '),
    note(3007, 1003, ['The {{c1::mitochondria::organelle}} is the powerhouse', ''], ' bio '),
    note(3008, 1004, ['Front only', 'Back only', ''], ''),
    note(3009, 1004, ['Both ways', 'Both back', 'y'], ''),
    // hostile HTML: must come out as inert Markdown or plain text
    note(3010, 1001, ['<script>alert(1)</script>safe text', '<img src=x onerror="alert(document.cookie)">after'], ' xss '),
    note(3011, 1001, ['<style>body{display:none}</style>styled', '<a href="javascript:alert(1)">click</a> <a href="https://example.com/p">ok</a>'], ' xss '),
    note(3012, 1001, ['<iframe src="https://evil.example"></iframe><svg onload=alert(1)></svg>x', '<div style="x:expression(alert(1))">&lt;script&gt;alert(2)&lt;/script&gt;</div>'], ' xss '),
  ];
  const card = (id: number, nid: number, did: number, ord: number, o: Partial<FxCard> = {}): FxCard => ({ id, nid, did, ord, type: 0, queue: 0, due: id % 1000, ivl: 0, factor: 0, reps: 0, lapses: 0, odid: 0, ...o });
  const cards = [
    card(4001, 3001, 2001, 0, { type: 2, queue: 2, due: (19_700 - 1_700_006_400 / 86400 + 5) | 0, ivl: 12, factor: 2500, reps: 5, lapses: 1 }),
    card(4002, 3002, 2001, 0), card(4003, 3003, 2001, 0, { type: 1, queue: 1, due: 1_700_200_000, ivl: 0, reps: 1 }),
    card(4004, 3004, 2001, 0, { type: 2, queue: 2, due: 100, ivl: 30, factor: 2300, reps: 9, lapses: 2 }), card(4005, 3004, 2001, 1, { type: 2, queue: -1, due: 100, ivl: 20, factor: 2100, reps: 4 }),
    card(4006, 3005, 2001, 0), card(4007, 3005, 2001, 1),
    card(4008, 3006, 2001, 0, { type: 2, queue: 2, due: 90, ivl: 5, factor: 2500, reps: 3 }), card(4009, 3006, 2001, 1),
    card(4010, 3007, 2001, 0), card(4011, 3008, 2001, 0), card(4012, 3009, 2001, 0), card(4013, 3009, 2001, 1),
    card(4014, 3010, 2002, 0), card(4015, 3011, 2002, 0), card(4016, 3012, 2002, 0),
    card(4099, 9999, 2001, 0), // an orphan card (its note does not exist): skipped with a count
  ];
  const day = 86_400_000;
  const t0 = 1_700_100_000_000;
  const rl = (id: number, cid: number, ease: number, type: number, o: Partial<FxRevlog> = {}): FxRevlog => ({ id, cid, ease, ivl: 1, lastIvl: 0, factor: 2500, time: 4200, type, ...o });
  const revlog = [
    rl(t0 + 1, 4001, 3, 0), rl(t0 + day, 4001, 3, 1, { ivl: 3, lastIvl: 1 }), rl(t0 + 4 * day, 4001, 1, 1, { ivl: -600, lastIvl: 3 }), rl(t0 + 5 * day, 4001, 3, 2, { ivl: 4, lastIvl: -600 }),
    rl(t0 + 2, 4004, 4, 1, { ivl: 30, lastIvl: 14, factor: 2300, time: 1800 }), rl(t0 + 3, 4005, 2, 1), rl(t0 + 6 * day, 4008, 3, 1),
    rl(t0 + 7 * day, 4004, 0, 4, { ivl: 10 }), // a manual reschedule (ease 0, type 4): skipped with a count
    rl(t0 + 8 * day, 4777, 3, 1), // a review of an unknown card: skipped with a count
  ];
  const media = [{ name: 'cat.png', bytes: PNG }, { name: 'purr.mp3', bytes: Buffer.from('ID3-not-really-audio') }, { name: 'unused.jpg', bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) }];
  return { notetypes: [BASIC, REV, CLOZE, OPT], decks, crt, notes, cards, revlog, media };
}

/** A larger valid collection for the limit tests: `n` Basic notes in one deck. */
export function bulkData(n: number): FxData {
  const d = sampleData();
  d.notes = []; d.cards = []; d.revlog = []; d.media = [];
  for (let i = 0; i < n; i++) {
    d.notes.push({ id: 10_000 + i, guid: `g${i}`, mid: 1001, mod: 1_700_000_000 + i, tags: '', fields: [`front ${i}`, `back ${i}`] });
    d.cards.push({ id: 100_000 + i, nid: 10_000 + i, did: 2001, ord: 0, type: 0, queue: 0, due: i, ivl: 0, factor: 0, reps: 0, lapses: 0, odid: 0 });
  }
  return d;
}

const NOTES_DDL = 'create table notes (id integer primary key, guid text not null, mid integer not null, mod integer not null, usn integer not null, tags text not null, flds text not null, sfld integer not null, csum integer not null, flags integer not null, data text not null)';
const CARDS_DDL = 'create table cards (id integer primary key, nid integer not null, did integer not null, ord integer not null, mod integer not null, usn integer not null, type integer not null, queue integer not null, due integer not null, ivl integer not null, factor integer not null, reps integer not null, lapses integer not null, left integer not null, odue integer not null, odid integer not null, flags integer not null, data text not null)';
const REVLOG_DDL = 'create table revlog (id integer primary key, cid integer not null, usn integer not null, ease integer not null, ivl integer not null, lastIvl integer not null, factor integer not null, time integer not null, type integer not null)';
const COL_DDL = 'create table col (id integer primary key, crt integer not null, mod integer not null, scm integer not null, ver integer not null, dty integer not null, usn integer not null, ls integer not null, conf text not null, models text not null, decks text not null, dconf text not null, tags text not null)';

export interface BuildDbOptions {
  /** 11 (legacy: models and decks are JSON in `col`) or 18 (latest: tables with protobuf configs and `collate unicase`). */
  schema?: 11 | 18;
  ver?: number;
  /** Adds this many revlog rows in SQL (a recursive CTE), for the row-cap case. */
  bulkRevlog?: number;
  extraSql?: string;
}

/** Writes a collection database file and returns its path. */
export function buildDb(file: string, data: FxData, { schema = 11, ver = schema, bulkRevlog = 0, extraSql = '' }: BuildDbOptions = {}): string {
  rmSync(file, { force: true });
  const db = new DatabaseSync(file, { defensive: false });
  db.exec('pragma journal_mode=delete');
  db.exec(COL_DDL); db.exec(NOTES_DDL); db.exec(CARDS_DDL); db.exec(REVLOG_DDL);
  db.exec('create table graves (usn integer not null, oid integer not null, type integer not null)');
  db.exec('begin');
  if (schema === 11) {
    const models: Record<string, unknown> = {};
    for (const t of data.notetypes) models[t.id] = { id: String(t.id), name: t.name, type: t.kind, css: t.css, flds: t.fields.map((name, ord) => ({ name, ord })), tmpls: t.templates.map((x, ord) => ({ name: x.name, ord, qfmt: x.qfmt, afmt: x.afmt })) };
    const decks: Record<string, unknown> = {};
    for (const d of data.decks) decks[d.id] = { id: d.id, name: d.name, dyn: 0 };
    db.prepare('insert into col values (1,?,?,?,?,0,0,0,?,?,?,?,?)').run(data.crt, 1_700_000_000_000, 1_700_000_000_000, ver, '{}', JSON.stringify(models), JSON.stringify(decks), '{}', '{}');
  } else {
    db.prepare("insert into col values (1,?,?,?,?,0,0,0,'','','','','')").run(data.crt, 1_700_000_000_000, 1_700_000_000_000, ver);
    db.exec('create table fields (ntid integer not null, ord integer not null, name text not null collate nocase, config blob not null, primary key (ntid, ord)) without rowid');
    db.exec('create table templates (ntid integer not null, ord integer not null, name text not null collate nocase, mtime_secs integer not null, usn integer not null, config blob not null, primary key (ntid, ord)) without rowid');
    db.exec('create table notetypes (id integer not null primary key, name text not null collate nocase, mtime_secs integer not null, usn integer not null, config blob not null)');
    db.exec('create table decks (id integer primary key not null, name text not null collate nocase, mtime_secs integer not null, usn integer not null, common blob not null, kind blob not null)');
    db.exec('create unique index idx_fields_name_ntid on fields (name, ntid); create unique index idx_templates_name_ntid on templates (name, ntid); create unique index idx_notetypes_name on notetypes (name); create unique index idx_decks_name on decks (name)');
    for (const t of data.notetypes) {
      db.prepare('insert into notetypes values (?,?,?,?,?)').run(t.id, t.name, 1_700_000_000, -1, encodeNotetypeConfig({ kind: t.kind, css: t.css }));
      t.fields.forEach((name, ord) => db.prepare('insert into fields values (?,?,?,?)').run(t.id, ord, name, Buffer.alloc(0)));
      t.templates.forEach((x, ord) => db.prepare('insert into templates values (?,?,?,?,?,?)').run(t.id, ord, x.name, 1_700_000_000, -1, encodeTemplateConfig(x)));
    }
    for (const d of data.decks) db.prepare('insert into decks values (?,?,?,?,?,?)').run(d.id, d.name.split('::').join(FS), 1_700_000_000, -1, Buffer.alloc(0), Buffer.alloc(0));
    // Anki declares `COLLATE unicase` (a collation its own build registers) on these columns; the schema text is made to say so too.
    db.exec('pragma writable_schema=on');
    db.exec("update sqlite_master set sql=replace(sql,'NOCASE','unicase') where sql like '%NOCASE%' or sql like '%nocase%'; update sqlite_master set sql=replace(sql,'nocase','unicase') where sql like '%nocase%'");
    db.exec('pragma writable_schema=off');
  }
  const insertNote = db.prepare('insert into notes values (?,?,?,?,?,?,?,?,?,?,?)');
  for (const n of data.notes) {
    const first = n.fields[0] ?? '';
    insertNote.run(n.id, n.guid, n.mid, n.mod, -1, n.tags, n.fields.join(FS), first, Number.parseInt(sha1(Buffer.from(first)).slice(0, 8), 16), 0, '');
  }
  const insertCard = db.prepare('insert into cards values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  for (const c of data.cards) insertCard.run(c.id, c.nid, c.did, c.ord, 1_700_000_000, -1, c.type, c.queue, c.due, c.ivl, c.factor, c.reps, c.lapses, 0, 0, c.odid ?? 0, 0, '');
  const insertRev = db.prepare('insert into revlog values (?,?,?,?,?,?,?,?,?)');
  for (const r of data.revlog) insertRev.run(r.id, r.cid, -1, r.ease, r.ivl, r.lastIvl, r.factor, r.time, r.type);
  if (bulkRevlog > 0) db.exec(`WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x<${bulkRevlog}) INSERT INTO revlog SELECT 2000000000000+x, 4001, -1, 3, 1, 0, 2500, 3000, 1 FROM c`);
  if (extraSql !== '') db.exec(extraSql);
  db.exec('commit');
  db.close();
  return file;
}

export type PackageFormat = 'legacy1' | 'legacy2' | 'latest';
const zstd = (b: Uint8Array): Buffer => zstdCompressSync(b);

/** The zip entries of a package. `dir` is a scratch directory the collection files are built in. */
export function packageEntries(format: PackageFormat, data: FxData, dir: string, dbOptions: Omit<BuildDbOptions, 'schema'> = {}): ZipEntrySpec[] {
  const entries: ZipEntrySpec[] = [];
  const dbPath = path.join(dir, `fx-${format}-${Math.random().toString(36).slice(2)}.db`);
  if (format === 'legacy1' || format === 'legacy2') {
    const real = format === 'legacy1' ? 'collection.anki2' : 'collection.anki21';
    if (format === 'legacy2') entries.push({ name: 'meta', data: Buffer.from(encodePackageMetadata(PACKAGE_VERSION.LEGACY_2)) });
    entries.push({ name: real, data: readFileSync(buildDb(dbPath, data, { schema: 11, ...dbOptions })), method: 8 });
    if (format === 'legacy2') {
      // The stub Anki writes for old clients: a note that says "please update".
      const stub: FxData = { ...sampleData(), notes: [{ id: 1, guid: 'stub', mid: 1001, mod: 1, tags: '', fields: ['Please update to the latest Anki version, then import the .colpkg/.apkg file again.', ''] }], cards: [{ id: 1, nid: 1, did: 1, ord: 0, type: 0, queue: 0, due: 1, ivl: 0, factor: 0, reps: 0, lapses: 0, odid: 0 }], revlog: [] };
      entries.push({ name: 'collection.anki2', data: readFileSync(buildDb(`${dbPath}.stub`, stub, { schema: 11 })), method: 8 });
    }
    const map: Record<string, string> = {};
    data.media.forEach((m, i) => { map[String(i)] = m.name; entries.push({ name: String(i), data: m.bytes, method: 0 }); });
    entries.push({ name: 'media', data: Buffer.from(JSON.stringify(map)), method: 8 });
  } else {
    entries.push({ name: 'meta', data: Buffer.from(encodePackageMetadata(PACKAGE_VERSION.LATEST)) });
    entries.push({ name: 'collection.anki21b', data: zstd(readFileSync(buildDb(dbPath, data, { schema: 18, ...dbOptions }))), method: 0 });
    data.media.forEach((m, i) => entries.push({ name: String(i), data: zstd(m.bytes), method: 0 }));
    entries.push({ name: 'media', data: zstd(encodeMediaEntries(data.media.map((m) => ({ name: m.name, size: m.bytes.length, sha1: sha1(m.bytes) })))), method: 0 });
  }
  return entries;
}

export const buildPackage = (format: PackageFormat, data: FxData, dir: string): Buffer => buildZip(packageEntries(format, data, dir));

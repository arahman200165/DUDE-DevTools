// Anki .apkg / .colpkg parser prototype (32-SS5 spike 1005, PD-250). STAGED and BOUNDED:
//   stageApkg(input, stagingDir)  reads the package, writes ONLY inside stagingDir (names generated here, never derived from an entry name), returns a Staged object
//   staged.preview()              counts and a few records, no writes
//   staged.commit(sink)           the ONLY thing that calls the caller's sink (new items/media); nothing is written to the library before it
//   staged.discard()              removes the staging directory
// Reuses unmodified from the SS3 import framework (PD-197): `openImportArchive` (fflate streaming reader with path rules, duplicate refusal, per-entry and total caps, ratio guard),
// `htmlToMarkdown` + `precheckHtml` (the allowlist converter: text and Markdown only, never HTML), and `node:sqlite` (the Hub's SQLite). Never executes a template, script or style, never renders HTML.
// Formats: legacy collection.anki2 / collection.anki21 (schema 11, JSON models/decks) and the Anki >= 2.1.50 default collection.anki21b (zstd SQLite schema 18 + protobuf meta + zstd media map).
import { createReadStream, createWriteStream, statSync, openSync, readSync, writeSync, closeSync, mkdirSync, rmSync, renameSync, readFileSync, appendFileSync, writeFileSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { DatabaseSync, constants as SQ } from 'node:sqlite';
import { openImportArchive, ArchiveRefusedError, htmlToMarkdown, precheckHtml } from '../out/hub-reuse.mjs';
import { decodePackageMetadata, decodeMediaEntries, notetypeKind, templateFormats, PACKAGE_VERSION, ProtoError } from './proto.mjs';

const MiB = 1024 * 1024;
export const APKG_LIMITS = {
  compressedBytes: 200 * MiB,   // PD-250
  expandedBytes: 500 * MiB,     // PD-250: everything written to staging, after zip and zstd
  notes: 50_000,                // PD-250
  mediaFiles: 10_000,           // PD-250
  cards: 250_000,               // proposed (5 per note on average)
  reviews: 2_000_000,           // proposed
  mediaFileBytes: 100 * MiB,    // proposed
  jsonBytes: 16 * MiB,          // col.models / col.decks / the legacy media map
  fieldBytes: 1 * MiB,          // one note's fields
  zipEntries: 10_100,           // media files + collection candidates + meta/media + slack
  centralDirectoryBytes: 16 * MiB,
  ratio: 100, ratioFloorBytes: 8 * MiB, // 100 (the SS3 default is 250): a real SQLite collection compresses 3 to 10 times; the zero-stream bomb is stopped at about 60 MB staged instead of 148 MB
  schemaObjects: 64, notetypes: 2_000, decks: 20_000,
  sqliteHeapBytes: 256 * MiB,
  wallMs: 120_000,
};

export const REFUSALS = ['too-large-compressed', 'malformed-zip', 'zip-unsupported', 'zip-encrypted', 'zip-symlink', 'too-many-entries', 'declared-too-large', 'unsafe-path', 'duplicate-path', 'entry-too-large', 'too-large', 'ratio', 'too-deep',
  'meta-invalid', 'package-too-new', 'no-collection', 'media-map-invalid', 'too-many-media', 'sqlite-malformed', 'sqlite-too-large', 'sqlite-hostile-schema', 'sqlite-not-anki', 'schema-too-new', 'schema-unsupported', 'too-many-notes', 'too-many-cards', 'too-many-reviews', 'timeout', 'aborted'];
const MESSAGES = { 'too-large-compressed': 'The package is larger than the import limit.', 'malformed-zip': 'The package is damaged or is not a ZIP file.', 'zip-unsupported': 'The package uses a ZIP feature the import does not support.', 'zip-encrypted': 'The package is encrypted.', 'zip-symlink': 'The package contains a symbolic link.', 'too-many-entries': 'The package holds more files than the import limit.', 'declared-too-large': 'The package declares more content than the import limit.',
  'unsafe-path': 'The package holds a file with an unsafe path.', 'duplicate-path': 'The package holds the same path twice.', 'entry-too-large': 'A file in the package is larger than the import limit.', 'too-large': 'The package expands to more than the import limit.', ratio: 'The package compresses suspiciously well and was refused.', 'too-deep': 'The package nests folders deeper than the import limit.',
  'meta-invalid': 'The package metadata is not valid.', 'package-too-new': 'The package was made by a newer Anki than this import understands.', 'no-collection': 'The package holds no collection.', 'media-map-invalid': 'The package media list is not valid.', 'too-many-media': 'The package holds more media files than the import limit.', 'sqlite-malformed': 'The collection database is damaged.', 'sqlite-too-large': 'The collection database is larger than the import limit.',
  'sqlite-hostile-schema': 'The collection database has an unexpected structure and was refused.', 'sqlite-not-anki': 'The collection database is not an Anki collection.', 'schema-too-new': 'The collection uses a newer Anki schema than this import understands.', 'schema-unsupported': 'The collection uses an Anki schema this import does not support.', 'too-many-notes': 'The package holds more notes than the import limit.', 'too-many-cards': 'The package holds more cards than the import limit.', 'too-many-reviews': 'The package holds more review history than the import limit.', timeout: 'The import took too long and was stopped.', aborted: 'The import was cancelled.' };
export class ApkgRefused extends Error { constructor(reason) { super(MESSAGES[reason] ?? 'The package was refused.'); this.name = 'ApkgRefused'; this.reason = reason; } }
const ZIP_REASON = { 'too-large': 'too-large', 'entry-too-large': 'entry-too-large', 'too-many-entries': 'too-many-entries', 'too-deep': 'too-deep', 'unsafe-path': 'unsafe-path', 'duplicate-path': 'duplicate-path', ratio: 'ratio', malformed: 'malformed-zip', unsupported: 'zip-unsupported' };

// ---------------------------------------------------------------------------------------------------------------------------------- zip pre-inspection (central directory, bounded)
/** Reads the central directory (at most `centralDirectoryBytes`) for the checks a stream cannot make: symlinks, encryption, ZIP64, declared sizes. The streaming reader stays the truth for what is actually produced. */
export function inspectZip(file, L) {
  const size = statSync(file).size; if (size < 22) throw new ApkgRefused('malformed-zip');
  const fd = openSync(file, 'r');
  try {
    const tailLen = Math.min(size, 22 + 65_535); const tail = Buffer.alloc(tailLen); readSync(fd, tail, 0, tailLen, size - tailLen);
    let at = -1; for (let i = tailLen - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50 && i + 22 + tail.readUInt16LE(i + 20) === tailLen) { at = i; break; }
    if (at < 0) throw new ApkgRefused('malformed-zip');
    const count = tail.readUInt16LE(at + 10), cdSize = tail.readUInt32LE(at + 12), cdOffset = tail.readUInt32LE(at + 16);
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new ApkgRefused('zip-unsupported');
    if (count > L.zipEntries) throw new ApkgRefused('too-many-entries');
    if (cdSize > L.centralDirectoryBytes || cdOffset + cdSize > size) throw new ApkgRefused('malformed-zip');
    const cd = Buffer.alloc(cdSize); readSync(fd, cd, 0, cdSize, cdOffset);
    let p = 0, declared = 0; const names = new Set();
    for (let e = 0; e < count; e++) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) throw new ApkgRefused('malformed-zip');
      const madeBy = cd.readUInt16LE(p + 4) >> 8, flags = cd.readUInt16LE(p + 8), usize = cd.readUInt32LE(p + 24), nlen = cd.readUInt16LE(p + 28), elen = cd.readUInt16LE(p + 30), clen = cd.readUInt16LE(p + 32), attrs = cd.readUInt32LE(p + 38);
      if (p + 46 + nlen + elen + clen > cd.length) throw new ApkgRefused('malformed-zip');
      const name = cd.subarray(p + 46, p + 46 + nlen).toString('latin1');
      if (flags & 1) throw new ApkgRefused('zip-encrypted');
      if (madeBy === 3 && ((attrs >>> 16) & 0xf000) === 0xa000) throw new ApkgRefused('zip-symlink');
      if (names.has(name)) throw new ApkgRefused('duplicate-path'); names.add(name);
      declared += usize; if (declared > L.expandedBytes * 4) throw new ApkgRefused('declared-too-large');
      p += 46 + nlen + elen + clen;
    }
    return { entries: count, declaredBytes: declared };
  } finally { closeSync(fd); }
}

// ---------------------------------------------------------------------------------------------------------------------------------- staging writer
class Stage {
  constructor(dir, L) { this.dir = path.resolve(dir); this.L = L; this.used = 0; this.peak = 0; this.deadline = Date.now() + L.wallMs; mkdirSync(this.dir, { recursive: true }); mkdirSync(path.join(this.dir, 'db')); mkdirSync(path.join(this.dir, 'media')); }
  /** The one place a path is built: a fixed relative name from this module's own generators, checked to be inside the staging directory. */
  at(rel) { const p = path.resolve(this.dir, rel); if (!p.startsWith(this.dir + path.sep)) throw new Error('staging path escape'); return p; }
  take(n) { this.used += n; if (this.used > this.peak) this.peak = this.used; if (this.used > this.L.expandedBytes) throw new ApkgRefused('too-large'); if (Date.now() > this.deadline) throw new ApkgRefused('timeout'); }
  release(n) { this.used -= n; }
  /** Writes an async iterable of bytes to `rel`; counts against the expanded budget and `cap`. Returns the byte count. */
  async write(rel, source, cap) {
    let n = 0; const self = this;
    async function* guarded() { for await (const chunk of source) { n += chunk.byteLength; if (n > cap) throw new ApkgRefused('entry-too-large'); self.take(chunk.byteLength); yield chunk; } }
    await pipeline(Readable.from(guarded()), createWriteStream(this.at(rel), { flags: 'wx' })); return n;
  }
  /** Like `write` for a zstd frame: decodes with a window cap, a byte cap and a ratio guard. */
  async writeZstd(rel, source, cap) {
    let input = 0, out = 0; const self = this, L = this.L;
    async function* counted() { for await (const chunk of source) { input += chunk.byteLength; yield chunk; } }
    const guard = new Transform({ transform(chunk, _e, cb) { out += chunk.length; try { if (out > cap) throw new ApkgRefused('entry-too-large'); self.take(chunk.length); if (out > L.ratioFloorBytes && out / Math.max(1, input) > L.ratio) throw new ApkgRefused('ratio'); cb(null, chunk); } catch (e) { cb(e); } } });
    try { await pipeline(Readable.from(counted()), zlib.createZstdDecompress({ params: { [zlib.constants.ZSTD_d_windowLogMax]: 26 } }), guard, createWriteStream(this.at(rel), { flags: 'wx' })); }
    catch (e) { if (e instanceof ApkgRefused) throw e; throw new ApkgRefused('malformed-zip'); }
    return out;
  }
  async *file(rel) { yield* createReadStream(this.at(rel)); }
}

const sha1Hex = (b) => createHash('sha1').update(b).digest('hex');
const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd];
const DB_NAMES = new Set(['collection.anki2', 'collection.anki21', 'collection.anki21b']);
const MEDIA_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'video/webm', pdf: 'application/pdf' };
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** A display name that is safe on every platform. The archive's own string is never used as a path; this is only the name the attachment shows. */
export function safeMediaName(raw) {
  if (typeof raw !== 'string') return null;
  let n = raw.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\ufeff]/g, '').replace(/[\\/:*?"<>|]/g, '_');
  n = n.replace(/^[.\s]+|[.\s]+$/g, ''); if (n.length > 120) n = n.slice(0, 120);
  if (n === '' || n === '..') return null; if (RESERVED.test(n)) n = '_' + n;
  return n;
}
const mediaTypeOf = (name) => MEDIA_TYPES[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';

// ---------------------------------------------------------------------------------------------------------------------------------- SQLite (read-only, defensive)
/**
 * Anki >= 2.1.50 declares `COLLATE unicase` (a collation its own Rust build registers) on notetypes, fields, templates and decks. Plain SQLite (and node:sqlite, which has no API to register a collation)
 * then fails on those tables ("no such collation sequence: unicase", "no query solution"). The staged copy is ours, so before it is opened this rewrites the schema TEXT in place, same length, to
 * `BINARY ` (the sqlite_master btree is walked from page 1; only its leaf pages are touched, never row data). Row order of those small tables is by primary key, so nothing depends on the collation.
 * The file is never opened writable by SQLite, and an unexpected btree shape is a refusal.
 */
export function patchUnicase(file) {
  const fd = openSync(file, 'r+'); const size = statSync(file).size;
  try {
    const head = Buffer.alloc(100); readSync(fd, head, 0, 100, 0); let page = head.readUInt16BE(16); if (page === 1) page = 65536; const pages = Math.floor(size / page);
    const needle = Buffer.from('unicase'), repl = Buffer.from('BINARY '); let visited = 0, patched = 0; const todo = [1];
    while (todo.length) {
      const no = todo.pop(); if (++visited > 2000 || no < 1 || no > pages) throw new ApkgRefused('sqlite-malformed');
      const buf = Buffer.alloc(page); readSync(fd, buf, 0, page, (no - 1) * page); const h = no === 1 ? 100 : 0; const type = buf[h];
      if (type === 0x05) { const cells = buf.readUInt16BE(h + 3); todo.push(buf.readUInt32BE(h + 8)); for (let i = 0; i < cells; i++) todo.push(buf.readUInt32BE(buf.readUInt16BE(h + 12 + 2 * i))); }
      else if (type === 0x0d) { let at = 0, hit = false; const lower = Buffer.from(buf.toString('latin1').toLowerCase(), 'latin1'); while ((at = lower.indexOf(needle, at)) >= 0) { repl.copy(buf, at); at += 7; hit = true; patched++; } if (hit) { const w = Buffer.alloc(page); buf.copy(w); writeSync(fd, w, 0, page, (no - 1) * page); } }
      else throw new ApkgRefused('sqlite-malformed');
    }
    return patched;
  } finally { closeSync(fd); }
}

const ALLOWED_TABLES = new Set(['col', 'notes', 'cards', 'revlog', 'notetypes', 'fields', 'templates', 'decks', 'sqlite_master', 'sqlite_schema']);
const KNOWN_TABLES = new Set([...ALLOWED_TABLES, 'graves', 'deck_config', 'config', 'tags', 'sqlite_stat1', 'sqlite_stat4', 'sqlite_sequence']);
const ALLOWED_FUNCTIONS = new Set(['count', 'length', 'min', 'max', 'typeof']);

function checkHeader(file, L) {
  const size = statSync(file).size; if (size < 512) throw new ApkgRefused('sqlite-malformed');
  const fd = openSync(file, 'r'); const h = Buffer.alloc(100); try { readSync(fd, h, 0, 100, 0); } finally { closeSync(fd); }
  if (h.toString('latin1', 0, 16) !== 'SQLite format 3\0') throw new ApkgRefused('sqlite-malformed');
  let page = h.readUInt16BE(16); if (page === 1) page = 65536; if (page < 512 || page > 65536 || (page & (page - 1)) !== 0) throw new ApkgRefused('sqlite-malformed');
  const pages = h.readUInt32BE(28); const enc = h.readUInt32BE(56), fmt = h.readUInt32BE(44);
  if (pages * page > L.expandedBytes) throw new ApkgRefused('sqlite-too-large');            // a page-count bomb: the header claims more than the budget
  if (pages > Math.floor(size / page)) throw new ApkgRefused('sqlite-malformed');            // ... or more than the file holds
  if (fmt < 1 || fmt > 4 || enc < 1 || enc > 3) throw new ApkgRefused('sqlite-malformed');
  return { pageSize: page, pages, size };
}

/** The header check as a boolean (used before the schema patch so a non-SQLite file is refused by `openCollection`'s own message, not by the patcher). */
function checkHeaderOk(file, L) { try { checkHeader(file, L); return true; } catch { return false; } }

/** Opens a staged collection read-only with every defensive switch SQLite offers, checks the schema, and returns the handle. The caller closes it. */
export function openCollection(file, L) {
  const hdr = checkHeader(file, L);
  let db;
  try { db = new DatabaseSync(file, { readOnly: true, defensive: true, allowExtension: false, enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: false, timeout: 0 }); } catch { throw new ApkgRefused('sqlite-malformed'); }
  try {
    db.enableDefensive?.(true);
    // no code in the schema may run: no trusted-schema functions, no writes, no mmap, bounded heap and page count
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA mmap_size=0; PRAGMA cell_size_check=ON');
    db.exec(`PRAGMA hard_heap_limit=${L.sqliteHeapBytes}; PRAGMA max_page_count=${Math.max(1, hdr.pages)}`);
    let objects = 0; const tables = new Set();
    try {
      for (const r of db.prepare('SELECT type, name, sql FROM sqlite_master').iterate()) {
        if (++objects > L.schemaObjects) throw new ApkgRefused('sqlite-hostile-schema');
        const sql = typeof r.sql === 'string' ? r.sql : '';
        if (r.type === 'trigger' || r.type === 'view') throw new ApkgRefused('sqlite-hostile-schema');
        if (r.type === 'table') {
          if (/^\s*create\s+virtual\s/i.test(sql)) throw new ApkgRefused('sqlite-hostile-schema');
          if (ALLOWED_TABLES.has(String(r.name)) && /\bgenerated\b|\bas\s*\(/i.test(sql)) throw new ApkgRefused('sqlite-hostile-schema'); // generated columns would run expressions on read
          tables.add(String(r.name));
        } else if (r.type !== 'index') throw new ApkgRefused('sqlite-hostile-schema');
      }
    } catch (e) { if (e instanceof ApkgRefused) throw e; throw new ApkgRefused('sqlite-malformed'); }
    for (const t of ['col', 'notes', 'cards', 'revlog']) if (!tables.has(t)) throw new ApkgRefused('sqlite-not-anki');
    // from here on only SELECTs of the Anki tables with a short list of functions are authorised
    db.setAuthorizer((action, a1, a2) => {
      if (action === SQ.SQLITE_SELECT) return SQ.SQLITE_OK;
      if (action === SQ.SQLITE_READ) return ALLOWED_TABLES.has(String(a1)) ? SQ.SQLITE_OK : SQ.SQLITE_DENY;
      if (action === SQ.SQLITE_FUNCTION) return ALLOWED_FUNCTIONS.has(String(a2).toLowerCase()) ? SQ.SQLITE_OK : SQ.SQLITE_DENY;
      return SQ.SQLITE_DENY;
    });
    return { db, tables, hdr };
  } catch (e) { try { db.close(); } catch { /* ignore */ } throw e instanceof ApkgRefused ? e : new ApkgRefused('sqlite-malformed'); }
}

// ---------------------------------------------------------------------------------------------------------------------------------- HTML field -> Markdown
let linkedomPromise = null;
const getLinkedom = () => (linkedomPromise ??= import('linkedom'));
const IMG_TAG = /<img\b[^>]*>/gi, SRC_ATTR = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i, SOUND = /\[sound:([^\]\n]{1,255})\]/g;
function decodeName(s) { try { return decodeURIComponent(s); } catch { return s; } }

/** Converts one Anki field to Markdown. `media` maps a file name to its staged index; referenced names are added to `used`. Returns { text, dropped } (dropped = the field was too complex and is empty). */
async function fieldToMarkdown(html, media, used) {
  if (html.length === 0) return { text: '', dropped: false };
  const images = new Map(); let k = 0;
  let src = html.replace(IMG_TAG, (tag) => {
    const m = SRC_ATTR.exec(tag); const name = m ? decodeName(m[1] ?? m[2] ?? m[3] ?? '') : ''; const idx = media.get(name);
    if (idx === undefined) return tag; // an unknown or remote source: the converter drops it (relative) or turns it into a link (http/https), it never loads it
    used.add(idx); const cid = `i${k++}`; images.set(cid, { href: `media:${idx}`, name: media.names.get(idx) ?? name }); return `<img src="cid:${cid}" alt="">`;
  });
  src = src.replace(SOUND, (_m, nm) => { const idx = media.get(decodeName(nm)); if (idx === undefined) return ''; used.add(idx); const cid = `a${k++}`; images.set(cid, { href: `media-audio:${idx}`, name: media.names.get(idx) ?? nm }); return `<img src="cid:${cid}" alt="">`; });
  if (!precheckHtml(src).ok) return { text: '', dropped: true };
  const { parseHTML } = await getLinkedom(); const { document } = parseHTML(`<!doctype html><html><body>${src}</body></html>`);
  let text = htmlToMarkdown(document.body, { cidImages: images }).trim();
  text = text.replace(/\[image: ([^\]]*)\]\(media-audio:(\d+)\)/g, '[audio: $1](media:$2)');
  return { text, dropped: false };
}

// ---------------------------------------------------------------------------------------------------------------------------------- the parser
class Report {
  constructor() { this.counts = Object.create(null); }
  add(code, n = 1) { this.counts[code] = (this.counts[code] ?? 0) + n; }
  toJSON() { return { ...this.counts }; }
}
const POS_INT = /^\d{1,6}$/;

function parseJsonObject(text, L) {
  if (text.length > L.jsonBytes) throw new ApkgRefused('media-map-invalid');
  let v; try { v = JSON.parse(text); } catch { throw new ApkgRefused('media-map-invalid'); }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new ApkgRefused('media-map-invalid');
  return v;
}

export async function stageApkg(inputPath, stagingDir, options = {}) {
  const L = { ...APKG_LIMITS, ...options.limits }; const report = new Report(); const signal = options.signal;
  const size = statSync(inputPath).size; if (size > L.compressedBytes) throw new ApkgRefused('too-large-compressed');
  const stage = new Stage(stagingDir, L);
  try {
    inspectZip(inputPath, L);
    let archive;
    try { archive = await openImportArchive(createReadStream(inputPath), { limits: { maxTotalBytes: L.expandedBytes, maxEntryBytes: L.expandedBytes, maxEntries: L.zipEntries, maxRatio: L.ratio, ratioFloorBytes: L.ratioFloorBytes, maxPathDepth: 4, maxPathLength: 256 } }); }
    catch (e) { throw e instanceof ArchiveRefusedError ? new ApkgRefused(ZIP_REASON[e.reason] ?? 'malformed-zip') : e; }
    if (archive.kind !== 'zip') throw new ApkgRefused('malformed-zip');

    let metaVersion = null, mediaMapRaw = null; const dbs = new Set(); const mediaFiles = new Map(); let mediaCount = 0;
    try {
      for await (const entry of archive.entries()) {
        if (signal?.aborted) throw new ApkgRefused('aborted');
        const name = entry.path;
        if (name === 'meta') { try { metaVersion = decodePackageMetadata(await entry.bytes(4096)); } catch (e) { if (e instanceof ArchiveRefusedError) throw e; throw new ApkgRefused('meta-invalid'); } }
        else if (name === 'media') { try { mediaMapRaw = await entry.bytes(L.jsonBytes); } catch (e) { if (e instanceof ArchiveRefusedError && e.reason === 'entry-too-large') throw new ApkgRefused('media-map-invalid'); throw e; } stage.take(mediaMapRaw.length); }
        else if (DB_NAMES.has(name)) {
          if (name === 'collection.anki21b') { await stage.writeZstd('db/collection.anki21b', entry.body(), L.expandedBytes); if (checkHeaderOk(stage.at('db/collection.anki21b'), L)) patchUnicase(stage.at('db/collection.anki21b')); } else await stage.write(`db/${name}`, entry.body(), L.expandedBytes);
          dbs.add(name);
        } else if (POS_INT.test(name)) {
          if (++mediaCount > L.mediaFiles) throw new ApkgRefused('too-many-media');
          const idx = Number(name); await stage.write(`media/${idx}.raw`, entry.body(), L.mediaFileBytes * 2); mediaFiles.set(idx, true);
        } else { report.add('unknown-entry'); for await (const c of entry.body()) void c; }
      }
    } catch (e) { if (e instanceof ArchiveRefusedError) throw new ApkgRefused(ZIP_REASON[e.reason] ?? 'malformed-zip'); throw e; }

    // which collection, which media format
    let version = metaVersion;
    if (version === null || version === PACKAGE_VERSION.UNKNOWN) version = dbs.has('collection.anki21') ? PACKAGE_VERSION.LEGACY_2 : dbs.has('collection.anki2') ? PACKAGE_VERSION.LEGACY_1 : dbs.has('collection.anki21b') ? PACKAGE_VERSION.LATEST : 0;
    if (version > PACKAGE_VERSION.LATEST) throw new ApkgRefused('package-too-new');
    const dbName = { 1: 'collection.anki2', 2: 'collection.anki21', 3: 'collection.anki21b' }[version];
    if (!dbName || !dbs.has(dbName)) throw new ApkgRefused('no-collection');
    const latest = version === PACKAGE_VERSION.LATEST;

    // media map -> index => safe display name (never a path)
    const names = new Map(); const mediaByName = new Map(); const mediaMeta = new Map(); mediaByName.names = names;
    if (mediaMapRaw !== null) {
      if (latest) {
        let list; try { const buf = await zlibZstd(mediaMapRaw, L); list = decodeMediaEntries(buf, L.mediaFiles); } catch (e) { if (e instanceof ApkgRefused) throw e; if (e instanceof RangeError) throw new ApkgRefused('too-many-media'); throw new ApkgRefused('media-map-invalid'); }
        list.forEach((m, i) => { const idx = m.legacyIndex ?? i; const nm = safeMediaName(m.name); if (nm === null) { report.add('media-name-dropped'); return; } if (nm !== m.name) report.add('media-renamed'); names.set(idx, nm); mediaByName.set(m.name, idx); mediaMeta.set(idx, m); });
      } else {
        const obj = parseJsonObject(mediaMapRaw.toString('utf8'), L); const keys = Object.keys(obj);
        if (keys.length > L.mediaFiles) throw new ApkgRefused('too-many-media');
        for (const key of keys) { // own enumerable keys only; a Map, never assignment into an object, so `__proto__` and `constructor` keys are inert
          if (!POS_INT.test(key)) { report.add('media-map-key-ignored'); continue; }
          const nm = safeMediaName(obj[key]); if (nm === null) { report.add('media-name-dropped'); continue; } if (nm !== obj[key]) report.add('media-renamed'); names.set(Number(key), nm); mediaByName.set(obj[key], Number(key));
        }
      }
    }
    // finalize media files: legacy raw -> bin, latest zstd decode (bounded) with size and SHA-1 check
    for (const idx of [...mediaFiles.keys()]) {
      const raw = `media/${idx}.raw`, bin = `media/${idx}.bin`;
      if (!names.has(idx)) { rmSync(stage.at(raw)); report.add('media-unmapped'); continue; }
      if (latest) {
        const rawSize = statSync(stage.at(raw)).size; let out;
        try { out = await stage.writeZstd(bin, createReadStream(stage.at(raw)), L.mediaFileBytes); } catch (e) { if (e instanceof ApkgRefused && (e.reason === 'entry-too-large' || e.reason === 'ratio' || e.reason === 'too-large' || e.reason === 'timeout')) throw e; rmSync(stage.at(bin), { force: true }); rmSync(stage.at(raw)); stage.release(rawSize); report.add('media-bad'); names.delete(idx); continue; }
        rmSync(stage.at(raw)); stage.release(rawSize);
        const meta = mediaMeta.get(idx); const data = readFileSync(stage.at(bin));
        if (meta && ((meta.size && meta.size !== out) || (meta.sha1 && meta.sha1 !== sha1Hex(data)))) { rmSync(stage.at(bin)); stage.release(out); report.add('media-bad-hash'); names.delete(idx); }
      } else { renameSync(stage.at(raw), stage.at(bin)); }
    }
    for (const idx of [...names.keys()]) if (!mediaFiles.has(idx)) { names.delete(idx); report.add('media-missing'); }

    // the collection
    const { db } = openCollection(stage.at(`db/${dbName}`), L);
    try { return await readCollection({ db, version, latest, stage, L, report, names, mediaByName, signal }); }
    finally { try { db.close(); } catch { /* ignore */ } }
  } catch (e) { rmSync(stage.dir, { recursive: true, force: true }); if (e && typeof e === 'object') e.peakStagedBytes = stage.peak; throw e; }
}

async function zlibZstd(buf, L) {
  try { return zlib.zstdDecompressSync(buf, { maxOutputLength: L.jsonBytes, params: { [zlib.constants.ZSTD_d_windowLogMax]: 26 } }); }
  catch (e) { if (e?.code === 'ERR_BUFFER_TOO_LARGE') throw new ApkgRefused('media-map-invalid'); throw new ApkgRefused('media-map-invalid'); }
}

const FS = '\x1f';
const CARD_STATE = ['new', 'learning', 'review', 'relearning'];
const REV_KIND = ['learning', 'review', 'relearning', 'filtered', 'manual'];

async function readCollection({ db, version, latest, stage, L, report, names, mediaByName, signal }) {
  const col = db.prepare('SELECT ver, crt FROM col LIMIT 1').get();
  if (!col || !Number.isInteger(col.ver) || !Number.isInteger(col.crt)) throw new ApkgRefused('sqlite-not-anki');
  if (col.ver > 18) throw new ApkgRefused('schema-too-new');
  if ((latest && col.ver !== 18) || (!latest && col.ver !== 11)) throw new ApkgRefused(col.ver < 11 || (col.ver > 11 && col.ver < 18) ? 'schema-unsupported' : 'sqlite-not-anki');
  const one = (sql) => { try { const r = db.prepare(sql).get(); return Number(r.c); } catch { throw new ApkgRefused('sqlite-not-anki'); } };
  const nNotes = one('SELECT count(*) AS c FROM notes'); if (nNotes > L.notes) throw new ApkgRefused('too-many-notes');
  const nCards = one('SELECT count(*) AS c FROM cards'); if (nCards > L.cards) throw new ApkgRefused('too-many-cards');
  const nRev = one('SELECT count(*) AS c FROM revlog'); if (nRev > L.reviews) throw new ApkgRefused('too-many-reviews');

  // note types and decks
  const types = new Map(); const decks = new Map();
  try {
    if (latest) {
      for (const t of db.prepare('SELECT id, name, config FROM notetypes ORDER BY id LIMIT ?').iterate(L.notetypes + 1)) { if (types.size >= L.notetypes) throw new ApkgRefused('sqlite-hostile-schema'); types.set(Number(t.id), { name: String(t.name), kind: notetypeKind(Buffer.from(t.config)) === 1 ? 'cloze' : 'normal', fields: [], templates: [] }); }
      for (const f of db.prepare('SELECT ntid, ord, name FROM fields ORDER BY ntid, ord').iterate()) types.get(Number(f.ntid))?.fields.push(String(f.name));
      for (const x of db.prepare('SELECT ntid, ord, name, config FROM templates ORDER BY ntid, ord').iterate()) { const t = types.get(Number(x.ntid)); if (t) t.templates.push({ name: String(x.name), ...templateFormats(Buffer.from(x.config)) }); }
      for (const d of db.prepare('SELECT id, name FROM decks ORDER BY id LIMIT ?').iterate(L.decks + 1)) { if (decks.size >= L.decks) throw new ApkgRefused('sqlite-hostile-schema'); decks.set(Number(d.id), String(d.name).split(FS).join('::')); }
    } else {
      const row = db.prepare('SELECT length(models) AS lm, length(decks) AS ld FROM col LIMIT 1').get(); if (Number(row.lm) > L.jsonBytes || Number(row.ld) > L.jsonBytes) throw new ApkgRefused('sqlite-hostile-schema');
      const j = db.prepare('SELECT models, decks FROM col LIMIT 1').get(); const models = parseJsonObject(String(j.models), L), dk = parseJsonObject(String(j.decks), L);
      for (const id of Object.keys(models)) { const m = models[id]; if (typeof m !== 'object' || m === null || !/^\d{1,20}$/.test(id)) continue; if (types.size >= L.notetypes) throw new ApkgRefused('sqlite-hostile-schema'); types.set(Number(id), { name: String(m.name ?? ''), kind: m.type === 1 ? 'cloze' : 'normal', fields: (Array.isArray(m.flds) ? m.flds : []).map((f) => String(f?.name ?? '')), templates: (Array.isArray(m.tmpls) ? m.tmpls : []).map((x) => ({ name: String(x?.name ?? ''), qfmt: String(x?.qfmt ?? ''), afmt: String(x?.afmt ?? '') })) }); }
      for (const id of Object.keys(dk)) { if (decks.size >= L.decks) throw new ApkgRefused('sqlite-hostile-schema'); decks.set(Number(id), String(dk[id]?.name ?? '')); }
    }
  } catch (e) { if (e instanceof ApkgRefused) throw e; if (e instanceof ProtoError) throw new ApkgRefused('sqlite-malformed'); throw new ApkgRefused('sqlite-not-anki'); }

  const classify = (t) => {
    if (!t) return { kind: 'basic', other: true };
    if (t.kind === 'cloze') return { kind: 'cloze', other: false };
    const [f0, f1] = t.fields; const mentions = (tmpl, f) => f !== undefined && tmpl.includes(`{{${f}}}`);
    if (t.fields.length === 2 && t.templates.length === 1) return { kind: 'basic', other: false };
    if (t.fields.length === 2 && t.templates.length === 2 && mentions(t.templates[0].qfmt, f0) && mentions(t.templates[1].qfmt, f1) && !mentions(t.templates[1].qfmt, f0)) return { kind: 'reversed', other: false };
    return { kind: 'basic', other: true };
  };

  // cards by note (bounded by the card cap), revlog by card
  const cardsByNote = new Map(); let orphanCards = 0; const noteIds = new Set(); // (note ids are read next; orphan = card whose note is missing)
  for (const c of db.prepare('SELECT id, nid, did, ord, type, queue, due, ivl, factor, reps, lapses, odid FROM cards ORDER BY id').iterate()) {
    const nid = Number(c.nid); let list = cardsByNote.get(nid); if (!list) cardsByNote.set(nid, (list = [])); list.push({ id: Number(c.id), did: Number(c.did), odid: Number(c.odid), ord: Number(c.ord), type: Number(c.type), queue: Number(c.queue), due: Number(c.due), ivl: Number(c.ivl), factor: Number(c.factor), reps: Number(c.reps), lapses: Number(c.lapses) });
  }
  const cardIndex = new Map(); for (const [nid, list] of cardsByNote) for (const c of list) cardIndex.set(c.id, { nid, ord: c.ord });
  const reviewsByCard = new Map(); let reviewsKept = 0;
  for (const r of db.prepare('SELECT id, cid, ease, ivl, lastIvl, factor, time, type FROM revlog ORDER BY id').iterate()) {
    const cid = Number(r.cid); const where = cardIndex.get(cid);
    if (!where) { report.add('revlog-orphan'); continue; }
    const ease = Number(r.ease), type = Number(r.type);
    if (ease < 1 || ease > 4 || type === 4) { report.add('revlog-manual-skipped'); continue; }
    let list = reviewsByCard.get(cid); if (!list) reviewsByCard.set(cid, (list = []));
    list.push({ at: new Date(Number(r.id)).toISOString(), rating: ease, kind: REV_KIND[type] ?? 'review', intervalDays: Number(r.ivl) > 0 ? Number(r.ivl) : null, intervalSeconds: Number(r.ivl) < 0 ? -Number(r.ivl) : null, lastIntervalDays: Number(r.lastIvl) > 0 ? Number(r.lastIvl) : null, easePermille: Number(r.factor) || null, durationMs: Math.min(Math.max(0, Number(r.time)), 3_600_000) });
    reviewsKept++;
  }

  // notes -> staged records (items.jsonl) one at a time
  const itemsFile = stage.at('items.jsonl'); writeFileSync(itemsFile, ''); const usedMedia = new Set(); const byType = new Map(); const deckNames = new Set(); let staged = 0, cards = 0, sample = [];
  const noteSql = `SELECT id, guid, mid, tags, length(CAST(flds AS BLOB)) AS fl, CASE WHEN length(CAST(flds AS BLOB)) <= ${L.fieldBytes} THEN flds ELSE NULL END AS flds FROM notes ORDER BY id`;
  let batch = '';
  for (const n of db.prepare(noteSql).iterate()) {
    if (signal?.aborted) throw new ApkgRefused('aborted'); if (staged % 500 === 0 && Date.now() > stage.deadline) throw new ApkgRefused('timeout');
    const nid = Number(n.id); const cs = cardsByNote.get(nid); cardsByNote.delete(nid);
    if (typeof n.flds !== 'string') { report.add('field-too-large'); continue; }
    if (!cs || cs.length === 0) { report.add('note-without-cards'); continue; }
    const t = types.get(Number(n.mid)); const cls = classify(t); if (cls.other) report.add('note-type-other');
    const parts = n.flds.split(FS); if (parts.length > 64) { report.add('field-too-large'); continue; }
    const fields = []; let dropped = false;
    for (const p of parts) { const r = await fieldToMarkdown(p, mediaByName, usedMedia); fields.push(r.text); dropped ||= r.dropped; }
    if (dropped) report.add('field-too-complex');
    let front = fields[0] ?? '', back = cls.kind === 'cloze' ? (fields[1] ?? '') : fields.slice(1).filter((x) => x !== '').join('\n\n');
    const tags = String(n.tags ?? '').split(/\s+/).filter((x) => x !== '' && x.length <= 120).slice(0, 50);
    const outCards = [];
    for (const c of cs.sort((a, b) => a.ord - b.ord)) {
      if (cls.kind !== 'cloze' && ((cls.kind === 'basic' && c.ord > 0) || (cls.kind === 'reversed' && c.ord > 1))) { report.add('card-dropped-other-template'); continue; }
      const did = c.odid > 0 ? c.odid : c.did; const deck = decks.get(did) ?? 'Default'; deckNames.add(deck);
      const day = 86_400_000; let dueAt = null; if (c.type === 2 || c.queue === 3) dueAt = new Date((col.crt * 1000) + c.due * day).toISOString(); else if (c.type === 1 || c.type === 3) dueAt = new Date(c.due * 1000).toISOString();
      const revs = reviewsByCard.get(c.id) ?? []; reviewsByCard.delete(c.id);
      outCards.push({ ord: c.ord, deck: deck.split('::'), legacy: { state: CARD_STATE[c.type] ?? 'new', suspended: c.queue === -1, buried: c.queue === -2 || c.queue === -3, dueAt: Number.isFinite(Date.parse(dueAt ?? '')) ? dueAt : null, intervalDays: c.ivl > 0 ? c.ivl : null, easePermille: c.factor > 0 ? c.factor : null, reps: c.reps, lapses: c.lapses }, reviews: revs });
      cards++;
    }
    if (outCards.length === 0) { report.add('note-without-cards'); continue; }
    const rec = { sourceId: String(n.guid).slice(0, 512), kind: cls.kind, noteType: (t?.name ?? '').slice(0, 120), front, back, tags, cards: outCards };
    byType.set(rec.noteType, (byType.get(rec.noteType) ?? 0) + 1); staged++;
    if (sample.length < 3) sample.push(rec);
    batch += JSON.stringify(rec) + '\n'; if (batch.length > 1 << 20) { appendFileSync(itemsFile, batch); batch = ''; }
  }
  if (batch) appendFileSync(itemsFile, batch);
  for (const cs of cardsByNote.values()) orphanCards += cs.length; if (orphanCards) report.add('orphan-card', orphanCards);
  // media: which staged files are referenced; unreferenced files are not imported
  const mediaList = []; for (const [idx, nm] of names) { if (!usedMedia.has(idx)) { report.add('media-unreferenced'); rmSync(stage.at(`media/${idx}.bin`), { force: true }); continue; } mediaList.push({ index: idx, name: nm, mediaType: mediaTypeOf(nm), size: statSync(stage.at(`media/${idx}.bin`)).size }); }
  const summary = { version: ['unknown', 'legacy-1 (collection.anki2)', 'legacy-2 (collection.anki21)', 'latest (collection.anki21b)'][version], schema: col.ver, notes: staged, cards, reviews: reviewsKept - [...reviewsByCard.values()].reduce((a, l) => a + l.length, 0), media: mediaList.length, noteTypes: [...byType].map(([name, count]) => ({ name, count })), decks: [...deckNames].sort(), collectionCreated: col.crt, stagedBytes: stage.used, peakStagedBytes: stage.peak, warnings: report.toJSON() };
  return new Staged(stage, summary, mediaList, sample);
}

class Staged {
  constructor(stage, summary, media, sample) { this.stage = stage; this.summary = summary; this.media = media; this.sample = sample; this.committed = false; }
  /** Counts and a few records; nothing is written. */
  preview() { return { ...this.summary, sample: this.sample }; }
  /** The only call that reaches the library: `sink.item(record)` per note in source order, then `sink.media(info, readableStream)` per referenced media file, then `sink.done(report)`. */
  async commit(sink) {
    if (this.committed) throw new Error('already committed'); this.committed = true;
    const text = readFileSync(this.stage.at('items.jsonl'), 'utf8'); let items = 0;
    for (const line of text.split('\n')) { if (line === '') continue; await sink.item(JSON.parse(line)); items++; }
    for (const m of this.media) await sink.media(m, createReadStream(this.stage.at(`media/${m.index}.bin`)));
    await sink.done?.({ ...this.summary, items });
    return { items, media: this.media.length };
  }
  discard() { rmSync(this.stage.dir, { recursive: true, force: true }); }
}

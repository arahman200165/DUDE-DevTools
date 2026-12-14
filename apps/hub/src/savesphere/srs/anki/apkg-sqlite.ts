import { closeSync, openSync, readSync, statSync, writeSync } from 'node:fs';
import { DatabaseSync, constants as SQ } from 'node:sqlite';
import { ApkgRefused } from '@dude-devtools/savesphere-srs/anki';

/**
 * Opening a staged Anki collection safely (32-SS5, Milestone 1019, PD-250, proven on the Milestone 1005 hostile corpus). The database is hostile input:
 *
 * 1. `checkSqliteHeader` reads the 100-byte header BEFORE SQLite sees the file: the magic, a power-of-two page size, a page count that fits both the file and the expanded budget (a page-count bomb claims terabytes),
 *    a known file format and text encoding.
 * 2. `patchUnicase` (Anki schema 18 only). Schema 18 declares `COLLATE unicase`, a collation Anki registers in its own build and `node:sqlite` cannot register, so every statement over those tables fails. The staged copy is
 *    ours, so the schema TEXT is rewritten in place, the same length (`unicase` to `BINARY `, only inside `sqlite_master` leaf pages, never row data of other tables), before the file is opened. Row order of those small
 *    tables is by primary key, so nothing here depends on the collation. An unexpected b-tree shape is a refusal. Verified on synthetic fixtures only: real Anki exports are an OWED-LIVE-PASS.
 * 3. `openCollection` opens READ-ONLY with `defensive`, extension loading off, no foreign keys, no double-quoted string literals, `trusted_schema` off, `query_only`, no mmap, a heap ceiling and a page ceiling, refuses a
 *    schema with a trigger, a view, a virtual table, a generated column on an Anki table, a missing core table or more than `schemaObjects` objects, and only then installs an AUTHORIZER that allows SELECT of the Anki tables
 *    and the functions `count`, `length`, `min`, `max` and `typeof`. Nothing here ever writes to the database, loads an extension or executes a template.
 */
const SCHEMA_OBJECTS_MAX = 64;
const SQLITE_HEAP_BYTES = 256 * 1024 * 1024;

export const ALLOWED_TABLES: ReadonlySet<string> = new Set(['col', 'notes', 'cards', 'revlog', 'notetypes', 'fields', 'templates', 'decks', 'sqlite_master', 'sqlite_schema']);
const ALLOWED_FUNCTIONS: ReadonlySet<string> = new Set(['count', 'length', 'min', 'max', 'typeof']);

export interface SqliteHeader { pageSize: number; pages: number; size: number }

export function checkSqliteHeader(file: string, maxBytes: number): SqliteHeader {
  const size = statSync(file).size;
  if (size < 512) throw new ApkgRefused('sqlite-malformed');
  const fd = openSync(file, 'r');
  const header = Buffer.alloc(100);
  try { readSync(fd, header, 0, 100, 0); } finally { closeSync(fd); }
  if (header.toString('latin1', 0, 16) !== 'SQLite format 3\0') throw new ApkgRefused('sqlite-malformed');
  let pageSize = header.readUInt16BE(16);
  if (pageSize === 1) pageSize = 65_536;
  if (pageSize < 512 || pageSize > 65_536 || (pageSize & (pageSize - 1)) !== 0) throw new ApkgRefused('sqlite-malformed');
  const pages = header.readUInt32BE(28);
  const format = header.readUInt32BE(44);
  const encoding = header.readUInt32BE(56);
  if (pages * pageSize > maxBytes) throw new ApkgRefused('sqlite-too-large');
  if (pages > Math.floor(size / pageSize)) throw new ApkgRefused('sqlite-malformed');
  if (format < 1 || format > 4 || encoding < 1 || encoding > 3) throw new ApkgRefused('sqlite-malformed');
  return { pageSize, pages, size };
}

/** The same check as a boolean: a non-SQLite file is refused by `openCollection`'s own message, not by the patcher. */
export function sqliteHeaderOk(file: string, maxBytes: number): boolean {
  try { checkSqliteHeader(file, maxBytes); return true; } catch { return false; }
}

/** Rewrites `unicase` to `BINARY ` (same length) in the leaf pages of `sqlite_master`. Returns the number of replacements. */
export function patchUnicase(file: string): number {
  const fd = openSync(file, 'r+');
  const size = statSync(file).size;
  try {
    const head = Buffer.alloc(100);
    readSync(fd, head, 0, 100, 0);
    let page = head.readUInt16BE(16);
    if (page === 1) page = 65_536;
    const pages = Math.floor(size / page);
    const needle = Buffer.from('unicase');
    const replacement = Buffer.from('BINARY ');
    let visited = 0;
    let patched = 0;
    const todo = [1];
    while (todo.length > 0) {
      const no = todo.pop()!;
      if (++visited > 2000 || no < 1 || no > pages) throw new ApkgRefused('sqlite-malformed');
      const buf = Buffer.alloc(page);
      readSync(fd, buf, 0, page, (no - 1) * page);
      const h = no === 1 ? 100 : 0;
      const type = buf[h];
      if (type === 0x05) {
        const cells = buf.readUInt16BE(h + 3);
        todo.push(buf.readUInt32BE(h + 8));
        for (let i = 0; i < cells; i++) todo.push(buf.readUInt32BE(buf.readUInt16BE(h + 12 + 2 * i)));
      } else if (type === 0x0d) {
        let at = 0;
        let hit = false;
        const lower = Buffer.from(buf.toString('latin1').toLowerCase(), 'latin1');
        while ((at = lower.indexOf(needle, at)) >= 0) { replacement.copy(buf, at); at += 7; hit = true; patched++; }
        if (hit) writeSync(fd, buf, 0, page, (no - 1) * page);
      } else throw new ApkgRefused('sqlite-malformed');
    }
    return patched;
  } finally {
    closeSync(fd);
  }
}

export interface OpenedCollection { db: DatabaseSync; tables: ReadonlySet<string>; header: SqliteHeader }

/** Opens a staged collection read-only with every defensive switch SQLite offers, checks the schema and installs the authorizer. The caller closes the handle. */
export function openCollection(file: string, maxBytes: number): OpenedCollection {
  const header = checkSqliteHeader(file, maxBytes);
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(file, { readOnly: true, defensive: true, allowExtension: false, enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: false, timeout: 0 });
  } catch { throw new ApkgRefused('sqlite-malformed'); }
  try {
    db.enableDefensive(true);
    // No code in the schema may run: no trusted-schema functions, no writes, no mmap, nothing spilled to a temp file, bounded heap and page count.
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA mmap_size=0; PRAGMA cell_size_check=ON; PRAGMA temp_store=MEMORY');
    db.exec(`PRAGMA hard_heap_limit=${SQLITE_HEAP_BYTES}; PRAGMA max_page_count=${Math.max(1, header.pages)}`);
    const tables = new Set<string>();
    let objects = 0;
    try {
      for (const row of db.prepare('SELECT type, name, sql FROM sqlite_master').iterate()) {
        if (++objects > SCHEMA_OBJECTS_MAX) throw new ApkgRefused('sqlite-hostile-schema');
        const sql = typeof row['sql'] === 'string' ? row['sql'] : '';
        const type = row['type'];
        if (type === 'trigger' || type === 'view') throw new ApkgRefused('sqlite-hostile-schema');
        if (type === 'table') {
          if (/^\s*create\s+virtual\s/i.test(sql)) throw new ApkgRefused('sqlite-hostile-schema');
          // A generated column would run an expression on every read.
          if (ALLOWED_TABLES.has(String(row['name'])) && /\bgenerated\b|\bas\s*\(/i.test(sql)) throw new ApkgRefused('sqlite-hostile-schema');
          tables.add(String(row['name']));
        } else if (type !== 'index') throw new ApkgRefused('sqlite-hostile-schema');
      }
    } catch (error) {
      if (error instanceof ApkgRefused) throw error;
      throw new ApkgRefused('sqlite-malformed');
    }
    for (const table of ['col', 'notes', 'cards', 'revlog']) if (!tables.has(table)) throw new ApkgRefused('sqlite-not-anki');
    // From here on only SELECTs of the Anki tables with a short list of functions are authorised. For SQLITE_FUNCTION the function name is the THIRD argument.
    db.setAuthorizer((action, arg1, arg2) => {
      if (action === SQ.SQLITE_SELECT) return SQ.SQLITE_OK;
      if (action === SQ.SQLITE_READ) return ALLOWED_TABLES.has(String(arg1)) ? SQ.SQLITE_OK : SQ.SQLITE_DENY;
      if (action === SQ.SQLITE_FUNCTION) return ALLOWED_FUNCTIONS.has(String(arg2).toLowerCase()) ? SQ.SQLITE_OK : SQ.SQLITE_DENY;
      return SQ.SQLITE_DENY;
    });
    return { db, tables, header };
  } catch (error) {
    try { db.close(); } catch { /* ignore */ }
    throw error instanceof ApkgRefused ? error : new ApkgRefused('sqlite-malformed');
  }
}

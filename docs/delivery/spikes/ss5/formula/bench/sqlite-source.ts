// SQLite-backed DataSource: the stand-in for the Hub (node:sqlite, the same driver apps/hub/src/savesphere-db uses through @dude-devtools/sqlite-store).
import { DatabaseSync } from 'node:sqlite';
import type { StatementSync } from 'node:sqlite';
import type { CProp } from '../src/compile.ts';
import type { DataSource } from '../src/interp.ts';

export const DDL = `
CREATE TABLE items (id TEXT PRIMARY KEY, type TEXT NOT NULL, rank_mat REAL) WITHOUT ROWID;
CREATE TABLE item_properties (item_id TEXT NOT NULL, prop TEXT NOT NULL, v_num REAL, v_txt TEXT, v_json TEXT, PRIMARY KEY (item_id, prop)) WITHOUT ROWID;
CREATE TABLE links (src TEXT NOT NULL, prop TEXT NOT NULL, dst TEXT NOT NULL, PRIMARY KEY (src, prop, dst)) WITHOUT ROWID;
CREATE INDEX links_rev ON links (dst, prop, src);
`;

export function openDb(file: string, opts: { readOnly?: boolean } = {}): DatabaseSync {
  const db = new DatabaseSync(file, { readOnly: opts.readOnly === true });
  if (opts.readOnly !== true) { db.exec('PRAGMA journal_mode = WAL'); db.exec('PRAGMA synchronous = FULL'); }
  return db;
}

export class SqliteSource implements DataSource {
  db: DatabaseSync;
  private val: StatementSync;
  private rel: StatementSync;
  private exists: StatementSync;
  reads = 0;
  pushdown: boolean;
  private relVals: StatementSync;
  constructor(db: DatabaseSync, pushdown = false) {
    this.pushdown = pushdown;
    this.relVals = db.prepare('SELECT i.id AS present, p.v_num, p.v_txt, p.v_json FROM links l LEFT JOIN items i ON i.id = l.dst LEFT JOIN item_properties p ON p.item_id = l.dst AND p.prop = ? WHERE l.src = ? AND l.prop = ? LIMIT ?');
    this.db = db;
    this.val = db.prepare('SELECT v_num, v_txt, v_json FROM item_properties WHERE item_id = ? AND prop = ?');
    this.rel = db.prepare('SELECT dst FROM links WHERE src = ? AND prop = ?');
    this.exists = db.prepare('SELECT 1 AS x FROM items WHERE id = ?');
  }
  getValue(itemId: string, prop: CProp): unknown {
    this.reads++;
    const row = this.val.get(itemId, prop.name) as { v_num: number | null; v_txt: string | null; v_json: string | null } | undefined;
    if (row === undefined) return this.exists.get(itemId) === undefined ? undefined : null;
    switch (prop.kind) {
      case 'number': return row.v_num;
      case 'checkbox': return row.v_num;
      case 'multi-select': return row.v_json === null ? null : (JSON.parse(row.v_json) as string[]);
      default: return row.v_txt;
    }
  }
  /** One join per rollup instead of one point read per related item (the Hub-side pushdown). */
  get getRelatedValues(): ((itemId: string, relation: CProp, target: CProp, limit: number) => readonly unknown[] | undefined) | undefined {
    if (!this.pushdown) return undefined;
    return (itemId, relation, target, limit) => {
      this.reads++;
      const rows = this.relVals.all(target.name, itemId, relation.name, limit) as Array<{ present: string | null; v_num: number | null; v_txt: string | null; v_json: string | null }>;
      if (rows.length === 0) return this.exists.get(itemId) === undefined ? undefined : [];
      const out = new Array<unknown>(rows.length);
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i]!;
        out[i] = r.present === null ? undefined : target.kind === 'number' || target.kind === 'checkbox' ? r.v_num : target.kind === 'multi-select' ? (r.v_json === null ? null : JSON.parse(r.v_json)) : r.v_txt;
      }
      return out;
    };
  }
  getRelated(itemId: string, prop: CProp): readonly string[] | undefined {
    this.reads++;
    const rows = this.rel.all(itemId, prop.name) as Array<{ dst: string }>;
    if (rows.length === 0) return this.exists.get(itemId) === undefined ? undefined : [];
    const out = new Array<string>(rows.length);
    for (let i = 0; i < rows.length; i++) out[i] = rows[i]!.dst;
    return out;
  }
}

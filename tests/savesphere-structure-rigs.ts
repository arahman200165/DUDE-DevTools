// Shared rigs of the 32-SS5 Track A cross-workspace suites (Milestone 1014): the Agent replica and the Android replica over real migrated SQLite, and a feed PUMP that carries a Hub fixture's change
// feed and entity bodies (the SAME `loadStructureEntities` the replica routes answer with) into both of them. Test support only: nothing in the product imports it.
import { DatabaseSync } from 'node:sqlite';
import { loadStructureEntities } from '../apps/hub/src/savesphere/structure/replica-entities.js';
import { readFeed } from '../apps/hub/src/savesphere/change-feed.js';
import type { openStructureFixture } from '../apps/hub/src/savesphere/structure/structure-fixture.js';
import { makeReplica } from '../apps/device-agent/src/savesphere/replica-fixtures.js';
import type { SaveSphereReplica as AgentReplica } from '../apps/device-agent/src/savesphere/replica.js';
import { migrateMobileDatabase } from '../apps/mobile/src/storage/migrations.js';
import type { SqlConnection, SqlDatabase, SqlValue } from '../apps/mobile/src/storage/sql.js';
import { createMobileReplica } from '../apps/mobile/src/savesphere/replica.js';
import type { MobileReplica } from '../apps/mobile/src/savesphere/replica.js';

export type HubFixture = ReturnType<typeof openStructureFixture>;

export class NodeSql implements SqlDatabase {
  readonly db = new DatabaseSync(':memory:');
  private queue = Promise.resolve();
  async exec(sql: string): Promise<void> { this.db.exec(sql); }
  async run(sql: string, ...values: SqlValue[]): Promise<void> { this.db.prepare(sql).run(...values); }
  async all<T>(sql: string, ...values: SqlValue[]): Promise<T[]> { return this.db.prepare(sql).all(...values) as T[]; }
  async first<T>(sql: string, ...values: SqlValue[]): Promise<T | null> { return (this.db.prepare(sql).get(...values) as T | undefined) ?? null; }
  async exclusive<T>(work: (tx: SqlConnection) => Promise<T>): Promise<T> {
    const previous = this.queue; let release!: () => void; this.queue = new Promise((resolve) => { release = resolve; }); await previous;
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = await work(this); this.db.exec('COMMIT'); return result; } catch (error) { this.db.exec('ROLLBACK'); throw error; } finally { release(); }
  }
  async close(): Promise<void> { this.db.close(); }
}

export interface Rigs {
  agent: AgentReplica;
  android: MobileReplica;
  agentDb: AgentReplica['db'];
  androidSql: NodeSql;
  /** Moves every structure and item row the Hub's feed holds after the last pump into both replicas. */
  pump(): Promise<{ entries: number }>;
  close(): Promise<void>;
}

const STRUCTURE_KINDS = new Set(['item', 'item-type', 'property-def', 'item-property', 'view', 'saved-search']);

/** `now` is the replicas' clock (their query time); `hub` is read through its own db handle. */
export async function openRigs(hub: HubFixture | null, now: () => Date): Promise<Rigs> {
  const made = makeReplica({ now });
  const sql = new NodeSql();
  await migrateMobileDatabase(sql);
  const android = createMobileReplica({ db: sql, now });
  let cursor = 0;
  return {
    agent: made.replica,
    android,
    agentDb: made.replica.db,
    androidSql: sql,
    async pump() {
      if (hub === null) throw new Error('no Hub fixture');
      let total = 0;
      for (;;) {
        const page = readFeed(hub.db, cursor, 1000);
        if (page.entries.length === 0) break;
        const entries = page.entries.filter((e) => STRUCTURE_KINDS.has(e.entityKind));
        const refs = { 'item-type': [] as string[], 'property-def': [] as string[], 'item-property': [] as string[], view: [] as string[], 'saved-search': [] as string[] };
        const itemIds = new Set<string>();
        for (const e of entries) {
          if (e.entityKind === 'item') { if (e.op === 'upsert') itemIds.add(e.entityId); } else refs[e.entityKind as keyof typeof refs].push(e.entityId);
        }
        const replicable = (id: string): boolean => hub.db.prepare('SELECT 1 AS x FROM items WHERE id = ?').get(id) !== undefined;
        const structure = loadStructureEntities(hub.db, refs, replicable);
        const items = [...itemIds].flatMap((id) => { const item = hub.items.get(id); return item === undefined ? [] : [item]; });
        const entities = { items, itemTypes: structure.itemTypes, propertyDefs: structure.propertyDefs, itemProperties: structure.itemProperties, views: structure.views, savedSearches: structure.savedSearches } as never;
        const feedPage = { entries: entries as never, nextSeq: page.nextSeq, headSeq: page.nextSeq };
        made.replica.applyFeedPage(feedPage, entities);
        await android.applyFeedPage(feedPage, entities);
        total += entries.length;
        cursor = page.nextSeq;
        if (!page.hasMore) break;
      }
      return { entries: total };
    },
    async close() { made.close(); await sql.close(); },
  };
}

/** Runs `statements` in one transaction on a synchronous node:sqlite handle. */
export function runStatements(db: { exec(sql: string): void; prepare(sql: string): { run(...p: never[]): unknown } }, statements: Array<{ sql: string; params: Array<string | number | null> }>): void {
  const cache = new Map<string, ReturnType<typeof db.prepare>>();
  db.exec('BEGIN');
  for (const s of statements) {
    let stmt = cache.get(s.sql);
    if (stmt === undefined) { stmt = db.prepare(s.sql); cache.set(s.sql, stmt); }
    stmt.run(...(s.params as never[]));
  }
  db.exec('COMMIT');
}

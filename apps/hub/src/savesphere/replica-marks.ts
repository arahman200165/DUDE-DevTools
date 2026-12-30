import type { SaveSphereReplicaMark, SaveSphereReplicaMarkKind } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import { presenceName } from '../realtime/item-presence.js';
import { appendFeed } from './change-feed.js';
import { commit } from './context.js';
import type { SaveSphereContext } from './context.js';
import { createShareMarks } from './sharing/share-marks.js';
import type { ReachEngine } from './sharing/target-reach.js';

/**
 * The marks a replica is fed (32-SS6, Milestone 1080): shared, guest-made or guest-written, and open suggestions. They depend on shares, links, expiry, live query membership, guest records and proposals, so no writer
 * reports them: `sync` computes them all and writes a `mark` feed row for each one that changed since `replica_marks`. The replica feed route calls `refresh` before it reads. Only rows of `items`, `collections`,
 * views, saved searches, attachments and task completions are read, so a vault id is never marked.
 */
export const REPLICA_MARKS_MAX_AGE_MS = 30_000;

export interface ReplicaMarks {
  /** Runs `before` (the caller's own bookkeeping), and syncs when the store changed since the last sync or the marks are older than 30 s (a share expires with no write). */
  refresh(before?: () => void): void;
  /** Writes the feed rows of every mark that changed. */
  sync(): void;
  /** The mark a reference id (`<kind>:<id>`) names, as last synced. */
  read(ref: string): SaveSphereReplicaMark | undefined;
}

export function createReplicaMarks(options: { ctx: SaveSphereContext; engine?: () => ReachEngine | undefined; hubDb?: Db }): ReplicaMarks {
  const { ctx } = options;
  const { db } = ctx;
  const shares = createShareMarks({ db, engine: options.engine, now: ctx.now });
  let seen: number | undefined;
  let syncedAt = 0;
  const changes = (): number => Number((db.prepare('SELECT total_changes() AS n').get() as { n: number | bigint }).n);
  const rows = <T>(sql: string): T[] => db.prepare(sql).all() as unknown as T[];

  function compute(): Map<string, SaveSphereReplicaMark> {
    const out = new Map<string, SaveSphereReplicaMark>();
    const of = (kind: SaveSphereReplicaMarkKind, id: string): SaveSphereReplicaMark => {
      const key = `${kind}:${id}`;
      let mark = out.get(key);
      if (mark === undefined) out.set(key, mark = { kind, id, people: false, link: false, via: [], tasksOnly: false, guestCreated: false, guestWritten: false, guestName: null, lastGuestEditAt: null, suggestionCount: 0 });
      return mark;
    };
    const names = new Map<string, string>();
    const nameOf = (guestId: string): string => {
      let name = names.get(guestId);
      if (name === undefined) {
        const row = options.hubDb?.prepare('SELECT display_name FROM guests WHERE guest_id = ?').get(guestId) as { display_name: string } | undefined;
        names.set(guestId, name = presenceName(row?.display_name, 'Guest'));
      }
      return name;
    };

    const items = rows<{ id: string }>('SELECT id FROM items').map((r) => r.id);
    const present = new Set(items);
    for (const found of items.length === 0 ? [] : shares.marks(items).items) {
      const mark = of('item', found.itemId);
      Object.assign(mark, { people: found.people, link: found.link, via: [...found.via].sort(), guestCreated: found.guestCreated, guestWritten: found.guestWritten });
    }
    for (const row of rows<{ item_id: string; n: number | bigint }>("SELECT item_id, SUM(suggestion_count) AS n FROM ai_proposals WHERE status = 'open' GROUP BY item_id")) {
      if (Number(row.n) > 0 && present.has(row.item_id)) of('item', row.item_id).suggestionCount = Math.min(100, Number(row.n));
    }

    // Who last changed a guest-made or guest-written item, and when: the newest activity of a change, else whoever made it or titled it.
    const last = new Map<string, { guestId: string; at: string }>();
    for (const row of rows<{ item_id: string; guest_id: string; at: string }>("SELECT item_id, guest_id, at FROM guest_activity WHERE item_id IS NOT NULL AND action NOT IN ('join', 'comment') ORDER BY seq")) {
      last.set(row.item_id, { guestId: row.guest_id, at: row.at });
    }
    const made = new Map(rows<{ id: string; guest_id: string }>(
      'SELECT item_id AS id, guest_id FROM item_revisions WHERE revision = 1 AND guest_id IS NOT NULL UNION SELECT id, title_guest_id FROM items WHERE title_guest_id IS NOT NULL').map((r) => [r.id, r.guest_id]));
    for (const mark of out.values()) {
      if (mark.kind !== 'item' || !(mark.guestCreated || mark.guestWritten)) continue;
      const edit = last.get(mark.id);
      const guestId = edit?.guestId ?? made.get(mark.id);
      mark.guestName = guestId === undefined ? null : nameOf(guestId);
      mark.lastGuestEditAt = edit?.at ?? null;
    }

    for (const target of shares.targetMarks()) {
      const mark = of(target.kind, target.id);
      Object.assign(mark, { people: target.people, link: target.link, tasksOnly: target.tasksOnly, via: [target.kind === 'collection' ? 'notebook' : 'query'] });
    }
    const made3: Array<[SaveSphereReplicaMarkKind, string]> = [['collection', 'collections'], ['attachment', 'attachments'], ['task-completion', 'task_completions']];
    for (const [kind, table] of made3) {
      for (const row of rows<{ id: string; guest_id: string }>(`SELECT id, guest_id FROM ${table} WHERE guest_id IS NOT NULL`)) {
        Object.assign(of(kind, row.id), { guestCreated: true, guestName: nameOf(row.guest_id) });
      }
    }
    return out;
  }

  function sync(): void {
    commit(ctx, () => {
      const next = compute();
      const at = ctx.now();
      const stored = new Map(rows<{ target_kind: string; target_id: string; body: string; revision: number }>('SELECT target_kind, target_id, body, revision FROM replica_marks')
        .map((r) => [`${r.target_kind}:${r.target_id}`, r]));
      for (const [key, row] of stored) {
        if (next.has(key)) continue;
        db.prepare('DELETE FROM replica_marks WHERE target_kind = ? AND target_id = ?').run(row.target_kind, row.target_id);
        appendFeed(db, { kind: 'mark', id: key, op: 'delete', revision: row.revision + 1, at, deviceId: null });
      }
      for (const [key, mark] of next) {
        const body = JSON.stringify(mark);
        const current = stored.get(key);
        if (current?.body === body) continue;
        const revision = (current?.revision ?? 0) + 1;
        db.prepare('INSERT INTO replica_marks(target_kind, target_id, body, revision) VALUES(?, ?, ?, ?) ON CONFLICT(target_kind, target_id) DO UPDATE SET body = excluded.body, revision = excluded.revision')
          .run(mark.kind, mark.id, body, revision);
        appendFeed(db, { kind: 'mark', id: key, op: 'upsert', revision, at, deviceId: null });
      }
    });
  }

  return {
    refresh(before) {
      const stale = seen === undefined || changes() !== seen || ctx.now() - syncedAt >= REPLICA_MARKS_MAX_AGE_MS;
      before?.();
      if (stale) {
        sync();
        syncedAt = ctx.now();
      }
      seen = changes();
    },
    sync,
    read(ref) {
      const split = ref.indexOf(':');
      const row = db.prepare('SELECT body FROM replica_marks WHERE target_kind = ? AND target_id = ?').get(ref.slice(0, split), ref.slice(split + 1)) as { body: string } | undefined;
      return split < 0 || row === undefined ? undefined : JSON.parse(row.body) as SaveSphereReplicaMark;
    },
  };
}

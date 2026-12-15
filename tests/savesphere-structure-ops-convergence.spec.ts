// 32-SS5, Milestone 1021 (desktop parity): two REAL Agent replicas (migrated SQLite, the real optimistic edits and reconciliation) edit the structure offline from one synced baseline, push their outbox to a REAL Hub
// `savesphere.db` through the Hub's own `applyStructureOp` (the applier the replica routes call), take the answers back and pull the feed with the entity bodies the replica routes build. Both replicas must end
// IDENTICAL to the Hub for the completion log, the reminders, the card log and the replayed card state, the property values, and the offline journal entry id. A second test puts an Android replica (the mobile twin over its
// own migrated SQLite) next to an Agent replica and runs the same offline edits through both. Run by `npm run test:electron`.
import { afterEach, describe, expect, it } from 'vitest';
import type { SaveSphereReplicaOpResult } from '@dude-devtools/contracts/hub';
import { journalItemId } from '@dude-devtools/savesphere';
import { allRows } from '@dude-devtools/sqlite-store';
import { applyStructureOp } from '../apps/hub/src/savesphere/structure-ops.js';
import { SaveSphereError } from '../apps/hub/src/savesphere/context.js';
import { readFeed } from '../apps/hub/src/savesphere/change-feed.js';
import { createDocServices } from '../apps/hub/src/savesphere/docs/wire.js';
import { createCardsService } from '../apps/hub/src/savesphere/srs/cards-service.js';
import { loadCardReviews, loadCardStates } from '../apps/hub/src/savesphere/srs/replica-cards.js';
import { loadReminders, loadStructureEntities, loadTaskCompletions } from '../apps/hub/src/savesphere/structure/replica-entities.js';
import { openStructureFixture } from '../apps/hub/src/savesphere/structure/structure-fixture.js';
import { makeReplica } from '../apps/device-agent/src/savesphere/replica-fixtures.js';
import type { SaveSphereReplica } from '../apps/device-agent/src/savesphere/replica.js';
import { createMobileReplica } from '../apps/mobile/src/savesphere/replica.js';
import type { MobileReplica } from '../apps/mobile/src/savesphere/replica.js';
import { migrateMobileDatabase } from '../apps/mobile/src/storage/migrations.js';
import { NodeSql } from './savesphere-structure-rigs.js';

const OWNER_KEY = 'owner-1';
const NOW = Date.parse('2026-12-14T12:00:00.000Z');
const TASK = '0199abcd-ef01-7123-8abc-0000000000a1';
const NOTE = '0199abcd-ef01-7123-8abc-0000000000b1';
const CARD = '0199abcd-ef01-7123-8abc-0000000000c1';
const PRIORITY = 'builtin:task:priority';

type Fixture = ReturnType<typeof openStructureFixture>;
const closers: Array<() => void> = [];
afterEach(() => { while (closers.length > 0) closers.pop()?.(); });

function openHub(): { fx: Fixture; cards: ReturnType<typeof createCardsService> } {
  const fx = openStructureFixture();
  const docs = createDocServices({ ctx: fx.ctx, links: fx.links, scheduler: { after: () => () => {} } });
  closers.push(() => { docs.dispose(); fx.close(); });
  fx.bindDocs({ ensureDoc: (itemId) => docs.ensureDoc(itemId), copyDoc: (from, to) => { docs.copyDoc(from, to); } });
  const cards = createCardsService(fx.ctx, { items: fx.items, collections: fx.collections, links: fx.links, itemProperties: fx.structure.itemProperties, docs });
  fx.items.create({ id: NOTE, type: 'note', title: 'Note' }, fx.owner);
  fx.items.create({ id: TASK, type: 'task', title: 'Pay rent' }, fx.owner);
  fx.structure.itemProperties.write(TASK, [{ propertyId: 'builtin:task:due', value: '2026-12-20', basedOnRevision: 0 }], fx.owner);
  fx.structure.reminders.createCustom(NOTE, { id: 'rem-base', at: '2026-12-25T09:00:00.000Z' }, fx.owner);
  fx.items.create({ id: CARD, type: 'flashcard', typeId: 'builtin:flashcard', title: 'Hola' }, fx.owner);
  const created = (fx.db.prepare('SELECT created_at FROM items WHERE id = ?').get(CARD) as { created_at: string }).created_at;
  fx.db.prepare(
    `INSERT INTO card_state(item_id, ordinal, card_key, kind, due, stability, difficulty, elapsed_days, scheduled_days, learning_step, reps, lapses, state, last_review, updated_at, revision)
     VALUES(?, 0, 'key-card', 'basic', ?, 0, 0, 0, 0, 0, 0, 0, 'new', NULL, ?, 1)`,
  ).run(CARD, created, created);
  fx.db.prepare("INSERT INTO change_feed(entity_kind, entity_id, op, revision, at, device_id) VALUES('card-state', ?, 'upsert', 1, ?, NULL)").run(`${CARD}:0`, created);
  fx.advance(NOW - fx.now());
  return { fx, cards };
}

interface Rig { replica: SaveSphereReplica; device: string; clock: { now: Date }; cursor: number }
function openReplica(device: string): Rig {
  const clock = { now: new Date(NOW) };
  const made = makeReplica({ now: () => clock.now, idPrefix: device, ownerKey: OWNER_KEY });
  closers.push(made.close);
  return { replica: made.replica, device, clock, cursor: 0 };
}

/** The entity bodies the replica routes build for a page of the feed. */
function entitiesOf(hub: Fixture, page: ReturnType<typeof readFeed>): never {
  {
    const ids: Record<string, string[]> = {};
    for (const e of page.entries) if (e.op === 'upsert') (ids[e.entityKind] ??= []).push(e.entityId);
    const replicable = (id: string): boolean => hub.db.prepare('SELECT 1 AS x FROM items WHERE id = ?').get(id) !== undefined;
    const structure = loadStructureEntities(hub.db, {
      'item-type': ids['item-type'] ?? [], 'property-def': ids['property-def'] ?? [], 'item-property': ids['item-property'] ?? [], view: ids['view'] ?? [], 'saved-search': ids['saved-search'] ?? [],
    }, replicable);
    const entities = {
      items: (ids['item'] ?? []).flatMap((id) => { const item = hub.items.get(id); return item === undefined ? [] : [item]; }),
      itemTypes: structure.itemTypes, propertyDefs: structure.propertyDefs, itemProperties: structure.itemProperties, views: structure.views, savedSearches: structure.savedSearches,
      taskCompletions: loadTaskCompletions(hub.db, ids['task-completion'] ?? [], replicable).found,
      reminders: loadReminders(hub.db, ids['reminder'] ?? [], replicable).found,
      cardReviews: loadCardReviews(hub.db, ids['card-review'] ?? [], replicable).found,
      cardStates: loadCardStates(hub.db, ids['card-state'] ?? [], replicable).found,
    };
    return entities as never;
  }
}

/** Every feed entry after the rig's cursor, applied to an Agent replica. */
function pull(hub: Fixture, rig: Rig): void {
  for (;;) {
    const page = readFeed(hub.db, rig.cursor, 1000);
    if (page.entries.length === 0) break;
    rig.replica.applyFeedPage({ entries: page.entries as never, nextSeq: page.nextSeq, headSeq: page.nextSeq }, entitiesOf(hub, page));
    rig.cursor = page.nextSeq;
    if (!page.hasMore) break;
  }
}

interface AndroidRig { replica: MobileReplica; sql: NodeSql; device: string; clock: { now: Date }; cursor: number }
async function openAndroid(device: string): Promise<AndroidRig> {
  const clock = { now: new Date(NOW) };
  const sql = new NodeSql();
  await migrateMobileDatabase(sql);
  let n = 0;
  const replica = createMobileReplica({ db: sql, now: () => clock.now, newId: () => `${device}-${String(++n).padStart(4, '0')}` });
  await replica.setOwnerKey(OWNER_KEY);
  closers.push(() => { void sql.close(); });
  return { replica, sql, device, clock, cursor: 0 };
}

async function pullAndroid(hub: Fixture, rig: AndroidRig): Promise<void> {
  for (;;) {
    const page = readFeed(hub.db, rig.cursor, 1000);
    if (page.entries.length === 0) break;
    await rig.replica.applyFeedPage({ entries: page.entries as never, nextSeq: page.nextSeq, headSeq: page.nextSeq }, entitiesOf(hub, page));
    rig.cursor = page.nextSeq;
    if (!page.hasMore) break;
  }
}

/** The Android twin of `push`: its outbox goes through the Hub's own applier and the answers come back. */
async function pushAndroid(hub: ReturnType<typeof openHub>, rig: AndroidRig): Promise<number> {
  const envelopes = await rig.replica.claimOps(200);
  const results: SaveSphereReplicaOpResult[] = [];
  for (const env of envelopes) {
    try {
      const outcome = applyStructureOp(hub.fx.ctx, hub.fx.structure, rig.device, env.op as never, env.at, { ownerKey: OWNER_KEY, cards: hub.cards });
      results.push({ opId: env.opId, status: 'applied', appliedSeq: null, outcome } as never);
    } catch (error) {
      if (!(error instanceof SaveSphereError)) throw error;
      results.push({ opId: env.opId, status: 'rejected', reason: error.code, message: error.message } as never);
    }
  }
  await rig.replica.applyOpResults(results);
  return envelopes.length;
}

/** Pushes a rig's outbox to the Hub the way the replica route does: each operation applied once, a refusal a typed rejection. */
function push(hub: ReturnType<typeof openHub>, rig: Rig): number {
  const envelopes = rig.replica.claimOps(200);
  const results: SaveSphereReplicaOpResult[] = [];
  for (const env of envelopes) {
    try {
      const outcome = applyStructureOp(hub.fx.ctx, hub.fx.structure, rig.device, env.op as never, env.at, { ownerKey: OWNER_KEY, cards: hub.cards });
      results.push({ opId: env.opId, status: 'applied', appliedSeq: null, outcome } as never);
    } catch (error) {
      if (!(error instanceof SaveSphereError)) throw error;
      results.push({ opId: env.opId, status: 'rejected', reason: error.code, message: error.message } as never);
    }
  }
  rig.replica.applyOpResults(results);
  return envelopes.length;
}

const rows = <T>(db: { prepare(sql: string): unknown }, sql: string): T[] => allRows<T>(db.prepare(sql) as never);

describe('two desktop replicas converge with the Hub on the structure (Milestone 1021)', () => {
  it('reaches the same completion log, reminders, card log and state, properties and journal entry in either push order', () => {
    for (const order of ['AB', 'BA'] as const) {
      const hub = openHub();
      const a = openReplica('device-a');
      const b = openReplica('device-b');
      pull(hub.fx, a);
      pull(hub.fx, b);
      expect(a.replica.itemProperties([TASK]).length).toBe(1);

      // Offline.
      a.clock.now = new Date(NOW + 60_000);
      b.clock.now = new Date(NOW + 120_000);
      a.replica.structureEdits.setProperty(TASK, PRIORITY, 'low');
      a.replica.structureEdits.completeTask(TASK);
      a.replica.structureEdits.reviewCard(CARD, 0, 3, 800);
      a.clock.now = new Date(NOW + 90_000);
      a.replica.structureEdits.updateReminder('rem-base', { state: 'snoozed', snoozedUntil: '2026-12-25T10:00:00.000Z' });
      a.replica.structureEdits.openJournal('day', '2026-12-14');
      b.replica.structureEdits.setProperty(TASK, PRIORITY, 'high');
      b.replica.structureEdits.reviewCard(CARD, 0, 4, 500);
      b.clock.now = new Date(NOW + 150_000);
      b.replica.structureEdits.updateReminder('rem-base', { state: 'dismissed' });
      b.replica.structureEdits.openJournal('day', '2026-12-14');

      // Reconnect: the Hub's clock is after every edit; push in the order under test, then pull.
      hub.fx.advance(10 * 60_000);
      for (const who of order.split('')) expect(push(hub, who === 'A' ? a : b)).toBeGreaterThan(0);
      pull(hub.fx, a);
      pull(hub.fx, b);
      expect(push(hub, a) + push(hub, b)).toBe(0);

      const journalId = journalItemId({ ownerKey: OWNER_KEY, period: 'day', localDate: '2026-12-14' });
      for (const rig of [a, b]) {
        const db = rig.replica.db;
        expect(rig.replica.listOps(['pending', 'inflight', 'rejected'])).toEqual([]);
        // The completion log is the Hub's union.
        expect(rows<{ id: string; task_id: string; completed_at: string }>(db, 'SELECT id, task_id, completed_at FROM task_completions ORDER BY id'))
          .toEqual(rows<{ id: string; taskId: string; completedAt: string }>(hub.fx.db, 'SELECT id, task_id AS taskId, completed_at AS completedAt FROM task_completions ORDER BY id').map((r) => ({ id: r.id, task_id: r.taskId, completed_at: r.completedAt })));
        // Reminders: the last writer won on the Hub and on both replicas.
        expect(rig.replica.structureReads.listReminders({ itemId: NOTE })).toMatchObject([{ id: 'rem-base', state: 'dismissed' }]);
        expect(hub.fx.structure.reminders.get('rem-base')).toMatchObject({ state: 'dismissed' });
        // The card log is a union and the state is the replay of it, identical to the Hub's.
        expect(rows(db, 'SELECT id, kind, rating, reviewed_at FROM card_reviews ORDER BY id'))
          .toEqual(rows(hub.fx.db, 'SELECT id, kind, rating, reviewed_at FROM card_reviews ORDER BY id'));
        expect(rows(db, 'SELECT due, stability, difficulty, reps, lapses, state, last_review FROM card_state'))
          .toEqual(rows(hub.fx.db, 'SELECT due, stability, difficulty, reps, lapses, state, last_review FROM card_state'));
        // The property a single value holds is whatever the Hub kept.
        const onHub = hub.fx.structure.itemProperties.get(TASK).values.find((v) => v.propertyId === PRIORITY)?.value;
        expect(rig.replica.itemProperties([TASK]).find((p) => p.propertyId === PRIORITY)?.value).toBe(onHub);
        // One journal entry, under the id every replica and the Hub derive.
        expect(rig.replica.getItem(journalId)).toMatchObject({ type: 'journal' });
        expect(hub.fx.db.prepare("SELECT COUNT(*) AS n FROM items WHERE type = 'journal'").get()).toEqual({ n: 1 });
        expect(rig.replica.db.prepare("SELECT COUNT(*) AS n FROM items WHERE type = 'journal'").get()).toEqual({ n: 1 });
      }
      expect(hub.fx.db.prepare('SELECT COUNT(*) AS n FROM task_completions').get()).toEqual({ n: 1 });
      expect(a.replica.structureReads.taskAgenda().buckets.done.map((t) => t.itemId)).toEqual(b.replica.structureReads.taskAgenda().buckets.done.map((t) => t.itemId));
    }
  });

  it('an Android replica and an Agent replica converge with the Hub on the same offline edits in either push order', async () => {
    for (const order of ['AB', 'BA'] as const) {
      const hub = openHub();
      const a = openReplica('device-a');
      const b = await openAndroid('device-b');
      pull(hub.fx, a);
      await pullAndroid(hub.fx, b);
      expect((await b.replica.listItemProperties([TASK])).length).toBe(1);

      // Offline: the Agent (A) and the phone (B) edit the same task, reminder and card, and both open today's journal entry.
      a.clock.now = new Date(NOW + 60_000);
      b.clock.now = new Date(NOW + 120_000);
      a.replica.structureEdits.setProperty(TASK, PRIORITY, 'low');
      a.replica.structureEdits.completeTask(TASK);
      a.replica.structureEdits.reviewCard(CARD, 0, 3, 800);
      a.clock.now = new Date(NOW + 90_000);
      a.replica.structureEdits.updateReminder('rem-base', { state: 'snoozed', snoozedUntil: '2026-12-25T10:00:00.000Z' });
      a.replica.structureEdits.openJournal('day', '2026-12-14');
      await b.replica.structureEdits.setProperty(TASK, PRIORITY, 'high');
      await b.replica.structureEdits.reviewCard(CARD, 0, 4, 500);
      b.clock.now = new Date(NOW + 150_000);
      await b.replica.structureEdits.updateReminder('rem-base', { state: 'dismissed' });
      await b.replica.structureEdits.openJournal('day', '2026-12-14');

      hub.fx.advance(10 * 60_000);
      for (const who of order.split('')) expect(who === 'A' ? push(hub, a) : await pushAndroid(hub, b)).toBeGreaterThan(0);
      pull(hub.fx, a);
      await pullAndroid(hub.fx, b);
      expect(push(hub, a) + await pushAndroid(hub, b)).toBe(0);

      const journalId = journalItemId({ ownerKey: OWNER_KEY, period: 'day', localDate: '2026-12-14' });
      const hubLog = rows(hub.fx.db, 'SELECT id, kind, rating, reviewed_at FROM card_reviews ORDER BY id');
      const hubState = rows(hub.fx.db, 'SELECT due, stability, difficulty, reps, lapses, state, last_review FROM card_state');
      const hubCompletions = rows<{ id: string; task_id: string; completed_at: string }>(hub.fx.db, 'SELECT id, task_id, completed_at FROM task_completions ORDER BY id');
      const onHub = hub.fx.structure.itemProperties.get(TASK).values.find((v) => v.propertyId === PRIORITY)?.value;
      const android = (sql: string): unknown[] => b.sql.db.prepare(sql).all();
      expect(await b.replica.listOps(['pending', 'inflight', 'rejected'])).toEqual([]);
      // The same on the Android replica as on the Hub and the Agent: the completion log, the card log and the replayed state, the reminder, the priority and the one journal entry.
      expect(android('SELECT id, task_id, completed_at FROM task_completions ORDER BY id')).toEqual(hubCompletions);
      expect(android('SELECT id, kind, rating, reviewed_at FROM card_reviews ORDER BY id')).toEqual(hubLog);
      expect(android('SELECT due, stability, difficulty, reps, lapses, state, last_review FROM card_state')).toEqual(hubState);
      expect(rows(a.replica.db, 'SELECT due, stability, difficulty, reps, lapses, state, last_review FROM card_state')).toEqual(hubState);
      expect(await b.replica.structureReads.listReminders({ itemId: NOTE })).toMatchObject([{ id: 'rem-base', state: 'dismissed' }]);
      expect((await b.replica.listItemProperties([TASK])).find((p) => p.propertyId === PRIORITY)?.value).toBe(onHub);
      expect(a.replica.itemProperties([TASK]).find((p) => p.propertyId === PRIORITY)?.value).toBe(onHub);
      expect(await b.replica.getItem(journalId)).toMatchObject({ type: 'journal' });
      expect(android("SELECT COUNT(*) AS n FROM items WHERE type = 'journal'")).toEqual([{ n: 1 }]);
      expect(hub.fx.db.prepare("SELECT COUNT(*) AS n FROM items WHERE type = 'journal'").get()).toEqual({ n: 1 });
      expect((await b.replica.structureReads.taskAgenda()).buckets.done.map((t) => t.itemId)).toEqual(a.replica.structureReads.taskAgenda().buckets.done.map((t) => t.itemId));
    }
  });
});

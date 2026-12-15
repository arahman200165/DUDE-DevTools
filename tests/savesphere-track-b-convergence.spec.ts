// 32-SS5, Milestone 1024 (Structure gate, Track B suites): the Hub, a desktop-Agent replica and an Android replica converge on tasks, completions, reminders, journal entries and card reviews after offline edits are pushed in
// BOTH orders. The 1021 spec (`savesphere-structure-ops-convergence.spec.ts`) covers a property set, a completion, a card review, a reminder update and a journal open from two replicas; this adds the rest of the operation
// kinds, each on its own item so the pairings do not interfere: a recurring task completed on one replica and skipped on the other, a completion undone from a second device after a sync, a custom reminder created on both and
// one deleted on one while snoozed on the other, a card reviewed and undone on one replica while the other reviews it, a week entry opened under two different dates of the week, a property cleared against one set.
// Real code throughout: the Hub's `applyStructureOp`, both replicas over migrated SQLite, the feed and entity bodies the replica routes build. Run by `npm run test:electron`.
import { afterEach, describe, expect, it } from 'vitest';
import type { SaveSphereReplicaOpResult } from '@dude-devtools/contracts/hub';
import { RECURRENCE_PROPERTY_ID, journalItemId } from '@dude-devtools/savesphere';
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
import { createVaultService } from '../apps/hub/src/savesphere/vault/vault-service.js';
import { memoryMachineKeys } from '../apps/hub/src/savesphere/vault/vault-fixture.js';
import { NodeSql } from './savesphere-structure-rigs.js';

const OWNER_KEY = 'owner-1';
const NOW = Date.parse('2026-12-14T12:00:00.000Z');
const id = (n: number): string => `0199abcd-ef01-7123-8abc-${String(n).padStart(12, '0')}`;
const NOTE = id(1);
const REC = id(2); // a recurring task
const PLAIN = id(3); // a task with a priority
const DONE2 = id(4); // a task both replicas complete
const CARD = id(5);
const PRIORITY = 'builtin:task:priority';
const DUE = 'builtin:task:due';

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
  fx.structure.reminders.createCustom(NOTE, { id: 'rem-del', at: '2026-12-25T09:00:00.000Z' }, fx.owner);
  fx.items.create({ id: REC, type: 'task', title: 'Water the plants' }, fx.owner);
  fx.structure.itemProperties.write(REC, [{ propertyId: DUE, value: '2026-12-10', basedOnRevision: 0 }, { propertyId: RECURRENCE_PROPERTY_ID, value: 'FREQ=DAILY', basedOnRevision: 0 }], fx.owner);
  fx.items.create({ id: PLAIN, type: 'task', title: 'Pay rent' }, fx.owner);
  fx.structure.itemProperties.write(PLAIN, [{ propertyId: PRIORITY, value: 'medium', basedOnRevision: 0 }], fx.owner);
  fx.items.create({ id: DONE2, type: 'task', title: 'File taxes' }, fx.owner);
  fx.structure.itemProperties.write(DONE2, [{ propertyId: DUE, value: '2026-12-15', basedOnRevision: 0 }], fx.owner);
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

/** The entity bodies the replica routes build for a page of the feed. */
function entitiesOf(hub: Fixture, page: ReturnType<typeof readFeed>): never {
  const ids: Record<string, string[]> = {};
  for (const e of page.entries) if (e.op === 'upsert') (ids[e.entityKind] ??= []).push(e.entityId);
  const replicable = (itemId: string): boolean => hub.db.prepare('SELECT 1 AS x FROM items WHERE id = ?').get(itemId) !== undefined;
  const structure = loadStructureEntities(hub.db, {
    'item-type': ids['item-type'] ?? [], 'property-def': ids['property-def'] ?? [], 'item-property': ids['item-property'] ?? [], view: ids['view'] ?? [], 'saved-search': ids['saved-search'] ?? [],
  }, replicable);
  return {
    items: (ids['item'] ?? []).flatMap((itemId) => { const item = hub.items.get(itemId); return item === undefined ? [] : [item]; }),
    itemTypes: structure.itemTypes, propertyDefs: structure.propertyDefs, itemProperties: structure.itemProperties, views: structure.views, savedSearches: structure.savedSearches,
    taskCompletions: loadTaskCompletions(hub.db, ids['task-completion'] ?? [], replicable).found,
    reminders: loadReminders(hub.db, ids['reminder'] ?? [], replicable).found,
    cardReviews: loadCardReviews(hub.db, ids['card-review'] ?? [], replicable).found,
    cardStates: loadCardStates(hub.db, ids['card-state'] ?? [], replicable).found,
  } as never;
}

type Hub = ReturnType<typeof openHub>;

interface Agent { kind: 'agent'; replica: SaveSphereReplica; device: string; clock: { now: Date }; cursor: number }
interface Android { kind: 'android'; replica: MobileReplica; sql: NodeSql; device: string; clock: { now: Date }; cursor: number }
type Peer = Agent | Android;

function openAgent(device: string): Agent {
  const clock = { now: new Date(NOW) };
  const made = makeReplica({ now: () => clock.now, idPrefix: device, ownerKey: OWNER_KEY });
  closers.push(made.close);
  return { kind: 'agent', replica: made.replica, device, clock, cursor: 0 };
}
async function openAndroid(device: string): Promise<Android> {
  const clock = { now: new Date(NOW) };
  const sql = new NodeSql();
  await migrateMobileDatabase(sql);
  let n = 0;
  const replica = createMobileReplica({ db: sql, now: () => clock.now, newId: () => `${device}-${String(++n).padStart(4, '0')}` });
  await replica.setOwnerKey(OWNER_KEY);
  closers.push(() => { void sql.close(); });
  return { kind: 'android', replica, sql, device, clock, cursor: 0 };
}

async function pull(hub: Fixture, peer: Peer): Promise<void> {
  for (;;) {
    const page = readFeed(hub.db, peer.cursor, 1000);
    if (page.entries.length === 0) break;
    const feed = { entries: page.entries as never, nextSeq: page.nextSeq, headSeq: page.nextSeq };
    if (peer.kind === 'agent') peer.replica.applyFeedPage(feed, entitiesOf(hub, page)); else await peer.replica.applyFeedPage(feed, entitiesOf(hub, page));
    peer.cursor = page.nextSeq;
    if (!page.hasMore) break;
  }
}

/** The replica's outbox through the Hub's own applier; refusals come back as typed rejections, the others as answers. Returns how many operations were sent and which were refused. */
async function push(hub: Hub, peer: Peer): Promise<{ sent: number; rejected: string[] }> {
  const envelopes = peer.kind === 'agent' ? peer.replica.claimOps(200) : await peer.replica.claimOps(200);
  const results: SaveSphereReplicaOpResult[] = [];
  const rejected: string[] = [];
  for (const env of envelopes) {
    try {
      const outcome = applyStructureOp(hub.fx.ctx, hub.fx.structure, peer.device, env.op as never, env.at, { ownerKey: OWNER_KEY, cards: hub.cards });
      results.push({ opId: env.opId, status: 'applied', appliedSeq: null, outcome } as never);
    } catch (error) {
      if (!(error instanceof SaveSphereError)) throw error;
      rejected.push(`${(env.op as { type: string }).type}:${error.code}`);
      results.push({ opId: env.opId, status: 'rejected', reason: error.code, message: error.message } as never);
    }
  }
  if (peer.kind === 'agent') peer.replica.applyOpResults(results); else await peer.replica.applyOpResults(results);
  return { sent: envelopes.length, rejected };
}

const rowsOf = <T>(db: { prepare(sql: string): unknown }, sql: string): T[] => allRows<T>(db.prepare(sql) as never);
const sqlOf = async <T>(peer: Peer, sql: string): Promise<T[]> => (peer.kind === 'agent' ? rowsOf<T>(peer.replica.db, sql) : (peer.sql.db.prepare(sql).all() as T[]));

/** A task with no stored status reads as `todo` (a replica keeps the optimistic `todo` a completion wrote, where the Hub left the status unwritten); compare what the task READS as. */
function normalise(values: Array<[string, unknown]>, itemId: string): unknown {
  const out = new Map(values);
  if ([REC, PLAIN, DONE2].includes(itemId) && !out.has('builtin:task:status')) out.set('builtin:task:status', 'todo');
  return [...out].sort((x, y) => x[0].localeCompare(y[0]));
}

/** Everything a peer holds about the Track B entities, in a comparable shape. */
async function snapshot(peer: Peer, hub: Fixture): Promise<Record<string, unknown>> {
  const props = async (itemId: string): Promise<unknown> => {
    const list = peer.kind === 'agent' ? peer.replica.itemProperties([itemId]) : await peer.replica.listItemProperties([itemId]);
    return normalise(list.filter((p) => ['builtin:task:status', DUE, 'builtin:task:completed_at', PRIORITY].includes(p.propertyId)).map((p): [string, unknown] => [p.propertyId, p.value]), itemId);
  };
  const reminders = (peer.kind === 'agent' ? peer.replica.structureReads.listReminders({}) : await peer.replica.structureReads.listReminders({}))
    .filter((r) => r.kind === 'custom').map((r) => [r.id, r.itemId, r.state, r.at, r.snoozedUntil]).sort();
  void hub;
  return {
    completions: await sqlOf(peer, 'SELECT id, task_id, completed_at, satisfied_due FROM task_completions ORDER BY id'),
    reviews: await sqlOf(peer, 'SELECT id, kind, rating, reviewed_at, target_id FROM card_reviews ORDER BY id'),
    cardState: await sqlOf(peer, 'SELECT due, stability, difficulty, reps, lapses, state, last_review FROM card_state'),
    journal: await sqlOf(peer, "SELECT item_id AS id FROM items WHERE type = 'journal' ORDER BY item_id"),
    reminders,
    rec: await props(REC), plain: await props(PLAIN), done2: await props(DONE2),
  };
}

function hubSnapshot(hub: Fixture): Record<string, unknown> {
  const props = (itemId: string): unknown => normalise(hub.structure.itemProperties.get(itemId).values.filter((p) => ['builtin:task:status', DUE, 'builtin:task:completed_at', PRIORITY].includes(p.propertyId)).map((p): [string, unknown] => [p.propertyId, p.value]), itemId);
  return {
    completions: rowsOf(hub.db, 'SELECT id, task_id, completed_at, satisfied_due FROM task_completions ORDER BY id'),
    reviews: rowsOf(hub.db, 'SELECT id, kind, rating, reviewed_at, target_id FROM card_reviews ORDER BY id'),
    cardState: rowsOf(hub.db, 'SELECT due, stability, difficulty, reps, lapses, state, last_review FROM card_state'),
    journal: rowsOf(hub.db, "SELECT id FROM items WHERE type = 'journal' ORDER BY id"),
    reminders: hub.structure.reminders.list({}).reminders.filter((r) => r.kind === 'custom').map((r) => [r.id, r.itemId, r.state, r.at, r.snoozedUntil]).sort(),
    rec: props(REC), plain: props(PLAIN), done2: props(DONE2),
  };
}

describe('the Hub, an Agent replica and an Android replica converge on the Track B entities in either push order', () => {
  for (const order of ['agent first', 'phone first'] as const) {
    it(`offline edits of every operation kind pushed with the ${order} reach one state everywhere`, async () => {
      const hub = openHub();
      const a = openAgent('device-a');
      const b = await openAndroid('device-b');
      await pull(hub.fx, a);
      await pull(hub.fx, b);

      // ---- Offline ----------------------------------------------------------------------------------------------------------------------------------
      a.clock.now = new Date(NOW + 60_000);
      b.clock.now = new Date(NOW + 120_000);
      // 1. A recurring task: the Agent completes the occurrence, the phone skips it.
      a.replica.structureEdits.completeTask(REC);
      await b.replica.structureEdits.skipTask(REC);
      // 2. A task both replicas complete: both completions are in the log.
      a.replica.structureEdits.completeTask(DONE2);
      await b.replica.structureEdits.completeTask(DONE2);
      // 3. Reminders: each creates a custom one on the note; the phone deletes a reminder the Agent snoozes.
      a.replica.structureEdits.createReminder(NOTE, '2026-12-26T09:00:00.000Z');
      await b.replica.structureEdits.createReminder(NOTE, '2026-12-27T09:00:00.000Z');
      a.replica.structureEdits.updateReminder('rem-del', { state: 'snoozed', snoozedUntil: '2026-12-25T10:00:00.000Z' });
      await b.replica.structureEdits.deleteReminder('rem-del');
      // 4. A card: the Agent reviews it and takes the review back, the phone reviews it.
      a.replica.structureEdits.reviewCard(CARD, 0, 3, 700);
      a.clock.now = new Date(NOW + 90_000);
      a.replica.structureEdits.undoReviewCard(CARD, 0);
      await b.replica.structureEdits.reviewCard(CARD, 0, 4, 500);
      // 5. Journal: the Agent opens the week under its Wednesday, the phone under its Friday, and both open today.
      a.replica.structureEdits.openJournal('week', '2026-12-16');
      await b.replica.structureEdits.openJournal('week', '2026-12-18');
      a.replica.structureEdits.openJournal('day', '2026-12-14');
      await b.replica.structureEdits.openJournal('day', '2026-12-14');
      // 6. A property: the Agent clears the priority, the phone sets another value.
      a.replica.structureEdits.clearProperty(PLAIN, PRIORITY);
      await b.replica.structureEdits.setProperty(PLAIN, PRIORITY, 'high');

      // ---- Reconnect --------------------------------------------------------------------------------------------------------------------------------
      hub.fx.advance(10 * 60_000);
      const first = order === 'agent first' ? [a, b] : [b, a];
      const sent: Array<{ sent: number; rejected: string[] }> = [];
      for (const peer of first) sent.push(await push(hub, peer));
      expect(sent.every((s) => s.sent > 0)).toBe(true);
      // The only refusal is the snooze that arrives after the delete (phone first): `not-found`, taken back by its replica.
      expect(sent.flatMap((s) => s.rejected)).toEqual(order === 'phone first' ? ['reminder.update:not-found'] : []);
      await pull(hub.fx, a);
      await pull(hub.fx, b);
      expect((await push(hub, a)).sent + (await push(hub, b)).sent).toBe(0);

      // ---- One state ----------------------------------------------------------------------------------------------------------------------------------
      const onHub = hubSnapshot(hub.fx);
      expect(await snapshot(a, hub.fx)).toEqual(onHub);
      expect(await snapshot(b, hub.fx)).toEqual(onHub);
      for (const peer of [a, b]) {
        const left = peer.kind === 'agent' ? peer.replica.listOps(['pending', 'inflight', 'rejected']) : await peer.replica.listOps(['pending', 'inflight', 'rejected']);
        // Nothing is pending or in flight; the one refusal stays listed (as rejected) for the owner to see, and nothing else does.
        expect(left.map((op) => `${op.type}:${op.state}:${op.reason}`)).toEqual(order === 'phone first' && peer === a ? ['reminder.update:rejected:not-found'] : []);
      }

      // What that state is, from the contract alone.
      const completions = onHub.completions as Array<{ id: string; task_id: string }>;
      expect(completions.filter((c) => c.task_id === DONE2)).toHaveLength(2); // both completions of the task are in the log
      expect(completions.filter((c) => c.task_id === REC)).toHaveLength(1); // the skip is not a completion
      expect((onHub.reminders as unknown[][]).map((r) => r[0] as string).filter((rid) => rid === 'rem-del')).toEqual([]); // deleted on the phone; the snooze did not bring it back
      expect((onHub.reminders as unknown[][])).toHaveLength(2);
      const reviews = onHub.reviews as Array<{ kind: string }>;
      expect(reviews.map((r) => r.kind).sort()).toEqual(['review', 'review', 'undo']);
      // The week entry (dated Wednesday on one replica and Friday on the other) and today's day entry: two journal items, under the ids every replica derives.
      expect((onHub.journal as Array<{ id: string }>).map((j) => j.id).sort()).toEqual([
        journalItemId({ ownerKey: OWNER_KEY, period: 'week', localDate: '2026-12-14' }), journalItemId({ ownerKey: OWNER_KEY, period: 'day', localDate: '2026-12-14' }),
      ].sort());
    }, 60_000);
  }

  it('a completion one replica made is undone from the other after a sync, and a second undo is nothing; all three agree afterwards', async () => {
    for (const order of ['agent first', 'phone first'] as const) {
      const hub = openHub();
      const a = openAgent('device-a');
      const b = await openAndroid('device-b');
      await pull(hub.fx, a);
      await pull(hub.fx, b);
      a.clock.now = new Date(NOW + 60_000);
      const made = a.replica.structureEdits.completeTask(DONE2);
      hub.fx.advance(10 * 60_000);
      await push(hub, a);
      await pull(hub.fx, a);
      await pull(hub.fx, b);
      expect(await sqlOf(b, 'SELECT id FROM task_completions')).toEqual([{ id: made.completion.id }]);

      // Both replicas withdraw the same completion offline.
      b.clock.now = new Date(NOW + 20 * 60_000);
      a.clock.now = new Date(NOW + 20 * 60_000);
      a.replica.structureEdits.undoCompleteTask(DONE2, made.completion.id);
      await b.replica.structureEdits.undoCompleteTask(DONE2, made.completion.id);
      hub.fx.advance(10 * 60_000);
      for (const peer of order === 'agent first' ? [a, b] : [b, a]) await push(hub, peer);
      await pull(hub.fx, a);
      await pull(hub.fx, b);
      expect((await push(hub, a)).sent + (await push(hub, b)).sent).toBe(0);
      const onHub = hubSnapshot(hub.fx);
      expect(onHub.completions).toEqual([]);
      expect(await snapshot(a, hub.fx)).toEqual(onHub);
      expect(await snapshot(b, hub.fx)).toEqual(onHub);
    }
  }, 60_000);
});

describe('a vault item never reaches a replica through the Track B entities', () => {
  it('the feed and both replicas hold no vault title, field or id; every operation naming a vault id is refused not-found; the ordinary data IS there', async () => {
    const hub = openHub();
    const MARK = `tbvault-${Math.random().toString(16).slice(2, 10)}`;
    const vault = createVaultService(hub.fx.ctx, { machineKeys: memoryMachineKeys() });
    try {
      const caller = { actor: { kind: 'owner' as const, id: 'owner-1' }, stepUp: { kind: 'step-up' as const, bindingId: 'session-1', verifiedAt: hub.fx.now() } };
      vault.create(caller);
      const vaultItems = [
        vault.createItem(caller.actor, { type: 'credential', title: `${MARK} bank`, fields: { username: `${MARK}-user`, password: `${MARK}-password`, url: `https://${MARK}.example`, notes: 'due 2026-12-20' } } as never),
        vault.createItem(caller.actor, { type: 'secure-note', title: `${MARK} note`, fields: { body: `${MARK} Q: What?\nA: x` } } as never),
      ];
      const vaultIds = vaultItems.map((i) => i.id);
      const a = openAgent('device-a');
      const b = await openAndroid('device-b');
      hub.fx.advance(60_000);
      await pull(hub.fx, a);
      await pull(hub.fx, b);

      // Every operation kind that names a vault id is refused (a vault id has no `items` row), and nothing changes.
      const feedBefore = rowsOf<{ n: number }>(hub.fx.db, 'SELECT COUNT(*) AS n FROM change_feed')[0];
      const at = new Date(NOW).toISOString();
      for (const vid of vaultIds) {
        const ops = [
          { type: 'task.complete', taskId: vid, id: 'vault-c1', at, satisfiedDue: null }, { type: 'task.skip', taskId: vid, at, skippedDue: null }, { type: 'task.complete-undo', taskId: vid, completionId: 'vault-c1' },
          { type: 'reminder.create', id: 'vault-r1', itemId: vid, at }, { type: 'property.set', itemId: vid, propertyId: DUE, value: '2026-12-20', baseRevision: 0, base: null },
          { type: 'card.review', itemId: vid, ordinal: 0, rating: 3, id: 'vault-v1', at, durationMs: 1, stateBefore: null },
        ];
        for (const op of ops) {
          expect(() => applyStructureOp(hub.fx.ctx, hub.fx.structure, 'device-a', op as never, at, { ownerKey: OWNER_KEY, cards: hub.cards }), `${op.type} ${vid}`).toThrowError(SaveSphereError);
        }
      }
      expect(rowsOf<{ n: number }>(hub.fx.db, 'SELECT COUNT(*) AS n FROM change_feed')[0]).toEqual(feedBefore);

      // What the Hub's feed and both replicas hold, as text.
      const dumpOf = (db: { prepare(sql: string): { all(): unknown[] } }): string => {
        const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((t) => t.name);
        return tables.map((name) => JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all())).join('\n');
      };
      const texts = { feed: JSON.stringify(rowsOf(hub.fx.db, 'SELECT * FROM change_feed')), agent: dumpOf(a.replica.db as never), android: dumpOf(b.sql.db as never) };
      for (const [label, text] of Object.entries(texts)) {
        expect(text, `${label} holds the marker`).not.toContain(MARK);
        for (const vid of vaultIds) expect(text, `${label} names a vault id`).not.toContain(vid);
      }
      for (const label of ['agent', 'android'] as const) expect(texts[label], `positive control: ${label} holds the ordinary task`).toContain('Pay rent');
    } finally { vault.dispose(); }
  }, 60_000);
});

import { afterEach, describe, expect, it } from 'vitest';
import { createScheduler } from '@dude-devtools/savesphere-srs';
import type { CardState } from '@dude-devtools/savesphere-srs';
import { applyStructureOp } from '../structure-ops.js';
import type { StructureOp } from '../structure-ops.js';
import { createDocServices } from '../docs/wire.js';
import { DEVICE_A, DEVICE_B, openStructureFixture } from '../structure/structure-fixture.js';
import { createCardsService } from './cards-service.js';
import type { CardsService } from './cards-service.js';

/**
 * Card review merge matrix (32-SS5, Milestone 1024, the Structure gate; PD-250): two replicas review the SAME card offline, some of them undoing (their own review, or the review both started from), and push to ONE Hub
 * through its own applier (`applyStructureOp`, the real flashcard service over a real `savesphere.db`). For every pair of client scripts, EVERY permutation of the operations is an arrival order (so an undo that
 * arrives before the review it cancels is covered): the log must be the UNION of the baseline and every operation (append-only, nothing lost, nothing duplicated), and the stored `card_state` must be exactly the replay of
 * that union, identical in every arrival order. The ORACLE replays the union with the scheduler itself, written out here from the documented rule (the live reviews, those no undo names, in `(at, id)` order, each
 * applied to the state the last one left, starting from a new card); the log's append-only trigger refuses UPDATE.
 */
const HUB_NOW = Date.parse('2026-12-14T12:00:00.000Z');
const iso = (ms: number): string => new Date(ms).toISOString();
const OWNER_KEY = 'owner-1';

interface Rig { fx: ReturnType<typeof openStructureFixture>; cards: CardsService; docs: ReturnType<typeof createDocServices> }
const rigs: Rig[] = [];
afterEach(() => { for (const rig of rigs.splice(0)) { rig.docs.dispose(); rig.fx.close(); } });

function openRig(): Rig {
  const fx = openStructureFixture();
  const docs = createDocServices({ ctx: fx.ctx, links: fx.links, scheduler: { after: () => () => {} } });
  fx.bindDocs({ ensureDoc: (itemId) => docs.ensureDoc(itemId), copyDoc: (from, to) => { docs.copyDoc(from, to); } });
  const cards = createCardsService(fx.ctx, { items: fx.items, collections: fx.collections, links: fx.links, itemProperties: fx.structure.itemProperties, docs });
  const rig = { fx, cards, docs };
  rigs.push(rig);
  return rig;
}

function newCard(rig: Rig, n: number): string {
  const { fx } = rig;
  const item = fx.items.create({ type: 'flashcard', typeId: 'builtin:flashcard', title: `Card ${n}` }, fx.owner);
  const created = (fx.db.prepare('SELECT created_at FROM items WHERE id = ?').get(item.id) as { created_at: string }).created_at;
  fx.db.prepare(
    `INSERT INTO card_state(item_id, ordinal, card_key, kind, due, stability, difficulty, elapsed_days, scheduled_days, learning_step, reps, lapses, state, last_review, updated_at, revision)
     VALUES(?, 0, ?, 'basic', ?, 0, 0, 0, 0, 0, 0, 0, 'new', NULL, ?, 1)`,
  ).run(item.id, `key-${n}`, created, created);
  fx.db.prepare("INSERT INTO change_feed(entity_kind, entity_id, op, revision, at, device_id) VALUES('card-state', ?, 'upsert', 1, ?, NULL)").run(`${item.id}:0`, created);
  return item.id;
}

// ---- The scripts ----------------------------------------------------------------------------------------------------------------------------------------

type Step = { kind: 'review'; rating: 1 | 2 | 3 | 4; offset: number } | { kind: 'undo'; target: 'base' | 'own-review'; offset: number };
const SCRIPTS: Record<string, Step[]> = {
  none: [],
  r3: [{ kind: 'review', rating: 3, offset: 0 }],
  r1r4: [{ kind: 'review', rating: 1, offset: 0 }, { kind: 'review', rating: 4, offset: 120_000 }],
  ru: [{ kind: 'review', rating: 2, offset: 0 }, { kind: 'undo', target: 'own-review', offset: 30_000 }],
  ubase: [{ kind: 'undo', target: 'base', offset: 60_000 }],
};
const START = { a: HUB_NOW - 3_600_000, b: HUB_NOW - 3_300_000 };
const BASE_AT = HUB_NOW - 86_400_000;

interface Entry { id: string; at: number; op: StructureOp; model: { kind: 'review'; rating: 1 | 2 | 3 | 4; at: string } | { kind: 'undo'; target: string; at: string } }

function entriesOf(cardIndex: number, itemId: string, who: 'a' | 'b', script: Step[]): Entry[] {
  const out: Entry[] = [];
  let ownReview = '';
  script.forEach((step, i) => {
    const id = `${who}${i}-${cardIndex}`;
    const at = START[who] + step.offset;
    const stateBefore = { due: iso(BASE_AT), stability: 0, difficulty: 0, elapsedDays: 0, scheduledDays: 0, learningStep: 0, reps: 0, lapses: 0, state: 'new', lastReview: null } as never;
    if (step.kind === 'review') {
      ownReview = id;
      out.push({ id, at, op: { type: 'card.review', itemId, ordinal: 0, rating: step.rating, id, at: iso(at), durationMs: 800, stateBefore }, model: { kind: 'review', rating: step.rating, at: iso(at) } });
    } else {
      const target = step.target === 'base' ? `base-${cardIndex}` : ownReview;
      out.push({ id, at, op: { type: 'card.review-undo', itemId, ordinal: 0, id, targetId: target, at: iso(at) }, model: { kind: 'undo', target, at: iso(at) } });
    }
  });
  return out;
}

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]));
}

/** The independent replay: live reviews (no undo names them) in (at, id) order, each through the scheduler. */
function replay(createdAt: string, union: Array<{ id: string; kind: 'review' | 'undo'; rating?: 1 | 2 | 3 | 4; target?: string; at: string }>): CardState {
  const scheduler = createScheduler();
  const undone = new Set(union.filter((e) => e.kind === 'undo').map((e) => e.target));
  const live = union.filter((e) => e.kind === 'review' && !undone.has(e.id)).sort((x, y) => Date.parse(x.at) - Date.parse(y.at) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  let state = scheduler.newCardState(createdAt);
  for (const e of live) state = scheduler.review(state, e.rating as 1 | 2 | 3 | 4, e.at, 800).state;
  return state;
}

const stateRow = (rig: Rig, itemId: string): unknown => rig.fx.db.prepare('SELECT due, stability, difficulty, elapsed_days, scheduled_days, learning_step, reps, lapses, state, last_review FROM card_state WHERE item_id = ? AND ordinal = 0').get(itemId);
const toRow = (s: CardState): unknown => ({ due: s.due, stability: s.stability, difficulty: s.difficulty, elapsed_days: s.elapsedDays, scheduled_days: s.scheduledDays, learning_step: s.learningStep, reps: s.reps, lapses: s.lapses, state: s.state, last_review: s.lastReview ?? null });

describe('two replicas review one card offline, with undo, in every arrival order', () => {
  it('the log is the union and the stored state is the replay of it, whatever the order, for every pair of scripts', () => {
    const rig = openRig();
    const { fx, cards } = rig;
    // One card per (pair of scripts, arrival order). The baseline review is made once the clock is past it.
    interface Plan { itemId: string; index: number; order: Entry[]; union: Array<{ id: string; kind: 'review' | 'undo'; rating?: 1 | 2 | 3 | 4; target?: string; at: string }>; pair: string }
    const plans: Plan[] = [];
    let n = 0;
    for (const a of Object.keys(SCRIPTS)) {
      for (const b of Object.keys(SCRIPTS)) {
        const probe = [...entriesOf(0, 'x', 'a', SCRIPTS[a] as Step[]), ...entriesOf(0, 'x', 'b', SCRIPTS[b] as Step[])];
        for (let p = 0; p < permutations(probe).length; p += 1) {
          n += 1;
          const itemId = newCard(rig, n);
          const mine = [...entriesOf(n, itemId, 'a', SCRIPTS[a] as Step[]), ...entriesOf(n, itemId, 'b', SCRIPTS[b] as Step[])];
          const order = (permutations(mine)[p] as Entry[]);
          const union = [{ id: `base-${n}`, kind: 'review' as const, rating: 3 as const, at: iso(BASE_AT) }, ...mine.map((e) => (e.model.kind === 'review' ? { id: e.id, kind: 'review' as const, rating: e.model.rating, at: e.model.at } : { id: e.id, kind: 'undo' as const, target: e.model.target, at: e.model.at }))];
          plans.push({ itemId, index: n, order, union, pair: `${a}+${b}` });
        }
      }
    }
    fx.advance(HUB_NOW - fx.now());
    for (const plan of plans) expect(cards.rate(plan.itemId, 0, 3, { id: `base-${plan.index}`, at: iso(BASE_AT) }, fx.owner).duplicate).toBe(false);

    const byPair = new Map<string, unknown[]>();
    for (const plan of plans) {
      for (const [i, entry] of plan.order.entries()) {
        const device = entry.id.startsWith('a') ? DEVICE_A.id : DEVICE_B.id;
        const outcome = applyStructureOp(fx.ctx, fx.structure, device, entry.op, entry.op.type === 'card.review' || entry.op.type === 'card.review-undo' ? entry.op.at : '', { ownerKey: OWNER_KEY, cards });
        expect(outcome, `${plan.pair} #${plan.index} step ${i}`).toMatchObject({ status: 'applied' });
      }
      const created = (fx.db.prepare('SELECT created_at FROM items WHERE id = ?').get(plan.itemId) as { created_at: string }).created_at;
      // Union: every entry is in the log, once, and nothing else is.
      const log = (fx.db.prepare('SELECT id FROM card_reviews WHERE item_id = ? ORDER BY id').all(plan.itemId) as Array<{ id: string }>).map((r) => r.id);
      expect(log, `${plan.pair} #${plan.index} log`).toEqual(plan.union.map((e) => e.id).sort());
      // State: the replay of the union.
      expect(stateRow(rig, plan.itemId), `${plan.pair} #${plan.index} state`).toEqual(toRow(replay(created, plan.union)));
      // Redelivering everything changes nothing.
      const before = fx.db.prepare('SELECT COUNT(*) AS n FROM change_feed').get();
      for (const entry of plan.order) {
        const device = entry.id.startsWith('a') ? DEVICE_A.id : DEVICE_B.id;
        const again = applyStructureOp(fx.ctx, fx.structure, device, entry.op, '', { ownerKey: OWNER_KEY, cards });
        expect(again).toMatchObject({ status: 'unchanged' });
      }
      expect(fx.db.prepare('SELECT COUNT(*) AS n FROM change_feed').get()).toEqual(before);
      // The same pair in another arrival order holds the same state (cards of a pair share their model, so compare to the first one seen, shape-wise).
      const seen = byPair.get(plan.pair) ?? [];
      const mine = stateRow(rig, plan.itemId) as Record<string, unknown>;
      const shape = { ...mine, due: mine.due };
      if (seen.length > 0) expect(shape, `${plan.pair} arrival orders agree`).toEqual(seen[0]);
      seen.push(shape);
      byPair.set(plan.pair, seen);
    }
    // The matrix has real orders: more than 100 arrival orders over the 25 pairs, including ones that undo before the review arrives.
    expect(plans.length).toBeGreaterThan(100);

    // A card's revision only goes up.
    const last = new Map<string, number>();
    for (const row of fx.db.prepare("SELECT entity_id, revision FROM change_feed WHERE entity_kind = 'card-state' ORDER BY seq").all() as unknown as Array<{ entity_id: string; revision: number }>) {
      const seen = last.get(row.entity_id);
      if (seen !== undefined) expect(row.revision, row.entity_id).toBeGreaterThan(seen);
      last.set(row.entity_id, row.revision);
    }
  }, 300_000);

  it('the review log is append-only: the database refuses UPDATE of any row, whoever wrote it', () => {
    const rig = openRig();
    const { fx, cards } = rig;
    const itemId = newCard(rig, 1);
    fx.advance(HUB_NOW - fx.now());
    cards.rate(itemId, 0, 3, { id: 'r-1', at: iso(BASE_AT) }, fx.owner);
    const op: StructureOp = { type: 'card.review-undo', itemId, ordinal: 0, id: 'u-1', targetId: 'r-1', at: iso(BASE_AT + 1000) };
    applyStructureOp(fx.ctx, fx.structure, DEVICE_B.id, op, '', { ownerKey: OWNER_KEY, cards });
    for (const id of ['r-1', 'u-1']) {
      expect(() => fx.db.prepare('UPDATE card_reviews SET rating = 1 WHERE id = ?').run(id)).toThrow();
      expect(() => fx.db.prepare("UPDATE card_reviews SET reviewed_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(id)).toThrow();
      expect(() => fx.db.prepare('UPDATE card_reviews SET target_id = NULL WHERE id = ?').run(id)).toThrow();
    }
    expect((fx.db.prepare('SELECT COUNT(*) AS n FROM card_reviews').get() as { n: number }).n).toBe(2);
  });
});

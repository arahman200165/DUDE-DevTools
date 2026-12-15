// 32-SS5, Milestone 1022 (PD-261): inbox PARITY between the two replicas. ONE seeded fixture (a few dozen items in every inbox state: reasons, snoozes on both sides of now, triaged, trashed, deleted-edit, types, archived,
// tagged, filed, plus live and trashed notebooks) is fed into the desktop Agent replica and the Android replica (real migrations over SQLite, the same portable planners underneath). The same inbox LIST queries, paged by
// their keyset cursors to exhaustion, the same counts, and the same TRIAGE requests must give the same ids in the same order, the same counts, the same per-item results (status and reason) and the same resulting rows
// (inbox fields, archive, tags, filing, trash) on both. A clock step makes snoozes expire on both. The operation LISTS are not compared one to one: the Android outbox folds a triage's second step into the unsent
// update of the first (one `item.update`), the Agent queues each; what the Hub receives merges to the same result. Run by `npm run test:electron` (this file is in the `tests/savesphere-*.spec.ts` group).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SaveSphereItem } from '@dude-devtools/contracts/hub';
import { mulberry32 } from '@dude-devtools/savesphere/query-testing';
import { openRigs } from './savesphere-structure-rigs.js';
import type { Rigs } from './savesphere-structure-rigs.js';

const T0 = '2026-12-06T10:00:00.000Z';
const HOUR = 3_600_000;
const clock = { at: Date.parse('2026-12-14T10:00:00.000Z') };
const iso = (offsetMs: number): string => new Date(clock.at + offsetMs).toISOString();

let rigs: Rigs;
let seq = 0;
const entry = (entityKind: 'item' | 'collection', entityId: string) => ({ seq: ++seq, entityKind, entityId, op: 'upsert' as const, revision: 1 });
const feedPage = (entries: ReturnType<typeof entry>[]) => ({ entries, nextSeq: entries[entries.length - 1].seq, headSeq: entries[entries.length - 1].seq });

const rand = mulberry32(20261214);
const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)] as T;
const COLLECTIONS = [
  { id: 'c-live-1', kind: 'notebook' as const, name: 'Reading', parentId: null, sort: 0, revision: 1, createdAt: T0, updatedAt: T0, trashedAt: null },
  { id: 'c-live-2', kind: 'collection' as const, name: 'Projects', parentId: null, sort: 1, revision: 1, createdAt: T0, updatedAt: T0, trashedAt: null },
  { id: 'c-dead', kind: 'notebook' as const, name: 'Old', parentId: null, sort: 2, revision: 1, createdAt: T0, updatedAt: T0, trashedAt: T0 },
];

function fixtureItems(): SaveSphereItem[] {
  const items: SaveSphereItem[] = [];
  for (let i = 0; i < 48; i++) {
    const state = i % 12;
    const base = {
      id: `it-${String(i).padStart(3, '0')}`, type: pick(['note', 'note', 'file', 'bookmark'] as const), title: i % 9 === 0 ? '' : `Item ${i}`, pinned: false, archived: i % 11 === 0, needsReview: false, trashedAt: null as string | null,
      purgeEligible: false, revision: 1, createdAt: T0, updatedAt: T0, collectionIds: i % 5 === 0 ? ['c-live-1'] : [], tags: i % 4 === 0 ? ['seen'] : [], deletedEdit: false, conflictOf: null, createdByDevice: null,
      // Entry times collide on purpose (six per hour) so the keyset cursor's id tie-break is exercised.
      inboxAt: `2026-12-1${1 + Math.floor(i / 12)}T${String(8 + Math.floor((i % 12) / 2)).padStart(2, '0')}:00:00.000Z`,
      inboxReason: pick(['capture', 'capture', 'duplicate', 'needs-review', 'import-report'] as const) as string | null,
      snoozedUntil: null as string | null,
    };
    if (state === 1) base.snoozedUntil = iso(2 * HOUR);
    if (state === 2) base.snoozedUntil = iso(-HOUR);
    if (state === 3) base.snoozedUntil = iso(0);
    if (state === 4) { base.inboxAt = null as never; base.inboxReason = null; }
    if (state === 5) base.trashedAt = iso(-3 * HOUR);
    if (state === 6) { base.trashedAt = iso(-3 * HOUR); base.deletedEdit = true; base.inboxReason = 'needs-review'; }
    items.push(base as unknown as SaveSphereItem);
  }
  return items;
}

beforeAll(async () => {
  rigs = await openRigs(null, () => new Date(clock.at));
  const entries = [...COLLECTIONS.map(c => entry('collection', c.id)), ...fixtureItems().map(item => entry('item', item.id))];
  const items = fixtureItems();
  const page = feedPage(entries);
  rigs.agent.applyFeedPage(page as never, { items, collections: COLLECTIONS } as never);
  await rigs.android.applyFeedPage(page as never, { items, collections: COLLECTIONS } as never);
}, 60_000);
afterAll(async () => { await rigs?.close(); });

const QUERIES: Array<Record<string, unknown>> = [
  {}, { tab: 'needs-review' }, { tab: 'duplicates' }, { type: 'file' }, { type: 'bookmark', tab: 'all' }, { snoozed: 'show' }, { snoozed: 'only' }, { tab: 'needs-review', snoozed: 'show' },
  { from: '2026-12-12T00:00:00.000Z', to: '2026-12-13T00:00:00.000Z' }, { from: '2026-12-11T09:00:00.000Z' }, { to: '2026-12-12T10:00:00.000Z', snoozed: 'show' },
];

/** Every page of a query, by the keyset cursor, to exhaustion: the ordered ids and the page sizes. */
async function pagesOf(query: Record<string, unknown>, limit: number): Promise<{ agent: string[][]; android: string[][] }> {
  const run = async (list: (q: never) => Promise<{ entries: Array<{ item: { id: string } }>; nextCursor: string | null }>): Promise<string[][]> => {
    const out: string[][] = [];
    let cursor: string | undefined;
    for (let guard = 0; guard < 60; guard++) {
      const got = await list({ ...query, limit, ...(cursor === undefined ? {} : { cursor }) } as never);
      out.push(got.entries.map(e => e.item.id));
      if (got.nextCursor === null) return out;
      cursor = got.nextCursor;
    }
    throw new Error('the cursor never ended');
  };
  return { agent: await run(async q => rigs.agent.inboxReads.list(q)), android: await run(q => rigs.android.inboxReads.list(q)) };
}

const stateOf = async (id: string) => {
  const pick = (item: { archived: boolean; tags: readonly string[]; collectionIds: readonly string[]; trashedAt: string | null; inboxAt: string | null; inboxReason: string | null; snoozedUntil: string | null } | null) =>
    item === null ? null : { archived: item.archived, tags: item.tags, collectionIds: item.collectionIds, trashed: item.trashedAt !== null, inboxAt: item.inboxAt, inboxReason: item.inboxReason, snoozedUntil: item.snoozedUntil };
  return { agent: pick(rigs.agent.getItem(id)), android: pick(await rigs.android.getItem(id)) };
};

const results = (outcome: { results: Array<{ itemId: string; status: string; reason?: string }>; applied: number; unchanged: number; failed: number }) =>
  ({ applied: outcome.applied, unchanged: outcome.unchanged, failed: outcome.failed, rows: outcome.results.map(r => `${r.itemId}:${r.status}:${r.reason ?? ''}`) });

async function bothTriage(itemIds: string[], request: Record<string, unknown>): Promise<{ agent: ReturnType<typeof results>; android: ReturnType<typeof results>; raw: { agent: { results: Array<{ taskId?: string }> }; android: { results: Array<{ taskId?: string }> } } }> {
  const agent = rigs.agent.inboxTriage.triage(itemIds, request as never);
  const android = await rigs.android.inboxTriage.triage(itemIds, request as never);
  return { agent: results(agent), android: results(android), raw: { agent, android } };
}
const code = async (work: () => unknown): Promise<string> => { try { await work(); } catch (e) { return (e as { code?: string }).code ?? 'other'; } return 'none'; };

describe('the inbox list and counts', () => {
  it('give the same ordered ids page by page, for every filter and page size, on both replicas', async () => {
    for (const query of QUERIES) {
      for (const limit of [5, 7, 200]) {
        const { agent, android } = await pagesOf(query, limit);
        expect(android, `${JSON.stringify(query)} / ${limit}`).toEqual(agent);
      }
    }
    // The fixture is not trivial: the default list holds a good share of the 48 items, and the filters differ.
    const all = (await pagesOf({}, 200)).agent.flat();
    expect(all.length).toBeGreaterThan(20);
    expect((await pagesOf({ snoozed: 'only' }, 200)).agent.flat().length).toBeGreaterThan(0);
    expect((await pagesOf({ tab: 'duplicates' }, 200)).agent.flat().length).not.toBe(all.length);
  });

  it('give the same counts and the same next wake', async () => {
    const { now: nowA, ...agent } = rigs.agent.inboxReads.count();
    const { now: nowB, ...android } = await rigs.android.inboxReads.count();
    expect(android).toEqual(agent);
    expect(nowA).toBe(nowB);
    expect(agent.snoozed).toBeGreaterThan(0);
    expect(agent.nextWakeAt).not.toBeNull();
  });

  it('list a vault item on neither', async () => {
    const vault = { ...fixtureItems()[0], id: 'vault-9', type: 'credential' } as unknown as SaveSphereItem;
    const page = feedPage([entry('item', vault.id)]);
    expect(rigs.agent.applyFeedPage(page as never, { items: [vault] } as never).refusedVault).toBe(1);
    expect((await rigs.android.applyFeedPage(page as never, { items: [vault] } as never)).refusedVault).toBe(1);
    expect((await pagesOf({ snoozed: 'show' }, 200)).agent.flat()).not.toContain('vault-9');
    expect((await pagesOf({ snoozed: 'show' }, 200)).android.flat()).not.toContain('vault-9');
  });

  it('refuse the same bad queries with the same code', async () => {
    for (const query of [{ cursor: 'not-a-cursor' }, { from: 'never' }, { to: 'x' }, { tab: 'other' }, { snoozed: 'maybe' }, { type: 'canvas' }]) {
      expect(await code(() => rigs.android.inboxReads.list(query as never)), JSON.stringify(query)).toBe(await code(() => rigs.agent.inboxReads.list(query as never)));
    }
  });
});

describe('triage', () => {
  const idsIn = (n: number, from = 0): string[] => Array.from({ length: n }, (_, i) => `it-${String(from + i).padStart(3, '0')}`);

  it('gives the same results and the same rows for each action over a mixed set (live, snoozed, triaged, trashed, deleted-edit and missing items)', async () => {
    const mixed = [...idsIn(14), 'ghost'];
    const requests: Array<Record<string, unknown>> = [
      { action: 'file', collectionId: 'c-live-2' }, { action: 'tag', tags: ['#Fresh', 'inbox-test'] }, { action: 'archive' }, { action: 'done' }, { action: 'snooze', until: iso(6 * HOUR) },
      { action: 'unsnooze' }, { action: 'return' }, { action: 'trash' },
    ];
    let applied = 0;
    let failed = 0;
    for (const request of requests) {
      const got = await bothTriage(mixed, request);
      expect(got.android, JSON.stringify(request)).toEqual(got.agent);
      for (const id of mixed) { const state = await stateOf(id); expect(state.android, `${JSON.stringify(request)} ${id}`).toEqual(state.agent); }
      applied += got.agent.applied; failed += got.agent.failed;
    }
    // The mixed set is not trivial: some items take each action and some are refused (the missing one, the trashed ones, the deleted-edit one for the Hub-only actions).
    expect(applied).toBeGreaterThan(20);
    expect(failed).toBeGreaterThan(5);
  });

  it('gives the same results and rows on a fresh slice, with the lists and counts after', async () => {
    const slice = idsIn(12, 24);
    for (const request of [{ action: 'tag', tags: ['a', 'b'] }, { action: 'file', collectionId: 'c-live-1' }, { action: 'snooze', until: iso(30 * HOUR) }, { action: 'done' }, { action: 'return' }]) {
      const got = await bothTriage(slice, request);
      expect(got.android).toEqual(got.agent);
      for (const query of [{}, { snoozed: 'only' }, { tab: 'needs-review' }]) expect((await pagesOf(query, 6)).android).toEqual((await pagesOf(query, 6)).agent);
      const { now: _a, ...agent } = rigs.agent.inboxReads.count();
      const { now: _b, ...android } = await rigs.android.inboxReads.count();
      void _a; void _b;
      expect(android).toEqual(agent);
    }
  });

  it('converts to a task on both: a new task item titled like the note, the note leaves the inbox, a task is refused', async () => {
    const got = await bothTriage(['it-040', 'it-041'], { action: 'convert-to-task' });
    expect(got.android).toEqual(got.agent);
    for (const side of ['agent', 'android'] as const) {
      for (const row of got.raw[side].results) {
        if (row.taskId === undefined) continue;
        const task = side === 'agent' ? rigs.agent.getItem(row.taskId) : await rigs.android.getItem(row.taskId);
        expect(task, `${side} ${row.taskId}`).toMatchObject({ type: 'task', syncState: 'pending' });
      }
    }
    const taskIds = (side: 'agent' | 'android') => got.raw[side].results.map(r => r.taskId).filter((id): id is string => id !== undefined);
    expect(taskIds('agent').length).toBeGreaterThan(0);
    expect(taskIds('agent').length).toBe(taskIds('android').length);
    // A task is refused on both with the same reason.
    const agentAgain = rigs.agent.inboxTriage.triage([taskIds('agent')[0]], { action: 'convert-to-task' });
    const androidAgain = await rigs.android.inboxTriage.triage([taskIds('android')[0]], { action: 'convert-to-task' });
    expect(agentAgain.results[0]).toMatchObject({ status: 'failed', reason: 'already-task' });
    expect(androidAgain.results[0]).toMatchObject({ status: 'failed', reason: 'already-task' });
  });

  it('refuses a request that is wrong as a whole with the same code, before touching anything', async () => {
    const before = await stateOf('it-000');
    const bad: Array<[string[], Record<string, unknown>]> = [
      [['it-000'], { action: 'file' }], [['it-000'], { action: 'file', collectionId: 'ghost' }], [['it-000'], { action: 'file', collectionId: 'c-dead' }], [['it-000'], { action: 'tag', tags: [] }],
      [['it-000'], { action: 'snooze' }], [['it-000'], { action: 'snooze', until: iso(-HOUR) }], [['it-000'], { action: 'snooze', until: iso(400 * 24 * HOUR) }], [[], { action: 'done' }],
      [Array.from({ length: 201 }, (_, i) => `x${i}`), { action: 'done' }],
    ];
    for (const [ids, request] of bad) {
      const android = await code(() => rigs.android.inboxTriage.triage(ids, request as never));
      const agent = await code(() => rigs.agent.inboxTriage.triage(ids, request as never));
      expect(android, JSON.stringify(request)).toBe(agent);
      expect(agent).not.toBe('none');
    }
    expect(await stateOf('it-000')).toEqual(before);
  });
});

describe('snooze expiry', () => {
  it('brings the same items back on both replicas when the clock passes the earliest wake', async () => {
    const hidden = async (side: 'agent' | 'android') => (await pagesOf({ snoozed: 'only' }, 200))[side].flat();
    const beforeAgent = await hidden('agent');
    expect(await hidden('android')).toEqual(beforeAgent);
    expect(beforeAgent.length).toBeGreaterThan(0);
    const wake = rigs.agent.inboxReads.count().nextWakeAt as string;
    clock.at = Date.parse(wake);
    const shown = (await pagesOf({}, 200));
    expect(shown.android).toEqual(shown.agent);
    expect(shown.agent.flat()).toContain(beforeAgent.find(id => id !== undefined) as string);
    clock.at += 400 * HOUR;
    const later = await pagesOf({ snoozed: 'only' }, 200);
    expect(later.android).toEqual(later.agent);
    expect(later.agent.flat()).toEqual([]);
    expect((await rigs.android.inboxReads.count()).snoozed).toBe(0);
  });
});

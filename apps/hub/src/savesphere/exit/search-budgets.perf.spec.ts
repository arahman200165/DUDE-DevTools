import { rmSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { collectDueCounts, computeResurfacing, defaultNotifyPreferences, defaultResurfaceSettings } from '@dude-devtools/savesphere';
import type { CollectItem, Reminder, ResurfaceItem } from '@dude-devtools/savesphere';
import { transaction } from '@dude-devtools/sqlite-store';
import type { PassageEmbedder } from '../ai/embeddings/embed-core.js';
import { buildCorpusQueries, padVectorStore, pct, seedHybridCorpus } from '../ai/hybrid/hybrid-corpus-fixture.js';
import type { CorpusQuery } from '../ai/hybrid/hybrid-corpus-fixture.js';
import { createHybridSearch } from '../ai/hybrid/hybrid-search.js';
import { realLibraryLoads } from '../ai/vectors/vectors-fixture.js';
import { createRetriever } from '../copilot/retrieval.js';
import { createResurfaceService } from '../resurface/index.js';
import { createRelatedService } from '../summaries/related-service.js';

/**
 * The Milestone 1046 search budgets (PD-255, PD-265): the exit gate's "search over 50,000 items within the budgets", now WITH the Track D surfaces. It reuses the Milestone 1029 corpus builder
 * (`ai/hybrid/hybrid-corpus-fixture.ts`: 50,000 items, about 170,000 passages with a vector each, 1,500 links, the 32-SS2 query mix) and adds what Track D reads: 5,000 reminders, 2,000 due flashcards,
 * 1,000 open tasks (the first 1,000 notes), one 5,000-member collection and the whole of `resurface`, `notify` and the Copilot over it.
 *
 * Budgets (none weakened): keyword (FTS) p95 under 200 ms and hybrid p95 under 1 s (PD-255). The Track D rows have their own stated bounds, each printed with its measured p95 (tagged `[1046]`):
 * - Copilot retrieval (`copilot/retrieval.ts`, the retrieval step only, whole-sentence questions): the hybrid budget (1,000 ms) plus an allowance of 500 ms for the keyword ladder (up to three more keyword
 *   attempts when the sentence matches nothing) and the per-hit passage reads.
 * - Related items (up to 6 brute-force kNN scans of the item's passage vectors plus link reads, no model): NO PD-255 budget. The first run measured p95 1.1 s at 169,741 rows and 3.0 s at 400,000 (cost is
 *   linear in rows x query vectors), so the bound is 4,500 ms and the cost is an OPEN FINDING in the plan, not a pass against the hybrid budget.
 * - `computeResurfacing` over 50,000 items, 5,000 reminders, 2,000 cards, 1,000 tasks: p95 under 500 ms. The Hub `GET /resurface` service call (50,000 rows read, then the engine): p95 under 1,500 ms
 *   (the 500 ms engine budget plus the stated 1,000 ms allowance for reading 50,000 rows). `collectDueCounts` (5,000 reminders): 500 ms pure, 1,500 ms through the Hub service.
 * - A scope-filtered query (a tag, a date range, a 5,000-member collection) must not be slower than 2.5 times the unfiltered query at p95 (plus a 25 ms floor so a very fast unfiltered p95 does not make
 *   the ratio noise), and still under the 1 s hybrid budget.
 *
 * It is a PERFORMANCE spec (`npm run test:perf`, run by CI's `backup-scale` job): it takes minutes and asserts wall-clock budgets a loaded machine can miss. Each is measured twice and the faster pass is the verdict, as in 1029. The
 * Track D rows are measured at the corpus size and with the vector store padded to the PD-255 size of 400,000 rows. This machine is not the PD-255 reference Hub host (OWED-REF-HOST-RETIME stays open).
 */
const ITEMS = 50_000;
const QUERIES = 100;
const FTS_BUDGET_MS = 200;
const HYBRID_BUDGET_MS = 1_000;
const RETRIEVAL_ALLOWANCE_MS = 500;
/** PD-291 (Milestone 1091): related items targets p95 1.5 s, with 3 query vectors spread over the item. Not yet measured since that change; a miss here is a finding, not a bound to raise. */
const RELATED_BUDGET_MS = 1_500;
const RESURFACE_ENGINE_BUDGET_MS = 500;
const RESURFACE_ROUTE_BUDGET_MS = 1_500;
const DUE_PURE_BUDGET_MS = 500;
const DUE_SERVICE_BUDGET_MS = 1_500;
const SCOPE_FACTOR = 2.5;
const SCOPE_FLOOR_MS = 25;
const PAD_TO_ROWS = 400_000;
const NOW = Date.parse('2026-12-17T09:00:00.000Z');
const DAY = 86_400_000;

const f1 = (n: number): string => n.toFixed(1);

/** Runs `work` over `inputs` twice (after a warm-up of ten) and returns the faster pass's percentiles. */
async function measure<T>(inputs: readonly T[], work: (input: T) => unknown): Promise<{ p50: number; p95: number; p99: number; max: number }> {
  for (const input of inputs.slice(0, 10)) await work(input);
  const pass = async (): Promise<{ p50: number; p95: number; p99: number; max: number }> => {
    const timings: number[] = [];
    for (const input of inputs) { const t0 = performance.now(); await work(input); timings.push(performance.now() - t0); }
    timings.sort((a, b) => a - b);
    return { p50: pct(timings, 0.5), p95: pct(timings, 0.95), p99: pct(timings, 0.99), max: timings[timings.length - 1] as number };
  };
  const first = await pass();
  const second = await pass();
  return second.p95 < first.p95 ? second : first;
}

const say = (label: string, row: { p50: number; p95: number; p99: number; max: number }, note = ''): void => {
  process.stdout.write(`[1046] ${label}: p50 ${f1(row.p50)} p95 ${f1(row.p95)} p99 ${f1(row.p99)} max ${f1(row.max)} ms${note === '' ? '' : ` (${note})`}\n`);
};

// CI sets DUDE_PERF_REQUIRE_VEC so that a missing library fails the run instead of skipping it.
describe.skipIf(!realLibraryLoads && process.env['DUDE_PERF_REQUIRE_VEC'] !== '1')(`exit search budgets: ${ITEMS.toLocaleString('en-US')} items with the Track D surfaces (PD-255, PD-265)${realLibraryLoads ? '' : ' (skipped: the pinned sqlite-vec library does not load here)'}`, () => {
  it('keeps keyword under 200 ms, hybrid under 1 s, the Copilot retrieval, related items, resurfacing and due counts inside their stated bounds at p95, and a scope never costs more than the stated factor', { timeout: 3_600_000 }, async () => {
    const corpus = seedHybridCorpus({ items: ITEMS, seed: 1029, prefix: 'ss-1046-', now: NOW });
    const { db, notes, store, hasher, rand, vocabulary } = corpus;
    process.stdout.write(`[1046] corpus: ${ITEMS} items, ${corpus.passageCount} passages, ${corpus.vectorRows} vector rows; seed ${(corpus.seedMs / 1000).toFixed(1)} s\n`);

    // ---- Track D data over the same corpus ----------------------------------------------------------------------------------------------------------------------------
    const stamp = new Date(NOW).toISOString();
    transaction(db, () => {
      const reminder = db.prepare("INSERT INTO reminders(id, item_id, kind, at, state, updated_at, created_at) VALUES(?, ?, 'custom', ?, 'pending', ?, ?)");
      for (let i = 0; i < 5_000; i += 1) {
        // 3,000 due or overdue (up to 10 days back), 2,000 in the future.
        const at = i < 3_000 ? NOW - Math.floor(rand() * 10 * DAY) - 60_000 : NOW + Math.floor(rand() * 20 * DAY) + 60_000;
        reminder.run(`rem-${i}`, corpus.itemId(1_000 + i * 7), new Date(at).toISOString(), stamp, stamp);
      }
      const card = db.prepare("INSERT INTO card_state(item_id, ordinal, kind, due, state, updated_at) VALUES(?, 0, 'basic', ?, 'review', ?)");
      for (let i = 0; i < 2_000; i += 1) card.run(corpus.itemId(2_000 + i * 11), new Date(NOW - Math.floor(rand() * 30 * DAY) - 60_000).toISOString(), stamp);
      // The first 1,000 items are open tasks, 400 of them due today or overdue.
      db.prepare("UPDATE items SET type = 'task' WHERE id < 'item-001000'").run();
      const status = db.prepare("INSERT INTO item_properties(item_id, property_id, value_json, updated_at) VALUES(?, 'builtin:task:status', '\"todo\"', ?)");
      const due = db.prepare("INSERT INTO item_properties(item_id, property_id, value_date, updated_at) VALUES(?, 'builtin:task:due', ?, ?)");
      for (let i = 0; i < 1_000; i += 1) {
        status.run(corpus.itemId(i), stamp);
        if (i < 400) due.run(corpus.itemId(i), new Date(NOW - Math.floor(rand() * 5 * DAY)).toISOString().slice(0, 10), stamp);
      }
      db.prepare("INSERT INTO collections(id, name, parent_id, created_at, updated_at) VALUES('coll-scope', 'Scope', NULL, ?, ?)").run(stamp, stamp);
      const member = db.prepare('INSERT INTO collection_members(item_id, collection_id, added_at) VALUES(?, ?, ?)');
      for (let i = 0; i < ITEMS; i += 10) member.run(corpus.itemId(i), 'coll-scope', stamp);
    });

    const embedder: PassageEmbedder = { embed: async (texts) => texts.map((text) => [hasher.embed(text)]) };
    const status = (): { vectors: number; passages: number; backfillRunning: boolean } => ({ vectors: store.count(), passages: corpus.passageCount, backfillRunning: false });
    const hybrid = createHybridSearch({ db, search: notes.search, items: notes.items, store, embedder, engine: () => 'ready', queryPrefix: '', status, tuning: { minSimilarity: 0 } });
    const retriever = createRetriever({ db, hybrid, search: notes.search });
    const related = createRelatedService({ db, store });
    const resurface = createResurfaceService({ ctx: notes.ctx, items: notes.items });

    const queries: CorpusQuery[] = buildCorpusQueries(corpus, QUERIES);
    const unfiltered = queries.map((query) => ({ q: query.q, limit: 20 }));
    const tagged = unfiltered.map((query) => ({ ...query, tag: 'tag0' }));
    const dated = unfiltered.map((query) => ({ ...query, from: '2024-06-01T00:00:00.000Z', to: '2025-06-01T00:00:00.000Z' }));
    const inCollection = unfiltered.map((query) => ({ ...query, collectionId: 'coll-scope', includeDescendants: true }));
    // Whole-sentence questions, as a person types them into the Ask panel (stop words around three to five content words).
    const questions = Array.from({ length: 50 }, (_unused, n) => {
      const content = Array.from({ length: 3 + (n % 3) }, () => vocabulary[Math.min(vocabulary.length - 1, Math.floor(Math.pow(vocabulary.length, rand())) - 1)] as string);
      return `What did I write about ${content.join(' and ')} last year?`;
    });
    const sampleItems = Array.from({ length: 60 }, (_unused, n) => corpus.itemId(2_000 + n * 613));

    // ---- the pure rule engines over 50,000 items ----------------------------------------------------------------------------------------------------------------------
    const itemRows = db.prepare('SELECT id, type, title, archived, trashed_at, created_at, updated_at FROM items ORDER BY id').all() as unknown as Array<{ id: string; type: string; title: string; archived: number; trashed_at: string | null; created_at: string; updated_at: string }>;
    const reminderRows = (db.prepare("SELECT id, item_id, kind, at, state, snoozed_until, updated_at FROM reminders WHERE state IN ('pending', 'snoozed')").all() as unknown as Array<{ id: string; item_id: string; kind: string; at: string; state: string; snoozed_until: string | null; updated_at: string }>)
      .map((row): Reminder => ({ id: row.id, itemId: row.item_id, kind: row.kind as Reminder['kind'], at: row.at, state: row.state as Reminder['state'], updatedAt: row.updated_at }));
    const cardRows = (db.prepare("SELECT item_id, due FROM card_state WHERE state <> 'new'").all() as unknown as Array<{ item_id: string; due: string }>).map((row) => ({ itemId: row.item_id, state: 'review' as const, due: row.due }));
    const engineInput = {
      now: stamp, tz: 'UTC',
      items: itemRows.map((row): ResurfaceItem => ({ id: row.id, type: row.type, title: row.title, archived: row.archived === 1, trashedAt: row.trashed_at, createdAt: row.created_at, updatedAt: row.updated_at })),
      links: [] as Array<{ fromId: string; toId: string }>, reminders: reminderRows, cardState: cardRows,
      tasks: itemRows.slice(0, 1_000).map((row) => ({ itemId: row.id, status: 'todo' })), journalEntries: [], activity: [], settings: defaultResurfaceSettings(),
    };
    const baseline = computeResurfacing(engineInput);
    expect(baseline.candidates.length, 'the engine has candidates to rank').toBeGreaterThan(0);
    const results: Record<string, number> = {};

    const engine = await measure(Array.from({ length: 30 }, () => engineInput), (input) => computeResurfacing(input));
    say('computeResurfacing (50,000 items, 5,000 reminders, 2,000 cards, 1,000 tasks)', engine, `${baseline.candidates.length} candidates`);
    results['engine'] = engine.p95;

    const dueItems: CollectItem[] = engineInput.items.map((item) => ({ id: item.id, type: item.type, archived: item.archived, trashedAt: item.trashedAt }));
    const dueInput = {
      now: stamp, tz: 'UTC', items: dueItems, reminders: reminderRows, cardState: cardRows, resurfaceCandidates: baseline.candidates, prefs: defaultNotifyPreferences(),
      tasks: itemRows.slice(0, 1_000).map((row, index) => ({ itemId: row.id, status: 'todo', due: index < 400 ? '2026-12-15' : null })),
    };
    const dueCheck = collectDueCounts(dueInput);
    expect(dueCheck.raw.reminder, 'due reminders are counted').toBeGreaterThan(1_000);
    const duePure = await measure(Array.from({ length: 30 }, () => dueInput), (input) => collectDueCounts(input));
    say('collectDueCounts (50,000 items, 5,000 reminders)', duePure, `reminders ${dueCheck.raw.reminder}, tasks ${dueCheck.raw.task}, cards ${dueCheck.raw.cards}, review ${dueCheck.raw.review}`);
    results['duePure'] = duePure.p95;

    // ---- the Hub services over the same data, at the corpus size -----------------------------------------------------------------------------------------------------
    async function round(label: string): Promise<Record<string, number>> {
      const out: Record<string, number> = {};
      const keyword = await measure(queries, (query) => hybrid.search({ ...query, mode: 'fts' }));
      say(`${label} keyword (FTS)`, keyword);
      out['fts'] = keyword.p95;
      const both = await measure(queries, async (query) => {
        const page = await hybrid.search({ ...query, mode: 'hybrid' });
        if (page.header.mode !== 'hybrid') throw new Error(`expected a hybrid answer, got ${page.header.mode} (${page.header.degraded})`);
      });
      say(`${label} hybrid`, both);
      out['hybrid'] = both.p95;

      const plain = await measure(unfiltered, (query) => hybrid.search({ ...query, mode: 'hybrid' }));
      say(`${label} hybrid, unfiltered terms`, plain);
      for (const [name, set] of [['tag', tagged], ['date range', dated], ['5,000-member collection', inCollection]] as ReadonlyArray<readonly [string, ReadonlyArray<{ q: string; limit: number }>]>) {
        const scoped = await measure(set, (query) => hybrid.search({ ...query, mode: 'hybrid' } as never));
        say(`${label} hybrid, scope: ${name}`, scoped, `${f1(scoped.p95 / Math.max(plain.p95, 1))}x the unfiltered p95`);
        out[`scope:${name}`] = scoped.p95;
        out['plain'] = plain.p95;
      }

      let passages = 0;
      const retrieval = await measure(questions, async (question) => { const r = await retriever.retrieve({ question, scope: {}, excludeNeverCloud: false }); passages += r.passages.length; });
      say(`${label} Copilot retrieval (whole-sentence questions)`, retrieval, `${f1(passages / (questions.length * 2 + 10))} passages on average`);
      out['retrieval'] = retrieval.p95;
      const scopedRetrieval = await measure(questions, (question) => retriever.retrieve({ question, scope: { collectionId: 'coll-scope' }, excludeNeverCloud: false }));
      say(`${label} Copilot retrieval, scope: collection`, scopedRetrieval);
      out['retrievalScoped'] = scopedRetrieval.p95;

      const relatedRun = await measure(sampleItems, (id) => related.related(id));
      const sample = await related.related(sampleItems[0] as string);
      say(`${label} related items (kNN of up to 3 passage vectors)`, relatedRun, `${sample.items.length} related for the first item, degraded ${String(sample.degraded)}`);
      out['related'] = relatedRun.p95;

      const home = await measure(Array.from({ length: 12 }, () => 'home' as const), (mode) => resurface.list(mode));
      const review = await measure(Array.from({ length: 12 }, () => 'review' as const), (mode) => resurface.list(mode));
      const listed = resurface.list('home');
      say(`${label} Hub resurface list (GET /resurface, home)`, home, `${listed.candidates.length} candidates`);
      say(`${label} Hub resurface list (GET /resurface, review, no caps)`, review);
      out['resurfaceHome'] = home.p95;
      out['resurfaceReview'] = review.p95;
      const dueService = await measure(Array.from({ length: 12 }, () => null), () => resurface.dueCounts({ prefs: defaultNotifyPreferences(), channel: 'in-app', tz: 'UTC' }));
      const counts = resurface.dueCounts({ prefs: defaultNotifyPreferences(), channel: 'in-app', tz: 'UTC' });
      say(`${label} Hub dueCounts (5,000 reminders)`, dueService, `raw ${JSON.stringify(counts.raw)}`);
      out['dueService'] = dueService.p95;
      expect(counts.raw.reminder, 'the Hub counts the 5,000-reminder bound').toBeGreaterThan(1_000);
      return out;
    }

    const atCorpus = await round(`${corpus.vectorRows} rows`);
    const padded = padVectorStore(store, PAD_TO_ROWS);
    process.stdout.write(`[1046] padded to ${store.count()} vector rows in ${(padded.ms / 1000).toFixed(1)} s; vectors.db ${(store.status().fileBytes / 1048576).toFixed(0)} MB\n`);
    const atPad = await round(`${store.count()} rows`);

    store.close();
    corpus.opened.store.close();
    rmSync(corpus.root, { recursive: true, force: true });

    for (const [label, row] of [['corpus', atCorpus], ['padded', atPad]] as const) {
      expect(row['fts'], `keyword p95 (${label})`).toBeLessThan(FTS_BUDGET_MS);
      expect(row['hybrid'], `hybrid p95 (${label})`).toBeLessThan(HYBRID_BUDGET_MS);
      expect(row['retrieval'], `Copilot retrieval p95 (${label})`).toBeLessThan(HYBRID_BUDGET_MS + RETRIEVAL_ALLOWANCE_MS);
      expect(row['retrievalScoped'], `scoped Copilot retrieval p95 (${label})`).toBeLessThan(HYBRID_BUDGET_MS + RETRIEVAL_ALLOWANCE_MS);
      expect(row['related'], `related items p95 (${label})`).toBeLessThan(RELATED_BUDGET_MS);
      expect(row['resurfaceHome'], `GET /resurface home p95 (${label})`).toBeLessThan(RESURFACE_ROUTE_BUDGET_MS);
      expect(row['resurfaceReview'], `GET /resurface review p95 (${label})`).toBeLessThan(RESURFACE_ROUTE_BUDGET_MS);
      expect(row['dueService'], `Hub dueCounts p95 (${label})`).toBeLessThan(DUE_SERVICE_BUDGET_MS);
      for (const scope of ['tag', 'date range', '5,000-member collection']) {
        expect(row[`scope:${scope}`], `scope ${scope} p95 (${label})`).toBeLessThan(HYBRID_BUDGET_MS);
        expect(row[`scope:${scope}`], `scope ${scope} against unfiltered (${label})`).toBeLessThanOrEqual((row['plain'] as number) * SCOPE_FACTOR + SCOPE_FLOOR_MS);
      }
    }
    expect(results['engine'], 'computeResurfacing p95').toBeLessThan(RESURFACE_ENGINE_BUDGET_MS);
    expect(results['duePure'], 'collectDueCounts p95').toBeLessThan(DUE_PURE_BUDGET_MS);
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import type { ChatRequest } from '@dude-devtools/savesphere-ai';
import { createContextAudit } from '../ai/index.js';
import { EMBEDDING_MODEL_META } from '../ai/embeddings/embed-constants.js';
import { createEmbedProcessor } from '../ai/embeddings/embed-processor.js';
import { createFakeEmbedder } from '../ai/embeddings/embedder-fixture.js';
import { queryEmbedder } from '../ai/hybrid/hybrid-fixture.js';
import { createHybridSearch } from '../ai/hybrid/hybrid-search.js';
import { createHubOrganize } from '../ai/organize/index.js';
import { openPipelineFixture, sha } from '../ai/pipeline/pipeline-fixture.js';
import { defaultRecordingTargets } from '../ai/pipeline/source.js';
import { openCloudFixture } from '../ai/recognition/cloud-recognition-fixture.js';
import { createEmbeddingsService } from '../ai/vectors/embeddings-service.js';
import { openStoreHarness, realLibraryLoads } from '../ai/vectors/vectors-fixture.js';
import type { StoreHarness } from '../ai/vectors/vectors-fixture.js';
import { createHubCopilot } from '../copilot/index.js';
import { createNotesServices } from '../index.js';
import { DERIVED_ORDINAL_BASE } from '../processing/derived-passages.js';
import { createHubSummaries } from '../summaries/index.js';
import { treatAsMineAndPurge } from './ai-purge.js';
import { createShareService } from './share-service.js';

/**
 * Exit suite of 32-SS6 Milestone 1076 (PD-280): unique strings are planted as guest content under each policy and every request the fake provider receives and every text the embedder is given is inspected.
 * `full` behaves as the owner's, `read` is embedded and citable (labelled) but derives nothing, `excluded` reaches nothing.
 */
const OWNER = { kind: 'owner' as const, id: 'owner-1' };
type Policy = 'full' | 'read' | 'excluded';
const POLICIES: readonly Policy[] = ['full', 'read', 'excluded'];
const CLASS: Record<Policy, number> = { full: 0, read: 1, excluded: 2 };
const mark = (what: string, policy: Policy): string => `QX${what}-${policy.toUpperCase()}`;
const ANY = (policy: Policy): RegExp => new RegExp(`QX[A-Z]+-${policy.toUpperCase()}`);

const cleanups: Array<() => void> = [];
afterEach(() => { while (cleanups.length > 0) cleanups.pop()!(); });

function world() {
  const prompts: ChatRequest[] = [];
  const answer = { current: '{"answer":"ok"}' };
  const f = openPipelineFixture({
    tasks: ['summaries', 'embeddings', 'organization', 'copilot'],
    chatAnswer: (request) => { prompts.push(request); return answer.current; },
  });
  const h: StoreHarness = openStoreHarness();
  cleanups.push(() => { h.cleanup(); f.close(); });
  const embedder = createFakeEmbedder({ windowChars: 1000 });
  f.pipeline.registerAiProcessor(createEmbedProcessor({ store: h.store, embedder, modelReady: async () => true, ensureModel: (m) => { h.store.ensureModel(m); }, meta: EMBEDDING_MODEL_META }));
  const embeddings = createEmbeddingsService({ ctx: f.ctx, store: h.store, pipeline: f.pipeline, expectedModel: () => EMBEDDING_MODEL_META });
  const notes = createNotesServices({ db: f.db, now: f.now });
  const hybrid = createHybridSearch({
    db: f.db, search: notes.search, items: notes.items, store: h.store, embedder: queryEmbedder({}), engine: () => 'ready',
    status: () => ({ vectors: h.store.count(), passages: 1, backfillRunning: false }), queryPrefix: '', tuning: { minSimilarity: 0 },
  });
  const copilot = createHubCopilot({ ctx: notes.ctx, ai: f.ai, hybrid, search: notes.search, delimiter: () => 'd'.repeat(32) }).service;
  const summaries = createHubSummaries({ ctx: notes.ctx, ai: f.ai, delimiter: () => 'd'.repeat(32) }).summaries;
  const organize = createHubOrganize({ ctx: f.ctx, notes: f, ai: f.ai, pipeline: f.pipeline, blobs: f.blobs }).service;
  const shares = createShareService(f.ctx, { isLiveGuest: () => true, onAiPurge: (ids) => { embeddings.purgeIneligible(ids); } });

  const stamp = new Date(f.now()).toISOString();
  const block = (itemId: string, ordinal: number, blockId: string, text: string, policy?: Policy): void => {
    f.db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash, ai_class, guest_shares) VALUES(?, ?, ?, 'paragraph', ?, ?, ?, ?)")
      .run(itemId, ordinal, blockId, text, sha(text), policy === undefined ? 0 : CLASS[policy], policy === undefined ? null : JSON.stringify([`sh-${policy}`]));
  };
  f.db.prepare("INSERT INTO collections(id, name, parent_id, created_at, updated_at) VALUES('shelf', 'Shelf', NULL, ?, ?)").run(stamp, stamp);
  const own = f.note(['sourdough owner words'], 'Owner log');
  const items = {} as Record<Policy, string>;
  for (const policy of POLICIES) {
    const id = f.note([`sourdough mine beside ${policy}`], mark('TITLE', policy));
    items[policy] = id;
    f.db.prepare('INSERT INTO shares(id, target_kind, item_id, capabilities, ai_policy, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?)').run(`sh-${policy}`, 'item', id, '[]', policy, stamp, stamp);
    f.db.prepare('UPDATE items SET title_guest_id = ?, title_guest_shares = ? WHERE id = ?').run('g1', JSON.stringify([`sh-${policy}`]), id);
    block(id, 1, `g-${policy}`, `sourdough ${mark('PASS', policy)} guest words`, policy);
    // Text read from a guest's file: a derived passage, classed from its artifact.
    f.db.prepare(
      `INSERT INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, params_hash, state, created_at, guest_id, guest_shares) VALUES(?, ?, 'text-extract', ?, 'text-extract', '1', '', 'ok', ?, 'g1', ?)`,
    ).run(`art-${policy}`, id, sha(`file ${policy}`), stamp, JSON.stringify([`sh-${policy}`]));
    block(id, DERIVED_ORDINAL_BASE, `p1.art-${policy}`, `sourdough ${mark('FILE', policy)} read from a guest file`, policy);
    f.db.prepare('INSERT INTO tags(id, name, created_at, guest_id, guest_shares) VALUES(?, ?, ?, ?, ?)').run(`tag-${policy}`, mark('TAG', policy), stamp, 'g1', JSON.stringify([`sh-${policy}`]));
    f.db.prepare('INSERT INTO collections(id, name, parent_id, created_at, updated_at, guest_id, guest_shares) VALUES(?, ?, NULL, ?, ?, ?, ?)').run(`book-${policy}`, mark('BOOK', policy), stamp, stamp, 'g1', JSON.stringify([`sh-${policy}`]));
    f.db.prepare('INSERT INTO collection_members(item_id, collection_id, added_at) VALUES(?, ?, ?)').run(id, 'shelf', stamp);
  }

  /** Embeds everything the backfill finds and runs the single-note summarizer it queues. */
  async function backfill(): Promise<void> {
    for (let i = 0; i < 20; i += 1) {
      await f.pipeline.backfillTick();
      const queued = f.jobs().filter((j) => j.state === 'queued');
      for (const job of queued) {
        await f.pipeline.runJob(job.kind as 'ai.embed', JSON.parse(job.payload_json), 1, new AbortController().signal);
        f.db.prepare('DELETE FROM jobs WHERE id = ?').run(job.id);
      }
      if (queued.length === 0 && i > 1) return;
    }
  }
  async function organizeItem(itemId: string): Promise<void> {
    organize.request(itemId);
    for (const job of f.jobs('ai.organize').filter((j) => j.state === 'queued')) {
      await f.pipeline.runJob('ai.organize', JSON.parse(job.payload_json), 1, new AbortController().signal);
      f.db.prepare('DELETE FROM jobs WHERE id = ?').run(job.id);
    }
  }
  /** The text of every request since `from`. */
  const sent = (from = 0): string => JSON.stringify(prompts.slice(from).map((p) => p.messages.map((m) => m.content)));
  const embedded = (): string => JSON.stringify(embedder.calls);
  const rows = <T>(sql: string, ...args: unknown[]): T[] => f.db.prepare(sql).all(...(args as never[])) as unknown as T[];
  return { f, h, prompts, answer, copilot, summaries, organize, shares, embeddings, items, own, block, backfill, organizeItem, sent, embedded, rows };
}

describe.skipIf(!realLibraryLoads)('guest writing and every AI reader', () => {
  it('excluded reaches nothing, read is embedded and cited but derives nothing, full is the owner’s', async () => {
    const w = world();
    w.answer.current = 'A short summary.';
    await w.backfill();
    expect(w.embedded()).toContain(mark('PASS', 'full'));
    expect(w.embedded()).toContain(mark('PASS', 'read'));
    expect(w.embedded()).toContain(mark('FILE', 'read'));
    expect(w.embedded()).not.toMatch(ANY('excluded'));
    // The single-note summarizer the backfill ran.
    expect(w.sent()).toContain(mark('PASS', 'full'));
    expect(w.sent()).not.toMatch(ANY('read'));
    expect(w.sent()).not.toMatch(ANY('excluded'));

    let from = w.prompts.length;
    w.answer.current = '{"answer":"ok"}';
    await w.copilot.ask({ question: 'Tell me about sourdough' }, OWNER);
    const asked = w.sent(from);
    expect(asked).toMatch(/QX(PASS|FILE)-FULL/);
    expect(asked).toMatch(/QX(PASS|FILE)-READ/);
    expect(asked).not.toMatch(ANY('excluded'));
    const user = w.prompts.at(-1)!.messages.at(-1)!.content;
    const lines = user.split('\n');
    for (const line of lines.filter((l) => ANY('read').test(l))) expect(line).toContain('(guest-written)');
    expect(lines.find((line) => line.includes('owner words'))).not.toContain('(guest-written)');

    from = w.prompts.length;
    w.answer.current = '{"summary":"s","points":[]}';
    for (const policy of POLICIES) await w.summaries.summarize({ kind: 'item', id: w.items[policy] }, OWNER);
    await w.summaries.summarize({ kind: 'collection', id: 'shelf' }, OWNER);
    w.answer.current = '{}';
    for (const id of [w.own, ...POLICIES.map((p) => w.items[p])]) await w.organizeItem(id);
    const derived = w.sent(from);
    for (const what of ['PASS', 'TITLE', 'TAG', 'BOOK']) expect(derived).toContain(mark(what, 'full'));
    expect(derived).not.toMatch(ANY('read'));
    expect(derived).not.toMatch(ANY('excluded'));
  });

  it('a stricter share policy purges vectors, summaries, proposals and thread turns made from the content', async () => {
    const w = world();
    const id = w.items.full;
    w.answer.current = 'A short summary.';
    await w.backfill();
    w.answer.current = '{"answer":"ok"}';
    const thread = await w.copilot.ask({ question: 'Tell me about sourdough' }, OWNER);
    w.answer.current = '{"summary":"s","points":[]}';
    await w.summaries.summarize({ kind: 'item', id }, OWNER);
    await w.summaries.summarize({ kind: 'collection', id: 'shelf' }, OWNER);
    w.answer.current = JSON.stringify({ title: { value: 'Another title', confidence: 0.9, reason: 'r' } });
    await w.organizeItem(id);
    const blockIds = (): string[] => w.h.store.entriesOfItem(id).map((r) => r.blockId).sort();
    expect(blockIds()).toContain('g-full');
    expect(w.rows('SELECT 1 FROM ai_proposals WHERE item_id = ?', id)).toHaveLength(1);

    w.shares.update('sh-full', { aiPolicy: 'excluded', basedOnRevision: 1 }, OWNER);

    expect(blockIds()).not.toContain('g-full');
    expect(blockIds()).not.toContain('p1.art-full');
    expect(blockIds()).toContain('b0');
    expect(w.rows('SELECT 1 FROM summaries')).toEqual([]);
    expect(w.rows('SELECT 1 FROM ai_proposals WHERE item_id = ?', id)).toEqual([]);
    expect(w.rows("SELECT 1 FROM derived_artifacts WHERE item_id = ? AND kind IN ('summary', 'proposal')", id)).toEqual([]);
    expect(() => w.copilot.getThread(thread.threadId)).toThrow();

    const from = w.prompts.length;
    w.answer.current = 'A short summary.';
    await w.backfill();
    w.answer.current = '{"answer":"ok"}';
    await w.copilot.ask({ question: 'Tell me about sourdough' }, OWNER);
    expect(blockIds()).not.toContain('g-full');
    expect(w.sent(from)).not.toContain(mark('PASS', 'full'));
    expect(w.sent(from)).not.toContain(mark('FILE', 'full'));
  });

  it('"Treat as mine" drops what was made and lets the content derive again', async () => {
    const w = world();
    const id = w.items.read;
    w.answer.current = '{"summary":"s","points":[]}';
    await w.summaries.summarize({ kind: 'item', id }, OWNER);

    expect(treatAsMineAndPurge(w.f.ctx, { kind: 'item', itemId: id })).toContain(id);
    expect(w.rows('SELECT 1 FROM summaries WHERE item_id = ?', id)).toEqual([]);
    const from = w.prompts.length;
    await w.summaries.summarize({ kind: 'item', id }, OWNER);
    expect(w.sent(from)).toContain(mark('FILE', 'read'));
  });

  it('a guest recording is not transcribed by itself unless its share is full', () => {
    const w = world();
    const stamp = new Date(w.f.now()).toISOString();
    for (const policy of POLICIES) {
      const blob = sha(`audio ${policy}`);
      w.f.db.prepare("INSERT INTO blobs(sha256, size, created_at, state) VALUES(?, 4, ?, 'ok')").run(blob, stamp);
      w.f.db.prepare("INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at, guest_id, guest_shares) VALUES(?, ?, ?, 'a.mp3', 'audio/mpeg', 4, 'attachment', ?, 'g1', ?)")
        .run(`att-${policy}`, w.items[policy], blob, stamp, JSON.stringify([`sh-${policy}`]));
    }
    expect(POLICIES.flatMap((p) => defaultRecordingTargets(w.f.db, w.items[p])).map((t) => t.attachmentId)).toEqual(['att-full']);
  });
});

describe('guest files and cloud recognition', () => {
  it('a file from an excluded share is never sent, also when the policy changed after the job was queued', async () => {
    const h = openCloudFixture();
    cleanups.push(() => h.fx.close());
    const stamp = new Date(h.fx.now()).toISOString();
    const share = async (name: string, policy: Policy): Promise<string> => {
      const made = await h.image(name);
      h.fx.db.prepare('INSERT INTO shares(id, target_kind, item_id, capabilities, ai_policy, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?)').run(`sh-${name}`, 'item', made.itemId, '[]', policy, stamp, stamp);
      h.fx.db.prepare('UPDATE attachments SET guest_id = ?, guest_shares = ? WHERE id = ?').run('g1', JSON.stringify([`sh-${name}`]), made.attachmentId);
      return made.itemId;
    };
    const excluded = await share('no.png', 'excluded');
    expect(await h.service.request(excluded, {}, OWNER)).toMatchObject({ pages: 0, queued: 0 });
    const later = await share('later.png', 'read');
    expect(await h.service.request(later, {}, OWNER)).toMatchObject({ queued: 1 });
    h.fx.db.prepare("UPDATE shares SET ai_policy = 'excluded' WHERE id = 'sh-later.png'").run();
    await h.runJobs();
    expect(h.provider.calls).toEqual([]);
  });
});

import { createHash } from 'node:crypto';
import { FAKE_PRICES, createFakeProvider } from '@dude-devtools/savesphere-ai';
import type { ChatRequest, FakeProvider } from '@dude-devtools/savesphere-ai';
import { JOB_KINDS } from '../../../queue/job-kinds.js';
import { createJobQueue } from '../../../queue/job-queue.js';
import { openAttachmentsFixture } from '../../attachments-fixture.js';
import { OWNER } from '../../notes-fixture.js';
import { createHubAi } from '../index.js';
import type { AiAudit } from '../ai-audit.js';
import { createAiPipeline } from './pipeline.js';
import type { AiPipelineDeps } from './pipeline.js';

export const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

/** Spec fixture of the AI pipeline (Milestone 1027): a real `savesphere.db`, the durable queue over it, `createHubAi` with a fake chat provider, the pipeline and a way to make notes with text. */
export function openPipelineFixture(options: { limits?: AiPipelineDeps['limits']; hubBusy?: () => boolean; tasks?: Array<'summaries' | 'embeddings' | 'organization' | 'transcription' | 'copilot'>; /** What the fake model answers (default a short summary). */ chatAnswer?: (request: ChatRequest) => string; /** `cloud`: the fake provider is a keyed cloud provider with a spend cap (the never-cloud and vault guards then matter). */ egress?: 'local' | 'cloud' } = {}) {
  const fx = openAttachmentsFixture('2026-12-17T10:00:00.000Z');
  const audit: AiAudit & { rows: Array<{ event: string; detail: Record<string, unknown> }> } = {
    rows: [], emit(event, detail) { this.rows.push({ event, detail }); }, atomic: (work) => work(),
  };
  const m = new Map<string, string>();
  const ai = createHubAi({ db: fx.db, secrets: { has: (id) => m.has(id), get: (id) => m.get(id) ?? null, put: (id, k) => { m.set(id, k); }, delete: (id) => m.delete(id) }, audit, now: fx.now });
  const cloud = options.egress === 'cloud';
  if (cloud) { ai.settings.addProvider({ id: 'fake', kind: 'anthropic', label: 'Fake', models: ['fake-model'] }, OWNER); m.set('fake', 'sk-ant-api03-not-a-real-key'); ai.settings.setCap(1_000_000, OWNER); }
  else ai.settings.addProvider({ id: 'fake', kind: 'local-openai', label: 'Fake', baseUrl: 'http://127.0.0.1:1', models: ['fake-model'] }, OWNER);
  const provider: FakeProvider = createFakeProvider({ id: 'fake', egress: cloud ? 'cloud' : 'local', slots: ['chat'], models: [{ id: 'fake-model', slots: ['chat'], contextLimit: 100_000 }], ...(cloud ? { prices: FAKE_PRICES } : {}), chatAnswer: options.chatAnswer ?? (() => 'A short summary.') });
  ai.providers.register(provider);
  for (const task of options.tasks ?? ['summaries']) ai.settings.update({ tasks: { [task]: { enabled: true, providerId: 'fake', model: 'fake-model' } } }, OWNER);
  const queue = createJobQueue({ db: fx.db, now: fx.now, kinds: [...JOB_KINDS] });
  const pipeline = createAiPipeline({
    ctx: fx.ctx, ai, audit, enqueue: (input) => queue.enqueue(input), cancelQueued: (kinds, o) => queue.cancelQueued(kinds, o), blobs: fx.blobs,
    ...(options.limits === undefined ? {} : { limits: options.limits }), hubBusy: options.hubBusy ?? (() => false),
  });

  /** A note with the given paragraphs as its materialized text blocks (what the materializer writes). */
  function note(paragraphs: string[], title = 'A note'): string {
    const item = fx.items.create({ type: 'note', title }, OWNER);
    setText(item.id, paragraphs);
    return item.id;
  }
  function setText(itemId: string, paragraphs: string[]): void {
    fx.db.prepare('DELETE FROM doc_blocks WHERE item_id = ? AND ordinal < 1000000000').run(itemId);
    paragraphs.forEach((text, i) => fx.db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, ?, ?, 'paragraph', ?, ?)").run(itemId, i, `b${i}`, text, sha(text)));
  }
  const jobs = (kind?: string): Array<{ id: string; kind: string; state: string; payload_json: string; idempotency_key: string; last_error: string | null; run_after: number }> =>
    fx.db.prepare(`SELECT id, kind, state, payload_json, idempotency_key, last_error, run_after FROM jobs ${kind === undefined ? '' : 'WHERE kind = ?'} ORDER BY rowid`).all(...(kind === undefined ? [] : [kind])) as never;
  return { ...fx, ai, audit, queue, pipeline, provider, note, setText, jobs, OWNER };
}
export type PipelineFixture = ReturnType<typeof openPipelineFixture>;

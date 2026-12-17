import type { ChatRequest } from '@dude-devtools/savesphere-ai';
import { AiJobFailure } from '../pipeline/failures.js';
import { openPipelineFixture } from '../pipeline/pipeline-fixture.js';
import { createHubOrganize } from './index.js';
import type { NearDuplicateStore } from './near-duplicates.js';

/** A string that must never reach a ledger row, a disclosure row, an audit row, a job row or an error: it is inside every note the specs organize. */
export const SENTINEL_NOTE = 'SENTINEL-NOTE-TEXT-16180';

export interface OrganizeFixtureOptions {
  /** The fake model's answer (a JSON text) or a function of the request; changeable later with `answer.current = ...`. */
  answer?: string | ((request: ChatRequest) => string);
  egress?: 'local' | 'cloud';
  vectors?: NearDuplicateStore;
  /** Turn the `organization` task on (default true). */
  taskEnabled?: boolean;
  /** Owner's automatic-apply opt-in. */
  autoFields?: Array<'title' | 'type_id' | 'tags' | 'notebook' | 'properties'>;
  threshold?: number;
}

/**
 * Spec fixture of organization (Milestone 1032): the AI pipeline fixture (real `savesphere.db`, durable queue, fake chat provider) plus the real organization stack and the real `ai.organize` processor. `runJobs()` plays the
 * queue runner. The fake model answers whatever `answer.current` says, so a spec can script a good proposal, a hostile one or one that obeys an injection. Never imported by production code.
 */
export function openOrganizeFixture(options: OrganizeFixtureOptions = {}) {
  const answer: { current: string | ((request: ChatRequest) => string) } = { current: options.answer ?? '{}' };
  const f = openPipelineFixture({
    tasks: options.taskEnabled === false ? [] : ['organization'], egress: options.egress ?? 'local',
    chatAnswer: (request) => (typeof answer.current === 'function' ? answer.current(request) : answer.current),
  });
  const organize = createHubOrganize({ ctx: f.ctx, notes: f, ai: f.ai, pipeline: f.pipeline, blobs: f.blobs, ...(options.vectors === undefined ? {} : { vectors: options.vectors }) });
  if (options.autoFields !== undefined || options.threshold !== undefined) {
    f.ai.settings.update({ ...(options.autoFields === undefined ? {} : { organizeAutoFields: options.autoFields }), ...(options.threshold === undefined ? {} : { autoApplyThreshold: options.threshold }) }, f.OWNER);
  }
  const ok = { confidence: 0.9, reason: 'a reason' };

  const queued = (): Array<{ id: string; state: string; payload: Record<string, unknown> }> =>
    f.jobs('ai.organize').filter((j) => j.state === 'queued').map((j) => ({ id: j.id, state: j.state, payload: JSON.parse(j.payload_json) as Record<string, unknown> }));

  /** Runs every queued organize job once, the way the queue runner does. */
  async function runJobs(): Promise<Array<{ ended: 'succeeded' | 'failed'; summary: string; outcome?: string }>> {
    const out: Array<{ ended: 'succeeded' | 'failed'; summary: string; outcome?: string }> = [];
    for (const job of queued()) {
      f.db.prepare("UPDATE jobs SET state = 'running' WHERE id = ?").run(job.id);
      try {
        const result = await f.pipeline.runJob('ai.organize', job.payload, 1, new AbortController().signal);
        f.db.prepare("UPDATE jobs SET state = 'succeeded', finished_at = ?, result_json = ?, last_error = NULL WHERE id = ?").run(f.now(), JSON.stringify({ summary: result.summary }), job.id);
        out.push({ ended: 'succeeded', summary: result.summary });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'failed';
        f.db.prepare("UPDATE jobs SET state = 'failed', finished_at = ?, last_error = ? WHERE id = ?").run(f.now(), message, job.id);
        out.push({ ended: 'failed', summary: `${error instanceof AiJobFailure ? error.code : 'error'}: ${message}` });
      }
    }
    return out;
  }

  /** Asks for a proposal for `itemId` (the owner's request) and runs the job. */
  async function organizeNow(itemId: string): Promise<ReturnType<typeof runJobs>> {
    const requested = organize.service.request(itemId);
    if (!requested.queued) throw new Error(`not queued: ${requested.reason}`);
    return runJobs();
  }

  const rows = <T>(sql: string, ...args: unknown[]): T[] => f.db.prepare(sql).all(...(args as never[])) as unknown as T[];
  const everythingKept = (): string => JSON.stringify([
    rows('SELECT * FROM ai_disclosures'), rows('SELECT * FROM ai_ledger'), f.audit.rows, rows('SELECT * FROM audit_outbox'),
    rows('SELECT payload_json, idempotency_key, result_json, last_error FROM jobs'), rows("SELECT * FROM settings WHERE key NOT LIKE 'doc:%'"), rows('SELECT * FROM ai_organize_prior'),
    rows('SELECT * FROM structure_revisions'),
  ]);
  return {
    ...f, organize, answer, ok, queued, runJobs, organizeNow, rows, everythingKept,
    /** The first note (title, text) the fixture made. */
    makeNote: (title = 'Pad thai', text = `${SENTINEL_NOTE} Fry the noodles.`, inbox = true): string => {
      const id = f.note([text], title);
      // A capture puts the item in the inbox (a note made by hand does not).
      if (inbox) f.db.prepare("UPDATE items SET inbox_at = ?, inbox_reason = 'capture' WHERE id = ?").run(new Date(f.now()).toISOString(), id);
      return id;
    },
    item: (id: string) => f.items.get(id)!,
    revisions: (id: string) => rows<{ revision: number; actor: string | null }>('SELECT revision, actor FROM item_revisions WHERE item_id = ? ORDER BY revision', id),
  };
}
export type OrganizeFixture = ReturnType<typeof openOrganizeFixture>;

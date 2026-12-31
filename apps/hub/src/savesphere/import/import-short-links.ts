import { normalizeUrl } from '@dude-devtools/savesphere';
import type { ResolveAll, SafeFetch } from '../../net/safe-fetch/index.js';
import { SafeFetchError, safeFetch } from '../../net/safe-fetch/index.js';
import { PermanentJobError } from '../../queue/job-error.js';
import type { JobResult } from '../../queue/job-kinds.js';
import type { EnqueueInput } from '../../queue/job-queue.js';
import { feedBookmark } from '../capture/bookmark-rows.js';
import type { CaptureService } from '../capture/capture-service.js';
import { GUARD_REASONS, auditFetchBlocked } from '../capture/fetch-audit.js';
import { SYSTEM_ACTOR, commit, iso } from '../context.js';
import type { SaveSphereContext } from '../context.js';
import { TIKTOK_IMPORT_KIND, isTikTokShortLink } from './importers/tiktok/tiktok-links.js';

/**
 * Short-link resolution after a TikTok import (32-SS3, Milestone 916, PD-197 importer 7, PD-185, PD-190). The importer stages TikTok short links (`vm.tiktok.com/<code>`, `vt.tiktok.com/<code>`,
 * `tiktok.com/t/<code>`) as they are and fetches nothing. When the commit finishes, the import run service queues ONE `import.resolve-links` job for the run; this module is that job's logic.
 *
 * - **Same path as a metadata refetch.** The final URL is handed to `CaptureService.resolveFinalUrl` (PD-185): a bookmark that already exists for that URL is bumped ("seen again", back to the inbox,
 *   `capture-duplicate` audited, the new item trashed, never a second bookmark), otherwise the bookmark's `normalized_url` becomes the final URL's; `bookmarks.final_url` records it either way. A bookmark the
 *   link-fetch job (`capture.fetch-metadata`) already followed (it has a `final_url`) is resolved from that, with no request. The bookmark stays `pending`, so the ordinary metadata fetch then reads the
 *   video page.
 * - **Throttled.** One request at a time, at least `intervalMs` (1.1 s) apart, through the SSRF-safe fetcher (`net/safe-fetch`: every hop re-checked, a redirect to a private or forbidden address is
 *   refused and the bookmark marked `blocked`). A 429, a 5xx or a transient network failure is retried with a growing backoff (5, 15, 45 seconds); a link that still fails stays as it is and two such links
 *   in a row end the round and pause it (15 minutes) before the next.
 * - **Resumable and capped.** What is left to resolve is read from the library each time (a bookmark whose `normalized_url` is still a short link), so a crashed or cancelled job loses nothing. A round resolves
 *   at most `perJob` (500) links; a round that leaves more queues the next one (`round + 1`); at most `maxRounds` (6) rounds, so at most 3,000 requests per run. Anything left is not resolved.
 * - **Report.** When the last round ends, the run's report gets `short-link-unresolved` with the count of short links still unresolved (and loses `short-link-pending`); a bookmark whose fetch was refused or
 *   answered 4xx is marked `blocked` or `failed` and counted. A short link that could not be resolved stays as the short link.
 * - **Switch.** With automatic link fetching off (`capture.link-fetch`), nothing is fetched and every short link is counted as unresolved.
 * Nothing audited or logged here carries a URL, a title or an address: the SSRF refusals use the shared `fetch-blocked` audit (reason, hop and host name).
 */
export const IMPORT_RESOLVE_LINKS_KIND = 'import.resolve-links';
export const SHORT_LINK_INTERVAL_MS = 1100;
export const SHORT_LINKS_PER_JOB = 500;
export const SHORT_LINK_MAX_ROUNDS = 6;
export const SHORT_LINK_BACKOFF_MS: readonly number[] = [5_000, 15_000, 45_000];
export const SHORT_LINK_PAUSE_MS = 15 * 60_000;
export const IMPORT_RESOLVE_JOB_TIMEOUT_MS = 30 * 60_000;
export const IMPORT_RESOLVE_MAX_ATTEMPTS = 2;
const URL_COLUMN_MAX = 8192;
/** Consecutive links that stay unreachable after their backoff before a round pauses. */
const TROUBLE_LIMIT = 2;

export interface ShortLinkDeps {
  capture: Pick<CaptureService, 'resolveFinalUrl'>;
  /** The durable queue's `enqueue`; without it the next round is not queued (and nothing is queued after the commit). */
  enqueue?: (input: EnqueueInput) => { id: string; created: boolean };
  /** Whether automatic link fetching is on (`capture.link-fetch`). Default: on. */
  enabled?: () => boolean;
  /** Replaces the production fetcher (specs). */
  fetch?: SafeFetch;
  resolveAll?: ResolveAll;
  /** Specs: a clock and a sleep that advances it. */
  clock?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  intervalMs?: number;
  perJob?: number;
  maxRounds?: number;
  backoffMs?: readonly number[];
  pauseMs?: number;
}

export interface ShortLinkResolver {
  /** Queues the first round for a committed run (idempotent: one job per run and round). */
  enqueue(runId: string): void;
  /**
   * The sweep's re-queue (32-SS6, Milestone 1094): a committed run still waiting on short links with no queued or running job (the enqueue failed, or the job died) gets its next round;
   * past the last round the run is closed with what is left unresolved. Returns the jobs queued.
   */
  resume(): number;
  /** One `import.resolve-links` job. */
  run(payload: unknown, attempt: number, signal?: AbortSignal): Promise<JobResult>;
}

interface Candidate { id: string; sourceId: string; url: string; normalized: string; finalUrl: string | null; state: string }

const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted === true) { resolve(); return; }
    const timer = setTimeout(done, ms);
    function done(): void { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); }
    signal?.addEventListener('abort', done, { once: true });
  });

type Fetched = { kind: 'ok'; finalUrl: string } | { kind: 'blocked'; code: string } | { kind: 'failed'; code: string } | { kind: 'trouble' };

export function createShortLinkResolver(ctx: SaveSphereContext, deps: ShortLinkDeps): ShortLinkResolver {
  const { db } = ctx;
  const fetcher = deps.fetch ?? safeFetch;
  const clock = deps.clock ?? Date.now;
  const sleep = deps.sleep ?? defaultSleep;
  const intervalMs = deps.intervalMs ?? SHORT_LINK_INTERVAL_MS;
  const perJob = deps.perJob ?? SHORT_LINKS_PER_JOB;
  const maxRounds = deps.maxRounds ?? SHORT_LINK_MAX_ROUNDS;
  const backoff = deps.backoffMs ?? SHORT_LINK_BACKOFF_MS;
  const pauseMs = deps.pauseMs ?? SHORT_LINK_PAUSE_MS;

  const queue = (runId: string, round: number, runAfter?: number): void => {
    try {
      deps.enqueue?.({
        kind: IMPORT_RESOLVE_LINKS_KIND, payload: { runId, round }, idempotencyKey: `${IMPORT_RESOLVE_LINKS_KIND}:${runId}:${round}`, maxAttempts: IMPORT_RESOLVE_MAX_ATTEMPTS, priority: -1,
        ...(runAfter === undefined ? {} : { runAfter }),
      });
    } catch { /* the run stays as it is; nothing else depends on this job */ }
  };

  /** The run's bookmarks that are still on a short link (the library is the state, so a resume needs nothing else). */
  function shortLinksOf(runId: string): Candidate[] {
    const rows = db.prepare(
      `SELECT b.item_id AS id, s.source_id AS sourceId, b.url, b.normalized_url AS normalized, b.final_url AS finalUrl, b.fetch_state AS state
       FROM import_sources s JOIN bookmarks b ON b.item_id = s.item_id JOIN items i ON i.id = b.item_id
       WHERE s.source_kind = ? AND s.run_id = ? AND i.trashed_at IS NULL AND b.normalized_url LIKE '%tiktok.com/%' ORDER BY s.created_at, s.source_id`,
    ).all(TIKTOK_IMPORT_KIND, runId) as unknown as Candidate[];
    return rows.filter((row) => isTikTokShortLink(row.normalized));
  }

  /** A link the job may still try: not refused, not answered with a client error. */
  const actionable = (row: Candidate): boolean => row.state === 'pending' || (row.state === 'done' && row.finalUrl !== null);

  const mark = (itemId: string, state: 'blocked' | 'failed', code: string): void => {
    commit(ctx, () => {
      db.prepare('UPDATE bookmarks SET fetch_state = ?, fetch_error = ?, fetched_at = ? WHERE item_id = ?').run(state, code, iso(ctx.now()), itemId);
      feedBookmark(ctx, itemId);
    });
  };

  /** Follows one short link, with backoff on 429, 5xx and transient failures. */
  async function follow(row: Candidate, wait: () => Promise<void>, signal: AbortSignal | undefined): Promise<Fetched> {
    for (let attempt = 0; ; attempt += 1) {
      const stopped = (): boolean => signal?.aborted === true;
      if (stopped()) return { kind: 'trouble' };
      await wait();
      if (stopped()) return { kind: 'trouble' };
      let status = 0;
      let finalUrl = '';
      try {
        const page = await fetcher(row.url, {
          kind: 'html', accept: () => true, onBlocked: (event) => auditFetchBlocked(ctx, row.id, event), ...(deps.resolveAll === undefined ? {} : { resolveAll: deps.resolveAll }),
        });
        status = page.status;
        finalUrl = page.finalUrl;
      } catch (error) {
        if (error instanceof SafeFetchError && GUARD_REASONS.has(error.reason)) return { kind: 'blocked', code: error.reason };
        if (error instanceof SafeFetchError && (error.reason === 'too-large' || error.reason === 'content-encoding' || error.reason === 'content-type')) return { kind: 'failed', code: 'unresolved' };
        status = -1;
      }
      if (status >= 200 && status < 300) return finalUrl.length > 0 && finalUrl.length <= URL_COLUMN_MAX ? { kind: 'ok', finalUrl } : { kind: 'failed', code: 'unresolved' };
      if (status >= 400 && status < 500 && status !== 429) return { kind: 'failed', code: 'http-4xx' };
      if (status >= 300 && status < 400) return { kind: 'failed', code: 'unresolved' };
      // 429, 5xx, or a DNS, timeout or network failure: back off and try again, up to the list's length.
      const pause = backoff[attempt];
      if (pause === undefined) return { kind: 'trouble' };
      await sleep(pause, signal);
    }
  }

  /** Hands a resolved address to the shared PD-185 path. Returns whether the bookmark was folded into an existing one. */
  function apply(row: Candidate, finalUrl: string): 'folded' | 'rekeyed' | 'unresolved' {
    const normalized = normalizeUrl(finalUrl);
    if (normalized === null || normalized === row.normalized || isTikTokShortLink(finalUrl)) return 'unresolved';
    const outcome = deps.capture.resolveFinalUrl(row.id, finalUrl, SYSTEM_ACTOR);
    if (outcome.folded) return 'folded';
    commit(ctx, () => {
      db.prepare('UPDATE bookmarks SET final_url = ? WHERE item_id = ?').run(finalUrl, row.id);
      feedBookmark(ctx, row.id);
    });
    return 'rekeyed';
  }

  /** The end of the last round: the run's warnings and stored report say what is still unresolved. */
  function finish(runId: string): number {
    const left = shortLinksOf(runId);
    const sourceIds = left.slice(0, 5).map((row) => row.sourceId);
    const reword = (list: unknown): Array<{ code: string; count: number; sourceIds: string[] }> => {
      const kept = (Array.isArray(list) ? list as Array<{ code: string; count: number; sourceIds: string[] }> : []).filter((w) => w.code !== 'short-link-pending' && w.code !== 'short-link-unresolved');
      if (left.length > 0) kept.push({ code: 'short-link-unresolved', count: left.length, sourceIds });
      return kept.sort((a, b) => (a.code < b.code ? -1 : 1)).slice(0, 50);
    };
    commit(ctx, () => {
      const row = db.prepare('SELECT warnings_json, report_json FROM import_runs WHERE id = ?').get(runId) as { warnings_json: string; report_json: string | null } | undefined;
      if (row === undefined) return;
      let warnings: unknown = [];
      try { warnings = JSON.parse(row.warnings_json); } catch { /* none */ }
      let report: string | null = row.report_json;
      if (report !== null) {
        try {
          const parsed = JSON.parse(report) as { warnings?: unknown };
          report = JSON.stringify({ ...parsed, warnings: reword(parsed.warnings) });
        } catch { /* the report is rebuilt from the warnings when it is read */ report = null; }
      }
      db.prepare('UPDATE import_runs SET warnings_json = ?, report_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(reword(warnings)), report, iso(ctx.now()), runId);
    });
    return left.length;
  }

  async function run(payload: unknown, attempt: number, signal?: AbortSignal): Promise<JobResult> {
    void attempt;
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) throw new PermanentJobError('The job payload must be an object.');
    const { runId, round: roundRaw } = payload as { runId?: unknown; round?: unknown };
    if (typeof runId !== 'string' || runId.length === 0 || runId.length > 64) throw new PermanentJobError('The job payload "runId" must be a run id.');
    const round = typeof roundRaw === 'number' && Number.isInteger(roundRaw) && roundRaw >= 0 && roundRaw < 1000 ? roundRaw : 0;
    const row = db.prepare('SELECT source_kind, state FROM import_runs WHERE id = ?').get(runId) as { source_kind: string; state: string } | undefined;
    if (row === undefined || row.source_kind !== TIKTOK_IMPORT_KIND || row.state !== 'committed') return { summary: 'That import has no short links to resolve.' };

    if (deps.enabled !== undefined && !deps.enabled()) {
      const unresolved = finish(runId);
      return { summary: 'Automatic link fetching is off; the short links were not resolved.', data: { resolved: 0, folded: 0, unresolved } };
    }

    const interrupted = (): boolean => signal?.aborted === true;
    let lastAt = Number.NEGATIVE_INFINITY;
    const wait = async (): Promise<void> => {
      const due = lastAt + intervalMs - clock();
      if (due > 0) await sleep(due, signal);
      lastAt = clock();
    };

    const todo = shortLinksOf(runId).filter(actionable);
    let requests = 0;
    let resolved = 0;
    let folded = 0;
    let refused = 0;
    let trouble = 0;
    let paused = false;
    for (const candidate of todo) {
      if (interrupted()) throw new Error('The resolution was interrupted; it will resume.');
      let finalUrl = candidate.finalUrl;
      if (finalUrl === null) {
        if (requests >= perJob) break;
        requests += 1;
        const result = await follow(candidate, wait, signal);
        if (interrupted()) throw new Error('The resolution was interrupted; it will resume.');
        if (result.kind === 'trouble') {
          trouble += 1;
          if (trouble >= TROUBLE_LIMIT) { paused = true; break; }
          continue;
        }
        // Any definite answer (even a refusal) shows the network works.
        trouble = 0;
        if (result.kind === 'blocked') { mark(candidate.id, 'blocked', result.code); refused += 1; continue; }
        if (result.kind === 'failed') { mark(candidate.id, 'failed', result.code); refused += 1; continue; }
        finalUrl = result.finalUrl;
      }
      const outcome = apply(candidate, finalUrl);
      if (outcome === 'unresolved') { mark(candidate.id, 'failed', 'unresolved'); refused += 1; } else { resolved += 1; if (outcome === 'folded') folded += 1; }
    }

    const remaining = shortLinksOf(runId).filter(actionable).length;
    let unresolved = 0;
    if (remaining > 0 && round + 1 < maxRounds) queue(runId, round + 1, clock() + (paused ? pauseMs : intervalMs));
    else unresolved = finish(runId);
    const summary = remaining > 0 && round + 1 < maxRounds
      ? `Resolved ${resolved} short link${resolved === 1 ? '' : 's'}; ${remaining} left for the next round.`
      : `Resolved ${resolved} short link${resolved === 1 ? '' : 's'}; ${unresolved} left unresolved.`;
    return { summary, data: { round, requests, resolved, folded, refused, remaining, unresolved, paused } };
  }

  function resume(): number {
    const waiting = db.prepare("SELECT id FROM import_runs WHERE source_kind = ? AND state = 'committed' AND warnings_json LIKE '%short-link-pending%'").all(TIKTOK_IMPORT_KIND) as unknown as Array<{ id: string }>;
    let queued = 0;
    for (const { id } of waiting) {
      const prefix = `${IMPORT_RESOLVE_LINKS_KIND}:${id}:`;
      const jobs = db.prepare('SELECT idempotency_key AS key, state FROM jobs WHERE substr(idempotency_key, 1, length(?)) = ?').all(prefix, prefix) as unknown as Array<{ key: string; state: string }>;
      if (jobs.some((job) => job.state === 'queued' || job.state === 'running')) continue;
      const round = jobs.reduce((next, job) => Math.max(next, (Number(job.key.slice(prefix.length)) || 0) + 1), 0);
      if (round >= maxRounds) { finish(id); continue; }
      queue(id, round);
      queued += 1;
    }
    return queued;
  }

  return { enqueue: (runId) => queue(runId, 0), resume, run };
}

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { JOB_KINDS } from '../../queue/job-kinds.js';
import { createDefaultJobHandlers } from '../../queue/handlers.js';
import { SafeFetchError } from '../../net/safe-fetch/index.js';
import type { ResolveAll, SafeFetch, SafeFetchOptions, SafeFetchResult } from '../../net/safe-fetch/index.js';
import { createTestSafeFetch } from '../../net/safe-fetch/safe-fetch.testing.js';
import { OWNER_PRINCIPAL } from '../attachments-fixture.js';
import { nextKey } from '../capture/capture-fixture.js';
import { OWNER } from '../notes-fixture.js';
import { IMPORT_RESOLVE_LINKS_KIND, SHORT_LINK_BACKOFF_MS, SHORT_LINK_INTERVAL_MS } from './import-short-links.js';
import { importerWorld } from './importers/importer-fixtures.js';
import type { ImporterWorld } from './importers/importer-fixtures.js';

/**
 * The short-link resolution after a TikTok import (32-SS3, Milestone 916): the `import.resolve-links` job. A fake clock and sleep stand in for time, a fake fetcher (and, for the redirect cases, the real
 * fetcher against a local server) for the network. What it proves: nothing is fetched before the job; one request at a time, never closer together than the interval; a redirect to a private address is
 * refused; 429, 5xx and network failures back off and, past the backoff, pause the round; the per-run cap; a resumed job does not redo finished links; a link that already has a bookmark is folded into it
 * (never a second one); an unresolved link stays a short link and is counted in the report.
 */
const worlds: ImporterWorld[] = [];
afterEach(() => { for (const w of worlds.splice(0)) w.close(); });
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const shorts = (n: number): string[] => Array.from({ length: n }, (_, i) => `https://vm.tiktok.com/ZM${String(i).padStart(4, '0')}/`);
const canonical = (i: number): string => `https://www.tiktok.com/@creator/video/70000000000000${String(i).padStart(5, '0')}`;
const exportOf = (links: readonly string[]): Uint8Array => utf8(JSON.stringify({ Activity: { 'Favorite Videos': { FavoriteVideoList: links.map((Link) => ({ Date: '2024-01-02 03:04:05', Link })) } } }));

interface Clocked {
  now: number;
  sleeps: number[];
  /** The clock time of every request the fetcher saw. */
  requests: Array<{ url: string; at: number }>;
  inFlight: number;
  maxInFlight: number;
}

type Reply = Partial<SafeFetchResult> | SafeFetchError | ((attempt: number) => Partial<SafeFetchResult> | SafeFetchError);

interface Row { id: string; url: string; normalized: string; finalUrl: string | null; state: string; error: string | null }

interface Harness {
  w: ImporterWorld;
  time: Clocked;
  routes: Map<string, Reply>;
  runId: string;
  run(round?: number, signal?: AbortSignal): ReturnType<ImporterWorld['service']['runResolveLinks']>;
  rows(): Row[];
}

async function start(links: readonly string[], seams: { enabled?: () => boolean; perJob?: number; maxRounds?: number; fetch?: SafeFetch; resolveAll?: ResolveAll; onSleep?: (time: Clocked) => void } = {}): Promise<Harness> {
  const time: Clocked = { now: 1_000_000, sleeps: [], requests: [], inFlight: 0, maxInFlight: 0 };
  const routes = new Map<string, Reply>();
  const attempts = new Map<string, number>();
  const fake: SafeFetch = async (url: string, options: SafeFetchOptions = {}) => {
    time.requests.push({ url, at: time.now });
    time.inFlight += 1;
    time.maxInFlight = Math.max(time.maxInFlight, time.inFlight);
    try {
      await Promise.resolve();
      const attempt = (attempts.get(url) ?? 0) + 1;
      attempts.set(url, attempt);
      const route = routes.get(url);
      if (route === undefined) throw new SafeFetchError('dns');
      const reply = typeof route === 'function' ? route(attempt) : route;
      if (reply instanceof SafeFetchError) { options.onBlocked?.({ reason: reply.reason, host: 'vm.tiktok.com', hop: reply.hop }); throw reply; }
      return { status: 200, finalUrl: url, contentType: 'text/html', body: Buffer.alloc(0), redirects: 1, hops: [], ...reply };
    } finally {
      time.inFlight -= 1;
    }
  };
  const w = importerWorld(undefined, {
    shortLinks: {
      fetch: seams.fetch ?? fake, clock: () => time.now, sleep: async (ms) => { time.sleeps.push(ms); time.now += ms; seams.onSleep?.(time); },
      ...(seams.enabled === undefined ? {} : { enabled: seams.enabled }), ...(seams.perJob === undefined ? {} : { perJob: seams.perJob }), ...(seams.maxRounds === undefined ? {} : { maxRounds: seams.maxRounds }),
      ...(seams.resolveAll === undefined ? {} : { resolveAll: seams.resolveAll }),
    },
  });
  worlds.push(w);
  const runId = await w.previewed('tiktok', exportOf(links), 'user_data.json');
  await w.commit(runId);
  const h: Harness = {
    w, time, routes, runId,
    run: (round = 0, signal) => w.service.runResolveLinks({ runId, round }, 1, signal),
    rows: () => w.fx.rows('SELECT b.item_id AS id, b.url AS url, b.normalized_url AS normalized, b.final_url AS finalUrl, b.fetch_state AS state, b.fetch_error AS error FROM bookmarks b JOIN items i ON i.id = b.item_id WHERE i.trashed_at IS NULL ORDER BY b.url') as unknown as Row[],
  };
  return h;
}

const warningCodes = (h: Harness): Array<[string, number]> => h.w.service.report(h.runId).warnings.map((x) => [x.code, x.count]);

describe('queueing: nothing is fetched until the job runs', () => {
  it('the commit queues ONE job for the run, keyed by run and round; parse, preview and commit made no request', async () => {
    const h = await start(shorts(2));
    const job = h.w.queued.filter((q) => q.kind === IMPORT_RESOLVE_LINKS_KIND);
    expect(job).toHaveLength(1);
    expect(job[0]).toMatchObject({ payload: { runId: h.runId, round: 0 }, idempotencyKey: `${IMPORT_RESOLVE_LINKS_KIND}:${h.runId}:0`, priority: -1 });
    expect(h.time.requests).toEqual([]);
    expect(h.rows().map((r) => [r.url, r.state, r.finalUrl])).toEqual(shorts(2).map((u) => [u, 'pending', null]));
    expect(warningCodes(h)).toEqual([['short-link-pending', 2]]);
  });

  it('a run of another importer queues nothing', async () => {
    const w = importerWorld();
    worlds.push(w);
    const id = await w.previewed('browser-bookmarks', utf8('<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><DT><A HREF="https://example.test/a">A</A></DL>'), 'b.html');
    await w.commit(id);
    expect(w.queued.filter((q) => q.kind === IMPORT_RESOLVE_LINKS_KIND)).toEqual([]);
    expect((await w.service.runResolveLinks({ runId: id, round: 0 }, 1)).summary).toMatch(/no short links/);
  });
});

describe('resolution', () => {
  it('follows each short link to its final address, re-keys the bookmark and records the final URL; the bookmark stays pending for the metadata fetch', async () => {
    const h = await start(shorts(3));
    shorts(3).forEach((url, i) => h.routes.set(url, { finalUrl: `${canonical(i)}?lang=en&utm_source=copy` }));
    const result = await h.run();
    expect(result.summary).toBe('Resolved 3 short links; 0 left unresolved.');
    expect(h.rows().map((r) => [r.url, r.normalized, r.finalUrl, r.state])).toEqual(shorts(3).map((u, i) => [u, `${canonical(i)}?lang=en`, `${canonical(i)}?lang=en&utm_source=copy`, 'pending']));
    // The report no longer promises resolution and has no unresolved short links.
    expect(warningCodes(h)).toEqual([]);
  });

  it('is throttled: one request at a time, never closer together than the interval, however long the list', async () => {
    const h = await start(shorts(6));
    shorts(6).forEach((url, i) => h.routes.set(url, { finalUrl: canonical(i) }));
    await h.run();
    expect(h.time.requests).toHaveLength(6);
    expect(h.time.maxInFlight).toBe(1);
    const gaps = h.time.requests.slice(1).map((r, i) => r.at - h.time.requests[i]!.at);
    expect(gaps.every((gap) => gap >= SHORT_LINK_INTERVAL_MS)).toBe(true);
    expect(SHORT_LINK_INTERVAL_MS).toBeGreaterThanOrEqual(1000);
  });

  it('folds a link whose final address is already a bookmark: the original is bumped and logged seen-again, no second bookmark', async () => {
    const h = await start(shorts(2));
    const original = h.w.fx.capture.capture({ idempotencyKey: nextKey(), channel: 'quick', url: canonical(0) }, { actor: OWNER, principal: OWNER_PRINCIPAL }).result.itemId;
    h.routes.set(shorts(2)[0]!, { finalUrl: `${canonical(0)}?utm_source=copy` });
    h.routes.set(shorts(2)[1]!, { finalUrl: canonical(1) });
    await h.run();
    const live = h.rows();
    expect(live.filter((r) => r.normalized === canonical(0))).toHaveLength(1);
    expect(live.find((r) => r.normalized === canonical(0))!.id).toBe(original);
    expect(live).toHaveLength(2);
    expect(h.w.fx.rows("SELECT kind FROM capture_events WHERE item_id = ? AND kind = 'seen-again'", original)).toHaveLength(1);
    // The imported item is in the trash, not deleted; a re-run of the import does not bring it back.
    expect(h.w.fx.rows("SELECT COUNT(*) AS n FROM items WHERE trashed_at IS NOT NULL")).toEqual([{ n: 1 }]);
    const again = await h.w.previewed('tiktok', exportOf(shorts(2)), 'user_data.json');
    await h.w.commit(again);
    expect(h.w.run(again).commit).toMatchObject({ created: 0, failed: 0 });
    expect(h.rows()).toHaveLength(2);
  });

  it('a link the metadata fetch already followed is resolved from its final URL with no request', async () => {
    const h = await start(shorts(2));
    const [first] = h.rows();
    h.w.fx.db.prepare("UPDATE bookmarks SET fetch_state = 'done', final_url = ? WHERE item_id = ?").run(canonical(9), first!.id);
    shorts(2).forEach((url, i) => h.routes.set(url, { finalUrl: canonical(i) }));
    await h.run();
    expect(h.time.requests).toHaveLength(1);
    expect(h.rows().find((r) => r.id === first!.id)!.normalized).toBe(canonical(9));
  });

  it('an address that does not leave the short link, or lands on another short link, stays unresolved and is counted', async () => {
    const h = await start(shorts(2));
    h.routes.set(shorts(2)[0]!, { finalUrl: shorts(2)[0]! });
    h.routes.set(shorts(2)[1]!, { finalUrl: 'https://vt.tiktok.com/ZSother/' });
    const result = await h.run();
    expect(result.summary).toBe('Resolved 0 short links; 2 left unresolved.');
    expect(h.rows().every((r) => r.state === 'failed' && r.error === 'unresolved')).toBe(true);
    expect(warningCodes(h)).toEqual([['short-link-unresolved', 2]]);
  });

  it('a 404 is final (not retried); the link stays a short link and is counted in the report', async () => {
    const h = await start(shorts(2));
    h.routes.set(shorts(2)[0]!, { status: 404, finalUrl: shorts(2)[0]! });
    h.routes.set(shorts(2)[1]!, { finalUrl: canonical(1) });
    await h.run();
    expect(h.time.requests).toHaveLength(2);
    const rows = h.rows();
    expect(rows.find((r) => r.url === shorts(2)[0])).toMatchObject({ state: 'failed', error: 'http-4xx', normalized: shorts(2)[0] });
    expect(warningCodes(h)).toEqual([['short-link-unresolved', 1]]);
    const report = h.w.service.report(h.runId);
    expect(report.warnings.find((x) => x.code === 'short-link-unresolved')!.sourceIds).toHaveLength(1);
  });

  it('with automatic link fetching off nothing is fetched and every short link is counted as unresolved', async () => {
    const h = await start(shorts(2), { enabled: () => false });
    const result = await h.run();
    expect(h.time.requests).toEqual([]);
    expect(result.summary).toMatch(/off/);
    expect(warningCodes(h)).toEqual([['short-link-unresolved', 2]]);
  });
});

describe('refusals and backoff', () => {
  it('429 backs off 5 s then 15 s and the third try gets through', async () => {
    const h = await start(shorts(1));
    h.routes.set(shorts(1)[0]!, (attempt) => (attempt < 3 ? { status: 429, finalUrl: shorts(1)[0]! } : { finalUrl: canonical(0) }));
    await h.run();
    expect(h.time.requests).toHaveLength(3);
    expect(h.time.sleeps.slice(0, 2)).toEqual([SHORT_LINK_BACKOFF_MS[0], SHORT_LINK_BACKOFF_MS[1]]);
    expect(h.rows()[0]!.normalized).toBe(canonical(0));
  });

  it('a 5xx and a network failure back off the same way', async () => {
    const h = await start(shorts(2));
    h.routes.set(shorts(2)[0]!, (attempt) => (attempt < 2 ? { status: 503, finalUrl: shorts(2)[0]! } : { finalUrl: canonical(0) }));
    h.routes.set(shorts(2)[1]!, (attempt) => (attempt < 2 ? new SafeFetchError('network') : { finalUrl: canonical(1) }));
    await h.run();
    expect(h.time.requests).toHaveLength(4);
    expect(h.time.sleeps[0]).toBe(SHORT_LINK_BACKOFF_MS[0]);
    expect(h.rows().map((r) => r.normalized)).toEqual([canonical(0), canonical(1)]);
  });

  it('a link that is still refused after the whole backoff is left pending; two in a row pause the round and queue the next one later', async () => {
    const h = await start(shorts(4));
    shorts(4).forEach((url) => h.routes.set(url, { status: 429, finalUrl: url }));
    const before = h.time.now;
    const result = await h.run();
    // Two links tried (1 + 3 backoff retries each), then the round stopped; the other two were not touched.
    expect(h.time.requests).toHaveLength(2 * (SHORT_LINK_BACKOFF_MS.length + 1));
    expect(result.data).toMatchObject({ paused: true, remaining: 4, resolved: 0 });
    expect(h.rows().every((r) => r.state === 'pending' && r.normalized === r.url)).toBe(true);
    const next = h.w.queued.filter((q) => q.kind === IMPORT_RESOLVE_LINKS_KIND)[1]!;
    expect(next).toMatchObject({ payload: { runId: h.runId, round: 1 }, idempotencyKey: `${IMPORT_RESOLVE_LINKS_KIND}:${h.runId}:1` });
    expect(next.runAfter!).toBeGreaterThanOrEqual(before + 15 * 60_000);
  });

  it('a redirect to a private address is refused by the guard: the link is marked blocked, stays a short link, is audited without a URL, and the other links go on', async () => {
    const guard = await localGuard();
    try {
      const h = await start(['http://vm.tiktok.com/ZMevil/', 'http://vm.tiktok.com/ZMgood/'], { fetch: guard.fetch, resolveAll: guard.resolveAll });
      await h.run();
      const rows = h.rows();
      expect(rows.find((r) => r.url.endsWith('ZMevil/'))).toMatchObject({ state: 'blocked', error: 'address', normalized: 'http://vm.tiktok.com/ZMevil/' });
      expect(rows.find((r) => r.url.endsWith('ZMgood/'))!.normalized).toBe(`http://pub.test:${guard.port}/final`);
      const audits = h.w.fx.outbox().filter((row) => row.event === 'savesphere.fetch-blocked').map((row) => row.payload_json);
      expect(audits).toHaveLength(1);
      expect(audits[0]).toContain('"reason":"address"');
      expect(audits[0]).not.toContain('ZMevil');
      expect(audits[0]).not.toContain('10.0.0.5');
      expect(warningCodes(h)).toEqual([['short-link-unresolved', 1]]);
    } finally {
      await guard.close();
    }
  });
});

describe('cap and resume', () => {
  it('the sweep queues a lost job again, leaves a live one alone, and closes the run once the rounds are used up (Milestone 1094)', async () => {
    const h = await start(shorts(2), { maxRounds: 2 });
    const rounds = (): number[] => h.w.queued.filter((q) => q.kind === IMPORT_RESOLVE_LINKS_KIND).map((q) => (q.payload as { round: number }).round);
    const job = (round: number, state: string): void => {
      h.w.fx.db.prepare('INSERT INTO jobs(id, kind, payload_json, idempotency_key, state, max_attempts, priority, run_after, created_at, updated_at) VALUES(?, ?, ?, ?, ?, 2, -1, 0, 0, 0)')
        .run(`job-${round}`, IMPORT_RESOLVE_LINKS_KIND, '{}', `${IMPORT_RESOLVE_LINKS_KIND}:${h.runId}:${round}`, state);
    };
    job(0, 'queued');
    await h.w.service.sweep();
    expect(rounds()).toEqual([0]);
    h.w.fx.db.prepare("UPDATE jobs SET state = 'dead'").run();
    await h.w.service.sweep();
    expect(rounds()).toEqual([0, 1]);
    job(1, 'dead');
    await h.w.service.sweep();
    expect(rounds()).toEqual([0, 1]);
    expect(warningCodes(h)).toEqual([['short-link-unresolved', 2]]);
    await h.w.service.sweep();
    expect(rounds()).toEqual([0, 1]);
  });

  it('a round resolves at most perJob links and queues the next; the run stops at maxRounds, so the cap is perJob x maxRounds and the rest is counted unresolved', async () => {
    const h = await start(shorts(7), { perJob: 2, maxRounds: 3 });
    shorts(7).forEach((url, i) => h.routes.set(url, { finalUrl: canonical(i) }));
    const first = await h.run(0);
    expect(first.data).toMatchObject({ round: 0, requests: 2, resolved: 2, remaining: 5 });
    expect(h.w.queued.filter((q) => q.kind === IMPORT_RESOLVE_LINKS_KIND).map((q) => (q.payload as { round: number }).round)).toEqual([0, 1]);
    // Nothing is reported as unresolved until the last round: the run is still going.
    expect(warningCodes(h)).toEqual([['short-link-pending', 7]]);
    await h.run(1);
    const last = await h.run(2);
    expect(last.data).toMatchObject({ round: 2, requests: 2, resolved: 2, remaining: 1, unresolved: 1 });
    expect(h.time.requests).toHaveLength(6);
    expect(h.w.queued.filter((q) => q.kind === IMPORT_RESOLVE_LINKS_KIND)).toHaveLength(3);
    expect(warningCodes(h)).toEqual([['short-link-unresolved', 1]]);
    expect(h.rows().filter((r) => r.normalized === r.url)).toHaveLength(1);
  });

  it('is resumable: an interrupted job loses nothing and the next one does not redo the links already resolved', async () => {
    const controller = new AbortController();
    const h = await start(shorts(5), { onSleep: (time) => { if (time.requests.length >= 2) controller.abort(); } });
    shorts(5).forEach((url, i) => h.routes.set(url, { finalUrl: canonical(i) }));
    await expect(h.run(0, controller.signal)).rejects.toThrow(/interrupted/);
    const done = h.rows().filter((r) => r.normalized !== r.url).length;
    expect(done).toBeGreaterThanOrEqual(1);
    expect(done).toBeLessThan(5);
    const requestsSoFar = h.time.requests.length;
    await h.run(0);
    expect(h.time.requests.length - requestsSoFar).toBe(5 - done);
    expect(h.rows().every((r) => r.normalized !== r.url)).toBe(true);
  });

  it('payloads that are not a run of the TikTok importer are harmless or refused', async () => {
    const h = await start(shorts(1));
    expect((await h.w.service.runResolveLinks({ runId: 'no-such-run', round: 0 }, 1)).summary).toMatch(/no short links/);
    for (const bad of [null, 5, 'x', [], {}, { runId: 5 }, { runId: '' }, { runId: 'x'.repeat(65) }]) await expect(h.w.service.runResolveLinks(bad, 1)).rejects.toThrow();
    // A hostile round number is ignored, not trusted.
    h.routes.set(shorts(1)[0]!, { finalUrl: canonical(0) });
    await expect(h.w.service.runResolveLinks({ runId: h.runId, round: -5 }, 1)).resolves.toBeDefined();
  });
});

describe('the queue kind', () => {
  it('is in the closed kind list with an inline handler that waits for the service and then hands over the payload', async () => {
    expect(JOB_KINDS).toContain(IMPORT_RESOLVE_LINKS_KIND);
    const unbound = createDefaultJobHandlers({ db: {} as never, blobs: {} as never });
    const handler = unbound[IMPORT_RESOLVE_LINKS_KIND]!;
    if (handler.isolation !== 'inline') throw new Error('expected inline');
    expect(handler.maxAttempts).toBe(2);
    expect(handler.timeoutMs).toBeGreaterThanOrEqual(10 * 60_000);
    const context = { job: { id: 'j', kind: IMPORT_RESOLVE_LINKS_KIND, payload: { runId: 'r', round: 0 }, attempt: 2 }, signal: new AbortController().signal, progress: () => undefined };
    expect((await handler.run(context)).summary).toMatch(/not set up/);
    const calls: unknown[][] = [];
    const bound = createDefaultJobHandlers({
      db: {} as never, blobs: {} as never,
      importRuns: () => ({ runParse: async () => ({ summary: 'p' }), runCommit: async () => ({ summary: 'c' }), runResolveLinks: async (...a) => { calls.push(a.slice(0, 2)); return { summary: 'r' }; } }),
    });
    const boundHandler = bound[IMPORT_RESOLVE_LINKS_KIND]!;
    if (boundHandler.isolation !== 'inline') throw new Error('expected inline');
    expect((await boundHandler.run(context)).summary).toBe('r');
    expect(calls).toEqual([[{ runId: 'r', round: 0 }, 2]]);
  });
});

// ---- the real fetcher against a local server ----------------------------------------------------------------------------------------------------------

const PUBLIC = '93.184.216.34';

/** The test fetcher (public names resolve to a public address, then connect to a local server) with a server whose short links redirect to a private name or to a page. */
async function localGuard(): Promise<{ fetch: SafeFetch; resolveAll: ResolveAll; port: number; close(): Promise<void> }> {
  let port = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/ZMevil/') { res.writeHead(302, { location: `http://private.test:${port}/ok` }); res.end(); return; }
    if (req.url === '/ZMgood/') { res.writeHead(302, { location: `http://pub.test:${port}/final` }); res.end(); return; }
    if (req.url === '/final') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>video</html>'); return; }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  const resolveAll: ResolveAll = async (host) => {
    const map: Record<string, string> = { 'vm.tiktok.com': PUBLIC, 'pub.test': PUBLIC, 'private.test': '10.0.0.5' };
    const address = map[host];
    if (address === undefined) throw new Error('ENOTFOUND');
    return [{ address, family: 4 }];
  };
  return {
    fetch: createTestSafeFetch({ ports: [port], connectOverride: () => ({ address: '127.0.0.1', port }) }), resolveAll, port,
    close: async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); },
  };
}

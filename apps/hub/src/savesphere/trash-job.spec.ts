import { afterEach, describe, expect, it, vi } from 'vitest';
import { HUB_JOB_IDS, HubJobsResponse } from '@dude-devtools/contracts/hub';
import { Value } from 'typebox/value';
import { ensureLayout } from '../config/data-dir.js';
import { drainAuditOutbox } from '../savesphere-db/audit-outbox.js';
import { openSaveSphereDb } from '../savesphere-db/open.js';
import { startAuthHub } from '../server/auth-test-helpers.js';
import type { AuthHub } from '../server/auth-test-helpers.js';
import { tempDir } from '../server/test-helpers.js';
import { audit } from '../security/audit.js';
import { TRASH_MARK_INITIAL_DELAY_MS, TRASH_MARK_INTERVAL_MS, startTrashMarking, trashMarkSummary } from './trash-job.js';
import { createHubSaveSphere } from './docs/wire.js';

describe('the savesphere-trash-mark job', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('is in the closed job list and runs daily after an initial delay', () => {
    expect(HUB_JOB_IDS).toContain('savesphere-trash-mark');
    expect(HUB_JOB_IDS).toHaveLength(20); // 32-SS6, Milestone 1093 appended the `tunnel` job
    expect(TRASH_MARK_INTERVAL_MS).toBe(24 * 3600_000);
    expect(TRASH_MARK_INITIAL_DELAY_MS).toBeGreaterThan(0);
  });

  it('calls only markExpired: that is the single method the timer can reach', () => {
    vi.useFakeTimers();
    const markExpired = vi.fn(() => ({ marked: 0 }));
    const service = { markExpired };
    const stop = startTrashMarking(service, { initialDelayMs: 1000, intervalMs: 5000 });
    expect(markExpired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    vi.advanceTimersByTime(5000);
    expect(markExpired).toHaveBeenCalledTimes(2);
    // The timer is handed an object with no way to plan or apply a purge.
    expect(Object.keys(service)).toEqual(['markExpired']);
    stop();
    vi.advanceTimersByTime(60_000);
    expect(markExpired).toHaveBeenCalledTimes(2);
  });

  it('never starts when stopped first and survives a failing run', () => {
    vi.useFakeTimers();
    const never = vi.fn(() => ({ marked: 0 }));
    startTrashMarking({ markExpired: never }, { initialDelayMs: 1000 })();
    vi.advanceTimersByTime(10_000);
    expect(never).not.toHaveBeenCalled();
    let calls = 0;
    const errors: unknown[] = [];
    const flaky = vi.fn(() => { calls += 1; if (calls === 1) throw new Error('disk'); return { marked: 1 }; });
    const stop = startTrashMarking({ markExpired: flaky }, { initialDelayMs: 10, intervalMs: 100, onError: (e) => errors.push(e) });
    vi.advanceTimersByTime(10);
    vi.advanceTimersByTime(100);
    expect(flaky).toHaveBeenCalledTimes(2);
    expect(errors).toHaveLength(1);
    stop();
  });

  it('describes a run in one short sentence that says nothing was deleted', () => {
    expect(trashMarkSummary({ marked: 0 })).toBe('No trashed item was past 30 days.');
    expect(trashMarkSummary({ marked: 1 })).toBe('Marked 1 trashed item as ready to delete. Nothing was deleted.');
    expect(trashMarkSummary({ marked: 3 })).toBe('Marked 3 trashed items as ready to delete. Nothing was deleted.');
  });
});

describe('the job on a live Hub', () => {
  let h: AuthHub | undefined;
  afterEach(async () => { await h?.close(); h = undefined; });

  it('marks an expired item purge-eligible, deletes nothing, audits the count and appears in the owner job list', async () => {
    const root = tempDir('hub-trash-job-');
    const opened = openSaveSphereDb(ensureLayout(root));
    if (opened.status !== 'ready') throw new Error('savesphere.db not ready');
    const sdb = opened.store;
    const ss = createHubSaveSphere({ db: sdb.db, hubDb: () => h!.hub.hub.db, auditWriter: (input) => audit(h!.hub.hub.db, input) });
    const expired = ss.notes.items.create({ type: 'note', title: 'Old trash' }, { kind: 'system' });
    const recent = ss.notes.items.create({ type: 'note', title: 'Recent trash' }, { kind: 'system' });
    ss.notes.items.trash(expired.id, { kind: 'system' });
    ss.notes.items.trash(recent.id, { kind: 'system' });
    sdb.db.prepare('UPDATE items SET trashed_at = ? WHERE id = ?').run(new Date(Date.now() - 31 * 24 * 3600_000).toISOString(), expired.id);
    h = await startAuthHub({ dataRoot: root, saveSphereDocs: { store: ss.docs }, saveSphereNotes: { services: ss.notes }, saveSpherePurge: { service: ss.purge, markInitialDelayMs: 300, markIntervalMs: 24 * 3600_000 } });
    // The first run is late enough that `h` is assigned: the audit drain reaches the Hub's database through it.
    const owner = await h.signIn();
    const read = async () => (await h!.call('GET', '/jobs', { cookie: owner.cookie })).json.jobs.find((j: { id: string }) => j.id === 'savesphere-trash-mark');
    expect(Value.Check(HubJobsResponse, (await h.call('GET', '/jobs', { cookie: owner.cookie })).json)).toBe(true);
    for (let i = 0; i < 100 && (await read()).lastOutcome === null; i += 1) await new Promise((r) => setTimeout(r, 25));
    expect(await read()).toMatchObject({ intervalMs: 24 * 3600_000, running: false, lastOutcome: 'success', lastSummary: 'Marked 1 trashed item as ready to delete. Nothing was deleted.' });
    // On a Hub that takes longer than the 300 ms delay to start, the run happens before `h` is assigned: its drain then fails quietly and the row stays in the outbox until the next drain
    // (the one a real Hub does at start-up). Hand it over here exactly as that drain does; when the run's own drain already did, this finds nothing and the count below is the same.
    drainAuditOutbox(sdb.db, h.hub.hub.db, (input) => audit(h!.hub.hub.db, input));
    expect(sdb.db.prepare('SELECT id, purge_eligible FROM items ORDER BY title').all()).toEqual([{ id: expired.id, purge_eligible: 1 }, { id: recent.id, purge_eligible: 0 }]);
    const rows = h.hub.hub.db.prepare("SELECT detail_json AS detail FROM audit_events WHERE event = 'savesphere.trash-expiry-marked'").all() as Array<{ detail: string }>;
    expect(rows.map((r) => JSON.parse(r.detail).count)).toEqual([1]);
    expect(h.hub.hub.db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE event = 'savesphere.item-purged'").get()).toEqual({ n: 0 });
    ss.docs.dispose();
    await h.close();
    h = undefined;
    sdb.close();
  });

  it('has no such job on a Hub without SaveSphere storage', async () => {
    h = await startAuthHub({});
    const owner = await h.signIn();
    const job = (await h.call('GET', '/jobs', { cookie: owner.cookie })).json.jobs.find((j: { id: string }) => j.id === 'savesphere-trash-mark');
    expect(job).toMatchObject({ intervalMs: 0, lastOutcome: null, nextDueAt: null });
  });
});

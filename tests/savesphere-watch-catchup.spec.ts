// Watched-folder catch-up (32-SS3, Milestone 911, PD-184, PD-185, PD-194): the REAL capture engine, service and read-only file system of the desktop over a REAL temp directory, wired to the
// REAL Device Agent capture runtime and device store (the journal and the capture queue), so what a restart does with files that changed while DUDE-DevTools was closed is proved on disk and in the queue.
// Lives here, not under apps/desktop or apps/device-agent, because it needs both workspaces (the Agent must not import the desktop and the desktop must not import the Agent).
// Run by `npm run test:electron` (vitest.electron.config.mts includes tests/savesphere-*.spec.ts). No timer longer than a few milliseconds is used: no settle timers (the engine is driven
// directly), no fake clock needed (a modification is a bumped mtime).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizeWatchPath } from '@dude-devtools/contracts';
import type { WatchCaptureAgentMethod, WatchCaptureAgentMethodMap } from '@dude-devtools/contracts';
import type { FolderCaptureSettings } from '@dude-devtools/contracts/fs/watch-types';
import { CapturePortError, CaptureUnavailableError, createCaptureEngine } from '../apps/desktop/watch-capture/capture-engine';
import type { CaptureFolderRef, CapturePort, RunContext, ScanSummary } from '../apps/desktop/watch-capture/capture-engine';
import { CAPTURE_FS_VERBS, createNodeCaptureFs } from '../apps/desktop/watch-capture/capture-fs';
import type { CaptureFs } from '../apps/desktop/watch-capture/capture-fs';
import { createCaptureService } from '../apps/desktop/watch-capture/capture-service';
import { cleanupTemp, openReady, tempDir } from '../apps/device-agent/src/testing/test-utils.js';
import { listCaptures } from '../apps/device-agent/src/store/repos/capture-queue.repo.js';
import { createCaptureRuntime } from '../apps/device-agent/src/savesphere/capture/capture-runtime.js';
import type { CaptureHubPort, CaptureRuntime } from '../apps/device-agent/src/savesphere/capture/capture-runtime.js';
import type { AgentHubStatus, AgentSyncPhase, AgentSyncStatus } from '@dude-devtools/contracts';
import type { SaveSphereCaptureEnvelope, SaveSphereCaptureResponse } from '@dude-devtools/contracts/hub';

// The test wires its own desktop ports and connects directly to the in-process Agent.
vi.mock('electron', () => ({}));

const runtimes: CaptureRuntime[] = [];
afterEach(async () => {
  for (const runtime of runtimes.splice(0)) runtime.stop();
  await new Promise((resolve) => setTimeout(resolve, 30));
  cleanupTemp();
});

const sha = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');
const T0 = Date.parse('2026-12-09T12:00:00.000Z');
const FOLDER_ID = 'folder-1';
const DEVICE = 'device-1';

class Manager {
  status(): AgentHubStatus { return { state: 'online' } as unknown as AgentHubStatus; }
  onChange(): () => void { return () => undefined; }
  deviceCall(): never { throw new Error('the suite injects a Hub port'); }
}
class Sync {
  phase: AgentSyncPhase = 'idle';
  status(): Pick<AgentSyncStatus, 'phase' | 'categories'> { return { phase: this.phase, categories: { savesphere: true } as unknown as AgentSyncStatus['categories'] }; }
  onStatus(): () => void { return () => undefined; }
}
class HubPort implements CaptureHubPort {
  async upload(): Promise<{ uploadId: string }> { return { uploadId: 'up-1' }; }
  async capture(envelope: SaveSphereCaptureEnvelope): Promise<SaveSphereCaptureResponse> {
    return { itemId: 'item-1', key: envelope.idempotencyKey, channel: envelope.channel, outcome: 'created', duplicate: false };
  }
}

/** The desktop's `CapturePort` over the Agent runtime directly (the same mapping `agent-capture-port.ts` makes over the Device Store host). */
function agentPort(runtime: CaptureRuntime): CapturePort {
  async function call<M extends WatchCaptureAgentMethod>(method: M, params: unknown): Promise<WatchCaptureAgentMethodMap[M]['result']> {
    try { return await runtime.callWatch(method, params); } catch (error) { throw new CapturePortError((error as { code?: string }).code ?? 'internal'); }
  }
  return {
    lookup: (folderId, paths) => call('watch.journal.lookup', { folderId, paths }),
    page: (folderId, after, limit) => call('watch.journal.page', { folderId, after, limit }),
    record: async (folderId, entries) => { await call('watch.journal.record', { folderId, entries }); },
    forget: async (folderId, p) => (await call('watch.journal.forget', { folderId, ...(p === undefined ? {} : { path: p }) })).removed,
    counts: (folderId) => call('watch.journal.counts', { folderId }),
    capture: (params) => call('watch.capture', params),
  };
}

const settings = (over: Partial<FolderCaptureSettings> = {}): FolderCaptureSettings => ({ enabled: true, include: [], exclude: [], maxFileBytes: 1_000_000, ...over });

interface Rig {
  runtime: CaptureRuntime;
  db: ReturnType<typeof openReady>['db'];
  dir: string;
  root: string;
  ref: CaptureFolderRef;
  fsCalls: { readFile: string[]; hashFile: string[]; lstat: number; readdir: number; maxActive: number };
  portCalls: { record: number[]; lookup: number[]; capture: number };
  yields: { n: number };
  port: CapturePort;
  engine: ReturnType<typeof createCaptureEngine>;
  /** A new engine over the same Agent and disk: what the next start of DUDE-DevTools is. */
  restart(over?: { port?: CapturePort }): ReturnType<typeof createCaptureEngine>;
  queue(): Array<{ key: string; sourceId: string; versionKey: string | undefined; text: string | undefined; hasFile: boolean; source: unknown; envelope: Record<string, unknown> }>;
  write(rel: string, content: string | Buffer, mtimeMs?: number): string;
  touch(rel: string, mtimeMs: number): void;
}
const ctx = (): RunContext => ({ signal: new AbortController().signal });

function rig(options: { work?: boolean; settings?: Partial<FolderCaptureSettings>; batchSize?: number } = {}): Rig {
  const store = openReady(tempDir());
  const dir = tempDir();
  const root = tempDir();
  const runtime = createCaptureRuntime({
    db: store.db, dir, manager: new Manager() as never, sync: new Sync(), port: new HubPort(), newKey: () => 'capture-key-0001', deviceId: () => DEVICE, workDevice: () => options.work === true, now: () => new Date(T0), random: () => 0.5,
    intervals: { pollMs: 3_600_000, purgeMs: 3_600_000 },
  });
  runtimes.push(runtime);
  const real = createNodeCaptureFs();
  const fsCalls = { readFile: [] as string[], hashFile: [] as string[], lstat: 0, readdir: 0, maxActive: 0 };
  let active = 0;
  const around = async <T>(work: () => Promise<T>): Promise<T> => { active += 1; fsCalls.maxActive = Math.max(fsCalls.maxActive, active); try { return await work(); } finally { active -= 1; } };
  const fs: CaptureFs = {
    readdir: (d) => { fsCalls.readdir += 1; return real.readdir(d); },
    lstat: (p) => { fsCalls.lstat += 1; return real.lstat(p); },
    readFile: (p, max) => { fsCalls.readFile.push(p); return around(() => real.readFile(p, max)); },
    hashFile: (p) => { fsCalls.hashFile.push(p); return around(() => real.hashFile(p)); },
  };
  const base = agentPort(runtime);
  const portCalls = { record: [] as number[], lookup: [] as number[], capture: 0 };
  const port: CapturePort = {
    ...base,
    record: (folderId, entries) => { portCalls.record.push(entries.length); return base.record(folderId, entries); },
    lookup: (folderId, paths) => { portCalls.lookup.push(paths.length); return base.lookup(folderId, paths); },
    capture: (params) => { portCalls.capture += 1; return base.capture(params); },
  };
  const yields = { n: 0 };
  const make = (p: CapturePort): ReturnType<typeof createCaptureEngine> => createCaptureEngine({ fs, port: p, ...(options.batchSize === undefined ? {} : { batchSize: options.batchSize }), yieldNow: async () => { yields.n += 1; await new Promise<void>((resolve) => setImmediate(resolve)); } });
  const r: Rig = {
    runtime, db: store.db, dir, root, ref: { id: FOLDER_ID, root, settings: settings(options.settings) }, fsCalls, portCalls, yields, port, engine: make(port),
    restart: (over = {}) => make(over.port ?? port),
    queue: () => listCaptures(store.db, { limit: 100_000 }).filter((row) => row.channel === 'watch-folder').map((row) => {
      const envelope = row.envelope as Record<string, unknown> & { idempotencyKey: string; source: { sourceId: string }; versionKey?: string; text?: string };
      return { key: row.idempotencyKey, sourceId: envelope.source.sourceId, versionKey: envelope.versionKey, text: envelope.text, hasFile: row.files.length > 0, source: envelope.source, envelope };
    }),
    write: (rel, content, mtimeMs) => {
      const p = path.join(root, ...rel.split('/'));
      mkdirSync(path.dirname(p), { recursive: true });
      writeFileSync(p, content);
      if (mtimeMs !== undefined) utimesSync(p, mtimeMs / 1000, mtimeMs / 1000);
      return p;
    },
    touch: (rel, mtimeMs) => { const p = path.join(root, ...rel.split('/')); utimesSync(p, mtimeMs / 1000, mtimeMs / 1000); },
  };
  return r;
}

/** Bytes, mtime and existence of every file and directory under a root. */
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full);
      if (entry.isDirectory()) { out[`${rel}/`] = 'dir'; walk(full); } else out[rel] = `${sha(readFileSync(full))}@${Math.trunc(statSync(full).mtimeMs)}`;
    }
  };
  walk(root);
  return out;
}

const versionKeyOf = (abs: string): string => sha(`watch-version:v1\n${DEVICE}\n${normalizeWatchPath(abs)}`);
const OLD = 1_700_000_000_000;

describe('files that changed while DUDE-DevTools was closed are handled at the next start', () => {
  it('a new file is captured, a changed file is a NEW VERSION keyed by device and path, a touched file with the same bytes is not sent, a deleted file is journaled gone only, an untouched baseline file is left alone', async () => {
    const r = rig();
    r.write('keep.md', '# keep', OLD);
    r.write('gone.pdf', '%PDF gone', OLD);
    const first = await r.engine.baseline(r.ref, ctx());
    expect(first).toMatchObject({ baseline: 2, captured: 0, complete: true });
    expect(r.queue()).toHaveLength(0);
    // DUDE-DevTools keeps running for a while: two files are captured live.
    r.write('edit.md', '# edit v1', OLD);
    r.write('steady.md', '# steady', OLD);
    expect(await r.engine.reconcile(r.ref, ctx())).toMatchObject({ captured: 2, newVersions: 0 });
    const editV1 = r.queue().filter((q) => q.sourceId === 'edit.md');
    expect(editV1).toHaveLength(1);

    // DUDE-DevTools is closed. Meanwhile: a new note, a new binary, an edit, a touch with identical bytes, a delete.
    const editAbs = r.write('edit.md', '# edit v2, longer', OLD + 10_000);
    r.write('new.md', '# a brand new note', OLD + 20_000);
    r.write('new.bin', Buffer.from([1, 2, 3, 4, 5]), OLD + 20_000);
    r.touch('steady.md', OLD + 30_000);
    unlinkSync(path.join(r.root, 'gone.pdf'));
    const before = r.queue().length;
    const hashedBefore = r.fsCalls.hashFile.length + r.fsCalls.readFile.length;

    // The next start: a fresh engine over the same Agent and disk.
    const summary: ScanSummary = await r.restart().reconcile(r.ref, ctx());
    expect(summary).toMatchObject({ captured: 2, newVersions: 1, unchanged: 1, gone: 1, failed: 0, complete: true });
    const queue = r.queue();
    expect(queue.length).toBe(before + 3);
    // new.md is a note with its text and no file; new.bin is a file item.
    expect(queue.find((q) => q.sourceId === 'new.md')).toMatchObject({ text: '# a brand new note', hasFile: false });
    expect(queue.find((q) => q.sourceId === 'new.bin')).toMatchObject({ hasFile: true });
    // The edit: a second capture under the SAME version key (device + path), with its own idempotency key.
    const editRows = queue.filter((q) => q.sourceId === 'edit.md');
    expect(editRows).toHaveLength(2);
    expect(new Set(editRows.map((q) => q.versionKey))).toEqual(new Set([versionKeyOf(editAbs)]));
    expect(new Set(editRows.map((q) => q.key)).size).toBe(2);
    expect(editRows.find((q) => q.text === '# edit v2, longer')).toBeDefined();
    // The touched file and the deleted file produced no capture.
    expect(queue.filter((q) => q.sourceId === 'steady.md')).toHaveLength(1);
    expect(queue.filter((q) => q.sourceId === 'gone.pdf')).toHaveLength(0);
    const row = async (p: string) => (await r.port.lookup(FOLDER_ID, [p]))[0]!;
    expect(await row('gone.pdf')).toMatchObject({ outcome: 'gone' });
    expect(await row('keep.md')).toMatchObject({ outcome: 'baseline' });
    expect(await row('edit.md')).toMatchObject({ outcome: 'new-version' });
    // The journal keeps `captured` for a file whose bytes did not change and remembers the new mtime, so the next start does not read it again.
    expect(await row('steady.md')).toMatchObject({ outcome: 'captured', mtimeMs: OLD + 30_000 });
    // Only the four files that differ were opened; keep.md was never read.
    expect(r.fsCalls.readFile.concat(r.fsCalls.hashFile).slice(hashedBefore).some((p) => p.endsWith('keep.md'))).toBe(false);
    // A second start with nothing new sends nothing at all.
    const quiet = await r.restart().reconcile(r.ref, ctx());
    expect(quiet).toMatchObject({ captured: 0, newVersions: 0, complete: true });
    expect(r.queue()).toHaveLength(queue.length);
  });

  it('applies the Work device label to every file caught up, and nothing else about the device', async () => {
    const r = rig({ work: true });
    await r.engine.baseline(r.ref, ctx());
    r.write('w.md', '# work note', OLD);
    r.write('w.bin', Buffer.from([9, 9]), OLD);
    await r.restart().reconcile(r.ref, ctx());
    const queue = r.queue();
    expect(queue).toHaveLength(2);
    for (const q of queue) expect(q.source).toEqual({ deviceId: DEVICE, sourceId: q.sourceId, account: 'work' });
    const personal = rig({ work: false });
    await personal.engine.baseline(personal.ref, ctx());
    personal.write('p.md', '# personal note', OLD);
    await personal.restart().reconcile(personal.ref, ctx());
    expect(personal.queue()[0]!.source).toEqual({ deviceId: DEVICE, sourceId: 'p.md' });
  });

  it('keeps no path of the folder in what it queues: only the folder-relative path leaves the device', async () => {
    const r = rig();
    await r.engine.baseline(r.ref, ctx());
    r.write('sub/inner.md', '# inner', OLD);
    r.write('sub/inner.bin', Buffer.from([7]), OLD);
    await r.restart().reconcile(r.ref, ctx());
    expect(r.queue().map((q) => q.sourceId).sort()).toEqual(['sub/inner.bin', 'sub/inner.md']);
    expect(JSON.stringify(r.queue().map((q) => q.envelope))).not.toContain(r.root.replace(/\\/g, '\\\\'));
  });
});

describe('the sources are never touched', () => {
  it('a baseline, a catch-up, a preview and a confirmed import leave every byte, mtime, file and directory as it was, and the file system facade has no write verb', async () => {
    const r = rig();
    r.write('a.md', '# a', OLD);
    r.write('sub/b.pdf', '%PDF b', OLD);
    r.write('sub/deeper/c.txt', 'c', OLD);
    const before = snapshot(r.root);
    const service = createCaptureService({ engine: r.engine, port: r.port, fs: createNodeCaptureFs(), persist: async () => undefined, onChange: () => undefined, setTimer: () => 0, clearTimer: () => undefined });
    service.attach(r.ref, { baselineDone: false });
    await untilJournal(r, 3);
    await r.restart().reconcile(r.ref, ctx());
    const preview = await service.preview(r.ref, 1);
    await service.importExisting(r.ref, 1, preview.token);
    expect(snapshot(r.root)).toEqual(before);
    service.stopAll();
    // The facade: exactly the four read verbs; no verb, and no line of the capture sources, that could write, move or delete.
    expect(Object.keys(createNodeCaptureFs()).sort()).toEqual([...CAPTURE_FS_VERBS].sort());
    expect(Object.keys(createNodeCaptureFs()).join(' ')).not.toMatch(/write|unlink|rename|remove|rm|mkdir|copy|truncate|append|chmod|utimes|link/i);
    const dirOf = path.resolve(import.meta.dirname, '../apps/desktop/watch-capture');
    for (const file of ['capture-fs.ts', 'capture-engine.ts', 'capture-service.ts']) {
      const code = readFileSync(path.join(dirOf, file), 'utf8').split('\n').filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line)).join('\n');
      expect(code, file).not.toMatch(/\b(writeFile|appendFile|unlink|rename|rmdir|rm|mkdir|copyFile|truncate|chmod|utimes|symlink|createWriteStream|\.write\()\b/);
    }
  });
});

describe('a crash in the middle of a scan resumes without duplicates', () => {
  const FILES = 40;
  // Eight folders of five files: a scan can stop between folders (that is where the cursor points), a folder in progress is finished first.
  const nameOf = (i: number): string => `d${i % 8}/n${String(i).padStart(2, '0')}.md`;
  const populate = (r: Rig): void => { for (let i = 0; i < FILES; i += 1) r.write(nameOf(i), `# note ${i}`, OLD); };
  const sourceIds = (r: Rig): string[] => r.queue().map((q) => q.sourceId).sort();
  const expected = Array.from({ length: FILES }, (_, i) => nameOf(i)).sort();

  it('stopped half way (the app quits): the cursor resumes the walk, and every file is captured exactly once', async () => {
    const r = rig({ batchSize: 5 });
    await r.engine.baseline(r.ref, ctx());
    populate(r);
    const abort = new AbortController();
    const quitting: CapturePort = { ...r.port, capture: async (params) => { const result = await r.port.capture(params); if (r.queue().length >= 12) abort.abort(); return result; } };
    const partial = await r.restart({ port: quitting }).reconcile(r.ref, { signal: abort.signal });
    expect(partial.complete).toBe(false);
    expect(partial.cursor).not.toBeNull();
    expect(r.queue().length).toBeGreaterThanOrEqual(12);
    expect(r.queue().length).toBeLessThan(FILES);
    const resumed = await r.restart().reconcile(r.ref, ctx(), partial.cursor);
    expect(resumed.complete).toBe(true);
    // And a plain full pass after that (the next start) finds nothing left to do.
    expect((await r.restart().reconcile(r.ref, ctx())).captured).toBe(0);
    expect(sourceIds(r)).toEqual(expected);
  });

  it('the Agent goes away half way: the run stops with one closed error, nothing is lost, and the next start finishes without a duplicate', async () => {
    const r = rig({ batchSize: 5 });
    await r.engine.baseline(r.ref, ctx());
    populate(r);
    const flaky: CapturePort = { ...r.port, capture: async (params) => { if (r.queue().length >= 15) throw new CapturePortError('unavailable'); return r.port.capture(params); } };
    await expect(r.restart({ port: flaky }).reconcile(r.ref, ctx())).rejects.toBeInstanceOf(CaptureUnavailableError);
    expect(r.queue().length).toBeGreaterThanOrEqual(15);
    expect(r.queue().length).toBeLessThan(FILES);
    await r.restart().reconcile(r.ref, ctx());
    expect(sourceIds(r)).toEqual(expected);
  });

  it('the Agent queued the captures but the journal write never happened: the retry asks the Agent again and the queue does not grow', async () => {
    const r = rig({ batchSize: 50 });
    await r.engine.baseline(r.ref, ctx());
    populate(r);
    let failures = 1;
    const lost: CapturePort = { ...r.port, record: async (folderId, entries) => { if (failures > 0 && entries.some((e) => e.outcome === 'captured')) { failures -= 1; throw new CapturePortError('unavailable'); } return r.port.record(folderId, entries); } };
    await expect(r.restart({ port: lost }).reconcile(r.ref, ctx())).rejects.toBeInstanceOf(CaptureUnavailableError);
    const queued = r.queue().length;
    expect(queued).toBe(FILES);
    expect((await r.port.counts(FOLDER_ID)).byOutcome.captured).toBe(0);
    await r.restart().reconcile(r.ref, ctx());
    expect(r.queue().length).toBe(FILES);
    expect(sourceIds(r)).toEqual(expected);
    expect((await r.port.counts(FOLDER_ID)).byOutcome.captured).toBe(FILES);
  });
});

describe('globs, the size limit, links and temp files', () => {
  it('honours include and exclude globs and the size limit: only the wanted file is captured, an over-limit file is journaled skipped and never opened, temp files are ignored', async () => {
    const r = rig({ settings: { include: ['**/*.md', '**/*.bin'], exclude: ['drafts/**'], maxFileBytes: 2048 } });
    await r.engine.baseline(r.ref, ctx());
    r.write('a.md', '# wanted', OLD);
    r.write('b.txt', 'not included', OLD);
    r.write('drafts/c.md', '# excluded', OLD);
    const big = r.write('big.bin', Buffer.alloc(4000, 1), OLD);
    r.write('~$lock.md', '# office lock', OLD);
    r.write('x.tmp', 'tmp', OLD);
    r.write('node_modules/pkg/index.md', '# deps', OLD);
    await r.restart().reconcile(r.ref, ctx());
    expect(r.queue().map((q) => q.sourceId)).toEqual(['a.md']);
    expect((await r.port.lookup(FOLDER_ID, ['big.bin']))[0]).toMatchObject({ outcome: 'skipped', reason: 'size-limit' });
    expect(r.fsCalls.readFile.concat(r.fsCalls.hashFile)).not.toContain(big);
    for (const never of ['b.txt', 'c.md', '~$lock.md', 'x.tmp', 'index.md']) expect(r.fsCalls.readFile.concat(r.fsCalls.hashFile).some((p) => p.endsWith(never)), never).toBe(false);
  });

  it('refuses a link out of the root: it is journaled skipped, never followed or read, and nothing from outside the folder is captured', async () => {
    const r = rig();
    const outside = tempDir();
    writeFileSync(path.join(outside, 'secret.txt'), 'OUTSIDE-SECRET');
    mkdirSync(path.join(outside, 'tree'));
    writeFileSync(path.join(outside, 'tree', 'deep.md'), '# OUTSIDE-SECRET deep');
    await r.engine.baseline(r.ref, ctx());
    let fileLink = false;
    let dirLink = false;
    try { symlinkSync(path.join(outside, 'secret.txt'), path.join(r.root, 'link.txt'), 'file'); fileLink = true; } catch { /* needs a privilege on Windows */ }
    try { symlinkSync(path.join(outside, 'tree'), path.join(r.root, 'linkdir'), 'junction'); dirLink = true; } catch { /* not possible here */ }
    if (!fileLink && !dirLink) return; // neither kind of link can be made on this machine: the engine specs cover the `link` outcome with an in-memory file system
    r.write('real.md', '# real', OLD);
    await r.restart().reconcile(r.ref, ctx());
    expect(r.queue().map((q) => q.sourceId)).toEqual(['real.md']);
    if (fileLink) expect((await r.port.lookup(FOLDER_ID, ['link.txt']))[0]).toMatchObject({ outcome: 'skipped', reason: 'link' });
    if (dirLink) expect((await r.port.lookup(FOLDER_ID, ['linkdir']))[0]).toMatchObject({ outcome: 'skipped', reason: 'link' });
    const opened = r.fsCalls.readFile.concat(r.fsCalls.hashFile);
    expect(opened.every((p) => p.startsWith(r.root))).toBe(true);
    expect(opened.some((p) => /link|secret|deep/.test(path.basename(p)))).toBe(false);
    expect(JSON.stringify(r.queue())).not.toContain('OUTSIDE-SECRET');
  });
});

describe('a large tree stays bounded', () => {
  it('5,000 files: batches of at most 200, at most 3 files read at once, the event loop yielded between batches, and a catch-up opens only the files that changed', async () => {
    const r = rig();
    const DIRS = 50;
    const PER = 100;
    for (let d = 0; d < DIRS; d += 1) {
      const dir = path.join(r.root, `d${String(d).padStart(2, '0')}`);
      mkdirSync(dir);
      for (let i = 0; i < PER; i += 1) {
        const p = path.join(dir, `f${String(i).padStart(3, '0')}.txt`);
        writeFileSync(p, `file ${d}/${i}`);
        utimesSync(p, OLD / 1000, OLD / 1000);
      }
    }
    const summary = await r.engine.baseline(r.ref, ctx());
    expect(summary).toMatchObject({ examined: DIRS * PER, baseline: DIRS * PER, captured: 0, complete: true });
    expect(Math.max(...r.portCalls.record)).toBeLessThanOrEqual(200);
    expect(Math.max(...r.portCalls.lookup)).toBeLessThanOrEqual(200);
    expect(r.portCalls.record.reduce((a, b) => a + b, 0)).toBe(DIRS * PER);
    expect(r.yields.n).toBeGreaterThanOrEqual(Math.floor((DIRS * PER) / 200));
    expect(r.queue()).toHaveLength(0);
    expect(r.fsCalls.readFile.length + r.fsCalls.hashFile.length).toBe(0);
    expect((await r.port.counts(FOLDER_ID)).byOutcome.baseline).toBe(DIRS * PER);

    // A start with nothing changed opens nothing; a start with 12 new files and 3 edits opens exactly those.
    expect(await r.restart().reconcile(r.ref, ctx())).toMatchObject({ captured: 0, newVersions: 0, complete: true });
    expect(r.fsCalls.readFile.length + r.fsCalls.hashFile.length).toBe(0);
    for (let i = 0; i < 12; i += 1) r.write(`d00/new${i}.txt`, `new ${i}`, OLD + 5_000);
    for (let i = 0; i < 3; i += 1) r.write(`d01/f00${i}.txt`, `edited ${i} with more text`, OLD + 6_000);
    const caught = await r.restart().reconcile(r.ref, ctx());
    expect(caught.captured + caught.newVersions).toBe(15);
    expect(r.fsCalls.readFile.length + r.fsCalls.hashFile.length).toBeLessThanOrEqual(15 * 2);
    expect(r.fsCalls.maxActive).toBeLessThanOrEqual(3);
  }, 120_000);
});

describe('notes, files and identical content', () => {
  it('a .md becomes a note with its text and a title, any other file becomes a file item; identical bytes touched later are unchanged, and the same bytes at two paths are two captures (Hub dedupes by content)', async () => {
    const r = rig();
    await r.engine.baseline(r.ref, ctx());
    r.write('Meeting notes.md', '# Meeting\n\nAgenda', OLD);
    r.write('scan.pdf', '%PDF-1.4 same bytes', OLD);
    r.write('copy/scan-copy.pdf', '%PDF-1.4 same bytes', OLD);
    await r.restart().reconcile(r.ref, ctx());
    const queue = r.queue();
    expect(queue.find((q) => q.sourceId === 'Meeting notes.md')).toMatchObject({ text: '# Meeting\n\nAgenda', hasFile: false });
    expect(queue.find((q) => q.sourceId === 'Meeting notes.md')!.envelope).toMatchObject({ title: 'Meeting notes' });
    expect(queue.find((q) => q.sourceId === 'scan.pdf')).toMatchObject({ hasFile: true });
    const a = queue.find((q) => q.sourceId === 'scan.pdf')!;
    const b = queue.find((q) => q.sourceId === 'copy/scan-copy.pdf')!;
    expect(a.versionKey).not.toBe(b.versionKey);
    r.touch('Meeting notes.md', OLD + 9_000);
    r.touch('scan.pdf', OLD + 9_000);
    expect(await r.restart().reconcile(r.ref, ctx())).toMatchObject({ captured: 0, newVersions: 0, unchanged: 2 });
    expect(r.queue()).toHaveLength(3);
  });
});

/** Waits (a few milliseconds at a time, at most about two seconds) until the Agent's journal holds `n` rows: the service's first scan runs on its own. */
async function untilJournal(r: Rig, n: number): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    const counts = await r.port.counts(FOLDER_ID);
    if (Object.values(counts.byOutcome).reduce((a, b) => a + b, 0) >= n) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('the first scan did not finish');
}

describe('the existing-files preview imports nothing until the owner confirms', () => {
  it('attach baselines (nothing queued), the preview counts and queues nothing, a wrong token queues nothing, the confirmed token queues exactly the previewed files once', async () => {
    const r = rig();
    r.write('one.md', '# one', OLD);
    r.write('two.pdf', '%PDF two', OLD);
    r.write('sub/three.txt', 'three', OLD);
    existsSync(r.root);
    const service = createCaptureService({ engine: r.engine, port: r.port, fs: createNodeCaptureFs(), persist: async () => undefined, onChange: () => undefined, setTimer: () => 0, clearTimer: () => undefined });
    service.attach(r.ref, { baselineDone: false });
    await untilJournal(r, 3);
    expect(r.queue()).toHaveLength(0);
    expect((await r.port.counts(FOLDER_ID)).byOutcome.baseline).toBe(3);
    const preview = await service.preview(r.ref, 1);
    expect(preview).toMatchObject({ files: 3, noteFiles: 1, consequence: 'remote-write' });
    expect(r.queue()).toHaveLength(0);
    for (const token of [undefined, 'not-a-token', '']) await expect(service.importExisting(r.ref, 1, token)).rejects.toThrow();
    await expect(service.importExisting(r.ref, 2, preview.token)).rejects.toThrow(); // another window
    expect(r.queue()).toHaveLength(0);
    // The wrong window used the token up; a fresh preview is needed, which is the contract.
    const again = await service.preview(r.ref, 1);
    const result = await service.importExisting(r.ref, 1, again.token);
    expect(result).toMatchObject({ submitted: 3, failed: 0 });
    expect(r.queue().map((q) => q.sourceId).sort()).toEqual(['one.md', 'sub/three.txt', 'two.pdf']);
    await expect(service.importExisting(r.ref, 1, again.token)).rejects.toThrow(); // single use
    expect(r.queue()).toHaveLength(3);
    service.stopAll();
  });
});

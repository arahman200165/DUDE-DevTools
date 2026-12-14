import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APKG_REFUSED_REASONS, APKG_WARNING_CODES } from '@dude-devtools/savesphere-srs/anki';
import type { ApkgReport } from '@dude-devtools/savesphere-srs/anki';
import { createWorkerPool } from '../../../workers/worker-pool.js';
import type { WorkerPool } from '../../../workers/worker-pool.js';
import { testWorkerCommand } from '../../../workers/test-worker-bundle.js';
import { buildCorpus } from './apkg-corpus.js';
import type { CorpusCase } from './apkg-corpus.js';
import { buildApkgTestBundle } from './apkg-test-bundle.js';
import { APKG_WORKER_KIND } from './apkg-worker.js';

/**
 * The hostile Anki corpus (32-SS5, Milestone 1019, PD-250; PD-242 proof 2): 68 packages (zip bombs including lying headers, path traversal, a symlink, encryption, ZIP64, duplicate names, a huge collection, malformed media maps, a newer
 * schema, the unicase schema, trigger, view, virtual-table and generated-column schemas, too many entries, media and notes, zstd bombs, ...) run through the REAL worker pool and the real `srs.apkg-import` implementation: a child process with
 * an allowlisted environment, `--max-old-space-size=256` and a wall-clock kill. Each is refused with its expected CLOSED reason (53) or imported with the expected warnings (15), with no crash, no out-of-memory, no write outside the staging
 * directory (a trace of every `fs` write call in the child plus a snapshot of the sandbox tree around the run), the staging directory empty after a refusal and `Object.prototype` untouched.
 */
const WORKER_HEAP_MB = 256;

let root = '';
let pool: WorkerPool;
beforeAll(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), 'apkg-hostile-'));
  const bundle = await buildApkgTestBundle();
  pool = createWorkerPool({ size: 3, scratchRoot: path.join(root, '_scratch'), command: testWorkerCommand(bundle) });
  await pool.start();
}, 120_000);
afterAll(async () => {
  await pool?.shutdown();
  rmSync(root, { recursive: true, force: true });
});

const tree = (dir: string, skip: string): string[] => {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (p === skip) continue;
      if (entry.isDirectory()) walk(p); else out.push(`${path.relative(dir, p)}:${statSync(p).size}`);
    }
  };
  walk(dir);
  return out.sort();
};

interface WorkerAnswer {
  outcome: 'ok' | 'refused' | 'failed';
  reason?: string;
  report?: ApkgReport;
  peakStagedBytes?: number | null;
  trace: { writeCalls: number; outside: string[] };
  protoPolluted: boolean;
  maxRssMB: number;
}

const corpusProbe = buildCorpus({ outside: 'x', dir: os.tmpdir() });

describe('the hostile Anki corpus', () => {
  it('is the 68 cases of the Milestone 1005 spike: 15 imported and 53 refused', () => {
    expect(corpusProbe).toHaveLength(68);
    expect(new Set(corpusProbe.map((c) => c.id)).size).toBe(68);
    expect(corpusProbe.filter((c) => c.expect === 'ok')).toHaveLength(15);
    expect(corpusProbe.filter((c) => c.expect !== 'ok')).toHaveLength(53);
    for (const c of corpusProbe) {
      for (const reason of c.expect === 'ok' ? [] : Array.isArray(c.expect) ? c.expect : [c.expect]) expect(APKG_REFUSED_REASONS as readonly string[]).toContain(reason);
    }
  });
});

const summary: Array<{ id: string; got: string; ms: number; rss: number; peakKB: number | null; writes: number }> = [];

describe.concurrent('every corpus case, through the real worker with a 256 MB heap', () => {
  for (const proto of corpusProbe) {
    it(`${proto.id}: ${proto.desc.slice(0, 90)}`, async () => {
      const sandbox = path.join(root, proto.id);
      const outsideDir = path.join(sandbox, 'outside');
      mkdirSync(outsideDir, { recursive: true });
      writeFileSync(path.join(outsideDir, 'canary.txt'), 'canary');
      const scratch = path.join(sandbox, 'scratch');
      mkdirSync(scratch);
      // The case is rebuilt with this sandbox's canary directory so a path-escaping name would land in it.
      const c: CorpusCase = buildCorpus({ outside: outsideDir, dir: scratch }).find((x) => x.id === proto.id)!;
      const file = path.join(sandbox, 'case.apkg');
      await c.make(file);
      const staging = path.join(sandbox, 'staging');
      mkdirSync(staging);
      const before = tree(sandbox, staging).filter((x) => !x.startsWith(`scratch${path.sep}`));
      const started = Date.now();

      const result = await pool.run({ jobId: `apkg-${proto.id}`, kind: APKG_WORKER_KIND, attempt: 1, timeoutMs: 120_000, memoryLimitMb: WORKER_HEAP_MB, payload: { inputPath: file, outputDir: staging } });
      const answer = result.data as unknown as WorkerAnswer;
      const ms = Date.now() - started;

      // No crash, and a closed answer.
      expect(answer.outcome, `${proto.id}: ${answer.reason ?? ''}`).not.toBe('failed');
      const wanted = c.expect === 'ok' ? ['ok'] : Array.isArray(c.expect) ? [...c.expect] : [c.expect as string];
      const got = answer.outcome === 'ok' ? 'ok' : String(answer.reason);
      expect(wanted, `${c.id} got ${got}`).toContain(got);
      if (answer.outcome === 'refused') {
        expect(APKG_REFUSED_REASONS as readonly string[]).toContain(answer.reason);
        // A refusal leaves nothing staged.
        expect(readdirSync(staging)).toEqual([]);
      } else {
        const report = answer.report!;
        const warned = Object.fromEntries(report.warnings.map((w) => [w.code, w.count]));
        for (const w of report.warnings) expect(APKG_WARNING_CODES as readonly string[]).toContain(w.code);
        for (const [code, min] of Object.entries(c.warns ?? {})) expect(warned[code] ?? 0, `${c.id} warning ${code}`).toBeGreaterThanOrEqual(min);
        if (c.counts !== undefined) expect(report.counts).toMatchObject(c.counts);
      }
      // Containment: no write call outside staging, nothing new outside it, the canary untouched, no prototype pollution.
      expect(answer.trace.outside).toEqual([]);
      expect(tree(sandbox, staging).filter((x) => !x.startsWith(`scratch${path.sep}`))).toEqual(before);
      expect(answer.protoPolluted).toBe(false);
      expect(answer.maxRssMB).toBeGreaterThan(0);
      summary.push({ id: c.id, got, ms, rss: answer.maxRssMB, peakKB: answer.peakStagedBytes == null ? null : Math.round(answer.peakStagedBytes / 1024), writes: answer.trace.writeCalls });
      rmSync(sandbox, { recursive: true, force: true });
    }, 180_000);
  }
});

describe('what the corpus proves in aggregate', () => {
  it('stops a lying-header zero bomb early, refuses 53 and imports 15, and exercises most of the closed reasons', async () => {
    expect(summary).toHaveLength(68);
    const refused = summary.filter((s) => s.got !== 'ok');
    expect(refused).toHaveLength(53);
    expect(summary.filter((s) => s.got === 'ok')).toHaveLength(15);
    // The ratio guard stops the 600 MiB lying-header stream at a small fraction of the staged budget (the SS3 default ratio let 148 MB through; the spike's 100 stopped it at 48 MB).
    const lying = summary.find((s) => s.id === 'z02-lying-header')!;
    expect(lying.got === 'ratio' || lying.got === 'entry-too-large' || lying.got === 'too-large').toBe(true);
    expect(lying.peakKB ?? 0).toBeLessThan(64 * 1024);
    // The 201 MB stored file is refused from its size alone, before anything is staged.
    expect(summary.find((s) => s.id === 'z10-compressed-201MB')!.peakKB ?? 0).toBe(0);
    const reasons = new Set(refused.map((s) => s.got));
    expect(reasons.size).toBeGreaterThanOrEqual(24);
    expect(Math.max(...summary.map((s) => s.rss))).toBeLessThan(WORKER_HEAP_MB * 3);
    // The pool removed every job's scratch directory.
    const end = Date.now() + 10_000;
    while (readdirSync(path.join(root, '_scratch')).length > 0 && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 50));
    expect(readdirSync(path.join(root, '_scratch'))).toEqual([]);
  });
});

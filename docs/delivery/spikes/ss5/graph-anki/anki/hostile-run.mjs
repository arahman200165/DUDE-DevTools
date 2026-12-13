// node anki/hostile-run.mjs [--only id,id] [--skip-big] [--out results/hostile.json]
// Generates the corpus under .tmp/hostile, runs each package in a child process (node --max-old-space-size=256, 120 s kill) next to a canary directory, and checks:
// outcome = expected, no CRASH, no write call outside the staging directory, sandbox tree outside staging unchanged, staging removed, Object.prototype untouched.
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { corpus } from './hostile.mjs';
const here = path.dirname(fileURLToPath(import.meta.url)); const root = path.resolve(here, '..');
const args = process.argv.slice(2); const flag = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const only = flag('--only', '')?.split(',').filter(Boolean); const skipBig = args.includes('--skip-big'); const out = flag('--out', 'results/hostile.json');
const base = path.join(root, '.tmp', 'hostile'); mkdirSync(base, { recursive: true });
const tree = (d) => { const r = []; const walk = (x) => { for (const e of readdirSync(x, { withFileTypes: true })) { const p = path.join(x, e.name); if (e.isDirectory()) walk(p); else r.push(path.relative(d, p) + ':' + statSync(p).size); } }; walk(d); return r.sort(); };
const results = [];
for (const c of corpus({ outside: path.join(base, '_x') })) {
  if (only?.length && !only.includes(c.id)) continue; if (c.big && skipBig) continue;
  const sandbox = path.join(base, c.id); rmSync(sandbox, { recursive: true, force: true }); mkdirSync(path.join(sandbox, 'outside'), { recursive: true }); writeFileSync(path.join(sandbox, 'outside', 'canary.txt'), 'canary');
  const outsideDir = path.join(sandbox, 'outside');
  const file = path.join(sandbox, c.big ? 'case.apkg-big' : 'case.apkg'); const tg = Date.now();
  // the corpus is built with its canary path for this sandbox
  const mine = corpus({ outside: outsideDir }).find((x) => x.id === c.id); await mine.make(file); const genMs = Date.now() - tg;
  const size = statSync(file).size; const before = tree(sandbox);
  const staging = path.join(sandbox, 'staging'); const t0 = Date.now();
  const r = spawnSync(process.execPath, ['--max-old-space-size=256', path.join(here, 'case-child.mjs'), file, staging, sandbox], { encoding: 'utf8', timeout: 120_000, maxBuffer: 1 << 24 });
  const wall = Date.now() - t0; const line = (r.stdout ?? '').split('\n').find((l) => l.startsWith('RESULT ')); let res = line ? JSON.parse(line.slice(7)) : { outcome: 'CRASH', message: `exit ${r.status} signal ${r.signal} ${String(r.stderr).slice(0, 200)}` };
  const after = tree(sandbox).filter((f) => !f.startsWith('staging')); const outside = after.filter((f) => !before.includes(f));
  const exp = Array.isArray(c.expect) ? c.expect : [c.expect]; const got = res.outcome === 'ok' ? 'ok' : res.reason;
  const pass = exp.includes(got) && res.outcome !== 'CRASH' && (res.writesOutsideStaging?.length ?? 0) === 0 && outside.length === 0 && res.stagingExistsAfter === false && res.protoPolluted === false;
  const row = { id: c.id, group: c.group, desc: c.desc, expect: c.expect, got, pass, fileMB: +(size / 1048576).toFixed(2), childWallMs: wall, stageMs: res.stageMs, commitMs: res.commitMs ?? null, maxRssMB: res.maxRssMB, peakStagedKB: res.peakStagedBytes != null ? Math.round(res.peakStagedBytes / 1024) : res.summary?.peakStagedBytes != null ? Math.round(res.summary.peakStagedBytes / 1024) : null, writeCalls: res.writeCalls, writesOutsideStaging: res.writesOutsideStaging, newFilesOutsideStaging: outside, stagingRemoved: res.stagingExistsAfter === false, protoPolluted: res.protoPolluted, summary: res.summary ? { notes: res.summary.notes, cards: res.summary.cards, reviews: res.summary.reviews, media: res.summary.media, warnings: res.summary.warnings } : undefined, message: res.outcome === 'ok' ? undefined : res.message, stagingFileSample: res.stagingFileSample, genMs };
  results.push(row); console.log(`${pass ? 'PASS' : 'FAIL'} ${c.id.padEnd(28)} expect ${JSON.stringify(c.expect).padEnd(24)} got ${String(got).padEnd(22)} ${String(res.stageMs).padStart(8)} ms  rss ${res.maxRssMB} MB  peak staged ${row.peakStagedKB} KB  writes ${res.writeCalls} (outside ${res.writesOutsideStaging?.length ?? '?'})`);
  rmSync(sandbox, { recursive: true, force: true });
}
mkdirSync(path.join(root, 'results'), { recursive: true });
writeFileSync(path.join(root, out), JSON.stringify({ when: new Date().toISOString(), node: process.version, platform: `${process.platform} ${os.release()}`, cpus: os.cpus().length, childFlags: '--max-old-space-size=256', killAfterMs: 120000, results }, null, 1));
const bad = results.filter((r) => !r.pass); console.log(`\n${results.length - bad.length}/${results.length} pass`); if (bad.length) { console.log('FAIL:', bad.map((b) => b.id).join(', ')); process.exitCode = 1; }

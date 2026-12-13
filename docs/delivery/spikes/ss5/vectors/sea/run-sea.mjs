// Runs the SEA executable the way the Hub worker pool starts a child: the WORKER_ENV_ALLOWLIST environment (SystemRoot, windir, TZ, LANG, LC_ALL), the scratch dir as cwd and
// TEMP/TMP/TMPDIR, NODE_OPTIONS=--max-old-space-size=256. Records wall time (spawn to exit) and the child's JSON line. Timed: run under the bench lock.
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const root = path.resolve(import.meta.dirname, '..');
const exe = path.join(root, 'bundle-out', 'ss5-embed.exe');
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const n = arg('n', '40');
for (const [model, variant, threads] of [['bge-small', 'fp32', 4], ['bge-small', 'int8', 4], ['bge-small', 'int8', 1], ['minilm', 'int8', 4]]) {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'ss5-sea-'));
  const env = {}; for (const k of ['SystemRoot', 'windir', 'TZ', 'LANG', 'LC_ALL']) if (process.env[k] !== undefined) env[k] = process.env[k];
  Object.assign(env, { TEMP: scratch, TMP: scratch, TMPDIR: scratch, NODE_OPTIONS: '--max-old-space-size=256', DUDE_INTERNAL_WORKER: '1' });
  const expect = path.join(root, 'embeddings', `${model}-${variant}.f32`);
  const t0 = performance.now();
  const r = spawnSync(exe, ['--model-dir', path.join(root, 'models', model), '--model', model, '--variant', variant, '--threads', String(threads), '--n', n, '--blocks', path.join(root, 'corpus.json'), '--expect', expect], { cwd: scratch, env, encoding: 'utf8' });
  const wall = Math.round(performance.now() - t0);
  const line = (r.stdout ?? '').trim().split('\n').pop();
  const out = `${JSON.stringify({ exit: r.status, wallMsSpawnToExit: wall, child: line ? JSON.parse(line) : null, stderr: (r.stderr ?? '').slice(0, 300) })}`;
  console.log(out); mkdirSync(path.join(root, 'out'), { recursive: true }); appendFileSync(path.join(root, 'out', 'sea-run.jsonl'), `${out}\n`);
}

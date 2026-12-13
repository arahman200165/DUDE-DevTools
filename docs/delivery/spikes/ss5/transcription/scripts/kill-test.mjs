// Proof 3: cancellation and resumption under a job-queue shape.
//   node kill-test.mjs <audio> <model> <threads> <chunkSec> <killAfterChunks> <tree|plain> <jobDir> [--snap-silence] [--prompt-tail]
// Shape: "pool" = this process (the Hub side), "worker" = a forked node child running chunked.mjs (the worker-pool child), and whisper-cli = the grandchild
// (the sidecar). The pool kills the worker the way worker-pool.ts does on Windows (`taskkill /PID <worker> /T /F`; mode `tree`) or the naive way
// (`child.kill()` on the worker only; mode `plain`, a negative control). After <killAfterChunks> chunks have been published it waits 2 s into the next
// chunk, kills, lists surviving whisper-cli.exe processes, then (for `plain` it kills the orphan itself so nothing is left running).
// The resume is a second run of the same job directory.
import { fork, spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ROOT } from './lib.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
const [audio, model, threads, chunkSec, killAfter, mode, jobDir, ...flags] = process.argv.slice(2);
const alive = (pid) => spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8' }).stdout.includes(`"${pid}"`);
const whispers = () => (spawnSync('tasklist', ['/FI', 'IMAGENAME eq whisper-cli.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf8' }).stdout.match(/"whisper-cli.exe","(\d+)"/g) || []).map((s) => Number(s.match(/(\d+)"$/)[1]));
const w = fork(join(ROOT, 'scripts/chunked.mjs'), [resolve(audio), model, threads, resolve(jobDir), '--chunk-sec', chunkSec, ...flags], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
let sidecar = null, done = 0, t0 = Date.now();
const finished = new Promise((res) => w.on('exit', (c) => res(c)));
w.on('message', async (m) => {
  if (m.type === 'child') sidecar = m.pid;
  if (m.type === 'progress') { done++; if (done === Number(killAfter)) { await sleep(1000); kill(); } }
});
let killed = false, report = null;
async function kill() {
  if (killed) return; killed = true;
  const tk = Date.now(); const aliveBefore = sidecar ? alive(sidecar) : null;
  if (mode === 'tree') spawnSync('taskkill', ['/PID', String(w.pid), '/T', '/F'], { encoding: 'utf8' });
  else w.kill();
  await sleep(300);
  report = { sidecarAliveJustBeforeKill: aliveBefore, sidecarAlive300msAfterKill: sidecar ? alive(sidecar) : null, mode, killedAtSec: Math.round((tk - t0) / 1000), chunksPublishedBeforeKill: done, workerPid: w.pid, sidecarPid: sidecar };
}
const code = await finished;
await sleep(1500);
const orphans = whispers().filter((p) => p === sidecar); // only OUR sidecar: other whisper-cli processes (a concurrent benchmark) are not ours
const out = { ...report, workerExit: code, workerAlive: alive(w.pid), sidecarAliveAfterKill: sidecar ? alive(sidecar) : null, ourSidecarStillRunning: orphans.length > 0,
  chunkFilesOnDisk: readdirSync(resolve(jobDir)).filter((f) => /^chunk-\d+\.json$/.test(f)).length, tmpFilesOnDisk: readdirSync(resolve(jobDir)).filter((f) => f.startsWith('chunk-') && (f.endsWith('.tmp.json') || f.endsWith('.tmp.pub'))).length };
for (const p of orphans) spawnSync('taskkill', ['/PID', String(p), '/F']); // cleanup of our own orphan only (negative control)
console.log(JSON.stringify(out));

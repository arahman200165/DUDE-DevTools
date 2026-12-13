// "The Hub is killed outright" case: pool(kill-test, standing in for the Hub) -> worker (node) -> whisper-cli. Kills the POOL with TerminateProcess (taskkill /F, no /T)
// and reports whether the worker and the sidecar survive. libuv assigns every child it spawns to a kill-on-close job object, so this is expected to take the whole chain down.
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ROOT } from './lib.mjs';
const list = () => (spawnSync('tasklist', ['/FI', 'IMAGENAME eq whisper-cli.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf8' }).stdout.match(/"whisper-cli.exe","(\d+)"/g) || []).map((s) => Number(s.match(/(\d+)"$/)[1]));
const before = new Set(list());
const pool = spawn(process.execPath, [join(ROOT, 'scripts/kill-test.mjs'), join(ROOT, 'corpus/speech-10min.wav'), 'base.en', '4', '60', '99', 'plain', join(ROOT, 'out/jobs/kill-pool'), '--slice'], { stdio: 'ignore' });
await sleep(6000);
const during = list().filter((p) => !before.has(p));
spawnSync('taskkill', ['/PID', String(pool.pid), '/F']);
await sleep(1000);
const after = list().filter((p) => !before.has(p));
for (const p of after) spawnSync('taskkill', ['/PID', String(p), '/F']);
console.log(JSON.stringify({ sidecarsOfOursRunningBeforeKill: during, sidecarsOfOursRunning1sAfterPoolKilled: after }));

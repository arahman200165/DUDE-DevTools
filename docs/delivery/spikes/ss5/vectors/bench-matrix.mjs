// Runs bench-one.mjs per (threads, batch) for one model+variant, each in a fresh process, appending to out/bench-matrix.jsonl. Call under the machine-wide bench lock.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const model = arg('model'), variant = arg('variant'), n = arg('n', '64');
for (const [threads, batch] of [[1, 1], [2, 1], [4, 1], [8, 1], [1, 4], [2, 4], [4, 4], [8, 4], [4, 16]]) {
  const out = execFileSync(process.execPath, ['bench-one.mjs', '--model', model, '--variant', variant, '--threads', String(threads), '--batch', String(batch), '--n', n], { encoding: 'utf8' }).trim();
  console.log(out); appendFileSync('out/bench-matrix.jsonl', `${out}\n`);
}

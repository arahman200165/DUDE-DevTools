// Timed transcription benchmark. usage: node run-bench.mjs <audio> <tag> <model:threads> [<model:threads> ...]
//   e.g. node run-bench.mjs corpus/speech-10min.wav clean base.en:4 base.en:8
// Run ONE spec per call under: bash with-bench-lock.sh node scripts/run-bench.mjs ... (the wrapper owns the machine-wide lock). Appends one JSON line per run to out/bench/results.jsonl.
import { mkdirSync, appendFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { measure, MODEL, ROOT, wer, jsonSegments, segText, readWav } from './lib.mjs';
const [audio, tag, ...runs] = process.argv.slice(2);
const audioAbs = resolve(audio);
const ref = readFileSync(join(ROOT, 'corpus/script.txt'), 'utf8');
mkdirSync(join(ROOT, 'out/bench'), { recursive: true });
let audioSec = null; try { const w = readWav(audioAbs); audioSec = w.pcm.length / w.rate; } catch {}
for (const spec of runs) {
  const [model, threads, ...extra] = spec.split(':');
  const label = `${tag}.${model}.t${threads}${extra.length ? '.' + extra.join('-') : ''}`;
  const base = join(ROOT, 'out/bench', label);
  let m;
  {
    m = measure({ args: ['-m', MODEL(model), '-f', audioAbs, '-t', threads, '-oj', '-of', base, ...extra.map((x) => x.replace('_', ' ')).flatMap((x) => x.split(' '))], stdout: base + '.out.txt', stderr: base + '.err.txt', json: base + '.run.json', label });
  }
  const err = readFileSync(base + '.err.txt', 'utf8');
  const sys = (err.match(/system_info: ([^\n]*)/) || [])[1] ?? null;
  const total = (err.match(/total time =\s*([\d.]+) ms/) || [])[1];
  const segs = jsonSegments(base + '.json');
  const w = wer(ref, segText(segs));
  const row = { label, tag, model, threads: Number(threads), audioSec, wallSec: m.wallMs / 1000, rtf: audioSec ? m.wallMs / 1000 / audioSec : null, whisperTotalMs: total ? Number(total) : null,
    peakWorkingSetMB: m.peakWorkingSetMB, peakCommitMB: m.peakPagedMB, exitCode: m.exitCode, segments: segs.length, ...w, wer: Number(w.wer.toFixed(4)), sys };
  appendFileSync(join(ROOT, 'out/bench/results.jsonl'), JSON.stringify(row) + '\n');
  console.log(JSON.stringify({ ...row, sys: undefined }));
}

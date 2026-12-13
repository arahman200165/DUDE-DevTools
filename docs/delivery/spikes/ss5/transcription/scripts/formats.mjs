// Proof 2: which containers/codecs does whisper-cli read natively? Runs each corpus/fmt/* through whisper-cli (whole 60 s slice, 4 threads) and records
// exit code, the exact stderr error lines, and the word-level difference to the pcm16-16k-mono.wav baseline transcript.
import { readdirSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { measure, MODEL, ROOT, wer, jsonSegments, segText } from './lib.mjs';
const dir = join(ROOT, 'corpus/fmt'), out = join(ROOT, 'out/formats'); mkdirSync(out, { recursive: true });
const files = readdirSync(dir).sort((a, b) => (a.startsWith('pcm16-16k') ? -1 : b.startsWith('pcm16-16k') ? 1 : a.localeCompare(b)));
let base = null; const rows = [];
for (const f of files) {
  const o = join(out, f);
  const m = measure({ args: ['-m', MODEL('base.en'), '-f', join(dir, f), '-t', '4', '-oj', '-of', o], stdout: o + '.out.txt', stderr: o + '.err.txt', label: f });
  const err = readFileSync(o + '.err.txt', 'utf8');
  let text = '', segs = 0; try { const s = jsonSegments(o + '.json'); text = segText(s); segs = s.length; } catch {}
  if (f.startsWith('pcm16-16k')) base = text;
  const errLines = err.split('\n').filter((l) => /error|failed|unsupported|invalid|could not/i.test(l)).map((l) => l.trim()).slice(0, 3);
  const dec = (err.match(/decode with ([a-z]+)/i) || [])[1] ?? null;
  const w = base && text ? wer(base, text) : null;
  rows.push({ file: f, bytes: readFileSync(join(dir, f)).length, exit: m.exitCode, segments: segs, werVsWav: w ? Number(w.wer.toFixed(3)) : null, decoder: dec, errors: errLines, wallMs: m.wallMs });
  console.log(JSON.stringify(rows.at(-1)));
}
writeFileSync(join(out, 'formats.json'), JSON.stringify(rows, null, 1));

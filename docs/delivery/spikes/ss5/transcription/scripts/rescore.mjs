// Re-scores every transcript in out/bench, out/docker and out/jobs/*/final.json against corpus/script.txt; writes out/scores.json.
// Two numbers: `wer` (whole script) and `werCut` (the same with the passage between the anchors "finished it off" and "for a few minutes to see" removed from
// BOTH sides). That passage is where the script has 20 literal "*" characters that SAPI speaks as "asterisk"; whisper sometimes falls into a repetition loop there
// and drops up to ~30 s of the real sentences that follow, which dominates the run-to-run differences. The cut isolates the engine/strategy effect from that corpus artifact.
import { readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, wer, normWords, jsonSegments, segText, readFileSync } from './lib.mjs';
const ref = readFileSync(join(ROOT, 'corpus/script.txt'), 'utf8');
function cut(text) {
  const w = normWords(text).join(' '); const a = w.indexOf('finished it off'), b = w.indexOf('for a few minutes to see');
  return a >= 0 && b > a ? w.slice(0, a + 15) + ' ' + w.slice(b) : w;
}
const refCut = cut(ref); const rows = [];
const files = [];
for (const d of ['out/bench', 'out/docker']) for (const f of readdirSync(join(ROOT, d)).filter((x) => x.endsWith('.json') && !x.includes('run.json') && !x.startsWith('loop-'))) files.push(`${d}/${f}`);
if (existsSync(join(ROOT, 'out/jobs'))) for (const j of readdirSync(join(ROOT, 'out/jobs'))) if (existsSync(join(ROOT, 'out/jobs', j, 'final.json'))) files.push(`out/jobs/${j}/final.json`);
for (const f of files) {
  try { const t = segText(jsonSegments(join(ROOT, f))); const w = wer(ref, t), c = wer(refCut, cut(t));
    rows.push({ file: f, edits: w.edits, wer: Number(w.wer.toFixed(4)), editsCut: c.edits, werCut: Number(c.wer.toFixed(4)) }); } catch {}
}
writeFileSync(join(ROOT, 'out/scores.json'), JSON.stringify(rows, null, 1)); for (const r of rows) console.log(r.file.padEnd(52), String(r.edits).padStart(4), r.wer, '|cut', String(r.editsCut).padStart(4), r.werCut);

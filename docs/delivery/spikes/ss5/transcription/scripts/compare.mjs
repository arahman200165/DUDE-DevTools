// Compare two transcripts (whisper -oj JSON or a merged segment array) against the script and against each other.
//   node compare.mjs <script.txt> <A.json> <B.json>
// Reports WER(A), WER(B), WER(A vs B) and the word-level timestamp drift between A and B: words are aligned by edit distance, a word's time
// is its segment start plus its position share of the segment duration (whisper -oj gives segment offsets only), drift = |tB - tA| over matched words.
import { wer, jsonSegments, segText, normWords, readFileSync } from './lib.mjs';
const [refF, aF, bF] = process.argv.slice(2);
const ref = readFileSync(refF, 'utf8');
const A = jsonSegments(aF), B = jsonSegments(bF);
function words(segs) {
  const out = [];
  for (const s of segs) { const ws = normWords(s.text); ws.forEach((w, i) => out.push({ w, t: s.from + ((s.to - s.from) * (i + 0.5)) / ws.length })); }
  return out;
}
const a = words(A), b = words(B);
const n = a.length, m = b.length, D = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
for (let i = 0; i <= n; i++) D[i][0] = i; for (let j = 0; j <= m; j++) D[0][j] = j;
for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) D[i][j] = Math.min(D[i - 1][j] + 1, D[i][j - 1] + 1, D[i - 1][j - 1] + (a[i - 1].w === b[j - 1].w ? 0 : 1));
const drift = []; let i = n, j = m;
while (i > 0 && j > 0) {
  if (a[i - 1].w === b[j - 1].w && D[i][j] === D[i - 1][j - 1]) { drift.push(Math.abs(a[i - 1].t - b[j - 1].t)); i--; j--; }
  else if (D[i][j] === D[i - 1][j - 1] + 1) { i--; j--; } else if (D[i][j] === D[i - 1][j] + 1) i--; else j--;
}
drift.sort((x, y) => x - y);
const q = (p) => drift.length ? Math.round(drift[Math.min(drift.length - 1, Math.floor(p * drift.length))]) : null;
const r4 = (x) => Math.round(x * 10000) / 10000;
console.log(JSON.stringify({ werA: r4(wer(ref, segText(A)).wer), werB: r4(wer(ref, segText(B)).wer), werAvsB: r4(wer(segText(A), segText(B)).wer),
  segsA: A.length, segsB: B.length, matchedWords: drift.length, driftMs: { median: q(0.5), p95: q(0.95), max: q(1) } }));

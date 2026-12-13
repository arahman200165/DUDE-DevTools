// Builds the real corpus: every tracked docs/**/*.md in this repository, split into 100-512 BERT-token blocks (paragraph packing to a seeded random
// target in [100,512], oversized paragraphs split by line then by token window). Output corpus.json (git-ignored, derived).
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadHfTokenizer } from './lib-tokenizer.mjs';

const repo = path.resolve(import.meta.dirname, '../../../../..');
const tok = loadHfTokenizer('models/bge-small');
const count = (s) => tok.tokenize(s).length;
let seed = 12345;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const files = execFileSync('git', ['ls-files', 'docs'], { cwd: repo, encoding: 'utf8' }).split('\n').filter((f) => f.endsWith('.md')).filter((f) => !f.includes('/spikes/'));
const blocks = [];
let skippedShort = 0;
for (const file of files) {
  const text = readFileSync(path.join(repo, file), 'utf8').replace(/\r\n/g, '\n');
  const paras = []; let fence = false; let cur = [];
  for (const line of text.split('\n')) {
    if (/^```/.test(line)) fence = !fence;
    if (!fence && line.trim() === '') { if (cur.length) paras.push(cur.join('\n')); cur = []; } else cur.push(line);
  }
  if (cur.length) paras.push(cur.join('\n'));
  // split oversized paragraphs
  const units = [];
  for (const p of paras) {
    const n = count(p);
    if (n <= 480) { units.push({ t: p, n }); continue; }
    let acc = [], accN = 0;
    for (const line of p.split('\n')) {
      const ln = count(line);
      if (ln > 480) { // a single huge line: split by words
        const words = line.split(/\s+/); let w = [], wn = 0;
        for (const word of words) { const c = count(word); if (wn + c > 400 && w.length) { units.push({ t: w.join(' '), n: wn }); w = []; wn = 0; } w.push(word); wn += c; }
        if (w.length) units.push({ t: w.join(' '), n: wn });
        continue;
      }
      if (accN + ln > 480 && acc.length) { units.push({ t: acc.join('\n'), n: accN }); acc = []; accN = 0; }
      acc.push(line); accN += ln;
    }
    if (acc.length) units.push({ t: acc.join('\n'), n: accN });
  }
  let target = Math.floor(100 + rnd() * 412), buf = [], bufN = 0, idx = 0;
  const flush = () => {
    if (!buf.length) return;
    const t = buf.join('\n\n'); const n = count(t);
    if (n >= 100 && n <= 510) blocks.push({ file, idx: idx++, text: t, tokens: n }); else skippedShort += 1;
    buf = []; bufN = 0; target = Math.floor(100 + rnd() * 412);
  };
  for (const u of units) {
    if (bufN + u.n > Math.min(target, 510) && bufN >= 100) flush();
    buf.push(u.t); bufN += u.n + 2;
    if (bufN > 510) flush();
  }
  flush();
}
const toks = blocks.map((b) => b.tokens).sort((a, b) => a - b);
const q = (p) => toks[Math.floor(p * (toks.length - 1))];
const stats = { files: files.length, blocks: blocks.length, skippedShort, tokens: { min: toks[0], p25: q(0.25), p50: q(0.5), p75: q(0.75), p95: q(0.95), max: toks[toks.length - 1], mean: Math.round(toks.reduce((a, b) => a + b, 0) / toks.length) }, chars: blocks.reduce((a, b) => a + b.text.length, 0) };
console.log(JSON.stringify(stats));
writeFileSync('corpus.json', JSON.stringify({ stats, blocks }));
writeFileSync('out/corpus-stats.json', JSON.stringify(stats, null, 1));

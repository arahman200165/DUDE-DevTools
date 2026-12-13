// Proof 2 tokenization: HF tokenizer vs a minimal WordPiece over the real corpus (and a hostile string set); also pins special-token ids.
import { readFileSync, writeFileSync } from 'node:fs';
import { loadHfTokenizer, loadMinimalWordPiece } from './lib-tokenizer.mjs';

const dir = 'models/bge-small';
const hf = loadHfTokenizer(dir);
const mw = loadMinimalWordPiece(dir);
const corpus = JSON.parse(readFileSync('corpus.json', 'utf8')).blocks.map((b) => b.text);
const hostile = ['', ' ', 'Hello, World!', 'naïve café résumé', 'ＦＵＬＬＷＩＤＴＨ', '日本語のテキスト', 'emoji 😀 test', 'a'.repeat(300), 'tab\tnew\nline', 'zero\u200bwidth', 'don\'t stop-believing', 'C:\\Projects\\DUDE\\x.ts', 'https://dudetools.top/a?b=c#d', '\u0000nul', 'ß ǆ İ'];
let same = 0, diff = 0; const diffs = [];
let tHf = 0, tMw = 0;
for (const text of [...hostile, ...corpus]) {
  let t0 = performance.now(); const a = hf.encode(text).ids; tHf += performance.now() - t0;
  t0 = performance.now(); const b = mw.encode(text, 100000); tMw += performance.now() - t0;
  const aa = a.length > 0 ? a : [];
  if (aa.length === b.length && aa.every((v, i) => v === b[i])) same += 1; else { diff += 1; if (diffs.length < 10) diffs.push({ text: text.slice(0, 120), hf: aa.slice(0, 30), mw: b.slice(0, 30), hfLen: aa.length, mwLen: b.length }); }
}
const out = { n: hostile.length + corpus.length, same, diff, hfMs: Math.round(tHf), mwMs: Math.round(tMw), diffs, hfSample: hf.encode('Hello, World! naïve café'), special: { cls: 101, sep: 102 } };
console.log(JSON.stringify(out, null, 1));
writeFileSync('out/tokenizer-check.json', JSON.stringify(out, null, 1));

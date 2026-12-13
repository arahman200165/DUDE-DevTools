// Builds corpus/script.txt from Project Gutenberg #11 (Alice's Adventures in Wonderland, public domain), Chapter I onward.
// usage: node make-script.mjs <alice.txt> <out> <words>
import { readFileSync, writeFileSync } from 'node:fs';
const [src, out, n] = process.argv.slice(2);
const lines = readFileSync(src, 'utf8').split(/\r?\n/);
const start = lines.findIndex((l, i) => i > 50 && l.trim() === 'CHAPTER I.');
let text = lines.slice(start + 2).join('\n');
text = text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/_/g, '').replace(/\[[^\]]*\]/g, '')
  .replace(/CHAPTER [IVX]+\.[^\n]*\n/g, '\n').replace(/\s+/g, ' ').trim();
const words = text.split(' ').slice(0, Number(n));
// end on a sentence boundary
let s = words.join(' ');
const last = Math.max(s.lastIndexOf('. '), s.lastIndexOf('? '), s.lastIndexOf('! '));
s = s.slice(0, last + 1);
writeFileSync(out, s + '\n');
console.log('words', s.split(' ').length, 'chars', s.length);

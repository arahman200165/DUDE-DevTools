// Usage: node measure.mjs <dist dir> [marker=label ...]. Reads browser-stats.json: the entry's static closure, then what each lazy route adds.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';

const dist = process.argv[2];
const stats = JSON.parse(readFileSync(path.join(dist, 'browser-stats.json'), 'utf8'));
const out = stats.outputs;
const size = (f) => { const b = readFileSync(path.join(dist, 'browser', f)); return { raw: b.length, gz: gzipSync(b, { level: 9 }).length, br: brotliCompressSync(b).length }; };
const closure = (start, seen = new Set()) => {
  const q = [start];
  while (q.length) {
    const k = q.pop();
    if (seen.has(k)) continue;
    seen.add(k);
    for (const i of out[k].imports ?? []) if (i.kind === 'import-statement' && out[i.path]) q.push(i.path);
  }
  return seen;
};
const sum = (files) => [...files].reduce((a, f) => { const s = size(f); return { raw: a.raw + s.raw, gz: a.gz + s.gz, br: a.br + s.br }; }, { raw: 0, gz: 0, br: 0 });
const bucket = (i) => {
  const p = i.replaceAll('\\', '/');
  let m;
  if ((m = p.match(/node_modules\/((@[^/]+\/)?[^/]+)\//)) && !m[1].startsWith('@dude-devtools')) return m[1];
  if ((m = p.match(/packages\/([^/]+)\//))) return `pkg:${m[1]}`;
  if ((m = p.match(/apps\/web\/src\/app\/(core\/[^/]+|shell\/savesphere\/[^/]+|shared\/[^/]+)/))) return `web:${m[1]}`;
  return p.includes('spikes/') ? 'spike' : `other:${p.slice(0, 40)}`;
};
const breakdown = (files, top = 14) => {
  const by = {};
  for (const f of files) for (const [i, v] of Object.entries(out[f].inputs ?? {})) by[bucket(i)] = (by[bucket(i)] ?? 0) + v.bytesInOutput;
  return Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, top).map(([k, v]) => `${k} ${(v / 1000).toFixed(1)}`).join(', ');
};
const kb = (s) => `raw ${(s.raw / 1000).toFixed(1)} kB, gzip ${(s.gz / 1000).toFixed(1)}, br ${(s.br / 1000).toFixed(1)}`;
const entry = Object.keys(out).find((k) => /^main-[\w-]+\.js$/.test(k));
const initial = closure(entry);
const css = Object.keys(out).filter((k) => /^styles-[\w-]+\.css$/.test(k));
console.log(`INITIAL js (${initial.size} files): ${kb(sum(initial))}; css: ${kb(sum(css))}`);
console.log(`  ${breakdown(initial)}`);
const find = (marker) => Object.keys(out).find((k) => k.endsWith('.js') && Object.keys(out[k].inputs ?? {}).some((i) => i.replaceAll('\\', '/').endsWith(marker)));
for (const arg of process.argv.slice(3)) {
  const [marker, label] = arg.split('=');
  const file = find(marker);
  if (!file) { console.log(`${label}: marker not found`); continue; }
  const added = new Set([...closure(file)].filter((f) => !initial.has(f)));
  console.log(`${label} (+${added.size} files): ${kb(sum(added))}`);
  console.log(`  ${breakdown(added)}`);
}
for (const [label, marker] of [['pdf.js worker', 'pdfjs-dist/legacy/build/pdf.worker.mjs'], ['pdf.js library', 'pdfjs-dist/legacy/build/pdf.mjs'], ['katex', 'katex/dist/katex.mjs']]) {
  const f = find(marker);
  if (f) console.log(`${label} (${f}): ${kb(size(f))}`);
}
// The PDF runtime is a dynamic import: viewer + pdf.js library (the worker is separate, above), minus what the pdf route already loaded.
const viewer = find('packages/savesphere-pdf/dist/viewer/pdf-viewer.js');
const lib = find('pdfjs-dist/legacy/build/pdf.mjs');
const route = find(process.argv.slice(3).map((a) => a.split('=')).find((a) => a[1] === 'pdf')?.[0] ?? '\0');
if (viewer && lib && route) {
  const have = new Set([...initial, ...closure(route)]);
  const extra = new Set([...closure(viewer), ...closure(lib)].filter((f) => !have.has(f)));
  console.log(`pdf runtime after the route (dynamic, +${extra.size} files): ${kb(sum(extra))}`);
}

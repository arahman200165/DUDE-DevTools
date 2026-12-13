// Shared helpers: measured child run (via measure.ps1), WAV utilities, WER.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const CLI = join(ROOT, 'bin/b5907/Release/whisper-cli.exe');
export const MODEL = (n) => join(ROOT, 'models', `ggml-${n}.bin`);

export function measure({ exe = CLI, args = [], stdout, stderr, json, cleanEnv = false, cwd, killAfterMs = 0, label = '' }) {
  const a = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(ROOT, 'scripts/measure.ps1'), '-Exe', exe, '-ArgsB64', Buffer.from(JSON.stringify(args)).toString('base64'), '-Label', label];
  if (stdout) a.push('-StdoutFile', stdout);
  if (stderr) a.push('-StderrFile', stderr);
  if (json) a.push('-Json', json);
  if (cleanEnv) a.push('-CleanEnv');
  if (cwd) a.push('-Cwd', cwd);
  if (killAfterMs) a.push('-KillAfterMs', String(killAfterMs));
  const r = spawnSync('pwsh.exe', a, { encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.status !== 0 && !r.stdout) throw new Error('measure failed: ' + r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

// ---- WAV (PCM16 mono 16 kHz) ----
export function readWav(path) {
  const b = readFileSync(path);
  if (b.toString('ascii', 0, 4) !== 'RIFF') throw new Error('not RIFF');
  let o = 12, fmt, data;
  while (o + 8 <= b.length) {
    const id = b.toString('ascii', o, o + 4); let sz = b.readUInt32LE(o + 4);
    if (id === 'fmt ') fmt = { fmtTag: b.readUInt16LE(o + 8), ch: b.readUInt16LE(o + 10), rate: b.readUInt32LE(o + 12), bits: b.readUInt16LE(o + 22) };
    if (id === 'data') { if (o + 8 + sz > b.length) sz = b.length - o - 8; data = b.subarray(o + 8, o + 8 + sz); break; }
    o += 8 + sz + (sz & 1);
  }
  return { ...fmt, pcm: new Int16Array(data.buffer.slice(data.byteOffset, data.byteOffset + (data.length & ~1))) };
}
export function writeWav(path, pcm, rate = 16000) {
  const n = pcm.length * 2, h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + n, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(n, 40);
  writeFileSync(path, Buffer.concat([h, Buffer.from(pcm.buffer, pcm.byteOffset, n)]));
}

// ---- WER (word-level Levenshtein over normalized words) ----
// The script contains 20 literal "*" characters (a section break in the Gutenberg text) that SAPI speaks as "asterisk"; whisper writes them as "*", "asterisk" or noise ("asterous").
// They are not real words of the story, so tokens like these are dropped from BOTH reference and hypothesis (a documented artifact of the corpus, ~1% of the words).
const SPOKEN_ASTERISK = /^(asterisks?|asterous|aterous|asterix|asterisk\w*)$/;
export function normWords(t) {
  return t.toLowerCase().replace(/[‘’]/g, "'").replace(/[—–-]/g, ' ').replace(/[^a-z0-9' ]+/g, ' ')
    .split(/\s+/).map((w) => w.replace(/^'+|'+$/g, '')).filter((w) => w && !SPOKEN_ASTERISK.test(w));
}
export function wer(refText, hypText) {
  const r = normWords(refText), h = normWords(hypText);
  const n = r.length, m = h.length;
  let prev = Array.from({ length: m + 1 }, (_, j) => j), cur = new Array(m + 1);
  for (let i = 1; i <= n; i++) {
    cur[0] = i;
    for (let j = 1; j <= m; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
    [prev, cur] = [cur, prev];
  }
  return { refWords: n, hypWords: m, edits: prev[m], wer: prev[m] / n };
}
// segments from whisper-cli JSON (-oj)
export function jsonSegments(path) {
  const j = JSON.parse(readFileSync(path, 'utf8'));
  if (Array.isArray(j)) return j;
  return j.transcription.map((s) => ({ from: s.offsets.from, to: s.offsets.to, text: s.text }));
}
export function segText(segs) { return segs.map((s) => s.text.trim()).join(' '); }
export { existsSync, readFileSync, writeFileSync };

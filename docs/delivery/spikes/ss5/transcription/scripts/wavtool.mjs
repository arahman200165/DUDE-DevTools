// WAV utility (16 kHz mono PCM16). Deterministic (seeded PRNG).
//   node wavtool.mjs info <in>
//   node wavtool.mjs slice <in> <out> <startSec> <durSec>
//   node wavtool.mjs noise <in> <out> <snrDb> [seed]      white Gaussian noise at the given SNR vs. the signal RMS
import { readWav, writeWav } from './lib.mjs';
const [cmd, a, b, c, d] = process.argv.slice(2);
const w = readWav(a);
if (cmd === 'info') console.log(JSON.stringify({ rate: w.rate, ch: w.ch, bits: w.bits, fmtTag: w.fmtTag, samples: w.pcm.length, seconds: w.pcm.length / w.rate }));
else if (cmd === 'slice') { const s = Math.round(Number(c) * w.rate), n = Math.round(Number(d) * w.rate); writeWav(b, w.pcm.slice(s, s + n), w.rate); }
else if (cmd === 'noise') {
  let seed = Number(d ?? 1) >>> 0; const rnd = () => { seed = (seed + 0x6D2B79F5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  let e = 0; for (const x of w.pcm) e += x * x; const rms = Math.sqrt(e / w.pcm.length), sigma = rms / Math.pow(10, Number(c) / 20);
  const out = new Int16Array(w.pcm.length);
  for (let i = 0; i < out.length; i++) { const g = Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd()); out[i] = Math.max(-32768, Math.min(32767, Math.round(w.pcm[i] + g * sigma))); }
  writeWav(b, out, w.rate); console.log(JSON.stringify({ signalRms: Math.round(rms), noiseSigma: Math.round(sigma), snrDb: Number(c) }));
}

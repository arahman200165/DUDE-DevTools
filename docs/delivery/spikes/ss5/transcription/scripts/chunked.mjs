// Resumable chunked transcription driver (what an `ai.transcribe` job handler would do).
//   node chunked.mjs <audio> <model> <threads> <jobDir> [--chunk-sec 60] [--snap-silence] [--prompt-tail] [--stop-after-chunks N]
// A job is a directory of per-chunk results: chunk-<i>.json (whisper-cli -oj output) written only when a chunk finishes (the file is
// parsed before it is trusted, so a kill mid-write is the same as "chunk not done"). Re-running the same command resumes at the first
// missing chunk. The chunk plan is deterministic from the audio samples, so it is identical on resume.
//   fixed        : boundaries at multiples of --chunk-sec (a multiple of 30 s: whisper's own window)
//   --snap-silence: each boundary is moved to the quietest 300 ms window within +-4 s (own energy scan of the WAV; WAV input only)
//   --slice       : cut each chunk into its own WAV with the slicer and transcribe that file (timestamps shifted by the chunk start); without it the chunk is
//                   -ot/-d on the original file, and whisper then runs past -d by up to one 30 s window, so the merge TRIMS segments that start inside the next chunk
//   --prompt-tail : pass the last ~200 characters of the previous chunk as --prompt (restores a little of whisper's cross-window context)
import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { CLI, MODEL, readWav, writeWav } from './lib.mjs';

export function plan(audioPath, chunkSec, snap) {
  const w = readWav(audioPath), rate = w.rate, total = w.pcm.length / rate;
  const b = [0];
  for (let t = chunkSec; t < total - 1; t += chunkSec) {
    let at = t;
    if (snap) {
      const win = Math.round(0.3 * rate); let best = Infinity, bestAt = t;
      for (let s = t - 4; s <= t + 4 - 0.3; s += 0.05) {
        const i0 = Math.round(s * rate); let e = 0; for (let i = i0; i < i0 + win; i += 4) e += Math.abs(w.pcm[i]);
        if (e < best) { best = e; bestAt = s + 0.15; }
      }
      at = bestAt;
    }
    b.push(Math.round(at * 1000) / 1000);
  }
  b.push(total);
  return b.slice(0, -1).map((s, i) => ({ i, startMs: Math.round(s * 1000), durMs: Math.round((b[i + 1] - s) * 1000) }));
}

export function runChunk({ audio, model, threads, ch, base, prompt, slice }) {
  return new Promise((res) => {
    const args = slice ? ['-m', MODEL(model), '-f', slice, '-t', String(threads), '-oj', '-of', base, '-np'] : ['-m', MODEL(model), '-f', audio, '-t', String(threads), '-ot', String(ch.startMs), '-d', String(ch.durMs), '-oj', '-of', base, '-np'];
    if (prompt) args.push('--prompt', prompt);
    const p = spawn(CLI, args, { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
    process.send?.({ type: 'child', pid: p.pid });
    p.on('exit', (code) => res(code));
  });
}

export function readChunk(file) {
  try { const j = JSON.parse(readFileSync(file, 'utf8')); if (Array.isArray(j)) return j; return j.transcription.map((s) => ({ from: s.offsets.from, to: s.offsets.to, text: s.text })); } catch { return null; }
}

export async function runJob(opts) {
  const { audio, model, threads, jobDir, chunkSec = 60, snap = false, promptTail = false, stopAfter = Infinity, doSlice = false } = opts;
  const wav = doSlice ? readWav(audio) : null;
  mkdirSync(jobDir, { recursive: true });
  const chunks = plan(audio, chunkSec, snap);
  writeFileSync(join(jobDir, 'plan.json'), JSON.stringify(chunks));
  let ran = 0, skipped = 0, prev = null; const t0 = Date.now();
  for (const ch of chunks) {
    const f = join(jobDir, `chunk-${ch.i}.json`);
    let segs = existsSync(f) ? readChunk(f) : null;
    if (segs) { skipped++; prev = segs; continue; }
    if (ran >= stopAfter) break;
    const tail = promptTail && prev ? prev.map((s) => s.text.trim()).join(' ').slice(-200) : '';
    const tmp = join(jobDir, `chunk-${ch.i}.tmp`);
    let slicePath = null;
    if (doSlice) { slicePath = join(jobDir, `slice-${ch.i}.wav`); const a = Math.round((ch.startMs / 1000) * wav.rate); writeWav(slicePath, wav.pcm.slice(a, a + Math.round((ch.durMs / 1000) * wav.rate)), wav.rate); }
    const code = await runChunk({ audio, model, threads, ch, base: tmp, prompt: tail, slice: slicePath });
    if (code !== 0 || !existsSync(tmp + '.json')) throw new Error(`chunk ${ch.i} failed (exit ${code})`);
    // Convert to absolute-time segments, trim overrun (offset mode), publish atomically: the finished chunk file is the commit point.
    let raw = readChunk(tmp + '.json'); const last = ch.i === chunks.length - 1;
    if (doSlice) raw = raw.map((x) => ({ ...x, from: x.from + ch.startMs, to: x.to + ch.startMs }));
    else if (!last) raw = raw.filter((x) => x.from < ch.startMs + ch.durMs - 300);
    writeFileSync(tmp + '.pub', JSON.stringify(raw)); renameSync(tmp + '.pub', f);
    segs = raw; prev = segs; ran++;
    process.send?.({ type: 'progress', chunk: ch.i, of: chunks.length });
  }
  return { chunks: chunks.length, ran, skipped, ms: Date.now() - t0 };
}

export function merge(jobDir) {
  const chunks = JSON.parse(readFileSync(join(jobDir, 'plan.json'), 'utf8'));
  const out = [];
  for (const ch of chunks) { const s = readChunk(join(jobDir, `chunk-${ch.i}.json`)); if (!s) return null; out.push(...s); }
  return out;
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  const [audio, model, threads, jobDir, ...rest] = process.argv.slice(2);
  const get = (k, d) => { const i = rest.indexOf(k); return i < 0 ? d : rest[i + 1]; };
  const r = await runJob({ audio: resolve(audio), model, threads, jobDir: resolve(jobDir), chunkSec: Number(get('--chunk-sec', 60)), snap: rest.includes('--snap-silence'),
    promptTail: rest.includes('--prompt-tail'), doSlice: rest.includes('--slice'), stopAfter: rest.includes('--stop-after-chunks') ? Number(get('--stop-after-chunks')) : Infinity });
  const segs = merge(jobDir);
  if (segs) writeFileSync(join(jobDir, 'final.json'), JSON.stringify(segs));
  console.log(JSON.stringify({ ...r, complete: !!segs, segments: segs?.length ?? null }));
}

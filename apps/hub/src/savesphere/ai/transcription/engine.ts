import { mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { detectAudioFormat, FORMAT_DETECT_HEAD_BYTES } from './format-detect.js';
import { findRepetition } from './repetition-guard.js';
import { SidecarError } from './sidecar-runner.js';
import type { SidecarRunner, SidecarSegment } from './sidecar-runner.js';
import {
  TRANSCRIBE_CHUNK_SECONDS_USED, TRANSCRIBE_MAX_BYTES, TRANSCRIBE_MAX_SECONDS, TRANSCRIBE_NATIVE_WHOLE_FILE_MAX_SECONDS, transcribeChunkTimeoutMs,
} from './transcribe-constants.js';
import type { TranscriptionHostClass, TranscriptionModelName } from './transcribe-constants.js';
import { buildTranscript } from './transcript.js';
import type { CommittedChunk, TranscriptDocument } from './transcript.js';
import { OUTPUT_RATE, openWavSource, planChunks, sliceWavToFile, WavReadError } from './wav-slicer.js';
import type { ChunkPlanEntry, WavSource } from './wav-slicer.js';

/**
 * The transcription engine (32-SS5, Milestone 1030; PD-254, PD-256 as amended by spike 1003): one recording to one transcript document, chunk by chunk, resumable.
 *
 * - **Chunks.** A WAV is cut by the job's OWN slicing (`wav-slicer.ts`) into 5-minute 16 kHz mono files, one sidecar run each. A native non-WAV file (MP3, FLAC, Ogg Vorbis, AIFF) cannot be sliced (no decoder of ours), so each window is
 *   one run over the whole file with `-ot`/`-d` and the segments that start inside the NEXT window are trimmed (the spike's non-slice merge; whisper still runs past the end by up to a 30 s window); its first window also learns the
 *   duration from the sidecar's `processing ... N sec` line. Memory per run is bounded by the chunk for a WAV; a native file is decoded whole, so it is capped by duration per host class (`transcribe-constants.ts`).
 * - **Commit.** A chunk is committed by writing `chunk-<i>.tmp` and ATOMICALLY renaming it to `chunk-<i>.json` in the job directory, with ABSOLUTE segment offsets. A resumed job (same directory) skips every committed chunk; a file
 *   that does not parse is not a commit. The plan is `plan.json`, deterministic from the audio, written before chunk 0 is committed.
 * - **Guard.** After each chunk the repetition guard (`repetition-guard.ts`) flags looping segments; only that window is re-run from a fresh start (once per flagged segment, at most `MAX_RERUNS_PER_CHUNK` per chunk) and a segment
 *   still looping is kept with the `repetition-flagged` flag.
 * - **Failure.** `TranscribeFailure` carries a closed code: `needs-audio-extraction`, `too-large`, `sidecar-missing`, `timeout` (a chunk is retried ONCE here first), `cancelled`, `failed`. Cancel kills the whole process tree; the in-flight
 *   chunk is lost and every committed chunk is kept.
 * - **Real-time factor** is the wall time of the sidecar runs (and slicing) of THIS run over the audio they covered; resumed chunks are not counted.
 */
export type TranscribeFailureCode = 'needs-audio-extraction' | 'too-large' | 'sidecar-missing' | 'timeout' | 'cancelled' | 'failed';

export class TranscribeFailure extends Error {
  override readonly name = 'TranscribeFailure';
  constructor(readonly code: TranscribeFailureCode, readonly detail?: string) {
    super(`Transcription failed (${code}).`);
  }
}

export const MAX_RERUNS_PER_CHUNK = 3;
/** How far past a looping segment a re-run reaches (the text a loop swallows is in the next whisper window). */
export const RERUN_REACH_MS = 30_000;

export interface TranscribeRequest {
  sourcePath: string;
  sizeBytes: number;
  /** The job's staging directory; reuse it to resume. */
  jobDir: string;
  model: TranscriptionModelName;
  modelPath: string;
  signal?: AbortSignal;
  onProgress?: (progress: { chunk: number; chunks: number; audioMs: number; resumed: boolean }) => void;
}

export interface TranscribeStats {
  audioMs: number;
  chunks: number;
  chunksRan: number;
  chunksResumed: number;
  reruns: number;
  flaggedSegments: number;
  /** Sidecar wall time over the audio it covered this run; undefined when nothing ran (a fully resumed job). */
  rtf: number | undefined;
  wallMs: number;
  format: string;
}
export interface TranscribeResult { transcript: TranscriptDocument; stats: TranscribeStats }

export interface TranscriptionEngine {
  transcribe(request: TranscribeRequest): Promise<TranscribeResult>;
}

export interface TranscriptionEngineOptions {
  runner: SidecarRunner;
  hostClass: TranscriptionHostClass;
  threads?: number;
  now?: () => number;
  /** Specs: the chunk length in seconds (default 300) and the timeout of a chunk. */
  chunkSeconds?: number;
  chunkTimeoutMs?: (audioMs: number) => number;
  limits?: { maxSeconds?: number; maxBytes?: number };
}

interface PlanFile { version: 1; model: string; kind: 'wav' | 'native'; chunkSeconds: number; durationMs: number; chunks: Array<{ index: number; startMs: number; endMs: number }> }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

async function readCommitted(file: string): Promise<CommittedChunk | undefined> {
  let value: unknown;
  try { value = JSON.parse(await readFile(file, 'utf8')); } catch { return undefined; }
  if (!isRecord(value) || typeof value['index'] !== 'number' || typeof value['startMs'] !== 'number' || typeof value['endMs'] !== 'number' || !Array.isArray(value['segments'])) return undefined;
  for (const s of value['segments']) if (!isRecord(s) || typeof s['from'] !== 'number' || typeof s['to'] !== 'number' || typeof s['text'] !== 'string') return undefined;
  return value as unknown as CommittedChunk;
}

async function commit(jobDir: string, chunk: CommittedChunk): Promise<void> {
  const tmp = path.join(jobDir, `chunk-${chunk.index}.tmp`);
  await writeFile(tmp, JSON.stringify(chunk), 'utf8');
  await rename(tmp, path.join(jobDir, `chunk-${chunk.index}.json`));
}

async function readHead(file: string): Promise<Buffer> {
  const handle = await open(file, 'r');
  try {
    const buf = Buffer.alloc(FORMAT_DETECT_HEAD_BYTES);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead);
  } finally { await handle.close(); }
}

export function createTranscriptionEngine(options: TranscriptionEngineOptions): TranscriptionEngine {
  const now = options.now ?? Date.now;
  const chunkSeconds = options.chunkSeconds ?? TRANSCRIBE_CHUNK_SECONDS_USED;
  const timeoutFor = options.chunkTimeoutMs ?? transcribeChunkTimeoutMs;
  const threads = options.threads ?? 4;
  const maxSeconds = options.limits?.maxSeconds ?? TRANSCRIBE_MAX_SECONDS;
  const maxBytes = options.limits?.maxBytes ?? TRANSCRIBE_MAX_BYTES;
  let busy = false;

  async function transcribe(request: TranscribeRequest): Promise<TranscribeResult> {
    const started = now();
    const { signal } = request;
    const checkAbort = (): void => { if (signal?.aborted === true) throw new TranscribeFailure('cancelled'); };

    if (request.sizeBytes > maxBytes) throw new TranscribeFailure('too-large');
    const verdict = detectAudioFormat(await readHead(request.sourcePath));
    if (!verdict.ok) throw new TranscribeFailure('needs-audio-extraction', verdict.detected);
    await mkdir(request.jobDir, { recursive: true });

    let wav: WavSource | undefined;
    if (verdict.wav !== undefined) {
      try { wav = await openWavSource(request.sourcePath); } catch (error) {
        if (error instanceof WavReadError) throw new TranscribeFailure(error.code === 'empty' ? 'failed' : 'needs-audio-extraction', 'wav');
        throw error;
      }
      if (wav.durationMs > maxSeconds * 1000) throw new TranscribeFailure('too-large');
    }

    let ranAudioMs = 0;
    let ranWallMs = 0;
    let reruns = 0;
    let chunksRan = 0;
    let chunksResumed = 0;

    /** One sidecar run, with ONE retry of a timed-out chunk; every other failure maps to a closed code. */
    async function runSidecar(input: { inputPath: string; scratch: string; audioMs: number; offsetMs?: number; durationMs?: number; prepare?: () => Promise<void> }): Promise<{ segments: SidecarSegment[]; inputMs: number | undefined }> {
      for (let attempt = 1; ; attempt += 1) {
        checkAbort();
        try {
          // The runner removes its scratch directory after every attempt, so what lives in it (a slice) is made again for a retry.
          await input.prepare?.();
          const result = await options.runner.run({
            modelPath: request.modelPath, inputPath: input.inputPath, scratchDir: input.scratch, threads, timeoutMs: timeoutFor(input.audioMs),
            ...(input.offsetMs === undefined ? {} : { offsetMs: input.offsetMs }), ...(input.durationMs === undefined ? {} : { durationMs: input.durationMs }),
            ...(signal === undefined ? {} : { signal }),
          });
          ranWallMs += result.wallMs;
          return { segments: result.segments, inputMs: result.inputMs };
        } catch (error) {
          if (!(error instanceof SidecarError)) throw error;
          if (error.code === 'timeout' && attempt === 1) continue;
          if (error.code === 'timeout') throw new TranscribeFailure('timeout');
          if (error.code === 'cancelled') throw new TranscribeFailure('cancelled');
          if (error.code === 'sidecar-missing') throw new TranscribeFailure('sidecar-missing');
          if (error.code === 'unreadable-audio') throw new TranscribeFailure('needs-audio-extraction', 'sidecar-exit-11');
          throw new TranscribeFailure('failed', error.code);
        }
      }
    }

    /** Transcribes the window `[startMs, endMs)` of the WAV through a slice of its own; offsets are made absolute. */
    async function sliceRun(source: WavSource, startMs: number, endMs: number, tag: string): Promise<SidecarSegment[]> {
      const scratch = path.join(request.jobDir, `run-${tag}`);
      const slicePath = path.join(scratch, 'slice.wav');
      const startFrame = Math.round((startMs / 1000) * source.rate);
      const endFrame = Math.round((endMs / 1000) * source.rate);
      let slicedMs = 0;
      const out = await runSidecar({ inputPath: slicePath, scratch, audioMs: Math.round(((endFrame - startFrame) / source.rate) * 1000), prepare: async () => { await mkdir(scratch, { recursive: true }); slicedMs = (await sliceWavToFile(source, startFrame, endFrame, slicePath)).durationMs; } });
      ranAudioMs += slicedMs;
      return out.segments.map((s) => ({ from: s.from + startMs, to: s.to + startMs, text: s.text }));
    }

    /** The guard: re-run each flagged window once from a fresh start; what still loops keeps the flag. */
    async function guard(segments: SidecarSegment[], chunk: ChunkPlanEntry, source: WavSource | undefined): Promise<CommittedChunk['segments']> {
      let current: Array<SidecarSegment & { flag?: 'repetition-flagged' }> = segments;
      const tried = new Set<number>();
      for (let round = 0; round < MAX_RERUNS_PER_CHUNK; round += 1) {
        const flagged = findRepetition(current).find((f) => !tried.has(Math.round((current[f.index] as SidecarSegment).from)));
        if (flagged === undefined) break;
        const seg = current[flagged.index] as SidecarSegment;
        tried.add(Math.round(seg.from));
        const startMs = seg.from <= chunk.startMs ? chunk.startMs + 1_000 : Math.round(seg.from);
        const endMs = Math.min(chunk.endMs, Math.round(seg.to) + RERUN_REACH_MS);
        if (endMs - startMs < 2_000) continue;
        checkAbort();
        reruns += 1;
        let fresh: SidecarSegment[];
        if (source !== undefined) fresh = await sliceRun(source, startMs, endMs, `${chunk.index}-r${round}`);
        else {
          const scratch = path.join(request.jobDir, `run-${chunk.index}-r${round}`);
          const out = await runSidecar({ inputPath: request.sourcePath, scratch, audioMs: endMs - startMs, offsetMs: startMs, durationMs: endMs - startMs });
          ranAudioMs += endMs - startMs;
          fresh = out.segments.filter((s) => s.from < endMs - 300);
        }
        const stillBad = new Set(findRepetition(fresh).map((f) => f.index));
        const marked: Array<SidecarSegment & { flag?: 'repetition-flagged' }> = fresh.map((s, i) => (stillBad.has(i) ? { ...s, flag: 'repetition-flagged' as const } : s));
        for (const m of marked) if (m.flag !== undefined) tried.add(Math.round(m.from));
        current = [...current.filter((s) => s !== seg && (s.from < startMs || s.from >= endMs)), ...marked].sort((a, b) => a.from - b.from);
      }
      // Anything that still loops after its re-run (or hit the cap) is marked.
      const still = new Set(findRepetition(current).map((f) => f.index));
      return current.map((s, i) => (still.has(i) && s.flag === undefined ? { ...s, flag: 'repetition-flagged' as const } : s));
    }

    // ---- plan -------------------------------------------------------------------------------------------------------------------------------------------------
    const planPath = path.join(request.jobDir, 'plan.json');
    let plan: PlanFile | undefined;
    try {
      const raw = JSON.parse(await readFile(planPath, 'utf8')) as unknown;
      if (isRecord(raw) && raw['version'] === 1 && raw['model'] === request.model && raw['chunkSeconds'] === chunkSeconds && raw['kind'] === (wav === undefined ? 'native' : 'wav') && Array.isArray(raw['chunks'])) plan = raw as unknown as PlanFile;
    } catch { plan = undefined; }
    if (plan === undefined) {
      // A plan that does not match (another model or chunk length) leaves no usable chunk behind.
      for (const name of await readdir(request.jobDir).catch(() => [] as string[])) if (/^chunk-\d+\.(json|tmp)$/.test(name)) await rm(path.join(request.jobDir, name), { force: true });
    }
    if (plan === undefined && wav !== undefined) {
      const entries = planChunks(wav.frames, wav.rate, chunkSeconds);
      plan = { version: 1, model: request.model, kind: 'wav', chunkSeconds, durationMs: wav.durationMs, chunks: entries.map((c) => ({ index: c.index, startMs: c.startMs, endMs: c.endMs })) };
      await writeFile(`${planPath}.tmp`, JSON.stringify(plan), 'utf8');
      await rename(`${planPath}.tmp`, planPath);
    }

    const committed: CommittedChunk[] = [];
    let nativeFirst: SidecarSegment[] | undefined;
    let nativeDurationMs = plan?.durationMs ?? 0;

    // A native (non-WAV) file without a plan: run window 0 to learn the duration from the sidecar.
    if (plan === undefined) {
      const first = path.join(request.jobDir, 'run-0');
      const windowMs = chunkSeconds * 1000;
      const out = await runSidecar({ inputPath: request.sourcePath, scratch: first, audioMs: windowMs, offsetMs: 0, durationMs: windowMs });
      if (out.inputMs === undefined || out.inputMs <= 0) throw new TranscribeFailure('failed', 'duration-unknown');
      nativeDurationMs = out.inputMs;
      if (nativeDurationMs > maxSeconds * 1000 || nativeDurationMs > TRANSCRIBE_NATIVE_WHOLE_FILE_MAX_SECONDS[options.hostClass] * 1000) throw new TranscribeFailure('too-large');
      const entries = planChunks(nativeDurationMs, 1000, chunkSeconds, 0);
      plan = { version: 1, model: request.model, kind: 'native', chunkSeconds, durationMs: nativeDurationMs, chunks: entries.map((c) => ({ index: c.index, startMs: c.startMs, endMs: c.endMs })) };
      await writeFile(`${planPath}.tmp`, JSON.stringify(plan), 'utf8');
      await rename(`${planPath}.tmp`, planPath);
      ranAudioMs += Math.min(windowMs, nativeDurationMs);
      // A one-window file longer than the window asked for (it ends in a tail) is run again without a limit.
      nativeFirst = plan.chunks.length === 1 && nativeDurationMs > windowMs ? undefined : out.segments;
    }

    const chunks = plan.chunks;
    for (const entry of chunks) {
      checkAbort();
      const file = path.join(request.jobDir, `chunk-${entry.index}.json`);
      const done = await readCommitted(file);
      if (done !== undefined && done.index === entry.index) {
        committed.push(done);
        chunksResumed += 1;
        request.onProgress?.({ chunk: entry.index + 1, chunks: chunks.length, audioMs: entry.endMs - entry.startMs, resumed: true });
        continue;
      }
      const planned: ChunkPlanEntry = { index: entry.index, startFrame: 0, endFrame: 0, startMs: entry.startMs, endMs: entry.endMs };
      let raw: SidecarSegment[];
      if (wav !== undefined) {
        raw = await sliceRun(wav, entry.startMs, entry.endMs, String(entry.index));
      } else if (entry.index === 0 && nativeFirst !== undefined) {
        raw = nativeFirst;
        nativeFirst = undefined;
      } else {
        const scratch = path.join(request.jobDir, `run-${entry.index}`);
        const lastWindow = entry.index === chunks.length - 1;
        const out = await runSidecar({ inputPath: request.sourcePath, scratch, audioMs: entry.endMs - entry.startMs, offsetMs: entry.startMs, ...(lastWindow ? {} : { durationMs: entry.endMs - entry.startMs }) });
        ranAudioMs += entry.endMs - entry.startMs;
        raw = out.segments;
      }
      if (wav === undefined) {
        // A window runs past its end by up to one whisper window: what starts inside the next window belongs to it.
        const last = entry.index === chunks.length - 1;
        raw = raw.filter((s) => s.from >= entry.startMs - 300 && (last || s.from < entry.endMs - 300));
      }
      const segments = await guard(raw, planned, wav);
      const chunk: CommittedChunk = { index: entry.index, startMs: entry.startMs, endMs: entry.endMs, segments };
      checkAbort();
      await commit(request.jobDir, chunk);
      committed.push(chunk);
      chunksRan += 1;
      request.onProgress?.({ chunk: entry.index + 1, chunks: chunks.length, audioMs: entry.endMs - entry.startMs, resumed: false });
    }

    const transcript = buildTranscript({ model: request.model, durationMs: plan.durationMs, chunkSeconds, chunks: committed });
    const wallMs = now() - started;
    return {
      transcript,
      stats: {
        audioMs: plan.durationMs, chunks: chunks.length, chunksRan, chunksResumed, reruns, flaggedSegments: transcript.segments.filter((s) => s.flag !== undefined).length,
        rtf: ranAudioMs > 0 ? Math.round((ranWallMs / ranAudioMs) * 1000) / 1000 : undefined, wallMs, format: verdict.format,
      },
    };
  }

  return {
    async transcribe(request) {
      if (busy) throw new TranscribeFailure('failed', 'busy');
      busy = true;
      try { return await transcribe(request); } finally { busy = false; }
    },
  };
}

export { OUTPUT_RATE };

import { open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { FORMAT_DETECT_HEAD_BYTES, parseWavHeader } from './format-detect.js';
import type { WavFormatInfo } from './format-detect.js';
import { TRANSCRIBE_MIN_TAIL_SECONDS } from './transcribe-constants.js';

/**
 * The job's OWN WAV slicing (32-SS5, Milestone 1030; PD-254 as amended by spike 1003). A chunk is cut from the source WAV into its own file: 16 kHz, mono, 16-bit PCM, which is what whisper wants and what makes every chunk
 * independent (whisper's `--offset-t`/`--duration` runs past the end by a whole 30-second window and duplicates text: 11 chunks of 60 s gave WER 9.86 % against 3.00 % sliced).
 *
 * - **Bounded memory.** The source is read in blocks of at most `SLICE_BLOCK_FRAMES` frames and the output is written as it is produced, so a chunk of 5 minutes of 192 kHz 8-channel float32 never holds more than a block
 *   (a few MB) in memory, whatever the input.
 * - **Resampling** is area averaging (each output sample is the exact average of the input span it covers, channels averaged first): an anti-aliasing box filter, deterministic, with no dependency. A source already at 16 kHz mono is copied sample for sample.
 * - **Exact edges.** Chunk `i` covers source frames `[round(i * chunkSeconds * rate), round((i + 1) * chunkSeconds * rate))`; the last chunk ends at the last frame. A tail shorter than `TRANSCRIBE_MIN_TAIL_SECONDS` is merged into the chunk before it.
 */
export const SLICE_BLOCK_FRAMES = 32_768;
export const OUTPUT_RATE = 16_000;

export interface WavSource extends WavFormatInfo {
  path: string;
  frames: number;
  frameBytes: number;
  durationMs: number;
}

export class WavReadError extends Error {
  override readonly name = 'WavReadError';
  constructor(readonly code: 'not-wav' | 'unsupported' | 'empty') {
    super(`The WAV file cannot be read (${code}).`);
  }
}

/** Reads the header of a WAV file; `dataBytes` is clamped to what the file really holds (a streamed WAV declares 0 or 0xFFFFFFFF). */
export async function openWavSource(path: string): Promise<WavSource> {
  const handle = await open(path, 'r');
  try {
    const size = (await handle.stat()).size;
    const head = Buffer.alloc(Math.min(size, FORMAT_DETECT_HEAD_BYTES));
    await handle.read(head, 0, head.length, 0);
    if (head.length < 12 || head.toString('latin1', 0, 4) !== 'RIFF' || head.toString('latin1', 8, 12) !== 'WAVE') throw new WavReadError('not-wav');
    const parsed = parseWavHeader(head);
    if (!parsed.ok) throw new WavReadError('unsupported');
    const available = Math.max(0, size - parsed.wav.dataOffset);
    const declared = parsed.wav.dataBytes === 0 || parsed.wav.dataBytes > available ? available : parsed.wav.dataBytes;
    const frameBytes = (parsed.wav.bits / 8) * parsed.wav.channels;
    const frames = Math.floor(declared / frameBytes);
    if (frames === 0) throw new WavReadError('empty');
    return { ...parsed.wav, path, dataBytes: frames * frameBytes, frames, frameBytes, durationMs: Math.round((frames / parsed.wav.rate) * 1000) };
  } finally {
    await handle.close();
  }
}

export interface ChunkPlanEntry { index: number; startFrame: number; endFrame: number; startMs: number; endMs: number }

/** The deterministic chunk plan of a source: identical on every call, so a resumed job finds the same chunks. */
export function planChunks(frames: number, rate: number, chunkSeconds: number, minTailSeconds = TRANSCRIBE_MIN_TAIL_SECONDS): ChunkPlanEntry[] {
  const edge = (i: number): number => Math.round(i * chunkSeconds * rate);
  const bounds: number[] = [0];
  for (let i = 1; edge(i) < frames; i += 1) bounds.push(edge(i));
  // A tail shorter than the minimum joins the chunk before it.
  if (bounds.length > 1 && frames - (bounds[bounds.length - 1] as number) < minTailSeconds * rate) bounds.pop();
  bounds.push(frames);
  return bounds.slice(0, -1).map((start, index) => {
    const end = bounds[index + 1] as number;
    return { index, startFrame: start, endFrame: end, startMs: Math.round((start / rate) * 1000), endMs: Math.round((end / rate) * 1000) };
  });
}

function wavHeader(samples: number): Buffer {
  const bytes = samples * 2;
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'latin1'); h.writeUInt32LE(36 + bytes, 4); h.write('WAVEfmt ', 8, 'latin1'); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(OUTPUT_RATE, 24); h.writeUInt32LE(OUTPUT_RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36, 'latin1'); h.writeUInt32LE(bytes, 40);
  return h;
}

/** Decodes one frame of `block` at index `i` to a mono float in [-1, 1] (channels averaged). */
function monoAt(block: Buffer, i: number, src: WavSource): number {
  let sum = 0;
  const base = i * src.frameBytes;
  const step = src.bits / 8;
  for (let c = 0; c < src.channels; c += 1) {
    const at = base + c * step;
    if (src.kind === 'float') { const v = block.readFloatLE(at); sum += Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0; }
    else if (src.bits === 16) sum += block.readInt16LE(at) / 32768;
    else sum += ((block[at] as number) - 128) / 128;
  }
  return sum / src.channels;
}

export interface SliceResult { samples: number; durationMs: number }

/**
 * Writes source frames `[startFrame, endFrame)` as a 16 kHz mono 16-bit WAV at `outPath` (any existing file is replaced). Resolves with the output sample count.
 */
export async function sliceWavToFile(src: WavSource, startFrame: number, endFrame: number, outPath: string): Promise<SliceResult> {
  const from = Math.max(0, Math.min(src.frames, Math.round(startFrame)));
  const to = Math.max(from, Math.min(src.frames, Math.round(endFrame)));
  const ratio = src.rate / OUTPUT_RATE; // input frames per output sample
  const input = await open(src.path, 'r');
  let output: FileHandle | undefined;
  try {
    output = await open(outPath, 'w');
    await output.write(wavHeader(0), 0, 44, 0);
    let samples = 0;
    let acc = 0;
    let covered = 0; // input frames accumulated in the current output cell
    let cellEnd = ratio; // the input coordinate (relative to `from`) where the current output cell ends
    let outBuf = Buffer.alloc(SLICE_BLOCK_FRAMES * 2 + 8);
    let outLen = 0;
    let filePos = 44;
    const flush = async (): Promise<void> => {
      if (outLen === 0) return;
      await (output as FileHandle).write(outBuf, 0, outLen, filePos);
      filePos += outLen;
      outLen = 0;
    };
    const emit = async (value: number): Promise<void> => {
      const v = Math.max(-1, Math.min(1, value));
      outBuf.writeInt16LE(Math.round(v * 32767), outLen);
      outLen += 2;
      samples += 1;
      if (outLen + 2 > outBuf.length) await flush();
    };
    let index = 0; // frames consumed so far, relative to `from`
    const block = Buffer.alloc(SLICE_BLOCK_FRAMES * src.frameBytes);
    while (from + index < to) {
      const want = Math.min(SLICE_BLOCK_FRAMES, to - from - index);
      const read = await input.read(block, 0, want * src.frameBytes, src.dataOffset + (from + index) * src.frameBytes);
      const got = Math.floor(read.bytesRead / src.frameBytes);
      if (got === 0) break;
      for (let i = 0; i < got; i += 1) {
        const x = monoAt(block, i, src);
        if (ratio === 1) { await emit(x); continue; }
        // Spread this frame's [index+i, index+i+1) span over the output cells it overlaps.
        let a = index + i;
        const frameEnd = a + 1;
        while (a < frameEnd - 1e-9) {
          const b = Math.min(frameEnd, cellEnd);
          acc += x * (b - a);
          covered += b - a;
          a = b;
          if (a >= cellEnd - 1e-9) {
            await emit(acc / covered);
            acc = 0; covered = 0;
            cellEnd = (samples + 1) * ratio;
          }
        }
      }
      index += got;
    }
    // A partial last cell (more than a hundredth of a cell) is normalised by what it covers.
    if (ratio !== 1 && covered > ratio * 0.01) await emit(acc / covered);
    await flush();
    await output.write(wavHeader(samples), 0, 44, 0);
    outBuf = Buffer.alloc(0);
    return { samples, durationMs: Math.round((samples / OUTPUT_RATE) * 1000) };
  } finally {
    await input.close();
    await output?.close();
  }
}

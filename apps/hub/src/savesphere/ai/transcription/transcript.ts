/**
 * The transcript document and the merge of committed chunks (32-SS5, Milestone 1030; PD-256). A `transcript` derived artifact carries this JSON; Milestone 1030's second half turns the segments into `transcript` passages with a
 * start time. No speaker labels. Timestamps are absolute (milliseconds from the start of the recording), monotonic and never negative.
 */
export interface TranscriptSegment {
  startMs: number;
  endMs: number;
  text: string;
  /** Set on a segment the repetition guard could not recover. */
  flag?: 'repetition-flagged';
}

export interface TranscriptDocument {
  version: 1;
  language: 'en';
  /** The model name (`base.en`, `base.en-q5_1`, `small.en`). */
  model: string;
  durationMs: number;
  chunkSeconds: number;
  chunks: number;
  /** Document-level flags: `repetition-flagged` when any segment is. */
  flags: Array<'repetition-flagged'>;
  segments: TranscriptSegment[];
}

/** One committed chunk file: ABSOLUTE segment offsets (a chunk's relative offsets are shifted by its start when it is committed). */
export interface CommittedChunk { index: number; startMs: number; endMs: number; segments: Array<{ from: number; to: number; text: string; flag?: 'repetition-flagged' }> }

/** Non-speech annotations whisper writes (`[BLANK_AUDIO]`, `(music)`, `[Music]`, a lone musical note): dropped. */
const ANNOTATION = /^(?:\[[^\]]*\]|\([^)]*\)|[♪\s]+)$/u;

const clean = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** Merges chunks in order into the document's segments: cleaned text, annotations and empty segments dropped, an exact repeat of the previous segment that overlaps it dropped, timestamps made monotonic. */
export function mergeChunks(chunks: readonly CommittedChunk[], durationMs: number): TranscriptSegment[] {
  const out: TranscriptSegment[] = [];
  const ordered = [...chunks].sort((a, b) => a.index - b.index);
  for (const chunk of ordered) {
    for (const raw of chunk.segments) {
      const text = clean(raw.text);
      if (text === '' || ANNOTATION.test(text)) continue;
      const previous = out[out.length - 1];
      let start = Math.max(0, Math.round(raw.from));
      let end = Math.max(start, Math.round(raw.to));
      if (previous !== undefined) {
        if (previous.text === text && start < previous.endMs) continue;
        if (start < previous.startMs) start = previous.startMs;
        if (end < start) end = start;
      }
      if (durationMs > 0) { start = Math.min(start, durationMs); end = Math.min(Math.max(end, start), durationMs); }
      out.push({ startMs: start, endMs: end, text, ...(raw.flag === undefined ? {} : { flag: raw.flag }) });
    }
  }
  return out;
}

export function buildTranscript(input: { model: string; durationMs: number; chunkSeconds: number; chunks: readonly CommittedChunk[] }): TranscriptDocument {
  const segments = mergeChunks(input.chunks, input.durationMs);
  const flagged = segments.some((s) => s.flag === 'repetition-flagged');
  return { version: 1, language: 'en', model: input.model, durationMs: input.durationMs, chunkSeconds: input.chunkSeconds, chunks: input.chunks.length, flags: flagged ? ['repetition-flagged'] : [], segments };
}

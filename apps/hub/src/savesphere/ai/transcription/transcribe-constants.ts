import { TRANSCRIBE_CHUNK_SECONDS } from '@dude-devtools/savesphere-ai';

/**
 * The local transcription engine's constants (32-SS5, Milestone 1030; PD-254 and PD-256 as amended by spike 1003, [RESULTS](../../../../../../docs/delivery/spikes/ss5/transcription/RESULTS.md)).
 *
 * - **The sidecar** is the whisper.cpp CLI (release `b5907`, commit `5eaee0cc`, MIT) in the `dude-transcriber/` side folder beside the Hub executable (Windows: the official prebuilt CPU zip with every CPU backend DLL;
 *   Docker: a source build of the same commit on the glibc base). It needs no environment variable.
 * - **Models** are an opt-in, hash-pinned download (`transcribe-model-assets.ts`); the model name is part of the processor version.
 * - **Chunks** are 5 minutes, cut by the job's OWN slicing (`wav-slicer.ts`), never by whisper's `--offset-t`/`--duration` for a WAV (whisper then duplicates text across 30-second windows).
 */
export const WHISPER_BUILD = 'b5907';
export const WHISPER_COMMIT = '5eaee0cc9024eb9e9a99469199920c8b7f5cb9ec';
/** The side folder beside the executable (Windows), beside the bundle (Docker) or in `build/vendor` (a source Hub). */
export const TRANSCRIBER_DIR = 'dude-transcriber';
export const TRANSCRIBER_EXE_WINDOWS = 'whisper-cli.exe';
export const TRANSCRIBER_EXE_POSIX = 'whisper-cli';

export const TRANSCRIBE_MODEL_NAMES = ['base.en-q5_1', 'base.en', 'small.en'] as const;
export type TranscriptionModelName = (typeof TRANSCRIBE_MODEL_NAMES)[number];
export const isTranscriptionModelName = (value: unknown): value is TranscriptionModelName => typeof value === 'string' && (TRANSCRIBE_MODEL_NAMES as readonly string[]).includes(value);

export interface TranscriptionModelSpec {
  readonly name: TranscriptionModelName;
  /** The file name in `data/models/transcription`. */
  readonly file: string;
  readonly label: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly url: string;
  /** The spike's measured peak memory of one chunk run, MiB (small.en: working set on Windows; it was OOM-killed at 512 MB). */
  readonly peakMb: number;
  /** `small.en` needs about 940 MB: a native Hub only, refused in Docker and on a low-memory host. */
  readonly nativeOnly: boolean;
}

const MODEL_BASE = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1';

/** The pinned artifacts (RESULTS.md, "pinned artifacts"): commit-pinned `resolve` URLs and the SHA-256 of the bytes the spike downloaded and ran (each equals the Hugging Face LFS hash). A different byte is a refusal. */
export const TRANSCRIPTION_MODELS: Readonly<Record<TranscriptionModelName, TranscriptionModelSpec>> = {
  'base.en-q5_1': {
    name: 'base.en-q5_1', file: 'ggml-base.en-q5_1.bin', label: 'Small and fast (base.en, 5-bit)', bytes: 59_721_011, peakMb: 344, nativeOnly: false,
    sha256: '4baf70dd0d7c4247ba2b81fafd9c01005ac77c2f9ef064e00dcf195d0e2fdd2f', url: `${MODEL_BASE}/ggml-base.en-q5_1.bin`,
  },
  'base.en': {
    name: 'base.en', file: 'ggml-base.en.bin', label: 'Balanced (base.en)', bytes: 147_964_211, peakMb: 478, nativeOnly: false,
    sha256: 'a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002', url: `${MODEL_BASE}/ggml-base.en.bin`,
  },
  'small.en': {
    name: 'small.en', file: 'ggml-small.en.bin', label: 'Accurate (small.en, native Hub only)', bytes: 487_614_201, peakMb: 942, nativeOnly: true,
    sha256: 'c6138d6d58ecc8322097e0f987c32f1be8bb0a18532a3f88f734d1bbf9c41e5d', url: `${MODEL_BASE}/ggml-small.en.bin`,
  },
};

/** The default model: the 60 MB quantized one in Docker (the 512 MB class), `base.en` on a native Hub. */
export const defaultTranscriptionModel = (hostClass: TranscriptionHostClass): TranscriptionModelName => (hostClass === 'container' ? 'base.en-q5_1' : 'base.en');
export type TranscriptionHostClass = 'native' | 'container';

/** The processor name; its version is `<build>-<model>` (`b5907-base.en`, at most 32 characters). */
export const TRANSCRIBE_PROCESSOR_NAME = 'transcribe.whisper-cpp';
export const transcribeProcessorVersion = (model: TranscriptionModelName): string => `${WHISPER_BUILD}-${model}`;

/** 5 minutes, the job's own slicing (PD-254 amended by spike 1003; the broker package's constant, so there is one number). */
export const TRANSCRIBE_CHUNK_SECONDS_USED = TRANSCRIBE_CHUNK_SECONDS;
/** A final piece shorter than this is merged into the chunk before it (whisper does nothing useful with under a second or two). */
export const TRANSCRIBE_MIN_TAIL_SECONDS = 5;
/** PD-256 amended: 4 hours or 200 MB, whichever is smaller. */
export const TRANSCRIBE_MAX_SECONDS = 4 * 3600;
export const TRANSCRIBE_MAX_BYTES = 200 * 1024 * 1024;
/**
 * A native (non-WAV) file is decoded WHOLE by the sidecar on every window (there is no decoder of ours to slice it), at about 64 KB per second of audio on top of the model: so it is capped by duration where memory is
 * the limit. 3 hours on a native Hub, 30 minutes in a container (88 MB of headroom over `base.en` at 512 MB; the 5-minute WAV chunk is the bounded path and has no such cap).
 */
export const TRANSCRIBE_NATIVE_WHOLE_FILE_MAX_SECONDS: Readonly<Record<TranscriptionHostClass, number>> = { native: 3 * 3600, container: 30 * 60 };

/** Per-chunk wall-clock kill: a minute plus twice the chunk's audio (the slowest measured path, a CPU without AVX, is RTF 0.6). The per-chunk timeout is THE kill (PD-254), never a per-file one. */
export const transcribeChunkTimeoutMs = (audioMs: number): number => 60_000 + 2 * Math.max(0, audioMs);
/** The most of the sidecar's stderr kept (only for the one `processing ... N sec` line). */
export const TRANSCRIBE_STDERR_CAP_BYTES = 64 * 1024;
/** The most of whisper's JSON read back for one chunk. */
export const TRANSCRIBE_JSON_CAP_BYTES = 16 * 1024 * 1024;
/** Environment the sidecar may inherit; everything else is dropped. */
export const TRANSCRIBER_ENV_ALLOWLIST = ['SystemRoot', 'windir'] as const;

/** A segment this long with this few distinct words is a loop (spike 1003: "asterisk, asterisk, ..." for a 30 s window). */
export const REPETITION_LONG_SEGMENT_MS = 25_000;
export const REPETITION_FEW_DISTINCT_WORDS = 8;

import { AI_ERROR_CODES, BLOCK_MAX_CHARS, ORGANIZE_MAX_INPUT_TOKENS, TRANSCRIBE_CHUNK_SECONDS } from '@dude-devtools/savesphere-ai';
import type { AiErrorCode, AiTask } from '@dude-devtools/savesphere-ai';

/**
 * The AI pipeline's vocabulary (32-SS5, Milestone 1027; PD-254, PD-263). Pure: no database, no provider, no I/O.
 *
 * - **Job kinds** are the closed list of PD-254 and are in the queue's own `JOB_KINDS` (a spec keeps the two in step). Each belongs to ONE broker task (`AI_KIND_TASK`): the task's on/off switch in the owner's AI settings
 *   decides whether the kind is enqueued at all, and whether a queued job of it still runs.
 * - **Concurrency.** `ai.transcribe` runs alone (a whisper.cpp child is the memory-heavy one) and `ai.embed` runs one at a time by default (the 384 MB embed child class, PD-254 amended by spike 1002); every other kind runs two at once.
 *   The queue runner enforces these per-kind ceilings on top of its total.
 * - **Artifact kinds** are the `derived_artifacts.kind` values this pipeline writes: `embedding` (a POINTER only: the vector itself is Milestone 1028's separate `vectors.db`), `transcript`, `summary`, `proposal` and `thread`.
 *   `transcript` and `summary` TEXT also become derived passages (and so reach the replicas); the other three never do.
 */
export const AI_JOB_KINDS = ['ai.embed', 'ai.transcribe', 'ai.organize', 'ai.summarize', 'ai.recognize-cloud', 'ai.resurface-rank'] as const;
export type AiJobKind = (typeof AI_JOB_KINDS)[number];

export const isAiJobKind = (value: string): value is AiJobKind => (AI_JOB_KINDS as readonly string[]).includes(value);

/** The broker task each job kind is gated by (and counted against in the ledger). */
export const AI_KIND_TASK: Readonly<Record<AiJobKind, AiTask>> = {
  'ai.embed': 'embeddings',
  'ai.transcribe': 'transcription',
  'ai.organize': 'organization',
  'ai.summarize': 'summaries',
  'ai.recognize-cloud': 'cloud-recognition',
  'ai.resurface-rank': 'resurface-rank',
};

/** Jobs of a kind running at once (PD-254). */
export const AI_KIND_CONCURRENCY: Readonly<Record<AiJobKind, number>> = {
  'ai.embed': 1, 'ai.transcribe': 1, 'ai.organize': 2, 'ai.summarize': 2, 'ai.recognize-cloud': 2, 'ai.resurface-rank': 2,
};

/** One attempt's wall-clock limit as the queue sees it. A transcription job commits per 5-minute chunk and resumes, so its limit is long. */
export const AI_KIND_TIMEOUT_MS: Readonly<Record<AiJobKind, number>> = {
  'ai.embed': 5 * 60_000, 'ai.transcribe': 60 * 60_000, 'ai.organize': 3 * 60_000, 'ai.summarize': 3 * 60_000, 'ai.recognize-cloud': 3 * 60_000, 'ai.resurface-rank': 3 * 60_000,
};

/** A transient provider condition (`timeout`, `provider-error`, `circuit-open`) is retried with the queue's backoff; every other failure is final. */
export const AI_JOB_MAX_ATTEMPTS = 3;

/** The artifact kinds (`derived_artifacts.kind`, at most 32 characters). */
export const AI_ARTIFACT_KINDS = ['embedding', 'transcript', 'summary', 'proposal', 'thread'] as const;
export type AiArtifactKind = (typeof AI_ARTIFACT_KINDS)[number];

export const isAiArtifactKind = (value: string): value is AiArtifactKind => (AI_ARTIFACT_KINDS as readonly string[]).includes(value);

/** The kinds whose text is a derived passage (full-text searchable on the Hub, fed to the replicas). The other three are never passages. */
export const AI_PASSAGE_ARTIFACT_KINDS = ['transcript', 'summary'] as const satisfies readonly AiArtifactKind[];
export type AiPassageArtifactKind = (typeof AI_PASSAGE_ARTIFACT_KINDS)[number];

/** The artifact kinds that never reach a replica, the change feed, an export or a replica backup (PD-254); a spec proves it. */
export const AI_HUB_ONLY_ARTIFACT_KINDS = ['embedding', 'proposal', 'thread'] as const satisfies readonly AiArtifactKind[];

/** The artifact a job kind writes, or null for a kind whose result is another family's (`ai.recognize-cloud` records recognized text; `ai.resurface-rank` writes none). */
export const AI_KIND_ARTIFACT: Readonly<Record<AiJobKind, AiArtifactKind | null>> = {
  'ai.embed': 'embedding', 'ai.transcribe': 'transcript', 'ai.organize': 'proposal', 'ai.summarize': 'summary', 'ai.recognize-cloud': null, 'ai.resurface-rank': null,
};

/** The per-job input caps of PD-254 (the transcript chunk is 5 minutes after spike 1003), the broker's own constants, so there is one number. */
export const AI_INPUT_CAPS = { blockChars: BLOCK_MAX_CHARS, organizeTokens: ORGANIZE_MAX_INPUT_TOKENS, transcriptChunkSeconds: TRANSCRIBE_CHUNK_SECONDS } as const;

/** Every code a pipeline job can end with: the broker's closed codes plus the pipeline's own. */
export const AI_PIPELINE_CODES = [...AI_ERROR_CODES, 'engine-missing', 'not-found', 'malformed-job', 'model-not-installed', 'sidecar-missing', 'needs-audio-extraction', 'too-large', 'cancelled'] as const;
export type AiPipelineCode = (typeof AI_PIPELINE_CODES)[number];

export const isAiPipelineCode = (value: string): value is AiPipelineCode => (AI_PIPELINE_CODES as readonly string[]).includes(value);

/** The codes the pipeline owns (the rest are the broker's `AiErrorCode`s). Milestone 1030 added the four transcription codes. */
export const PIPELINE_OWN_CODES = ['engine-missing', 'not-found', 'malformed-job', 'model-not-installed', 'sidecar-missing', 'needs-audio-extraction', 'too-large', 'cancelled'] as const;
const MESSAGES: Readonly<Record<(typeof PIPELINE_OWN_CODES)[number], string>> = {
  'engine-missing': 'The engine for this AI task is not installed on this Hub yet.',
  'not-found': 'The item is gone.',
  'malformed-job': 'The job is not valid.',
  'model-not-installed': 'The model for this task is not installed on this Hub.',
  'sidecar-missing': 'The transcription program is not installed beside this Hub.',
  'needs-audio-extraction': 'The Hub cannot read this audio format. Convert it from the item page: your browser extracts the audio and sends it back as WAV.',
  'too-large': 'The recording is longer than 4 hours or larger than 200 MB.',
  cancelled: 'The transcription was cancelled.',
};

/** The fixed sentence of a pipeline code (the broker's codes use `AiError`'s). Never carries content. */
export const pipelineMessage = (code: (typeof PIPELINE_OWN_CODES)[number]): string => MESSAGES[code];
export const isPipelineOwnCode = (code: string): code is (typeof PIPELINE_OWN_CODES)[number] => (PIPELINE_OWN_CODES as readonly string[]).includes(code);

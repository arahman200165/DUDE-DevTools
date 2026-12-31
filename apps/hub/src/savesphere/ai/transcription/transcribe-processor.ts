import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { BlobStore } from '../../../blobs/blob-store.js';
import { AiJobFailure } from '../pipeline/failures.js';
import { buildProvenance } from '../pipeline/processor-registry.js';
import type { AiProcessor } from '../pipeline/processor-registry.js';
import { TranscribeFailure } from './engine.js';
import type { TranscribeStats, TranscriptionEngine } from './engine.js';
import { TRANSCRIBE_MAX_BYTES, TRANSCRIBE_PROCESSOR_NAME, WHISPER_BUILD, transcribeProcessorVersion } from './transcribe-constants.js';
import type { TranscriptionModelName } from './transcribe-constants.js';
import type { TranscriptionTracker } from './transcription-state.js';
import type { TranscriptDocument } from './transcript.js';

/**
 * The real `ai.transcribe` processor (32-SS5, Milestone 1030; PD-254, PD-256). It replaces the Milestone 1027 fail-closed stub once the sidecar is installed (`transcription-service.ts` registers it, and registers it again with
 * the new version when the owner picks another model).
 *
 * - **Identity.** Name `transcribe.whisper-cpp`, version `<whisper build>-<model>` (`b5907-base.en`): a different model is a new processor version, so the pipeline's lazy backfill re-transcribes and the old transcript stays
 *   until its replacement exists. Provenance: provider `local`, model `whisper.cpp <build> <model>`.
 * - **One job per recording.** The target is the attachment (hash = the blob's SHA-256). The blob is copied by stream into the job's staging directory (`<jobs>/<sha-prefix>-<model>/input.bin`, kept for a resume) and the engine
 *   works from the copy; chunk results are committed there by atomic rename, so a cancelled, timed-out or restarted job resumes at the first missing chunk. The directory is removed after the artifact is recorded.
 * - **Never an ineligible item.** A vault, trashed or missing item never reaches `run` (the pipeline's `eligibleItem` gate); the source reader refuses it with `not-found`. The task-enabled and pause flags are the pipeline's.
 * - **Closed failures** (all non-retryable, recorded as a failed artifact where deterministic): `model-not-installed`, `sidecar-missing`, `needs-audio-extraction`, `too-large`, `timeout` (after the engine's own one retry of the chunk),
 *   `cancelled`. Any other sidecar failure is an ordinary error the queue retries with its backoff.
 * - **Output.** A `transcript` derived artifact whose body is the `TranscriptDocument` JSON (`transcript.ts`) and, in the SAME transaction (`artifacts.record`, which drops the superseded transcript only after the new one exists), its
 *   `transcript` passages: the segments grouped by `groupTranscriptSegments` into passages of about 400 to 800 characters, each with its start and end second in the block ID, so full-text search finds the text on the Hub and the
 *   replica feed carries it (PD-254, PD-256). `onRecorded` then lets the service queue `ai.embed` for the item, so the new passages are embedded.
 */
export interface TranscribeProcessorDeps {
  engine: TranscriptionEngine;
  blobs: Pick<BlobStore, 'open'>;
  model: TranscriptionModelName;
  /** The verified model path, or undefined while the model is not installed. */
  modelPath: () => Promise<string | undefined>;
  sidecarPresent: () => boolean;
  /** The staging root (`<workers>/transcribe`). */
  jobsDir: string;
  tracker: TranscriptionTracker;
  /** Called once per finished transcript with counts only (the service writes `savesphere.transcription-completed`). */
  onCompleted?: (summary: { itemId: string; transcript: TranscriptDocument; stats: TranscribeStats }) => void;
  /** Called after a NEW transcript (and its passages) was recorded, never for an unchanged one: the service queues the item's embedding. */
  onRecorded?: (itemId: string) => void;
}

/** The passage inputs of a transcript: one per segment, the start rounded down and the end up to whole seconds. */
export const transcriptPassageInputs = (transcript: TranscriptDocument): Array<{ text: string; startSeconds: number; endSeconds: number }> =>
  transcript.segments.map((s) => ({ text: s.text, startSeconds: Math.floor(s.startMs / 1000), endSeconds: Math.ceil(s.endMs / 1000) }));

export const transcribeJobDirName = (sha256: string, model: TranscriptionModelName): string => `${sha256.slice(0, 32)}-${model}`;

/** Where a client-decoded WAV of a recording waits (Milestone 1091), keyed by the RECORDING's hash; the staging sweep removes one nobody ran. */
export const convertedAudioPath = (jobsDir: string, sha256: string): string => path.join(jobsDir, `converted-${sha256.slice(0, 32)}`, 'audio.wav');

export function createTranscribeProcessor(deps: TranscribeProcessorDeps): AiProcessor {
  const version = transcribeProcessorVersion(deps.model);
  return {
    kind: 'ai.transcribe', name: TRANSCRIBE_PROCESSOR_NAME, version,
    async run(job) {
      const { itemId, attachmentId } = job.target;
      if (attachmentId === undefined) throw new AiJobFailure('malformed-job');
      const attachment = job.source.attachment(itemId, attachmentId);
      if (attachment === undefined) return { outcome: 'skipped', reason: 'attachment-gone' };
      if (!deps.sidecarPresent()) throw new AiJobFailure('sidecar-missing');
      const modelPath = await deps.modelPath();
      if (modelPath === undefined) throw new AiJobFailure('model-not-installed');
      if (attachment.size > TRANSCRIBE_MAX_BYTES) throw new AiJobFailure('too-large');

      const jobDir = path.join(deps.jobsDir, transcribeJobDirName(attachment.sha256, deps.model));
      const tracked = deps.tracker.begin({ itemId, attachmentId }, job.signal);
      let rtf: number | undefined;
      try {
        await mkdir(jobDir, { recursive: true });
        // A WAV the owner's browser decoded from this recording stands in for a file the sidecar cannot read.
        const converted = convertedAudioPath(deps.jobsDir, attachment.sha256);
        const convertedSize = await stat(converted).then((s) => s.size, () => -1);
        const input = convertedSize >= 0 ? converted : path.join(jobDir, 'input.bin');
        const sizeBytes = convertedSize >= 0 ? convertedSize : attachment.size;
        if (convertedSize < 0 && await stat(input).then((s) => s.size, () => -1) !== attachment.size) {
          const part = `${input}.part`;
          await pipeline(await deps.blobs.open(attachment.sha256), createWriteStream(part));
          await rename(part, input);
        }
        const result = await deps.engine.transcribe({
          sourcePath: input, sizeBytes, jobDir, model: deps.model, modelPath, signal: tracked.signal,
          onProgress: (p) => { tracked.progress(p.chunk, p.chunks, p.audioMs); },
        });
        rtf = result.stats.rtf;
        const provenance = buildProvenance(job.processor, { provider: 'local', model: `whisper.cpp ${WHISPER_BUILD} ${deps.model}` }, job.now());
        const recorded = await job.artifacts.record({ target: job.target, kind: 'transcript', provenance, body: JSON.stringify(result.transcript), passages: transcriptPassageInputs(result.transcript) });
        await rm(jobDir, { recursive: true, force: true }).catch(() => undefined);
        await rm(path.dirname(converted), { recursive: true, force: true }).catch(() => undefined);
        if (recorded.state === 'gone') return { outcome: 'skipped', reason: 'item-unavailable' };
        const summary = `Transcribed ${Math.round(result.stats.audioMs / 1000)} s in ${result.transcript.segments.length} segments (${result.stats.chunksRan} chunks run, ${result.stats.chunksResumed} resumed${result.stats.reruns > 0 ? `, ${result.stats.reruns} re-run` : ''}).`;
        deps.onCompleted?.({ itemId, transcript: result.transcript, stats: result.stats });
        if (recorded.state === 'recorded') { try { deps.onRecorded?.(itemId); } catch { /* queueing the embedding never fails the transcript */ } }
        if (recorded.state === 'unchanged') return { outcome: 'unchanged', summary };
        return { outcome: 'recorded', artifactId: recorded.artifactId, summary };
      } catch (error) {
        if (error instanceof TranscribeFailure) {
          if (error.code === 'needs-audio-extraction' || error.code === 'too-large') await rm(jobDir, { recursive: true, force: true }).catch(() => undefined);
          if (error.code === 'needs-audio-extraction') throw new AiJobFailure('needs-audio-extraction');
          if (error.code === 'too-large') throw new AiJobFailure('too-large');
          if (error.code === 'sidecar-missing') throw new AiJobFailure('sidecar-missing');
          if (error.code === 'timeout') throw new AiJobFailure('timeout');
          if (error.code === 'cancelled') throw new AiJobFailure('cancelled');
          throw new Error('The transcription engine failed.');
        }
        throw error;
      } finally {
        tracked.end(rtf);
      }
    },
  };
}

/** Removes staging directories (a resume's chunks and the copied input) untouched for `maxAgeMs`: a job nobody resumed. Run at start. */
export async function sweepTranscribeStaging(jobsDir: string, maxAgeMs: number, now: number = Date.now()): Promise<number> {
  let removed = 0;
  for (const name of await readdir(jobsDir).catch(() => [] as string[])) {
    const full = path.join(jobsDir, name);
    const info = await stat(full).catch(() => undefined);
    if (info !== undefined && info.isDirectory() && now - info.mtimeMs > maxAgeMs) { await rm(full, { recursive: true, force: true }).catch(() => undefined); removed += 1; }
  }
  return removed;
}

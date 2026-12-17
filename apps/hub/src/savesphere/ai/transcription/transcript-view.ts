import type { Db } from '@dude-devtools/sqlite-store';
import type { BlobStore } from '../../../blobs/blob-store.js';
import { readBlobBytes } from '../../recognition/recognition-pages.js';
import { AI_ARTIFACT_BLOB_MAX_BYTES } from '../pipeline/artifacts.js';
import { lastErrorCode } from '../pipeline/failures.js';
import { isAiPipelineCode } from '../pipeline/job-kinds.js';
import type { AiPipelineCode } from '../pipeline/job-kinds.js';
import { eligibleItem, recordingsOf } from '../pipeline/source.js';
import type { TranscriptionTracker } from './transcription-state.js';
import type { TranscriptDocument, TranscriptSegment } from './transcript.js';

/**
 * What the item page shows about the recordings of an item (32-SS5, Milestone 1030; PD-256): per audio or video attachment, whether there is a transcript, a queued or running job (with its chunk progress), or a closed
 * failure code, and, when there is one, the timestamped segments of the stored `transcript` artifact. The owner reads their own transcript like a note body; it is never sent anywhere else. A vault, trashed or missing item has
 * no recordings here (`eligibleItem`).
 */
export type RecordingTranscriptState = 'none' | 'queued' | 'running' | 'done' | 'failed';

export interface RecordingTranscriptView {
  attachmentId: string;
  name: string;
  mediaType: string;
  size: number;
  state: RecordingTranscriptState;
  /** The closed failure code of a `failed` recording (the last job's, or a recorded deterministic failure's). */
  code: AiPipelineCode | null;
  progress: { chunk: number; chunks: number; audioSeconds: number; elapsedSeconds: number } | null;
  transcript: { model: string; durationMs: number; flags: Array<'repetition-flagged'>; segments: TranscriptSegment[] } | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The transcript document out of a stored artifact file (front matter, then the JSON body); null when it does not read as one. Total. */
export function parseTranscriptFile(file: string): TranscriptDocument | null {
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(file);
  if (match === null) return null;
  let value: unknown;
  try { value = JSON.parse(file.slice(match[0].length)); } catch { return null; }
  if (!isRecord(value) || value['version'] !== 1 || !Array.isArray(value['segments'])) return null;
  const segments: TranscriptSegment[] = [];
  for (const raw of value['segments']) {
    if (!isRecord(raw) || typeof raw['text'] !== 'string' || !Number.isFinite(raw['startMs']) || !Number.isFinite(raw['endMs'])) continue;
    const start = Math.max(0, Math.round(raw['startMs'] as number));
    segments.push({ startMs: start, endMs: Math.max(start, Math.round(raw['endMs'] as number)), text: raw['text'], ...(raw['flag'] === 'repetition-flagged' ? { flag: 'repetition-flagged' as const } : {}) });
  }
  const flags: Array<'repetition-flagged'> = Array.isArray(value['flags']) && value['flags'].includes('repetition-flagged') ? ['repetition-flagged'] : [];
  return {
    version: 1, language: 'en', model: typeof value['model'] === 'string' ? value['model'] : '', durationMs: Number.isFinite(value['durationMs']) ? Math.max(0, Math.round(value['durationMs'] as number)) : 0,
    chunkSeconds: Number.isFinite(value['chunkSeconds']) ? Number(value['chunkSeconds']) : 0, chunks: Number.isFinite(value['chunks']) ? Number(value['chunks']) : 0, flags, segments,
  };
}

export async function readItemTranscripts(deps: { db: Db; blobs: Pick<BlobStore, 'open'>; tracker: TranscriptionTracker; now: () => number }, itemId: string): Promise<RecordingTranscriptView[]> {
  const { db } = deps;
  if (!eligibleItem(db, itemId)) return [];
  const current = deps.tracker.current();
  const out: RecordingTranscriptView[] = [];
  for (const recording of recordingsOf(db, itemId)) {
    const base = { attachmentId: recording.id, name: recording.name, mediaType: recording.mediaType, size: recording.size };
    const artifacts = db.prepare("SELECT state, error, output_sha256 FROM derived_artifacts WHERE item_id = ? AND kind = 'transcript' AND source_sha256 = ? ORDER BY (state = 'ok') DESC, created_at DESC, rowid DESC")
      .all(itemId, recording.sha256) as unknown as Array<{ state: string; error: string | null; output_sha256: string | null }>;
    const ok = artifacts.find((a) => a.state === 'ok' && a.output_sha256 !== null);
    if (ok !== undefined) {
      const bytes = await readBlobBytes(deps.blobs, ok.output_sha256 as string, AI_ARTIFACT_BLOB_MAX_BYTES + 8192);
      const document = bytes === undefined ? null : parseTranscriptFile(bytes.toString('utf8'));
      if (document !== null) {
        out.push({ ...base, state: 'done', code: null, progress: null, transcript: { model: document.model, durationMs: document.durationMs, flags: document.flags, segments: document.segments } });
        continue;
      }
    }
    const job = db.prepare("SELECT state, last_error FROM jobs WHERE kind = 'ai.transcribe' AND json_extract(payload_json, '$.itemId') = ? AND json_extract(payload_json, '$.attachmentId') = ? AND json_extract(payload_json, '$.contentHash') = ? ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .get(itemId, recording.id, recording.sha256) as { state: string; last_error: string | null } | undefined;
    if (job?.state === 'running' || job?.state === 'queued') {
      const mine = current !== null && current.itemId === itemId && current.attachmentId === recording.id;
      const running = job.state === 'running' || mine;
      out.push({
        ...base, state: running ? 'running' : 'queued', code: null, transcript: null,
        progress: mine ? { chunk: current.chunk, chunks: current.chunks, audioSeconds: Math.round(current.audioMs / 1000), elapsedSeconds: Math.round((deps.now() - current.startedAt) / 1000) } : null,
      });
      continue;
    }
    const recorded = artifacts.find((a) => a.state === 'failed' && a.error !== null && isAiPipelineCode(a.error));
    const code = recorded !== undefined ? (recorded.error as AiPipelineCode) : job?.state === 'failed' || job?.state === 'dead' ? lastErrorCode(job.last_error) : null;
    if (code !== null) { out.push({ ...base, state: 'failed', code, progress: null, transcript: null }); continue; }
    out.push({ ...base, state: 'none', code: null, progress: null, transcript: null });
  }
  return out;
}

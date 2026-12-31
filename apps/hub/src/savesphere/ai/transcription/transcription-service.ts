import { createWriteStream } from 'node:fs';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { totalmem } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Db } from '@dude-devtools/sqlite-store';
import { auditEvent, commit, iso, SaveSphereError } from '../../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../../context.js';
import type { AiPipeline } from '../pipeline/pipeline.js';
import { recordingsOf } from '../pipeline/source.js';
import { convertedAudioPath, createTranscribeProcessor } from './transcribe-processor.js';
import { detectAudioFormat, FORMAT_DETECT_HEAD_BYTES } from './format-detect.js';
import type { TranscriptionEngine } from './engine.js';
import {
  TRANSCRIBE_CHUNK_SECONDS_USED, TRANSCRIBE_MAX_BYTES, TRANSCRIBE_MAX_SECONDS, TRANSCRIBE_MODEL_NAMES, TRANSCRIPTION_MODELS, defaultTranscriptionModel, isTranscriptionModelName,
  transcribeProcessorVersion, TRANSCRIBE_PROCESSOR_NAME,
} from './transcribe-constants.js';
import type { TranscriptionHostClass, TranscriptionModelName } from './transcribe-constants.js';
import type { TranscriptionModelAssets, ModelAssetErrorCode } from './transcribe-model-assets.js';
import type { TranscriptionTracker } from './transcription-state.js';
import type { BlobStore } from '../../../blobs/blob-store.js';
import { readItemTranscripts } from './transcript-view.js';
import type { RecordingTranscriptView } from './transcript-view.js';

/**
 * The transcription controller (32-SS5, Milestone 1030; PD-254, PD-256): the one place that knows whether `ai.transcribe` has a REAL processor, which model is chosen, the owner's model install and the owner's requests.
 *
 * - **Engine ready** means the sidecar executable is present and the CHOSEN model is installed and verified; only then is the real processor registered (replacing the Milestone 1027 stub, so until then the triggers and the backfill
 *   enqueue nothing and nobody sees a queue of failures). Choosing another model registers the processor again under the new version (`b5907-<model>`), and the pipeline's lazy backfill re-transcribes.
 * - **Model choice** (`savesphere.ai.transcription:model`, one `settings` row `ai.transcription` in `savesphere.db`, environment scope): `base.en-q5_1` (default in a container), `base.en` (default on a native Hub) or `small.en`
 *   ("accurate", native Hub only: refused with the closed code `model-refused` in a container and on a host with under 3 GiB of memory). A read is total: anything unknown reads as the host's default.
 * - **Install** is the owner's step-up action and the only code that reaches the network for a model (the one-shot named model hosts; the AI egress allowlist is not widened). It runs in the BACKGROUND; the status shows `downloading`.
 *   Audited once as `savesphere.transcription-model-set` (`action: installed`, the model name and the byte count).
 * - **Audit.** `savesphere.transcription-completed` per finished transcript with COUNTS ONLY (seconds, segments, chunks, re-runs); never text, a title or a path.
 */
export const TRANSCRIPTION_SETTINGS_ROW = 'ai.transcription';
/** `small.en` needs about 940 MB resident (spike 1003): refused below this much total memory. */
export const SMALL_MODEL_MIN_TOTAL_BYTES = 3 * 1024 * 1024 * 1024;
export const TRANSCRIPTION_NOTICE = 'Transcription runs on this Hub with a local program (whisper.cpp): no audio or text is sent to any provider. The model file is downloaded once, from the host you confirm, and checked against a pinned hash. The Hub reads WAV, AIFF, FLAC, MP3 and Ogg Vorbis audio; other audio, such as M4A or Opus, can be converted in your browser from the item page.';
export const TRANSCRIPTION_FORMATS = ['wav', 'aiff', 'flac', 'mp3', 'ogg-vorbis'] as const;

export type ModelRefusal = 'container' | 'low-memory';
export type TranscriptionModelState = 'not-installed' | 'downloading' | 'ready' | 'corrupt';

export interface TranscriptionModelView {
  name: TranscriptionModelName;
  label: string;
  bytes: number;
  state: TranscriptionModelState;
  lastError: ModelAssetErrorCode | null;
  /** Null when the model may be chosen on this host; a closed word when it may not. */
  refusal: ModelRefusal | null;
}

export interface TranscriptionStatusView {
  sidecar: 'present' | 'missing';
  /** `ready` when the real processor is registered. */
  engine: 'ready' | 'missing';
  hostClass: TranscriptionHostClass;
  models: TranscriptionModelView[];
  selectedModel: TranscriptionModelName;
  defaultModel: TranscriptionModelName;
  taskEnabled: boolean;
  queue: { queued: number; running: number; failed: number };
  current: { itemId: string; attachmentId: string; chunk: number; chunks: number; audioSeconds: number; elapsedSeconds: number } | null;
  rtf: { last: number | null; average: number | null; samples: number };
  limits: { maxSeconds: number; maxBytes: number; chunkSeconds: number; formats: readonly string[] };
  notice: string;
}

export type TranscribeRequestOutcome =
  | { state: 'queued'; queued: number; alreadyQueued: number }
  | { state: 'skipped'; reason: 'task-disabled' | 'not-eligible' | 'engine-missing' | 'no-recording' };

export class TranscriptionSettingsError extends Error {
  override readonly name = 'TranscriptionSettingsError';
  constructor(readonly code: 'unknown-model' | 'model-refused' | 'not-installed', readonly refusal?: ModelRefusal) {
    super(`The transcription setting was refused (${code}).`);
  }
}

export interface TranscriptionServiceDeps {
  ctx: SaveSphereContext;
  pipeline: Pick<AiPipeline, 'registerAiProcessor' | 'processors' | 'enqueueTarget' | 'enqueueItem' | 'status' | 'bindCancelRunning' | 'artifacts'>;
  engine: TranscriptionEngine;
  assets: TranscriptionModelAssets;
  tracker: TranscriptionTracker;
  blobs: Pick<BlobStore, 'open'>;
  jobsDir: string;
  hostClass: TranscriptionHostClass;
  /** Whether the sidecar executable is present (`locateTranscriber() !== undefined`), read on every call. */
  sidecarPresent: () => boolean;
  taskEnabled: () => boolean;
  /** Specs: the host's total memory. */
  totalMemoryBytes?: () => number;
}

export interface TranscriptionService {
  status(): Promise<TranscriptionStatusView>;
  /** Registers the real processor when the engine is ready. Returns whether it is. Safe to call any time. */
  refresh(): Promise<boolean>;
  selectedModel(): TranscriptionModelName;
  /** Chooses a model (refused models and unknown names throw `TranscriptionSettingsError`). Audited `savesphere.transcription-model-set` (`action: selected`). */
  setModel(model: unknown, actor: SaveSphereActor): Promise<TranscriptionStatusView>;
  /** Starts the install of a model in the background (or reports the one running / the file already there). */
  startInstall(model: unknown, actor: SaveSphereActor): Promise<TranscriptionStatusView>;
  /** The owner asks for a transcript of a recording of an item (all its recordings when no attachment is named). */
  requestTranscription(itemId: string, attachmentId: string | undefined, actor: SaveSphereActor): TranscribeRequestOutcome;
  /**
   * Keeps a completed owner upload (a WAV the client decoded from the recording) for the next transcription of that recording (Milestone 1091). The upload itself expires on its own.
   * `not-found`: no such recording, or no such completed upload of this owner.
   */
  stageAudio(itemId: string, attachmentId: string, uploadId: string, actor: SaveSphereActor): Promise<'staged' | 'not-found' | 'not-wav' | 'too-large'>;
  /** The item's recordings with their transcript state and, when done, the timestamped segments (Milestone 1030; the item page's Transcript panel). Empty for an ineligible item. */
  itemTranscripts(itemId: string): Promise<RecordingTranscriptView[]>;
  /** Kills a running transcription (the sidecar's whole process tree); committed chunks are kept. */
  cancelRunning(): boolean;
  whenIdle(): Promise<void>;
}

const readModelSetting = (db: Db): unknown => {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(TRANSCRIPTION_SETTINGS_ROW) as { value: string } | undefined;
  if (row === undefined) return undefined;
  try { const value: unknown = JSON.parse(row.value); return typeof value === 'object' && value !== null ? (value as Record<string, unknown>)['model'] : undefined; } catch { return undefined; }
};

export function createTranscriptionService(deps: TranscriptionServiceDeps): TranscriptionService {
  const { ctx, assets, tracker } = deps;
  const memory = deps.totalMemoryBytes ?? totalmem;
  let installation: Promise<void> | undefined;
  let registeredVersion: string | undefined;

  const refusalOf = (model: TranscriptionModelName): ModelRefusal | null => {
    if (!TRANSCRIPTION_MODELS[model].nativeOnly) return null;
    if (deps.hostClass === 'container') return 'container';
    return memory() < SMALL_MODEL_MIN_TOTAL_BYTES ? 'low-memory' : null;
  };

  function selectedModel(): TranscriptionModelName {
    const stored = readModelSetting(ctx.db);
    if (isTranscriptionModelName(stored) && refusalOf(stored) === null) return stored;
    return defaultTranscriptionModel(deps.hostClass);
  }

  async function refresh(): Promise<boolean> {
    if (!deps.sidecarPresent()) return false;
    const model = selectedModel();
    if ((await assets.status(model)).state !== 'ready') return false;
    const version = transcribeProcessorVersion(model);
    if (registeredVersion !== version) {
      deps.pipeline.registerAiProcessor(createTranscribeProcessor({
        onRecorded: (itemId) => { deps.pipeline.enqueueItem('ai.embed', itemId); },
        engine: deps.engine, blobs: deps.blobs, model, modelPath: () => assets.pathOf(model), sidecarPresent: deps.sidecarPresent, jobsDir: deps.jobsDir, tracker,
        onCompleted: ({ itemId, transcript, stats }) => {
          commit(ctx, () => {
            auditEvent(ctx, {
              event: 'savesphere.transcription-completed', actor: { kind: 'system' }, at: ctx.now(), dedupeKey: `transcription.completed:${itemId}:${ctx.newId()}`,
              detail: { model: transcript.model, seconds: Math.round(stats.audioMs / 1000), segments: transcript.segments.length, chunks: stats.chunks, reruns: stats.reruns, flagged: stats.flaggedSegments },
            });
          });
        },
      }));
      registeredVersion = version;
    }
    return true;
  }

  async function modelViews(): Promise<TranscriptionModelView[]> {
    return Promise.all(TRANSCRIBE_MODEL_NAMES.map(async (name) => {
      const status = await assets.status(name);
      const spec = TRANSCRIPTION_MODELS[name];
      return { name, label: spec.label, bytes: spec.bytes, state: status.state, lastError: status.lastError, refusal: refusalOf(name) };
    }));
  }

  async function status(): Promise<TranscriptionStatusView> {
    const models = await modelViews();
    const selected = selectedModel();
    const ready = deps.sidecarPresent() && models.find((m) => m.name === selected)?.state === 'ready';
    const kind = deps.pipeline.status().kinds.find((k) => k.kind === 'ai.transcribe');
    const current = tracker.current();
    return {
      sidecar: deps.sidecarPresent() ? 'present' : 'missing',
      engine: ready && registeredVersion === transcribeProcessorVersion(selected) ? 'ready' : 'missing',
      hostClass: deps.hostClass, models, selectedModel: selected, defaultModel: defaultTranscriptionModel(deps.hostClass), taskEnabled: deps.taskEnabled(),
      queue: { queued: kind?.queued ?? 0, running: kind?.running ?? 0, failed: kind?.failed ?? 0 },
      current: current === null ? null : { itemId: current.itemId, attachmentId: current.attachmentId, chunk: current.chunk, chunks: current.chunks, audioSeconds: Math.round(current.audioMs / 1000), elapsedSeconds: Math.round((ctx.now() - current.startedAt) / 1000) },
      rtf: tracker.rtf(),
      limits: { maxSeconds: TRANSCRIBE_MAX_SECONDS, maxBytes: TRANSCRIBE_MAX_BYTES, chunkSeconds: TRANSCRIBE_CHUNK_SECONDS_USED, formats: TRANSCRIPTION_FORMATS },
      notice: TRANSCRIPTION_NOTICE,
    };
  }

  async function setModel(model: unknown, actor: SaveSphereActor): Promise<TranscriptionStatusView> {
    if (!isTranscriptionModelName(model)) throw new TranscriptionSettingsError('unknown-model');
    const refusal = refusalOf(model);
    if (refusal !== null) throw new TranscriptionSettingsError('model-refused', refusal);
    const before = selectedModel();
    if (before !== model || readModelSetting(ctx.db) === undefined) {
      commit(ctx, () => {
        ctx.db.prepare('INSERT INTO settings(key, value, updated_at) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
          .run(TRANSCRIPTION_SETTINGS_ROW, JSON.stringify({ model }), iso(ctx.now()));
        auditEvent(ctx, { event: 'savesphere.transcription-model-set', actor, at: ctx.now(), dedupeKey: `transcription.model:${ctx.newId()}`, detail: { model, action: 'selected' } });
      });
    }
    await refresh();
    return status();
  }

  async function startInstall(model: unknown, actor: SaveSphereActor): Promise<TranscriptionStatusView> {
    if (!isTranscriptionModelName(model)) throw new TranscriptionSettingsError('unknown-model');
    const refusal = refusalOf(model);
    if (refusal !== null) throw new TranscriptionSettingsError('model-refused', refusal);
    const current = await assets.status(model);
    if (current.state === 'ready') { await refresh(); return status(); }
    if (installation === undefined && !assets.anyInstalling()) {
      installation = (async (): Promise<void> => {
        try {
          const done = await assets.install(model);
          commit(ctx, () => { auditEvent(ctx, { event: 'savesphere.transcription-model-set', actor, at: ctx.now(), dedupeKey: `transcription.model-install:${ctx.newId()}`, detail: { model, action: 'installed', bytes: done.totalBytes } }); });
          await refresh();
        } catch {
          // The closed code is in the model's status (`lastError`); nothing else is kept.
        } finally {
          installation = undefined;
        }
      })();
    }
    return status();
  }

  function requestTranscription(itemId: string, attachmentId: string | undefined, actor: SaveSphereActor): TranscribeRequestOutcome {
    void actor;
    const recordings = recordingsOf(ctx.db, itemId).filter((r) => attachmentId === undefined || r.id === attachmentId);
    if (recordings.length === 0) {
      const exists = ctx.db.prepare('SELECT 1 AS x FROM items WHERE id = ?').get(itemId) !== undefined;
      return { state: 'skipped', reason: exists ? 'no-recording' : 'not-eligible' };
    }
    const processor = deps.pipeline.processors.get('ai.transcribe');
    let queued = 0;
    let already = 0;
    for (const recording of recordings) {
      // A deterministic failure of this processor version (needs audio extraction, too large) is cleared so the owner's explicit request is run again.
      if (processor !== undefined && processor.stub !== true) {
        const failed = ctx.db.prepare("SELECT id FROM derived_artifacts WHERE item_id = ? AND source_sha256 = ? AND processor = ? AND processor_version = ? AND kind = 'transcript' AND state = 'failed'")
          .all(itemId, recording.sha256, processor.name, processor.version) as Array<{ id: string }>;
        for (const row of failed) deps.pipeline.artifacts.remove(row.id);
      }
      const outcome = deps.pipeline.enqueueTarget('ai.transcribe', { itemId, contentHash: recording.sha256, attachmentId: recording.id }, { priority: 0 });
      if (outcome.state === 'skipped') return { state: 'skipped', reason: outcome.reason === 'unknown-kind' ? 'engine-missing' : outcome.reason };
      if (outcome.created) queued += 1; else already += 1;
    }
    return { state: 'queued', queued, alreadyQueued: already };
  }

  async function stageAudio(itemId: string, attachmentId: string, uploadId: string, actor: SaveSphereActor): Promise<'staged' | 'not-found' | 'not-wav' | 'too-large'> {
    const recording = recordingsOf(ctx.db, itemId).find((r) => r.id === attachmentId);
    const upload = ctx.db.prepare("SELECT blob_sha256 AS sha256, declared_size AS size FROM uploads WHERE id = ? AND state = 'complete' AND principal_kind = ? AND principal_id = ?")
      .get(uploadId, actor.kind, actor.id ?? '') as { sha256: string; size: number } | undefined;
    if (recording === undefined || upload === undefined) return 'not-found';
    if (Number(upload.size) > TRANSCRIBE_MAX_BYTES) return 'too-large';
    const target = convertedAudioPath(deps.jobsDir, recording.sha256);
    await mkdir(path.dirname(target), { recursive: true });
    const part = `${target}.part`;
    await pipeline(await deps.blobs.open(upload.sha256), createWriteStream(part));
    const handle = await open(part, 'r');
    let verdict;
    try {
      const head = Buffer.alloc(FORMAT_DETECT_HEAD_BYTES);
      const { bytesRead } = await handle.read(head, 0, head.length, 0);
      verdict = detectAudioFormat(head.subarray(0, bytesRead));
    } finally {
      await handle.close();
    }
    if (!verdict.ok || !verdict.format.startsWith('wav-')) { await rm(part, { force: true }); return 'not-wav'; }
    await rename(part, target);
    return 'staged';
  }

  deps.pipeline.bindCancelRunning((kind) => (kind === 'ai.transcribe' ? tracker.cancelRunning() : false));

  return {
    status, refresh, selectedModel, setModel, startInstall, requestTranscription, stageAudio,
    itemTranscripts: (itemId) => readItemTranscripts({ db: ctx.db, blobs: deps.blobs, tracker, now: ctx.now }, itemId),
    cancelRunning: () => tracker.cancelRunning(),
    whenIdle: async () => { await installation; },
  };
}

export { TRANSCRIBE_PROCESSOR_NAME, SaveSphereError };

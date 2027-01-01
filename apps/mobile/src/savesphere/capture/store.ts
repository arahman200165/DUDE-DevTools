import { NEW_CAPTURE_QUEUE_STATUS, reduceCaptureQueue, type CaptureQueueStatus } from '@dude-devtools/savesphere/capture-queue';
import { CAPTURE_FILES_MAX, CAPTURE_REMARK_MAX_LENGTH, CAPTURE_URL_MAX_LENGTH } from '@dude-devtools/savesphere/limits';
import {
  CAPTURE_ENVELOPE_FILE, CAPTURE_FAILED_FILE, CAPTURE_FORMAT_VERSION, CAPTURE_PARTIAL_FILE, CAPTURE_PARTIAL_SWEEP_AGE_MS, CAPTURE_STATE_FILE, CAPTURE_UPLOAD_STATE_FILE, CAPTURE_WORK_MARKER, EMPTY_UPLOAD_STATE,
  captureKeyTime, isCaptureKey, isCaptureTextTooLarge, parseEnvelope, parseFailedMarker, parseQueueStatus, parseUploadState, safeFileName, serializeEnvelope, serializeFailedMarker, serializeQueueStatus,
  serializeUploadState, stagedRelPath,
  type AndroidCaptureChannel, type FailedMarker, type QueuedCaptureEnvelope, type QueuedFile, type UploadRecord, type UploadState,
} from './format';
import type { CaptureFs } from './fs';
import { WORK_DEVICE_SOURCE_ACCOUNT } from '@dude-devtools/persistence/settings/work-device';

/**
 * The capture queue as a store over the file layer (32-SS3, Milestone 902, PD-186). It reads and writes the format documented in `format.ts`, the SAME files the Kotlin share intake and the
 * Kotlin upload worker use, so it never opens a database and never waits on the SQLite serial gate. Every write of a small document is a temp file plus a rename (atomic: a reader sees the
 * old file or the whole new one); a capture is COMPLETE only when its `envelope.json` exists and its `.partial` marker does not; the directory is removed only by [remove] (after a 2xx
 * receipt) or [discard] (the owner's confirmed choice). No content, path or credential is ever logged or thrown in a message.
 */

export class CaptureQueueError extends Error {
  constructor(readonly code: 'empty' | 'too-large' | 'too-many-files' | 'file-unreadable' | 'invalid' | 'not-confirmed' | 'not-found', message: string) {
    super(message);
    this.name = 'CaptureQueueError';
  }
}

/** A complete, readable capture. `status` is the effective one: a `failed.json` (written by the worker or by us) makes it `failed` even when `state.json` says otherwise. */
export interface QueuedCapture {
  readonly key: string;
  readonly envelope: QueuedCaptureEnvelope;
  readonly status: CaptureQueueStatus;
  readonly failed: FailedMarker | null;
  readonly uploads: UploadState;
  /** When the key was assigned (epoch ms; a UUIDv7 carries it). */
  readonly createdAt: number;
  readonly totalBytes: number;
}
/** A directory whose `envelope.json` exists (and no `.partial`) but cannot be read: shown as failed, with Discard. */
export interface UnreadableCapture {
  readonly key: string;
  readonly reason: string;
  readonly createdAt: number;
}
export interface CaptureScan {
  /** Complete captures, oldest first. */
  readonly captures: readonly QueuedCapture[];
  readonly unreadable: readonly UnreadableCapture[];
  /** Keys of directories with a `.partial` marker or no envelope: a copy is running or died. Never uploaded, never counted. */
  readonly incomplete: readonly string[];
}

export interface CaptureFileDraft {
  /** A `file://` or `content://` URI the picker or camera returned. */
  readonly sourceUri: string;
  readonly name: string;
  readonly mime: string;
}
/** What the capture screen saves. At least one of `text`, `url` and a file is needed. */
export interface CaptureDraft {
  readonly title?: string;
  readonly text?: string;
  readonly url?: string;
  readonly remark?: string;
  readonly files?: readonly CaptureFileDraft[];
}

export interface SweepResult {
  /** Dead `.partial` directories that were removed. */
  readonly partialsRemoved: number;
  /** Leftover `*.tmp` files of interrupted atomic writes that were removed. */
  readonly temporaryRemoved: number;
}

export interface CaptureQueueStoreDeps {
  readonly fs: CaptureFs;
  readonly now: () => number;
  /** A new capture key (a UUIDv7). */
  readonly newKey: () => string;
  /** The whole-file SHA-256 of a freshly copied file, or null when it cannot be hashed here (too large). Natively streamed in production. */
  readonly hashFile?: (absolutePath: string, size: number) => Promise<string | null>;
  /** Age of a dead `.partial` directory before the sweep removes it. Default [CAPTURE_PARTIAL_SWEEP_AGE_MS]. */
  readonly partialSweepAgeMs?: number;
}

export interface CaptureQueueStore {
  /** Reads the whole queue. Never throws for a damaged capture (it lands in `unreadable` or `incomplete`). */
  scan(): Promise<CaptureScan>;
  get(key: string): Promise<QueuedCapture | null>;
  /** Saves a capture from the capture screen: staged copy, hashed, envelope written last. Acknowledged (resolved) only when the bytes are safe. */
  create(draft: CaptureDraft, channel?: AndroidCaptureChannel): Promise<QueuedCapture>;
  setStatus(key: string, status: CaptureQueueStatus): Promise<void>;
  recordUpload(key: string, relPath: string, record: UploadRecord): Promise<void>;
  dropUpload(key: string, relPath: string): Promise<void>;
  /** Writes `failed.json` and the failed status; the capture waits for Retry or Discard. */
  markFailed(key: string, marker: FailedMarker, status: CaptureQueueStatus): Promise<void>;
  /** The owner's Retry of a failed capture. */
  retry(key: string): Promise<QueuedCapture | null>;
  /** The owner's confirmed Discard: removes the capture and its files. `confirmed` must be exactly `true`. */
  discard(key: string, confirmed: boolean): Promise<void>;
  /** Removes the directory of a capture the Hub has acknowledged (any 2xx). */
  remove(key: string): Promise<void>;
  /** Startup sweep: dead `.partial` directories and leftover temporary files. */
  sweep(): Promise<SweepResult>;
  fileSize(key: string, relPath: string): Promise<number | null>;
  filePath(key: string, relPath: string): Promise<string>;
  /** Whether this phone is set as a Work device (captures made from now on are labelled work). */
  workDevice(): Promise<boolean>;
  setWorkDevice(on: boolean): Promise<void>;
}

const sumBytes = (files: readonly QueuedFile[]): number => files.reduce((total, file) => total + file.size, 0);

export function createCaptureQueueStore(deps: CaptureQueueStoreDeps): CaptureQueueStore {
  const { fs } = deps;
  const sweepAge = deps.partialSweepAgeMs ?? CAPTURE_PARTIAL_SWEEP_AGE_MS;
  /** Keys this process is still creating: the sweep must never touch them. */
  const creating = new Set<string>();
  const at = (key: string, file: string): string => `${key}/${file}`;

  async function writeAtomic(name: string, text: string): Promise<void> {
    const temp = `${name}.tmp`;
    await fs.writeText(temp, text);
    await fs.rename(temp, name);
  }

  async function read<T>(key: string, file: string, parse: (text: string) => { ok: true; value: T } | { ok: false; reason: string }): Promise<{ ok: true; value: T } | { ok: false; reason: string } | null> {
    const text = await fs.readText(at(key, file));
    return text === null ? null : parse(text);
  }

  async function load(key: string, names: readonly string[]): Promise<QueuedCapture | UnreadableCapture> {
    const createdAt = captureKeyTime(key) ?? 0;
    let envelope: QueuedCaptureEnvelope;
    try {
      const parsed = await read(key, CAPTURE_ENVELOPE_FILE, (text) => parseEnvelope(text, key));
      if (parsed === null || !parsed.ok) return { key, reason: parsed === null ? 'missing' : parsed.reason, createdAt };
      envelope = parsed.value;
    } catch {
      return { key, reason: 'unreadable', createdAt };
    }
    const optional = async <T>(file: string, parse: (text: string) => { ok: true; value: T } | { ok: false; reason: string }): Promise<T | null> => {
      if (!names.includes(file)) return null;
      try {
        const result = await read(key, file, parse);
        return result !== null && result.ok ? result.value : null;
      } catch {
        return null;
      }
    };
    const base = (await optional(CAPTURE_STATE_FILE, parseQueueStatus)) ?? NEW_CAPTURE_QUEUE_STATUS;
    const failed = await optional(CAPTURE_FAILED_FILE, parseFailedMarker);
    const uploads = (await optional(CAPTURE_UPLOAD_STATE_FILE, parseUploadState)) ?? EMPTY_UPLOAD_STATE;
    // A failure marker wins: the worker writes it without touching `state.json`, and only Retry removes it.
    const status: CaptureQueueStatus = failed === null ? base : { state: 'failed', attempts: base.attempts, nextAttemptAt: null, failure: failed.failure };
    return { key, envelope, status, failed, uploads, createdAt, totalBytes: sumBytes(envelope.files) };
  }

  const isCapture = (value: QueuedCapture | UnreadableCapture): value is QueuedCapture => 'envelope' in value;

  async function scan(): Promise<CaptureScan> {
    const keys = (await fs.list('')).filter(isCaptureKey).sort();
    const captures: QueuedCapture[] = [];
    const unreadable: UnreadableCapture[] = [];
    const incomplete: string[] = [];
    for (const key of keys) {
      let names: string[];
      try { names = await fs.list(key); } catch { continue; }
      if (names.includes(CAPTURE_PARTIAL_FILE) || !names.includes(CAPTURE_ENVELOPE_FILE)) {
        if (!creating.has(key)) incomplete.push(key);
        continue;
      }
      const loaded = await load(key, names);
      if (isCapture(loaded)) captures.push(loaded);
      else unreadable.push(loaded);
    }
    return { captures, unreadable, incomplete };
  }

  async function get(key: string): Promise<QueuedCapture | null> {
    if (!isCaptureKey(key)) return null;
    const names = await fs.list(key);
    if (names.includes(CAPTURE_PARTIAL_FILE) || !names.includes(CAPTURE_ENVELOPE_FILE)) return null;
    const loaded = await load(key, names);
    return isCapture(loaded) ? loaded : null;
  }

  async function create(draft: CaptureDraft, channel: AndroidCaptureChannel = 'quick'): Promise<QueuedCapture> {
    const text = draft.text !== undefined && draft.text.trim() !== '' ? draft.text : undefined;
    const url = draft.url?.trim() === '' ? undefined : draft.url?.trim();
    const title = draft.title?.trim() === '' ? undefined : draft.title?.trim();
    const remark = draft.remark?.trim() === '' ? undefined : draft.remark?.trim();
    const sources = draft.files ?? [];
    if (text === undefined && url === undefined && sources.length === 0) throw new CaptureQueueError('empty', 'There is nothing to capture.');
    if (isCaptureTextTooLarge(text)) throw new CaptureQueueError('too-large', 'The text is over 256 KiB.');
    if (sources.length > CAPTURE_FILES_MAX) throw new CaptureQueueError('too-many-files', 'Too many files in one capture.');
    if ((url !== undefined && url.length > CAPTURE_URL_MAX_LENGTH) || (title !== undefined && title.length > 300) || (remark !== undefined && remark.length > CAPTURE_REMARK_MAX_LENGTH)) throw new CaptureQueueError('invalid', 'A field is too long.');

    const key = deps.newKey();
    if (!isCaptureKey(key)) throw new CaptureQueueError('invalid', 'The capture key is not valid.');
    creating.add(key);
    try {
      // Marker first: until the envelope is renamed into place the directory is a partial copy (and a crash leaves one for the sweep).
      await fs.writeText(at(key, CAPTURE_PARTIAL_FILE), '');
      const files: QueuedFile[] = [];
      try {
        for (const [index, source] of sources.entries()) {
          const relPath = stagedRelPath(index, source.name);
          const size = await fs.copyIn(source.sourceUri, at(key, relPath));
          const sha256 = deps.hashFile === undefined ? null : await deps.hashFile(await fs.absolutePath(at(key, relPath)), size);
          files.push({ name: safeFileName(source.name), mime: source.mime === '' ? 'application/octet-stream' : source.mime, size, sha256, relPath });
        }
      } catch {
        await fs.removeDirectory(key).catch(() => undefined);
        throw new CaptureQueueError('file-unreadable', 'A file could not be copied.');
      }
      const account = (await fs.exists(CAPTURE_WORK_MARKER)) ? { account: WORK_DEVICE_SOURCE_ACCOUNT as typeof WORK_DEVICE_SOURCE_ACCOUNT } : {};
      const envelope: QueuedCaptureEnvelope = {
        ...account, version: CAPTURE_FORMAT_VERSION, idempotencyKey: key, channel, clientAt: new Date(deps.now()).toISOString(),
        ...(title === undefined ? {} : { title }), ...(text === undefined ? {} : { text }), ...(url === undefined ? {} : { url }), ...(remark === undefined ? {} : { remark }), files,
      };
      await writeAtomic(at(key, CAPTURE_ENVELOPE_FILE), serializeEnvelope(envelope));
      await fs.remove(at(key, CAPTURE_PARTIAL_FILE));
    } catch (error) {
      if (!(error instanceof CaptureQueueError)) await fs.removeDirectory(key).catch(() => undefined);
      throw error instanceof CaptureQueueError ? error : new CaptureQueueError('file-unreadable', 'The capture could not be saved.');
    } finally {
      creating.delete(key);
    }
    const saved = await get(key);
    if (saved === null) throw new CaptureQueueError('file-unreadable', 'The capture could not be saved.');
    return saved;
  }

  async function sweep(): Promise<SweepResult> {
    let partialsRemoved = 0;
    let temporaryRemoved = 0;
    const now = deps.now();
    for (const key of (await fs.list('')).filter(isCaptureKey)) {
      if (creating.has(key)) continue;
      let names: string[];
      try { names = await fs.list(key); } catch { continue; }
      const complete = names.includes(CAPTURE_ENVELOPE_FILE) && !names.includes(CAPTURE_PARTIAL_FILE);
      if (!complete) {
        // A dead copy: old enough that no share activity can still be filling it.
        const time = captureKeyTime(key);
        if (time !== null && now - time >= sweepAge) {
          try { await fs.removeDirectory(key); partialsRemoved += 1; } catch { /* the next start tries again */ }
        }
        continue;
      }
      for (const name of names.filter((entry) => entry.endsWith('.tmp'))) {
        try { await fs.remove(at(key, name)); temporaryRemoved += 1; } catch { /* the next start tries again */ }
      }
    }
    return { partialsRemoved, temporaryRemoved };
  }

  return {
    scan,
    get,
    create,
    workDevice: () => fs.exists(CAPTURE_WORK_MARKER),
    setWorkDevice: (on) => (on ? fs.writeText(CAPTURE_WORK_MARKER, '') : fs.remove(CAPTURE_WORK_MARKER)),
    setStatus: (key, status) => writeAtomic(at(key, CAPTURE_STATE_FILE), serializeQueueStatus(status)),
    async recordUpload(key, relPath, record) {
      const state = await readUploadState(key);
      await writeAtomic(at(key, CAPTURE_UPLOAD_STATE_FILE), serializeUploadState({ ...state, uploads: { ...state.uploads, [relPath]: record } }));
    },
    async dropUpload(key, relPath) {
      const state = await readUploadState(key);
      if (!(relPath in state.uploads)) return;
      const { [relPath]: _dropped, ...rest } = state.uploads;
      await writeAtomic(at(key, CAPTURE_UPLOAD_STATE_FILE), serializeUploadState({ ...state, uploads: rest }));
    },
    async markFailed(key, marker, status) {
      await writeAtomic(at(key, CAPTURE_FAILED_FILE), serializeFailedMarker(marker));
      await writeAtomic(at(key, CAPTURE_STATE_FILE), serializeQueueStatus(status));
    },
    async retry(key) {
      const capture = await get(key);
      if (capture === null) return null;
      if (capture.status.state !== 'failed') return capture;
      const next = reduceCaptureQueue(capture.status, { type: 'retry' }) ?? NEW_CAPTURE_QUEUE_STATUS;
      await fs.remove(at(key, CAPTURE_FAILED_FILE));
      await writeAtomic(at(key, CAPTURE_STATE_FILE), serializeQueueStatus(next));
      return get(key);
    },
    async discard(key, confirmed) {
      if (confirmed !== true) throw new CaptureQueueError('not-confirmed', 'Discarding a capture needs an explicit confirmation.');
      if (!isCaptureKey(key)) throw new CaptureQueueError('not-found', 'That capture does not exist.');
      await fs.removeDirectory(key);
    },
    async remove(key) {
      if (!isCaptureKey(key)) return;
      await fs.removeDirectory(key);
    },
    sweep,
    fileSize: (key, relPath) => fs.size(at(key, relPath)),
    filePath: (key, relPath) => fs.absolutePath(at(key, relPath)),
  };

  async function readUploadState(key: string): Promise<UploadState> {
    try {
      const result = await read(key, CAPTURE_UPLOAD_STATE_FILE, parseUploadState);
      return result !== null && result.ok ? result.value : EMPTY_UPLOAD_STATE;
    } catch {
      return EMPTY_UPLOAD_STATE;
    }
  }
}

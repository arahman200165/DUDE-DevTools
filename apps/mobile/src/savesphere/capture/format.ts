import type { SaveSphereCaptureEnvelope } from '@dude-devtools/contracts/hub';
import { WORK_DEVICE_SOURCE_ACCOUNT } from '@dude-devtools/persistence/settings/work-device';
import type { CaptureChannel } from '@dude-devtools/savesphere/capture';
import { CAPTURE_QUEUE_FAILURES, type CaptureQueueFailure, type CaptureQueueState, type CaptureQueueStatus } from '@dude-devtools/savesphere/capture-queue';
import { isUuidV7, uuidv7Timestamp } from '@dude-devtools/savesphere/ids';
import { CAPTURE_FILES_MAX, CAPTURE_REMARK_MAX_LENGTH, CAPTURE_TEXT_MAX_BYTES, CAPTURE_URL_MAX_LENGTH } from '@dude-devtools/savesphere/limits';
import { utf8ByteLength } from '@dude-devtools/savesphere/text-bytes';

/**
 * The on-disk format of the Android SaveSphere capture queue (32-SS3, Milestone 902, PD-184, PD-186). It is a CONTRACT between three writers and readers that never share a process
 * or a lock: this JavaScript, the Kotlin share intake (`dude-devtools-savesphere-capture`) and the Kotlin upload worker (`dude-devtools-hub`, Milestone 903). Pure: no file access lives here.
 *
 *     filesDir/savesphere-capture/<key>/            <key> is the capture's idempotency key, a UUIDv7, assigned at intake and kept across every retry
 *       .partial                                    EMPTY marker, written first; the capture is INCOMPLETE while it exists (a copy is running or died)
 *       files/<NNN>-<safe name>                     the staged copies of the shared or picked files (NNN is the three-digit index)
 *       envelope.json                               written LAST (temp file, fsync, atomic rename); with no `.partial` next to it the capture is COMPLETE
 *       state.json                                  JS only: the PD-164 status (`locally-saved`, `pending-upload`, `failed`, attempts, next attempt); absent means a new capture
 *       upload-state.json                           whoever uploads: per file `{ uploadId, done, blobRef? }`, so a kill resumes the SAME session and sends only missing chunks
 *       failed.json                                 a refusal repeating cannot fix (a 4xx other than 401 and 403): `{ failure, status?, at }`; the owner Retries or Discards
 *       *.tmp                                       an interrupted atomic write; always safe to delete
 *
 * `saved to Hub` is not a state on disk: the directory is deleted only after a 2xx receipt (the first answer or a replay with `duplicate: true`).
 */
export const CAPTURE_DIRECTORY = 'savesphere-capture';
export const CAPTURE_PARTIAL_FILE = '.partial';
export const CAPTURE_ENVELOPE_FILE = 'envelope.json';
export const CAPTURE_STATE_FILE = 'state.json';
export const CAPTURE_UPLOAD_STATE_FILE = 'upload-state.json';
export const CAPTURE_FAILED_FILE = 'failed.json';
export const CAPTURE_FILES_DIRECTORY = 'files';
/**
 * The Work device switch (PD-193, PD-290): an empty file at the queue root, present while the switch is on. It lives here, not in the per-environment settings table, because it describes the phone and the Kotlin
 * share intake (which runs without JavaScript) reads it. Every capture made while it exists is labelled with the `work` source account.
 */
export const CAPTURE_WORK_MARKER = 'work-device';
export const CAPTURE_FORMAT_VERSION = 1;

/** The channels this app produces: the share path and the in-app capture screen (and the widget and tile, which open it). */
export const ANDROID_CAPTURE_CHANNELS = ['share-android', 'quick'] as const satisfies readonly CaptureChannel[];
export type AndroidCaptureChannel = (typeof ANDROID_CAPTURE_CHANNELS)[number];

/** An orphan `.partial` directory older than this is a dead copy and is swept at startup (the Milestone 902 choice; a share activity copies in seconds, a slow cloud provider in minutes). */
export const CAPTURE_PARTIAL_SWEEP_AGE_MS = 60 * 60 * 1000;
/** A file name keeps at most this many characters (the index prefix is added to it). */
export const CAPTURE_FILE_NAME_MAX = 120;

export const isCaptureKey = isUuidV7;
/** When a key was assigned (epoch ms), or null when it is not a capture key. */
export const captureKeyTime = uuidv7Timestamp;

/** One staged file of a capture. `sha256` is the whole-file hash when the copy computed one (the Kotlin intake always does; a picked file larger than 32 MiB has none). */
export interface QueuedFile {
  readonly name: string;
  readonly mime: string;
  readonly size: number;
  readonly sha256: string | null;
  /** Relative to the capture directory: `files/<NNN>-<safe name>`. */
  readonly relPath: string;
}

/** A file the intake could not copy (kept so the screen can say so); never uploaded, never a reason to fail the capture. */
export interface CopyFailure { readonly name: string; readonly reason: string }

/**
 * `envelope.json`: the `CaptureEnvelope` of `@dude-devtools/savesphere` with its `files` replaced by the staged files (upload ids exist only after the upload). The idempotency key is the directory
 * name; it is repeated here and must equal it. `clientAt` is when the capture was made. The device id is NOT stored: the poster adds it from the enrollment.
 */
export interface QueuedCaptureEnvelope {
  readonly version: typeof CAPTURE_FORMAT_VERSION;
  readonly idempotencyKey: string;
  readonly channel: AndroidCaptureChannel;
  readonly clientAt: string;
  readonly title?: string;
  readonly text?: string;
  readonly url?: string;
  readonly remark?: string;
  readonly files: readonly QueuedFile[];
  readonly failures?: readonly CopyFailure[];
  /** Set to `work` when the capture was made on a Work device; becomes `source.account` on the wire. */
  readonly account?: typeof WORK_DEVICE_SOURCE_ACCOUNT;
}

export interface UploadRecord {
  readonly uploadId: string;
  readonly done: boolean;
  readonly blobRef?: string;
}
export interface UploadState {
  readonly version: typeof CAPTURE_FORMAT_VERSION;
  /** Keyed by the file's `relPath`. */
  readonly uploads: Readonly<Record<string, UploadRecord>>;
}
export const EMPTY_UPLOAD_STATE: UploadState = { version: CAPTURE_FORMAT_VERSION, uploads: {} };

export interface FailedMarker {
  readonly failure: CaptureQueueFailure;
  /** The HTTP status the Hub refused with, when it did. */
  readonly status?: number;
  /** A closed code of the cause (`staged-file-missing`, `refused`, ...); never a message and never content. */
  readonly code?: string;
  readonly at: number;
}

export type ParseResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };
const ok = <T>(value: T): ParseResult<T> => ({ ok: true, value });
const bad = <T>(reason: string): ParseResult<T> => ({ ok: false, reason });

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const SHA256 = /^[0-9a-f]{64}$/;
const STAGED_PATH = /^files\/[0-9]{3}-[^/\\\u0000-\u001f]{1,200}$/;
const UPLOAD_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MIME = /^[\w.+-]+\/[\w.+*-]+(;.*)?$/;
const FILE_CONTROL = /[\\/:*?"<>|\u0000-\u001f]/g;

/** A display name is untrusted input: no separators or control characters, no leading dots or spaces, a length cap. The same rules as the Kotlin intake. */
export function safeFileName(raw: string): string {
  const cleaned = raw.replace(FILE_CONTROL, '_').replace(/^[. ]+/, '').trim();
  return (cleaned.length === 0 ? 'shared-file' : cleaned).slice(0, CAPTURE_FILE_NAME_MAX);
}
/** `files/<NNN>-<safe name>` for the file at `index`. */
export const stagedRelPath = (index: number, name: string): string => `files/${String(index).padStart(3, '0')}-${safeFileName(name)}`;
export const isStagedRelPath = (value: unknown): value is string => typeof value === 'string' && STAGED_PATH.test(value);

function optionalString(record: Record<string, unknown>, field: string, max: number): ParseResult<string | undefined> {
  const value = record[field];
  if (value === undefined || value === null) return ok(undefined);
  if (typeof value !== 'string') return bad(`${field}-type`);
  if (value.length > max) return bad(`${field}-too-long`);
  return ok(value === '' ? undefined : value);
}

function parseFile(raw: unknown): ParseResult<QueuedFile> {
  if (!isRecord(raw)) return bad('file-shape');
  const { name, mime, size, sha256, relPath } = raw;
  if (typeof name !== 'string' || name.length === 0 || name.length > 512) return bad('file-name');
  if (typeof mime !== 'string' || mime.length > 255 || !MIME.test(mime)) return bad('file-mime');
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) return bad('file-size');
  if (sha256 !== undefined && sha256 !== null && (typeof sha256 !== 'string' || !SHA256.test(sha256))) return bad('file-sha256');
  if (!isStagedRelPath(relPath)) return bad('file-path');
  return ok({ name, mime, size, sha256: typeof sha256 === 'string' ? sha256 : null, relPath });
}

/**
 * Reads `envelope.json` of the capture directory `key`. Strict about shape and limits, so a half-written or hand-edited file never reaches the Hub; the spike's three older spellings
 * (`key`, `createdAt`, `subject`) are read as `idempotencyKey`, `clientAt` and `title`, and unknown fields are ignored (a later version may add some).
 */
export function parseEnvelope(text: string, key: string): ParseResult<QueuedCaptureEnvelope> {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return bad('not-json'); }
  if (!isRecord(raw)) return bad('shape');
  if (raw.version !== CAPTURE_FORMAT_VERSION) return bad('version');
  const stated = raw.idempotencyKey ?? raw.key;
  if (stated !== undefined && stated !== key) return bad('key-mismatch');
  if (!isCaptureKey(key)) return bad('key');
  const channel = raw.channel;
  if (!(ANDROID_CAPTURE_CHANNELS as readonly unknown[]).includes(channel)) return bad('channel');
  const clientAtRaw = raw.clientAt ?? raw.createdAt;
  if (typeof clientAtRaw !== 'string' || !Number.isFinite(Date.parse(clientAtRaw)) || clientAtRaw.length > 40) return bad('client-at');
  const title = optionalString({ title: raw.title ?? raw.subject }, 'title', 300);
  const body = optionalString(raw, 'text', CAPTURE_TEXT_MAX_BYTES * 4);
  const url = optionalString(raw, 'url', CAPTURE_URL_MAX_LENGTH);
  const remark = optionalString(raw, 'remark', CAPTURE_REMARK_MAX_LENGTH);
  if (!title.ok) return bad(title.reason);
  if (!body.ok) return bad(body.reason);
  if (!url.ok) return bad(url.reason);
  if (!remark.ok) return bad(remark.reason);
  const filesRaw = raw.files ?? [];
  if (!Array.isArray(filesRaw) || filesRaw.length > CAPTURE_FILES_MAX) return bad('files');
  const files: QueuedFile[] = [];
  const seen = new Set<string>();
  for (const entry of filesRaw) {
    const file = parseFile(entry);
    if (!file.ok) return bad(file.reason);
    if (seen.has(file.value.relPath)) return bad('file-duplicate');
    seen.add(file.value.relPath);
    files.push(file.value);
  }
  const failures: CopyFailure[] = [];
  if (Array.isArray(raw.failures)) {
    for (const entry of raw.failures.slice(0, CAPTURE_FILES_MAX)) {
      if (isRecord(entry) && typeof entry.name === 'string') failures.push({ name: entry.name.slice(0, 512), reason: typeof entry.reason === 'string' ? entry.reason.slice(0, 64) : 'unknown' });
    }
  }
  return ok({
    version: CAPTURE_FORMAT_VERSION, idempotencyKey: key, channel: channel as AndroidCaptureChannel, clientAt: clientAtRaw,
    ...(title.value === undefined ? {} : { title: title.value }), ...(body.value === undefined ? {} : { text: body.value }),
    ...(url.value === undefined ? {} : { url: url.value }), ...(remark.value === undefined ? {} : { remark: remark.value }),
    files, ...(failures.length === 0 ? {} : { failures }),
    ...(raw.account === WORK_DEVICE_SOURCE_ACCOUNT ? { account: WORK_DEVICE_SOURCE_ACCOUNT } : {}),
  });
}
export const serializeEnvelope = (envelope: QueuedCaptureEnvelope): string => JSON.stringify(envelope);

/** True when the text, as it would be sent, is over the Hub's 256 KiB (UTF-8 bytes): such a capture can never be accepted and is refused locally as `too-large`. */
export const isCaptureTextTooLarge = (text: string | undefined): boolean => text !== undefined && utf8ByteLength(text) > CAPTURE_TEXT_MAX_BYTES;

export function parseUploadState(text: string): ParseResult<UploadState> {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return bad('not-json'); }
  if (!isRecord(raw) || (raw.version !== undefined && raw.version !== CAPTURE_FORMAT_VERSION)) return bad('shape');
  const uploads: Record<string, UploadRecord> = {};
  const source = raw.uploads ?? {};
  if (!isRecord(source)) return bad('uploads');
  for (const [relPath, entry] of Object.entries(source)) {
    if (!isStagedRelPath(relPath) || !isRecord(entry) || typeof entry.uploadId !== 'string' || !UPLOAD_ID.test(entry.uploadId)) return bad('upload-record');
    uploads[relPath] = { uploadId: entry.uploadId, done: entry.done === true, ...(typeof entry.blobRef === 'string' && entry.blobRef.length <= 256 ? { blobRef: entry.blobRef } : {}) };
  }
  return ok({ version: CAPTURE_FORMAT_VERSION, uploads });
}
export const serializeUploadState = (state: UploadState): string => JSON.stringify(state);

const QUEUE_STATES: readonly CaptureQueueState[] = ['locally-saved', 'pending-upload', 'failed'];
export function parseQueueStatus(text: string): ParseResult<CaptureQueueStatus> {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return bad('not-json'); }
  if (!isRecord(raw) || !(QUEUE_STATES as readonly unknown[]).includes(raw.state)) return bad('state');
  const { attempts, nextAttemptAt, failure } = raw;
  if (typeof attempts !== 'number' || !Number.isSafeInteger(attempts) || attempts < 0) return bad('attempts');
  if (nextAttemptAt !== null && nextAttemptAt !== undefined && (typeof nextAttemptAt !== 'number' || !Number.isFinite(nextAttemptAt))) return bad('next-attempt');
  if (failure !== null && failure !== undefined && !(CAPTURE_QUEUE_FAILURES as readonly unknown[]).includes(failure)) return bad('failure');
  return ok({ state: raw.state as CaptureQueueState, attempts, nextAttemptAt: typeof nextAttemptAt === 'number' ? nextAttemptAt : null, failure: (failure ?? null) as CaptureQueueFailure | null });
}
export const serializeQueueStatus = (status: CaptureQueueStatus): string => JSON.stringify({ version: CAPTURE_FORMAT_VERSION, ...status });

/** The Kotlin worker writes `{ status, at }`; a missing `failure` is read from the status (413 is `too-large`, anything else `refused`). */
export function parseFailedMarker(text: string): ParseResult<FailedMarker> {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return bad('not-json'); }
  if (!isRecord(raw)) return bad('shape');
  const status = typeof raw.status === 'number' && Number.isInteger(raw.status) ? raw.status : undefined;
  const failure = (CAPTURE_QUEUE_FAILURES as readonly unknown[]).includes(raw.failure) ? (raw.failure as CaptureQueueFailure) : status === 413 ? 'too-large' : 'refused';
  return ok({ failure, ...(status === undefined ? {} : { status }), ...(typeof raw.code === 'string' ? { code: raw.code.slice(0, 64) } : {}), at: typeof raw.at === 'number' && Number.isFinite(raw.at) ? raw.at : 0 });
}
export const serializeFailedMarker = (marker: FailedMarker): string => JSON.stringify({ version: CAPTURE_FORMAT_VERSION, ...marker });

/**
 * The body of the capture route for a queued capture (`POST /api/v1/savesphere/captures`): the SAME idempotency key on every attempt, the device id as the source, and the completed
 * upload ids in file order. Fields the capture does not have are omitted.
 */
export function toWireEnvelope(envelope: QueuedCaptureEnvelope, uploadIds: readonly string[], deviceId: string | null): SaveSphereCaptureEnvelope {
  return {
    idempotencyKey: envelope.idempotencyKey,
    channel: envelope.channel,
    ...(deviceId === null && envelope.account === undefined ? {} : { source: { ...(deviceId === null ? {} : { deviceId }), ...(envelope.account === undefined ? {} : { account: envelope.account }) } }),
    clientAt: envelope.clientAt,
    ...(envelope.title === undefined ? {} : { title: envelope.title }),
    ...(envelope.text === undefined ? {} : { text: envelope.text }),
    ...(envelope.url === undefined ? {} : { url: envelope.url }),
    ...(envelope.remark === undefined ? {} : { remark: envelope.remark }),
    ...(uploadIds.length === 0 ? {} : { files: [...uploadIds] }),
  };
}

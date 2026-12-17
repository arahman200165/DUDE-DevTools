import type { SaveSphereRecordingTranscript, SaveSphereTranscriptSegment } from '@dude-devtools/contracts/hub';

/**
 * Pure helpers of the transcript panel and the "jump to the moment" search link (32-SS5, Milestone 1030; PD-256): the `mm:ss` timestamp, the segment that is playing now, the bounded `?t=` seek parameter (and the
 * recording it names, `?a=`), the link a transcript search result opens and the panel's status line. No Angular, no host globals.
 */

/** The largest seek the page accepts from a link: 99:59:59, in seconds. A larger or malformed value is ignored (the page just opens). */
export const SEEK_MAX_SECONDS = 359_999;

/** `05:07` under an hour, `1:02:05` from an hour; a negative or non-finite value reads as `00:00`. */
export function formatTimestamp(ms: number): string {
  const total = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** The seek second a link carries: plain digits with at most three decimals, between 0 and `SEEK_MAX_SECONDS`; anything else is null. */
export function parseSeekSeconds(value: string | null | undefined): number | null {
  if (typeof value !== 'string' || !/^\d{1,6}(?:\.\d{1,3})?$/.test(value)) return null;
  const seconds = Number(value);
  return seconds <= SEEK_MAX_SECONDS ? seconds : null;
}

export interface SeekRequest {
  readonly seconds: number;
  /** The recording to seek, or null for the item's first recording. */
  readonly attachmentId: string | null;
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** The `t` (seconds) and optional `a` (attachment id) query parameters of a transcript link; null when `t` is missing or invalid. A malformed `a` is dropped, not trusted. */
export function parseSeekRequest(params: { get(name: string): string | null }): SeekRequest | null {
  const seconds = parseSeekSeconds(params.get('t'));
  if (seconds === null) return null;
  const attachment = params.get('a');
  return { seconds, attachmentId: attachment !== null && ID_PATTERN.test(attachment) ? attachment : null };
}

/** The query parameters of the link a transcript result opens: whole seconds, rounded down, and the recording. */
export function seekQueryParams(startMs: number, attachmentId: string | null | undefined): Record<string, string> {
  const seconds = Math.min(SEEK_MAX_SECONDS, Math.max(0, Math.floor(Number.isFinite(startMs) ? startMs / 1000 : 0)));
  return attachmentId === undefined || attachmentId === null || !ID_PATTERN.test(attachmentId) ? { t: String(seconds) } : { t: String(seconds), a: attachmentId };
}

/** A segment still counts as playing this long after its end (the gap before the next one), so the highlight does not flicker between sentences. */
export const ACTIVE_GRACE_MS = 1_500;

/**
 * The index of the segment that is playing at `currentMs` (segments are in time order): the last one that started, kept for `ACTIVE_GRACE_MS` after its end; -1 before the first segment and in a long silence.
 * A binary search, so a four-hour transcript costs about a dozen comparisons per time update.
 */
export function activeSegmentIndex(segments: readonly Pick<SaveSphereTranscriptSegment, 'startMs' | 'endMs'>[], currentMs: number): number {
  if (segments.length === 0 || !Number.isFinite(currentMs) || currentMs < segments[0]!.startMs) return -1;
  let low = 0;
  let high = segments.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (segments[mid]!.startMs <= currentMs) low = mid; else high = mid - 1;
  }
  return currentMs <= segments[low]!.endMs + ACTIVE_GRACE_MS ? low : -1;
}

const AV_EXTENSIONS = new Set(['mp3', 'm4a', 'wav', 'ogg', 'oga', 'opus', 'flac', 'aac', 'wma', 'mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi', 'mpeg', 'mpg']);

/** Whether a file is audio or video the way the Hub decides it for transcription (the media type, then the extension). */
export function isRecording(mediaType: string, name: string): boolean {
  const media = mediaType.toLowerCase();
  if (media.startsWith('audio/') || media.startsWith('video/')) return true;
  const dot = name.lastIndexOf('.');
  return dot >= 0 && AV_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

/** `mm:ss` of a chunk-progress line: `Transcribing: part 2 of 5 (10:00 of audio read), 42 s so far`; the real-time factor is appended when the Hub has one. */
export function progressLine(progress: NonNullable<SaveSphereRecordingTranscript['progress']> | null, rtf: number | null): string {
  const rtfPart = rtf === null ? '' : `, ${rtf.toFixed(2)}× real time`;
  if (progress === null || progress.chunks === 0) return `Transcribing…${rtfPart}`;
  return `Transcribing: part ${Math.min(progress.chunk, progress.chunks)} of ${progress.chunks} (${formatTimestamp(progress.audioSeconds * 1000)} of audio), ${progress.elapsedSeconds} s so far${rtfPart}`;
}

export type TranscriptPanelState =
  | { readonly kind: 'done' }
  | { readonly kind: 'running' }
  | { readonly kind: 'queued' }
  | { readonly kind: 'failed'; readonly code: string }
  | { readonly kind: 'task-off' }
  | { readonly kind: 'no-engine'; readonly reason: 'sidecar' | 'model' }
  | { readonly kind: 'ready' };

/** What the panel offers for one recording, from its state and the engine's: a done, running, queued or failed recording says so; an untouched one needs the task on, the program and the model before it can be started. */
export function panelStateOf(recording: Pick<SaveSphereRecordingTranscript, 'state' | 'code'>, engine: { readonly engine: 'ready' | 'missing'; readonly sidecar: 'present' | 'missing'; readonly taskEnabled: boolean } | null): TranscriptPanelState {
  if (recording.state === 'done') return { kind: 'done' };
  if (recording.state === 'running') return { kind: 'running' };
  if (recording.state === 'queued') return { kind: 'queued' };
  if (recording.state === 'failed' && recording.code !== null && recording.code !== 'cancelled') return { kind: 'failed', code: recording.code };
  if (engine === null) return { kind: 'ready' };
  if (!engine.taskEnabled) return { kind: 'task-off' };
  if (engine.engine === 'missing') return { kind: 'no-engine', reason: engine.sidecar === 'missing' ? 'sidecar' : 'model' };
  return { kind: 'ready' };
}

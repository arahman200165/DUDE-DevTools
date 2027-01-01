import type { DecodedStrokeSet, InkRecognizer, InkRecognizerAvailability, RecognizedInk } from '@dude-devtools/savesphere';
import { RECOGNITION_LANGUAGE } from '@dude-devtools/savesphere';
import { BRIDGE_RECOGNIZE_ERRORS, encodeToNative, type BridgeRecognizeError, type ToEditorMessage, type ToNativeMessage } from './bridge.js';

/**
 * The Android WebView's `InkRecognizer` (Milestone 973, PD-224): ML Kit lives in native code, so the engine of this page is a pair of bridge messages. `recognize` sends one
 * `recognize-request` with the strokes of ONE container and resolves from the `recognize-result` that carries its `requestId`; `available` sends a `recognizer-status-request` and resolves
 * from the `recognizer-status` that answers it. Native also sends `recognizer-status` unasked when the state changes (the owner accepted, the model finished downloading); `onStatusChange`
 * reports a changed state so the host can `rescan()` the editor's containers.
 *
 * Only messages the strict bridge parser already accepted reach `receive`; the page still ignores a result nobody asked for, and a stroke set the bridge would refuse (too many points for
 * one frame) rejects here instead of being posted, so the Hub's fallback job reads it. Nothing here logs, stores or sends stroke data anywhere but the one `post` callback.
 */
export type RecognizerReply = Extract<ToEditorMessage, { type: 'recognize-result' | 'recognizer-status' }>;
type RecognizeRequest = Extract<ToNativeMessage, { type: 'recognize-request' }>;

/** Why a recognition failed: a closed `BridgeRecognizeError` word from native, or a page-side `timeout`, `too-large`, `invalid` or `aborted`. */
export class BridgeRecognizerError extends Error {
  constructor(readonly code: BridgeRecognizeError | 'aborted', message: string) {
    super(message);
    this.name = code === 'aborted' ? 'AbortError' : 'BridgeRecognizerError';
  }
}

export interface BridgeInkRecognizerOptions {
  /** Delivers one encoded frame to native (`ReactNativeWebView.postMessage`). */
  readonly post: (frame: string) => void;
  /** How long a `recognize-request` waits for its result. Default 90 s. */
  readonly recognizeTimeoutMs?: number;
  /** How long `available()` waits for a status. Default 5 s (then `unavailable`). */
  readonly statusTimeoutMs?: number;
  readonly timers?: { set(callback: () => void, ms: number): unknown; clear(handle: unknown): void };
}

export interface BridgeInkRecognizer extends InkRecognizer {
  /** Feed one `recognize-result` or `recognizer-status` frame the editor host received. Anything that answers no request is ignored. */
  receive(message: RecognizerReply): void;
  /** Called when native reports a different availability than the last one seen (including an unasked push). Returns the unsubscribe function. */
  onStatusChange(listener: (state: InkRecognizerAvailability) => void): () => void;
  /** Rejects whatever waits and stops listening. */
  dispose(): void;
}

export const BRIDGE_RECOGNIZER_ID = 'mlkit-digital-ink';
export const BRIDGE_RECOGNIZER_VERSION = '19.0.0';

const isErrorWord = (value: unknown): value is BridgeRecognizeError => typeof value === 'string' && (BRIDGE_RECOGNIZE_ERRORS as readonly string[]).includes(value);
const round3 = (value: number): number => Math.round(value * 1000) / 1000;

/** The request of a stroke set: positions to 1/1000, whole non-decreasing times (the engine does not use pressure). */
export function recognizeRequestOf(requestId: string, blockId: string, set: DecodedStrokeSet): RecognizeRequest {
  return {
    type: 'recognize-request',
    requestId,
    blockId,
    width: set.width,
    height: set.height,
    strokes: set.strokes.map(stroke => {
      let previous = 0;
      return {
        id: stroke.id,
        x: stroke.x.map(round3),
        y: stroke.y.map(round3),
        t: stroke.t.map(value => (previous = Math.max(previous, Math.round(value)))),
        startTime: Math.max(0, Math.round(stroke.startTime)),
      };
    }),
  };
}

export function createBridgeInkRecognizer(options: BridgeInkRecognizerOptions): BridgeInkRecognizer {
  const timers = options.timers ?? { set: (callback, ms) => setTimeout(callback, ms), clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>) };
  const recognizeTimeout = options.recognizeTimeoutMs ?? 90_000;
  const statusTimeout = options.statusTimeoutMs ?? 5_000;
  const pending = new Map<string, { resolve(value: RecognizedInk): void; reject(error: BridgeRecognizerError): void; timer: unknown }>();
  const listeners = new Set<(state: InkRecognizerAvailability) => void>();
  let statusWait: { promise: Promise<InkRecognizerAvailability>; resolve(state: InkRecognizerAvailability): void; timer: unknown } | null = null;
  let lastState: InkRecognizerAvailability | null = null;
  let counter = 0;
  let disposed = false;

  const post = (message: ToNativeMessage): boolean => {
    const encoded = encodeToNative(message);
    if (!encoded.ok) return false;
    options.post(encoded.frame);
    return true;
  };

  const recognizer: BridgeInkRecognizer = {
    id: BRIDGE_RECOGNIZER_ID,
    version: BRIDGE_RECOGNIZER_VERSION,
    language: RECOGNITION_LANGUAGE,
    source: 'device',

    available() {
      if (disposed) return Promise.resolve('unavailable');
      if (statusWait) return statusWait.promise;
      let resolve!: (state: InkRecognizerAvailability) => void;
      const promise = new Promise<InkRecognizerAvailability>(r => { resolve = r; });
      const wait = { promise, resolve, timer: null as unknown };
      wait.timer = timers.set(() => { if (statusWait === wait) { statusWait = null; resolve('unavailable'); } }, statusTimeout);
      statusWait = wait;
      if (!post({ type: 'recognizer-status-request' })) { timers.clear(wait.timer); statusWait = null; resolve('unavailable'); }
      return promise;
    },

    recognize(set, signal) {
      if (disposed) return Promise.reject(new BridgeRecognizerError('unavailable', 'the recognizer was disposed'));
      if (signal.aborted) return Promise.reject(new BridgeRecognizerError('aborted', 'aborted'));
      return new Promise<RecognizedInk>((resolve, reject) => {
        const requestId = `rec-${++counter}`;
        // `InkRecognizer` does not say which container the strokes belong to, and native never needs it (it reads strokes, not blocks), so the request carries a fixed word.
        const request = recognizeRequestOf(requestId, 'ink', set);
        const onAbort = (): void => finish(() => reject(new BridgeRecognizerError('aborted', 'aborted')));
        const finish = (settle: () => void): void => {
          if (!pending.delete(requestId)) return;
          timers.clear(entry.timer);
          signal.removeEventListener('abort', onAbort);
          settle();
        };
        const entry = {
          resolve: (value: RecognizedInk) => finish(() => resolve(value)),
          reject: (error: BridgeRecognizerError) => finish(() => reject(error)),
          timer: timers.set(() => entry.reject(new BridgeRecognizerError('timeout', 'native did not answer in time')), recognizeTimeout),
        };
        pending.set(requestId, entry);
        signal.addEventListener('abort', onAbort, { once: true });
        if (!post(request)) entry.reject(new BridgeRecognizerError('too-large', 'the strokes do not fit one bridge frame'));
      });
    },

    receive(message) {
      if (disposed) return;
      if (message.type === 'recognize-result') {
        const entry = pending.get(message.requestId);
        if (!entry) return;
        if (message.lines !== undefined && message.error === undefined) entry.resolve({ lines: message.lines.map(line => ({ text: line.text, ...(line.strokeIds === undefined ? {} : { strokeIds: line.strokeIds }) })) });
        else entry.reject(new BridgeRecognizerError(isErrorWord(message.error) ? message.error : 'failed', 'native could not read the strokes'));
        return;
      }
      const wait = statusWait;
      if (wait) {
        statusWait = null;
        timers.clear(wait.timer);
        wait.resolve(message.state);
      }
      if (message.state !== lastState) {
        lastState = message.state;
        for (const listener of listeners) { try { listener(message.state); } catch { /* a listener never breaks the bridge */ } }
      }
    },

    onStatusChange(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      for (const entry of [...pending.values()]) entry.reject(new BridgeRecognizerError('unavailable', 'the recognizer was disposed'));
      if (statusWait) { timers.clear(statusWait.timer); statusWait.resolve('unavailable'); statusWait = null; }
      listeners.clear();
    },
  };
  return recognizer;
}

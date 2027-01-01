import { BRIDGE_RECOGNIZE_ERRORS, type BridgeRecognitionStroke, type BridgeRecognizeError, type BridgeRecognizedLine } from '@dude-devtools/savesphere/bridge/index';
import { RECOGNIZER_AVAILABILITIES, type InkRecognizerAvailability } from '@dude-devtools/savesphere/ink-recognition';
import { INK_HANDWRITING_CONSENT_KEY, INK_SETTINGS_NAMESPACE, decodeInkHandwritingConsent, type InkHandwritingConsent } from '@dude-devtools/persistence/settings/ink-settings';

/**
 * Handwriting recognition on Android: the consent state machine and the native seam (Milestone 973, PD-224, PD-235). It owns nothing visual (`ui/savesphere-handwriting-consent.tsx` renders
 * the prompt) and imports no React Native code, so a node spec can drive it with fakes.
 *
 * - **Consent comes first.** Nothing is downloaded or recognized until the owner accepted. `unset` (the default) shows the prompt the first time the editor asks whether it can recognize,
 *   which it does only when a note holds ink that has no fresh record (an owner who never writes never sees it); `declined` answers `unavailable` forever, never downloads, and the Hub
 *   recognizes the ink instead. The decision is persisted per device (`savesphere.ink:handwritingModelConsent`, never synced) and read again on every start, then handed to the native module,
 *   which enforces it a second time.
 * - **Vault notes are not special.** Recognition runs on the device whatever the note, so the text never leaves it for recognition.
 * - **Stroke data is never logged, kept or sent anywhere but to the native module.**
 */

/** The size the prompt names. Google documents about 20 MB for the English model; the owed S25 Ultra pass (PD-229, Milestone 964) replaces this with the measured figure. */
export const HANDWRITING_MODEL_SIZE_TEXT = 'about 20 MB';
export const HANDWRITING_MODEL_PROVIDER = 'Google (ML Kit Digital Ink Recognition)';

export interface HandwritingStatus { readonly state: InkRecognizerAvailability; readonly modelBytes?: number }
export type HandwritingRequest = { readonly strokes: readonly BridgeRecognitionStroke[]; readonly width: number; readonly height: number };
export type HandwritingAnswer = { readonly lines: readonly BridgeRecognizedLine[] } | { readonly error: BridgeRecognizeError };

/** The native module's side (`DudeDevToolsInk`; the adapter is `ink-container.tsx`). Every function may reject; none is trusted to return the right shape. */
export interface HandwritingNative {
  setConsent(word: string): Promise<unknown> | unknown;
  recognizerStatus(): Promise<unknown>;
  downloadModel(): Promise<unknown>;
  recognize(strokeSetJson: string): Promise<unknown>;
}

/** Where the decision lives: a device-scope setting. */
export interface HandwritingConsentStore {
  read(): Promise<unknown>;
  write(consent: InkHandwritingConsent): Promise<void>;
}

export interface HandwritingService {
  /** The consent as last loaded or answered (`unset` before `load`). */
  consent(): InkHandwritingConsent;
  /** Reads the persisted decision and gives it to the native module. Idempotent; every other method waits for it. */
  load(): Promise<void>;
  /** What the editor asks (`recognizer-status-request`). With consent `unset` it shows the prompt and answers `needs-consent`. */
  status(): Promise<HandwritingStatus>;
  /** One `recognize-request`. Never rejects. */
  recognize(request: HandwritingRequest): Promise<HandwritingAnswer>;
  /** Status changes native or the owner caused (accepted and downloaded, declined), pushed to the editor unasked. */
  subscribe(listener: (status: HandwritingStatus) => void): () => void;
  /** The consent prompt is showing. */
  promptVisible(): boolean;
  subscribePrompt(listener: () => void): () => void;
  /** Accept: persist, tell native, download the model, push the new status. Resolves when the download finished or failed. */
  accept(): Promise<void>;
  /** Decline: persist, tell native, never download. */
  decline(): Promise<void>;
  /** The screen went away with the prompt open: hide it without deciding (it asks again next time). */
  dismissPrompt(): void;
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const UNAVAILABLE: HandwritingStatus = { state: 'unavailable' };

/** A native status, or `unavailable` for anything that is not one of the four words. */
export function statusOf(raw: unknown): HandwritingStatus {
  if (!isRecord(raw) || typeof raw['state'] !== 'string' || !(RECOGNIZER_AVAILABILITIES as readonly string[]).includes(raw['state'])) return UNAVAILABLE;
  const state = raw['state'] as InkRecognizerAvailability;
  const bytes = raw['modelBytes'];
  return typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes >= 0 ? { state, modelBytes: bytes } : { state };
}

/** The lines of a native result, or a closed error word. Lines are plain text only; the bridge enforces the size bounds again when the answer is encoded. */
export function answerOf(raw: unknown): HandwritingAnswer {
  if (!isRecord(raw)) return { error: 'failed' };
  const error = raw['error'];
  if (typeof error === 'string') return { error: (BRIDGE_RECOGNIZE_ERRORS as readonly string[]).includes(error) ? (error as BridgeRecognizeError) : 'failed' };
  const lines = raw['lines'];
  if (!Array.isArray(lines)) return { error: 'failed' };
  const clean: BridgeRecognizedLine[] = [];
  for (const line of lines) {
    if (!isRecord(line) || typeof line['text'] !== 'string') return { error: 'failed' };
    const ids = line['strokeIds'];
    clean.push({ text: line['text'], ...(Array.isArray(ids) ? { strokeIds: ids.filter((id): id is string => typeof id === 'string') } : {}) });
  }
  return { lines: clean };
}

export interface HandwritingOptions {
  /** Absent where the build has no ink module: nothing is prompted, the status is `unavailable` and the Hub recognizes the ink. */
  readonly native: HandwritingNative | null;
  readonly store: HandwritingConsentStore;
}

export function createHandwritingService(options: HandwritingOptions): HandwritingService {
  const { native, store } = options;
  let consent: InkHandwritingConsent = 'unset';
  let loading: Promise<void> | null = null;
  let prompting = false;
  let answering: Promise<void> | null = null;
  const statusListeners = new Set<(status: HandwritingStatus) => void>();
  const promptListeners = new Set<() => void>();

  const setPrompt = (visible: boolean): void => {
    if (prompting === visible) return;
    prompting = visible;
    for (const listener of [...promptListeners]) { try { listener(); } catch { /* a listener never breaks the service */ } }
  };
  const push = (status: HandwritingStatus): void => {
    for (const listener of [...statusListeners]) { try { listener(status); } catch { /* a listener never breaks the service */ } }
  };
  const tell = async (word: InkHandwritingConsent): Promise<void> => {
    if (native === null) return;
    try { await native.setConsent(word); } catch { /* the native side stays at its safe default: nothing is recognized or downloaded before it is told `accepted` */ }
  };

  const load = (): Promise<void> => {
    loading ??= (async () => {
      let stored: unknown;
      try { stored = await store.read(); } catch { stored = undefined; }
      consent = decodeInkHandwritingConsent(stored);
      await tell(consent);
    })();
    return loading;
  };

  const service: HandwritingService = {
    consent: () => consent,
    load,

    async status() {
      await load();
      if (native === null) return UNAVAILABLE;
      if (consent === 'unset') { setPrompt(true); return { state: 'needs-consent' }; }
      if (consent === 'declined') return UNAVAILABLE;
      try { return statusOf(await native.recognizerStatus()); } catch { return UNAVAILABLE; }
    },

    async recognize(request) {
      await load();
      if (native === null) return { error: 'unavailable' };
      if (consent === 'unset') return { error: 'needs-consent' };
      if (consent === 'declined') return { error: 'declined' };
      try { return answerOf(await native.recognize(JSON.stringify({ strokes: request.strokes, width: request.width, height: request.height }))); } catch { return { error: 'failed' }; }
    },

    subscribe(listener) {
      statusListeners.add(listener);
      return () => { statusListeners.delete(listener); };
    },
    promptVisible: () => prompting,
    subscribePrompt(listener) {
      promptListeners.add(listener);
      return () => { promptListeners.delete(listener); };
    },

    accept() {
      answering ??= (async () => {
        await load();
        if (native === null || consent === 'accepted') { setPrompt(false); return; }
        // The decision is persisted before anything is asked of Google; if it cannot be stored, nothing happens and the prompt stays.
        await store.write('accepted');
        // DEFERRED to 997: the Hub audit event `handwriting-model-consent` (accepted) is recorded here, once the owner-session audit route for it exists (PD-224, PD-235); no Hub route in Milestone 973.
        consent = 'accepted';
        setPrompt(false);
        await tell('accepted');
        let status: HandwritingStatus;
        try { status = statusOf(await native.downloadModel()); } catch { status = UNAVAILABLE; }
        push(status);
      })().finally(() => { answering = null; });
      return answering;
    },

    decline() {
      answering ??= (async () => {
        await load();
        if (consent === 'declined') { setPrompt(false); return; }
        await store.write('declined');
        // DEFERRED to 997: the Hub audit event `handwriting-model-consent` (declined) is recorded here with the accepted one (see accept()).
        consent = 'declined';
        setPrompt(false);
        await tell('declined');
        push(UNAVAILABLE);
      })().finally(() => { answering = null; });
      return answering;
    },

    dismissPrompt() { setPrompt(false); },
  };
  return service;
}

/** The consent over a key/value port that holds a device-scope setting (`DeviceSettingsPort`). */
export function consentStoreOver(port: { get(namespace: string, key: string): Promise<unknown>; set(namespace: string, key: string, value: unknown): Promise<void> }): HandwritingConsentStore {
  return {
    read: () => port.get(INK_SETTINGS_NAMESPACE, INK_HANDWRITING_CONSENT_KEY),
    write: consent => port.set(INK_SETTINGS_NAMESPACE, INK_HANDWRITING_CONSENT_KEY, consent),
  };
}

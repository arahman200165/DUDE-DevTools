/**
 * Card previews on the canvas, page side, for the Android WebView (32-SS4, Milestone 993; PD-234). The canvas WebView keeps `connect-src 'none'`: it cannot read an item, so each card's preview is asked of native
 * over the bridge (`card-preview-request`, by item ID) and answered from the replica (`card-preview-response`). This is the `CardPreviewSource` the page gives `CardPreviewCache`:
 *
 *  - `get` sends one request and waits for the answer with the same `requestId` and item ID (a different item's answer is never taken); a missing answer, a refused frame or a page that is closing is `unavailable`
 *    after a timeout, never a hang and never an old preview;
 *  - the answer is rebuilt as a `CardPreview` of the ordinary shape and then bounded again by the cache (`sanitizeCardPreview`), so a hostile or buggy native answer cannot show more than a card may;
 *  - `subscribe` is native's push: native may send an unasked `card-preview-response` for an item the replica changed, and every subscriber of that item re-reads;
 *  - a vault card is never asked at all (the cache answers it), and no message carries a vault state.
 */
import { emptyPreview, type CardPreview, type CardPreviewSource, type CardState } from '@dude-devtools/savesphere-canvas';
import type { ToEditorMessage, ToNativeMessage } from './bridge.js';

export type CardPreviewResponseMessage = Extract<ToEditorMessage, { type: 'card-preview-response' }>;
export type CardPreviewRequestMessage = Extract<ToNativeMessage, { type: 'card-preview-request' }>;

export interface BridgeCardPreviewSourceOptions {
  /** Sends one message to native; false when it could not be sent (the answer is then `unavailable` at once). */
  readonly send: (message: CardPreviewRequestMessage) => boolean;
  /** How long to wait for native's answer (default 8 s). */
  readonly timeoutMs?: number;
  readonly newId?: () => string;
  readonly setTimeout?: (fn: () => void, ms: number) => unknown;
  readonly clearTimeout?: (handle: unknown) => void;
}

export interface BridgeCardPreviewSource extends CardPreviewSource {
  /** Feed one `card-preview-response` from native (the host's message router calls this). */
  receive(message: CardPreviewResponseMessage): void;
  /** The page is closing: every waiting read ends `unavailable`, and nothing more is sent. */
  dispose(): void;
}

/** The ordinary preview of a native answer; the words are only taken for the states that carry them. */
export function previewFromResponse(message: CardPreviewResponseMessage): CardPreview {
  const state: CardState = message.state;
  if (state === 'tombstone' || state === 'unavailable') return emptyPreview(message.itemId, state);
  const preview: CardPreview = { itemId: message.itemId, state, title: message.title ?? '', type: message.itemType ?? null, tags: message.tags === undefined ? [] : [...message.tags] };
  if (state === 'ready') {
    if (message.text !== undefined) preview.text = message.text;
    else if (message.thumbKind !== undefined && message.thumbSha256 !== undefined) preview.thumb = { kind: message.thumbKind, sha256: message.thumbSha256, ...(message.thumbKind === 'pdf-page' ? { page: 0 as const } : {}) };
  }
  return preview;
}

export function createBridgeCardPreviewSource(options: BridgeCardPreviewSourceOptions): BridgeCardPreviewSource {
  const timeoutMs = options.timeoutMs ?? 8000;
  const setTimer = options.setTimeout ?? ((fn: () => void, ms: number) => globalThis.setTimeout(fn, ms));
  const clearTimer = options.clearTimeout ?? ((handle: unknown) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>));
  let counter = 0;
  const newId = options.newId ?? (() => `card-${++counter}`);
  let disposed = false;
  const waiting = new Map<string, { itemId: string; settle: (preview: CardPreview) => void }>();
  const listeners = new Map<string, Set<() => void>>();

  return {
    get(itemId, signal) {
      if (disposed) return Promise.resolve(emptyPreview(itemId, 'unavailable'));
      return new Promise<CardPreview>((resolve) => {
        const requestId = newId();
        let timer: unknown;
        const settle = (preview: CardPreview): void => {
          if (!waiting.delete(requestId)) return;
          clearTimer(timer);
          signal?.removeEventListener('abort', onAbort);
          resolve(preview);
        };
        const onAbort = (): void => settle(emptyPreview(itemId, 'unavailable'));
        waiting.set(requestId, { itemId, settle });
        timer = setTimer(() => settle(emptyPreview(itemId, 'unavailable')), timeoutMs);
        if (signal?.aborted === true) return onAbort();
        signal?.addEventListener('abort', onAbort);
        let sent = false;
        try {
          sent = options.send({ type: 'card-preview-request', requestId, itemId });
        } catch {
          sent = false;
        }
        if (!sent) settle(emptyPreview(itemId, 'unavailable'));
      });
    },
    subscribe(itemId, onChange) {
      let set = listeners.get(itemId);
      if (set === undefined) listeners.set(itemId, (set = new Set()));
      set.add(onChange);
      return () => {
        const current = listeners.get(itemId);
        current?.delete(onChange);
        if (current?.size === 0) listeners.delete(itemId);
      };
    },
    receive(message) {
      if (disposed) return;
      const own = waiting.get(message.requestId);
      if (own !== undefined) {
        // an answer for a different item than the one asked is not taken: the read ends unavailable rather than showing another item's words
        own.settle(own.itemId === message.itemId ? previewFromResponse(message) : emptyPreview(own.itemId, 'unavailable'));
        return;
      }
      // nobody waits for this answer: an unasked push (native says the item changed) or a late answer to a read that timed out; either way the item's subscribers read again
      for (const callback of [...(listeners.get(message.itemId) ?? [])]) callback();
    },
    dispose() {
      disposed = true;
      for (const entry of [...waiting.values()]) entry.settle(emptyPreview(entry.itemId, 'unavailable'));
      listeners.clear();
    },
  };
}

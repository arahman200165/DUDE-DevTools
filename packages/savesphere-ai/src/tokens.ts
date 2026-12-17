import type { AiSlot, SlotRequestMap } from './slots.js';

/** PD-254 caps: a block sent for embedding or retrieval, an organization prompt, and a transcription chunk (5 minutes, the Milestone 1003 amendment). */
export const BLOCK_MAX_CHARS = 8000;
export const ORGANIZE_MAX_INPUT_TOKENS = 12000;
export const TRANSCRIBE_CHUNK_SECONDS = 300;
/** Tokens charged per image page in a pre-call estimate. */
export const IMAGE_TOKENS_PER_PAGE = 1600;
/** Output tokens assumed when a request sets no `maxOutputTokens`. */
export const DEFAULT_MAX_OUTPUT_TOKENS = 1024;
const MESSAGE_OVERHEAD_TOKENS = 4;

/** A deterministic, cheap estimate: UTF-16 length over four, rounded up. Used for cost estimates and input caps only, never for billing. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Estimate for a message array: each content plus a small fixed per-message overhead. */
export function estimateMessageTokens(messages: readonly { content: string }[]): number {
  let total = 0;
  for (const message of messages) total += estimateTokens(message.content) + MESSAGE_OVERHEAD_TOKENS;
  return total;
}

/** UTF-8 byte length without `TextEncoder` (a host global): the byte count a disclosure record carries. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

type Input<S extends AiSlot> = Omit<SlotRequestMap[S], 'model'>;

/** Estimated input tokens for a request of `slot`. Transcription is priced per second, so it has no tokens. */
export function estimateInputTokens<S extends AiSlot>(slot: S, input: Input<S>): number {
  switch (slot) {
    case 'chat':
      return estimateMessageTokens((input as Input<'chat'>).messages);
    case 'embeddings': {
      let total = 0;
      for (const text of (input as Input<'embeddings'>).texts) total += estimateTokens(text);
      return total;
    }
    case 'vision':
    case 'handwriting':
      return IMAGE_TOKENS_PER_PAGE * Math.max(1, (input as Input<'vision'>).pages ?? 1);
    case 'transcription':
      return 0;
  }
  return 0;
}

/** Estimated output tokens (the request's cap, or the default). Embeddings and transcription produce none that are priced. */
export function estimateOutputTokens<S extends AiSlot>(slot: S, input: Input<S>): number {
  if (slot === 'chat' || slot === 'vision' || slot === 'handwriting') {
    return (input as { maxOutputTokens?: number }).maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
  }
  return 0;
}

/** Bytes a request sends: text as UTF-8, binary as its length. */
export function requestBytes<S extends AiSlot>(slot: S, input: Input<S>): number {
  switch (slot) {
    case 'chat': {
      let total = 0;
      for (const message of (input as Input<'chat'>).messages) total += utf8Length(message.content);
      return total;
    }
    case 'embeddings': {
      let total = 0;
      for (const text of (input as Input<'embeddings'>).texts) total += utf8Length(text);
      return total;
    }
    case 'vision':
    case 'handwriting':
      return (input as Input<'vision'>).image.byteLength;
    case 'transcription':
      return (input as Input<'transcription'>).audio.byteLength;
  }
  return 0;
}

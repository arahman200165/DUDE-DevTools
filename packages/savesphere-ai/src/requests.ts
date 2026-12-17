/** Small, schema-agnostic request and result shapes for the five provider slots (PD-252). Adapters (Milestone 1026) map them to a wire format. */

/** What a call consumed. `bytes` is what was sent (UTF-8 text length or binary length), counted by the broker. */
export interface Usage {
  inputTokens: number;
  outputTokens: number;
  bytes: number;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatRequest {
  model: string;
  messages: readonly ChatMessage[];
  /** `json` asks for a JSON object; the caller still validates the text it gets back. */
  responseFormat?: 'text' | 'json';
  /** Cap on generated tokens, also the pre-call output estimate. */
  maxOutputTokens?: number;
}
export interface ChatResult {
  text: string;
  usage: Usage;
}

export interface EmbedRequest {
  model: string;
  texts: readonly string[];
}
export interface EmbedResult {
  vectors: readonly (readonly number[])[];
  usage: Usage;
}

/** One image (a page or a photo) for OCR (`vision`) or handwriting recognition (`handwriting`). */
export interface ImageRequest {
  model: string;
  image: Uint8Array;
  mediaType: string;
  /** Pages in `image` for a priced-per-page model; default 1. */
  pages?: number;
  language?: string;
  maxOutputTokens?: number;
}
export type VisionRequest = ImageRequest;
export type HandwritingRequest = ImageRequest;
export interface RecognitionResult {
  text: string;
  usage: Usage;
}
export type VisionResult = RecognitionResult;
export type HandwritingResult = RecognitionResult;

export interface TranscribeRequest {
  model: string;
  audio: Uint8Array;
  mediaType: string;
  /** Length of this chunk in seconds, for the price and the chunk cap. */
  durationSeconds: number;
  language?: string;
}
export interface TranscriptSegment {
  startSeconds: number;
  endSeconds: number;
  text: string;
}
export interface TranscribeResult {
  segments: readonly TranscriptSegment[];
  usage: Usage;
}

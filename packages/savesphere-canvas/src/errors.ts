import { CANVAS_ERROR_CODES } from './constants.js';

export type CanvasErrorCode = (typeof CANVAS_ERROR_CODES)[number];

/** Every refusal of the canvas store carries one closed code. A refused batch has written nothing. */
export class CanvasError extends Error {
  constructor(
    readonly code: CanvasErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'CanvasError';
  }
}

/** The codes that mean "this canvas is full": the editor offers "Continue in a new canvas". */
export const CANVAS_LIMIT_CODES: readonly CanvasErrorCode[] = ['too-many-elements', 'too-much-encoded-ink', 'doc-too-large'];

export const isCanvasLimitError = (e: unknown): e is CanvasError => e instanceof CanvasError && CANVAS_LIMIT_CODES.includes(e.code);

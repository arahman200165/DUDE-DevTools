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

/** The label of the action offered at a limit (Milestone 992). Creating the new canvas is the host's; the package only names it. */
export const CONTINUE_IN_NEW_CANVAS = 'Continue in a new canvas';

/** The sentence for each "this canvas is full" code (a user message, never a stack trace). */
export const CANVAS_LIMIT_MESSAGES: Readonly<Record<'too-many-elements' | 'too-much-encoded-ink' | 'doc-too-large', string>> = {
  'too-many-elements': 'This canvas is full. Continue in a new canvas.',
  'too-much-encoded-ink': 'This canvas has reached its ink size limit. Continue in a new canvas.',
  'doc-too-large': 'This canvas is too large to add to. Continue in a new canvas.',
};

/** The user message for a store refusal and whether it is a "continue in a new canvas" case. */
export function canvasErrorMessage(e: unknown): { text: string; limit: boolean } {
  if (isCanvasLimitError(e)) return { text: CANVAS_LIMIT_MESSAGES[e.code as keyof typeof CANVAS_LIMIT_MESSAGES], limit: true };
  if (e instanceof CanvasError) {
    if (e.code === 'batch-too-large') return { text: 'That is too many elements to add at once (300 at most).', limit: false };
    if (e.code === 'stroke-too-long') return { text: 'That stroke is too long to store. Lift the pen sooner.', limit: false };
    return { text: 'That change was refused.', limit: false };
  }
  return { text: 'That change could not be made.', limit: false };
}

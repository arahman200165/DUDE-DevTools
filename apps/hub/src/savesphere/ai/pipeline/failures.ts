import { AiError, isRetryableAiError } from '@dude-devtools/savesphere-ai';
import type { AiErrorCode } from '@dude-devtools/savesphere-ai';
import { PermanentJobError } from '../../../queue/job-error.js';
import { isAiPipelineCode, pipelineMessage } from './job-kinds.js';
import type { AiPipelineCode } from './job-kinds.js';

const sentenceOf = (code: AiPipelineCode): string => (code === 'engine-missing' || code === 'not-found' || code === 'malformed-job' || code === 'model-not-installed' ? pipelineMessage(code) : new AiError(code as AiErrorCode).message);

/** The message every pipeline failure carries: the closed code, a colon and the code's fixed sentence. `lastErrorCode` reads the code back out of the queue's `last_error`. */
export const failureMessage = (code: AiPipelineCode): string => `${code}: ${sentenceOf(code)}`;

/** A pipeline job that cannot succeed by retrying (the queue ends it `failed`, no backoff, no storm). */
export class AiJobFailure extends PermanentJobError {
  constructor(readonly code: AiPipelineCode) {
    super(failureMessage(code));
  }
}

/** A transient provider condition: an ordinary error, so the queue retries it with its exponential backoff and, in the end, dead-letters it. */
export class AiJobRetry extends Error {
  override readonly name = 'AiJobRetry';
  constructor(readonly code: AiErrorCode) {
    super(failureMessage(code));
  }
}

/** Maps what a processor threw to the failure the queue sees: a broker `AiError` by its code (a transient one is retried), a pipeline failure as is, anything else as a retried generic error with no detail. */
export function failureOf(error: unknown): Error {
  if (error instanceof AiJobFailure || error instanceof AiJobRetry) return error;
  if (error instanceof AiError) return isRetryableAiError(error.code) ? new AiJobRetry(error.code) : new AiJobFailure(error.code);
  return new Error('The AI processor failed unexpectedly.');
}

/** The closed code at the start of a queue `last_error` this pipeline wrote, or null. */
export function lastErrorCode(lastError: string | null | undefined): AiPipelineCode | null {
  if (typeof lastError !== 'string') return null;
  const match = /^([a-z-]{3,24}): /u.exec(lastError);
  const code = match?.[1];
  return code !== undefined && isAiPipelineCode(code) ? code : null;
}

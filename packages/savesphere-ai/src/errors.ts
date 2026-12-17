/**
 * The closed AI error codes (PD-252, PD-253). A code is all a caller, a job, a log line or an audit event ever sees: the message is a fixed sentence per code and
 * never carries content, a prompt, a key, an item ID or a provider's refusal text.
 */
export const AI_ERROR_CODES = [
  'no-provider',
  'task-disabled',
  'vault',
  'never-cloud',
  'spend-cap',
  'circuit-open',
  'timeout',
  'provider-error',
  'provider-refused',
  'invalid-response',
  'unsupported-slot',
  'input-too-large',
  'aborted',
] as const;

export type AiErrorCode = (typeof AI_ERROR_CODES)[number];

const MESSAGES: Readonly<Record<AiErrorCode, string>> = {
  'no-provider': 'No AI provider is configured for this task.',
  'task-disabled': 'This AI task is turned off.',
  vault: 'The vault is never sent to an AI provider.',
  'never-cloud': 'An item is marked never send to cloud.',
  'spend-cap': 'The monthly cloud spend cap does not allow this call.',
  'circuit-open': 'The provider is paused after repeated failures.',
  timeout: 'The provider did not answer in time.',
  'provider-error': 'The provider failed.',
  'provider-refused': 'The provider declined the request.',
  'invalid-response': 'The provider returned an unusable response.',
  'unsupported-slot': 'The provider or model does not support this slot.',
  'input-too-large': 'The input is larger than the allowed size.',
  aborted: 'The call was cancelled.',
};

/** Codes a queue may retry later; the rest need an owner change or a different input. */
const RETRYABLE: ReadonlySet<AiErrorCode> = new Set<AiErrorCode>(['circuit-open', 'timeout', 'provider-error']);

/** The only error the AI package throws. `message` is fixed per `code`; there is deliberately no detail field. */
export class AiError extends Error {
  readonly code: AiErrorCode;

  constructor(code: AiErrorCode) {
    super(MESSAGES[code]);
    this.name = 'AiError';
    this.code = code;
  }
}

/** True for a code a job queue may retry with its backoff (a transient provider condition). */
export function isRetryableAiError(code: AiErrorCode): boolean {
  return RETRYABLE.has(code);
}

/** True when `value` is one of the closed codes. */
export function isAiErrorCode(value: unknown): value is AiErrorCode {
  return typeof value === 'string' && (AI_ERROR_CODES as readonly string[]).includes(value);
}

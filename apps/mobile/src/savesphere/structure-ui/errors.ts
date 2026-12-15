import { ReplicaError } from '../types';

/**
 * The typed errors of the structure screens on Android (32-SS5, Milestone 1021). Every refusal of the replica becomes a `StructureUiError` with a closed `kind` and a FIXED sentence: like every SaveSphere sentence, none
 * contains replica or user text (a title is shown as data in its own element). `unavailable` is "no SaveSphere runtime here" (the standalone workbench, the category off); everything else is a refusal of the
 * local replica. There is no `offline` refusal: every edit is written to this device first and queued, so the network is never in the way (PD-096: no background sync).
 */
export type StructureErrorKind = 'unavailable' | 'rejected' | 'not-found' | 'not-synced' | 'failed';

export class StructureUiError extends Error {
  constructor(readonly kind: StructureErrorKind, message: string, readonly code: string | null = null) {
    super(message);
    this.name = 'StructureUiError';
  }
}

export const STRUCTURE_UNAVAILABLE = 'SaveSphere is not available on this device. Turn it on in Settings, then try again.';
export const STRUCTURE_FAILED = 'That could not be done on this device. Try again.';

const REASONS: Readonly<Record<string, { kind: StructureErrorKind; message: string }>> = {
  'invalid-value': { kind: 'rejected', message: 'That value is not valid for the property.' },
  'unknown-property': { kind: 'rejected', message: 'That property no longer exists on this type.' },
  'computed-property': { kind: 'rejected', message: 'A formula or rollup is computed; it has no stored value to write.' },
  'already-finished': { kind: 'rejected', message: 'That item is not a task, or it is already done.' },
  'not-recurring': { kind: 'rejected', message: 'That task does not repeat, so there is no occurrence to skip.' },
  'series-over': { kind: 'rejected', message: 'The last occurrence of this repeating task has passed.' },
  'invalid-time': { kind: 'rejected', message: 'That time is not valid for a reminder.' },
  unchanged: { kind: 'rejected', message: 'Nothing changed.' },
  derived: { kind: 'rejected', message: 'A reminder that comes from a task\'s due date follows the task. Dismiss it instead of changing or deleting it.' },
  'invalid-date': { kind: 'rejected', message: 'That date is not valid.' },
  'nothing-to-undo': { kind: 'rejected', message: 'There is nothing left to undo.' },
  'not-synced': { kind: 'not-synced', message: 'This phone has not synced with the Hub yet, so it cannot open a journal entry offline. Sync once first, then try again.' },
  'not-found': { kind: 'not-found', message: 'That item, task, reminder or card is not on this device any more.' },
  'unknown-item': { kind: 'not-found', message: 'That item is not on this device any more.' },
  'invalid-query': { kind: 'rejected', message: 'The view could not be read: its query is not valid.' },
  'hub-only': { kind: 'rejected', message: 'That search mode needs the Hub.' },
  invalid: { kind: 'rejected', message: 'That request is not valid.' },
  'stale-plan': { kind: 'rejected', message: 'Something changed since this was shown. Reload and try again.' },
};

/** Any thrown value as a `StructureUiError`. A `ReplicaError` keeps its closed code; anything else is the generic `failed` sentence. */
export function mapStructureError(error: unknown): StructureUiError {
  if (error instanceof StructureUiError) return error;
  if (error instanceof ReplicaError) {
    const known = REASONS[error.code];
    return known === undefined ? new StructureUiError('failed', STRUCTURE_FAILED, error.code) : new StructureUiError(known.kind, known.message, error.code);
  }
  return new StructureUiError('failed', STRUCTURE_FAILED);
}

export const errorText = (error: unknown): string => mapStructureError(error).message;

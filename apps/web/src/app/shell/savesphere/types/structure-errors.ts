import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapSaveSphereError } from '../../../core/savesphere/savesphere-errors';

/**
 * Fixed sentences for the closed refusals of the structure routes (`SAVESPHERE_STRUCTURE_ERROR_REASONS` and the reasons they reuse). A 409 would otherwise read "the item changed somewhere else"
 * (the generic sentence of kind `conflict`), which is wrong for a name in use. Like every sentence in SaveSphere these never contain Hub or user text: a name, a template or a formula is shown
 * as data in its own element, never inside a sentence.
 */
export const STRUCTURE_REASON_MESSAGES: Readonly<Record<string, string>> = {
  'name-taken': 'That name is already in use (names are compared without regard to case). Choose another.',
  'builtin-protected': 'A built-in type or property cannot be deleted, and its base kind or kind cannot change.',
  'type-has-items': 'This type still has items. Move them to another type first, then delete it.',
  'invalid-config': 'That configuration is not valid for this kind of property.',
  'invalid-formula': 'The formula was refused. Fix it as shown below the formula box.',
  'kind-change-requires-preview': 'Changing a property kind is a two-step change: preview what converts, then confirm.',
  'unknown-property': 'That property no longer exists on this type.',
  'computed-property': 'A formula or rollup is computed; it has no stored value to write.',
  'invalid-value': 'That value is not valid for the property.',
  'limit-exceeded': 'That would go past a limit (100 owner types, 64 properties per type, 100 options per select).',
  cycle: 'That would make a formula or rollup depend on itself, directly or through other properties.',
  'type-immutable': 'Items can only move between types of the same base kind.',
  'stale-plan': 'Something changed since the preview, so nothing was changed. Preview again.',
  'confirmation-required': 'The confirmation is missing, expired or already used, so nothing was changed. Preview again.',
  'stale-revision': 'This was changed somewhere else. Reload and try again.',
  'revision-conflict': 'This was changed somewhere else. Reload and try again.',
  'vault-type': 'Vault items carry no types or properties.',
  invalid: 'The Hub refused that request as not valid.',
};

interface ErrorShape { name?: unknown; status?: unknown; code?: unknown; reason?: unknown }

/** The reason the preview or confirm refusal of a two-step route means: an expired token, a moved selection. */
const isStaleStatus = (e: ErrorShape): boolean => e.name === 'HubApiError' && (e.status === 403 || e.status === 409) && (e.code === 'forbidden' || e.code === 'confirmation-required' || e.code === 'stale-plan');

/**
 * `mapSaveSphereError` with the structure sentences: a Hub answer with a reason this file knows keeps its `kind` (so a 409 stays `conflict`, a 400 `rejected`) and gets the fixed sentence. The apply
 * step of a two-step route maps its own refusals (a spent or expired token, a moved selection) to `confirmation-required` or `stale-plan`.
 */
export function mapStructureError(error: unknown, step: 'read' | 'apply' = 'read'): SaveSphereError {
  if (error instanceof SaveSphereError) return error;
  const mapped = mapSaveSphereError(error);
  const e = (typeof error === 'object' && error !== null ? error : {}) as ErrorShape;
  if (e.name === 'HubApiError' && typeof e.reason === 'string') {
    const sentence = STRUCTURE_REASON_MESSAGES[e.reason];
    if (sentence !== undefined && (mapped.kind === 'conflict' || mapped.kind === 'rejected')) return new SaveSphereError(mapped.kind, sentence, e.reason, mapped.status);
  }
  if (step === 'apply' && isStaleStatus(e)) return new SaveSphereError('conflict', STRUCTURE_REASON_MESSAGES['confirmation-required']!, 'confirmation-required', mapped.status);
  return mapped;
}

import type { StructureIssue } from '@dude-devtools/savesphere';
import { SaveSphereError } from '../context.js';

/** The service refusal for the first issue of a failed portable validation (`structure-validate.ts`): the closed `StructureErrorCode` set mapped onto the SaveSphere reasons of the structure routes. */
export function structureError(issues: readonly StructureIssue[]): SaveSphereError {
  const issue = issues[0] ?? { code: 'empty-patch', message: 'Nothing to change.', field: '' };
  switch (issue.code) {
    case 'duplicate-name': return new SaveSphereError('name-taken', issue.message);
    case 'limit-exceeded': return new SaveSphereError('limit-exceeded', issue.message);
    case 'builtin-protected': return new SaveSphereError('builtin-protected', issue.message);
    case 'has-items': return new SaveSphereError('type-has-items', issue.message);
    case 'invalid-base-kind': return new SaveSphereError('type-immutable', issue.message);
    case 'invalid-config': return new SaveSphereError('invalid-config', issue.message);
    case 'kind-change-requires-preview': return new SaveSphereError('kind-change-requires-preview', issue.message);
    default: return new SaveSphereError('invalid', issue.message);
  }
}

/** True for the unique-index backstop of a type or property name (the portable check already refused a duplicate; this is a race or a non-ASCII fold the index disagrees on). */
export const isUniqueViolation = (error: unknown): boolean => error instanceof Error && /UNIQUE constraint failed/i.test(error.message);

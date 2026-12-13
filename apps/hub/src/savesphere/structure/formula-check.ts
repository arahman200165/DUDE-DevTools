import { buildDependencyGraph, checkDefinition, compileSchema, dependentsOf } from '@dude-devtools/savesphere-formula';
import { isComputedPropertyKind, toFormulaPropertyDef, toFormulaTypeDefs } from '@dude-devtools/savesphere';
import type { PropertyConfig, PropertyDefKind, PropertyDefRecord } from '@dude-devtools/savesphere';
import { SaveSphereError } from '../context.js';

/**
 * The save-time gate of computed definitions (32-SS5, Milestone 1007, PD-245): the portable `formula-bridge` shapes the stored definitions for `@dude-devtools/savesphere-formula`, which parses, type-checks and
 * cycle-checks a formula or rollup BEFORE it is saved. A bad expression is `invalid-formula` (the engine's message with its position), a cycle is `cycle`; nothing is ever coerced. The engine also says which OTHER
 * definitions a change breaks (`brokenDependents`): they are flagged `needs_review` by the caller and report `broken` when read, never a silently wrong value.
 */
export interface Candidate { id: string; typeId: string; name: string; kind: PropertyDefKind; config: PropertyConfig | Record<string, unknown> }

const refKey = (typeId: string, id: string): string => `${typeId}\u0000${id}`;

/** Throws the typed refusal when a computed `candidate` does not compile against the other live definitions; a stored kind is never refused here. */
export function assertDefinitionCompiles(live: readonly PropertyDefRecord[], candidate: Candidate): void {
  if (!isComputedPropertyKind(candidate.kind)) return;
  const others = live.filter((def) => def.id !== candidate.id);
  const result = checkDefinition(toFormulaTypeDefs(others), candidate.typeId, toFormulaPropertyDef(candidate));
  if (result.ok) return;
  const { error } = result;
  const where = error.pos === undefined ? '' : ` (at character ${error.pos})`;
  throw new SaveSphereError(error.code === 'cycle' ? 'cycle' : 'invalid-formula', `${error.message}${where}`);
}

/**
 * The definitions that read `target` (directly or through others) and no longer compile once `after` replaces `before`: what a delete or a kind change breaks. `before` and `after` are the live definitions
 * (the changed one absent from `after` for a delete).
 */
export function brokenDependents(before: readonly PropertyDefRecord[], after: readonly PropertyDefRecord[], target: { typeId: string; id: string }): Array<{ typeId: string; propertyId: string }> {
  const dependents = dependentsOf(buildDependencyGraph(toFormulaTypeDefs(before)), { typeId: target.typeId, id: target.id });
  if (dependents.length === 0) return [];
  const broken = new Set(compileSchema(toFormulaTypeDefs(after)).errors.map((error) => refKey(error.typeId, error.prop)));
  return dependents.filter((ref) => broken.has(refKey(ref.typeId, ref.id))).map((ref) => ({ typeId: ref.typeId, propertyId: ref.id }));
}

import { isComputedPropertyKind } from './structure.js';
import type { FormulaPropertyConfig, PropertyConfig, PropertyDefKind, RelationPropertyConfig, RollupAggregate, RollupPropertyConfig } from './structure.js';

/**
 * The bridge from the stored definitions (`property_defs` rows, `PropertyDefRecord`) to the input of `@dude-devtools/savesphere-formula` (32-SS5, Milestone 1007; the engine is Milestone 1008, PD-245). This package
 * does not depend on the engine (it has no dependencies), so the shapes below are declared structurally and are assignable to the engine's `TypeDef` and `PropertyDef`:
 *
 * ```ts
 * const types = toFormulaTypeDefs(liveDefs);                       // every type's definitions
 * const check = checkDefinition(types, typeId, toFormulaPropertyDef(candidate));   // the save-time gate: parse, type-check, cycles
 * ```
 *
 * A stored formula names a property by its stable ID (`prop("<id>")`), so a rename never reaches a formula. The engine spells `percent-checked` as `percent_checked`; a rollup with no `targetPropertyId` (a
 * `count` needs none) passes the empty string; the 1008 engine resolves a target for every aggregate, so a null-target `count` reports `unknown-prop` until the caller names a property (Milestone 1008 to settle).
 */

export type FormulaBridgeStoredKind = 'text' | 'number' | 'checkbox' | 'date' | 'select' | 'multi-select' | 'url' | 'relation';
export type FormulaBridgeRollupFn = 'count' | 'sum' | 'min' | 'max' | 'average' | 'percent_checked' | 'earliest' | 'latest' | 'unique';
export type FormulaBridgeProperty =
  | { id: string; name: string; kind: FormulaBridgeStoredKind; targetType?: string }
  | { id: string; name: string; kind: 'formula'; expr: string }
  | { id: string; name: string; kind: 'rollup'; relation: string; target: string; fn: FormulaBridgeRollupFn; reverse?: boolean };
export interface FormulaBridgeTypeDef { id: string; props: FormulaBridgeProperty[] }

export interface BridgeDefinition {
  id: string;
  typeId: string;
  name: string;
  kind: PropertyDefKind;
  config: PropertyConfig | Record<string, unknown>;
  position?: number;
  deletedAt?: string | null;
  conflictOf?: string | null;
}

export const rollupFnOf = (aggregate: RollupAggregate): FormulaBridgeRollupFn => (aggregate === 'percent-checked' ? 'percent_checked' : aggregate);

/** One definition in the engine's shape. */
export function toFormulaPropertyDef(def: Pick<BridgeDefinition, 'id' | 'name' | 'kind' | 'config'>): FormulaBridgeProperty {
  if (def.kind === 'formula') return { id: def.id, name: def.name, kind: 'formula', expr: (def.config as FormulaPropertyConfig).source ?? '' };
  if (def.kind === 'rollup') {
    const config = def.config as RollupPropertyConfig;
    return { id: def.id, name: def.name, kind: 'rollup', relation: config.relationPropertyId ?? '', target: config.targetPropertyId ?? '', fn: rollupFnOf(config.aggregate), ...(config.reverse === true ? { reverse: true } : {}) };
  }
  if (def.kind === 'relation') {
    const target = (def.config as RelationPropertyConfig).targetTypeId;
    return typeof target === 'string' ? { id: def.id, name: def.name, kind: 'relation', targetType: target } : { id: def.id, name: def.name, kind: 'relation' };
  }
  return { id: def.id, name: def.name, kind: def.kind as FormulaBridgeStoredKind };
}

/** Every live definition grouped by type, each type's properties in `position` order (then the order given). A deleted definition and a conflict copy are left out. */
export function toFormulaTypeDefs(defs: Iterable<BridgeDefinition>): FormulaBridgeTypeDef[] {
  const byType = new Map<string, Array<{ def: BridgeDefinition; index: number }>>();
  let index = 0;
  for (const def of defs) {
    index += 1;
    if ((def.deletedAt !== undefined && def.deletedAt !== null) || (def.conflictOf !== undefined && def.conflictOf !== null)) continue;
    const list = byType.get(def.typeId) ?? [];
    list.push({ def, index });
    byType.set(def.typeId, list);
  }
  return [...byType].map(([id, list]) => ({
    id,
    props: list.sort((a, b) => (a.def.position ?? 0) - (b.def.position ?? 0) || a.index - b.index).map((entry) => toFormulaPropertyDef(entry.def)),
  }));
}

/** True for a definition the engine evaluates at read time (never stored, never synced). */
export const isComputedBridgeDefinition = (def: { kind: PropertyDefKind }): boolean => isComputedPropertyKind(def.kind);

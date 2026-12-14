import type { SaveSphereItemTypeEntry, SaveSpherePropertyDef } from '@dude-devtools/contracts/hub';
import { isComputedPropertyKind, propertyFamily, type ComputedResultType, type QueryPropertyDef, type QueryScalarFamily } from '@dude-devtools/savesphere';
import { compileSchema, tyStr } from '@dude-devtools/savesphere-formula';
import { engineTypes } from '../properties/computed-values';
import { PROPERTY_KIND_LABELS } from '../types/property-model';

/**
 * Property definitions as the query builder needs them (32-SS5, Milestone 1011; PD-244, PD-245, PD-246). The portable `validateQuery` wants, for a formula or rollup, the result type the formula checker found and
 * whether it reads the clock; the Hub computes the same from the live definitions, so a query this page accepts is the query the Hub accepts. A choice carries what the builder needs to offer a property as a filter,
 * a sort, a group or a column. Pure: no signal, no Hub.
 */

type Def = SaveSpherePropertyDef;

const RESULT_OF_TYPE: Readonly<Record<string, ComputedResultType | undefined>> = { number: 'number', text: 'text', boolean: 'checkbox', date: 'date' };

/** The result type and the volatility of every computed definition, from the engine's schema compile. A computed definition that does not compile gets neither (`computed-unresolved`). */
export function buildQueryDefs(defs: readonly Def[]): QueryPropertyDef[] {
  const live = uniqueLive(defs);
  const computed = live.filter((def) => isComputedPropertyKind(def.kind));
  const compiled = computed.length === 0 ? null : compileSchema(engineTypes(live));
  return live.map((def): QueryPropertyDef => {
    const base: QueryPropertyDef = { id: def.id, kind: def.kind, config: def.config as Record<string, unknown>, deletedAt: def.deletedAt, conflictOf: def.conflictOf };
    if (compiled === null || !isComputedPropertyKind(def.kind)) return base;
    const property = compiled.schema.get(def.typeId, def.id);
    if (property === undefined) return base;
    const type = tyStr(property.ty);
    const resultType: ComputedResultType | undefined = type.startsWith('list<') ? 'list' : RESULT_OF_TYPE[type];
    return resultType === undefined ? { ...base, volatile: property.volatile } : { ...base, resultType, volatile: property.volatile };
  });
}

/** The live (not deleted, not a conflict copy) definitions, once per ID. */
export function uniqueLive(defs: readonly Def[]): Def[] {
  const seen = new Set<string>();
  const out: Def[] = [];
  for (const def of defs) {
    if (def.deletedAt !== null || def.conflictOf !== null || seen.has(def.id)) continue;
    seen.add(def.id);
    out.push(def);
  }
  return out;
}

const SORTABLE: readonly QueryScalarFamily[] = ['text', 'url', 'number', 'checkbox', 'date', 'select'];
const GROUPABLE: readonly QueryScalarFamily[] = ['select', 'checkbox', 'date', 'relation'];

export interface PropertyChoice {
  readonly id: string;
  /** The name to show: the property's name, with its type after it when two types use the same name. */
  readonly label: string;
  readonly name: string;
  readonly typeId: string;
  readonly typeName: string | null;
  readonly kind: Def['kind'];
  readonly kindLabel: string;
  readonly computed: boolean;
  readonly family: QueryScalarFamily | null;
  readonly sortable: boolean;
  readonly groupable: boolean;
  readonly def: Def;
}

/** Every live property as a choice, in type order and then position, labelled so two same-named properties of different types can be told apart. */
export function propertyChoices(defs: readonly Def[], types: readonly Pick<SaveSphereItemTypeEntry, 'id' | 'name' | 'position'>[]): PropertyChoice[] {
  const queryDefs = new Map(buildQueryDefs(defs).map((def) => [def.id, def]));
  const typeIndex = new Map(types.map((type, index) => [type.id, { name: type.name, order: type.position * 1000 + index }]));
  const live = uniqueLive(defs).sort((a, b) => (typeIndex.get(a.typeId)?.order ?? 1e9) - (typeIndex.get(b.typeId)?.order ?? 1e9) || a.position - b.position);
  const nameCount = new Map<string, number>();
  for (const def of live) nameCount.set(def.name.toLowerCase(), (nameCount.get(def.name.toLowerCase()) ?? 0) + 1);
  return live.map((def) => {
    const q = queryDefs.get(def.id) as QueryPropertyDef;
    const family = propertyFamily(q);
    const typeName = typeIndex.get(def.typeId)?.name ?? null;
    const computed = isComputedPropertyKind(def.kind);
    return {
      id: def.id,
      label: (nameCount.get(def.name.toLowerCase()) ?? 0) > 1 && typeName !== null ? `${def.name} (${typeName})` : def.name,
      name: def.name,
      typeId: def.typeId,
      typeName,
      kind: def.kind,
      kindLabel: PROPERTY_KIND_LABELS[def.kind],
      computed,
      family,
      sortable: family !== null && SORTABLE.includes(family),
      groupable: !computed && family !== null && GROUPABLE.includes(family),
      def,
    };
  });
}

export const choiceById = (choices: readonly PropertyChoice[], id: string): PropertyChoice | undefined => choices.find((choice) => choice.id === id);

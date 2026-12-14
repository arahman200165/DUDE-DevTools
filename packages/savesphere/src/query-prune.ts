import type { QueryPropertyDef } from './query-model.js';

/**
 * Stale references of a stored query (32-SS5, Milestone 1013, PD-246). A view or saved search outlives the definitions it names: a property is deleted, a select option is dropped. Every store that evaluates a
 * stored query (the Hub, the Agent replica, the Android replica) first removes what no longer exists so the query still runs, exactly as the Hub's `pruneStaleReferences` does; this is the same rule in the
 * portable package so the replicas share it (the Hub keeps its own copy until it adopts this one).
 */

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Removes from a raw stored query what no longer exists. `live` are the live definitions; `known` every definition id ever stored (a deleted one included): with `dropUnknown` a reference the definition set does
 * not hold at all is pruned too (evaluation), otherwise only references to deleted definitions are (a save: a typo is still refused as `unknown-property`). Select options the definition dropped are removed
 * from `is`, `is-not`, `any-of`, `has`, `has-any` and `has-all` operands; a condition left with no operand goes.
 */
export function pruneStaleQueryReferences(raw: Record<string, unknown>, live: ReadonlyMap<string, QueryPropertyDef>, known: ReadonlySet<string>, dropUnknown: boolean): Record<string, unknown> {
  const gone = (id: unknown): boolean => typeof id === 'string' && !live.has(id) && (dropUnknown || known.has(id));
  const optionIds = (id: string): Set<string> | null => {
    const def = live.get(id);
    if (def === undefined || (def.kind !== 'select' && def.kind !== 'multi-select')) return null;
    return new Set(((def.config as { options?: Array<{ id: string }> }).options ?? []).map((option) => option.id));
  };
  const out: Record<string, unknown> = { ...raw };
  const prunedFilters = (Array.isArray(raw.filters) ? raw.filters : []).map((group: unknown) => {
    if (!isRecord(group) || !Array.isArray(group.conditions)) return group;
    const conditions = group.conditions.flatMap((condition: unknown) => {
      if (!isRecord(condition) || condition.field !== 'property') return [condition];
      if (gone(condition.propertyId)) return [];
      const options = typeof condition.propertyId === 'string' ? optionIds(condition.propertyId) : null;
      if (options === null) return [condition];
      const next: Record<string, unknown> = { ...condition };
      if (typeof next.value === 'string' && (next.op === 'is' || next.op === 'is-not' || next.op === 'has') && !options.has(next.value)) return [];
      if (Array.isArray(next.values)) {
        const kept = next.values.filter((v: unknown) => typeof v === 'string' && options.has(v));
        if (kept.length === 0) return [];
        next.values = kept;
      }
      return [next];
    });
    return { ...group, conditions };
  });
  if (raw.filters !== undefined) out.filters = prunedFilters;
  if (Array.isArray(raw.sorts)) out.sorts = raw.sorts.filter((sort: unknown) => !(isRecord(sort) && sort.by === 'property' && gone(sort.propertyId)));
  if (isRecord(raw.group) && gone(raw.group.propertyId)) delete out.group;
  if (Array.isArray(raw.visibleProperties)) out.visibleProperties = raw.visibleProperties.filter((id: unknown) => !gone(id));
  return out;
}

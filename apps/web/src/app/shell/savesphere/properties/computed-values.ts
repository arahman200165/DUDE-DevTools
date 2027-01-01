import type { SaveSpherePropertyDef, SaveSphereQueryComputedValue } from '@dude-devtools/contracts/hub';
import { toFormulaTypeDefs } from '@dude-devtools/savesphere';
import {
  compileSchema, createMemo, evaluateProperty, type CompiledProperty, type ErrorCode, type FormulaHost, type Ty, type TypeDef, type Value,
} from '@dude-devtools/savesphere-formula';
import { mapLimit } from './map-limit';
import { EMPTY_TEXT } from './property-values';

/**
 * Computed values of one item, read-only (32-SS5, Milestone 1010; PD-244, PD-245): the formula and rollup properties of the item's type, evaluated HERE from the values this page holds with the portable
 * engine (`@dude-devtools/savesphere-formula`, no `eval`, bounded steps). A computed value is never stored, never synced and never written; the Hub is asked only for the stored values of the related items
 * a rollup reads (the engine is synchronous, so the reads run in rounds: evaluate, fetch what was missing, evaluate again, at most `MAX_ROUNDS`, and `ITEM_BUDGET` related items in all). A value that needs
 * more than the budget is reported as incomplete, never computed from a partial read. One memo per round, so a nested property is evaluated once. Pure but for the injected `loadItem` and `now`.
 */

export type ComputedView =
  | { readonly status: 'value'; readonly text: string; readonly list: readonly string[] | null }
  | { readonly status: 'error'; readonly code: ErrorCode | 'unreadable'; readonly label: string; readonly message: string }
  | { readonly status: 'incomplete'; readonly text: string };

/** The stored values of another item (a property id to the raw stored value), or `'missing'` when the item no longer exists. */
export type ItemRead = ReadonlyMap<string, unknown> | 'missing';

export const MAX_ROUNDS = 8;
/** Related items read per page (a relation holds at most 100, and a rollup of a rollup reaches further; past this the value is reported incomplete). */
export const ITEM_BUDGET = 300;
export const FETCH_CONCURRENCY = 6;
export const LIST_PREVIEW_MAX = 50;

export const ERROR_LABELS: Readonly<Record<ErrorCode | 'unreadable', string>> = {
  'too-long': 'Formula too long', syntax: 'Formula syntax error', depth: 'Formula nested too deeply', type: 'Type mismatch', 'unknown-fn': 'Unknown function',
  'unknown-prop': 'Reads a property that does not exist', 'unknown-var': 'Unknown name', cycle: 'Dependency cycle', 'rollup-depth': 'Rollups chained too deep',
  broken: 'Reads a property that is broken', schema: 'Definition not valid', steps: 'Too many steps', size: 'Result too large', 'div-zero': 'Division by zero',
  range: 'Number out of range', fanout: 'Too many related items', 'bad-value': 'A stored value does not fit its property', internal: 'Internal error',
  unreadable: 'Related items could not be read',
};

export const INCOMPLETE_TEXT = `Not computed: it reads more related items than one page reads (${ITEM_BUDGET}).`;

export const REFERRERS_TEXT = 'Not computed: the items that link here are counted by the Hub, which could not be read.';

const DAY_MS = 86_400_000;
const pad = (n: number): string => String(n).padStart(2, '0');

/** A date value (epoch milliseconds, UTC) as text: the date, or the date and time when it is not midnight. */
export function formatEpoch(ms: number): string {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return String(ms);
  const day = date.toISOString().slice(0, 10);
  return ms % DAY_MS === 0 ? day : `${day} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
}

function formatScalar(value: Value, ty: Ty): string {
  if (value === null) return EMPTY_TEXT;
  if (typeof value === 'number') return ty.t === 'date' ? formatEpoch(value) : String(value);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'string') return value;
  return value.map((entry) => formatScalar(entry, ty.t === 'list' ? ty.of : ty)).join(', ');
}

/** A computed value in plain words: a list is cut at `LIST_PREVIEW_MAX` entries, an empty number or date reads `empty`. */
export function formatComputed(value: Value, ty: Ty): ComputedView & { status: 'value' } {
  if (Array.isArray(value)) {
    const element = ty.t === 'list' ? ty.of : ty;
    const shown = value.slice(0, LIST_PREVIEW_MAX).map((entry) => formatScalar(entry, element));
    if (value.length > LIST_PREVIEW_MAX) shown.push(`and ${value.length - LIST_PREVIEW_MAX} more`);
    return { status: 'value', text: value.length === 0 ? EMPTY_TEXT : shown.join(', '), list: shown };
  }
  return { status: 'value', text: formatScalar(value, ty), list: null };
}

/** A value the Hub worked out (Milestone 1097), in the words this page uses. A date arrives as ISO-8601 text. */
export function formatHubValue(result: SaveSphereQueryComputedValue): ComputedView {
  if (!result.ok) {
    const code = Object.prototype.hasOwnProperty.call(ERROR_LABELS, result.code) ? (result.code as ErrorCode) : 'internal';
    return { status: 'error', code, label: ERROR_LABELS[code], message: result.message ?? ERROR_LABELS[code] };
  }
  const scalar = (value: string | number | boolean | null): string => {
    if (value === null) return EMPTY_TEXT;
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return formatEpoch(Date.parse(value));
    return String(value);
  };
  const value = result.value;
  if (!Array.isArray(value)) return { status: 'value', text: scalar(value), list: null };
  const shown = value.slice(0, LIST_PREVIEW_MAX).map(scalar);
  if (value.length > LIST_PREVIEW_MAX) shown.push(`and ${value.length - LIST_PREVIEW_MAX} more`);
  return { status: 'value', text: value.length === 0 ? EMPTY_TEXT : shown.join(', '), list: shown };
}

export interface ComputeInput {
  readonly itemId: string;
  readonly typeId: string;
  /** Every definition loaded so far, of every type (a rollup reaches the target type's). */
  readonly defs: readonly SaveSpherePropertyDef[];
  /** The stored values of the open item, by property id. */
  readonly own: ReadonlyMap<string, unknown>;
  /** Reads the stored values of a related item (rejects when the Hub cannot be reached). */
  readonly loadItem: (itemId: string) => Promise<ItemRead>;
  /** The live items that link to `itemId` through a relation (a reverse rollup). Absent on Hub web, where such a value is left `incomplete` for the Hub to work out. */
  readonly loadReferrers?: (relationPropertyId: string, itemId: string) => Promise<readonly string[]>;
  readonly now: () => number;
}

/** The engine's type definitions for the loaded definitions, with an empty type for every relation target that has no definition (a type with no property is still a type). */
export function engineTypes(defs: readonly SaveSpherePropertyDef[]): TypeDef[] {
  const types = toFormulaTypeDefs(defs as unknown as Parameters<typeof toFormulaTypeDefs>[0]) as TypeDef[];
  const known = new Set(types.map((type) => type.id));
  for (const type of [...types]) {
    for (const prop of type.props) {
      if (prop.kind === 'relation' && typeof prop.targetType === 'string' && !known.has(prop.targetType)) {
        known.add(prop.targetType);
        types.push({ id: prop.targetType, props: [] });
      }
    }
  }
  return types;
}

const unreadable = (): ComputedView => ({ status: 'error', code: 'unreadable', label: ERROR_LABELS.unreadable, message: 'The Hub could not be reached, so the related items were not read. Retry when it is.' });

/** The computed properties of the item's type, each as a `ComputedView`, keyed by property id. A property the engine refused at compile time shows its own typed error. */
export async function computeProperties(input: ComputeInput): Promise<ReadonlyMap<string, ComputedView>> {
  const computed = input.defs.filter((def) => def.typeId === input.typeId && def.deletedAt === null && def.conflictOf === null && (def.kind === 'formula' || def.kind === 'rollup'));
  const out = new Map<string, ComputedView>();
  if (computed.length === 0) return out;

  const compiled = compileSchema(engineTypes(input.defs));
  const targets: { id: string; property: CompiledProperty }[] = [];
  for (const def of computed) {
    const property = compiled.schema.get(input.typeId, def.id);
    if (property !== undefined) targets.push({ id: def.id, property });
    else {
      const error = compiled.errors.find((candidate) => candidate.typeId === input.typeId && candidate.prop === def.id);
      out.set(def.id, error === undefined
        ? { status: 'error', code: 'broken', label: ERROR_LABELS.broken, message: 'This property could not be compiled.' }
        : { status: 'error', code: error.code, label: ERROR_LABELS[error.code], message: error.message });
    }
  }
  if (targets.length === 0) return out;

  const known = new Map<string, ItemRead>([[input.itemId, input.own]]);
  const now = input.now();
  const referrers = new Map<string, readonly string[]>();
  let budget = ITEM_BUDGET;

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const needed = new Set<string>();
    const neededReferrers = new Map<string, [string, string]>();
    const read = (itemId: string): ItemRead | undefined => {
      const found = known.get(itemId);
      if (found === undefined) {
        needed.add(itemId);
      }
      return found;
    };
    const host: FormulaHost = {
      getReferrers(itemId, relation) {
        if (known.get(itemId) === 'missing') return undefined;
        const key = `${relation.id}\u0000${itemId}`;
        const found = referrers.get(key);
        if (found === undefined) neededReferrers.set(key, [relation.id, itemId]);
        return found ?? [];
      },
      getValue(itemId, property) {
        const found = read(itemId);
        if (found === undefined) return null;
        return found === 'missing' ? undefined : (found.get(property.id) ?? null);
      },
      getRelated(itemId, property) {
        const found = read(itemId);
        if (found === undefined) return [];
        if (found === 'missing') return undefined;
        const value = found.get(property.id);
        return Array.isArray(value) ? (value as string[]) : [];
      },
      now: () => now,
    };
    const memo = createMemo();
    const results = new Map<string, ReturnType<typeof evaluateProperty>>();
    for (const target of targets) {
      results.set(target.id, evaluateProperty(host, target.property, input.itemId, { memo }));
    }
    const wanted = [...needed].filter((id) => !known.has(id));
    const fetching = wanted.slice(0, Math.max(0, budget));
    if (neededReferrers.size > 0 && input.loadReferrers === undefined) {
      for (const target of targets) out.set(target.id, { status: 'incomplete', text: REFERRERS_TEXT });
      return out;
    }
    const settled = wanted.length === 0 && neededReferrers.size === 0;
    if (!settled && ((fetching.length > 0 || neededReferrers.size > 0) && round < MAX_ROUNDS - 1)) {
      budget -= fetching.length;
      try {
        const lists = await mapLimit([...neededReferrers.values()], FETCH_CONCURRENCY, ([relationId, itemId]) => input.loadReferrers!(relationId, itemId));
        [...neededReferrers.keys()].forEach((key, index) => referrers.set(key, lists[index] as readonly string[]));
        const loaded = await mapLimit(fetching, FETCH_CONCURRENCY, (id) => input.loadItem(id));
        fetching.forEach((id, index) => known.set(id, loaded[index] as ItemRead));
      } catch {
        for (const target of targets) out.set(target.id, unreadable());
        return out;
      }
      continue;
    }
    for (const target of targets) {
      const result = results.get(target.id)!;
      if (!settled) out.set(target.id, { status: 'incomplete', text: INCOMPLETE_TEXT });
      else if (result.ok) out.set(target.id, formatComputed(result.value, result.type));
      else out.set(target.id, { status: 'error', code: result.error.code, label: ERROR_LABELS[result.error.code], message: result.error.message });
    }
    return out;
  }
  for (const target of targets) out.set(target.id, { status: 'incomplete', text: INCOMPLETE_TEXT });
  return out;
}

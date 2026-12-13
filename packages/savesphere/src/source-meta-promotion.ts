import { createPropertyRecord, setPropertyKey } from './property-merge.js';
import { splitOptionNames } from './property-migration.js';
import { propertyValuesEqual, selectOptionsOf, validatePropertyValue } from './property-value.js';
import { isComputedPropertyKind, structureNameKey } from './structure.js';
import type { ItemPropertyValue, PropertyConfig, PropertyDefKind } from './structure.js';

/**
 * The `source_meta` promotion planner (32-SS5, Milestone 1007, PD-244). The SS3 capture and import paths keep front-matter keys and import metadata in `items.source_meta` (JSON); once properties exist, a key
 * whose name matches a property of the item's type (case-insensitively, over every letter) is COPIED into that property, and the rest stay, shown read-only under the item. The job (`structure.promote-source-meta`)
 * is idempotent and `source_meta` is NEVER changed or deleted: this planner only answers what to write.
 *
 * - a key promotes only through `validatePropertyValue`, so a promoted value is exactly as valid as an edit; a value that does not fit (text for a number, a name that is not an option, a malformed date) is
 *   `skipped` with its code and its key stays in `remaining`;
 * - light coercion first, because front matter is loosely typed: a numeric or boolean string for a number or checkbox, a name (or ID) for a select option, an array or comma-separated names for a multi-select,
 *   a number or boolean for text;
 * - a property that already has a value is never overwritten (`existing`), which is also what makes a second run a no-op;
 * - two keys that match the same property (`Status` and `status`): the first in code-unit order promotes, the other stays;
 * - a formula or a rollup never receives a value; an own `__proto__` key is an ordinary key (every result is built with a null prototype).
 */

export interface PromotionPropertyDef { id: string; name: string; kind: PropertyDefKind; config: PropertyConfig | Record<string, unknown>; deletedAt?: string | null }

export const PROMOTION_SKIP_CODES = ['already-set', 'invalid-value', 'duplicate-key', 'computed-kind'] as const;
export type PromotionSkipCode = (typeof PROMOTION_SKIP_CODES)[number];

export interface PromotionSkip { key: string; propertyId: string; code: PromotionSkipCode }
export interface PromotedProperty { key: string; propertyId: string; value: ItemPropertyValue }

export interface SourceMetaPromotion {
  /** The values to write, in property definition order (a property that already holds the value is not listed). */
  properties: PromotedProperty[];
  /** The keys that stay in `source_meta` and are shown read-only: everything not promoted, with its value. Null-prototype. */
  remaining: Record<string, unknown>;
  /** The keys whose value a property now holds (their `source_meta` entries are kept): promoted by this run, or already promoted by an earlier one. */
  promotedKeys: string[];
  /** Keys that matched a property but did not promote, and why. */
  skipped: PromotionSkip[];
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The candidate a loosely typed front-matter value offers for a property, before validation. */
export function coerceSourceValue(def: PromotionPropertyDef, raw: unknown): unknown {
  switch (def.kind) {
    case 'text':
      return typeof raw === 'number' || typeof raw === 'boolean' ? String(raw) : raw;
    case 'number': {
      if (typeof raw !== 'string' || raw.trim().length === 0) return raw;
      const n = Number(raw.trim());
      return Number.isFinite(n) ? n : raw;
    }
    case 'checkbox': {
      if (typeof raw !== 'string') return raw;
      const word = raw.trim().toLowerCase();
      return word === 'true' || word === 'yes' ? true : word === 'false' || word === 'no' ? false : raw;
    }
    case 'date': {
      // A YAML date may arrive as a full ISO instant with a zone; keep a plain date and let the validator judge the rest.
      return typeof raw === 'string' ? raw.trim() : raw;
    }
    case 'select': {
      if (typeof raw !== 'string') return raw;
      const options = selectOptionsOf(def.config);
      const byId = options.find((option) => option.id === raw);
      const key = structureNameKey(raw);
      return (byId ?? options.find((option) => structureNameKey(option.name) === key))?.id ?? raw;
    }
    case 'multi-select': {
      const names = Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === 'string') : typeof raw === 'string' ? splitOptionNames(raw) : null;
      if (names === null) return raw;
      const options = selectOptionsOf(def.config);
      const ids: string[] = [];
      for (const name of names) {
        const key = structureNameKey(name);
        const option = options.find((candidate) => candidate.id === name) ?? options.find((candidate) => structureNameKey(candidate.name) === key);
        if (option === undefined) return raw;
        if (!ids.includes(option.id)) ids.push(option.id);
      }
      return ids;
    }
    default:
      return raw;
  }
}

/**
 * Plans the promotion of one item's `source_meta`. `typeDefs` are the property definitions of the item's TYPE (a deleted one is ignored); `existing` maps property IDs to the values the item already holds
 * (read through own keys only). `sourceMeta` may be null or any JSON (a non-object promotes nothing).
 */
export function planSourceMetaPromotion(typeDefs: readonly PromotionPropertyDef[], sourceMeta: unknown, existing?: Readonly<Record<string, unknown>> | null): SourceMetaPromotion {
  const remaining = createPropertyRecord<unknown>();
  const result: SourceMetaPromotion = { properties: [], remaining, promotedKeys: [], skipped: [] };
  if (!isRecord(sourceMeta)) return result;
  const keys = Object.keys(sourceMeta).sort(compareText);

  const byName = new Map<string, PromotionPropertyDef>();
  for (const def of typeDefs) {
    if (def.deletedAt !== undefined && def.deletedAt !== null) continue;
    const key = structureNameKey(def.name);
    if (!byName.has(key)) byName.set(key, def);
  }
  const holds = (propertyId: string): boolean => existing !== undefined && existing !== null && Object.prototype.hasOwnProperty.call(existing, propertyId) && existing[propertyId] !== undefined && existing[propertyId] !== null;

  const claimed = new Set<string>();
  const promoted = new Map<string, PromotedProperty>();
  for (const key of keys) {
    const raw = Object.getOwnPropertyDescriptor(sourceMeta, key)?.value as unknown;
    const def = byName.get(structureNameKey(key));
    const keep = (): void => setPropertyKey(remaining, key, raw);
    if (def === undefined) {
      keep();
      continue;
    }
    if (isComputedPropertyKind(def.kind)) {
      result.skipped.push({ key, propertyId: def.id, code: 'computed-kind' });
      keep();
      continue;
    }
    if (claimed.has(def.id)) {
      result.skipped.push({ key, propertyId: def.id, code: 'duplicate-key' });
      keep();
      continue;
    }
    const checked = validatePropertyValue(def, coerceSourceValue(def, raw));
    if (holds(def.id)) {
      // A second run: a value that already IS this key's promoted value stays promoted (nothing to write); one the owner has since changed leaves the key in `remaining`.
      if (checked.ok && propertyValuesEqual(checked.value, existing![def.id] as ItemPropertyValue)) {
        claimed.add(def.id);
        result.promotedKeys.push(key);
      } else {
        result.skipped.push({ key, propertyId: def.id, code: 'already-set' });
        keep();
      }
      continue;
    }
    if (!checked.ok) {
      result.skipped.push({ key, propertyId: def.id, code: 'invalid-value' });
      keep();
      continue;
    }
    claimed.add(def.id);
    promoted.set(def.id, { key, propertyId: def.id, value: checked.value });
    result.promotedKeys.push(key);
  }
  // Definition order for the writes, so the job's output is stable.
  for (const def of typeDefs) {
    const entry = promoted.get(def.id);
    if (entry !== undefined) result.properties.push(entry);
  }
  return result;
}

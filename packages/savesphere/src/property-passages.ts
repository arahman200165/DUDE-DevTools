import { PROPERTY_PASSAGE_MAX_LENGTH } from './limits.js';
import { selectOptionsOf } from './property-value.js';
import { isPropertyKind } from './structure.js';
import type { ItemPropertyValue, PropertyConfig, PropertyDefKind } from './structure.js';

/**
 * Property passages for search (32-SS5, Milestone 1007, PD-244: "Property values enter FTS as a `property` passage kind with the property name, so 'status: done' and text values are searchable"). Pure: the
 * Hub (and a replica that indexes locally) decides where the lines go and never calls this for a vault item.
 *
 * One line per stored, searchable value, `"<Name>: <text>"`, in definition order:
 * - `text`, `url` and `date`: the value; `number`: its decimal text; `select`: the option NAME (an ID the definition no longer holds is skipped); `multi-select`: the names joined by `, `;
 * - `checkbox`: `"<Name>: yes"` when checked, and NO line when unchecked (an unchecked box says nothing to search for);
 * - `relation`: no line, because the related items' titles are indexed as their own items and the link is the `property` link (PD-244); a formula or rollup: no line, because a computed value is never stored;
 * - a line is cut at `PROPERTY_PASSAGE_MAX_LENGTH` characters (the value is cut, never refused).
 */

export interface PassagePropertyDef { id: string; name: string; kind: PropertyDefKind; config: PropertyConfig | Record<string, unknown>; position?: number; deletedAt?: string | null }

export interface PropertyPassage { propertyId: string; name: string; text: string }

const hasOwn = (record: object, key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);

/** The value of `propertyId` in a record or map of values, read through own keys only. */
function valueOf(values: Readonly<Record<string, ItemPropertyValue>> | ReadonlyMap<string, ItemPropertyValue>, propertyId: string): ItemPropertyValue | undefined {
  if (values instanceof Map) return values.get(propertyId);
  return hasOwn(values, propertyId) ? (values as Readonly<Record<string, ItemPropertyValue>>)[propertyId] : undefined;
}

/** The searchable text of one value (without the name), or null when it has none. */
export function propertyPassageText(def: PassagePropertyDef, value: ItemPropertyValue): string | null {
  if (!isPropertyKind(def.kind)) return null;
  switch (def.kind) {
    case 'text':
    case 'url':
    case 'date':
      return typeof value === 'string' && value.length > 0 ? value : null;
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? String(value) : null;
    case 'checkbox':
      return value === true ? 'yes' : null;
    case 'select': {
      if (typeof value !== 'string') return null;
      return selectOptionsOf(def.config).find((option) => option.id === value)?.name ?? null;
    }
    case 'multi-select': {
      if (!Array.isArray(value)) return null;
      const options = selectOptionsOf(def.config);
      const names = value.map((id) => options.find((option) => option.id === id)?.name).filter((name): name is string => name !== undefined);
      return names.length === 0 ? null : names.join(', ');
    }
    case 'relation':
      return null;
  }
}

/** The passages of an item's property values, in definition order (`position`, then the order given). */
export function propertyPassages(defs: readonly PassagePropertyDef[], values: Readonly<Record<string, ItemPropertyValue>> | ReadonlyMap<string, ItemPropertyValue>): PropertyPassage[] {
  const ordered = defs.map((def, index) => ({ def, index })).sort((a, b) => (a.def.position ?? a.index) - (b.def.position ?? b.index) || a.index - b.index);
  const out: PropertyPassage[] = [];
  for (const { def } of ordered) {
    if (def.deletedAt !== undefined && def.deletedAt !== null) continue;
    const value = valueOf(values, def.id);
    if (value === undefined) continue;
    const body = propertyPassageText(def, value);
    if (body === null) continue;
    out.push({ propertyId: def.id, name: def.name, text: `${def.name}: ${body}`.slice(0, PROPERTY_PASSAGE_MAX_LENGTH) });
  }
  return out;
}

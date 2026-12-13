import { PROPERTY_TEXT_MAX_LENGTH, PROPERTY_URL_MAX_LENGTH, RELATIONS_PER_PROPERTY_MAX, SELECT_OPTIONS_MAX } from './limits.js';
import { isItemId } from './ids.js';
import { isComputedPropertyKind, isOptionId, isPropertyDate, isPropertyKind } from './structure.js';
import type { ItemPropertyValue, PropertyConfig, PropertyDefKind, PropertyKind, SelectOption } from './structure.js';

/**
 * Property value validation (32-SS5, Milestone 1007, PD-244). The ONE validator every write path runs: the Hub route, the replica apply, an import and the `source_meta` promotion. It is pure; whether an item or a
 * type exists is answered by the caller's `PropertyValueContext`.
 *
 * - `text` 1 to 10,000 characters (an empty string is a CLEAR, never a stored value); `url` an absolute `http:`, `https:` or `mailto:` URL of at most 2,048 characters; `number` finite (`-0` is stored as `0`);
 * - `checkbox` a boolean; `date` a calendar date (`YYYY-MM-DD`) and, when the definition has `includeTime`, also a UTC instant (`YYYY-MM-DDTHH:MM:SS[.sss]Z`);
 * - `select` the ID of an option the definition holds; `multi-select` at most 100 option IDs of the definition (a repeated ID is removed, the first occurrence keeps its place);
 * - `relation` at most 100 distinct item IDs (a repeated ID is removed), each of the configured target type when the context can tell.
 * - A formula or a rollup is COMPUTED (PD-245): a value for one is always refused, so none is ever stored or synced.
 */

export const PROPERTY_VALUE_ERROR_CODES = [
  'computed-kind', 'wrong-type', 'empty', 'too-long', 'not-finite', 'invalid-url', 'invalid-date', 'unknown-option', 'too-many', 'invalid-id', 'unknown-item', 'wrong-target-type',
] as const;
export type PropertyValueErrorCode = (typeof PROPERTY_VALUE_ERROR_CODES)[number];

export type PropertyValueResult = { ok: true; value: ItemPropertyValue } | { ok: false; code: PropertyValueErrorCode; message: string };

/** The part of a definition a value is validated against. */
export interface PropertyValueDef { kind: PropertyDefKind; config: PropertyConfig | Record<string, unknown> }

export interface PropertyValueContext {
  /**
   * The type row ID of an item (`itemTypeRowId`), `null` for an item that exists but has no type row (never for a note-like item), `undefined` for an unknown item. Without it a relation is checked for shape only.
   */
  typeRowOfItem?: (itemId: string) => string | null | undefined;
}

export const PROPERTY_URL_SCHEMES: readonly string[] = ['http:', 'https:', 'mailto:'];

const refuse = (code: PropertyValueErrorCode, message: string): PropertyValueResult => ({ ok: false, code, message });
const accept = (value: ItemPropertyValue): PropertyValueResult => ({ ok: true, value });

/** The URL text a `url` property keeps (trimmed), or null: an absolute `http`, `https` or `mailto` URL with a host (or a mailbox), no whitespace or control character, at most 2,048 characters. */
export function normalizePropertyUrl(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const text = input.trim();
  if (text.length === 0 || text.length > PROPERTY_URL_MAX_LENGTH || /[\s\u0000-\u001f\u007f]/.test(text)) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (!PROPERTY_URL_SCHEMES.includes(url.protocol)) return null;
  if (url.protocol === 'mailto:') return url.pathname.length > 0 && url.pathname !== '@' ? text : null;
  return url.hostname.length > 0 ? text : null;
}

/** The options of a select or multi-select definition (an unreadable config has none). */
export function selectOptionsOf(config: PropertyValueDef['config']): readonly SelectOption[] {
  const options = (config as { options?: unknown }).options;
  return Array.isArray(options) ? (options as SelectOption[]) : [];
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export function validatePropertyValue(def: PropertyValueDef, value: unknown, context: PropertyValueContext = {}): PropertyValueResult {
  if (isComputedPropertyKind(def.kind)) return refuse('computed-kind', 'A formula or rollup value is computed, never stored.');
  if (!isPropertyKind(def.kind)) return refuse('wrong-type', 'Unknown property kind.');
  const kind: PropertyKind = def.kind;
  switch (kind) {
    case 'text': {
      if (typeof value !== 'string') return refuse('wrong-type', 'A text value must be a string.');
      if (value.length === 0) return refuse('empty', 'An empty text is a cleared value.');
      return value.length > PROPERTY_TEXT_MAX_LENGTH ? refuse('too-long', `A text value holds at most ${PROPERTY_TEXT_MAX_LENGTH} characters.`) : accept(value);
    }
    case 'url': {
      if (typeof value !== 'string') return refuse('wrong-type', 'A URL value must be a string.');
      if (value.trim().length === 0) return refuse('empty', 'An empty URL is a cleared value.');
      if (value.trim().length > PROPERTY_URL_MAX_LENGTH) return refuse('too-long', `A URL holds at most ${PROPERTY_URL_MAX_LENGTH} characters.`);
      const url = normalizePropertyUrl(value);
      return url === null ? refuse('invalid-url', 'A URL must be an absolute http, https or mailto address.') : accept(url);
    }
    case 'number': {
      if (typeof value !== 'number') return refuse('wrong-type', 'A number value must be a number.');
      return Number.isFinite(value) ? accept(value === 0 ? 0 : value) : refuse('not-finite', 'A number must be finite.');
    }
    case 'checkbox':
      return typeof value === 'boolean' ? accept(value) : refuse('wrong-type', 'A checkbox value must be true or false.');
    case 'date': {
      if (typeof value !== 'string') return refuse('wrong-type', 'A date value must be a string.');
      if (!isPropertyDate(value)) return refuse('invalid-date', 'A date is YYYY-MM-DD, or a UTC instant ending in Z.');
      const includeTime = (def.config as { includeTime?: unknown }).includeTime === true;
      return DATE_ONLY.test(value) || includeTime ? accept(value) : refuse('invalid-date', 'This date property holds a calendar date without a time.');
    }
    case 'select': {
      if (typeof value !== 'string') return refuse('wrong-type', 'A select value must be an option ID.');
      return isOptionId(value) && selectOptionsOf(def.config).some((option) => option.id === value) ? accept(value) : refuse('unknown-option', 'The option does not exist on this property.');
    }
    case 'multi-select': {
      if (!Array.isArray(value)) return refuse('wrong-type', 'A multi-select value must be a list of option IDs.');
      if (value.length === 0) return refuse('empty', 'An empty list is a cleared value.');
      if (value.length > SELECT_OPTIONS_MAX * 4) return refuse('too-many', `A multi-select holds at most ${SELECT_OPTIONS_MAX} options.`);
      const known = new Set(selectOptionsOf(def.config).map((option) => option.id));
      const out: string[] = [];
      const seen = new Set<string>();
      for (const entry of value) {
        if (typeof entry !== 'string') return refuse('wrong-type', 'A multi-select value must be a list of option IDs.');
        if (!known.has(entry)) return refuse('unknown-option', 'An option does not exist on this property.');
        if (!seen.has(entry)) {
          seen.add(entry);
          out.push(entry);
        }
      }
      return out.length > SELECT_OPTIONS_MAX ? refuse('too-many', `A multi-select holds at most ${SELECT_OPTIONS_MAX} options.`) : accept(out);
    }
    case 'relation': {
      if (!Array.isArray(value)) return refuse('wrong-type', 'A relation value must be a list of item IDs.');
      if (value.length === 0) return refuse('empty', 'An empty list is a cleared value.');
      if (value.length > RELATIONS_PER_PROPERTY_MAX * 4) return refuse('too-many', `A relation holds at most ${RELATIONS_PER_PROPERTY_MAX} items.`);
      const target = (def.config as { targetTypeId?: unknown }).targetTypeId;
      const out: string[] = [];
      const seen = new Set<string>();
      for (const entry of value) {
        if (typeof entry !== 'string' || !isItemId(entry)) return refuse('invalid-id', 'A relation value must be a list of item IDs.');
        if (seen.has(entry)) continue;
        seen.add(entry);
        out.push(entry);
        if (context.typeRowOfItem !== undefined) {
          const row = context.typeRowOfItem(entry);
          if (row === undefined) return refuse('unknown-item', 'A related item does not exist.');
          if (typeof target === 'string' && row !== target) return refuse('wrong-target-type', 'A related item is not of the configured target type.');
        }
      }
      return out.length > RELATIONS_PER_PROPERTY_MAX ? refuse('too-many', `A relation holds at most ${RELATIONS_PER_PROPERTY_MAX} items.`) : accept(out);
    }
  }
}

/** True when `value` is acceptable for `def` (the result of `validatePropertyValue` without its message). */
export const isValidPropertyValue = (def: PropertyValueDef, value: unknown, context?: PropertyValueContext): boolean => validatePropertyValue(def, value, context).ok;

/** Structural equality of two property values (arrays compare element by element, in order). */
export function propertyValuesEqual(a: ItemPropertyValue | null, b: ItemPropertyValue | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((entry, index) => entry === b[index]);
  return false;
}

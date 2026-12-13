import type { SaveSpherePropertyDef } from '@dude-devtools/contracts/hub';
import {
  RELATIONS_PER_PROPERTY_MAX, isComputedPropertyKind, normalizePropertyUrl, propertyValuesEqual, selectOptionsOf, validatePropertyValue,
  type DateTimeZoneRule, type ItemPropertyValue, type PropertyValueErrorCode,
} from '@dude-devtools/savesphere';
import { optionColorOf, OPTION_DOT_CLASS } from '../types/property-model';

/**
 * The pure rules of the item property editors (32-SS5, Milestone 1010; PD-244): which editor a kind gets, how a stored value becomes what an input shows and back, validation through the portable
 * `validatePropertyValue` (the one validator every write path runs), the plain-words display of a value, and the safe form of a URL. No signal, no Hub. Every sentence is fixed text; an item title, an option
 * name or a value is data and is shown in its own element, never spliced into a sentence the owner has to trust.
 */

type Def = SaveSpherePropertyDef;
export type StoredValue = ItemPropertyValue;

/** The editors, one per stored kind. A formula or rollup has none: it is computed and read-only. */
export type EditorKind = 'text' | 'number' | 'checkbox' | 'date' | 'select' | 'multi-select' | 'url' | 'relation';

export const isEditable = (def: Pick<Def, 'kind'>): boolean => !isComputedPropertyKind(def.kind);
export const editorKindOf = (def: Pick<Def, 'kind'>): EditorKind | null => (isComputedPropertyKind(def.kind) ? null : (def.kind as EditorKind));

export const RELATION_LIMIT = RELATIONS_PER_PROPERTY_MAX;
export const EMPTY_TEXT = 'empty';

// ---- Validation -------------------------------------------------------------------------------------------------------------------------------------

/** Fixed sentences for the refusals of `validatePropertyValue` (the portable messages say what the rule is; these say what to do). */
export const VALUE_ERROR_TEXT: Readonly<Record<PropertyValueErrorCode, string>> = {
  'computed-kind': 'A formula or rollup is computed, so it cannot be edited.',
  'wrong-type': 'That is not the right kind of value for this property.',
  empty: 'Clear the property instead of saving an empty value.',
  'too-long': 'That is too long. Text holds up to 10,000 characters and a URL up to 2,048.',
  'not-finite': 'Enter a number that is not too large or too small.',
  'invalid-url': 'Enter a full web address starting with http://, https:// or mailto:.',
  'invalid-date': 'Enter a valid date.',
  'unknown-option': 'That option no longer exists on this property.',
  'too-many': 'That is more than the property can hold.',
  'invalid-id': 'That item is not valid.',
  'unknown-item': 'That item no longer exists.',
  'wrong-target-type': 'That item is not of the type this relation points to.',
};

export type CommitResult = { readonly ok: true; readonly value: StoredValue | null } | { readonly ok: false; readonly message: string };

/** A definition as the portable helpers take it (the wire `config` is a closed object union; they read it by key). */
const portable = (def: Pick<Def, 'config'> & { kind?: Def['kind'] }): { kind: Def['kind']; config: Record<string, unknown> } => ({ kind: def.kind ?? 'text', config: def.config as Record<string, unknown> });

const dateRule = (def: Pick<Def, 'config'>): { includeTime: boolean; timeZone: DateTimeZoneRule } => {
  const config = def.config as { includeTime?: unknown; timeZone?: unknown };
  return { includeTime: config.includeTime === true, timeZone: config.timeZone === 'utc' || config.timeZone === 'floating' ? config.timeZone : 'owner' };
};

const isBlank = (value: unknown): boolean =>
  value === null || value === undefined || (typeof value === 'string' && value.trim() === '') || (Array.isArray(value) && value.length === 0);

/**
 * What an editor hands over (the raw input: text from a box, a boolean, a list) becomes a value to write or `null` to clear, or a refusal. Blank input clears (text is not trimmed, so spaces inside text are
 * kept; a text of only spaces counts as blank). A date with a time is converted from the input's wall-clock time to the UTC instant the Hub stores (`dateFromInput`).
 */
export function commitValue(def: Pick<Def, 'kind' | 'config'>, input: unknown): CommitResult {
  if (isComputedPropertyKind(def.kind)) return { ok: false, message: VALUE_ERROR_TEXT['computed-kind'] };
  if (def.kind !== 'checkbox' && isBlank(input)) return { ok: true, value: null };
  let raw: unknown = input;
  if (def.kind === 'number' && typeof input === 'string') {
    const parsed = Number(input.trim().replace(',', '.'));
    if (!Number.isFinite(parsed)) return { ok: false, message: VALUE_ERROR_TEXT['not-finite'] };
    raw = parsed;
  }
  if (def.kind === 'date' && typeof input === 'string') raw = dateFromInput(def, input);
  const checked = validatePropertyValue(portable(def), raw);
  return checked.ok ? { ok: true, value: checked.value } : { ok: false, message: VALUE_ERROR_TEXT[checked.code] };
}

// ---- Dates ----------------------------------------------------------------------------------------------------------------------------------------

const pad = (n: number): string => String(n).padStart(2, '0');
const INSTANT = /^\d{4}-\d{2}-\d{2}T/;

/**
 * What a date input shows for a stored value: `YYYY-MM-DD` for a date property, `YYYY-MM-DDTHH:mm` for one with a time. A stored instant is shown in the owner's local time for the `owner` rule and as the
 * stored UTC time for `utc` and `floating` (PD-244: UTC until the owner time-zone rule is built). A calendar date stored in a property that now has a time shows at midnight.
 */
export function dateInputValue(def: Pick<Def, 'config'>, value: StoredValue | null): string {
  if (typeof value !== 'string' || value === '') return '';
  const rule = dateRule(def);
  if (!rule.includeTime) return value.slice(0, 10);
  if (!INSTANT.test(value)) return `${value.slice(0, 10)}T00:00`;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  if (rule.timeZone === 'owner') return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return value.slice(0, 16);
}

/** The inverse of `dateInputValue`: a date input's text becomes the stored form (an invalid text is returned as is, so validation refuses it with its own sentence). */
export function dateFromInput(def: Pick<Def, 'config'>, input: string): string {
  const text = input.trim();
  const rule = dateRule(def);
  if (!rule.includeTime) return text.slice(0, 10);
  const match = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?$/.exec(text);
  if (match === null) return text;
  const time = match[2] ?? '00:00';
  if (rule.timeZone !== 'owner') return `${match[1]}T${time}:00.000Z`;
  const local = new Date(`${match[1]}T${time}:00`);
  return Number.isNaN(local.getTime()) ? text : local.toISOString();
}

/** A date for reading: the calendar date, or the date and time with the zone said. */
export function formatDate(def: Pick<Def, 'config'>, value: string): string {
  const rule = dateRule(def);
  if (!rule.includeTime || !INSTANT.test(value)) return value.slice(0, 10);
  const shown = dateInputValue(def, value).replace('T', ' ');
  return rule.timeZone === 'owner' ? shown : `${shown} UTC`;
}

// ---- Display -------------------------------------------------------------------------------------------------------------------------------------

/** The title of a related item: a string, `null` for an item that no longer exists, `undefined` while it is not known yet. */
export type TitleLookup = (itemId: string) => string | null | undefined;

export const DELETED_ITEM = 'Deleted item';
export const UNKNOWN_OPTION = 'Removed option';
const TEXT_PREVIEW_MAX = 200;

export function optionName(def: Pick<Def, 'config'>, optionId: string): string {
  return selectOptionsOf(portable(def).config).find((option) => option.id === optionId)?.name ?? UNKNOWN_OPTION;
}

export function optionDotClass(def: Pick<Def, 'config'>, optionId: string): string | null {
  const color = optionColorOf(selectOptionsOf(portable(def).config).find((option) => option.id === optionId)?.color ?? null);
  return color === null ? null : OPTION_DOT_CLASS[color];
}

export const relationTitle = (lookup: TitleLookup, itemId: string): string => {
  const title = lookup(itemId);
  if (title === null) return DELETED_ITEM;
  if (title === undefined) return 'Item';
  return title.trim() === '' ? 'Untitled' : title;
};

/** The names a set value holds, one per entry (an option name or an item title), in order. */
export function setEntryNames(def: Pick<Def, 'kind' | 'config'>, value: readonly string[], lookup: TitleLookup): string[] {
  return def.kind === 'relation' ? value.map((id) => relationTitle(lookup, id)) : value.map((id) => optionName(def, id));
}

/** A value in plain words, for a summary line (a bulk preview, a conflict): never markup, long text cut. */
export function formatValue(def: Pick<Def, 'kind' | 'config'>, value: StoredValue | null | undefined, lookup: TitleLookup = () => undefined): string {
  if (value === null || value === undefined) return EMPTY_TEXT;
  switch (def.kind) {
    case 'checkbox':
      return value === true ? 'Checked' : 'Not checked';
    case 'date':
      return typeof value === 'string' ? formatDate(def, value) : EMPTY_TEXT;
    case 'select':
      return typeof value === 'string' ? optionName(def, value) : EMPTY_TEXT;
    case 'multi-select':
    case 'relation':
      return Array.isArray(value) ? setEntryNames(def, value, lookup).join(', ') : EMPTY_TEXT;
    case 'number':
      return typeof value === 'number' ? String(value) : EMPTY_TEXT;
    default: {
      const text = String(value);
      return text.length > TEXT_PREVIEW_MAX ? `${text.slice(0, TEXT_PREVIEW_MAX)}…` : text;
    }
  }
}

/** The address a URL value opens, or null when it is not a safe `http`, `https` or `mailto` address (it is then shown as text and never made a link). */
export const safeHref = (value: StoredValue | null | undefined): string | null => (typeof value === 'string' ? normalizePropertyUrl(value) : null);

// ---- Equality and sets ----------------------------------------------------------------------------------------------------------------------------

export const sameValue = (a: StoredValue | null | undefined, b: StoredValue | null | undefined): boolean => propertyValuesEqual(a ?? null, b ?? null);

/** The entries of `a` that `b` does not hold. */
export const setMinus = (a: StoredValue | null | undefined, b: StoredValue | null | undefined): string[] => {
  const left = Array.isArray(a) ? (a as readonly string[]) : [];
  const right = new Set(Array.isArray(b) ? (b as readonly string[]) : []);
  return left.filter((entry) => !right.has(entry));
};

export const isSetKind = (def: Pick<Def, 'kind'>): boolean => def.kind === 'multi-select' || def.kind === 'relation';

/** The value a set holds after adding or removing one entry (`null`, a clear, when none is left). An entry already there is not added twice. */
export function toggleEntry(current: StoredValue | null | undefined, entry: string, present: boolean): string[] | null {
  const list = Array.isArray(current) ? (current as readonly string[]) : [];
  const next = present ? (list.includes(entry) ? [...list] : [...list, entry]) : list.filter((candidate) => candidate !== entry);
  return next.length === 0 ? null : next;
}

// ---- Imported metadata (`source_meta`) ----------------------------------------------------------------------------------------------------------

export const SOURCE_META_ROWS_MAX = 50;
const SOURCE_META_VALUE_MAX = 500;

export interface SourceMetaRow { readonly key: string; readonly value: string }

/** The remaining `source_meta` entries as read-only rows (keys sorted, at most `SOURCE_META_ROWS_MAX`; a value is plain text, an object or list as compact JSON, cut at 500 characters). */
export function sourceMetaRows(entries: Readonly<Record<string, unknown>>): { readonly rows: SourceMetaRow[]; readonly more: number } {
  const keys = Object.keys(entries).sort();
  const text = (value: unknown): string => {
    let out: string;
    if (value === null || value === undefined) out = EMPTY_TEXT;
    else if (typeof value === 'string') out = value;
    else if (typeof value === 'number' || typeof value === 'boolean') out = String(value);
    else {
      try {
        out = JSON.stringify(value) ?? EMPTY_TEXT;
      } catch {
        out = EMPTY_TEXT;
      }
    }
    return out.length > SOURCE_META_VALUE_MAX ? `${out.slice(0, SOURCE_META_VALUE_MAX)}…` : out;
  };
  return { rows: keys.slice(0, SOURCE_META_ROWS_MAX).map((key) => ({ key, value: text(Object.getOwnPropertyDescriptor(entries, key)?.value) })), more: Math.max(0, keys.length - SOURCE_META_ROWS_MAX) };
}

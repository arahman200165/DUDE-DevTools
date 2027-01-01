import { normalizePropertyUrl, propertyValuesEqual, selectOptionsOf, validatePropertyValue } from '@dude-devtools/savesphere/property-value';
import type { PropertyValueErrorCode } from '@dude-devtools/savesphere/property-value';
import { isComputedPropertyKind } from '@dude-devtools/savesphere/structure';
import type { ItemPropertyValue, PropertyDefRecord, SelectOption } from '@dude-devtools/savesphere/structure';
import type { ItemProperties } from './structure-port';

/**
 * Pure view-models of the Android item property panel (32-SS5, Milestone 1021; PD-244): which editor a kind gets, how a stored value reads in plain words, and how an input becomes a value to write through the
 * ONE portable validator (`validatePropertyValue`) every write path runs. A relation is picked from this device's items (Milestone 1108); a formula or rollup is computed and read-only. Every sentence is fixed; a title,
 * an option name or a value is data and is shown in its own element.
 */

export type EditorKind = 'text' | 'number' | 'checkbox' | 'date' | 'select' | 'multi-select' | 'url' | 'relation';
export const EMPTY_TEXT = 'empty';
export const DELETED_ITEM = 'Deleted item';
export const UNKNOWN_OPTION = 'Removed option';

export const VALUE_ERROR_TEXT: Readonly<Record<PropertyValueErrorCode, string>> = {
  'computed-kind': 'A formula or rollup is computed, so it cannot be edited.',
  'wrong-type': 'That is not the right kind of value for this property.',
  empty: 'Clear the property instead of saving an empty value.',
  'too-long': 'That is too long. Text holds up to 10,000 characters and a URL up to 2,048.',
  'not-finite': 'Enter a number that is not too large or too small.',
  'invalid-url': 'Enter a full web address starting with http://, https:// or mailto:.',
  'invalid-date': 'Enter a valid date, like 2026-12-21.',
  'unknown-option': 'That option no longer exists on this property.',
  'too-many': 'That is more than the property can hold.',
  'invalid-id': 'That item is not valid.',
  'unknown-item': 'That item no longer exists.',
  'wrong-target-type': 'That item is not of the type this relation points to.',
};

const portable = (def: Pick<PropertyDefRecord, 'kind' | 'config'>): { kind: PropertyDefRecord['kind']; config: Record<string, unknown> } => ({ kind: def.kind, config: def.config as unknown as Record<string, unknown> });

export function editorKindOf(def: Pick<PropertyDefRecord, 'kind'>): EditorKind | null {
  return isComputedPropertyKind(def.kind) ? null : (def.kind as EditorKind);
}

const dateRule = (def: Pick<PropertyDefRecord, 'config'>): { includeTime: boolean; timeZone: string } => {
  const config = def.config as unknown as { includeTime?: unknown; timeZone?: unknown };
  return { includeTime: config.includeTime === true, timeZone: config.timeZone === 'utc' || config.timeZone === 'floating' ? config.timeZone : 'owner' };
};
const pad = (n: number): string => String(n).padStart(2, '0');
const INSTANT = /^\d{4}-\d{2}-\d{2}T/;

/** What a date field shows for a stored value: `YYYY-MM-DD`, or `YYYY-MM-DD HH:mm` for an instant of a definition with a time (local time for the `owner` rule, the stored UTC time otherwise). */
export function dateInputValue(def: Pick<PropertyDefRecord, 'config'>, value: unknown): string {
  if (typeof value !== 'string' || value === '') return '';
  const rule = dateRule(def);
  if (!rule.includeTime) return value.slice(0, 10);
  if (!INSTANT.test(value)) return value.slice(0, 10);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  if (rule.timeZone === 'owner') return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return value.slice(0, 16).replace('T', ' ');
}

/** The inverse: a field's text becomes the stored form (an invalid text is returned as is, so validation refuses it with its own sentence). */
export function dateFromInput(def: Pick<PropertyDefRecord, 'config'>, input: string): string {
  const text = input.trim();
  const rule = dateRule(def);
  if (!rule.includeTime) return text.slice(0, 10);
  const match = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?$/.exec(text);
  if (match === null) return text;
  // No time typed: a calendar date (all day), which a date property with a time also holds.
  if (match[2] === undefined) return match[1] as string;
  const time = match[2];
  if (rule.timeZone !== 'owner') return `${match[1]}T${time}:00.000Z`;
  const local = new Date(`${match[1]}T${time}:00`);
  return Number.isNaN(local.getTime()) ? text : local.toISOString();
}

export const optionsOf = (def: Pick<PropertyDefRecord, 'config'>): readonly SelectOption[] => selectOptionsOf(def.config as unknown as Record<string, unknown>);

export const optionName = (def: Pick<PropertyDefRecord, 'config'>, optionId: string): string => optionsOf(def).find(option => option.id === optionId)?.name ?? UNKNOWN_OPTION;

export type TitleLookup = ReadonlyMap<string, string | null>;
const titleOf = (titles: TitleLookup, id: string): string => {
  const title = titles.get(id);
  if (title === null) return DELETED_ITEM;
  if (title === undefined) return 'Item';
  return title.trim() === '' ? 'Untitled' : title;
};

/** A value in plain words. Long text is cut for the summary. */
export function formatValue(def: Pick<PropertyDefRecord, 'kind' | 'config'>, value: unknown, titles: TitleLookup = new Map()): string {
  if (value === null || value === undefined) return EMPTY_TEXT;
  switch (def.kind) {
    case 'checkbox': return value === true ? 'Checked' : 'Not checked';
    case 'date': return typeof value === 'string' ? dateInputValue(def, value) : EMPTY_TEXT;
    case 'select': return typeof value === 'string' ? optionName(def, value) : EMPTY_TEXT;
    case 'multi-select': return Array.isArray(value) ? value.map(id => optionName(def, String(id))).join(', ') : EMPTY_TEXT;
    case 'relation': return Array.isArray(value) ? value.map(id => titleOf(titles, String(id))).join(', ') : EMPTY_TEXT;
    case 'number': return typeof value === 'number' ? String(value) : EMPTY_TEXT;
    default: { const text = String(value); return text.length > 200 ? `${text.slice(0, 200)}…` : text; }
  }
}

export const safeHref = (value: unknown): string | null => (typeof value === 'string' ? normalizePropertyUrl(value) : null);

const isBlank = (value: unknown): boolean => value === null || value === undefined || (typeof value === 'string' && value.trim() === '') || (Array.isArray(value) && value.length === 0);

export type CommitResult = { readonly ok: true; readonly value: ItemPropertyValue | null } | { readonly ok: false; readonly message: string };

/**
 * What an editor hands over (text from a box, a boolean, a list of option IDs) becomes a value to write or `null` to clear, or a refusal. Blank input clears; a number is read with `.` or `,`; a date with a time
 * is converted from the field's wall-clock time to the UTC instant that is stored.
 */
export function commitValue(def: Pick<PropertyDefRecord, 'kind' | 'config'>, input: unknown): CommitResult {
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

export const sameValue = (a: unknown, b: unknown): boolean => propertyValuesEqual((a ?? null) as ItemPropertyValue | null, (b ?? null) as ItemPropertyValue | null);

/** The value a set holds after adding or removing one entry (`null`, a clear, when none is left). */
export function toggleEntry(current: unknown, entry: string): string[] | null {
  const list = Array.isArray(current) ? (current as readonly string[]) : [];
  const next = list.includes(entry) ? list.filter(candidate => candidate !== entry) : [...list, entry];
  return next.length === 0 ? null : next;
}

export interface PropertyRowModel {
  readonly id: string;
  readonly name: string;
  readonly kind: PropertyDefRecord['kind'];
  readonly editor: EditorKind | null;
  readonly value: ItemPropertyValue | null;
  /** The value in words, or `empty`. */
  readonly text: string;
  /** Why the row cannot be edited, or null. */
  readonly readOnly: string | null;
  /** The draft a text-like editor starts with. */
  readonly draft: string;
  readonly options: readonly SelectOption[];
  readonly accessibilityLabel: string;
}

/** The rows of the panel: every live definition of the item's type in position order, with its stored value. A computed value is not stored, so a formula or rollup reads "computed". */
export function propertyRows(props: ItemProperties, titles: TitleLookup = new Map()): readonly PropertyRowModel[] {
  return props.defs.filter(def => def.deletedAt === null).map(def => {
    const stored = props.values.get(def.id)?.value ?? null;
    const editor = editorKindOf(def);
    const computed = isComputedPropertyKind(def.kind);
    const readOnly = computed ? 'Computed from other properties' : null;
    const text = computed ? 'Computed' : formatValue(def, stored, titles);
    const draft = stored === null ? '' : def.kind === 'date' ? dateInputValue(def, stored) : typeof stored === 'string' || typeof stored === 'number' ? String(stored) : '';
    return { id: def.id, name: def.name, kind: def.kind, editor, value: stored as ItemPropertyValue | null, text, readOnly, draft, options: def.kind === 'select' || def.kind === 'multi-select' ? optionsOf(def) : [], accessibilityLabel: `${def.name}: ${text}${readOnly === null ? '' : `. ${readOnly}`}` };
  });
}

/** The relation targets the rows show, for the title lookup (at most the first 40 are read). */
export function relationIds(props: ItemProperties): readonly string[] {
  const ids: string[] = [];
  for (const def of props.defs) if (def.kind === 'relation') { const value = props.values.get(def.id)?.value; if (Array.isArray(value)) ids.push(...(value as string[])); }
  return ids.slice(0, 40);
}

/** The type a relation points to, or null for any type. */
export const relationTargetOf = (def: Pick<PropertyDefRecord, 'config'>): string | null => {
  const target = (def.config as unknown as { targetTypeId?: unknown }).targetTypeId;
  return typeof target === 'string' && target !== '' ? target : null;
};

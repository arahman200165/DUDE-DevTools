import { OWNER_ITEM_TYPES_MAX, PROPERTIES_PER_TYPE_MAX } from './limits.js';
import { isCollectionId } from './ids.js';
import {
  isComputedPropertyKind, isPropertyDefKind, isValidItemTypeName, isValidItemTypeTemplate, isValidPropertyName, sanitizePropertyConfig, structureNameKey,
} from './structure.js';
import type { PropertyConfig, PropertyDefKind, SelectOption } from './structure.js';
import { selectOptionsOf } from './property-value.js';

/**
 * Validation of owner types and property definitions (32-SS5, Milestone 1007, PD-243, PD-244). Pure: the caller (the Hub service, a replica apply or an import) supplies the rows that exist and acts on the answer.
 * Every function returns the NORMALIZED value to store, or the list of issues (`field` and a closed `code`), never a thrown error.
 */

export const STRUCTURE_ERROR_CODES = [
  'invalid-name', 'duplicate-name', 'invalid-kind', 'invalid-config', 'invalid-icon', 'invalid-template', 'invalid-notebook', 'invalid-base-kind', 'limit-exceeded', 'builtin-protected',
  'kind-change-requires-preview', 'has-items', 'invalid-order', 'empty-patch',
] as const;
export type StructureErrorCode = (typeof STRUCTURE_ERROR_CODES)[number];

export interface StructureIssue { field: string; code: StructureErrorCode; message: string }
export type StructureValidation<T> = { ok: true; value: T } | { ok: false; issues: StructureIssue[] };

const fail = (field: string, code: StructureErrorCode, message: string): { ok: false; issues: StructureIssue[] } => ({ ok: false, issues: [{ field, code, message }] });

/** The fields of a stored definition the name rules need. A soft-deleted row and a conflict copy are outside the unique index (and the limits). */
export interface NamedStructureRow { id: string; name: string; deletedAt?: string | null; conflictOf?: string | null }

const isLive = (row: NamedStructureRow): boolean => (row.deletedAt === undefined || row.deletedAt === null) && (row.conflictOf === undefined || row.conflictOf === null);

/** Whether `name` is already used (case-insensitively, over every letter, not only ASCII) by a live row other than `exceptId`. */
export function isStructureNameTaken(name: string, existing: Iterable<NamedStructureRow>, exceptId?: string): boolean {
  const key = structureNameKey(name);
  for (const row of existing) if (row.id !== exceptId && isLive(row) && structureNameKey(row.name) === key) return true;
  return false;
}

// ---- Item types ------------------------------------------------------------------------------------------------------------------------------------

export interface ItemTypeRowLike extends NamedStructureRow { builtin: boolean }
export interface ItemTypeContext { existing: Iterable<ItemTypeRowLike> }

export interface ItemTypeInput { name: unknown; icon?: unknown; bodyTemplate?: unknown; defaultNotebookId?: unknown }
export interface ItemTypeValue { name: string; icon: string; bodyTemplate: string | null; defaultNotebookId: string | null }

const ICON_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function normalizeFields(input: { icon?: unknown; bodyTemplate?: unknown; defaultNotebookId?: unknown }, into: Partial<ItemTypeValue>, issues: StructureIssue[]): void {
  if (input.icon !== undefined) {
    if (input.icon === '' || (typeof input.icon === 'string' && ICON_RE.test(input.icon))) into.icon = input.icon;
    else issues.push({ field: 'icon', code: 'invalid-icon', message: 'An icon is a short name from the icon set.' });
  }
  if (input.bodyTemplate !== undefined) {
    if (input.bodyTemplate === null || input.bodyTemplate === '') into.bodyTemplate = null;
    else if (isValidItemTypeTemplate(input.bodyTemplate)) into.bodyTemplate = input.bodyTemplate;
    else issues.push({ field: 'bodyTemplate', code: 'invalid-template', message: 'A body template is Markdown text of at most 20,000 characters.' });
  }
  if (input.defaultNotebookId !== undefined) {
    if (input.defaultNotebookId === null || isCollectionId(input.defaultNotebookId)) into.defaultNotebookId = input.defaultNotebookId;
    else issues.push({ field: 'defaultNotebookId', code: 'invalid-notebook', message: 'The default notebook must be a notebook ID or null.' });
  }
}

/** The owner types (not built-in, not deleted, not a conflict copy) among `rows`. */
export function countOwnerTypes(rows: Iterable<ItemTypeRowLike>): number {
  let count = 0;
  for (const row of rows) if (!row.builtin && isLive(row)) count += 1;
  return count;
}

/** A new owner type (base kind `note`, PD-243): a valid and unused name, at most 100 owner types. */
export function validateItemTypeCreate(input: ItemTypeInput, context: ItemTypeContext): StructureValidation<ItemTypeValue> {
  const issues: StructureIssue[] = [];
  const existing = [...context.existing];
  if (!isValidItemTypeName(input.name)) return fail('name', 'invalid-name', 'A type name is 1 to 80 characters with no control characters.');
  const name = input.name.trim();
  if (isStructureNameTaken(name, existing)) issues.push({ field: 'name', code: 'duplicate-name', message: 'A type with this name already exists.' });
  if (countOwnerTypes(existing) >= OWNER_ITEM_TYPES_MAX) issues.push({ field: 'name', code: 'limit-exceeded', message: `At most ${OWNER_ITEM_TYPES_MAX} owner-defined types.` });
  const fields: Partial<ItemTypeValue> = {};
  normalizeFields(input, fields, issues);
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, value: { name, icon: fields.icon ?? '', bodyTemplate: fields.bodyTemplate ?? null, defaultNotebookId: fields.defaultNotebookId ?? null } };
}

export interface ItemTypePatch { name?: unknown; icon?: unknown; bodyTemplate?: unknown; defaultNotebookId?: unknown; baseKind?: unknown }

/**
 * An edit of a type. The base kind never changes (a built-in is refused with `builtin-protected`, an owner type, always `note`, with `invalid-base-kind`); a built-in may be renamed, re-iconed and given a template.
 * Only the fields present change; an empty patch is refused.
 */
export function validateItemTypeUpdate(current: ItemTypeRowLike & { baseKind: string }, patch: ItemTypePatch, context: ItemTypeContext): StructureValidation<Partial<ItemTypeValue>> {
  const issues: StructureIssue[] = [];
  const out: Partial<ItemTypeValue> = {};
  if (patch.baseKind !== undefined && patch.baseKind !== current.baseKind) {
    return fail('baseKind', current.builtin ? 'builtin-protected' : 'invalid-base-kind', 'The base kind of a type cannot change.');
  }
  if (patch.name !== undefined) {
    if (!isValidItemTypeName(patch.name)) issues.push({ field: 'name', code: 'invalid-name', message: 'A type name is 1 to 80 characters with no control characters.' });
    else {
      const name = patch.name.trim();
      if (isStructureNameTaken(name, context.existing, current.id)) issues.push({ field: 'name', code: 'duplicate-name', message: 'A type with this name already exists.' });
      else out.name = name;
    }
  }
  normalizeFields(patch, out, issues);
  if (issues.length > 0) return { ok: false, issues };
  if (Object.keys(out).length === 0 && patch.baseKind === undefined) return fail('', 'empty-patch', 'Nothing to change.');
  return { ok: true, value: out };
}

/** Whether a type can be deleted: a built-in never; an owner type only when no live item has it (the items are moved first, PD-243). */
export function planItemTypeDelete(type: { builtin: boolean }, itemCount: number): { ok: true } | { ok: false; code: 'builtin-protected' | 'has-items'; itemCount: number } {
  if (type.builtin) return { ok: false, code: 'builtin-protected', itemCount };
  return itemCount > 0 ? { ok: false, code: 'has-items', itemCount } : { ok: true };
}

// ---- Property definitions --------------------------------------------------------------------------------------------------------------------------

export interface PropertyDefRowLike extends NamedStructureRow { builtin?: boolean }
export interface PropertyDefContext {
  /** Every definition of the SAME type (the one being edited included, which is excluded by ID). */
  existing: Iterable<PropertyDefRowLike>;
}

export interface PropertyDefInput { name: unknown; kind: unknown; config?: unknown }
export interface PropertyDefValue { name: string; kind: PropertyDefKind; config: PropertyConfig }

/** Live definitions among `rows` (not deleted, not a conflict copy): what the 64-per-type limit counts. */
export function countLiveDefs(rows: Iterable<NamedStructureRow>): number {
  let count = 0;
  for (const row of rows) if (isLive(row)) count += 1;
  return count;
}

/**
 * A new definition on a type: a valid name unique within the type, a kind of the ten, a `config` closed for that kind (`sanitizePropertyConfig`), and at most 64 definitions on the type. For a formula or rollup this
 * checks the SHAPE only: parsing, type-checking and cycle detection of the expression belong to `@dude-devtools/savesphere-formula` (`checkDefinition`; `toFormulaTypeDefs` here builds its input).
 */
export function validatePropertyDefCreate(input: PropertyDefInput, context: PropertyDefContext): StructureValidation<PropertyDefValue> {
  const issues: StructureIssue[] = [];
  const existing = [...context.existing];
  if (!isValidPropertyName(input.name)) return fail('name', 'invalid-name', 'A property name is 1 to 80 characters with no control characters.');
  const name = input.name.trim();
  if (!isPropertyDefKind(input.kind)) return fail('kind', 'invalid-kind', 'Unknown property kind.');
  const config = sanitizePropertyConfig(input.kind, input.config);
  if (config === null) issues.push({ field: 'config', code: 'invalid-config', message: 'The configuration does not fit the property kind.' });
  if (isStructureNameTaken(name, existing)) issues.push({ field: 'name', code: 'duplicate-name', message: 'This type already has a property with this name.' });
  if (countLiveDefs(existing) >= PROPERTIES_PER_TYPE_MAX) issues.push({ field: 'name', code: 'limit-exceeded', message: `At most ${PROPERTIES_PER_TYPE_MAX} properties on a type.` });
  if (issues.length > 0 || config === null) return { ok: false, issues };
  return { ok: true, value: { name, kind: input.kind, config } };
}

export interface PropertyDefPatch { name?: unknown; config?: unknown; kind?: unknown }
export interface PropertyDefUpdateValue { name?: string; config?: PropertyConfig; removedOptionIds: string[] }

/**
 * An edit of a definition: its name and/or its config. A different `kind` is refused with `kind-change-requires-preview` (`planPropertyKindChange` and the two-step route, PD-244: a type change is a migration the
 * owner previews and confirms, never silent). `removedOptionIds` lists the select options the new config drops, so the caller can clear the values that use them.
 */
export function validatePropertyDefUpdate(current: { id: string; kind: PropertyDefKind; config: PropertyConfig | Record<string, unknown> }, patch: PropertyDefPatch, context: PropertyDefContext): StructureValidation<PropertyDefUpdateValue> {
  const issues: StructureIssue[] = [];
  const out: PropertyDefUpdateValue = { removedOptionIds: [] };
  if (patch.kind !== undefined && patch.kind !== current.kind) return fail('kind', 'kind-change-requires-preview', 'Changing the kind of a property is a previewed and confirmed migration.');
  if (patch.name !== undefined) {
    if (!isValidPropertyName(patch.name)) issues.push({ field: 'name', code: 'invalid-name', message: 'A property name is 1 to 80 characters with no control characters.' });
    else {
      const name = patch.name.trim();
      if (isStructureNameTaken(name, context.existing, current.id)) issues.push({ field: 'name', code: 'duplicate-name', message: 'This type already has a property with this name.' });
      else out.name = name;
    }
  }
  if (patch.config !== undefined) {
    const config = sanitizePropertyConfig(current.kind, patch.config);
    if (config === null) issues.push({ field: 'config', code: 'invalid-config', message: 'The configuration does not fit the property kind.' });
    else {
      out.config = config;
      out.removedOptionIds = removedOptionIds(current.config, config);
    }
  }
  if (issues.length > 0) return { ok: false, issues };
  if (out.name === undefined && out.config === undefined) return fail('', 'empty-patch', 'Nothing to change.');
  return { ok: true, value: out };
}

/** The option IDs `before` holds that `after` no longer does. */
export function removedOptionIds(before: PropertyConfig | Record<string, unknown>, after: PropertyConfig | Record<string, unknown>): string[] {
  const kept = new Set(selectOptionsOf(after).map((option: SelectOption) => option.id));
  return selectOptionsOf(before).map((option) => option.id).filter((id) => !kept.has(id));
}

/** Whether a definition can be deleted: a seeded built-in property never (PD-243). Dependents of a deleted formula input are marked broken by the formula engine, never refused. */
export function planPropertyDefDelete(def: { builtin: boolean }): { ok: true } | { ok: false; code: 'builtin-protected' } {
  return def.builtin ? { ok: false, code: 'builtin-protected' } : { ok: true };
}

/** A computed definition stores no value: the Hub never creates an `item_properties` row for one. */
export const isStoredPropertyDefKind = (kind: PropertyDefKind): boolean => !isComputedPropertyKind(kind);

// ---- Reorder ---------------------------------------------------------------------------------------------------------------------------------------

/**
 * The order after a reorder request: the requested IDs first, in the order given, then every other live ID in its current order. A repeated ID, or one that is not in the current list, refuses the whole request
 * (`invalid-order`): nothing partial. Positions are the indexes of the result.
 */
export function planReorder(currentIds: readonly string[], requestedIds: readonly string[]): StructureValidation<string[]> {
  const known = new Set(currentIds);
  const seen = new Set<string>();
  for (const id of requestedIds) {
    if (!known.has(id) || seen.has(id)) return fail('orderedIds', 'invalid-order', 'The order names an unknown or repeated ID.');
    seen.add(id);
  }
  return { ok: true, value: [...requestedIds, ...currentIds.filter((id) => !seen.has(id))] };
}

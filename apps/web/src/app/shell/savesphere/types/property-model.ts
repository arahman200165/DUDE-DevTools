import type { SaveSpherePropertyCreateRequest, SaveSpherePropertyDef, SaveSpherePropertyUpdateRequest } from '@dude-devtools/contracts/hub';
import {
  DATE_TIME_ZONE_RULES, PROPERTIES_PER_TYPE_MAX, ROLLUP_AGGREGATES, SELECT_OPTIONS_MAX, countLiveDefs, defaultPropertyConfig, isComputedPropertyKind, planPropertyDefDelete, sanitizePropertyConfig,
  structureNameKey, validatePropertyDefCreate, validatePropertyDefUpdate,
  type DateTimeZoneRule, type PropertyConfig, type PropertyDefKind, type RollupAggregate,
} from '@dude-devtools/savesphere';
import { checkFormulaText, checkRollupChoice, displayOfStored, type FormulaCheck, type FormulaContext, type FormulaDiagnostic } from './formula-diagnostics';

/**
 * The pure rules of the property definition editor (32-SS5, Milestone 1009; PD-244, PD-245): kind labels, the row summary, the draft a form edits, the option list operations, validation (the portable
 * validators of `@dude-devtools/savesphere` plus the formula engine's save-time gate) and the request bodies. No signal, no Hub. Sentences are fixed text; names, options and formulas are data.
 */

export const PROPERTY_KIND_LABELS: Readonly<Record<PropertyDefKind, string>> = {
  text: 'Text', number: 'Number', checkbox: 'Checkbox', date: 'Date', select: 'Select', 'multi-select': 'Multi-select', url: 'URL', relation: 'Relation', formula: 'Formula', rollup: 'Rollup',
};

export const PROPERTY_KIND_HINTS: Readonly<Record<PropertyDefKind, string>> = {
  text: 'Free text, up to 10,000 characters.',
  number: 'A number.',
  checkbox: 'Yes or no.',
  date: 'A date, with an optional time.',
  select: 'One choice from a list you define.',
  'multi-select': 'Any number of choices from a list you define.',
  url: 'A web address (http, https or mailto).',
  relation: 'Links to other items (up to 100).',
  formula: 'Computed from the other properties of the item; never stored.',
  rollup: 'Computed from the related items of a relation property; never stored.',
};

/** The kinds in the order the "Add property" kind choice lists them: the eight stored kinds, then the two computed ones. */
export const PROPERTY_KIND_ORDER: readonly PropertyDefKind[] = ['text', 'number', 'checkbox', 'date', 'select', 'multi-select', 'url', 'relation', 'formula', 'rollup'];

export const ROLLUP_AGGREGATE_LABELS: Readonly<Record<RollupAggregate, string>> = {
  count: 'Count', sum: 'Sum', min: 'Smallest', max: 'Largest', average: 'Average', 'percent-checked': 'Percent checked', earliest: 'Earliest date', latest: 'Latest date', unique: 'Unique values',
};
export const TIME_ZONE_LABELS: Readonly<Record<DateTimeZoneRule, string>> = {
  owner: 'Follow my time zone setting', utc: 'Always UTC', floating: 'Keep the wall-clock time (floating)',
};
export { DATE_TIME_ZONE_RULES, ROLLUP_AGGREGATES, SELECT_OPTIONS_MAX, PROPERTIES_PER_TYPE_MAX };

/** The colors an option can have: theme token names (never a hex value), so every theme and contrast mode draws them. `null` is no color. */
export const OPTION_COLORS = ['accent', 'success', 'warning', 'error', 'info'] as const;
export type OptionColor = (typeof OPTION_COLORS)[number];
export const OPTION_COLOR_LABELS: Readonly<Record<OptionColor, string>> = { accent: 'Accent', success: 'Green', warning: 'Amber', error: 'Red', info: 'Blue' };
/** The Tailwind token classes (static strings, so the build sees them) of the dot beside an option. */
export const OPTION_DOT_CLASS: Readonly<Record<OptionColor, string>> = { accent: 'bg-accent', success: 'bg-success', warning: 'bg-warning', error: 'bg-error', info: 'bg-info' };
export const optionColorOf = (color: string | null): OptionColor | null => ((OPTION_COLORS as readonly string[]).includes(color ?? '') ? (color as OptionColor) : null);

type Def = SaveSpherePropertyDef;

// ---- Rows ------------------------------------------------------------------------------------------------------------------------------------------

export interface PropertyRow {
  readonly id: string;
  readonly name: string;
  readonly kind: PropertyDefKind;
  readonly kindLabel: string;
  readonly builtin: boolean;
  readonly computed: boolean;
  /** One line about the configuration ("3 options", "Relation to Project", "Count of ..."). Data names appear after a colon, never inside the sentence. */
  readonly summary: string;
}

const isLive = (def: Def): boolean => def.deletedAt === null && def.conflictOf === null;
export const liveDefs = (defs: readonly Def[]): Def[] => defs.filter(isLive).sort((a, b) => a.position - b.position);

const plural = (count: number, one: string): string => `${count} ${count === 1 ? one : `${one}s`}`;

export interface SummaryContext {
  readonly typeName: (id: string) => string | null;
  readonly propertyName: (id: string) => string | null;
}

export function configSummary(def: Pick<Def, 'kind' | 'config'>, context: SummaryContext): string {
  const config = def.config as Record<string, unknown>;
  switch (def.kind) {
    case 'select':
    case 'multi-select':
      return plural(Array.isArray(config['options']) ? config['options'].length : 0, 'option');
    case 'date':
      return config['includeTime'] === true ? 'With time' : 'Date only';
    case 'relation': {
      const target = typeof config['targetTypeId'] === 'string' ? context.typeName(config['targetTypeId']) : null;
      return target === null ? 'To items of any type' : `To: ${target}`;
    }
    case 'formula':
      return 'Computed';
    case 'rollup': {
      const aggregate = ROLLUP_AGGREGATE_LABELS[config['aggregate'] as RollupAggregate] ?? 'Rollup';
      const via = typeof config['relationPropertyId'] === 'string' ? context.propertyName(config['relationPropertyId']) : null;
      const label = config['reverse'] === true ? `${aggregate} of items linking here via` : `${aggregate} via`;
      return via === null ? aggregate : `${label}: ${via}`;
    }
    default:
      return '';
  }
}

export function propertyRows(defs: readonly Def[], context: SummaryContext): PropertyRow[] {
  return liveDefs(defs).map((def) => ({
    id: def.id, name: def.name, kind: def.kind, kindLabel: PROPERTY_KIND_LABELS[def.kind], builtin: def.builtin, computed: isComputedPropertyKind(def.kind), summary: configSummary(def, context),
  }));
}

/** The full ordered ID list after moving one property a step, for the reorder route; null when it cannot move. */
export function reorderedPropertyIds(orderedIds: readonly string[], id: string, direction: 'up' | 'down'): string[] | null {
  const index = orderedIds.indexOf(id);
  const target = direction === 'up' ? index - 1 : index + 1;
  if (index < 0 || target < 0 || target >= orderedIds.length) return null;
  const next = [...orderedIds];
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}

export const propertyLimitReached = (defs: readonly Def[]): boolean => countLiveDefs(defs) >= PROPERTIES_PER_TYPE_MAX;

/** What the Delete button of a property says before a request: a built-in is refused; otherwise it is a soft delete whose dependents (formulas and rollups that read it) are marked broken, never coerced. */
export function propertyDeleteText(def: Pick<Def, 'builtin'>, dependents: readonly string[]): { readonly allowed: boolean; readonly text: string } {
  if (!planPropertyDefDelete(def).ok) return { allowed: false, text: 'A built-in property cannot be deleted.' };
  return {
    allowed: true,
    text: dependents.length === 0
      ? 'Deleting this property hides it and its values. Nothing reads it.'
      : `Deleting this property hides it and its values. ${plural(dependents.length, 'formula or rollup')} read it and will show as broken, never as a guess.`,
  };
}

// ---- Options ---------------------------------------------------------------------------------------------------------------------------------------

export interface OptionDraft { readonly id: string; readonly name: string; readonly color: string | null }

/** An option ID of the closed shape (`[A-Za-z0-9_-]{1,32}`); `random` is a seam for tests. */
export function newOptionId(random: () => string = () => crypto.randomUUID()): string {
  return `o${random().replace(/[^A-Za-z0-9]/g, '').slice(0, 12)}`;
}

export const addOption = (options: readonly OptionDraft[], name: string, id: string = newOptionId()): OptionDraft[] =>
  options.length >= SELECT_OPTIONS_MAX ? [...options] : [...options, { id, name, color: null }];
export const renameOption = (options: readonly OptionDraft[], id: string, name: string): OptionDraft[] => options.map((option) => (option.id === id ? { ...option, name } : option));
export const recolorOption = (options: readonly OptionDraft[], id: string, color: string | null): OptionDraft[] => options.map((option) => (option.id === id ? { ...option, color } : option));
export const removeOption = (options: readonly OptionDraft[], id: string): OptionDraft[] => options.filter((option) => option.id !== id);
export function moveOption(options: readonly OptionDraft[], id: string, direction: 'up' | 'down'): OptionDraft[] {
  const index = options.findIndex((option) => option.id === id);
  const target = direction === 'up' ? index - 1 : index + 1;
  if (index < 0 || target < 0 || target >= options.length) return [...options];
  const next = [...options];
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}

/** Per option ID, the problem with its name (empty, too long, or the same as another option case-insensitively); an empty record is a clean list. */
export function optionErrors(options: readonly OptionDraft[]): Record<string, string> {
  const errors: Record<string, string> = {};
  const seen = new Map<string, string>();
  for (const option of options) {
    const name = option.name.trim();
    if (name === '') errors[option.id] = 'An option needs a name.';
    else if (name.length > 80) errors[option.id] = 'An option name is at most 80 characters.';
    else {
      const key = structureNameKey(name);
      if (seen.has(key)) errors[option.id] = 'Another option has this name.';
      else seen.set(key, option.id);
    }
  }
  return errors;
}

// ---- The draft a form edits ------------------------------------------------------------------------------------------------------------------------

export interface PropertyDraft {
  readonly kind: PropertyDefKind;
  readonly name: string;
  readonly options: readonly OptionDraft[];
  readonly includeTime: boolean;
  readonly timeZone: DateTimeZoneRule;
  /** Relation: the type the items belong to, or the empty string for any. */
  readonly targetTypeId: string;
  /** Formula: the text the owner types (property NAMES in `prop("...")`). */
  readonly formula: string;
  readonly relationPropertyId: string;
  readonly targetPropertyId: string;
  readonly aggregate: RollupAggregate;
  /** Rollup: `relationPropertyId` is another type's relation pointing here (the items that link here). */
  readonly reverse: boolean;
}

export function newDraft(kind: PropertyDefKind): PropertyDraft {
  return { kind, name: '', options: [], includeTime: false, timeZone: 'owner', targetTypeId: '', formula: '', relationPropertyId: '', targetPropertyId: '', aggregate: 'count', reverse: false };
}

export function draftOfDef(def: Def, context: FormulaContext): PropertyDraft {
  const base = newDraft(def.kind);
  const config = def.config as Record<string, unknown>;
  switch (def.kind) {
    case 'select':
    case 'multi-select':
      return { ...base, name: def.name, options: ((config['options'] as OptionDraft[] | undefined) ?? []).map((option) => ({ id: option.id, name: option.name, color: option.color })) };
    case 'date':
      return { ...base, name: def.name, includeTime: config['includeTime'] === true, timeZone: (config['timeZone'] as DateTimeZoneRule | undefined) ?? 'owner' };
    case 'relation':
      return { ...base, name: def.name, targetTypeId: typeof config['targetTypeId'] === 'string' ? config['targetTypeId'] : '' };
    case 'formula':
      return { ...base, name: def.name, formula: displayOfStored(typeof config['source'] === 'string' ? config['source'] : '', context) };
    case 'rollup':
      return {
        ...base, name: def.name, relationPropertyId: typeof config['relationPropertyId'] === 'string' ? config['relationPropertyId'] : '',
        targetPropertyId: typeof config['targetPropertyId'] === 'string' ? config['targetPropertyId'] : '', aggregate: (config['aggregate'] as RollupAggregate | undefined) ?? 'count', reverse: config['reverse'] === true,
      };
    default:
      return { ...base, name: def.name };
  }
}

/** The relation properties of the type (a rollup goes through one of them). */
export const relationDefs = (defs: readonly Def[], typeId: string): Def[] => liveDefs(defs).filter((def) => def.typeId === typeId && def.kind === 'relation');

/** The relation properties of any type that point at this one (a reverse rollup reads the items that link here through one of them). */
export const reverseRelationDefs = (defs: readonly Def[], typeId: string): Def[] =>
  liveDefs(defs).filter((def) => def.kind === 'relation' && (def.config as { targetTypeId?: string | null }).targetTypeId === typeId);

/** The stored properties of the related items' type (a rollup aggregates one of them): the relation's target, or, read backwards, the relation's own type. Null target = no type chosen, so no list. */
export function rollupTargetChoices(defs: readonly Def[], relation: Def | undefined, reverse = false): Def[] {
  const targetTypeId = relation === undefined ? null : reverse ? relation.typeId : (relation.config as { targetTypeId?: string | null }).targetTypeId;
  if (typeof targetTypeId !== 'string') return [];
  return liveDefs(defs).filter((def) => def.typeId === targetTypeId && def.kind !== 'formula');
}

/** The config the draft describes, before the engine's check; formula's stored form comes from the check. */
export function configOfDraft(draft: PropertyDraft, storedFormula: string): PropertyConfig {
  switch (draft.kind) {
    case 'select':
    case 'multi-select':
      return { options: draft.options.map((option) => ({ id: option.id, name: option.name.trim(), color: optionColorOf(option.color) })) };
    case 'date':
      return { includeTime: draft.includeTime, timeZone: draft.timeZone };
    case 'relation':
      return { targetTypeId: draft.targetTypeId === '' ? null : draft.targetTypeId };
    case 'formula':
      return { source: storedFormula };
    case 'rollup':
      return { relationPropertyId: draft.relationPropertyId, targetPropertyId: draft.targetPropertyId === '' ? null : draft.targetPropertyId, aggregate: draft.aggregate, ...(draft.reverse ? { reverse: true } : {}) };
    default:
      return defaultPropertyConfig(draft.kind);
  }
}

export interface PropertyFieldErrors {
  name?: string;
  options?: Record<string, string>;
  form?: string;
  formula?: FormulaDiagnostic;
  rollup?: FormulaDiagnostic;
}

export type PropertyCheck =
  | { readonly ok: true; readonly name: string; readonly config: PropertyConfig; readonly formula: FormulaCheck | null }
  | { readonly ok: false; readonly errors: PropertyFieldErrors };

/**
 * The whole save-time check of a draft: the portable name and config validators, the option list, and, for a formula or rollup, the engine's gate (parse, types, cycles). Nothing is sent when it fails. `current` is
 * the definition being edited (its own name does not clash with itself); null when creating.
 */
export function checkPropertyDraft(draft: PropertyDraft, defs: readonly Def[], typeId: string, current: Def | null): PropertyCheck {
  const errors: PropertyFieldErrors = {};
  const siblings = defs.filter((def) => def.typeId === typeId);
  const context: FormulaContext = { typeId, selfId: current?.id ?? null, defs: liveDefs(defs) };
  if (draft.kind === 'select' || draft.kind === 'multi-select') {
    const bad = optionErrors(draft.options);
    if (Object.keys(bad).length > 0) errors.options = bad;
  }
  let formula: FormulaCheck | null = null;
  if (draft.kind === 'formula') {
    formula = checkFormulaText(draft.formula, context);
    if (!formula.ok) errors.formula = formula.diagnostic;
  }
  if (draft.kind === 'rollup') {
    const rollup = checkRollupChoice({ relationPropertyId: draft.relationPropertyId, targetPropertyId: draft.targetPropertyId === '' ? null : draft.targetPropertyId, aggregate: draft.aggregate, reverse: draft.reverse }, context);
    if (!rollup.ok) errors.rollup = rollup.diagnostic;
  }
  const config = configOfDraft(draft, formula?.ok === true ? formula.stored : '');
  const validated = current === null
    ? validatePropertyDefCreate({ name: draft.name, kind: draft.kind, config }, { existing: siblings })
    : validatePropertyDefUpdate(current as unknown as Parameters<typeof validatePropertyDefUpdate>[0], { name: draft.name, config }, { existing: siblings });
  if (!validated.ok) {
    for (const issue of validated.issues) {
      // A computed kind's config problems are shown by their own diagnostics; the portable shape check says only "not valid".
      if (issue.field === 'name') errors.name ??= issue.message;
      else if (issue.code === 'empty-patch') errors.form ??= issue.message;
      else if (errors.formula === undefined && errors.rollup === undefined && errors.options === undefined) errors.form ??= issue.message;
    }
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, name: draft.name.trim(), config: sanitizePropertyConfig(draft.kind, config) ?? config, formula };
}

/** The body of the create route for a draft that passed `checkPropertyDraft`. */
export const createBody = (typeId: string, draft: PropertyDraft, check: Extract<PropertyCheck, { ok: true }>): SaveSpherePropertyCreateRequest => ({
  typeId, name: check.name, kind: draft.kind, config: check.config as SaveSpherePropertyCreateRequest['config'],
});

/** The patch of the update route: only a changed name or config goes. Null when nothing changed (no request). */
export function updatePatch(current: Def, check: Extract<PropertyCheck, { ok: true }>): SaveSpherePropertyUpdateRequest | null {
  const patch: SaveSpherePropertyUpdateRequest = { ...(check.name !== current.name ? { name: check.name } : {}), ...(JSON.stringify(check.config) !== JSON.stringify(sanitizePropertyConfig(current.kind, current.config)) ? { config: check.config as SaveSpherePropertyUpdateRequest['config'] } : {}) };
  return Object.keys(patch).length === 0 ? null : { ...patch, basedOnRevision: current.revision };
}

/** The names of the formulas and rollups (of every loaded type) that read property `id`: what a delete would leave broken. A formula reads it as `prop("<id>")`; a rollup through its relation or target. */
export function dependentNames(defs: readonly Def[], id: string): string[] {
  return liveDefs(defs)
    .filter((def) => {
      const config = def.config as Record<string, unknown>;
      if (def.id === id) return false;
      if (def.kind === 'formula') return typeof config['source'] === 'string' && config['source'].includes(`prop(${JSON.stringify(id)})`);
      if (def.kind === 'rollup') return config['relationPropertyId'] === id || config['targetPropertyId'] === id;
      return false;
    })
    .map((def) => def.name);
}

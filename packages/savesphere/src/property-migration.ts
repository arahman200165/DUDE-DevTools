import { PROPERTY_TEXT_MAX_LENGTH, SELECT_OPTIONS_MAX, SELECT_OPTION_NAME_MAX_LENGTH } from './limits.js';
import { normalizePropertyUrl, selectOptionsOf, validatePropertyValue } from './property-value.js';
import { defaultPropertyConfig, isComputedPropertyKind, isPropertyDate, isPropertyDefKind, sanitizePropertyConfig, structureNameKey } from './structure.js';
import type { DatePropertyConfig, ItemPropertyValue, PropertyConfig, PropertyDefKind, PropertyKind, SelectOption } from './structure.js';

/**
 * The kind-change migration planner (32-SS5, Milestone 1007, PD-244: "a type change on a property is a migration the owner previews and confirms (two-step, undoable), never silent"). Pure: it converts the values
 * it is given and reports what would happen; the Hub's route runs the two steps (a preview that writes nothing and issues a single-use token, then the confirmed apply that re-plans and writes) and keeps the old
 * values so the change can be undone.
 *
 * Each value ends as one of three outcomes:
 * - `converted`: an exact representation in the new kind ("42" text to the number 42, a checkbox to its text);
 * - `lossy`: kept, but with information lost (a multi-select of three options to a select keeps the first, a date-time to a date drops the time, a relation to a target type that excludes some of its items);
 * - `dropped`: no representation in the new kind, so the value is removed (its row is deleted).
 * A change to a computed kind (a formula or a rollup) drops every stored value, because a computed value is never stored; a change FROM one has no values to convert. The same kind with a new config (select options removed, `includeTime` turned off, a relation's
 * target type changed) is planned the same way. A built-in property is refused: it cannot change kind.
 */

export const PROPERTY_CHANGE_OUTCOMES = ['converted', 'lossy', 'dropped'] as const;
export type PropertyChangeOutcome = (typeof PROPERTY_CHANGE_OUTCOMES)[number];

export interface PropertyValueRow { itemId: string; value: ItemPropertyValue }

export interface PropertyChangeSample { itemId: string; from: ItemPropertyValue; to: ItemPropertyValue | null; outcome: PropertyChangeOutcome }

export interface PropertyChangePreview {
  fromKind: PropertyDefKind;
  toKind: PropertyDefKind;
  /** The config the definition will have (options created from text values, a normalized date config, ...). */
  config: PropertyConfig;
  total: number;
  /** Values that convert exactly. */
  convertible: number;
  /** Values that are kept with information lost. */
  lossy: number;
  /** Values removed (no representation in the new kind). */
  dropped: number;
  /** At most `PROPERTY_CHANGE_SAMPLES_MAX`, lossy and dropped first, then converted, in the order given. */
  samples: PropertyChangeSample[];
}

export interface PropertyChangeEntry { itemId: string; value: ItemPropertyValue | null; outcome: PropertyChangeOutcome }

export const PROPERTY_CHANGE_SAMPLES_MAX = 10;

export type PropertyKindChangePlan =
  | { ok: true; noop: boolean; preview: PropertyChangePreview; changes: PropertyChangeEntry[] }
  | { ok: false; code: 'builtin-protected' | 'invalid-kind' | 'invalid-config'; message: string };

export interface PropertyKindChangeOptions {
  /** The config of the new definition (select options to convert onto, `includeTime`, a relation target). Absent: the kind's default, with select options created from the values. */
  newConfig?: unknown;
  /** The type row ID of an item, for a relation whose target type changes (`undefined`: the item is unknown and the entry is dropped). */
  typeRowOfItem?: (itemId: string) => string | null | undefined;
}

interface Conversion { value: ItemPropertyValue | null; outcome: PropertyChangeOutcome }
const exact = (value: ItemPropertyValue): Conversion => ({ value, outcome: 'converted' });
const lossy = (value: ItemPropertyValue): Conversion => ({ value, outcome: 'lossy' });
const dropped: Conversion = { value: null, outcome: 'dropped' };

const TRUE_WORDS = new Set(['true', 'yes', 'y', '1', 'on', 'checked']);
const FALSE_WORDS = new Set(['false', 'no', 'n', '0', 'off', 'unchecked']);

const asText = (value: ItemPropertyValue): string | null => (typeof value === 'string' ? value : null);

function boundedText(text: string): Conversion {
  return text.length === 0 ? dropped : text.length > PROPERTY_TEXT_MAX_LENGTH ? lossy(text.slice(0, PROPERTY_TEXT_MAX_LENGTH)) : exact(text);
}

/** The option of `options` named `name` (case-insensitively), or undefined. */
const optionNamed = (options: readonly SelectOption[], name: string): SelectOption | undefined => {
  const key = structureNameKey(name);
  return options.find((option) => structureNameKey(option.name) === key);
};

/** A deterministic option ID that is not yet in `taken`: `o1`, `o2`, ... */
function freshOptionId(taken: ReadonlySet<string>): string {
  for (let n = taken.size + 1; ; n += 1) if (!taken.has(`o${n}`)) return `o${n}`;
}

/** Splits a text into the names a multi-select takes: comma separated, trimmed, distinct (case-insensitively), empty parts dropped. */
export function splitOptionNames(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of text.split(',')) {
    const name = part.trim();
    if (name.length === 0 || name.length > SELECT_OPTION_NAME_MAX_LENGTH) continue;
    const key = structureNameKey(name);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(name);
    }
  }
  return out;
}

/** Plans the options a select or multi-select takes from text values when the owner gave none: the distinct names in first-seen order, at most 100. */
function optionsFromTexts(texts: Iterable<string>, base: readonly SelectOption[]): SelectOption[] {
  const options = [...base];
  const taken = new Set(options.map((option) => option.id));
  for (const text of texts) {
    if (options.length >= SELECT_OPTIONS_MAX) break;
    if (optionNamed(options, text) !== undefined || text.length === 0 || text.length > SELECT_OPTION_NAME_MAX_LENGTH || /[\u0000-\u001f\u007f]/.test(text)) continue;
    const id = freshOptionId(taken);
    taken.add(id);
    options.push({ id, name: text, color: null });
  }
  return options;
}

function nameOfOption(options: readonly SelectOption[], id: string): string | null {
  return options.find((option) => option.id === id)?.name ?? null;
}

interface ConversionContext {
  from: PropertyKind;
  to: PropertyKind;
  fromOptions: readonly SelectOption[];
  toOptions: readonly SelectOption[];
  toDate: DatePropertyConfig;
  toTarget: string | null;
  typeRowOfItem: PropertyKindChangeOptions['typeRowOfItem'];
}

function convertOne(row: PropertyValueRow, ctx: ConversionContext): Conversion {
  const { value } = row;
  const { from, to } = ctx;

  if (from === to) {
    switch (to) {
      case 'date': {
        if (typeof value !== 'string') return dropped;
        return value.length > 10 && !ctx.toDate.includeTime ? lossy(value.slice(0, 10)) : exact(value);
      }
      case 'select': {
        return typeof value === 'string' && ctx.toOptions.some((option) => option.id === value) ? exact(value) : dropped;
      }
      case 'multi-select': {
        if (!Array.isArray(value)) return dropped;
        const kept = value.filter((id) => ctx.toOptions.some((option) => option.id === id));
        return kept.length === 0 ? dropped : kept.length === value.length ? exact(kept) : lossy(kept);
      }
      case 'relation': {
        if (!Array.isArray(value)) return dropped;
        if (ctx.toTarget === null || ctx.typeRowOfItem === undefined) return exact(value);
        const kept = value.filter((id) => ctx.typeRowOfItem?.(id) === ctx.toTarget);
        return kept.length === 0 ? dropped : kept.length === value.length ? exact(kept) : lossy(kept);
      }
      case 'url':
        return typeof value === 'string' && normalizePropertyUrl(value) !== null ? exact(value) : dropped;
      default:
        return exact(value);
    }
  }

  switch (to) {
    case 'text': {
      if (from === 'url' || from === 'date') return exact(value);
      if (from === 'number') return exact(String(value));
      if (from === 'checkbox') return exact(value === true ? 'true' : 'false');
      if (from === 'select') return typeof value === 'string' ? ((name) => (name === null ? dropped : boundedText(name)))(nameOfOption(ctx.fromOptions, value)) : dropped;
      if (from === 'multi-select' && Array.isArray(value)) {
        const names = value.map((id) => nameOfOption(ctx.fromOptions, id)).filter((name): name is string => name !== null);
        return names.length === 0 ? dropped : boundedText(names.join(', '));
      }
      return dropped;
    }
    case 'url': {
      const text = from === 'text' ? asText(value) : null;
      if (text === null) return dropped;
      const url = normalizePropertyUrl(text);
      return url === null ? dropped : exact(url);
    }
    case 'number': {
      if (from === 'checkbox') return exact(value === true ? 1 : 0);
      const text = from === 'text' || from === 'url' ? asText(value) : null;
      if (text === null || text.trim().length === 0) return dropped;
      const n = Number(text.trim());
      return Number.isFinite(n) ? exact(n === 0 ? 0 : n) : dropped;
    }
    case 'checkbox': {
      if (from === 'number') return value === 1 ? exact(true) : value === 0 ? exact(false) : dropped;
      const text = from === 'text' ? asText(value) : null;
      if (text === null) return dropped;
      const word = text.trim().toLowerCase();
      return TRUE_WORDS.has(word) ? exact(true) : FALSE_WORDS.has(word) ? exact(false) : dropped;
    }
    case 'date': {
      const text = from === 'text' ? asText(value) : null;
      if (text === null || !isPropertyDate(text.trim())) return dropped;
      const date = text.trim();
      return date.length > 10 && !ctx.toDate.includeTime ? lossy(date.slice(0, 10)) : exact(date);
    }
    case 'select': {
      if (from === 'multi-select' && Array.isArray(value)) {
        const mapped = value.filter((id) => ctx.toOptions.some((option) => option.id === id));
        if (mapped.length === 0) return dropped;
        return mapped.length === value.length && value.length === 1 ? exact(mapped[0]!) : lossy(mapped[0]!);
      }
      const text = from === 'text' ? asText(value) : null;
      if (text === null) return dropped;
      const option = optionNamed(ctx.toOptions, text.trim());
      return option === undefined ? dropped : exact(option.id);
    }
    case 'multi-select': {
      if (from === 'select') return typeof value === 'string' && ctx.toOptions.some((option) => option.id === value) ? exact([value]) : dropped;
      const text = from === 'text' ? asText(value) : null;
      if (text === null) return dropped;
      const ids: string[] = [];
      let missed = false;
      for (const name of splitOptionNames(text)) {
        const option = optionNamed(ctx.toOptions, name);
        if (option === undefined) missed = true;
        else if (!ids.includes(option.id)) ids.push(option.id);
      }
      return ids.length === 0 ? dropped : missed ? lossy(ids) : exact(ids);
    }
    default:
      // `relation`: no other kind has item IDs to offer, and a relation has no faithful text form here.
      return dropped;
  }
}

/** The texts that feed the options of a conversion to select or multi-select, in row order. */
function* optionSourceTexts(rows: readonly PropertyValueRow[], from: PropertyKind, to: PropertyKind): Generator<string> {
  if (from !== 'text') return;
  for (const row of rows) {
    const text = asText(row.value);
    if (text === null) continue;
    if (to === 'select') yield text.trim();
    else for (const name of splitOptionNames(text)) yield name;
  }
}

/**
 * Plans a change of `def` to `newKind` (and, with `options.newConfig`, its new config) over the stored `values`. Returns the preview (counts and samples) and the converted value of EVERY row (`null`: the row is
 * removed). `noop` is true when the kind and the config are unchanged and every value maps to itself.
 */
export function planPropertyKindChange(
  def: { kind: PropertyDefKind; config: PropertyConfig | Record<string, unknown>; builtin?: boolean },
  newKind: PropertyDefKind,
  allValues: readonly PropertyValueRow[],
  options: PropertyKindChangeOptions = {},
): PropertyKindChangePlan {
  // A computed definition has no stored values (PD-245), whatever the caller passes.
  const values = isComputedPropertyKind(def.kind) ? [] : allValues;
  if (def.builtin === true && newKind !== def.kind) return { ok: false, code: 'builtin-protected', message: 'A built-in property cannot change kind.' };
  if (!isPropertyDefKind(newKind)) return { ok: false, code: 'invalid-kind', message: 'Unknown property kind.' };

  // The new config: the owner's, or the kind's default (for select kinds, options created from the text values).
  let config: PropertyConfig | null;
  const fromKind = def.kind as PropertyKind;
  if (options.newConfig !== undefined) config = sanitizePropertyConfig(newKind, options.newConfig);
  else if (newKind === def.kind) config = sanitizePropertyConfig(newKind, def.config);
  else if (newKind === 'select' || newKind === 'multi-select') {
    const fromOptions = fromKind === 'select' || fromKind === 'multi-select' ? selectOptionsOf(def.config) : [];
    config = { options: optionsFromTexts(optionSourceTexts(values, fromKind, newKind), fromOptions) };
  } else config = defaultPropertyConfig(newKind);
  if (config === null) return { ok: false, code: 'invalid-config', message: 'The configuration does not fit the new kind.' };

  const total = values.length;
  const preview: PropertyChangePreview = { fromKind: def.kind, toKind: newKind, config, total, convertible: 0, lossy: 0, dropped: 0, samples: [] };

  if (isComputedPropertyKind(newKind)) {
    const changes = values.map((row): PropertyChangeEntry => ({ itemId: row.itemId, value: null, outcome: 'dropped' }));
    preview.dropped = total;
    preview.samples = values.slice(0, PROPERTY_CHANGE_SAMPLES_MAX).map((row) => ({ itemId: row.itemId, from: row.value, to: null, outcome: 'dropped' }));
    return { ok: true, noop: false, preview, changes };
  }

  const ctx: ConversionContext = {
    from: fromKind,
    to: newKind,
    fromOptions: selectOptionsOf(def.config),
    toOptions: selectOptionsOf(config),
    toDate: newKind === 'date' ? (config as DatePropertyConfig) : { includeTime: true, timeZone: 'owner' },
    toTarget: newKind === 'relation' ? (config as { targetTypeId: string | null }).targetTypeId : null,
    typeRowOfItem: options.typeRowOfItem,
  };

  const changes: PropertyChangeEntry[] = [];
  const important: PropertyChangeSample[] = [];
  const plain: PropertyChangeSample[] = [];
  let identity = true;
  for (const row of values) {
    let result = convertOne(row, ctx);
    // A converted value is checked by the same validator every write path runs; one it refuses is dropped, never stored.
    if (result.value !== null && !validatePropertyValue({ kind: newKind, config }, result.value, {}).ok) result = dropped;
    changes.push({ itemId: row.itemId, value: result.value, outcome: result.outcome });
    if (result.outcome === 'converted') preview.convertible += 1;
    else if (result.outcome === 'lossy') preview.lossy += 1;
    else preview.dropped += 1;
    if (!(result.outcome === 'converted' && JSON.stringify(result.value) === JSON.stringify(row.value))) identity = false;
    const sample: PropertyChangeSample = { itemId: row.itemId, from: row.value, to: result.value, outcome: result.outcome };
    if (result.outcome !== 'converted') {
      if (important.length < PROPERTY_CHANGE_SAMPLES_MAX) important.push(sample);
    } else if (plain.length < PROPERTY_CHANGE_SAMPLES_MAX) plain.push(sample);
  }
  preview.samples = [...important, ...plain].slice(0, PROPERTY_CHANGE_SAMPLES_MAX);
  const sameConfig = newKind === def.kind && JSON.stringify(config) === JSON.stringify(sanitizePropertyConfig(def.kind, def.config));
  return { ok: true, noop: identity && sameConfig, preview, changes };
}

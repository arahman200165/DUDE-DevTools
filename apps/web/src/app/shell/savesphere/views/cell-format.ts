import type { SaveSpherePropertyDef, SaveSphereQueryComputedValue, SaveSphereQueryResult } from '@dude-devtools/contracts/hub';
import { ERROR_LABELS, formatEpoch, LIST_PREVIEW_MAX } from '../properties/computed-values';
import { formatDate, optionDotClass, optionName, safeHref, type StoredValue } from '../properties/property-values';
import type { PropertyChoice } from './view-defs';

/**
 * What a table or list cell shows for a value (32-SS5, Milestone 1011; PD-244, PD-245, PD-246). A stored value is drawn by its kind (a checkbox, option chips with their colour dot, a related item's id for the
 * template to give a title, a link only for a safe address). A computed value is read-only and comes from the page's own per-row values: a number, text, a yes or no, a date, a list, or the TYPED ERROR the engine
 * reported, labelled in plain words (never a blank, never a stale value). Pure: no signal, no Hub. Text is data and is only ever interpolated into its own element.
 */

export interface ChipEntry { readonly text: string; readonly dot: string | null; readonly removed: boolean }

export type CellDisplay =
  | { readonly kind: 'empty' }
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'check'; readonly checked: boolean }
  | { readonly kind: 'chips'; readonly entries: readonly ChipEntry[] }
  | { readonly kind: 'relation'; readonly ids: readonly string[] }
  | { readonly kind: 'link'; readonly text: string; readonly href: string | null }
  | { readonly kind: 'error'; readonly label: string; readonly message: string };

export const EMPTY_CELL: CellDisplay = { kind: 'empty' };

const isBlank = (value: unknown): boolean => value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);

/** A stored value as a cell. */
export function storedCell(def: Pick<SaveSpherePropertyDef, 'kind' | 'config'>, value: StoredValue | null | undefined): CellDisplay {
  if (def.kind === 'checkbox') return { kind: 'check', checked: value === true };
  if (isBlank(value)) return EMPTY_CELL;
  switch (def.kind) {
    case 'select':
      return typeof value === 'string' ? { kind: 'chips', entries: [chip(def, value)] } : EMPTY_CELL;
    case 'multi-select':
      return Array.isArray(value) ? { kind: 'chips', entries: (value as readonly string[]).map((id) => chip(def, id)) } : EMPTY_CELL;
    case 'relation':
      return Array.isArray(value) ? { kind: 'relation', ids: value as readonly string[] } : EMPTY_CELL;
    case 'date':
      return typeof value === 'string' ? { kind: 'text', text: formatDate(def, value) } : EMPTY_CELL;
    case 'url':
      return typeof value === 'string' ? { kind: 'link', text: value, href: safeHref(value) } : EMPTY_CELL;
    default:
      return { kind: 'text', text: String(value) };
  }
}

const chip = (def: Pick<SaveSpherePropertyDef, 'config'>, id: string): ChipEntry => ({ text: optionName(def, id), dot: optionDotClass(def, id), removed: optionName(def, id) === 'Removed option' });

const YES = 'Yes';
const NO = 'No';

function scalarText(value: string | number | boolean | null, family: PropertyChoice['family']): string {
  if (value === null) return '';
  if (typeof value === 'boolean') return value ? YES : NO;
  if (typeof value === 'number') return family === 'date' ? formatEpoch(value) : String(value);
  return value;
}

/** A computed value as a cell: its value, an empty cell, or the typed error. */
export function computedCell(result: SaveSphereQueryComputedValue | undefined, family: PropertyChoice['family']): CellDisplay {
  if (result === undefined) return EMPTY_CELL;
  if (!result.ok) {
    const labels = ERROR_LABELS as Readonly<Record<string, string | undefined>>;
    return { kind: 'error', label: labels[result.code] ?? 'Formula error', message: result.message ?? labels[result.code] ?? 'The formula could not be computed.' };
  }
  const value = result.value;
  if (Array.isArray(value)) {
    const list = value as readonly (string | number | boolean | null)[];
    if (list.length === 0) return EMPTY_CELL;
    const shown = list.slice(0, LIST_PREVIEW_MAX).map((entry) => scalarText(entry, family === 'list' ? null : family));
    return { kind: 'text', text: list.length > LIST_PREVIEW_MAX ? `${shown.join(', ')}, and ${list.length - LIST_PREVIEW_MAX} more` : shown.join(', ') };
  }
  const scalar = value as string | number | boolean | null;
  if (scalar === null || scalar === '') return EMPTY_CELL;
  return { kind: 'text', text: scalarText(scalar, family) };
}

/** The same cell as plain text for an accessible label or a title attribute. */
export function cellPlainText(cell: CellDisplay, relationName: (id: string) => string = (id) => id): string {
  switch (cell.kind) {
    case 'empty': return 'empty';
    case 'text': return cell.text;
    case 'check': return cell.checked ? 'Checked' : 'Not checked';
    case 'chips': return cell.entries.map((entry) => entry.text).join(', ');
    case 'relation': return cell.ids.map(relationName).join(', ');
    case 'link': return cell.text;
    case 'error': return `${cell.label}`;
  }
}

// ---- Hints ------------------------------------------------------------------------------------------------------------------------------------------

export interface PageHint { readonly id: 'scan' | 'volatile' | 'truncated'; readonly text: string }

/** Quiet notes about how a page was evaluated (never an error): shown as a tooltip and a small tag, not a banner. */
export function pageHints(page: Pick<SaveSphereQueryResult, 'plan' | 'volatile' | 'truncated'>): PageHint[] {
  const hints: PageHint[] = [];
  if (page.plan === 'candidate-scan') hints.push({ id: 'scan', text: 'Evaluated by scan: this view filters or sorts on a computed property, so the Hub read up to 5,000 candidates and computed them.' });
  if (page.volatile) hints.push({ id: 'volatile', text: 'Depends on the clock: today, now or a relative date. It is read again each time and never cached.' });
  if (page.truncated) hints.push({ id: 'truncated', text: 'The scan stopped at 5,000 candidates, so the rows shown are not everything. Narrow the query to see the rest.' });
  return hints;
}

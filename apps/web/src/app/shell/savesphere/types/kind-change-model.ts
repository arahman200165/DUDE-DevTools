import type { SaveSpherePropertyKindChangePreview, SaveSpherePropertyKindChangeSummary, SaveSpherePropertyValue } from '@dude-devtools/contracts/hub';
import { PROPERTY_KIND_LABELS, type PropertyDraft } from './property-model';
import { configOfDraft } from './property-model';
import type { PropertyDefKind } from '@dude-devtools/savesphere';

/**
 * The view model of the two-step property kind change (32-SS5, Milestone 1009; PD-244): the request a draft describes, the rows and notes a preview shows (convertible, kept with loss, dropped, samples), whether
 * the owner must acknowledge a loss, and the result sentence. The state machine itself is `confirm-flow.ts`. Pure.
 */

export interface KindChangeRequest { readonly propertyId: string; readonly kind: PropertyDefKind; readonly config: ReturnType<typeof configOfDraft> | undefined }

/** The request for changing property `propertyId` to the kind of `draft` (and its config when the kind has one). Formula and rollup targets are not offered by a conversion: they are defined, not converted to. */
export function kindChangeRequest(propertyId: string, draft: PropertyDraft): KindChangeRequest {
  // Select and multi-select send no config: the Hub then creates the options from the existing text values. Date and relation send the owner's choice.
  const withConfig = draft.kind === 'date' || draft.kind === 'relation';
  return { propertyId, kind: draft.kind, config: withConfig ? configOfDraft(draft, '') : undefined };
}

/** The kinds a stored property can convert to (never to or from a computed kind: those are defined, not converted). */
export const CONVERTIBLE_KINDS: readonly PropertyDefKind[] = ['text', 'number', 'checkbox', 'date', 'select', 'multi-select', 'url', 'relation'];

export const canConvertFrom = (kind: PropertyDefKind): boolean => CONVERTIBLE_KINDS.includes(kind);

export interface KindChangeRow { readonly label: string; readonly value: string }

export function kindChangeRows(summary: SaveSpherePropertyKindChangeSummary): KindChangeRow[] {
  return [
    { label: 'Change', value: `${PROPERTY_KIND_LABELS[summary.fromKind]} to ${PROPERTY_KIND_LABELS[summary.toKind]}` },
    { label: 'Values in all', value: String(summary.total) },
    { label: 'Convert exactly', value: String(summary.convertible) },
    { label: 'Kept with information lost', value: String(summary.lossy) },
    { label: 'Removed (no representation)', value: String(summary.dropped) },
  ];
}

/** True when the preview loses something: a lossy value or a removed one asks for an explicit acknowledgement. */
export const losesValues = (summary: Pick<SaveSpherePropertyKindChangeSummary, 'lossy' | 'dropped'>): boolean => summary.lossy + summary.dropped > 0;

export function kindChangeNotes(summary: SaveSpherePropertyKindChangeSummary): string[] {
  const notes: string[] = [];
  if (summary.noop) notes.push('Nothing would change: the kind and its settings are the same.');
  if (summary.total === 0) notes.push('No item has a value for this property, so only the definition changes.');
  if (summary.dropped > 0) notes.push('Removed values leave the items; the Hub keeps them with the change so it can be undone.');
  return notes;
}

export const acknowledgementText = (summary: Pick<SaveSpherePropertyKindChangeSummary, 'lossy' | 'dropped'>): string =>
  `I understand that ${summary.lossy} value${summary.lossy === 1 ? '' : 's'} will lose information and ${summary.dropped} will be removed.`;

/** A sample value as text (a list is joined; a boolean is yes or no). A value is data: the caller renders it in its own element. */
export function sampleText(value: SaveSpherePropertyValue | null): string {
  if (value === null) return '(empty)';
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  const text = String(value);
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
}

export const OUTCOME_LABELS: Readonly<Record<'converted' | 'lossy' | 'dropped', string>> = { converted: 'Converts', lossy: 'Kept, with loss', dropped: 'Removed' };

export function kindChangeResultText(result: { converted: number; lossy: number; dropped: number; total: number }): string {
  return `Done. ${result.total} value${result.total === 1 ? '' : 's'} checked: ${result.converted} converted, ${result.lossy} kept with loss, ${result.dropped} removed.`;
}

export type KindChangePreview = SaveSpherePropertyKindChangePreview;

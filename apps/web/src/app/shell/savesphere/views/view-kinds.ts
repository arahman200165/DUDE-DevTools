import type { SaveSphereView } from '@dude-devtools/contracts/hub';

/**
 * The view-kind registry (32-SS5, Milestone 1011; PD-246). The contract knows five kinds (`list`, `table`, `board`, `calendar`, `gallery`); this registry lists the ones the workspace can DRAW. Milestone 1011 registers
 * `table` and `list`; Milestone 1012 adds `board`, `calendar` and `gallery` by adding a descriptor here and a renderer in `view-renderers.ts`, with no change to the workspace, the store or the builder. The kind
 * selector lists only registered kinds, so nothing is shown that cannot be opened. Pure: no signal, no Hub.
 */

export type ViewKind = SaveSphereView['kind'];

export interface ViewKindDescriptor {
  readonly kind: ViewKind;
  readonly label: string;
  /** One line about what the kind shows, for the kind selector. */
  readonly hint: string;
  /** Whether the kind draws group headers. */
  readonly groups: boolean;
  /** Whether the kind edits property values in place. */
  readonly editsCells: boolean;
}

export const VIEW_KIND_REGISTRY: readonly ViewKindDescriptor[] = [
  { kind: 'table', label: 'Table', hint: 'A column per property, with sorting, resizing and in-place editing.', groups: true, editsCells: true },
  { kind: 'list', label: 'List', hint: 'Compact rows: title, type, a few properties, tags and when it changed.', groups: true, editsCells: false },
];

/** The kinds the selector offers, in order. */
export const selectableKinds = (): readonly ViewKindDescriptor[] => VIEW_KIND_REGISTRY;

export const isRegisteredKind = (kind: string): kind is ViewKind => VIEW_KIND_REGISTRY.some((descriptor) => descriptor.kind === kind);

export const DEFAULT_VIEW_KIND: ViewKind = 'table';

/** A kind with no renderer yet (a view made by a newer build) is drawn as the default kind, and says so. */
export function effectiveKind(kind: ViewKind): { readonly kind: ViewKind; readonly fallback: boolean } {
  return isRegisteredKind(kind) ? { kind, fallback: false } : { kind: DEFAULT_VIEW_KIND, fallback: true };
}

export const descriptorOf = (kind: ViewKind): ViewKindDescriptor => VIEW_KIND_REGISTRY.find((descriptor) => descriptor.kind === kind) ?? (VIEW_KIND_REGISTRY[0] as ViewKindDescriptor);

export const KIND_FALLBACK_TEXT = 'This view uses a layout this version does not draw yet, so it is shown as a table.';

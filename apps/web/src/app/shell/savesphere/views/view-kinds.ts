import type { SaveSphereView } from '@dude-devtools/contracts/hub';

/**
 * The view-kind registry (32-SS5, Milestone 1011; PD-246). The contract knows five kinds (`list`, `table`, `board`, `calendar`, `gallery`); this registry lists the ones the workspace can DRAW. Milestone 1011 registered
 * `table` and `list`; Milestone 1012 added `board`, `calendar` and `gallery` by adding a descriptor here and a renderer in `view-renderers.ts` (and the builder shows each kind's settings). The kind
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
  { kind: 'board', label: 'Board', hint: 'A column per choice of a select or checkbox property. Drag a card to change it.', groups: true, editsCells: true },
  { kind: 'calendar', label: 'Calendar', hint: 'A month or week of items on the day of a date property. Drag an item to change its date.', groups: false, editsCells: true },
  { kind: 'gallery', label: 'Gallery', hint: 'Cards with a cover image: the cover property, else the first image attachment.', groups: true, editsCells: false },
];

/** The kinds whose own settings (a board's grouping, a calendar's date property, a gallery's cover) are chosen in the builder instead of its "Group by". */
export const KINDS_WITH_SETTINGS: readonly ViewKind[] = ['board', 'calendar', 'gallery'];
/** The kinds that read the view with an overlay of their own (a board draws its grouped property, a calendar asks for its visible range), so the store does not read the plain view for them first. */
export const KINDS_WITH_OVERLAY: readonly ViewKind[] = ['board', 'calendar'];
export const readsWithOverlay = (kind: ViewKind): boolean => KINDS_WITH_OVERLAY.includes(kind);
export const hasKindSettings = (kind: ViewKind): boolean => KINDS_WITH_SETTINGS.includes(kind);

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

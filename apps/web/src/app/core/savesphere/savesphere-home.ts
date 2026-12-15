import type { SaveSphereItem } from '@dude-devtools/contracts/hub';
import type { SaveSphereFilters } from './savesphere-filters';
import { TYPE_LABELS, formatRelativeTime, itemFlags, itemTitle } from './savesphere-view-model';
import type { SaveSphereError } from './savesphere.port';

/** The Home panels that read items from the Hub (the Resurfaced panel arrives with 32-SS5 Track D and has no data to read, PD-160; Agenda, Cards and Reminders read through the lazy structure stores, Milestone 1023). */
export type SaveSphereHomeSectionId = 'recent' | 'pinned' | 'review';

/** Rows a data panel asks for: the per-instance `limit` config is clamped to this range (the manifest declares the same bounds). */
export const HOME_LIMIT = { min: 3, max: 20, default: 5 } as const;

export const clampHomeLimit = (value: number): number => Math.min(HOME_LIMIT.max, Math.max(HOME_LIMIT.min, Math.trunc(Number.isFinite(value) ? value : HOME_LIMIT.default)));

export type HomeLoadStatus = 'idle' | 'loading' | 'loaded' | 'error' | 'unavailable';

/** What a panel section holds: the items the Hub last answered, whether the Hub said there were more, and the error when the last load failed. */
export interface HomeSection {
  readonly status: HomeLoadStatus;
  readonly items: readonly SaveSphereItem[];
  readonly hasMore: boolean;
  readonly error: SaveSphereError | null;
}

export const EMPTY_HOME_SECTION: HomeSection = { status: 'idle', items: [], hasMore: false, error: null };

export interface HomeRow {
  readonly id: string;
  readonly title: string;
  readonly typeLabel: string;
  readonly updated: string;
  readonly updatedIso: string;
  /** Text labels only (color is never the only cue); on the Needs review panel the first one is why the item is there. */
  readonly flags: readonly string[];
}

/** Why an item is on the Needs review list (PD-159, PD-160): a conflict copy, an item edited after it was deleted elsewhere, or a plain flag. */
export function reviewReason(item: SaveSphereItem): string {
  if (item.conflictOf !== null) return 'Conflict copy';
  if (item.deletedEdit) return 'Edited after deletion';
  return 'Needs review';
}

const REVIEW_FLAGS = new Set(['Needs review', 'Conflict copy', 'Edited after deletion']);

export function toHomeRow(item: SaveSphereItem, section: SaveSphereHomeSectionId, now: number): HomeRow {
  const flags = itemFlags(item).filter((flag) => !(section === 'pinned' && flag === 'Pinned') && !(section === 'review' && REVIEW_FLAGS.has(flag)));
  return {
    id: item.id,
    title: itemTitle(item),
    typeLabel: TYPE_LABELS[item.type],
    updated: formatRelativeTime(item.updatedAt, now),
    updatedIso: item.updatedAt,
    flags: section === 'review' ? [reviewReason(item), ...flags] : flags,
  };
}

export interface HomeSectionView {
  readonly state: 'loading' | 'empty' | 'rows' | 'error' | 'unavailable';
  readonly rows: readonly HomeRow[];
  /** The fixed sentence to show for `empty`, `error` and `unavailable`. */
  readonly message: string;
  readonly hasMore: boolean;
}

export const HOME_EMPTY_MESSAGES: Readonly<Record<SaveSphereHomeSectionId, string>> = {
  recent: 'No notes yet. Create one from SaveSphere.',
  pinned: 'Nothing is pinned. Pin a note to keep it here.',
  review: 'Nothing needs review.',
};

export const HOME_UNAVAILABLE_MESSAGE = 'SaveSphere is available on the web page your Hub serves.';

/** Honest placeholder for the one panel whose data does not exist until 32-SS5 Track D (PD-160, PD-259): it says so and shows nothing invented. */
export const RESURFACED_PLACEHOLDER = 'Resurfaced notes arrive in a later SaveSphere release. Nothing is resurfaced yet.';

/** Where a panel's "View all" goes: the library on the matching slice (the default slice shows the Needs review list on top). */
export const HOME_VIEW_ALL: Readonly<Record<SaveSphereHomeSectionId, { readonly label: string; readonly filters: Partial<SaveSphereFilters> }>> = {
  recent: { label: 'Open library', filters: {} },
  pinned: { label: 'View pinned', filters: { pinnedOnly: true } },
  review: { label: 'Open Needs review', filters: {} },
};

export function homeSectionView(id: SaveSphereHomeSectionId, section: HomeSection, now: number, limit: number): HomeSectionView {
  const empty = { rows: [] as readonly HomeRow[], hasMore: false };
  switch (section.status) {
    case 'unavailable':
      return { ...empty, state: 'unavailable', message: HOME_UNAVAILABLE_MESSAGE };
    case 'error':
      return { ...empty, state: 'error', message: section.error?.message ?? 'SaveSphere could not be loaded.' };
    case 'idle':
    case 'loading':
      // A reload keeps showing what was loaded; only the very first load is a bare "loading".
      if (section.items.length === 0) return { ...empty, state: 'loading', message: '' };
  }
  if (section.items.length === 0) return { ...empty, state: 'empty', message: HOME_EMPTY_MESSAGES[id] };
  const rows = section.items.slice(0, limit).map((item) => toHomeRow(item, id, now));
  return { state: 'rows', rows, message: '', hasMore: section.hasMore || section.items.length > limit };
}

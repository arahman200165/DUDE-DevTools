import type { QueryCondition, QueryFilterGroup } from '@dude-devtools/savesphere';
import type { Day } from './calendar-model';
import type { QueryDraft } from './query-builder-model';

/**
 * An overlay on the evaluated query (32-SS5, Milestone 1012; PD-246): what a view kind adds to the open view's query WHEN IT READS, never to what is saved. A calendar ANDs a date-range filter onto the view's own
 * filters (the visible month or week), a board and a calendar make sure the property they draw is among the values the rows carry, and a calendar reads ungrouped (it places the items itself). The saved view and the
 * draft the builder edits are untouched; only the query that goes to the Hub is changed. Pure: no signal, no Hub.
 */
export interface EvalOverlay {
  /** Filter groups ANDed onto the view's own (groups combine with AND). */
  readonly filters: readonly QueryFilterGroup[];
  /** Properties the rows must carry values for, added after the view's own visible properties. */
  readonly alsoVisible: readonly string[];
  /** Read without the view's grouping. */
  readonly ungrouped: boolean;
}

export const NO_OVERLAY: EvalOverlay = { filters: [], alsoVisible: [], ungrouped: false };

/** The draft as it is evaluated: the view's own query with the overlay on top (a copy; the draft is never changed). */
export function applyOverlay(draft: QueryDraft, overlay: EvalOverlay | null): QueryDraft {
  if (overlay === null) return draft;
  const visible = [...draft.visibleProperties];
  for (const id of overlay.alsoVisible) if (!visible.includes(id)) visible.push(id);
  return {
    ...draft,
    filters: [...draft.filters, ...overlay.filters.map((group) => structuredClone(group))],
    group: overlay.ungrouped ? null : draft.group,
    visibleProperties: visible,
  };
}

/** Two overlays that ask the same question (so a re-render does not re-read). */
export const overlaysEqual = (a: EvalOverlay | null, b: EvalOverlay | null): boolean => JSON.stringify(a) === JSON.stringify(b);

const propertyCondition = (propertyId: string, rest: Record<string, unknown>): QueryCondition => ({ field: 'property', propertyId, ...rest }) as unknown as QueryCondition;

/** Items whose date property falls on a day from `from` to `to` (inclusive). */
export const dateRangeGroup = (propertyId: string, from: Day, to: Day): QueryFilterGroup => ({ mode: 'and', conditions: [propertyCondition(propertyId, { op: 'between', from, to })] });

/** Items of `typeId` that have no value for the date property (the "Unscheduled" list: another type's items have no such property, so they are left out). */
export const unscheduledGroups = (propertyId: string, typeId: string): QueryFilterGroup[] => [
  { mode: 'and', conditions: [propertyCondition(propertyId, { op: 'empty' })] },
  { mode: 'and', conditions: [{ field: 'type', op: 'type-is', values: [typeId] } as unknown as QueryCondition] },
];

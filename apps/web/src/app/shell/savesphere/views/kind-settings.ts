import type { QueryGroup } from '@dude-devtools/savesphere';
import type { CalendarMode } from './calendar-model';
import type { QueryDraft } from './query-builder-model';
import type { PropertyChoice } from './view-defs';

/**
 * Where each view kind keeps its own settings (32-SS5, Milestone 1012; PD-246). The stored view has no free-form per-kind field (the contract is closed and Milestone 1012 does not change it), so a kind's
 * settings live in fields the contract already has, and every one of them is something the same query model validates:
 *
 *  - **Board**: the property it is grouped by is the view's `groupBy` (a select or checkbox property, not computed). The cards show the view's visible properties.
 *  - **Calendar**: the date property and the layout are the view's `groupBy` with a date bucket: `<datePropertyId>_month` or `<datePropertyId>_week`. The calendar reads the view ungrouped (it places the items
 *    itself), so the bucket only records the choice. The cards show the visible properties.
 *  - **Gallery**: the cover property is the FIRST `url` property among the view's visible properties, and it is drawn as the cover, not as text. The other visible properties are the card's properties.
 *
 * Pure: no signal, no Hub.
 */

const isLive = (choice: PropertyChoice | undefined): choice is PropertyChoice => choice !== undefined && !choice.computed;

/** The properties a board can be grouped by: stored select and checkbox properties. */
export const boardGroupChoices = (choices: readonly PropertyChoice[]): PropertyChoice[] => choices.filter((choice) => !choice.computed && (choice.kind === 'select' || choice.kind === 'checkbox'));

/** The properties a calendar can be placed by: stored date properties. */
export const dateChoices = (choices: readonly PropertyChoice[]): PropertyChoice[] => choices.filter((choice) => !choice.computed && choice.kind === 'date');

export const urlChoices = (choices: readonly PropertyChoice[]): PropertyChoice[] => choices.filter((choice) => !choice.computed && choice.kind === 'url');

// ---- Board ------------------------------------------------------------------------------------------------------------------------------------------

/** The board's grouping property, or null when none is set, it is gone, or it is not one a board can group by. */
export function boardGroupOf(group: QueryGroup | null, choices: readonly PropertyChoice[]): PropertyChoice | null {
  if (group === null) return null;
  const choice = choices.find((candidate) => candidate.id === group.propertyId);
  return isLive(choice) && (choice.kind === 'select' || choice.kind === 'checkbox') ? choice : null;
}

export const withBoardGroup = (draft: QueryDraft, propertyId: string | null): QueryDraft => ({ ...draft, group: propertyId === null || propertyId === '' ? null : { propertyId } });

// ---- Calendar ---------------------------------------------------------------------------------------------------------------------------------------

export interface CalendarSettings { readonly property: PropertyChoice | null; readonly mode: CalendarMode }

/** The calendar's date property and layout (a month unless the group says week; a bucket of day or year is read as a month). */
export function calendarSettingsOf(group: QueryGroup | null, choices: readonly PropertyChoice[]): CalendarSettings {
  const choice = group === null ? undefined : choices.find((candidate) => candidate.id === group.propertyId);
  return { property: isLive(choice) && choice.kind === 'date' ? choice : null, mode: group?.bucket === 'week' ? 'week' : 'month' };
}

export const withCalendarSettings = (draft: QueryDraft, propertyId: string | null, mode: CalendarMode): QueryDraft => ({
  ...draft, group: propertyId === null || propertyId === '' ? null : { propertyId, bucket: mode },
});

// ---- Gallery ----------------------------------------------------------------------------------------------------------------------------------------

/** The cover property: the first visible property that is a stored URL. */
export function coverPropertyOf(visible: readonly string[], choices: readonly PropertyChoice[]): PropertyChoice | null {
  for (const id of visible) {
    const choice = choices.find((candidate) => candidate.id === id);
    if (isLive(choice) && choice.kind === 'url') return choice;
  }
  return null;
}

/** The visible properties with `propertyId` as the cover (moved to the front) or, for null, without the current cover. */
export function withCoverProperty(visible: readonly string[], choices: readonly PropertyChoice[], propertyId: string | null): string[] {
  const current = coverPropertyOf(visible, choices);
  if (propertyId === null || propertyId === '') return current === null ? [...visible] : visible.filter((id) => id !== current.id);
  return [propertyId, ...visible.filter((id) => id !== propertyId)];
}

// ---- Cards ------------------------------------------------------------------------------------------------------------------------------------------

/** The properties a card shows under its title: the visible ones in order, without the one the view is drawn by (the board's group, the calendar's date, the gallery's cover). */
export function cardProperties(visible: readonly string[], choices: readonly PropertyChoice[], exclude: readonly (string | null | undefined)[], max = 3): PropertyChoice[] {
  const skip = new Set(exclude.filter((id): id is string => typeof id === 'string'));
  return visible.filter((id) => !skip.has(id)).map((id) => choices.find((choice) => choice.id === id)).filter((choice): choice is PropertyChoice => choice !== undefined).slice(0, max);
}

import type { PropertyChoice } from './view-defs';

/**
 * The columns of the table view (32-SS5, Milestone 1011; PD-246): the title first, then one per visible property in the saved order; a width per column (clamped), and the stale ones (a property that no longer
 * exists) flagged so the table says so instead of drawing a blank column. Order and visibility live in the saved view's `visibleProperties`; widths are kept per device (the stored view has no width field: they depend on the screen).
 * Pure: no signal, no Hub.
 */

export const TITLE_COLUMN = 'title';
export const WIDTH_MIN = 80;
export const WIDTH_MAX = 640;
export const WIDTH_DEFAULT = 160;
export const TITLE_WIDTH_DEFAULT = 280;
export const RESIZE_STEP = 16;

export interface ColumnSpec {
  readonly id: string;
  readonly label: string;
  readonly width: number;
  /** The property behind the column; null for the title. */
  readonly choice: PropertyChoice | null;
  /** A visible property that no longer exists. */
  readonly stale: boolean;
  /** The key a sort on this column uses, or null when it cannot be sorted. */
  readonly sortKey: string | null;
}

export const clampWidth = (value: number): number => (Number.isFinite(value) ? Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, Math.round(value))) : WIDTH_DEFAULT);

export type ColumnWidths = Readonly<Record<string, number>>;

export function columnsOf(visible: readonly string[], choices: readonly PropertyChoice[], widths: ColumnWidths = {}): ColumnSpec[] {
  const byId = new Map(choices.map((choice) => [choice.id, choice]));
  const columns: ColumnSpec[] = [{ id: TITLE_COLUMN, label: 'Title', width: clampWidth(widths[TITLE_COLUMN] ?? TITLE_WIDTH_DEFAULT), choice: null, stale: false, sortKey: 'title' }];
  for (const id of visible) {
    const choice = byId.get(id) ?? null;
    columns.push({
      id,
      label: choice?.label ?? 'Removed property',
      width: clampWidth(widths[id] ?? WIDTH_DEFAULT),
      choice,
      stale: choice === null,
      sortKey: choice !== null && choice.sortable ? `property:${id}` : null,
    });
  }
  return columns;
}

/** The widths after resizing a column (the title included). */
export const resizeColumn = (widths: ColumnWidths, id: string, width: number): ColumnWidths => ({ ...widths, [id]: clampWidth(width) });

/** How many views' widths a device keeps: every saved view and the scratch query. */
export const WIDTH_VIEWS_MAX = 201;

/** The stored widths, with anything that is not a number dropped and each width clamped; null when the value is not an object. */
export function decodeViewWidths(raw: unknown): Readonly<Record<string, ColumnWidths>> | null {
  const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
  if (!isObject(raw)) return null;
  const views = Object.entries(raw).filter((entry): entry is [string, Record<string, unknown>] => isObject(entry[1])).slice(-WIDTH_VIEWS_MAX);
  return Object.fromEntries(views.map(([view, widths]) => [view, Object.fromEntries(Object.entries(widths).filter((w): w is [string, number] => typeof w[1] === 'number').map(([id, w]) => [id, clampWidth(w)]))]));
}

/** A keyboard resize: grow or shrink by one step. */
export const nudgeColumn = (widths: ColumnWidths, id: string, current: number, direction: -1 | 1): ColumnWidths => resizeColumn(widths, id, current + direction * RESIZE_STEP);

/** The total width of the grid, for the scroll area. */
export const gridWidth = (columns: readonly ColumnSpec[]): number => columns.reduce((sum, column) => sum + column.width, 0);

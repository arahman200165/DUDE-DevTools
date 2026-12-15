import type { PropertyDefRecord, SavedSearchRecord, ViewKind, ViewRecord } from '@dude-devtools/savesphere/structure';
import type { ReplicaComputedCell, ReplicaItem, ReplicaQueryResult } from '../types';
import { EMPTY_TEXT, editorKindOf, formatValue } from './property-model';
import type { TitleLookup } from './property-model';

/**
 * Pure view-models of the Android views screen (32-SS5, Milestone 1021; PD-245, PD-246): a saved view or saved search evaluated on this device and shown as rows of cells. Table and list views show their visible
 * properties; a board, calendar or gallery view is shown as a list (its own arrangement is a larger-screen surface). A cell edit goes through the property port, so it is the same validated write as the property panel.
 */

export const VIEW_KIND_LABELS: Readonly<Record<ViewKind, string>> = { list: 'List', table: 'Table', board: 'Board', calendar: 'Calendar', gallery: 'Gallery' };

export interface ViewChoice { readonly id: string; readonly kind: 'view' | 'search'; readonly name: string; readonly detail: string; readonly accessibilityLabel: string }

/** The picker's choices: saved views first, then saved searches (all of them evaluated on this device). */
export function viewChoices(views: readonly ViewRecord[], searches: readonly SavedSearchRecord[]): readonly ViewChoice[] {
  const out: ViewChoice[] = [];
  for (const view of views) {
    const detail = `${VIEW_KIND_LABELS[view.kind]} view${view.kind === 'table' || view.kind === 'list' ? '' : ', shown as a list here'}`;
    out.push({ id: view.id, kind: 'view', name: view.name, detail, accessibilityLabel: `${view.name}. ${detail}` });
  }
  for (const search of searches) out.push({ id: search.id, kind: 'search', name: search.name, detail: 'Saved search', accessibilityLabel: `${search.name}. Saved search` });
  return out;
}

export interface CellModel { readonly propertyId: string; readonly name: string; readonly text: string; readonly editable: boolean; readonly def: PropertyDefRecord | null }
export interface RowModel { readonly itemId: string; readonly item: ReplicaItem; readonly title: string; readonly cells: readonly CellModel[]; /** The stored values of the visible stored properties, by property id (what an editor starts from). */ readonly values: Readonly<Record<string, unknown>>; readonly accessibilityLabel: string }
export interface GroupModel { readonly key: string | null; readonly label: string; readonly rows: readonly RowModel[] }
export interface ViewModel { readonly columns: readonly string[]; readonly groups: readonly GroupModel[]; readonly total: number; readonly notes: readonly string[]; readonly hasMore: boolean }

const scalarText = (value: unknown): string => (value === null || value === undefined ? EMPTY_TEXT : String(value));

/** A computed cell in words: a value, a list, or `Error` for a typed refusal (never a failed page). */
export function computedText(cell: ReplicaComputedCell | undefined): string {
  if (cell === undefined) return EMPTY_TEXT;
  if (!cell.ok) return 'Error';
  return Array.isArray(cell.value) ? cell.value.map(scalarText).join(', ') : scalarText(cell.value);
}

export const itemTitleOf = (item: Pick<ReplicaItem, 'title'>): string => (item.title.trim() === '' ? 'Untitled' : item.title);

/** The columns of a view: its visible properties that have a definition on this device (a removed property is left out). */
export function columnsOf(visible: readonly string[], defs: ReadonlyMap<string, PropertyDefRecord>): readonly PropertyDefRecord[] {
  const out: PropertyDefRecord[] = [];
  for (const id of visible) { const def = defs.get(id); if (def !== undefined && def.deletedAt === null) out.push(def); }
  return out;
}

export function rowModel(row: ReplicaQueryResult['rows'][number], columns: readonly PropertyDefRecord[], titles: TitleLookup): RowModel {
  const cells = columns.map<CellModel>(def => {
    const computed = def.kind === 'formula' || def.kind === 'rollup';
    const text = computed ? computedText(row.computed[def.id]) : formatValue(def, row.values[def.id] ?? null, titles);
    return { propertyId: def.id, name: def.name, text, editable: editorKindOf(def) !== null, def };
  });
  const title = itemTitleOf(row.item);
  return { itemId: row.item.id, item: row.item, title, cells, values: row.values, accessibilityLabel: `${title}${cells.length === 0 ? '' : `. ${cells.map(cell => `${cell.name}: ${cell.text}`).join('. ')}`}` };
}

/** The relation targets of the visible cells, for the title lookup. */
export function relationTargets(result: ReplicaQueryResult, columns: readonly PropertyDefRecord[]): readonly string[] {
  const ids = new Set<string>();
  for (const def of columns) if (def.kind === 'relation') for (const row of result.rows) { const value = row.values[def.id]; if (Array.isArray(value)) for (const id of value) ids.add(id); }
  return [...ids].slice(0, 40);
}

/** The evaluated page as groups of rows (one unnamed group when the query does not group). */
export function viewModel(result: ReplicaQueryResult, columns: readonly PropertyDefRecord[], titles: TitleLookup): ViewModel {
  const rows = result.rows.map(row => rowModel(row, columns, titles));
  const byId = new Map(rows.map(row => [row.itemId, row]));
  const notes: string[] = [];
  if (result.truncated) notes.push('This view covers only the first 5,000 matches on this device.');
  let groups: GroupModel[];
  if (result.groups.length > 0) {
    groups = result.groups.map(group => ({ key: group.key, label: group.key === null || group.key === '' ? 'No value' : group.key, rows: group.itemIds.map(id => byId.get(id)).filter((row): row is RowModel => row !== undefined) })).filter(group => group.rows.length > 0);
  } else groups = [{ key: null, label: '', rows }];
  return { columns: ['Title', ...columns.map(def => def.name)], groups, total: rows.length, notes, hasMore: result.nextCursor !== null };
}

export const emptyViewText = 'Nothing matches this view on this device.';

/** A next page appended to what is shown: rows in order, and a group continued across the page boundary keeps one heading. */
export function mergePages(first: ReplicaQueryResult, next: ReplicaQueryResult): ReplicaQueryResult {
  const groups = first.groups.map(group => ({ ...group, itemIds: [...group.itemIds] }));
  for (const group of next.groups) {
    const same = groups.find(candidate => candidate.key === group.key);
    if (same === undefined) groups.push({ ...group, itemIds: [...group.itemIds] }); else same.itemIds.push(...group.itemIds);
  }
  return { ...next, rows: [...first.rows, ...next.rows], groups, truncated: first.truncated || next.truncated };
}

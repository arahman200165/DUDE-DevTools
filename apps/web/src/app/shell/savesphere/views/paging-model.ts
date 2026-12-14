import type { SaveSphereQueryGroupBucket, SaveSphereQueryResult, SaveSphereQueryRow } from '@dude-devtools/contracts/hub';
import type { QueryGroup } from '@dude-devtools/savesphere';
import { BUCKET_LABELS } from './query-builder-model';
import { optionName, relationTitle, type TitleLookup } from '../properties/property-values';
import type { PropertyChoice } from './view-defs';

/**
 * Pages and groups of a view (32-SS5, Milestone 1011; PD-246): a page is up to 200 rows with a keyset cursor; "Load more" appends the next page (a row that arrives twice, because the data moved between pages,
 * is kept once, in its first place) and a group that continues across the page boundary stays one group. Group headers say how many rows are loaded, and the last one says "so far" while more pages remain. Pure: no signal, no Hub.
 */

export type Row = SaveSphereQueryRow;

export interface PageState {
  readonly rows: readonly Row[];
  readonly groups: readonly SaveSphereQueryGroupBucket[];
  readonly nextCursor: string | null;
  readonly plan: SaveSphereQueryResult['plan'];
  readonly volatile: boolean;
  readonly truncated: boolean;
  readonly queryHash: string;
  readonly evaluatedAt: string;
}

export const emptyPage = (): PageState => ({ rows: [], groups: [], nextCursor: null, plan: 'sql', volatile: false, truncated: false, queryHash: '', evaluatedAt: '' });

export const pageFromResult = (result: SaveSphereQueryResult): PageState => ({
  rows: result.rows, groups: result.groups, nextCursor: result.nextCursor, plan: result.plan, volatile: result.volatile, truncated: result.truncated, queryHash: result.queryHash, evaluatedAt: result.evaluatedAt,
});

/** Appends the next page. Rows already held are not added twice; buckets of the same key that meet at the boundary are merged. The plan, volatility and cursor are the newest page's. */
export function appendPage(state: PageState, next: SaveSphereQueryResult): PageState {
  const seen = new Set(state.rows.map((row) => row.item.id));
  const fresh = next.rows.filter((row) => !seen.has(row.item.id));
  const freshIds = new Set(fresh.map((row) => row.item.id));
  const groups = state.groups.map((group) => ({ key: group.key, itemIds: [...group.itemIds] }));
  for (const bucket of next.groups) {
    const ids = bucket.itemIds.filter((id) => freshIds.has(id));
    if (ids.length === 0) continue;
    const last = groups[groups.length - 1];
    if (last !== undefined && last.key === bucket.key) last.itemIds.push(...ids);
    else groups.push({ key: bucket.key, itemIds: ids });
  }
  return { rows: [...state.rows, ...fresh], groups, nextCursor: next.nextCursor, plan: next.plan, volatile: next.volatile || state.volatile, truncated: next.truncated || state.truncated, queryHash: next.queryHash, evaluatedAt: next.evaluatedAt };
}

export interface Section {
  /** `null` for the rows with no value, and for an ungrouped view. */
  readonly key: string | null;
  readonly label: string | null;
  readonly rows: readonly Row[];
  readonly count: number;
  /** The count may still grow (the last group of a page that has a next page). */
  readonly partial: boolean;
}

export const NO_VALUE_LABEL = 'No value';

export interface GroupLabelContext {
  readonly group: QueryGroup | null;
  readonly choice: PropertyChoice | undefined;
  readonly titleOf: TitleLookup;
}

/** The header text of a group: an option's name, Checked or Not checked, a date bucket, a related item's title or "No value". */
export function groupLabel(key: string | null, context: GroupLabelContext): string {
  if (key === null) return NO_VALUE_LABEL;
  const { choice, group } = context;
  if (choice === undefined) return key;
  switch (choice.family) {
    case 'select': return optionName(choice.def, key);
    case 'checkbox': return key === 'true' || key === '1' ? 'Checked' : 'Not checked';
    case 'date': return group?.bucket === undefined ? key : `${BUCKET_LABELS[group.bucket]} ${key}`;
    case 'relation': return relationTitle(context.titleOf, key);
    default: return key;
  }
}

/** The rows as sections: one for an ungrouped view, one per group otherwise (rows in page order). */
export function sectionsOf(state: PageState, context: GroupLabelContext): Section[] {
  if (context.group === null || state.groups.length === 0) {
    return state.rows.length === 0 ? [] : [{ key: null, label: null, rows: state.rows, count: state.rows.length, partial: state.nextCursor !== null }];
  }
  const byId = new Map(state.rows.map((row) => [row.item.id, row]));
  const sections: Section[] = [];
  state.groups.forEach((bucket, index) => {
    const rows = bucket.itemIds.map((id) => byId.get(id)).filter((row): row is Row => row !== undefined);
    if (rows.length === 0) return;
    sections.push({ key: bucket.key, label: groupLabel(bucket.key, context), rows, count: rows.length, partial: state.nextCursor !== null && index === state.groups.length - 1 });
  });
  return sections;
}

/** "12 loaded" or "12 so far" for a group header. */
export const countText = (section: Pick<Section, 'count' | 'partial'>): string => `${section.count}${section.partial ? ' so far' : ''}`;

/** The summary under the rows: how many are shown and whether more can be loaded. */
export function pageSummary(state: Pick<PageState, 'rows' | 'nextCursor' | 'truncated'>): string {
  const shown = `${state.rows.length} ${state.rows.length === 1 ? 'row' : 'rows'} shown`;
  if (state.truncated) return `${shown}. The Hub scanned its first 5,000 candidates only, so this is not everything.`;
  return state.nextCursor === null ? `${shown}. That is everything.` : shown;
}

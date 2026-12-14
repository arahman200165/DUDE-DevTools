import type { SaveSpherePropertyDef } from '@dude-devtools/contracts/hub';
import { selectOptionsOf } from '@dude-devtools/savesphere';
import { optionDotClass, optionName, sameValue, type StoredValue } from '../properties/property-values';
import type { Row } from './paging-model';

/**
 * The pure rules of the board view (32-SS5, Milestone 1012; PD-246): the columns of a select or checkbox property (one per option in the property's order, "No value" first for a select, "Not checked" and "Checked"
 * for a checkbox, a "Removed option" column for a value whose option is gone), which loaded cards sit in which column, which columns may still have cards on a page that has not been read yet, the plan for moving a card
 * to a column (an ordinary property write of the grouped property) and the plan for undoing it (a compensating write of the previous value). Pure: no signal, no Hub.
 */

type Def = Pick<SaveSpherePropertyDef, 'kind' | 'config'>;

export type BoardKind = 'select' | 'checkbox';
export const isBoardKind = (kind: string): kind is BoardKind => kind === 'select' || kind === 'checkbox';

export const NO_VALUE_LABEL = 'No value';
export const CHECKED_LABEL = 'Checked';
export const NOT_CHECKED_LABEL = 'Not checked';

/** More cards: `partial` the column's last page is not the end, `unloaded` the column comes after the last page read, so its cards are not read yet. */
export type ColumnMore = 'none' | 'partial' | 'unloaded';

export interface BoardColumn {
  /** The group key: an option ID, `true` or `false` for a checkbox, `null` for no value. */
  readonly key: string | null;
  /** A stable DOM id suffix. */
  readonly id: string;
  readonly label: string;
  readonly dot: string | null;
  /** A column for a value whose option no longer exists: cards can leave it but nothing can be moved into it. */
  readonly removed: boolean;
  readonly cards: readonly Row[];
  readonly more: ColumnMore;
}

/** The column a stored value belongs to. A checkbox with no stored value is unchecked. */
export function columnKeyOf(kind: BoardKind, value: StoredValue | null | undefined): string | null {
  if (kind === 'checkbox') return value === true ? 'true' : 'false';
  return typeof value === 'string' && value !== '' ? value : null;
}

/** A page's group bucket key read the same way (a checkbox bucket with no value is the unchecked column). */
export const bucketKeyOf = (kind: BoardKind, key: string | null): string | null => (kind === 'checkbox' ? (key === 'true' || key === '1' ? 'true' : 'false') : key);

/** The value a group bucket key stands for (what a card whose row carries no value for the property still holds). */
export const valueFromBucket = (kind: BoardKind, key: string | null): StoredValue | null => (kind === 'checkbox' ? key === 'true' || key === '1' : key);

export const columnDomId = (key: string | null): string => `col-${key ?? 'none'}`;

export interface ColumnInput {
  readonly def: Def;
  readonly rows: readonly Row[];
  /** The value each row holds now (an edit in flight counts). */
  readonly valueOf: (row: Row) => StoredValue | null;
  /** The group keys of the loaded page, in page order. */
  readonly bucketKeys: readonly (string | null)[];
  /** Whether a next page exists. */
  readonly hasMore: boolean;
}

export function buildBoardColumns(input: ColumnInput): BoardColumn[] {
  const { def, rows } = input;
  if (!isBoardKind(def.kind)) return [];
  const kind = def.kind;
  const byKey = new Map<string | null, Row[]>();
  for (const row of rows) {
    const key = columnKeyOf(kind, input.valueOf(row));
    const list = byKey.get(key);
    if (list === undefined) byKey.set(key, [row]);
    else list.push(row);
  }
  const loaded = input.bucketKeys.map((key) => bucketKeyOf(kind, key));
  const last = loaded.length === 0 ? undefined : loaded[loaded.length - 1];
  const more = (key: string | null): ColumnMore => {
    if (!input.hasMore) return 'none';
    if (loaded.length > 0 && key === last) return 'partial';
    return loaded.includes(key) ? 'none' : 'unloaded';
  };
  const make = (key: string | null, label: string, dot: string | null, removed = false): BoardColumn => ({ key, id: columnDomId(key), label, dot, removed, cards: byKey.get(key) ?? [], more: more(key) });

  if (kind === 'checkbox') return [make('false', NOT_CHECKED_LABEL, null), make('true', CHECKED_LABEL, null)];

  const options = selectOptionsOf(def.config as Record<string, unknown>);
  const known = new Set(options.map((option) => option.id));
  const columns: BoardColumn[] = [make(null, NO_VALUE_LABEL, null)];
  for (const option of options) columns.push(make(option.id, option.name, optionDotClass(def, option.id)));
  for (const key of byKey.keys()) if (key !== null && !known.has(key)) columns.push(make(key, optionName(def, key), null, true));
  return columns;
}

/** The column to the left (-1) or right (+1) of `key`, or null at the edge. A column nothing can be moved into (a removed option) is skipped. */
export function adjacentColumn(columns: readonly BoardColumn[], key: string | null, delta: -1 | 1): BoardColumn | null {
  let index = columns.findIndex((column) => column.key === key);
  if (index < 0) return null;
  for (index += delta; index >= 0 && index < columns.length; index += delta) {
    const column = columns[index] as BoardColumn;
    if (!column.removed) return column;
  }
  return null;
}

// ---- Moving and undoing -----------------------------------------------------------------------------------------------------------------------------

export type MoveRefusal = 'same-column' | 'unknown-option' | 'not-a-board-property';

export const MOVE_REFUSAL_TEXT: Readonly<Record<MoveRefusal, string>> = {
  'same-column': 'That card is already in that column.',
  'unknown-option': 'That option no longer exists, so nothing was moved.',
  'not-a-board-property': 'This board is not grouped by a select or checkbox property.',
};

export interface MovePlan {
  readonly ok: true;
  /** The value to write; `null` clears (the "No value" column). */
  readonly value: StoredValue | null;
  /** What the property held before, for undo. */
  readonly previous: StoredValue | null;
  readonly fromKey: string | null;
  readonly toKey: string | null;
}

/** The write that moves a card whose property holds `previous` to column `toKey`, or the reason it cannot. */
export function planMove(input: { readonly def: Def; readonly previous: StoredValue | null; readonly toKey: string | null }): MovePlan | { readonly ok: false; readonly reason: MoveRefusal } {
  const { def, previous, toKey } = input;
  if (!isBoardKind(def.kind)) return { ok: false, reason: 'not-a-board-property' };
  const fromKey = columnKeyOf(def.kind, previous);
  if (fromKey === toKey) return { ok: false, reason: 'same-column' };
  if (def.kind === 'checkbox') return { ok: true, value: toKey === 'true', previous, fromKey, toKey };
  if (toKey !== null && !selectOptionsOf(def.config as Record<string, unknown>).some((option) => option.id === toKey)) return { ok: false, reason: 'unknown-option' };
  return { ok: true, value: toKey, previous, fromKey, toKey };
}

/** What a finished move remembers so it can be undone. */
export interface MoveRecord {
  readonly itemId: string;
  readonly propertyId: string;
  /** The value the move wrote (what the Hub confirmed). */
  readonly value: StoredValue | null;
  readonly previous: StoredValue | null;
}

export type UndoPlan = { readonly ok: true; readonly value: StoredValue | null } | { readonly ok: false; readonly reason: 'already-undone' | 'changed-since' };

export const UNDO_REFUSAL_TEXT: Readonly<Record<'already-undone' | 'changed-since', string>> = {
  'already-undone': 'That card already has its earlier value.',
  'changed-since': 'That card was changed again after the move, so the undo was skipped. Nothing was written.',
};

/**
 * Undo is a compensating write: the previous value is written as another ordinary property write at the revision the move produced. It is skipped when the card no longer holds what the move wrote (it was
 * changed again here or elsewhere), so an undo never overwrites a newer edit.
 */
export function planUndo(record: MoveRecord, current: StoredValue | null): UndoPlan {
  if (sameValue(current, record.previous)) return { ok: false, reason: 'already-undone' };
  if (!sameValue(current, record.value)) return { ok: false, reason: 'changed-since' };
  return { ok: true, value: record.previous };
}

import { relationTitle, type StoredValue, type TitleLookup } from '../properties/property-values';
import { cellPlainText, computedCell, storedCell } from './cell-format';
import type { Row } from './paging-model';
import type { PropertyChoice } from './view-defs';

/** One property line on a card: the property's name, its value in words, and whether it is a computed error. */
export interface CardCell { readonly id: string; readonly label: string; readonly text: string; readonly error: boolean }

/**
 * The property lines of a board, calendar or gallery card (32-SS5, Milestone 1012): each chosen property in plain words, a computed property read-only with its typed error spelled out, an empty value or an
 * unchecked checkbox left out. Same rules as a list row, so a value reads the same in every view. Pure.
 */
export function cardCells(choices: readonly PropertyChoice[], row: Row, valueOf: (row: Row, propertyId: string) => StoredValue | null, titleOf: TitleLookup): CardCell[] {
  const out: CardCell[] = [];
  for (const choice of choices) {
    const cell = choice.computed ? computedCell(row.computed[choice.id], choice.family) : storedCell(choice.def, valueOf(row, choice.id));
    if (cell.kind === 'empty' || (cell.kind === 'check' && !cell.checked)) continue;
    out.push({ id: choice.id, label: choice.label, text: cellPlainText(cell, (id) => relationTitle(titleOf, id)), error: cell.kind === 'error' });
  }
  return out;
}

export const titleOfRow = (row: Row): string => (row.item.title.trim() === '' ? 'Untitled' : row.item.title);

/**
 * Keyboard movement over the table grid (32-SS5, Milestone 1011; WAI-ARIA grid pattern). A cell is `{ row, col }` (row 0 is the first DATA row; the header row is reached with ArrowUp from row 0 and is row -1).
 * Arrow keys move one cell, Home and End the first and last column of the row, Ctrl+Home and Ctrl+End the first and last cell, PageUp and PageDown ten rows. Movement stops at the edges (it never wraps) and a key
 * that does not move returns `null`. Pure: no signal, no DOM.
 */

export interface CellPos { readonly row: number; readonly col: number }
export interface GridSize { readonly rows: number; readonly cols: number }

export const PAGE_ROWS = 10;
export const HEADER_ROW = -1;

export interface NavKey { readonly key: string; readonly ctrl?: boolean }

export function nextCell(from: CellPos, key: NavKey, size: GridSize): CellPos | null {
  if (size.cols === 0) return null;
  const lastRow = size.rows - 1;
  const lastCol = size.cols - 1;
  const clampRow = (row: number): number => Math.min(lastRow, Math.max(HEADER_ROW, row));
  let to: CellPos;
  switch (key.key) {
    case 'ArrowRight': to = { row: from.row, col: Math.min(lastCol, from.col + 1) }; break;
    case 'ArrowLeft': to = { row: from.row, col: Math.max(0, from.col - 1) }; break;
    case 'ArrowDown': to = { row: clampRow(from.row + 1), col: from.col }; break;
    case 'ArrowUp': to = { row: clampRow(from.row - 1), col: from.col }; break;
    case 'PageDown': to = { row: clampRow(from.row + PAGE_ROWS), col: from.col }; break;
    case 'PageUp': to = { row: clampRow(from.row - PAGE_ROWS), col: from.col }; break;
    case 'Home': to = key.ctrl === true ? { row: HEADER_ROW, col: 0 } : { row: from.row, col: 0 }; break;
    case 'End': to = key.ctrl === true ? { row: lastRow, col: lastCol } : { row: from.row, col: lastCol }; break;
    default: return null;
  }
  if (size.rows === 0 && to.row >= 0) to = { row: HEADER_ROW, col: to.col };
  return to.row === from.row && to.col === from.col ? null : to;
}

/** A position kept inside the grid after the rows or columns changed. */
export function clampCell(pos: CellPos, size: GridSize): CellPos {
  return { row: Math.min(size.rows - 1, Math.max(HEADER_ROW, pos.row)), col: Math.min(Math.max(0, size.cols - 1), Math.max(0, pos.col)) };
}

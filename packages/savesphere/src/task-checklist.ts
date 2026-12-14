import { TITLE_MAX_LENGTH } from './limits.js';
import { isBlockId } from './ids.js';
import { parseQuickAdd } from './quick-add.js';
import type { QuickAddOptions, QuickAddResult } from './quick-add.js';
import type { TaskStatus } from './task.js';

/**
 * Convert to task (32-SS5, Milestone 1015, PD-247): the pure side of promoting a checklist line of a note to a task item. A promotable line is a checklist item (checked or not) that has a stable block ID
 * (PD-128) and no task chip yet. The Yjs side (writing the chip onto the line, reading the block ID) is the web layer's; this module only decides and plans. Checklists that are not promoted stay plain text.
 */

/** The chip a promoted line shows: a reference to the task item. */
export interface TaskChipRef {
  taskId: string;
}

/**
 * A checklist line as the editor reads it. `text` may be the raw Markdown line (`- [ ] Buy milk`) or, when the caller already knows the line is a checklist item node, the item's text; set `checklist: true` in that
 * case so a plain line is not mistaken for one.
 */
export interface ChecklistLine {
  text: string;
  blockId?: string | null;
  /** The line is a checklist item node whose `text` carries no `[ ]` marker. `checked` then says its state. */
  checklist?: boolean;
  checked?: boolean;
  taskChipRef?: TaskChipRef | null;
}

export interface ParsedChecklistLine {
  /** The text without the bullet and the checkbox. */
  text: string;
  checked: boolean;
}

const LINE_CEILING = 2000;

/** Splits a Markdown checklist line (`- [ ] x`, `* [x] x`, `1. [ ] x`, indentation allowed). Null for any other line. */
export function parseChecklistLine(line: string): ParsedChecklistLine | null {
  const text = line.length > LINE_CEILING ? line.slice(0, LINE_CEILING) : line;
  let i = 0;
  while (i < text.length && (text.charAt(i) === ' ' || text.charAt(i) === '\t')) i++;
  const bullet = text.charAt(i);
  if (bullet === '-' || bullet === '*' || bullet === '+') {
    i++;
  } else {
    let digits = 0;
    while (digits < 9 && text.charAt(i + digits) >= '0' && text.charAt(i + digits) <= '9') digits++;
    const mark = text.charAt(i + digits);
    if (digits === 0 || (mark !== '.' && mark !== ')')) return null;
    i += digits + 1;
  }
  if (text.charAt(i) !== ' ' && text.charAt(i) !== '\t') return null;
  while (text.charAt(i) === ' ' || text.charAt(i) === '\t') i++;
  const state = text.charAt(i + 1);
  if (text.charAt(i) !== '[' || text.charAt(i + 2) !== ']' || (state !== ' ' && state !== 'x' && state !== 'X')) return null;
  const rest = text.slice(i + 3);
  if (rest.length > 0 && rest.charAt(0) !== ' ' && rest.charAt(0) !== '\t') return null;
  return { text: rest.trim(), checked: state !== ' ' };
}

function readLine(line: ChecklistLine): ParsedChecklistLine | null {
  const parsed = parseChecklistLine(line.text);
  if (parsed !== null) return parsed;
  return line.checklist === true ? { text: line.text.trim(), checked: line.checked === true } : null;
}

/** A line the Convert to task action applies to: a checklist item (checked or not) with text and a valid block ID that has not been promoted already. */
export function isPromotable(line: ChecklistLine): boolean {
  if (line.taskChipRef !== undefined && line.taskChipRef !== null) return false;
  if (!isBlockId(line.blockId)) return false;
  const parsed = readLine(line);
  return parsed !== null && parsed.text.length > 0;
}

export interface TaskFromChecklist {
  /** The task title: the line without the checkbox and without the quick-add phrases it understood (an all-phrase line keeps its cleaned text). At most 300 characters. */
  title: string;
  /** The line's text with only the checkbox syntax removed, for a UI that offers to keep the phrases in the title. */
  rawTitle: string;
  sourceItemId: string;
  sourceBlockId: string;
  /** `done` for a checked line, otherwise `todo`. */
  status: TaskStatus;
  /** The quick-add reading of the line (due, priority, recurrence phrase and the understood tokens). */
  parsed: QuickAddResult;
}

/** The plan for promoting a line, or null when it is not promotable. */
export function planTaskFromChecklist(line: ChecklistLine, sourceItemId: string, options: QuickAddOptions): TaskFromChecklist | null {
  if (!isPromotable(line)) return null;
  const parsedLine = readLine(line)!;
  const parsed = parseQuickAdd(parsedLine.text, options);
  const title = (parsed.title.length > 0 ? parsed.title : parsedLine.text).slice(0, TITLE_MAX_LENGTH);
  return {
    title,
    rawTitle: parsedLine.text.slice(0, TITLE_MAX_LENGTH),
    sourceItemId,
    sourceBlockId: line.blockId as string,
    status: parsedLine.checked ? 'done' : 'todo',
    parsed,
  };
}

/** The chip a promoted line shows afterwards. */
export const taskChipFor = (taskId: string): TaskChipRef => ({ taskId });

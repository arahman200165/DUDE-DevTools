import type { ChecklistLine } from '@dude-devtools/savesphere';
import { BLOCK_ID_ATTR } from '@dude-devtools/savesphere-doc';

/** The keyboard way to "Convert to task" (Milestone 1095): Ctrl or Cmd, Shift, Enter. It opens the preview; it never creates. */
export const CONVERT_SHORTCUT_ARIA = 'Control+Shift+Enter Meta+Shift+Enter';
export const isConvertShortcut = (event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>): boolean =>
  event.key === 'Enter' && event.shiftKey && (event.ctrlKey || event.metaKey) && !event.altKey;

/** The part of a ProseMirror position this reader needs (a `ResolvedPos`, and a fake in specs). */
export interface LinePosition {
  readonly depth: number;
  node(depth: number): LineNode;
}
export interface LineNode {
  readonly type: { readonly name: string };
  readonly attrs: Readonly<Record<string, unknown>>;
  readonly textContent: string;
  readonly firstChild: LineNode | null;
  readonly content?: { readonly size: number };
  textBetween?(from: number, to: number, blockSeparator: string | undefined, leafText: (leaf: LineLeaf) => string): string;
}
export interface LineLeaf {
  readonly type: { readonly name: string; readonly spec: { leafText?: (leaf: never) => string } };
}

/** The first line of a paragraph with words in it. A line break inside the item starts another line: `textContent` would glue the two together. */
function firstLine(paragraph: LineNode): string {
  const leaf = (node: LineLeaf): string => (node.type.name === 'hardBreak' ? '\n' : node.type.spec.leafText?.(node as never) ?? '');
  const text = paragraph.textBetween?.(0, paragraph.content?.size ?? 0, undefined, leaf) ?? paragraph.textContent;
  return text.split('\n').find((line) => line.trim() !== '') ?? '';
}

/**
 * The checklist line the caret is in: the nearest `taskItem` ancestor, its text (the first line of its first paragraph), whether it is checked and the stable block ID of that paragraph (a checklist item node carries no
 * `[ ]` marker in its text, so the line is flagged `checklist`). Null when the caret is not inside a checklist item. Only reads: the document is never changed.
 */
export function checklistLineAt(position: LinePosition, blockIdAttr: string = BLOCK_ID_ATTR): ChecklistLine | null {
  for (let depth = position.depth; depth > 0; depth--) {
    const node = position.node(depth);
    if (node.type.name !== 'taskItem') continue;
    const paragraph = node.firstChild;
    const id = paragraph?.attrs[blockIdAttr];
    return { text: paragraph ? firstLine(paragraph) : '', blockId: typeof id === 'string' && id !== '' ? id : null, checklist: true, checked: node.attrs['checked'] === true };
  }
  return null;
}

import type { ChecklistLine } from '@dude-devtools/savesphere';
import { BLOCK_ID_ATTR } from '@dude-devtools/savesphere-doc';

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
}

/**
 * The checklist line the caret is in: the nearest `taskItem` ancestor, its text (the first paragraph), whether it is checked and the stable block ID of that paragraph (a checklist item node carries no
 * `[ ]` marker in its text, so the line is flagged `checklist`). Null when the caret is not inside a checklist item. Only reads: the document is never changed.
 */
export function checklistLineAt(position: LinePosition, blockIdAttr: string = BLOCK_ID_ATTR): ChecklistLine | null {
  for (let depth = position.depth; depth > 0; depth--) {
    const node = position.node(depth);
    if (node.type.name !== 'taskItem') continue;
    const paragraph = node.firstChild;
    const id = paragraph?.attrs[blockIdAttr];
    return { text: paragraph?.textContent ?? '', blockId: typeof id === 'string' && id !== '' ? id : null, checklist: true, checked: node.attrs['checked'] === true };
  }
  return null;
}

/**
 * The closed list of what a note body holds (32-SS6, Milestone 1068, PD-274): node names with their attributes, and mark names with theirs. The Hub checks a GUEST's update against it before the update is applied;
 * an owner's own writes are not checked. It mirrors the editor's schema (`@dude-devtools/savesphere-editor` `createSaveSphereExtensions`), and a spec there fails when the two differ. A node or attribute
 * added to the editor must be added here, or a guest who uses it is refused.
 */
export const NOTE_NODE_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
  paragraph: ['blockId'],
  heading: ['blockId', 'level'],
  blockquote: [],
  bulletList: [],
  orderedList: ['start', 'type'],
  listItem: [],
  taskList: [],
  taskItem: ['checked'],
  codeBlock: ['blockId', 'language'],
  horizontalRule: [],
  hardBreak: [],
  table: [],
  tableRow: [],
  tableCell: ['colspan', 'rowspan', 'colwidth', 'align'],
  tableHeader: ['colspan', 'rowspan', 'colwidth', 'align'],
  wikilink: ['targetItemId', 'targetText', 'blockId', 'label'],
  mathBlock: ['blockId'],
  inkBlock: ['blockId', 'height', 'paper'],
  image: ['blockId', 'sha256', 'alt', 'width'],
};

/** Nodes that hold nothing inside them. */
export const NOTE_LEAF_NODES: readonly string[] = ['wikilink', 'hardBreak', 'horizontalRule', 'inkBlock', 'image'];

export const NOTE_MARK_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
  bold: [],
  italic: [],
  strike: [],
  underline: [],
  code: [],
  link: ['href', 'target', 'rel', 'class', 'title'],
};

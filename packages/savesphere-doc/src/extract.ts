import * as Y from 'yjs';
import { IMAGE_NODE_NAME, INK_BLOCK_NODE_NAME, WIKILINK_NODE_NAME, blockIdOf, contentFragment, isBlockIdNode, isElement, isText, plainTextOf, type YContainer, type YNodeChild } from './doc.js';
import { readRecord, recordText } from './ink-recognition.js';

/** The closed set of passage field kinds (a rich note produces all but `annotation`, which a `pdf-annotations` document yields; see `savesphere-pdf`). */
export const PASSAGE_FIELD_KINDS = ['paragraph', 'heading', 'code', 'math', 'list-item', 'task', 'quote', 'table-cell', 'ink', 'annotation'] as const;
export type PassageFieldKind = (typeof PASSAGE_FIELD_KINDS)[number];

export interface Passage {
  blockId: string;
  fieldKind: PassageFieldKind;
  text: string;
}

export interface WikilinkRef {
  /** The block that contains the link. */
  blockId: string;
  targetItemId: string;
  /** Present when the link points at a block inside the target item. */
  targetBlockId?: string;
  label?: string;
}

/**
 * A wikilink typed as text (`[[Title]]`) that names no item yet. It is the Hub's text-only derived link: it resolves to an item
 * later, by title. Kept apart from `Extracted` so the resolved-link contract (and every consumer of it) is unchanged.
 */
export interface UnresolvedWikilinkRef {
  /** The block that contains the link. */
  blockId: string;
  targetText: string;
  targetBlockId?: string;
  label?: string;
}

export interface ExtractOptions {
  /**
   * The current title of a linked item, for an OWNER-only text view (history compare, flashcards). A link by ID stores no title (PD-273), so without this it contributes only its typed alias. Never pass it for
   * passages that are stored or that a guest can read.
   */
  titleOf?: (targetItemId: string) => string | undefined;
}

export interface Extracted {
  passages: Passage[];
  links: WikilinkRef[];
}

const TEXT_KIND: Record<string, PassageFieldKind> = { paragraph: 'paragraph', heading: 'heading', codeBlock: 'code', mathBlock: 'math' };

function kindFor(name: string, ancestors: string[]): PassageFieldKind {
  // The innermost semantic container wins: a task item inside a quote is a task.
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const ancestor = ancestors[i];
    if (ancestor === 'taskItem') return 'task';
    if (ancestor === 'listItem') return 'list-item';
    if (ancestor === 'tableCell' || ancestor === 'tableHeader') return 'table-cell';
    if (ancestor === 'blockquote') return 'quote';
  }
  return TEXT_KIND[name] ?? 'paragraph';
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * The searchable text of a text block: text runs, wikilink labels and hard breaks, in order.
 *
 * The `inkBlock` and `image` atoms (editor schema 2, PD-223) have no children, so this yields no text and no link for them; their handwriting is a separate `ink` passage (see `walk`). The alt text of an image is NOT indexed: the passage field kinds are a closed set shared with the Hub schema.
 */
function blockText(block: Y.XmlElement, hostId: string, links: WikilinkRef[], unresolved: UnresolvedWikilinkRef[], options: ExtractOptions): string {
  let out = '';
  block.forEach((child: YNodeChild) => {
    if (isText(child)) out += plainTextOf(child);
    else if (isElement(child)) {
      if (child.nodeName === WIKILINK_NODE_NAME) {
        const targetItemId = str(child.getAttribute('targetItemId'));
        const label = str(child.getAttribute('label'));
        const targetBlockId = str(child.getAttribute('blockId'));
        const targetText = str(child.getAttribute('targetText'));
        if (targetItemId) {
          links.push({ blockId: hostId, targetItemId, ...(targetBlockId ? { targetBlockId } : {}), ...(label ? { label } : {}) });
        } else if (targetText) {
          unresolved.push({ blockId: hostId, targetText, ...(targetBlockId ? { targetBlockId } : {}), ...(label ? { label } : {}) });
        }
        // The typed alias; for a link typed as text also the title as typed; for a link by ID a title only when the caller may see it.
        out += label ?? (targetItemId ? options.titleOf?.(targetItemId) : targetText) ?? '';
      } else if (child.nodeName === 'hardBreak') out += '\n';
    }
  });
  return out;
}

function walk(fragment: Y.XmlFragment, options: ExtractOptions = {}): Extracted & { unresolved: UnresolvedWikilinkRef[] } {
  const passages: Passage[] = [];
  const links: WikilinkRef[] = [];
  const unresolved: UnresolvedWikilinkRef[] = [];
  const ancestors: string[] = [];
  const visit = (container: YContainer): void => {
    container.forEach((child: YNodeChild) => {
      if (!isElement(child)) return;
      if (isBlockIdNode(child)) {
        const blockId = blockIdOf(child);
        if (blockId && (child.nodeName === INK_BLOCK_NODE_NAME || child.nodeName === IMAGE_NODE_NAME)) {
          // One `ink` passage per container, from its recognition record (Milestone 973, PD-232). A stale record still indexes: stale text beats none.
          const record = fragment.doc ? readRecord(fragment.doc, blockId) : undefined;
          const text = record ? recordText(record) : '';
          if (text.trim().length > 0) passages.push({ blockId, fieldKind: 'ink', text });
        } else if (blockId) {
          const text = blockText(child, blockId, links, unresolved, options);
          if (text.trim().length > 0) passages.push({ blockId, fieldKind: kindFor(child.nodeName, ancestors), text });
        }
        return;
      }
      ancestors.push(child.nodeName);
      visit(child);
      ancestors.pop();
    });
  };
  visit(fragment);
  return { passages, links, unresolved };
}

/** Walk the note once and return its passages (one per non-empty text block) and wikilinks, in document order. */
export function extractFromFragment(fragment: Y.XmlFragment, options: ExtractOptions = {}): Extracted {
  const { passages, links } = walk(fragment, options);
  return { passages, links };
}

/** The text-only wikilinks of a note (no target item yet), in document order. */
export function extractUnresolvedLinks(doc: Y.Doc): UnresolvedWikilinkRef[] {
  return walk(contentFragment(doc)).unresolved;
}

export function extractFromDoc(doc: Y.Doc, options: ExtractOptions = {}): Extracted {
  return extractFromFragment(contentFragment(doc), options);
}

export function extractPassages(doc: Y.Doc, options: ExtractOptions = {}): Passage[] {
  return extractFromDoc(doc, options).passages;
}

export function extractLinks(doc: Y.Doc): WikilinkRef[] {
  return extractFromDoc(doc).links;
}

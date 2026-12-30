import * as Y from 'yjs';
import { COMMENT_ANCHOR_LIMITS, parseWikilinks } from '@dude-devtools/savesphere';
import type { CommentAnchor } from '@dude-devtools/savesphere';
import { canvasDocId, noteBodyDocId } from '@dude-devtools/savesphere/doc-kinds';
import { ELEMENTS_MAP, ENTRY_KEYS, fragmentText } from '@dude-devtools/savesphere-canvas';
import { CONTENT_FIELD, WIKILINK_NODE_NAME, blockIdOf, contentFragment, isBlockIdNode, isElement, isText, plainTextOf } from '@dude-devtools/savesphere-doc';
import type { Db } from '@dude-devtools/sqlite-store';
import { DocError } from '../docs/doc-store.js';
import type { DocStore } from '../docs/doc-store.js';

/**
 * Whether a comment anchor's target is there (32-SS6, Milestone 1073, PD-276), and the text it quotes. Read from the Hub's own documents; nothing here writes to one.
 *
 * A quote is derived by the Hub, never taken from a client, and tells no title: a link counts as its typed alias, and a link typed as `[[Title]]` (the whole of it, even when only part was selected) and a
 * link without an alias read as `[link]`.
 */
export interface AnchorTarget {
  /** False when what the anchor points at is gone, or never was part of this item. */
  present: boolean;
  /** For a text anchor the quoted text, for a canvas text element its text; otherwise empty. */
  quote: string;
}

const LINK = '[link]';
const GONE: AnchorTarget = { present: false, quote: '' };
const there = (quote = ''): AnchorTarget => ({ present: true, quote });

const clip = (text: string): string => {
  const cut = text.slice(0, COMMENT_ANCHOR_LIMITS.quoteMaxChars);
  // Never half a surrogate pair.
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
};

/** `text[from, to)` with every typed link it touches replaced whole. */
function redacted(text: string, from: number, to: number, links = parseWikilinks(text)): string {
  let out = '';
  let at = from;
  for (const link of links) {
    if (link.end <= from || link.start >= to) continue;
    out += text.slice(at, Math.max(at, link.start)) + (link.label ?? LINK);
    at = link.end;
  }
  return out + text.slice(at, Math.max(at, to));
}

interface Flattened {
  text: string;
  /** Where each live text node starts. */
  texts: Map<Y.AbstractType<unknown>, number>;
  /** For each live element (and the fragment): where each child starts, then where its content ends. */
  containers: Map<Y.AbstractType<unknown>, number[]>;
}

function flatten(fragment: Y.XmlFragment): Flattened {
  const out: Flattened = { text: '', texts: new Map(), containers: new Map() };
  const walk = (node: Y.XmlFragment | Y.XmlElement): void => {
    const starts: number[] = [];
    out.containers.set(node as unknown as Y.AbstractType<unknown>, starts);
    for (const child of node.toArray()) {
      starts.push(out.text.length);
      if (isText(child)) {
        out.texts.set(child as unknown as Y.AbstractType<unknown>, out.text.length);
        out.text += plainTextOf(child);
      } else if (isElement(child)) {
        if (child.nodeName === WIKILINK_NODE_NAME) {
          const label: unknown = child.getAttribute('label');
          out.text += typeof label === 'string' && label !== '' ? label : LINK;
        } else if (child.nodeName === 'hardBreak') out.text += '\n';
        else {
          walk(child);
          if (isBlockIdNode(child)) out.text += '\n';
        }
      }
    }
    starts.push(out.text.length);
  };
  walk(fragment);
  return out;
}

/** The place in the flattened text an encoded relative position points at now, or null when it points at nothing of the body. */
function offsetOf(doc: Y.Doc, flat: Flattened, encoded: string): number | null {
  try {
    const relative = Y.decodeRelativePosition(Buffer.from(encoded, 'base64'));
    // A position naming another root would create it in the loaded document.
    if (relative.tname !== null && relative.tname !== CONTENT_FIELD) return null;
    const at = Y.createAbsolutePositionFromRelativePosition(relative, doc);
    if (at === null) return null;
    const type = at.type as unknown as Y.AbstractType<unknown>;
    const start = flat.texts.get(type);
    if (start !== undefined) return start + at.index;
    const starts = flat.containers.get(type);
    // A deleted node is not in the walk.
    return starts === undefined ? null : (starts[Math.min(at.index, starts.length - 1)] ?? null);
  } catch {
    return null;
  }
}

/** Kept for one pass over an item's anchors, so a body is walked once however many threads it has. */
export type AnchorMemo = WeakMap<Y.Doc, Flattened & { links: ReturnType<typeof parseWikilinks>; redacted?: string }>;

function flatOf(doc: Y.Doc, memo: AnchorMemo): NonNullable<ReturnType<AnchorMemo['get']>> {
  let flat = memo.get(doc);
  if (flat === undefined) {
    const walked = flatten(contentFragment(doc));
    memo.set(doc, (flat = { ...walked, links: parseWikilinks(walked.text) }));
  }
  return flat;
}

function textTarget(doc: Y.Doc, from: string, to: string, memo: AnchorMemo): AnchorTarget {
  const flat = flatOf(doc, memo);
  const a = offsetOf(doc, flat, from);
  const b = offsetOf(doc, flat, to);
  if (a === null || b === null || a === b) return GONE;
  const [start, end] = a < b ? [a, b] : [b, a];
  const quote = clip(redacted(flat.text, start, end, flat.links).trim());
  return quote === '' ? GONE : there(quote);
}

/** Whether an ink block or inked image with this block ID is still in the body. */
function hasInkBlock(node: Y.XmlFragment | Y.XmlElement, blockId: string): boolean {
  return node.toArray().some((child) => isElement(child)
    && (((child.nodeName === 'inkBlock' || child.nodeName === 'image') && blockIdOf(child) === blockId) || hasInkBlock(child, blockId)));
}

export function createAnchorTargets(options: { db: Db; docs: () => DocStore | undefined }) {
  const { db } = options;

  /**
   * Reads one of the item's documents. Undefined when it was never written (reading would create it) or cannot be read; `'unavailable'` when there is no document store, so nothing can be said.
   */
  function read<T>(itemId: string, docId: string, ref: string | { itemId: string; docId: string }, work: (doc: Y.Doc) => T): T | undefined | 'unavailable' {
    const docs = options.docs();
    if (docs === undefined) return 'unavailable';
    if (db.prepare('SELECT 1 AS x FROM doc_state WHERE doc_id = ? AND item_id = ?').get(docId, itemId) === undefined) return undefined;
    try {
      return docs.hubEdit(ref, work).result;
    } catch (error) {
      if (error instanceof DocError) return undefined;
      throw error;
    }
  }

  return {
    /**
     * Whether a stored quote is still to be read in the item: the anchor's target is there and, for note text or a canvas element, the words are still in it. False when that cannot be told.
     */
    holds(itemId: string, anchor: CommentAnchor, quote: string, memo: AnchorMemo = new WeakMap()): boolean {
      const target = this.find(itemId, anchor, memo);
      if (target === null || !target.present) return false;
      if (anchor.kind === 'canvas') return target.quote.includes(quote);
      if (anchor.kind !== 'text') return true;
      const all = read(itemId, noteBodyDocId(itemId), itemId, (doc) => {
        const flat = flatOf(doc, memo);
        return (flat.redacted ??= redacted(flat.text, 0, flat.text.length, flat.links));
      });
      return typeof all === 'string' && all !== 'unavailable' && all.includes(quote);
    },

    /** Null when it cannot be told (no document store): a stored flag then stands. */
    find(itemId: string, anchor: CommentAnchor, memo: AnchorMemo = new WeakMap()): AnchorTarget | null {
      if (anchor.kind === 'item') return there();
      if (anchor.kind === 'pdf') {
        const row = db.prepare("SELECT 1 AS x FROM attachments WHERE id = ? AND item_id = ? AND trashed_at IS NULL AND media_type = 'application/pdf'").get(anchor.attachmentId, itemId);
        return row === undefined ? GONE : there();
      }
      let found: AnchorTarget | undefined | 'unavailable';
      if (anchor.kind === 'canvas') {
        const type = (db.prepare('SELECT type FROM items WHERE id = ?').get(itemId) as { type: string } | undefined)?.type;
        if (type !== 'canvas') return GONE;
        // A point stays wherever it is.
        if ('point' in anchor) return there();
        const docId = canvasDocId(itemId);
        found = read(itemId, docId, { itemId, docId }, (doc) => {
          const entry = doc.getMap<Y.Map<unknown>>(ELEMENTS_MAP).get(anchor.elementId);
          if (entry === undefined) return GONE;
          const text = entry.get(ENTRY_KEYS.fragment);
          if (!(text instanceof Y.XmlFragment)) return there();
          const plain = fragmentText(text);
          return there(clip(redacted(plain, 0, plain.length).trim()));
        });
      } else {
        found = read(itemId, noteBodyDocId(itemId), itemId, (doc) => {
          if (anchor.kind === 'text') return textTarget(doc, anchor.from, anchor.to, memo);
          return hasInkBlock(contentFragment(doc), anchor.blockId) ? there() : GONE;
        });
      }
      return found === 'unavailable' ? null : (found ?? GONE);
    },
  };
}

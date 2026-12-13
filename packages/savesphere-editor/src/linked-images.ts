import type { Node as PMNode } from '@tiptap/pm/model';
import { TextSelection, type Transaction } from '@tiptap/pm/state';
import { BLOCK_ID_ATTR, IMAGE_NODE_NAME, randomBlockId } from '@dude-devtools/savesphere-doc';
import { isSha256 } from './image.js';

/**
 * "Show linked images inline" (PD-223): the pure half. Importers and capture wrote a picture as a paragraph holding one link, `[image: name](<blob link or url>)` (PD-182), which the
 * editor stores as a paragraph whose only content is the text `image: name` with a link mark. This scans a note for those paragraphs, decides which of them name an attachment of the
 * SAME item, and rewrites those as `image` nodes in one transaction (one undo step). No DOM, no network.
 *
 * Rules, in order:
 *  - Only a top-level paragraph that is exactly that one link (or the plain text `image: name` or `[image: name]`) is a candidate: a sentence that mentions an image is never touched.
 *  - A link to this Hub's blob route (`/api/v1/savesphere/blobs/<sha256>`) resolves to the item's live attachment with that hash, and only to that.
 *  - A link to anything else on the web (`http:`, `https:`, `data:` and so on) is a deliberate remote link and stays: nothing is fetched or embedded from it.
 *  - A link with no address, or a relative one, resolves by file name: exactly one distinct live raster-image attachment of the item has that name (an exact match first, then
 *    ignoring case). Two different files with the name are ambiguous and stay as links.
 *  - A trashed attachment, a non-raster file (including SVG) and another item's file never resolve.
 */
export interface LinkedImageAttachment {
  readonly name: string;
  readonly sha256: string;
  readonly mediaType: string;
  readonly trashed?: boolean;
}

export type LinkedImageUnresolvedReason = 'no-attachment' | 'ambiguous' | 'remote' | 'not-raster';

export interface LinkedImageCandidate {
  /** Document position of the paragraph and its size. */
  readonly pos: number;
  readonly size: number;
  readonly blockId: string | null;
  /** The name written in the link. */
  readonly name: string;
  readonly sha256: string;
  readonly alt: string;
}

export interface LinkedImageUnresolved {
  readonly pos: number;
  readonly name: string;
  readonly reason: LinkedImageUnresolvedReason;
}

export interface LinkedImageScan {
  readonly resolved: readonly LinkedImageCandidate[];
  readonly unresolved: readonly LinkedImageUnresolved[];
}

/** The raster media types an inline picture may be (the Hub serves these in place; SVG is excluded). */
const RASTER = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp']);
const BLOB_LINK = /^\/api\/v1\/savesphere\/blobs\/([0-9a-f]{64})(?:[?#].*)?$/;
const IMAGE_PREFIX = /^image:/i;

/** The name after `image:` in a link's text (`image: name`), or '' when the text does not start that way. Parsed with trim, not `\s*(.+)$` regexes, which are quadratic on a long run of whitespace. */
function linkTextName(text: string): string {
  return IMAGE_PREFIX.test(text) ? text.slice('image:'.length).trim() : '';
}

/** The name in a literal `[image: name]` paragraph, or '' for anything else. */
function bracketedName(text: string): string {
  if (!text.startsWith('[') || !text.endsWith(']') || text.length < 2) return '';
  const inner = text.slice(1, -1).trimStart();
  return IMAGE_PREFIX.test(inner) ? inner.slice('image:'.length).trim() : '';
}
const MAX_NAME = 1000;

const isRaster = (attachment: LinkedImageAttachment): boolean => RASTER.has(attachment.mediaType.toLowerCase());

/** The link target a paragraph's single text node carries, '' for none. */
function hrefOf(node: PMNode): string {
  const mark = node.marks.find(m => m.type.name === 'link');
  return typeof mark?.attrs['href'] === 'string' ? (mark.attrs['href'] as string).trim() : '';
}

/** The link name of a paragraph that is only an `[image: name]` link, or null for any other paragraph. */
export function linkedImageOf(paragraph: PMNode): { name: string; href: string } | null {
  if (paragraph.type.name !== 'paragraph' || paragraph.childCount !== 1) return null;
  const only = paragraph.firstChild;
  if (!only?.isText || only.text === undefined) return null;
  // Other marks (bold, code) mean someone wrote this by hand; a link carries the importers' form.
  if (only.marks.some(m => m.type.name !== 'link')) return null;
  const text = only.text.trim();
  // A link carries the importers' form (`image: name`); text with no link must be the literal `[image: name]`, so a typed line that merely starts with "image:" is never touched.
  const hasLink = only.marks.some(m => m.type.name === 'link');
  const name = hasLink ? linkTextName(text) : bracketedName(text);
  return name === '' || name.length > MAX_NAME ? null : { name, href: hrefOf(only) };
}

function resolveByName(name: string, live: readonly LinkedImageAttachment[]): LinkedImageAttachment | LinkedImageUnresolvedReason {
  const exact = live.filter(a => a.name === name);
  const pool = exact.length > 0 ? exact : live.filter(a => a.name.toLowerCase() === name.toLowerCase());
  if (pool.length === 0) return 'no-attachment';
  const raster = pool.filter(isRaster);
  if (raster.length === 0) return 'not-raster';
  const distinct = new Set(raster.map(a => a.sha256));
  return distinct.size === 1 ? raster[0]! : 'ambiguous';
}

/** Which top-level `[image: name]` paragraphs of `doc` would become images, and which would stay and why. */
export function scanLinkedImages(doc: PMNode, attachments: readonly LinkedImageAttachment[]): LinkedImageScan {
  const live = attachments.filter(a => a.trashed !== true && isSha256(a.sha256));
  const resolved: LinkedImageCandidate[] = [];
  const unresolved: LinkedImageUnresolved[] = [];
  doc.forEach((node, pos) => {
    const linked = linkedImageOf(node);
    if (linked === null) return;
    let target: LinkedImageAttachment | LinkedImageUnresolvedReason;
    const blob = BLOB_LINK.exec(linked.href);
    if (blob) {
      const byHash = live.find(a => a.sha256 === blob[1]);
      target = byHash === undefined ? 'no-attachment' : isRaster(byHash) ? byHash : 'not-raster';
    } else if (linked.href !== '' && /^[a-z][a-z0-9+.-]*:/i.test(linked.href)) {
      target = 'remote';
    } else {
      target = resolveByName(linked.name, live);
    }
    if (typeof target === 'string') {
      unresolved.push({ pos, name: linked.name, reason: target });
      return;
    }
    resolved.push({ pos, size: node.nodeSize, blockId: (node.attrs[BLOCK_ID_ATTR] as string | null | undefined) ?? null, name: linked.name, sha256: target.sha256, alt: linked.name });
  });
  return { resolved, unresolved };
}

/**
 * Replaces each resolved paragraph by an `image` node (alt = the link name, no fixed width, the paragraph's block ID kept so a link to the block keeps working) in `tr`, last to first
 * so positions hold. Every node carries its block ID in this same transaction (a node without one would be given it by a follow-up transaction outside the history, which would take the whole
 * rewrite out of the undo stack). An empty paragraph follows when the image would end the document, so the caret has somewhere to go. Returns how many were rewritten.
 */
export function rewriteLinkedImages(tr: Transaction, scan: LinkedImageScan): number {
  const image = tr.doc.type.schema.nodes[IMAGE_NODE_NAME];
  if (image === undefined) return 0;
  let count = 0;
  for (const candidate of [...scan.resolved].sort((a, b) => b.pos - a.pos)) {
    const current = tr.doc.nodeAt(candidate.pos);
    if (current === null || current.type.name !== 'paragraph' || current.nodeSize !== candidate.size) continue;
    const node = image.create({ sha256: candidate.sha256, alt: candidate.alt.slice(0, 1000), width: null, [BLOCK_ID_ATTR]: candidate.blockId });
    tr.replaceWith(candidate.pos, candidate.pos + candidate.size, node);
    count++;
  }
  if (count > 0) {
    const last = tr.doc.lastChild;
    if (last?.type.name === IMAGE_NODE_NAME) tr.insert(tr.doc.content.size, tr.doc.type.schema.nodes['paragraph']!.create({ [BLOCK_ID_ATTR]: randomBlockId() }));
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(tr.selection.from, tr.doc.content.size))));
  }
  return count;
}

/** A one-line summary for the preview: how many will change, how many stay and why. */
export function describeLinkedImageScan(scan: LinkedImageScan): string {
  const n = scan.resolved.length;
  const stay = scan.unresolved.length;
  if (n === 0 && stay === 0) return 'This note has no linked images to show inline.';
  const head = n === 0 ? 'No linked image can be shown inline.' : `${n} linked ${n === 1 ? 'image' : 'images'} will be shown inline.`;
  return stay === 0 ? head : `${head} ${stay} will stay as ${stay === 1 ? 'a link' : 'links'}.`;
}

export const UNRESOLVED_REASON_LABELS: Readonly<Record<LinkedImageUnresolvedReason, string>> = {
  'no-attachment': 'no attachment of this note has that name',
  ambiguous: 'two different files have that name',
  remote: 'it links to a web address (nothing is loaded from the web)',
  'not-raster': 'the file is not a picture the editor can show (SVG is never shown inline)',
};

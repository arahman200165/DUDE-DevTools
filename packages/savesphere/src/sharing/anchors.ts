/**
 * Where a comment thread is attached (32-SS6, Milestone 1073, PD-276): the item as a whole, a range of note text, quads on a PDF page, a rectangle of an ink block, or a canvas element or point. Pure rules:
 * the Hub decides whether the target exists, and replicas use the same shapes. Every payload is closed and size-bounded.
 *
 * A text anchor holds two encoded Yjs relative positions (base64) and no quote: the Hub derives the quote from its own document, so a client cannot put the title of a linked item into it. A PDF anchor's quote
 * is what the reader selected in the file. The quote is stored beside the anchor and outlives the target.
 */
export const COMMENT_ANCHOR_KINDS = ['item', 'text', 'pdf', 'ink', 'canvas'] as const;
export type CommentAnchorKind = (typeof COMMENT_ANCHOR_KINDS)[number];

export const COMMENT_ANCHOR_LIMITS = {
  /** An encoded relative position, in base64 characters. */
  positionMaxChars: 256,
  idMaxChars: 64,
  maxQuads: 64,
  maxPageIndex: 9_999,
  /** Every coordinate lies within this distance of the origin. */
  maxCoordinate: 10_000_000,
  quoteMaxChars: 2_000,
} as const;

/** PDF user-space corners, as the annotation layer stores them (PD-226). */
export type CommentQuad = [number, number, number, number, number, number, number, number];

export type CommentAnchor =
  | { kind: 'item' }
  | { kind: 'text'; from: string; to: string }
  | { kind: 'pdf'; attachmentId: string; page: number; quads: CommentQuad[] }
  | { kind: 'ink'; blockId: string; rect: { x: number; y: number; width: number; height: number } }
  | { kind: 'canvas'; elementId: string }
  | { kind: 'canvas'; point: { x: number; y: number } };

/** What a new thread is given: the anchor, and for a PDF the selected text. */
export type CommentAnchorInput = Exclude<CommentAnchor, { kind: 'pdf' }> | (Extract<CommentAnchor, { kind: 'pdf' }> & { quote?: string });

const ID_RE = /^[A-Za-z0-9_-]+$/;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const onlyKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(value).every((key) => keys.includes(key));
const isId = (value: unknown): value is string => typeof value === 'string' && value.length <= COMMENT_ANCHOR_LIMITS.idMaxChars && ID_RE.test(value);
const isCoordinate = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= COMMENT_ANCHOR_LIMITS.maxCoordinate;
const isPosition = (value: unknown): value is string => typeof value === 'string' && value.length <= COMMENT_ANCHOR_LIMITS.positionMaxChars && BASE64_RE.test(value);

/** The anchor (a copy holding only the known fields) and the quote given with it, or null when the value is not an acceptable anchor. */
export function parseCommentAnchor(value: unknown): { anchor: CommentAnchor; quote: string } | null {
  if (!isObject(value)) return null;
  const done = (anchor: CommentAnchor, quote = ''): { anchor: CommentAnchor; quote: string } => ({ anchor, quote });
  switch (value['kind']) {
    case 'item':
      return onlyKeys(value, ['kind']) ? done({ kind: 'item' }) : null;
    case 'text': {
      const { from, to } = value;
      return onlyKeys(value, ['kind', 'from', 'to']) && isPosition(from) && isPosition(to) ? done({ kind: 'text', from, to }) : null;
    }
    case 'pdf': {
      const { attachmentId, page, quads, quote = '' } = value;
      if (!onlyKeys(value, ['kind', 'attachmentId', 'page', 'quads', 'quote']) || !isId(attachmentId)) return null;
      if (!Number.isInteger(page) || (page as number) < 0 || (page as number) > COMMENT_ANCHOR_LIMITS.maxPageIndex) return null;
      if (!Array.isArray(quads) || quads.length < 1 || quads.length > COMMENT_ANCHOR_LIMITS.maxQuads) return null;
      if (!quads.every((q) => Array.isArray(q) && q.length === 8 && q.every(isCoordinate))) return null;
      if (typeof quote !== 'string' || quote.length > COMMENT_ANCHOR_LIMITS.quoteMaxChars) return null;
      return done({ kind: 'pdf', attachmentId, page: page as number, quads: (quads as CommentQuad[]).map((q) => [...q] as CommentQuad) }, quote);
    }
    case 'ink': {
      const { blockId, rect } = value;
      if (!onlyKeys(value, ['kind', 'blockId', 'rect']) || !isId(blockId) || !isObject(rect) || !onlyKeys(rect, ['x', 'y', 'width', 'height'])) return null;
      const { x, y, width, height } = rect;
      if (!isCoordinate(x) || !isCoordinate(y) || !isCoordinate(width) || !isCoordinate(height) || width < 0 || height < 0) return null;
      return done({ kind: 'ink', blockId, rect: { x, y, width, height } });
    }
    case 'canvas': {
      if ('elementId' in value) return onlyKeys(value, ['kind', 'elementId']) && isId(value['elementId']) ? done({ kind: 'canvas', elementId: value['elementId'] }) : null;
      const point = value['point'];
      if (!onlyKeys(value, ['kind', 'point']) || !isObject(point) || !onlyKeys(point, ['x', 'y']) || !isCoordinate(point['x']) || !isCoordinate(point['y'])) return null;
      return done({ kind: 'canvas', point: { x: point['x'], y: point['y'] } });
    }
    default:
      return null;
  }
}

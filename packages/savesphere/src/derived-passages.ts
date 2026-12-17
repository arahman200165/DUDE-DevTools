/**
 * Derived passages on the replicas (32-SS4, Milestone 988, PD-232): the text a recognition engine or an annotation layer produced on the Hub, as the replica feed carries it, and the anchor a
 * search result jumps to. No Yjs and no host globals, so the Hub, the Device Agent, the web app and the Android app agree on one statement of each rule.
 *
 * Which kinds travel (closed): `ocr` (the text read from an image, a scan, a rendered PDF page or the recovered strokes of a Samsung Notes page: a page anchor), `annotation` (comments, text boxes
 * and annotation ink of a PDF layer: a page anchor) and, from 32-SS5 (Milestone 1027, PD-254), `transcript` (the timestamped text of an audio or video attachment: the anchor is a start time in whole seconds,
 * so a result jumps to the moment in the player) and `summary` (the stored summary of an item: no page, no time). `proposal`, `thread` and `embedding` artifacts are NEVER passages and never travel. `ink` passages (recognized handwriting inside a note or canvas) are NOT fed: a replica derives them locally from the document, as it does note text.
 * The `snapshot` kind (a bookmark's readable text, a PDF's embedded text layer) is not fed either: PD-232 names recognition output, and that text stays Hub-searchable until a later decision.
 *
 * Bounds: the feed is text only and bounded per item (`REPLICA_PASSAGE_LIMITS`), so a 1,000-page scan cannot grow a phone's database without limit; what does not fit is dropped from the END (annotation
 * passages first in the order, then scan pages by page) and the item answers `truncated`. Never for the vault: a vault item has no `items` row and the Hub answers it as missing.
 */
export const REPLICA_PASSAGE_KINDS = ['ocr', 'annotation', 'transcript', 'summary'] as const;
export type ReplicaPassageKind = (typeof REPLICA_PASSAGE_KINDS)[number];

export const isReplicaPassageKind = (value: string): value is ReplicaPassageKind => (REPLICA_PASSAGE_KINDS as readonly string[]).includes(value);

/** The per-item ceilings of the feed (the Hub applies them; a replica applies them again to what it is sent, so a hostile Hub cannot grow it either). */
export const REPLICA_PASSAGE_LIMITS = {
  /** Passages of one item (a passage is cut near 1,200 characters, so this is about 480 KB of scan text). */
  maxPassages: 400,
  /** Characters of one item over all its fed passages (UTF-16 units). */
  maxChars: 256 * 1024,
  /** One passage's text (the Hub cuts a passage near 1,200 characters; the margin is for annotation text). */
  maxPassageChars: 4_000,
  /** The `block_id` column's own ceiling. */
  maxBlockIdChars: 64,
} as const;

/** What a passage's block ID says: the page (from 1; 0 for a single image or a page-less passage) and, for an annotation, which one (null for a page's handwriting, `ink`). */
export interface PassageAnchor {
  kind: ReplicaPassageKind;
  /** 1-based page, or 0 for a single image. */
  page: number;
  /** The annotation ID inside the layer, or null (a scan passage, or a page's handwriting). */
  annotationId: string | null;
  /** A `transcript` passage's start time in whole seconds from the start of the recording; absent for every other kind. */
  startSeconds?: number;
  /** A `transcript` passage's end time in whole seconds (rounded up) when its block ID carries one (Milestone 1030); absent for an older block ID and every other kind. */
  endSeconds?: number;
}

const OCR_PAGE_RE = /^p([1-9][0-9]{0,4})\.[A-Za-z0-9_-]{1,56}$/;
const OCR_IMAGE_RE = /^img\.[A-Za-z0-9_-]{1,56}$/;
/** The annotation block ID: `p<pageIndex>.<annotationId>`, the page index from 0 (`annotationBlockId` in `@dude-devtools/savesphere-pdf`). */
const ANNOTATION_RE = /^p(0|[1-9][0-9]{0,3})\.([A-Za-z0-9_-]{1,40})$/;
/**
 * A transcript passage's block ID: `t<startSeconds>.<artifactId>` (Milestone 1027) or, from Milestone 1030, `t<startSeconds>-<endSeconds>.<artifactId>` (whole seconds, at most seven digits each; the start is
 * rounded down and the end up, so the moment always lies inside it). A summary passage's: `s.<artifactId>`.
 */
const TRANSCRIPT_RE = /^t(0|[1-9][0-9]{0,6})(?:-(0|[1-9][0-9]{0,6}))?\.[A-Za-z0-9_-]{1,56}$/;
const SUMMARY_RE = /^s\.[A-Za-z0-9_-]{1,56}$/;
const ANNOTATION_INK_ID = 'ink';
const ANNOTATION_MAX_PAGE_INDEX = 9_999;

/**
 * The anchor of a passage from its kind and block ID, or null when the pair is not a derived passage (a note paragraph, `ink`, an unknown kind or a malformed ID). An `ocr` block ID is
 * `p<page>.<artifactId>` (page from 1) or `img.<artifactId>`; an `annotation` one is `p<pageIndex>.<annotationId>` (index from 0, so the page is one more).
 */
export function passageAnchor(kind: string, blockId: string): PassageAnchor | null {
  if (kind === 'ocr') {
    const m = OCR_PAGE_RE.exec(blockId);
    if (m !== null) return { kind, page: Number(m[1]), annotationId: null };
    if (OCR_IMAGE_RE.test(blockId)) return { kind, page: 0, annotationId: null };
    return null;
  }
  if (kind === 'transcript') {
    const m = TRANSCRIPT_RE.exec(blockId);
    if (m === null) return null;
    const end = m[2] === undefined ? undefined : Number(m[2]);
    return end !== undefined && end < Number(m[1]) ? null : { kind, page: 0, annotationId: null, startSeconds: Number(m[1]), ...(end === undefined ? {} : { endSeconds: end }) };
  }
  if (kind === 'summary') return SUMMARY_RE.test(blockId) ? { kind, page: 0, annotationId: null } : null;
  if (kind === 'annotation') {
    const m = ANNOTATION_RE.exec(blockId);
    if (m === null) return null;
    const pageIndex = Number(m[1]);
    if (pageIndex > ANNOTATION_MAX_PAGE_INDEX) return null;
    return { kind, page: pageIndex + 1, annotationId: m[2] === ANNOTATION_INK_ID ? null : m[2]! };
  }
  return null;
}

/** Where a transcript passage lies in its recording, in milliseconds (whole seconds, so a multiple of 1,000): `endMs` is null for a block ID from before Milestone 1030. Null for every other passage. */
export function transcriptMoment(kind: string, blockId: string): { startMs: number; endMs: number | null } | null {
  if (kind !== 'transcript') return null;
  const anchor = passageAnchor(kind, blockId);
  if (anchor?.startSeconds === undefined) return null;
  return { startMs: anchor.startSeconds * 1000, endMs: anchor.endSeconds === undefined ? null : anchor.endSeconds * 1000 };
}

/** The artifact ID a `transcript` or `summary` block ID names (what the Hub maps to the recording it came from), or null. */
export function aiArtifactIdOf(blockId: string): string | null {
  if (!TRANSCRIPT_RE.test(blockId) && !SUMMARY_RE.test(blockId)) return null;
  return blockId.slice(blockId.indexOf('.') + 1);
}

/** The artifact ID an `ocr` block ID names (what the Hub maps to the PDF or image it was read from), or null. */
export function ocrArtifactIdOf(blockId: string): string | null {
  if (!OCR_PAGE_RE.test(blockId) && !OCR_IMAGE_RE.test(blockId)) return null;
  return blockId.slice(blockId.indexOf('.') + 1);
}

/** One fed passage as the replica stores it: the Hub's resolved page and the attachment it belongs to (null when the Hub could not tell). */
export interface ReplicaPassage {
  kind: ReplicaPassageKind;
  blockId: string;
  text: string;
  /** 1-based page; 0 for a single image. */
  page: number;
  /** The PDF or image attachment the text was found in, or null (an annotation of an item with several PDF layers). */
  attachmentId: string | null;
}

/** Where a search result jumps for a derived passage: the item's PDF at a page, with the annotation to outline when the passage is one. */
export interface PassageJump {
  attachmentId: string | null;
  /** 1-based page; 0 means the item itself (a single image has no page). */
  page: number;
  annotationId: string | null;
}

/** The jump a result row opens, or null for a passage that is not derived (it opens the note at its block, as before). */
export function passageJump(kind: string, blockId: string, attachmentId: string | null | undefined): PassageJump | null {
  const anchor = passageAnchor(kind, blockId);
  return anchor === null ? null : { attachmentId: attachmentId ?? null, page: anchor.page, annotationId: anchor.annotationId };
}

/**
 * The label of a result row for a derived passage, as the words after "in": `a scan, page 4` (`a scan` for a single image), `an annotation, page 2`, `handwriting`. Null for kinds that need no label.
 * `ink` has no page (it scrolls to its block).
 */
export function passageWhereLabel(kind: string, blockId: string): string | null {
  if (kind === 'ink') return 'handwriting';
  if (kind === 'summary') return 'a summary';
  const anchor = passageAnchor(kind, blockId);
  if (kind === 'transcript') return anchor?.startSeconds === undefined ? 'a transcript' : `a transcript, at ${Math.floor(anchor.startSeconds / 60)}:${String(anchor.startSeconds % 60).padStart(2, '0')}`;
  if (anchor === null) return kind === 'ocr' ? 'a scan' : kind === 'annotation' ? 'an annotation' : null;
  const base = kind === 'ocr' ? 'a scan' : 'an annotation';
  return anchor.page >= 1 ? `${base}, page ${anchor.page}` : base;
}

/**
 * Bounds a list of passages to `REPLICA_PASSAGE_LIMITS`, in order, whole passages only. The Hub uses it to answer and a replica uses it to defend itself; `truncated` says something was left out
 * or a malformed passage was dropped.
 */
export function boundReplicaPassages(passages: readonly ReplicaPassage[]): { passages: ReplicaPassage[]; truncated: boolean } {
  const out: ReplicaPassage[] = [];
  let chars = 0;
  let truncated = false;
  for (const p of passages) {
    if (!isReplicaPassageKind(p.kind) || p.blockId.length === 0 || p.blockId.length > REPLICA_PASSAGE_LIMITS.maxBlockIdChars || p.text.length === 0 || p.text.length > REPLICA_PASSAGE_LIMITS.maxPassageChars) {
      truncated = true;
      continue;
    }
    if (out.length >= REPLICA_PASSAGE_LIMITS.maxPassages || chars + p.text.length > REPLICA_PASSAGE_LIMITS.maxChars) { truncated = true; break; }
    out.push(p);
    chars += p.text.length;
  }
  return { passages: out, truncated };
}

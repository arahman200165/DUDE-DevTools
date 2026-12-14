import type { ArchiveLimits, ImportArchive } from './import-archive.js';

/**
 * The importer plugin contract of the import framework (32-SS3, Milestone 912, PD-197). An importer turns ONE uploaded archive (or single export file) into staged items; it never touches the library, the
 * database, the blob store or the network. It runs only in the memory-limited parse worker (`import-parse-worker.ts`), reads the archive through the safety layer (`import-archive.ts`) and hands every
 * item to `ImporterContext.emit`, which validates, bounds and writes it to the run's staging output. The framework decides everything after that: staging, preview, the size rule, idempotency, the
 * review collection and the report.
 *
 * Writing an importer (Milestones 914 to 918):
 * 1. Export an `ImporterPlugin` and append it to `PRODUCTION_IMPORTERS` in `importers.ts`. `kind` is the stable source kind (lower-case words and hyphens): it is the first half of the idempotency key.
 * 2. Make `sourceId` STABLE across exports of the same source (a note's GUID, a message id, a bookmark URL, an archive path): it is the second half of the key, and what a re-run uses to skip an
 *    unchanged item and to version a changed one.
 * 3. Everything the archive says is untrusted text. Titles, tags and collection names are clipped and cleaned by `emit`; a Markdown body is read as Markdown under the PD-204 rule at commit, so convert
 *    other formats to Markdown yourself (the allowlist converter `savesphere/processing/html-to-markdown.ts` is the one for HTML) and use `format: 'plain'` for text that must never be read as syntax.
 * 4. Report what you could not import with `warn` (a closed code and an optional source id), never text from the archive.
 * 5. Stream: iterate `archive.entries()` once, read an entry's `body()` in chunks when it can be large, and call `emit` as soon as an item is complete. Do not hold the archive in memory.
 */
export type StagedItemType = 'note' | 'bookmark' | 'file';

export interface StagedAttachmentInput {
  /** A display name (sanitised at commit). */
  name: string;
  mediaType: string;
  /** Default `attachment`; a `file` item's one file is its `original`. */
  role?: 'attachment' | 'original';
  /** The bytes, whole or as a stream. */
  data: Uint8Array | AsyncIterable<Uint8Array>;
}

export interface StagedItemInput {
  /** Stable within this source kind (1 to 512 characters). */
  sourceId: string;
  /** Default `note`. A `bookmark` needs `url`; a `file` needs one attachment (its original). */
  type?: StagedItemType;
  title: string;
  /** The body of a note or a bookmark's note. Markdown is read under the PD-204 size rule at commit; `plain` is read as paragraphs with no syntax at all. */
  body?: { format: 'markdown' | 'plain'; text: string };
  /** The address of a `bookmark` (http or https). */
  url?: string;
  /** Tag names (at most 50, each at most 120 characters). The framework adds the source tag itself. */
  tags?: readonly string[];
  /** Folders under the run's "Import: <source> <date>" collection, outermost first (at most 20 segments of at most 120 characters). Empty: the item sits in the run collection itself. */
  collectionPath?: readonly string[];
  /** Source dates and fields to keep (an ISO date, an original path, a hash, a front-matter object). A plain JSON object of at most 16 KiB. Content: never audited. */
  sourceMeta?: Record<string, unknown>;
  attachments?: readonly StagedAttachmentInput[];
}

export interface ImportWarningInput {
  /** Lower-case words and hyphens (the framework's codes are `SAVESPHERE_IMPORT_WARNING_CODES`). */
  code: string;
  /** The source id it concerns, when there is one. */
  sourceId?: string;
}

/** The limits the worker enforces on what an importer emits (the archive caps are `ArchiveLimits`). */
export interface ImportLimits {
  archive: ArchiveLimits;
  /** Staged items per run. */
  maxItems: number;
  /** One item's body, in UTF-8 bytes. */
  maxItemBytes: number;
  /** One attachment's bytes. */
  maxAttachmentBytes: number;
  /** Staged body and attachment bytes in total. */
  maxStagedBytes: number;
}

export interface ImporterContext {
  /** The display file name the owner gave the upload (sanitised), or null. A single plain export file is also presented as the one entry of the archive. */
  fileName: string | null;
  limits: ImportLimits;
  /** Validates, bounds and stages one item. Resolves when it is written (await it: that is the backpressure). A refused item is a warning, not an error. */
  emit(item: StagedItemInput): Promise<void>;
  warn(warning: ImportWarningInput): void;
  /** Aborts when the parse is cancelled or times out; long loops should stop. */
  signal?: AbortSignal;
}

export type ImporterAccepts = 'zip' | 'file';

export interface ImporterPlugin {
  /** Lower-case words and hyphens, 2 to 40 characters. Never change one that shipped: it keys the idempotency memory. */
  kind: string;
  /** The display name (1 to 60 characters): the screen and the "Import: <label> <date>" collection. */
  label: string;
  /** What it reads: a ZIP archive, a single plain file, or both. */
  accepts: readonly ImporterAccepts[];
  /** False for a source that is read through the network, never from an upload (Milestone 918: OneNote through Microsoft Graph). Default true. */
  uploadable?: boolean;
  /**
   * `anki` (Milestone 1019): the source is read, staged and committed by its own engine (`srs/anki/anki-import.ts`, its own worker kind) because it produces cards, decks, media and a review log rather than items. The
   * import run service delegates such a run; `parse` is never called by the note pipeline's worker (which refuses the kind as `source-unsupported`).
   */
  engine?: 'anki';
  parse(archive: ImportArchive, ctx: ImporterContext): Promise<void>;
}

/** The closed failure of a parse that the worker reports as a value. */
export type ImportParseFailure = 'archive-refused' | 'too-many-items' | 'staging-too-large' | 'parse-failed' | 'source-unsupported';

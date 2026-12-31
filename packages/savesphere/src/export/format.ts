import type { AttachmentRole } from '../attachment.js';
import type { ItemBaseKind, LinkKind } from '../item.js';
import type { ExportBlobRecord, ExportRecords } from './records.js';

/**
 * The SaveSphere complete-export package (32-SS2, Milestone 885, PD-178, PD-179). One `.tar.gz` holds, in this order:
 *
 *   items/<name>.md         one Markdown copy per item (open, human-readable; kind `item-markdown`)
 *   states/<itemId>.json    the EXACT copy of each note: the base64 Yjs state (kind `structure`). A canvas (32-SS4, Milestone 990, PD-218) has the same part with the same envelope and `docKind: 'canvas'`: the base64 Yjs
 *                           state of its `canvas` document, every element kind included (ink as the stroke blobs, text as its fragments, shapes, connectors with their bindings, images by SHA-256, cards by item ID,
 *                           frames). A canvas has an empty Markdown copy (front matter only).
 *   annotations/<n>.json    (Milestone 1087) the exact Yjs state of a PDF annotation layer, row `n` of `records.annotationLayers` (kind `structure`)
 *   originals/<name>        every attachment and file original, byte for byte (kind `original`)
 *   items/<name>.ink/<blockId>.svg   (Milestone 969, PD-223) the flattened SVG of an ink block, or of an image's ink overlay, of a note (kind `item-ink`); the Markdown links the ink block ones
 *                           as `![ink](<name>.ink/<blockId>.svg)`. They are a readable copy: the exact ink is in the note's state part.
 *   structure.json          items, collections, tags, links, attachments, the row sections of `records.ts` (types, properties, views, saved searches, values, tasks, reminders, cards and reviews,
 *                           bookmarks, derived text) and the blobs they name (kind `structure`). Format 2 (Milestone 1086, PD-286); format 1 is not read.
 *   vault.enc               only when the owner included the vault: passphrase-encrypted frames (kind `vault`)
 *   manifest.json           LAST: format id, counts, every part's path, size and SHA-256, the vault record, a self-hash
 *
 * History is not exported (versions are a Hub feature, PD-165). Trashed items are included with their `trashedAt` flag.
 * An import (Milestone 886) reads the whole package, verifies the manifest self-hash and every part's size and SHA-256
 * and every path BEFORE it commits anything, and is refused when any of it fails.
 */
export const EXPORT_FORMAT_ID = 'dude-savesphere-export';
export const EXPORT_FORMAT_VERSION = 2;
export const EXPORT_STRUCTURE_FORMAT_ID = 'dude-savesphere-structure';
export const EXPORT_STATE_FORMAT_ID = 'dude-savesphere-note-state';

export const EXPORT_MANIFEST_PATH = 'manifest.json';
export const EXPORT_STRUCTURE_PATH = 'structure.json';
export const EXPORT_VAULT_PATH = 'vault.enc';
export const EXPORT_ITEMS_DIR = 'items';
export const EXPORT_STATES_DIR = 'states';
/** The Yjs states of PDF annotation layers (Milestone 1087): `annotations/<row of records.annotationLayers>.json`. */
export const EXPORT_ANNOTATIONS_DIR = 'annotations';
export const EXPORT_ORIGINALS_DIR = 'originals';

export const EXPORT_PART_KINDS = ['item-markdown', 'structure', 'original', 'vault', 'item-ink'] as const;
/** The suffix of the directory that holds a note's SVG sidecars, beside its Markdown file (`items/<name>.ink/`). */
export const EXPORT_INK_DIR_SUFFIX = '.ink';
export type ExportPartKind = (typeof EXPORT_PART_KINDS)[number];

/** Most parts a package may list (an import refuses more). */
export const EXPORT_MAX_PARTS = 2_000_000;
/** Markdown path and original name are at most this many UTF-8 bytes, so every path fits a ustar header without extensions. */
export const EXPORT_NAME_MAX_BYTES = 96;

export interface ExportPart {
  /** Package-relative path: validated by `isSafeExportPath`. */
  path: string;
  bytes: number;
  /** Lower-case hex SHA-256 of the part's bytes. */
  sha256: string;
  kind: ExportPartKind;
}

export interface ExportCounts {
  items: number;
  notes: number;
  files: number;
  /** Canvas items (Milestone 990). Written only when there is at least one, so a package without a canvas is byte for byte what it was; absent reads as 0. */
  canvases?: number;
  trashedItems: number;
  collections: number;
  tags: number;
  links: number;
  attachments: number;
  /** Distinct original blobs (parts of kind `original`). */
  originals: number;
  vaultItems: number;
}

/** The KDF record of the vault part. Argon2id; `m` is in KiB. */
export interface ExportVaultKdf {
  name: 'argon2id';
  m: number;
  t: number;
  p: number;
  /** Standard base64 of the random 16-byte salt. */
  salt: string;
}

/**
 * Whether a vault part is present and what an import needs to open it. `present: false` means the package holds no vault content at all.
 * The cipher is XChaCha20-Poly1305 over length-prefixed frames, each with its own random 24-byte nonce stored in the frame (see `vault-frame.ts`),
 * and every frame is bound to `aad` = `exportVaultAad(exportId)` plus its index and a final flag, so frames cannot be moved, dropped or replayed
 * into another export.
 */
export type ExportVaultRecord =
  | { present: false }
  | {
    present: true;
    /** An import needs the export passphrase the owner chose; it is never stored anywhere. */
    passphraseRequired: true;
    cipher: 'xchacha20poly1305';
    kdf: ExportVaultKdf;
    part: typeof EXPORT_VAULT_PATH;
    /** Number of vault items inside (each frame after the header is one item). */
    items: number;
    nonce: 'per-frame';
  };

export interface ExportManifest {
  format: typeof EXPORT_FORMAT_ID;
  version: number;
  /** A UUIDv7; the AAD of the vault part names it. */
  exportId: string;
  createdAt: string;
  counts: ExportCounts;
  /** Every part except `manifest.json` itself, in package order. */
  parts: ExportPart[];
  vault: ExportVaultRecord;
  /** Lower-case hex SHA-256 of the canonical JSON of this manifest without this field (`manifestSelfHash`). */
  selfSha256: string;
}

// ---- structure.json -----------------------------------------------------------------------------------------------------------------------------

export interface ExportItemRecord {
  id: string;
  type: ItemBaseKind;
  title: string;
  createdAt: string;
  updatedAt: string;
  pinned: boolean;
  archived: boolean;
  /** Set for an item in the trash: the export keeps trashed items with this flag (state, not deletion). */
  trashedAt: string | null;
  needsReview: boolean;
  deletedEdit: boolean;
  /** The item this one is a conflict copy of (`conflict_of`), or null. */
  conflictOf: string | null;
  /** Normalized tag names. */
  tags: string[];
  collectionIds: string[];
  /** The Markdown part of this item. */
  markdownPath: string;
  /** The exact Yjs state part (`states/<id>.json`): always for a note-like item or a canvas, for a bookmark or file only when it has a body, else null. */
  statePath: string | null;
}

export interface ExportCollectionRecord {
  id: string;
  name: string;
  /** Null for a notebook (the tree root); the tree is `parentId`, ordered by `sort`. */
  parentId: string | null;
  sort: number;
  trashedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExportTagRecord { id: string; name: string }

export interface ExportLinkRecord {
  id: string;
  kind: LinkKind;
  source: 'wikilink' | 'manual';
  fromItemId: string;
  /** The block that holds the link (a block id of the source note). */
  fromBlockId: string | null;
  /** Null for an unresolved wikilink. */
  toItemId: string | null;
  toBlockId: string | null;
  targetText: string | null;
  label: string | null;
  createdAt: string;
}

export interface ExportAttachmentRecord {
  id: string;
  itemId: string;
  name: string;
  mediaType: string;
  size: number;
  role: AttachmentRole;
  /** The blob's SHA-256: also the integrity of the `original` part at `path`. */
  sha256: string;
  trashedAt: string | null;
  createdAt: string;
  /** The `original` part that holds the bytes (attachments with the same bytes share one part). */
  path: string;
}

export interface ExportStructure {
  format: typeof EXPORT_STRUCTURE_FORMAT_ID;
  version: number;
  exportId: string;
  items: ExportItemRecord[];
  collections: ExportCollectionRecord[];
  tags: ExportTagRecord[];
  links: ExportLinkRecord[];
  attachments: ExportAttachmentRecord[];
  records: ExportRecords;
  /** Blobs the records refer to (each also an `original` part). */
  blobs: ExportBlobRecord[];
}

/** The content of `states/<itemId>.json`. */
export interface ExportNoteState {
  format: typeof EXPORT_STATE_FORMAT_ID;
  version: number;
  itemId: string;
  /** Standard base64 of `Y.encodeStateAsUpdate` of the note or canvas (the lossless copy; the Markdown is the readable one). */
  yjsStateBase64: string;
  /** `canvas` for a canvas item's document (Milestone 990), `pdf-annotations` for an annotation layer (Milestone 1087); absent for a note's body. */
  docKind?: 'canvas' | 'pdf-annotations';
}

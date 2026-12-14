/**
 * The hostile-input limits of the Anki package reader (32-SS5, Milestone 1019, PD-250 and its Milestone 1005 amendment).
 * Plain numbers so the Hub's parse worker, the staging code and the tests share one source.
 */
const MiB = 1024 * 1024;

export const ANKI_LIMITS = {
  /** The package file as uploaded. */
  compressedBytes: 200 * MiB,
  /** Everything written to staging, counted after the zip and zstd layers. */
  expandedBytes: 500 * MiB,
  notes: 50_000,
  mediaFiles: 10_000,
  cards: 250_000,
  reviews: 2_000_000,
  /** One media file after decompression. */
  mediaFileBytes: 100 * MiB,
  /** The fields of one note. */
  noteBytes: 1 * MiB,
  /** Any JSON document or the protobuf `meta` / media list. */
  jsonBytes: 16 * MiB,
  /** Entries in the zip central directory (media files, collection candidates, `meta`, `media`, slack). */
  zipEntries: 10_100,
  /** The cooperative wall clock; the parse worker adds the hard kill. */
  wallMs: 120_000,
  /** Output to input ratio of any decompressed stream (the SS3 default is 250). */
  compressionRatio: 100,
} as const;

export type AnkiLimits = { -readonly [K in keyof typeof ANKI_LIMITS]: number };

/** The limits of one field's HTML to Markdown conversion (`fields.ts`). */
export const FIELD_LIMITS = {
  /** A field longer than this (in UTF-16 units, a lower bound of its bytes) is `field-too-large`. */
  maxChars: 1 * MiB,
  /** Tags in one field; over this the field is `field-too-complex`. */
  maxTags: 20_000,
  /** Open elements at once; over this the field is `field-too-complex`. */
  maxDepth: 200,
  /** The Markdown produced from one field (escapes can grow the text up to four times). */
  maxOutputChars: 4 * MiB,
  /** Fields in one note. */
  maxFieldsPerNote: 64,
  /** Tags on one note, and the length of one tag. */
  maxTagsPerNote: 50,
  maxTagChars: 120,
  /** The longest guid kept. */
  maxGuidChars: 512,
} as const;

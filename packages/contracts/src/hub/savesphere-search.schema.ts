import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_PATH, SAVESPHERE_ID_PATTERN, SaveSphereItem } from './savesphere-notes.schema.js';

/**
 * SaveSphere full-text search (32-SS2, Milestone 869, PD-168, PD-176). One owner route; credential: the OWNER (owner cookie in the browser, owner bearer
 * on desktop; a device token is 403, an ingest token or anything else 401 until the device variants of Milestone 876). A read: no audit row, never cached.
 *
 * - `GET /api/v1/savesphere/search?q=...`   ranked results over note passages and item titles.
 *
 * `q` is the user's raw input, never FTS syntax: the Hub quotes every term (`toFtsQuery` of `@dude-devtools/savesphere`), so `AND`, `title:`, `*` and quotes are
 * plain text, a balanced `"quoted run"` is a phrase, and the LAST bare term matches as a prefix (not when `q` ends in a space). Terms are ANDed inside one
 * title or one passage (a note is found by its title or by any single block). Input with nothing searchable answers an empty page. Folding: case and
 * diacritics. Only `note` and `file` items are searched (a vault type is never indexed, PD-176); the trash is excluded unless asked for.
 *
 * Ranking is BM25 (a title hit counts double), best item first. `score` is that value, lower is better (it is NEGATIVE for a match): compare it only inside
 * one response. Paging is by `offset` (at most `SAVESPHERE_SEARCH_MAX_OFFSET`): the ranking depends on the whole corpus, so a keyset cursor would not
 * survive an edit between pages either; `nextOffset` is null on the last page.
 *
 * Hybrid search (32-SS5, Milestone 1029, PD-255). `mode` is `hybrid` (full-text and vector nearest-neighbour search fused by reciprocal rank fusion, with a bounded link boost), `fts` (the keyword search above, unchanged) or
 * `semantic` (the vector leg alone). Omitted, a Hub with a ready vector index answers `hybrid` and every other Hub answers `fts` exactly as before. The response `header` says what actually ran: the effective `mode`, why it
 * fell back to keyword results (`degraded`), the hit counts of each leg, `vectorCoverage` (vectors over embeddable passages) and the time each leg took. Hybrid and semantic paging is over a fixed pool (the best 50 of each leg),
 * so `offset` past about 100 is empty; the keyword mode keeps the full `SAVESPHERE_SEARCH_MAX_OFFSET`. In `hybrid` and `semantic` the `score` is the NEGATED fused score (still "lower is better, negative for a match").
 * The vault is never searched, a vector hit is dropped unless its item passes the same filters and readability checks as a keyword hit, and the Agent replica and Android never see this response shape (they search their own replica).
 *
 * Highlights are STRUCTURED, never markup: `snippet.text` and the title are plain text and `ranges` are `[start, end)` UTF-16 offsets into that text of the
 * matched runs (`text.slice(start, end)`), so a client wraps them itself and user text can never become HTML.
 */
export const HUB_SAVESPHERE_SEARCH_PATH = `${HUB_SAVESPHERE_PATH}/search`;

export const SAVESPHERE_SEARCH_QUERY_MAX = 256;
export const SAVESPHERE_SEARCH_DEFAULT_LIMIT = 20;
export const SAVESPHERE_SEARCH_MAX_LIMIT = 50;
export const SAVESPHERE_SEARCH_MAX_OFFSET = 500;
export const SAVESPHERE_SEARCH_DATE_FIELDS = ['updated', 'created'] as const;
/** The search modes (Milestone 1029). */
export const SAVESPHERE_SEARCH_MODES = ['hybrid', 'fts', 'semantic'] as const;
export type SaveSphereSearchMode = (typeof SAVESPHERE_SEARCH_MODES)[number];
/** Why a hybrid or semantic request ran as keyword search (Milestone 1029). */
export const SAVESPHERE_SEARCH_DEGRADED_REASONS = ['no-model', 'vectors-unavailable', 'backfill-running', 'vectors-empty', 'query-embed-failed'] as const;
export type SaveSphereSearchDegraded = (typeof SAVESPHERE_SEARCH_DEGRADED_REASONS)[number];

/** What the full-text index covers: notes, files, canvases (Milestone 994: text elements and recognized handwriting) and (Milestone 896, with the readable text of their page) bookmarks. */
export const SAVESPHERE_SEARCH_ITEM_TYPES = ['note', 'file', 'bookmark', 'canvas'] as const;

const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });
const Bool = Type.Union([Type.Literal('true'), Type.Literal('false')]);

export const SaveSphereSearchQuery = Type.Object(
  {
    q: Type.String({ minLength: 1, maxLength: SAVESPHERE_SEARCH_QUERY_MAX }),
    type: Type.Optional(strEnum(SAVESPHERE_SEARCH_ITEM_TYPES)),
    /** A tag name, any case (the Hub normalizes it like an item's tags). */
    tag: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
    collectionId: Type.Optional(Type.String({ pattern: SAVESPHERE_ID_PATTERN })),
    includeDescendants: Type.Optional(Bool),
    /** Inclusive ISO-8601 instants (a date alone means its midnight UTC) on `dateField`, default `updated`. */
    from: Type.Optional(Type.String({ minLength: 1, maxLength: 40 })),
    to: Type.Optional(Type.String({ minLength: 1, maxLength: 40 })),
    dateField: Type.Optional(strEnum(SAVESPHERE_SEARCH_DATE_FIELDS)),
    /** Default `any` (an archived note is still your note); `true` only archived, `false` only unarchived. */
    archived: Type.Optional(Type.Union([Bool, Type.Literal('any')])),
    /** Default `false`: the trash is excluded. `true` searches only the trash, `any` both. */
    trashed: Type.Optional(Type.Union([Bool, Type.Literal('any')])),
    limit: Type.Optional(Type.String({ pattern: '^[1-9][0-9]{0,2}$' })),
    offset: Type.Optional(Type.String({ pattern: '^(0|[1-9][0-9]{0,3})$' })),
    /** Milestone 1029: `hybrid`, `fts` or `semantic`; omitted means `hybrid` when the Hub has a ready vector index, else `fts`. */
    mode: Type.Optional(strEnum(SAVESPHERE_SEARCH_MODES)),
  },
  { additionalProperties: false },
);
export type SaveSphereSearchQuery = Static<typeof SaveSphereSearchQuery>;

/** The typed form of the query a client passes (the client turns it into the string form). */
export interface SaveSphereSearchOptions {
  type?: 'note' | 'file' | 'bookmark' | 'canvas';
  tag?: string;
  collectionId?: string;
  includeDescendants?: boolean;
  from?: string;
  to?: string;
  dateField?: (typeof SAVESPHERE_SEARCH_DATE_FIELDS)[number];
  archived?: boolean | 'any';
  trashed?: boolean | 'any';
  limit?: number;
  offset?: number;
  /** Milestone 1029; the Hub answers `fts` when it has no vector index (and the replica search ignores it). */
  mode?: SaveSphereSearchMode;
}

/** A matched run: `[start, end)` in UTF-16 code units of the text it belongs to. */
export const SaveSphereHighlightRange = Type.Object({ start: Type.Integer({ minimum: 0 }), end: Type.Integer({ minimum: 1 }) });
export type SaveSphereHighlightRange = Static<typeof SaveSphereHighlightRange>;

/** The best matching passage of a note: plain text (an excerpt, possibly starting or ending with an ellipsis) and the runs to emphasize. */
export const SaveSphereSearchSnippet = Type.Object({
  blockId: Type.String({ minLength: 1, maxLength: 64 }),
  /** The passage field kind (`paragraph`, `heading`, `code`, ...). */
  kind: Type.String({ minLength: 1, maxLength: 32 }),
  text: Type.String(),
  ranges: Type.Array(SaveSphereHighlightRange),
  /**
   * For a passage of kind `ocr` or `annotation` (Milestone 988, PD-232): the PDF or image attachment the text was found in, so a result can open it at the page the `blockId` names
   * (`passageAnchor` in `@dude-devtools/savesphere`). Absent for every other kind, and absent (not null) when the Hub could not tell which attachment (an annotation of an item with several PDF layers).
   */
  attachmentId: Type.Optional(Type.String({ pattern: SAVESPHERE_ID_PATTERN })),
  /**
   * For a passage of kind `transcript` (32-SS5, Milestone 1030, PD-256): where the passage lies in the recording, in milliseconds (the block ID holds whole seconds, so a multiple of 1,000), so a result can open the item and
   * seek the player to the moment. `endMs` is absent for a passage written before Milestone 1030. Absent for every other kind.
   */
  startMs: Type.Optional(Type.Integer({ minimum: 0 })),
  endMs: Type.Optional(Type.Integer({ minimum: 0 })),
});
export type SaveSphereSearchSnippet = Static<typeof SaveSphereSearchSnippet>;

export const SaveSphereSearchHit = Type.Object({
  item: SaveSphereItem,
  score: Type.Number(),
  /** The runs of `item.title` that matched; empty when only the body matched. */
  titleRanges: Type.Array(SaveSphereHighlightRange),
  /** The best matching passage, or null when only the title matched. */
  snippet: Type.Union([SaveSphereSearchSnippet, Type.Null()]),
  /** Milestone 1029, hybrid and semantic results only: which leg found the item (`fts` keyword, `vector` meaning, or `both`). Absent in keyword mode. */
  matchedBy: Type.Optional(Type.Union([Type.Literal('fts'), Type.Literal('vector'), Type.Literal('both')])),
});
export type SaveSphereSearchHit = Static<typeof SaveSphereSearchHit>;

/** What a search actually did (Milestone 1029): counts and times only, never a query or a passage. */
export const SaveSphereSearchHeader = Type.Object({
  /** The mode that ran: `fts` when a hybrid or semantic request fell back (then `degraded` says why). */
  mode: Type.Union([Type.Literal('hybrid'), Type.Literal('fts'), Type.Literal('semantic')]),
  /** Null when the mode ran as asked. */
  degraded: Type.Union([Type.Literal('no-model'), Type.Literal('vectors-unavailable'), Type.Literal('backfill-running'), Type.Literal('vectors-empty'), Type.Literal('query-embed-failed'), Type.Null()]),
  /** Items the keyword leg contributed to the pool (at most 50). */
  ftsHits: Type.Integer({ minimum: 0 }),
  /** Items the vector leg contributed after the same authorization and filters (at most 50). */
  vectorHits: Type.Integer({ minimum: 0 }),
  /** Vectors over embeddable passages (0 to 1, a few seconds stale), or null when it was not read (keyword mode, no vector index). */
  vectorCoverage: Type.Union([Type.Number({ minimum: 0, maximum: 1 }), Type.Null()]),
  /** Milliseconds each leg took (`embed` is the time to embed the query, which overlaps the keyword leg). */
  timingMs: Type.Object({ fts: Type.Number({ minimum: 0 }), embed: Type.Number({ minimum: 0 }), vector: Type.Number({ minimum: 0 }), total: Type.Number({ minimum: 0 }) }),
});
export type SaveSphereSearchHeader = Static<typeof SaveSphereSearchHeader>;

export const SaveSphereSearchResponse = Type.Object({
  results: Type.Array(SaveSphereSearchHit),
  /** The `offset` of the next page, or null when this was the last. */
  nextOffset: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]),
  /** Milestone 1029: absent from a replica's answer and from a Hub without the hybrid search. */
  header: Type.Optional(SaveSphereSearchHeader),
});
export type SaveSphereSearchResponse = Static<typeof SaveSphereSearchResponse>;

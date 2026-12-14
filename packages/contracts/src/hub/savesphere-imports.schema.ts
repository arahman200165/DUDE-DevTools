import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_PATH, SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';

/**
 * The SaveSphere import framework (32-SS3, Milestone 912, PD-197, PD-198, PD-199, PD-204). One generic pipeline for the ten importers of PD-197 (the importers themselves arrive with Milestones 914 to 918):
 * the owner uploads an archive or a single export file through the resumable upload routes, a run STAGES it, a memory-limited worker PARSES it into staging tables, the owner PREVIEWS what would be
 * created, then COMMITS in batches. Nothing in staging is searchable, synced, exported or sent to AI; nothing reaches the library before a commit.
 *
 * Credential: the OWNER on every route (owner cookie with CSRF in the browser, owner bearer on desktop). A device token is 403, an ingest token or anything else 401. Commit needs a recent
 * step-up and the digest of the preview the owner saw. Every response, errors included, carries `Cache-Control: no-store`. A Hub without `savesphere.db` answers 409 `unavailable`. These routes are
 * separate from the verified import of DUDE-DevTools's own export (`/api/v1/savesphere/import`, 32-SS2), which keeps its own contract.
 *
 * - `GET  /api/v1/savesphere/imports/sources`        the importers this Hub knows (kind, label, what each accepts). Read.
 * - `POST /api/v1/savesphere/imports`                stages a run: the finished upload (`uploadId`), the importer kind and an optional display file name. Answers 202 with the run
 *                                                    (state `staged`); the `import.parse` job picks it up. The archive is kept as a blob on the run. Audited as `savesphere.import-staged`.
 *                                                    An unknown kind is 400 `invalid`; an upload that is missing or not finished is 404 or 409.
 * - `GET  /api/v1/savesphere/imports`                the runs, newest first.
 * - `GET  /api/v1/savesphere/imports/:id`            one run (poll it while `staged`, `parsing` or `committing`).
 * - `GET  /api/v1/savesphere/imports/:id/preview`    counts, a sample of the staged items, the warnings and what a commit would do (create, new version, unchanged). Only a `previewed` run has one
 *                                                    (409 `import-run-state` otherwise). The `digest` binds the commit to what was shown.
 * - `POST /api/v1/savesphere/imports/:id/commit`     starts the commit (202, state `committing`): STEP-UP and the preview `digest`. Batches of at most 500 items, documents written in 64 KiB
 *                                                    transactions, an item over the PD-204 size rule stored as a file. Imported items go to one "Import: <source> <date>" collection with a
 *                                                    source tag and skip the inbox; one inbox entry with reason `import-report` points at the report. Audited as `savesphere.import-committed` when the commit finishes (counts only).
 * - `POST /api/v1/savesphere/imports/:id/cancel`     stops a run that is not finished (staged, parsing, previewed or committing): staging is dropped, what a commit already wrote stays (a batch
 *                                                    is atomic). Audited as `savesphere.import-cancelled`. A finished run is 409 `import-run-state`.
 * - `GET  /api/v1/savesphere/imports/:id/report`     the report of a finished run: counts, warnings, the items stored as files and the items that failed. Counts and source ids only.
 *
 * OneNote and Teams through Microsoft Graph (Milestone 918, PD-197 importers 3 and 5, PD-192/PD-193). These runs have NO upload: they start from a linked Microsoft connection.
 *
 * - `POST /api/v1/savesphere/imports/graph`        creates a run from a connection (`connectionId`, `sourceKind` `onenote` or `teams`, optional `includeInk`). Answers 202 with the run (state `staged`,
 *                                                    `graph.phase` `listing`); the `import.graph-fetch` job LISTS only (notebooks, sections and pages; for Teams, whether the self-chat exists) and the run becomes
 *                                                    `previewed` with `graph.phase` `listed`: counts and an estimate of the duration, no page content was fetched. `teams` needs a work or school connection that granted
 *                                                    Teams (400 `teams-not-supported`, 409 `teams-consent-needed`); an unknown connection is 404. Audited as `savesphere.import-staged`.
 * - `POST /api/v1/savesphere/imports/:id/fetch`    with the listing's `digest`: starts fetching the page content (or resumes a paused or backing-off fetch). The job paces itself to the Graph
 *                                                    limits (120 requests a minute and 400 an hour per user, exponential backoff with jitter on a 429, which carries no Retry-After), does one bounded slice
 *                                                    at a time and queues itself again, so a Hub restart loses nothing. `finishNow: true` stops fetching and goes on with what was fetched (the pages not fetched yet
 *                                                    are reported). When everything is fetched the run is staged, parsed and `previewed` like any other import (`graph.phase` `fetched`) and the ordinary commit follows.
 *                                                    Cancel works at any time. Audited as `savesphere.import-staged` (detail `stage: fetch`).
 *
 * A run that cannot be staged or parsed ends `failed` with a closed `error` code and the existing `savesphere.import-refused` audit event (`stage`: `stage` or `parse`; the reason code only).
 * Audit rows carry ids and counts, never a title, a file name, a path or content.
 */
export const HUB_SAVESPHERE_IMPORTS_PATH = `${HUB_SAVESPHERE_PATH}/imports`;
export const HUB_SAVESPHERE_IMPORTS_PATHS = {
  runs: HUB_SAVESPHERE_IMPORTS_PATH,
  sources: `${HUB_SAVESPHERE_IMPORTS_PATH}/sources`,
} as const;
const seg = encodeURIComponent;
/** Milestone 918: the run of a Graph source (OneNote, Teams) is created from a connection, not an upload. */
export const HUB_SAVESPHERE_IMPORTS_GRAPH_PATH = `${HUB_SAVESPHERE_IMPORTS_PATH}/graph`;
export const saveSphereImportRunFetchPath = (id: string): string => `${HUB_SAVESPHERE_IMPORTS_PATH}/${seg(id)}/fetch`;
export const saveSphereImportRunPath = (id: string): string => `${HUB_SAVESPHERE_IMPORTS_PATH}/${seg(id)}`;
export const saveSphereImportRunPreviewPath = (id: string): string => `${saveSphereImportRunPath(id)}/preview`;
export const saveSphereImportRunCommitPath = (id: string): string => `${saveSphereImportRunPath(id)}/commit`;
export const saveSphereImportRunCancelPath = (id: string): string => `${saveSphereImportRunPath(id)}/cancel`;
export const saveSphereImportRunReportPath = (id: string): string => `${saveSphereImportRunPath(id)}/report`;

/** The states of a run. `staged` waits for the parse job, `parsing` is the worker, `previewed` waits for the owner, `committing` writes batches; the last three are final. */
export const SAVESPHERE_IMPORT_RUN_STATES = ['staged', 'parsing', 'previewed', 'committing', 'committed', 'cancelled', 'failed'] as const;
export type SaveSphereImportRunState = (typeof SAVESPHERE_IMPORT_RUN_STATES)[number];

/**
 * The closed codes of a failed run (`import_runs.error`). Never a message, a file name or a path. `archive-refused`: the archive broke a safety cap or rule (size, entry count, depth, ratio, an unsafe or
 * duplicate path, a malformed archive); `archive-unreadable`: nothing could read it; `source-unsupported`: the importer kind is no longer known; `parse-timeout`, `parse-out-of-memory`, `parse-failed`: the
 * worker; `too-many-items`, `staging-too-large`: the staging caps; `staging-lost`: the staged items are gone (a restored Hub); `archive-missing`: the uploaded file is gone; `interrupted`,
 * `commit-failed`: the commit.
 */
export const SAVESPHERE_IMPORT_RUN_FAILURES = [
  'archive-refused', 'archive-unreadable', 'source-unsupported', 'parse-timeout', 'parse-out-of-memory', 'parse-failed', 'too-many-items', 'staging-too-large', 'staging-lost', 'archive-missing',
  'interrupted', 'commit-failed',
  // Milestone 918 (Graph sources): the connection was removed, the Teams self-chat does not exist, Microsoft denied the read, the fetch kept failing for a reason that is none of those.
  'graph-connection-missing', 'graph-chat-not-found', 'graph-denied', 'graph-fetch-failed',
  // Milestone 1019 (the Anki package importer): the package was refused; the closed reason is the run's `refusal`.
  'anki-refused',
] as const;
export type SaveSphereImportRunFailure = (typeof SAVESPHERE_IMPORT_RUN_FAILURES)[number];

/**
 * The warning codes the framework itself raises (an importer may add its own, of the same shape: lower-case words and hyphens). A warning is a code, a count and a few source ids, never text from
 * the archive.
 */
export const SAVESPHERE_IMPORT_WARNING_CODES = [
  'duplicate-source-id', 'entry-skipped', 'entry-unreadable', 'item-invalid', 'item-too-large', 'attachment-too-large', 'attachment-skipped', 'too-many-attachments', 'title-clipped', 'tags-clipped',
  'collection-depth', 'item-failed', 'item-in-trash',
] as const;
export const SAVESPHERE_IMPORT_WARNING_CODE_PATTERN = '^[a-z][a-z0-9-]{0,39}$';

/** The importer kinds are lower-case words and hyphens, chosen by the registry (`evernote`, `whatsapp`, ...). */
export const SAVESPHERE_IMPORT_KIND_PATTERN = '^[a-z][a-z0-9-]{1,39}$';

/**
 * The Anki package importer (32-SS5, Milestone 1019, PD-250): the `.apkg` and `.colpkg` source. It runs the whole pipeline of this contract (stage, preview, commit, report) but its staging is cards, decks, media and a
 * review log rather than notes: the preview carries an `anki` block, the report an `anki` block, and a refused package ends the run `failed` with error `anki-refused` and one of the closed `refusal` reasons below, which
 * the screen turns into one owner-facing sentence (`@dude-devtools/savesphere-srs/anki` `APKG_REFUSED_MESSAGES`; "re-export with Support older Anki versions" is offered only for `package-too-new`, `schema-too-new` and
 * `schema-unsupported`). Warnings are the closed `APKG_WARNING_CODES` of the same package with counts and example ids, never field content.
 */
export const SAVESPHERE_IMPORT_ANKI_KIND = 'anki-apkg';
export const SAVESPHERE_IMPORT_ANKI_REFUSALS = [
  'too-large-compressed', 'malformed-zip', 'zip-unsupported', 'zip-encrypted', 'zip-symlink', 'too-many-entries', 'declared-too-large', 'unsafe-path', 'duplicate-path', 'entry-too-large', 'too-large', 'ratio', 'too-deep',
  'meta-invalid', 'package-too-new', 'no-collection', 'media-map-invalid', 'too-many-media', 'sqlite-malformed', 'sqlite-too-large', 'sqlite-hostile-schema', 'sqlite-not-anki', 'schema-too-new', 'schema-unsupported',
  'too-many-notes', 'too-many-cards', 'too-many-reviews', 'timeout', 'aborted',
] as const;
export type SaveSphereImportAnkiRefusal = (typeof SAVESPHERE_IMPORT_ANKI_REFUSALS)[number];
/** The decks a preview lists at most (the rest are counted in `deckCount`). */
export const SAVESPHERE_IMPORT_ANKI_DECKS_MAX = 200;

/** Why a note was stored as a file instead (PD-204): its Markdown source is over 2 MiB, or its encoded state would pass 3.5 MiB. */
export const SAVESPHERE_IMPORT_TOO_LARGE_REASONS = ['source-too-large', 'state-too-large'] as const;
export type SaveSphereImportTooLargeReason = (typeof SAVESPHERE_IMPORT_TOO_LARGE_REASONS)[number];

/** Items per commit transaction, at most (PD-197). */
export const SAVESPHERE_IMPORT_COMMIT_BATCH_MAX = 500;

const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN });
const NullableId = Type.Union([Id, Type.Null()]);
const Instant = Type.String({ minLength: 1, maxLength: 40 });
const NullableInstant = Type.Union([Instant, Type.Null()]);
const Count = Type.Integer({ minimum: 0 });
const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });
const UploadId = Type.String({ minLength: 1, maxLength: 64, pattern: '^[A-Za-z0-9_-]+$' });
const Kind = Type.String({ pattern: SAVESPHERE_IMPORT_KIND_PATTERN });
const WarningCode = Type.String({ pattern: SAVESPHERE_IMPORT_WARNING_CODE_PATTERN });
const SourceId = Type.String({ minLength: 1, maxLength: 512 });

export const SaveSphereImportSource = Type.Object({
  kind: Kind,
  /** The importer's display name (for the screen and the collection name). */
  label: Type.String({ minLength: 1, maxLength: 60 }),
  /** What it accepts: `zip`, a single `file`, or both. */
  accepts: Type.Array(strEnum(['zip', 'file', 'graph'] as const), { minItems: 1, maxItems: 3 }),
}, { additionalProperties: false });
export type SaveSphereImportSource = Static<typeof SaveSphereImportSource>;

export const SaveSphereImportSourcesResponse = Type.Object({ sources: Type.Array(SaveSphereImportSource) }, { additionalProperties: false });
export type SaveSphereImportSourcesResponse = Static<typeof SaveSphereImportSourcesResponse>;

export const SaveSphereImportStageRequest = Type.Object({
  uploadId: UploadId,
  sourceKind: Kind,
  /** A display name for the run and, for a single-file export, the name an importer may read a type from (`.enex`, `.mbox`). Sanitised; never a path. */
  fileName: Type.Optional(Type.String({ minLength: 1, maxLength: 255 })),
}, { additionalProperties: false });
export type SaveSphereImportStageRequest = Static<typeof SaveSphereImportStageRequest>;

export const SaveSphereImportCommitRequest = Type.Object({
  /** The `digest` of the preview the owner saw. A run whose staged content changed since is refused (409 `stale-plan`). */
  digest: Type.String({ pattern: '^[0-9a-f]{64}$' }),
}, { additionalProperties: false });
export type SaveSphereImportCommitRequest = Static<typeof SaveSphereImportCommitRequest>;

export const SaveSphereImportWarning = Type.Object({
  code: WarningCode,
  count: Count,
  /** Up to five source ids it concerns (identifiers the importer chose, not archive text). */
  sourceIds: Type.Array(SourceId, { maxItems: 5 }),
}, { additionalProperties: false });
export type SaveSphereImportWarning = Static<typeof SaveSphereImportWarning>;

/** Milestone 918: the phase of a Graph run. `listing` reads the structure, `listed` waits for the owner (preview of counts), `fetching` reads page content, `fetched` is handed to the ordinary parse and commit. */
export const SAVESPHERE_IMPORT_GRAPH_PHASES = ['listing', 'listed', 'fetching', 'fetched'] as const;
export type SaveSphereImportGraphPhase = (typeof SAVESPHERE_IMPORT_GRAPH_PHASES)[number];

/** Why a Graph run waits for the owner (the fetch resumes with `/fetch`): the closed reasons of a connection that cannot be used right now. */
export const SAVESPHERE_IMPORT_GRAPH_PAUSES = ['reauthorize-needed', 'admin-consent-required', 'client-rejected', 'secret-unreadable', 'unavailable'] as const;
export type SaveSphereImportGraphPause = (typeof SAVESPHERE_IMPORT_GRAPH_PAUSES)[number];

/** The Graph status of a run (OneNote, Teams): counts of what was listed and fetched, the throttle estimate and the pause or backoff. Counts and closed words only. */
export const SaveSphereImportGraphStatus = Type.Object({
  phase: strEnum(SAVESPHERE_IMPORT_GRAPH_PHASES),
  account: strEnum(['personal', 'work'] as const),
  includeInk: Type.Boolean(),
  /** What the listing found: OneNote notebooks, sections (and section groups) and pages; `chat` is true when the Teams self-chat was found. */
  listed: Type.Object({ notebooks: Count, sections: Count, pages: Count, chat: Type.Boolean() }, { additionalProperties: false }),
  /** Page content: fetched, still to fetch, failed (not found, too large, unreadable) and unchanged since the last import (not fetched again). For Teams, `fetched` is the number of messages read so far. */
  fetched: Count,
  remaining: Count,
  failed: Count,
  unchanged: Count,
  /** Requests made to Graph by this run. */
  requests: Count,
  /** The estimate from the throttle: requests still needed (a page and its pictures; null for Teams, whose length is not known up front) and minutes at 120 a minute and 400 an hour. */
  estimate: Type.Object({ requests: Type.Union([Count, Type.Null()]), minutes: Type.Union([Count, Type.Null()]) }, { additionalProperties: false }),
  /** Set while the fetch cannot go on until the owner acts (relink the account, grant consent). */
  paused: Type.Union([strEnum(SAVESPHERE_IMPORT_GRAPH_PAUSES), Type.Null()]),
  /** Set while the run waits to try again after a 429 or an outage (an instant). */
  backoffUntil: NullableInstant,
}, { additionalProperties: false });
export type SaveSphereImportGraphStatus = Static<typeof SaveSphereImportGraphStatus>;

export const SaveSphereImportGraphStartRequest = Type.Object({
  /** A linked Microsoft connection (`/mail/connections/microsoft`). */
  connectionId: Id,
  sourceKind: strEnum(['onenote', 'teams'] as const),
  /** Ask Graph for ink (`includeinkML=true`, unconfirmed by Microsoft's documentation): kept as a source attachment only where Graph returns it. Default off. */
  includeInk: Type.Optional(Type.Boolean()),
}, { additionalProperties: false });
export type SaveSphereImportGraphStartRequest = Static<typeof SaveSphereImportGraphStartRequest>;

export const SaveSphereImportGraphFetchRequest = Type.Object({
  /** The digest of the listing preview the owner saw (the run's `preview` digest while `graph.phase` is `listed`; any digest while fetching). */
  digest: Type.String({ pattern: '^[0-9a-f]{64}$' }),
  /** Stop fetching and go on with what was fetched. */
  finishNow: Type.Optional(Type.Boolean()),
}, { additionalProperties: false });
export type SaveSphereImportGraphFetchRequest = Static<typeof SaveSphereImportGraphFetchRequest>;

export const SaveSphereImportRun = Type.Object({
  id: Id,
  sourceKind: Kind,
  state: strEnum(SAVESPHERE_IMPORT_RUN_STATES),
  fileName: Type.Union([Type.String({ maxLength: 255 }), Type.Null()]),
  archiveBytes: Count,
  archiveSha256: Type.Union([Type.String({ pattern: '^[0-9a-f]{64}$' }), Type.Null()]),
  createdAt: Instant,
  updatedAt: Instant,
  finishedAt: NullableInstant,
  staged: Type.Object({ items: Count, attachments: Count, bytes: Count }, { additionalProperties: false }),
  commit: Type.Object({
    /** Staged items the commit has handled (the resume cursor's progress). */
    done: Count,
    created: Count,
    versioned: Count,
    unchanged: Count,
    skipped: Count,
    failed: Count,
    /** Items stored as a file because they are too large for a note (PD-204). */
    tooLarge: Count,
  }, { additionalProperties: false }),
  warnings: Type.Array(SaveSphereImportWarning),
  collectionId: NullableId,
  reportItemId: NullableId,
  /** One of `SAVESPHERE_IMPORT_RUN_FAILURES` when the state is `failed`. */
  error: Type.Union([strEnum(SAVESPHERE_IMPORT_RUN_FAILURES), Type.Null()]),
  /** Present for OneNote and Teams runs started from a Microsoft connection (Milestone 918). */
  graph: Type.Optional(SaveSphereImportGraphStatus),
  /** Present when `error` is `anki-refused`: why the Anki package was refused (Milestone 1019). */
  refusal: Type.Optional(strEnum(SAVESPHERE_IMPORT_ANKI_REFUSALS)),
}, { additionalProperties: false });
export type SaveSphereImportRun = Static<typeof SaveSphereImportRun>;

export const SaveSphereImportRunsResponse = Type.Object({ runs: Type.Array(SaveSphereImportRun) }, { additionalProperties: false });
export type SaveSphereImportRunsResponse = Static<typeof SaveSphereImportRunsResponse>;

export const SaveSphereImportRunParams = Type.Object({ id: Id });
export type SaveSphereImportRunParams = Static<typeof SaveSphereImportRunParams>;

export const SaveSphereImportSampleItem = Type.Object({
  ordinal: Count,
  sourceId: SourceId,
  type: strEnum(['note', 'bookmark', 'file'] as const),
  title: Type.String({ maxLength: 300 }),
  tags: Type.Array(Type.String({ maxLength: 200 }), { maxItems: 20 }),
  collectionPath: Type.Array(Type.String({ maxLength: 120 }), { maxItems: 20 }),
  bodyBytes: Count,
  attachments: Count,
  /** Whether it would be stored as a file because it is too large for a note (PD-204): decided from the source size here, finally at the commit. */
  tooLarge: Type.Boolean(),
  /** A PDF's page count and how many pages have no text layer (Milestone 917); present only for an item whose importer read them. */
  pages: Type.Optional(Type.Object({ total: Count, withoutText: Count }, { additionalProperties: false })),
}, { additionalProperties: false });
export type SaveSphereImportSampleItem = Static<typeof SaveSphereImportSampleItem>;

/**
 * What an Anki package would import (Milestone 1019): counts only, plus the deck names (the owner's own). `fsrs.fromLog` says the scheduling state of a card with history comes from replaying its imported review log;
 * every other card starts new. `legacy` summarises Anki's own schedule of the cards (state, suspended, buried), which is kept for the report only and never used for scheduling. Warnings are on `run.warnings`.
 */
export const SaveSphereImportAnkiPreview = Type.Object({
  format: strEnum(['legacy-1', 'legacy-2', 'latest'] as const),
  schema: Count,
  deckCount: Count,
  /** The decks that would be created (at most `SAVESPHERE_IMPORT_ANKI_DECKS_MAX`), by name, with their card counts. */
  decks: Type.Array(Type.Object({ name: Type.String({ maxLength: 600 }), cards: Count }, { additionalProperties: false }), { maxItems: 200 }),
  notes: Type.Object({ total: Count, basic: Count, reversed: Count, cloze: Count, other: Count }, { additionalProperties: false }),
  cards: Type.Object({ total: Count, basic: Count, reversed: Count, cloze: Count }, { additionalProperties: false }),
  media: Type.Object({ count: Count, bytes: Count }, { additionalProperties: false }),
  reviews: Type.Object({ total: Count, cardsWithHistory: Count }, { additionalProperties: false }),
  fsrs: Type.Object({ fromLog: Type.Boolean(), cardsFromLog: Count, cardsNew: Count }, { additionalProperties: false }),
  legacy: Type.Object({ cardsSeen: Count, newCards: Count, learning: Count, review: Count, relearning: Count, suspended: Count, buried: Count }, { additionalProperties: false }),
}, { additionalProperties: false });
export type SaveSphereImportAnkiPreview = Static<typeof SaveSphereImportAnkiPreview>;

export const SaveSphereImportRunPreview = Type.Object({
  run: SaveSphereImportRun,
  /** The first staged items, in archive order (at most 20). */
  sample: Type.Array(SaveSphereImportSampleItem, { maxItems: 20 }),
  /** What a commit would do with the staged items: items new to this Hub, items with a changed source (a new version) and items already imported unchanged. */
  plan: Type.Object({ create: Count, newVersion: Count, unchanged: Count }, { additionalProperties: false }),
  /** The staged items by type. */
  types: Type.Object({ notes: Count, bookmarks: Count, files: Count }, { additionalProperties: false }),
  digest: Type.String({ pattern: '^[0-9a-f]{64}$' }),
  /** Present for an Anki package (Milestone 1019). */
  anki: Type.Optional(SaveSphereImportAnkiPreview),
}, { additionalProperties: false });
export type SaveSphereImportRunPreview = Static<typeof SaveSphereImportRunPreview>;

export const SaveSphereImportReport = Type.Object({
  runId: Id,
  sourceKind: Kind,
  state: strEnum(SAVESPHERE_IMPORT_RUN_STATES),
  createdAt: Instant,
  finishedAt: NullableInstant,
  collectionId: NullableId,
  reportItemId: NullableId,
  counts: Type.Object({ staged: Count, created: Count, versioned: Count, unchanged: Count, skipped: Count, failed: Count, tooLarge: Count, attachments: Count }, { additionalProperties: false }),
  warnings: Type.Array(SaveSphereImportWarning),
  /** Items stored as a file ("too large for a note"), at most 100. */
  tooLarge: Type.Array(Type.Object({
    sourceId: SourceId,
    title: Type.String({ maxLength: 300 }),
    bytes: Count,
    reason: strEnum(SAVESPHERE_IMPORT_TOO_LARGE_REASONS),
  }, { additionalProperties: false }), { maxItems: 100 }),
  /** Items that could not be written, at most 100 (the source id and a closed reason). */
  failed: Type.Array(Type.Object({ sourceId: SourceId, reason: WarningCode }, { additionalProperties: false }), { maxItems: 100 }),
  /** Present for an Anki package (Milestone 1019): what the commit did with decks, cards and the review log. Counts only. */
  anki: Type.Optional(Type.Object({
    decks: Count, cardsCreated: Count, cardsExisting: Count, mediaAttached: Count, reviewsAppended: Count, reviewsDuplicate: Count, cardsReplayed: Count,
  }, { additionalProperties: false })),
}, { additionalProperties: false });
export type SaveSphereImportReport = Static<typeof SaveSphereImportReport>;

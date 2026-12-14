import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_PATH, HUB_SAVESPHERE_PATHS, SAVESPHERE_ID_PATTERN, SaveSphereCollection } from './savesphere-notes.schema.js';
import { SAVESPHERE_STRUCTURE_ID_PATTERN, SAVESPHERE_STRUCTURE_LIMITS, SaveSphereSavedSearch, SaveSphereViewQuery } from './savesphere-structure.schema.js';
import { SAVESPHERE_QUERY_CANDIDATE_SCAN_MAX } from './savesphere-views-routes.schema.js';

/**
 * The SaveSphere saved-search and smart-collection routes (32-SS5, Milestone 1013, PD-246): saved searches (a name plus a query, re-run on open), smart collections (a collection whose membership IS a saved
 * search, evaluated at read time and read-only as a membership list) and the two-step freeze of a smart collection into a normal one. The entity wire shape (`SaveSphereSavedSearch`) is in
 * `savesphere-structure.schema.ts` (Milestone 1006); the evaluation response is the views one (`SaveSphereQueryResult`, Milestone 1011).
 *
 * Credential, route by route: OWNER only (owner cookie plus CSRF in the browser, owner bearer on desktop). A device token is 403, an ingest token or anything else 401. A replica evaluates a saved search on its own
 * store with the same compiler and never calls these routes. The vault is never a source and never a member (PD-264).
 *
 * Saved searches
 * - `GET    /saved-searches`                    every live saved search in order (`includeDeleted=true` adds the trash). A search that backs a smart collection is listed too (`smartCollectionOf` names the collection).
 * - `GET    /saved-searches/:id`                one saved search.
 * - `POST   /saved-searches`                    create (`id` may be minted by the writer, so a replay is harmless); the query is validated against the live definitions (400 `invalid-query` with `issues`); at most 100 (409 `limit-exceeded`).  Audit `savesphere.saved-search-created`.
 * - `PATCH  /saved-searches/:id`                rename and/or change the query; a stale `basedOnRevision` merges field by field.  Audit `savesphere.saved-search-updated`.
 * - `DELETE /saved-searches/:id`                soft-delete; answers the search with `deletedAt` set. A search that is the membership of a smart collection is refused (409 `saved-search-in-use`).  Audit `savesphere.saved-search-deleted`.
 * - `POST   /saved-searches/reorder`            the order of the searches.  Audit `savesphere.saved-search-updated`.
 * - `POST   /saved-searches/:id/evaluate`       re-run the stored query, one page; the body carries the cursor, a page-size override and optionally the properties whose values to return. Read-only: no audit event.
 * - `POST   /saved-searches/:id/smart-collection`  makes a smart collection of the search: creates a NEW, empty collection (`name`, default the search name; `parentId`, default the root) and links the search to it
 *                                               (`smartCollectionOf`). 201 `{collection, savedSearch}`. A search already linked is 409 `saved-search-in-use`. Audit `savesphere.collection-created` and `savesphere.saved-search-updated`.
 *
 * Smart collections
 * - `GET    /collections/:id/members`           the members of a smart collection, evaluated now, one page (`cursor`, `pageSize`); at most 5,000 members in all (`truncated` says the cap, or the candidate-scan cap, was hit). A plain collection is 409 `not-smart-collection`. Read-only: no audit event.
 * - `POST   /collections/:id/freeze/preview`    step one of the freeze: changes and audits nothing; answers the member count, whether it is cut at 5,000 and a single-use 60-second confirm token bound to the session and to the digest of the exact plan.
 * - `POST   /collections/:id/freeze/confirm`    step two: re-plans, spends the token on every attempt, and only when the digest still matches converts the collection into a normal one holding those members, in ONE transaction and as
 *                                               ONE undoable revision (`revisionId`). A missing, expired, used or foreign token is 403 `confirmation-required`; a plan that moved since the preview is 409 `stale-plan`. Audit `savesphere.smart-collection-frozen` (ids and counts only).
 * - `POST   /collections/:id/freeze/undo`       puts the smart collection back: removes the frozen membership and restores the saved search. Refused (409 `stale-plan`) when the collection took other members since.  Audit `savesphere.collection-updated`.
 *
 * A smart collection is never a membership target: adding an item to one (a collection route, an item's `collectionIds`, a replica operation) is 409 `smart-collection-readonly`, and `collectionIds` of an item never lists one.
 * Audit events are the closed `savesphere.*` list of PD-263; a name, a filter value or a text query is never in an event.
 */

export const HUB_SAVESPHERE_SAVED_SEARCHES_PATH = `${HUB_SAVESPHERE_PATH}/saved-searches`;
export const HUB_SAVESPHERE_SAVED_SEARCHES_REORDER_PATH = `${HUB_SAVESPHERE_PATH}/saved-searches/reorder`;
export const saveSphereSavedSearchPath = (id: string): string => `${HUB_SAVESPHERE_SAVED_SEARCHES_PATH}/${encodeURIComponent(id)}`;
export const saveSphereSavedSearchEvaluatePath = (id: string): string => `${saveSphereSavedSearchPath(id)}/evaluate`;
export const saveSphereSavedSearchSmartCollectionPath = (id: string): string => `${saveSphereSavedSearchPath(id)}/smart-collection`;
const collectionPath = (id: string): string => `${HUB_SAVESPHERE_PATHS.collections}/${encodeURIComponent(id)}`;
export const saveSphereCollectionMembersPath = (id: string): string => `${collectionPath(id)}/members`;
export const saveSphereCollectionFreezePreviewPath = (id: string): string => `${collectionPath(id)}/freeze/preview`;
export const saveSphereCollectionFreezeConfirmPath = (id: string): string => `${collectionPath(id)}/freeze/confirm`;
export const saveSphereCollectionFreezeUndoPath = (id: string): string => `${collectionPath(id)}/freeze/undo`;

/** Saved searches one owner holds (PD-246). */
export const SAVESPHERE_SAVED_SEARCHES_MAX = 100;
/** Saved searches one reorder request names (100 searches, with room). */
export const SAVESPHERE_SAVED_SEARCHES_REORDER_MAX = 128;
/** The members a smart collection shows and the most one freeze materializes (PD-246). */
export const SAVESPHERE_SMART_COLLECTION_MEMBERS_MAX = SAVESPHERE_QUERY_CANDIDATE_SCAN_MAX;

/** The confirmation action of the freeze and its consequence class tags (the vocabulary of `@dude-devtools/domain` `ConsequenceClass`). */
export const SAVESPHERE_SMART_COLLECTION_FREEZE_ACTION = 'savesphere.smart-collection-freeze';
export const SAVESPHERE_SMART_COLLECTION_FREEZE_CONSEQUENCE_CLASS = ['database-write'] as const;

/** The refusals of these routes, as `reason` values of the standard error envelope (`invalid-query`, `limit-exceeded`, `stale-plan` and `confirmation-required` are shared). Every one is also in `SAVESPHERE_ERROR_REASONS`. */
export const SAVESPHERE_SEARCHES_ERROR_REASONS = ['smart-collection-readonly', 'not-smart-collection', 'saved-search-in-use'] as const;
export type SaveSphereSearchesErrorReason = (typeof SAVESPHERE_SEARCHES_ERROR_REASONS)[number];

const Limits = SAVESPHERE_STRUCTURE_LIMITS;
const StructureId = Type.String({ pattern: SAVESPHERE_STRUCTURE_ID_PATTERN });
const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN });
const NullableId = Type.Union([Id, Type.Null()]);
const Cursor = Type.String({ minLength: 1, maxLength: 2048 });
const PageSize = Type.Integer({ minimum: 1, maximum: Limits.viewPageSizeMax });
const Count = Type.Integer({ minimum: 0 });
const Bool = Type.Union([Type.Literal('true'), Type.Literal('false')]);

// ---- Saved searches ------------------------------------------------------------------------------------------------------------------------------

export const SaveSphereSavedSearchListQuery = Type.Object({ includeDeleted: Type.Optional(Bool) }, { additionalProperties: false });
export const SaveSphereSavedSearchesResponse = Type.Object({ savedSearches: Type.Array(SaveSphereSavedSearch) });
export type SaveSphereSavedSearchesResponse = Static<typeof SaveSphereSavedSearchesResponse>;

/** Creates a saved search (the writer may mint `id`). `query` is the stored form (`groupBy` is `<propertyId>` or `<propertyId>_<bucket>`); a saved search carries no source (it always searches everything). */
export const SaveSphereSavedSearchCreateRequest = Type.Object(
  { id: Type.Optional(StructureId), name: Type.String({ minLength: 1, maxLength: Limits.savedSearchNameMaxLength }), query: Type.Optional(SaveSphereViewQuery) },
  { additionalProperties: false },
);
export type SaveSphereSavedSearchCreateRequest = Static<typeof SaveSphereSavedSearchCreateRequest>;

/** The fields present change; the route refuses an empty request. `basedOnRevision`, when given and stale, merges field by field. */
export const SaveSphereSavedSearchUpdateRequest = Type.Object(
  { name: Type.Optional(Type.String({ minLength: 1, maxLength: Limits.savedSearchNameMaxLength })), query: Type.Optional(SaveSphereViewQuery), basedOnRevision: Type.Optional(Type.Integer({ minimum: 1 })) },
  { additionalProperties: false },
);
export type SaveSphereSavedSearchUpdateRequest = Static<typeof SaveSphereSavedSearchUpdateRequest>;

/** The requested IDs come first, in the order given; every other search keeps its place after them. A repeated or unknown ID refuses the whole request. */
export const SaveSphereSavedSearchReorderRequest = Type.Object({ orderedIds: Type.Array(StructureId, { maxItems: SAVESPHERE_SAVED_SEARCHES_REORDER_MAX }) }, { additionalProperties: false });
export type SaveSphereSavedSearchReorderRequest = Static<typeof SaveSphereSavedSearchReorderRequest>;

/** `POST /saved-searches/:id/evaluate`: the stored query, one page. `visibleProperties` names the properties whose values the rows carry (a saved search stores none). A `cursor` belongs to the query INCLUDING `visibleProperties`: send the same list with every page (a different one is 400 `invalid-query`, issue `cursor-mismatch`). */
export const SaveSphereSavedSearchEvaluateRequest = Type.Object(
  { cursor: Type.Optional(Type.Union([Cursor, Type.Null()])), pageSize: Type.Optional(PageSize), visibleProperties: Type.Optional(Type.Array(StructureId, { maxItems: Limits.viewVisiblePropertiesMax })) },
  { additionalProperties: false },
);
export type SaveSphereSavedSearchEvaluateRequest = Static<typeof SaveSphereSavedSearchEvaluateRequest>;

// ---- Smart collections ---------------------------------------------------------------------------------------------------------------------------

/** Makes a smart collection of a saved search: the new collection's name (default the search's) and parent (default the root). `id` lets a writer mint the collection's id, so a replay is harmless. */
export const SaveSphereSmartCollectionCreateRequest = Type.Object(
  { id: Type.Optional(Id), name: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })), parentId: Type.Optional(NullableId) },
  { additionalProperties: false },
);
export type SaveSphereSmartCollectionCreateRequest = Static<typeof SaveSphereSmartCollectionCreateRequest>;

export const SaveSphereSmartCollection = Type.Object({ collection: SaveSphereCollection, savedSearch: SaveSphereSavedSearch }, { additionalProperties: false });
export type SaveSphereSmartCollection = Static<typeof SaveSphereSmartCollection>;

/** `GET /collections/:id/members`: the answer is a `SaveSphereQueryResult` (rows, `nextCursor`, `plan`, `truncated`, ...), paged by these two parameters. */
export const SaveSphereSmartCollectionMembersQuery = Type.Object(
  { cursor: Type.Optional(Cursor), pageSize: Type.Optional(Type.String({ pattern: '^[0-9]{1,3}$' })) },
  { additionalProperties: false },
);
export type SaveSphereSmartCollectionMembersQuery = Static<typeof SaveSphereSmartCollectionMembersQuery>;

// ---- The freeze ----------------------------------------------------------------------------------------------------------------------------------

/** What the freeze would do, counted over the exact plan the token is bound to. `members` live items become stored members; a trashed item the query reached is not frozen (`skippedTrashed`). */
export const SaveSphereSmartCollectionFreezeSummary = Type.Object(
  {
    action: Type.String(),
    collectionId: Id,
    savedSearchId: StructureId,
    /** Items the freeze would add to the collection. */
    members: Count,
    skippedTrashed: Count,
    /** The membership was cut at 5,000 members (`limit`): freeze what is shown, or narrow the search. */
    truncated: Type.Boolean(),
    limit: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
);
export type SaveSphereSmartCollectionFreezeSummary = Static<typeof SaveSphereSmartCollectionFreezeSummary>;

export const SaveSphereSmartCollectionFreezePreview = Type.Object(
  { confirmToken: Type.String(), expiresAt: Type.String(), consequenceClass: Type.Array(Type.String()), summary: SaveSphereSmartCollectionFreezeSummary },
  { additionalProperties: false },
);
export type SaveSphereSmartCollectionFreezePreview = Static<typeof SaveSphereSmartCollectionFreezePreview>;

export const SaveSphereSmartCollectionFreezeRequest = Type.Object({ confirmToken: Type.String({ minLength: 1, maxLength: 256 }) }, { additionalProperties: false });
export type SaveSphereSmartCollectionFreezeRequest = Static<typeof SaveSphereSmartCollectionFreezeRequest>;

/** The frozen collection (now a normal one), how many members it holds, how many trashed items were skipped, and the revision to hand to the undo. */
export const SaveSphereSmartCollectionFreezeResponse = Type.Object(
  { collection: SaveSphereCollection, frozen: Count, skippedTrashed: Count, truncated: Type.Boolean(), revisionId: Type.String({ minLength: 1, maxLength: 64 }) },
  { additionalProperties: false },
);
export type SaveSphereSmartCollectionFreezeResponse = Static<typeof SaveSphereSmartCollectionFreezeResponse>;

export const SaveSphereSmartCollectionFreezeUndoRequest = Type.Object({ revisionId: Type.String({ minLength: 1, maxLength: 64 }) }, { additionalProperties: false });
export type SaveSphereSmartCollectionFreezeUndoRequest = Static<typeof SaveSphereSmartCollectionFreezeUndoRequest>;

/** The collection as a smart one again, and how many frozen members were removed (members the owner already removed are not counted). */
export const SaveSphereSmartCollectionFreezeUndoResponse = Type.Object({ collection: SaveSphereCollection, savedSearch: SaveSphereSavedSearch, removed: Count }, { additionalProperties: false });
export type SaveSphereSmartCollectionFreezeUndoResponse = Static<typeof SaveSphereSmartCollectionFreezeUndoResponse>;

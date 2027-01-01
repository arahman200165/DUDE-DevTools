import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_PATH, SAVESPHERE_ID_PATTERN, SaveSphereItem } from './savesphere-notes.schema.js';
import {
  SAVESPHERE_STRUCTURE_ID_PATTERN, SAVESPHERE_STRUCTURE_LIMITS, SAVESPHERE_VIEW_KINDS, SAVESPHERE_VIEW_SOURCE_KINDS, SaveSpherePropertyValue, SaveSphereView, SaveSphereViewQuery, SaveSphereViewSource,
} from './savesphere-structure.schema.js';

/**
 * The SaveSphere views routes (32-SS5, Milestone 1011, PD-246): saved view definitions, their evaluation, and ad hoc query evaluation over the portable query model of `@dude-devtools/savesphere`
 * (`query-model.ts`). The entity wire shapes (`SaveSphereView`) are in `savesphere-structure.schema.ts` (Milestone 1006); these are the request and response schemas of the routes that read and write them and
 * that run a query. Saved searches and smart collections arrive with Milestone 1013.
 *
 * Credential, route by route: OWNER only (owner cookie plus CSRF in the browser, owner bearer on desktop), like the structure routes. A device token is 403, an ingest token or anything else 401. A replica evaluates
 * a view on its own store with the same compiler and never calls these routes. The vault is never a source and is never returned (PD-264).
 *
 * - `GET    /views`                  every live view in order (`includeDeleted=true` adds the trash).
 * - `GET    /views/:id`              one view (the `SaveSphereView` itself, like the type routes).
 * - `POST   /views`                  create a view; the query is validated against the live definitions before it is stored (400 `invalid-query`); at most 200 views (409 `limit-exceeded`).  Audit `savesphere.view-created`.
 * - `PATCH  /views/:id`              rename, change kind, source, query, visible properties, page size; `basedOnRevision`, when stale, merges field by field.  Audit `savesphere.view-updated`.
 * - `DELETE /views/:id`              soft-delete; answers the view with `deletedAt` set.  Audit `savesphere.view-deleted`.
 * - `POST   /views/reorder`          the order of the views.  Audit `savesphere.view-updated`.
 * - `POST   /views/:id/evaluate`     run the stored query; the body carries only the cursor and a page-size override. Read-only: no audit event.
 * - `POST   /query/evaluate`         run an ad hoc query (the saved-search source expands server side). Read-only: no audit event, nothing stored.
 *
 * Evaluation answers one page: `rows` (the item, the stored values of the visible properties, the computed values of the visible computed properties or their typed error), the group buckets of the page, the opaque
 * `nextCursor`, the `plan` that ran (`sql`: one statement; `candidate-scan`: SQL candidates then the formula engine over them, capped at 5,000 candidates, `truncated` says the cap was hit) and `volatile` (the result
 * depends on the clock or on a `now()`/`today()` property: never cache it). A query that does not validate is 400 `invalid-query` with the closed `issues` (code and path). Audit events are the closed `savesphere.*`
 * list of PD-263; a name, a filter value or a text query is never in an event.
 */

export const HUB_SAVESPHERE_VIEWS_PATH = `${HUB_SAVESPHERE_PATH}/views`;
export const HUB_SAVESPHERE_VIEWS_REORDER_PATH = `${HUB_SAVESPHERE_PATH}/views/reorder`;
export const HUB_SAVESPHERE_QUERY_EVALUATE_PATH = `${HUB_SAVESPHERE_PATH}/query/evaluate`;
export const saveSphereViewPath = (id: string): string => `${HUB_SAVESPHERE_VIEWS_PATH}/${encodeURIComponent(id)}`;
export const saveSphereViewEvaluatePath = (id: string): string => `${saveSphereViewPath(id)}/evaluate`;

/** Views one reorder request names (200 views, with room). */
export const SAVESPHERE_VIEWS_REORDER_MAX = 256;
/** The candidate set of a computed filter or sort that is not materialized (PD-246); also the members a smart collection shows. */
export const SAVESPHERE_QUERY_CANDIDATE_SCAN_MAX = 5000;

/** The refusals of these routes, as `reason` values of the standard error envelope. Every one is also in `SAVESPHERE_ERROR_REASONS`; the closed query codes below are in `issues`. */
export const SAVESPHERE_VIEWS_ERROR_REASONS = ['invalid-query'] as const;
export type SaveSphereViewsErrorReason = (typeof SAVESPHERE_VIEWS_ERROR_REASONS)[number];

/** The closed codes of `issues` (`QUERY_ERROR_CODES` of `@dude-devtools/savesphere`). */
export const SAVESPHERE_QUERY_ISSUE_CODES = [
  'invalid-shape', 'unknown-key', 'invalid-source', 'invalid-text', 'text-too-long', 'too-many-groups', 'too-many-conditions', 'invalid-group', 'invalid-condition', 'unknown-field',
  'invalid-property-id', 'unknown-property', 'computed-unresolved', 'invalid-operator', 'invalid-value', 'invalid-date', 'invalid-number', 'too-many-values', 'invalid-id', 'invalid-tag', 'too-many-sorts', 'invalid-sort',
  'unsortable-property', 'relevance-without-text', 'invalid-group-by', 'ungroupable-property', 'invalid-visible-properties', 'invalid-page-size', 'invalid-cursor', 'cursor-mismatch', 'unexpanded-source',
] as const;
export const SAVESPHERE_QUERY_PLANS = ['sql', 'candidate-scan'] as const;
export const SAVESPHERE_QUERY_PROPERTY_OPERATORS = [
  'contains', 'equals', 'not-equals', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'is', 'is-not', 'any-of', 'has', 'has-any', 'has-all', 'before', 'after', 'on', 'relative', 'empty', 'not-empty',
] as const;
export const SAVESPHERE_QUERY_RELATIVE_DATES = ['today', 'this-week', 'this-month', 'next-days', 'past-days'] as const;
export const SAVESPHERE_QUERY_DATE_OPERATORS = ['before', 'after', 'on', 'between', 'relative', 'empty', 'not-empty'] as const;
export const SAVESPHERE_QUERY_DATE_BUCKETS = ['day', 'week', 'month', 'year'] as const;
export const SAVESPHERE_QUERY_ITEM_FLAGS = ['pinned', 'archived', 'trashed', 'needs-review'] as const;
export const SAVESPHERE_QUERY_INBOX_STATES = ['in-inbox', 'snoozed', 'not-in-inbox'] as const;
export const SAVESPHERE_QUERY_LIMITS = {
  conditionsPerGroupMax: 20,
  valuesPerConditionMax: 50,
  textMaxLength: 256,
  operandTextMaxLength: 200,
  relativeDaysMax: 3650,
} as const;

const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });
const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN });
const StructureId = Type.String({ pattern: SAVESPHERE_STRUCTURE_ID_PATTERN });
const Instant = Type.String({ minLength: 1, maxLength: 40 });
const Bool = Type.Union([Type.Literal('true'), Type.Literal('false')]);
const Limits = SAVESPHERE_STRUCTURE_LIMITS;
const QL = SAVESPHERE_QUERY_LIMITS;
const Values = Type.Array(Type.String({ minLength: 1, maxLength: 64 }), { minItems: 1, maxItems: QL.valuesPerConditionMax });
const Cursor = Type.String({ minLength: 1, maxLength: 2048 });
const PageSize = Type.Integer({ minimum: 1, maximum: Limits.viewPageSizeMax });

// ---- The query (the input of `validateQuery`) -----------------------------------------------------------------------------------------------------

const Relative = { relative: Type.Optional(strEnum(SAVESPHERE_QUERY_RELATIVE_DATES)), days: Type.Optional(Type.Integer({ minimum: 1, maximum: QL.relativeDaysMax })) };

/** One condition, by `field`. Which operand fields an operator takes is checked by the validator (`validateQuery`), which refuses any other with a typed issue; the schema bounds the shapes. */
export const SaveSphereQueryCondition = Type.Union([
  Type.Object({
    field: Type.Literal('property'),
    propertyId: StructureId,
    op: strEnum(SAVESPHERE_QUERY_PROPERTY_OPERATORS),
    value: Type.Optional(Type.Union([Type.String({ maxLength: QL.operandTextMaxLength }), Type.Number(), Type.Boolean()])),
    values: Type.Optional(Values),
    from: Type.Optional(Type.Union([Type.String({ maxLength: 40 }), Type.Number()])),
    to: Type.Optional(Type.Union([Type.String({ maxLength: 40 }), Type.Number()])),
    ...Relative,
  }, { additionalProperties: false }),
  Type.Object({ field: Type.Literal('tags'), op: strEnum(['has', 'has-any', 'has-all', 'empty'] as const), value: Type.Optional(Type.String({ maxLength: 200 })), values: Type.Optional(Values) }, { additionalProperties: false }),
  Type.Object({ field: Type.Literal('collections'), op: strEnum(['in', 'in-descendants', 'empty'] as const), values: Type.Optional(Values) }, { additionalProperties: false }),
  Type.Object({
    field: Type.Literal('date'),
    dateField: strEnum(['created', 'updated', 'trashed'] as const),
    op: strEnum(SAVESPHERE_QUERY_DATE_OPERATORS),
    value: Type.Optional(Type.String({ maxLength: 40 })),
    from: Type.Optional(Type.String({ maxLength: 40 })),
    to: Type.Optional(Type.String({ maxLength: 40 })),
    ...Relative,
  }, { additionalProperties: false }),
  Type.Object({ field: Type.Literal('type'), op: strEnum(['kind-is', 'type-is'] as const), values: Values }, { additionalProperties: false }),
  Type.Object({ field: Type.Literal('links'), op: strEnum(['links-to', 'linked-from', 'has-backlink', 'no-backlink'] as const), value: Type.Optional(Id) }, { additionalProperties: false }),
  Type.Object({ field: Type.Literal('inbox'), state: strEnum(SAVESPHERE_QUERY_INBOX_STATES) }, { additionalProperties: false }),
  Type.Object({ field: Type.Literal('flag'), flag: strEnum(SAVESPHERE_QUERY_ITEM_FLAGS), value: Type.Boolean() }, { additionalProperties: false }),
]);
export type SaveSphereQueryCondition = Static<typeof SaveSphereQueryCondition>;

export const SaveSphereQueryFilterGroup = Type.Object(
  { mode: Type.Optional(strEnum(['and', 'or'] as const)), conditions: Type.Optional(Type.Array(SaveSphereQueryCondition, { maxItems: QL.conditionsPerGroupMax })) },
  { additionalProperties: false },
);

export const SaveSphereQuerySort = Type.Object(
  { by: strEnum(['property', 'title', 'created', 'updated', 'relevance'] as const), propertyId: Type.Optional(StructureId), dir: Type.Optional(strEnum(['asc', 'desc'] as const)) },
  { additionalProperties: false },
);

export const SaveSphereQueryGroup = Type.Object({ propertyId: StructureId, bucket: Type.Optional(strEnum(SAVESPHERE_QUERY_DATE_BUCKETS)) }, { additionalProperties: false });

/** An ad hoc query. Every field is optional: the Hub fills the defaults (all items, no text, 50 per page). */
export const SaveSphereQueryRequest = Type.Object(
  {
    source: Type.Optional(Type.Object({ kind: strEnum(SAVESPHERE_VIEW_SOURCE_KINDS), id: Type.Optional(StructureId) }, { additionalProperties: false })),
    text: Type.Optional(Type.String({ maxLength: QL.textMaxLength })),
    filters: Type.Optional(Type.Array(SaveSphereQueryFilterGroup, { maxItems: Limits.viewFilterGroupsMax })),
    sorts: Type.Optional(Type.Array(SaveSphereQuerySort, { maxItems: Limits.viewSortsMax })),
    group: Type.Optional(Type.Union([SaveSphereQueryGroup, Type.Null()])),
    visibleProperties: Type.Optional(Type.Array(StructureId, { maxItems: Limits.viewVisiblePropertiesMax })),
    pageSize: Type.Optional(PageSize),
    cursor: Type.Optional(Type.Union([Cursor, Type.Null()])),
    /** The IANA zone instants are compared in (Milestone 1095). Absent: the UTC day. */
    timeZone: Type.Optional(Type.String({ maxLength: 64 })),
  },
  { additionalProperties: false },
);
export type SaveSphereQueryRequest = Static<typeof SaveSphereQueryRequest>;

// ---- Views ---------------------------------------------------------------------------------------------------------------------------------------

export const SaveSphereViewListQuery = Type.Object({ includeDeleted: Type.Optional(Bool) }, { additionalProperties: false });
export const SaveSphereViewsResponse = Type.Object({ views: Type.Array(SaveSphereView) });
export type SaveSphereViewsResponse = Static<typeof SaveSphereViewsResponse>;

/** Creates a view (the writer may mint `id`, so a replay is harmless). `query` is the stored form (`groupBy` is `<propertyId>` or `<propertyId>_<bucket>` for a date property); it is validated against the live definitions. */
export const SaveSphereViewCreateRequest = Type.Object(
  {
    id: Type.Optional(StructureId),
    name: Type.String({ minLength: 1, maxLength: Limits.viewNameMaxLength }),
    kind: strEnum(SAVESPHERE_VIEW_KINDS),
    source: Type.Optional(SaveSphereViewSource),
    query: Type.Optional(SaveSphereViewQuery),
    visibleProperties: Type.Optional(Type.Array(StructureId, { maxItems: Limits.viewVisiblePropertiesMax })),
    pageSize: Type.Optional(PageSize),
  },
  { additionalProperties: false },
);
export type SaveSphereViewCreateRequest = Static<typeof SaveSphereViewCreateRequest>;

/** The fields present change; the route refuses an empty request. `basedOnRevision`, when given and stale, merges field by field (a different field of the same view never conflicts). */
export const SaveSphereViewUpdateRequest = Type.Object(
  {
    name: Type.Optional(Type.String({ minLength: 1, maxLength: Limits.viewNameMaxLength })),
    kind: Type.Optional(strEnum(SAVESPHERE_VIEW_KINDS)),
    source: Type.Optional(SaveSphereViewSource),
    query: Type.Optional(SaveSphereViewQuery),
    visibleProperties: Type.Optional(Type.Array(StructureId, { maxItems: Limits.viewVisiblePropertiesMax })),
    pageSize: Type.Optional(PageSize),
    basedOnRevision: Type.Optional(Type.Integer({ minimum: 1 })),
  },
  { additionalProperties: false },
);
export type SaveSphereViewUpdateRequest = Static<typeof SaveSphereViewUpdateRequest>;

/** The requested IDs come first, in the order given; every other view keeps its place after them. A repeated or unknown ID refuses the whole request. */
export const SaveSphereViewReorderRequest = Type.Object({ orderedIds: Type.Array(StructureId, { maxItems: SAVESPHERE_VIEWS_REORDER_MAX }) }, { additionalProperties: false });
export type SaveSphereViewReorderRequest = Static<typeof SaveSphereViewReorderRequest>;

// ---- Evaluation ----------------------------------------------------------------------------------------------------------------------------------

/** `POST /views/:id/evaluate`: the stored query, one page. `pageSize` overrides the view's; `cursor` is the `nextCursor` of the previous page of THIS view. */
export const SaveSphereViewEvaluateRequest = Type.Object({ cursor: Type.Optional(Type.Union([Cursor, Type.Null()])), pageSize: Type.Optional(PageSize) }, { additionalProperties: false });
export type SaveSphereViewEvaluateRequest = Static<typeof SaveSphereViewEvaluateRequest>;

const ComputedScalar = Type.Union([Type.Null(), Type.Number(), Type.String({ maxLength: 65_536 }), Type.Boolean()]);
/** A computed property of one row: its value, or the typed error the formula engine reported (a limit, a type mismatch, a broken reference); never a stale value. */
export const SaveSphereQueryComputedValue = Type.Union([
  Type.Object({ ok: Type.Literal(true), value: Type.Union([ComputedScalar, Type.Array(ComputedScalar, { maxItems: 1000 })]) }, { additionalProperties: false }),
  Type.Object({ ok: Type.Literal(false), code: Type.String({ maxLength: 64 }), message: Type.Optional(Type.String({ maxLength: 500 })) }, { additionalProperties: false }),
]);
export type SaveSphereQueryComputedValue = Static<typeof SaveSphereQueryComputedValue>;

/** `GET /items/:id/computed` (32-SS6, Milestone 1097; owner only): every formula and rollup of the item's type, worked out on the Hub, so a rollup past a page's read budget still has a value. */
export const SaveSphereItemComputedResponse = Type.Object({ computed: Type.Record(StructureId, SaveSphereQueryComputedValue) }, { additionalProperties: false });
export type SaveSphereItemComputedResponse = Static<typeof SaveSphereItemComputedResponse>;

export const SaveSphereQueryRow = Type.Object(
  {
    item: SaveSphereItem,
    /** The stored values of the visible stored properties the item has, by property ID. */
    values: Type.Record(StructureId, SaveSpherePropertyValue),
    /** The computed values of the visible formula and rollup properties, by property ID. */
    computed: Type.Record(StructureId, SaveSphereQueryComputedValue),
  },
  { additionalProperties: false },
);
export type SaveSphereQueryRow = Static<typeof SaveSphereQueryRow>;

/** A run of the page that shares a group key (a select option ID, `true` or `false`, a date bucket, the first related item ID); `key` is null for the items with no value. Contiguous and in group order. */
export const SaveSphereQueryGroupBucket = Type.Object({ key: Type.Union([Type.String({ maxLength: 64 }), Type.Null()]), itemIds: Type.Array(Id, { maxItems: Limits.viewPageSizeMax }) }, { additionalProperties: false });
export type SaveSphereQueryGroupBucket = Static<typeof SaveSphereQueryGroupBucket>;

export const SaveSphereQueryResult = Type.Object(
  {
    rows: Type.Array(SaveSphereQueryRow, { maxItems: Limits.viewPageSizeMax }),
    /** Empty unless the query groups. */
    groups: Type.Array(SaveSphereQueryGroupBucket, { maxItems: Limits.viewPageSizeMax }),
    nextCursor: Type.Union([Cursor, Type.Null()]),
    plan: strEnum(SAVESPHERE_QUERY_PLANS),
    /** The result depends on the clock or on a volatile computed property: do not cache it. */
    volatile: Type.Boolean(),
    /** A candidate scan hit its 5,000-candidate cap: the answer covers the first candidates only. Always false for `sql`. */
    truncated: Type.Boolean(),
    /** The identity of the query's result set and order (the canonical query without cursor and page size, hashed). */
    queryHash: Type.String({ pattern: '^[0-9a-f]{16}$' }),
    /** The ISO-8601 instant the relative dates and inbox states were resolved against. */
    evaluatedAt: Instant,
  },
  { additionalProperties: false },
);
export type SaveSphereQueryResult = Static<typeof SaveSphereQueryResult>;

/** The 400 `invalid-query` body: the standard envelope plus every problem found, with its closed code and path. */
export const SaveSphereQueryIssue = Type.Object(
  { code: strEnum(SAVESPHERE_QUERY_ISSUE_CODES), path: Type.String({ maxLength: 200 }), message: Type.String({ maxLength: 300 }) },
  { additionalProperties: false },
);
export type SaveSphereQueryIssue = Static<typeof SaveSphereQueryIssue>;
export const SaveSphereQueryIssues = Type.Array(SaveSphereQueryIssue, { minItems: 1, maxItems: 50 });
export const SaveSphereInvalidQueryBody = Type.Object(
  {
    error: Type.Object({ code: Type.String(), message: Type.String(), reason: Type.Literal('invalid-query') }),
    issues: SaveSphereQueryIssues,
  },
  { additionalProperties: false },
);
export type SaveSphereInvalidQueryBody = Static<typeof SaveSphereInvalidQueryBody>;

import Type, { type Static } from 'typebox';

/**
 * The SaveSphere structure entities (32-SS5, Milestone 1006, PD-243 to PD-246, PD-263): owner-defined item types, property definitions, one stored property value, views and saved searches, as they travel in the
 * replica entity answers and the export. Milestone 1006 defines the entity shapes only; the routes (`/types`, `/properties`, `/views`, `/saved-searches`, item property writes) and their request and response schemas are
 * Milestone 1007's.
 *
 * Every closed set and bound below is pinned to `@dude-devtools/savesphere` (and to the `@dude-devtools/persistence` codecs) by `apps/hub/src/savesphere/structure-contract-parity.spec.ts`, because this package does
 * not depend on either.
 */

const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });
const Instant = Type.String({ minLength: 1, maxLength: 40 });
const NullableInstant = Type.Union([Instant, Type.Null()]);

/** A structure ID: a UUIDv7-shaped writer-minted ID, or a seeded `builtin:` ID (`builtin:task`, `builtin:task:status`). */
export const SAVESPHERE_STRUCTURE_ID_PATTERN = '^(builtin:[a-z0-9_:-]{1,56}|[A-Za-z0-9_-]{1,64})$';
const StructureId = Type.String({ pattern: SAVESPHERE_STRUCTURE_ID_PATTERN });
const NullableStructureId = Type.Union([StructureId, Type.Null()]);

/** The closed sets, in the order of the portable package. */
export const SAVESPHERE_ITEM_BASE_KINDS = ['note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event'] as const;
export type SaveSphereItemBaseKind = (typeof SAVESPHERE_ITEM_BASE_KINDS)[number];
export const SAVESPHERE_PROPERTY_KINDS = ['text', 'number', 'checkbox', 'date', 'select', 'multi-select', 'url', 'relation'] as const;
export const SAVESPHERE_COMPUTED_PROPERTY_KINDS = ['formula', 'rollup'] as const;
export const SAVESPHERE_PROPERTY_DEF_KINDS = [...SAVESPHERE_PROPERTY_KINDS, ...SAVESPHERE_COMPUTED_PROPERTY_KINDS] as const;
export type SaveSpherePropertyDefKind = (typeof SAVESPHERE_PROPERTY_DEF_KINDS)[number];
export const SAVESPHERE_VIEW_KINDS = ['list', 'table', 'board', 'calendar', 'gallery'] as const;
export const SAVESPHERE_VIEW_SOURCE_KINDS = ['all', 'type', 'notebook', 'collection', 'saved-search'] as const;
export const SAVESPHERE_ROLLUP_AGGREGATES = ['count', 'sum', 'min', 'max', 'average', 'percent-checked', 'earliest', 'latest', 'unique'] as const;
export const SAVESPHERE_DATE_TIME_ZONE_RULES = ['owner', 'utc', 'floating'] as const;

/** Bounds (`@dude-devtools/savesphere` `limits.ts`). */
export const SAVESPHERE_STRUCTURE_LIMITS = {
  itemTypeNameMaxLength: 80,
  propertyNameMaxLength: 80,
  viewNameMaxLength: 120,
  savedSearchNameMaxLength: 120,
  itemTypeTemplateMaxLength: 20_000,
  propertyTextMaxLength: 10_000,
  relationsPerPropertyMax: 100,
  selectOptionsMax: 100,
  formulaSourceMaxLength: 1000,
  viewPageSizeMax: 200,
  viewFilterGroupsMax: 10,
  viewSortsMax: 5,
  viewVisiblePropertiesMax: 64,
} as const;

/** The version fields every structure definition carries (the `collections` pattern). A soft delete sets `deletedAt`; a conflict copy sets `conflictOf` and `needsReview` (PD-159). */
const VersionFields = {
  revision: Type.Integer({ minimum: 1 }),
  createdAt: Instant,
  updatedAt: Instant,
  deletedAt: NullableInstant,
  needsReview: Type.Boolean(),
  conflictOf: NullableStructureId,
};

// ---- Types (PD-243) -------------------------------------------------------------------------------------------------------------------------------

export const SaveSphereItemTypeDef = Type.Object(
  {
    id: StructureId,
    name: Type.String({ minLength: 1, maxLength: SAVESPHERE_STRUCTURE_LIMITS.itemTypeNameMaxLength }),
    /** An opaque short icon name from the existing icon set. */
    icon: Type.String({ maxLength: 64 }),
    /** `note` for an owner type; the type's own kind for a seeded built-in. */
    baseKind: strEnum(SAVESPHERE_ITEM_BASE_KINDS),
    bodyTemplate: Type.Union([Type.String({ maxLength: SAVESPHERE_STRUCTURE_LIMITS.itemTypeTemplateMaxLength }), Type.Null()]),
    defaultNotebookId: NullableStructureId,
    builtin: Type.Boolean(),
    position: Type.Integer(),
    ...VersionFields,
  },
  { additionalProperties: false },
);
export type SaveSphereItemTypeDef = Static<typeof SaveSphereItemTypeDef>;

// ---- Property definitions (PD-244, PD-245) --------------------------------------------------------------------------------------------------------

export const SaveSphereSelectOption = Type.Object(
  {
    id: Type.String({ pattern: '^[A-Za-z0-9_-]{1,32}$' }),
    name: Type.String({ minLength: 1, maxLength: 80 }),
    color: Type.Union([Type.String({ pattern: '^[a-z][a-z0-9-]{0,31}$' }), Type.Null()]),
  },
  { additionalProperties: false },
);
export type SaveSphereSelectOption = Static<typeof SaveSphereSelectOption>;

/**
 * A definition's `config`, one closed shape per kind: `{}` for text, number, checkbox and url; `{ options }` for select and multi-select; `{ includeTime, timeZone }` for date; `{ targetTypeId }` for relation;
 * `{ source }` for formula; `{ relationPropertyId, targetPropertyId, aggregate, reverse? }` for rollup (`reverse`: the items that link here through another type's relation). Which shape belongs to which `kind` is checked by the portable `sanitizePropertyConfig` (a oneOf here would not
 * say which); the schema bounds the union so nothing else can ride in `config`.
 */
export const SaveSpherePropertyConfig = Type.Union([
  Type.Object({}, { additionalProperties: false }),
  Type.Object({ options: Type.Array(SaveSphereSelectOption, { maxItems: SAVESPHERE_STRUCTURE_LIMITS.selectOptionsMax }) }, { additionalProperties: false }),
  Type.Object({ includeTime: Type.Boolean(), timeZone: strEnum(SAVESPHERE_DATE_TIME_ZONE_RULES) }, { additionalProperties: false }),
  Type.Object({ targetTypeId: NullableStructureId }, { additionalProperties: false }),
  Type.Object({ source: Type.String({ maxLength: SAVESPHERE_STRUCTURE_LIMITS.formulaSourceMaxLength }) }, { additionalProperties: false }),
  Type.Object({ relationPropertyId: StructureId, targetPropertyId: NullableStructureId, aggregate: strEnum(SAVESPHERE_ROLLUP_AGGREGATES), reverse: Type.Optional(Type.Boolean()) }, { additionalProperties: false }),
]);
export type SaveSpherePropertyConfig = Static<typeof SaveSpherePropertyConfig>;

export const SaveSpherePropertyDef = Type.Object(
  {
    id: StructureId,
    typeId: StructureId,
    name: Type.String({ minLength: 1, maxLength: SAVESPHERE_STRUCTURE_LIMITS.propertyNameMaxLength }),
    kind: strEnum(SAVESPHERE_PROPERTY_DEF_KINDS),
    config: SaveSpherePropertyConfig,
    builtin: Type.Boolean(),
    position: Type.Integer(),
    ...VersionFields,
  },
  { additionalProperties: false },
);
export type SaveSpherePropertyDef = Static<typeof SaveSpherePropertyDef>;

// ---- Stored values (PD-244) -----------------------------------------------------------------------------------------------------------------------

/**
 * One value: `text` and `url` a string (at most 10,000 characters), `number` a finite number, `checkbox` a boolean, `date` an ISO date or UTC instant, `select` one option ID, `multi-select` option IDs,
 * `relation` item IDs (at most 100). Which JavaScript shape belongs to which kind is the portable `validatePropertyValueShape`.
 */
export const SaveSpherePropertyValue = Type.Union([
  Type.String({ minLength: 1, maxLength: SAVESPHERE_STRUCTURE_LIMITS.propertyTextMaxLength }),
  Type.Number(),
  Type.Boolean(),
  Type.Array(Type.String({ minLength: 1, maxLength: 64 }), { minItems: 1, maxItems: SAVESPHERE_STRUCTURE_LIMITS.relationsPerPropertyMax }),
]);
export type SaveSpherePropertyValue = Static<typeof SaveSpherePropertyValue>;

/** One stored value with its `merge3` base and its own revision. A cleared value has no row (a `delete` feed row with a tombstone), so `value` is never null. The change-feed ID is `<itemId>:<propertyId>`. */
export const SaveSphereItemProperty = Type.Object(
  {
    itemId: Type.String({ pattern: '^[A-Za-z0-9_-]{1,64}$' }),
    propertyId: StructureId,
    value: SaveSpherePropertyValue,
    base: Type.Union([SaveSpherePropertyValue, Type.Null()]),
    revision: Type.Integer({ minimum: 1 }),
    updatedAt: Instant,
  },
  { additionalProperties: false },
);
export type SaveSphereItemProperty = Static<typeof SaveSphereItemProperty>;

// ---- Views and saved searches (PD-246) ------------------------------------------------------------------------------------------------------------

export const SaveSphereViewSource = Type.Object({ kind: strEnum(SAVESPHERE_VIEW_SOURCE_KINDS), id: Type.Optional(StructureId) }, { additionalProperties: false });
export type SaveSphereViewSource = Static<typeof SaveSphereViewSource>;

/** Filters, sorts and grouping stay opaque JSON objects until the portable query model of Milestone 1011 narrows them; at most 10 filter groups and 5 sorts (PD-246). */
export const SaveSphereViewQuery = Type.Object(
  {
    text: Type.Optional(Type.String({ maxLength: 1000 })),
    filters: Type.Optional(Type.Array(Type.Record(Type.String(), Type.Unknown()), { maxItems: SAVESPHERE_STRUCTURE_LIMITS.viewFilterGroupsMax })),
    sorts: Type.Optional(Type.Array(Type.Record(Type.String(), Type.Unknown()), { maxItems: SAVESPHERE_STRUCTURE_LIMITS.viewSortsMax })),
    groupBy: Type.Optional(Type.Union([StructureId, Type.Null()])),
  },
  { additionalProperties: false },
);
export type SaveSphereViewQuery = Static<typeof SaveSphereViewQuery>;

export const SaveSphereView = Type.Object(
  {
    id: StructureId,
    name: Type.String({ minLength: 1, maxLength: SAVESPHERE_STRUCTURE_LIMITS.viewNameMaxLength }),
    kind: strEnum(SAVESPHERE_VIEW_KINDS),
    source: SaveSphereViewSource,
    query: SaveSphereViewQuery,
    /** Property definition IDs, in display order. */
    visibleProperties: Type.Array(StructureId, { maxItems: SAVESPHERE_STRUCTURE_LIMITS.viewVisiblePropertiesMax }),
    pageSize: Type.Integer({ minimum: 1, maximum: SAVESPHERE_STRUCTURE_LIMITS.viewPageSizeMax }),
    position: Type.Integer(),
    ...VersionFields,
  },
  { additionalProperties: false },
);
export type SaveSphereView = Static<typeof SaveSphereView>;

export const SaveSphereSavedSearch = Type.Object(
  {
    id: StructureId,
    name: Type.String({ minLength: 1, maxLength: SAVESPHERE_STRUCTURE_LIMITS.savedSearchNameMaxLength }),
    query: SaveSphereViewQuery,
    /** The collection this search is the membership of (a smart collection); null for a plain saved search. */
    smartCollectionOf: NullableStructureId,
    position: Type.Integer(),
    ...VersionFields,
  },
  { additionalProperties: false },
);
export type SaveSphereSavedSearch = Static<typeof SaveSphereSavedSearch>;

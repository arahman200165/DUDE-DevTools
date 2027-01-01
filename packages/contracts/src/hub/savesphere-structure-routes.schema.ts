import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_PATH, saveSphereItemPath, SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';
import {
  SAVESPHERE_PROPERTY_DEF_KINDS, SAVESPHERE_STRUCTURE_ID_PATTERN, SAVESPHERE_STRUCTURE_LIMITS, SaveSphereItemTypeDef, SaveSpherePropertyConfig, SaveSpherePropertyDef, SaveSpherePropertyValue,
} from './savesphere-structure.schema.js';

/**
 * The SaveSphere structure routes (32-SS5, Milestone 1007, PD-243, PD-244, PD-263): owner-defined item types, property definitions, the kind-change migration, the move of items between types, and one
 * item's property values. The entity wire shapes are in `savesphere-structure.schema.ts` (Milestone 1006); these are the request and response schemas of the routes that read and write them. Views, saved searches
 * and smart collections arrive with Milestones 1011 to 1013.
 *
 * Credential, route by route: OWNER only (owner cookie plus CSRF in the browser, owner bearer on desktop). A device token is 403, an ingest token or anything else 401. A replica pushes property values through its
 * own operation outbox (a later milestone), never through these routes. The vault carries no types and no properties (PD-264): an item route answers a vault item with reason `vault-type`.
 *
 * - `GET    /types`                          every type row (built-in and owner), each with its live item and property counts.
 * - `GET    /types/:id`                      one type with its property definitions.
 * - `POST   /types`                          create an owner type (base kind `note`).  Audit `savesphere.type-created`.
 * - `PATCH  /types/:id`                      rename, icon, body template, default notebook (a built-in may be edited too; the base kind never changes).  Audit `savesphere.type-updated`.
 * - `DELETE /types/:id`                      soft-delete an owner type. A built-in is refused (`builtin-protected`); a type that still has items is refused (`type-has-items`).  Audit `savesphere.type-deleted`.
 * - `POST   /types/reorder`                  the order of the type rows.  Audit `savesphere.type-updated`.
 * - `POST   /types/:id/move-items/preview`   two-step, step one: writes nothing; what moving the items of this type to another would do; single-use, 60-second token.
 * - `POST   /types/:id/move-items`           step two: the same selection plus the token. One undoable bulk revision (PD-243).  Audit `savesphere.item-updated` (counts only).
 * - `GET    /properties?typeId`              the definitions of one type, in order.
 * - `POST   /properties`                     define a property (the ten kinds; a formula or rollup is checked by the formula engine, a cycle refused).  Audit `savesphere.property-defined`.
 * - `PATCH  /properties/:id`                 rename or reconfigure; a different `kind` is refused with `kind-change-requires-preview`.  Audit `savesphere.property-changed`.
 * - `DELETE /properties/:id`                 soft-delete (built-in refused); dependent formulas and rollups are marked broken, never coerced.  Audit `savesphere.property-changed`.
 * - `POST   /properties/reorder`             the order of one type's properties.  Audit `savesphere.property-changed`.
 * - `POST   /properties/:id/kind-change/preview`   two-step, step one: counts, samples and a single-use, 60-second token; writes nothing.
 * - `POST   /properties/:id/kind-change`     step two: converts the values and changes the definition in one transaction.  Audit `savesphere.property-changed`.
 * - `POST   /properties/:id/bulk-set/preview` what setting one value on a selection would change (reads only; the writes are the per-item PATCH below).
 * - `GET    /items/:id/properties`           the item's stored values and the read-only `source_meta` block.
 * - `PATCH  /items/:id/properties`           set or clear several values at `basedOnRevision` each; answers the merged result and any conflict.  Audit `savesphere.item-updated` (ids and counts only).
 * - `PUT    /items/:id/properties/:propertyId`   set or clear one value (the same merge); `value: null` clears.
 *
 * Audit events are the closed `savesphere.*` list of PD-263; a title, a value, a name or a template is never in an event.
 */

export const HUB_SAVESPHERE_TYPES_PATH = `${HUB_SAVESPHERE_PATH}/types`;
export const HUB_SAVESPHERE_TYPES_REORDER_PATH = `${HUB_SAVESPHERE_PATH}/types/reorder`;
export const HUB_SAVESPHERE_PROPERTIES_PATH = `${HUB_SAVESPHERE_PATH}/properties`;
export const HUB_SAVESPHERE_PROPERTIES_REORDER_PATH = `${HUB_SAVESPHERE_PATH}/properties/reorder`;

const seg = encodeURIComponent;
export const saveSphereTypePath = (id: string): string => `${HUB_SAVESPHERE_TYPES_PATH}/${seg(id)}`;
export const saveSphereTypeMoveItemsPreviewPath = (id: string): string => `${saveSphereTypePath(id)}/move-items/preview`;
export const saveSphereTypeMoveItemsPath = (id: string): string => `${saveSphereTypePath(id)}/move-items`;
export const saveSpherePropertyPath = (id: string): string => `${HUB_SAVESPHERE_PROPERTIES_PATH}/${seg(id)}`;
export const saveSpherePropertyKindChangePreviewPath = (id: string): string => `${saveSpherePropertyPath(id)}/kind-change/preview`;
export const saveSpherePropertyKindChangePath = (id: string): string => `${saveSpherePropertyPath(id)}/kind-change`;
export const saveSpherePropertyBulkSetPreviewPath = (id: string): string => `${saveSpherePropertyPath(id)}/bulk-set/preview`;
export const saveSphereItemPropertiesPath = (itemId: string): string => `${saveSphereItemPath(itemId)}/properties`;
export const saveSphereItemComputedPath = (itemId: string): string => `${saveSphereItemPath(itemId)}/computed`;
export const saveSphereItemPropertyPath = (itemId: string, propertyId: string): string => `${saveSphereItemPropertiesPath(itemId)}/${seg(propertyId)}`;

/** The confirmation actions of the two-step routes and their consequence class tags (the vocabulary of `@dude-devtools/domain` `ConsequenceClass`). */
export const SAVESPHERE_TYPE_MOVE_ACTION = 'savesphere.type-move-items';
export const SAVESPHERE_TYPE_MOVE_CONSEQUENCE_CLASS = ['database-write'] as const;
export const SAVESPHERE_PROPERTY_KIND_CHANGE_ACTION = 'savesphere.property-kind-change';
export const SAVESPHERE_PROPERTY_KIND_CHANGE_CONSEQUENCE_CLASS = ['database-write'] as const;
/** Most items one move request takes; a larger type is moved in several previewed passes (`truncated` says there are more). */
export const SAVESPHERE_TYPE_MOVE_MAX_ITEMS = 500;
/** Items one bulk "Set property" preview takes. */
export const SAVESPHERE_PROPERTY_BULK_SET_MAX_ITEMS = 200;
/** Samples a kind-change preview lists (the totals always cover every value). */
export const SAVESPHERE_KIND_CHANGE_SAMPLES_MAX = 10;
/** Properties one type holds (`PROPERTIES_PER_TYPE_MAX`), and so the most one item can carry, change or list. */
export const SAVESPHERE_PROPERTIES_PER_TYPE_MAX = 64;
/** Types one reorder request names (100 owner types and the nine built-ins, with room). */
export const SAVESPHERE_TYPES_REORDER_MAX = 128;

/** The refusals of these routes, as `reason` values of the standard error envelope. Every one is also in `SAVESPHERE_ERROR_REASONS`. */
export const SAVESPHERE_STRUCTURE_ERROR_REASONS = [
  'name-taken', 'builtin-protected', 'type-has-items', 'invalid-config', 'invalid-formula', 'kind-change-requires-preview', 'unknown-property', 'computed-property', 'invalid-value',
] as const;
export type SaveSphereStructureErrorReason = (typeof SAVESPHERE_STRUCTURE_ERROR_REASONS)[number];

const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });
const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN });
const NullableId = Type.Union([Id, Type.Null()]);
/** A type or property ID: a writer-minted ID, or a seeded `builtin:` ID. */
const StructureId = Type.String({ pattern: SAVESPHERE_STRUCTURE_ID_PATTERN });
const Instant = Type.String({ minLength: 1, maxLength: 40 });
const Count = Type.Integer({ minimum: 0 });
const Bool = Type.Union([Type.Literal('true'), Type.Literal('false')]);
const Limits = SAVESPHERE_STRUCTURE_LIMITS;
const NullableValue = Type.Union([SaveSpherePropertyValue, Type.Null()]);

// ---- Types ----------------------------------------------------------------------------------------------------------------------------------------

/** A type row with the counts the type list shows: live items (not trashed) of the type, and its live property definitions. */
export const SaveSphereItemTypeEntry = Type.Object(
  { ...SaveSphereItemTypeDef.properties, itemCount: Count, propertyCount: Count },
  { additionalProperties: false },
);
export type SaveSphereItemTypeEntry = Static<typeof SaveSphereItemTypeEntry>;

export const SaveSphereTypeListQuery = Type.Object({ includeDeleted: Type.Optional(Bool) }, { additionalProperties: false });
export const SaveSphereTypesResponse = Type.Object({ types: Type.Array(SaveSphereItemTypeEntry) });
export type SaveSphereTypesResponse = Static<typeof SaveSphereTypesResponse>;

export const SaveSphereTypeDetailResponse = Type.Object({ type: SaveSphereItemTypeEntry, properties: Type.Array(SaveSpherePropertyDef) });
export type SaveSphereTypeDetailResponse = Static<typeof SaveSphereTypeDetailResponse>;

/** Creates an owner type (base kind `note`; the writer may mint `id`, so a replay is harmless). The name is unique case-insensitively; at most 100 owner types. */
export const SaveSphereTypeCreateRequest = Type.Object(
  {
    id: Type.Optional(Id),
    name: Type.String({ minLength: 1, maxLength: Limits.itemTypeNameMaxLength }),
    icon: Type.Optional(Type.String({ maxLength: 64 })),
    bodyTemplate: Type.Optional(Type.Union([Type.String({ maxLength: Limits.itemTypeTemplateMaxLength }), Type.Null()])),
    defaultNotebookId: Type.Optional(NullableId),
  },
  { additionalProperties: false },
);
export type SaveSphereTypeCreateRequest = Static<typeof SaveSphereTypeCreateRequest>;

/** The fields present change; the route refuses an empty request. `basedOnRevision`, when given and stale, merges field by field (PD-243). `baseKind` is accepted only to refuse a change (`builtin-protected` or `type-immutable`). */
export const SaveSphereTypeUpdateRequest = Type.Object(
  {
    name: Type.Optional(Type.String({ minLength: 1, maxLength: Limits.itemTypeNameMaxLength })),
    icon: Type.Optional(Type.String({ maxLength: 64 })),
    bodyTemplate: Type.Optional(Type.Union([Type.String({ maxLength: Limits.itemTypeTemplateMaxLength }), Type.Null()])),
    defaultNotebookId: Type.Optional(NullableId),
    baseKind: Type.Optional(Type.String({ maxLength: 32 })),
    basedOnRevision: Type.Optional(Type.Integer({ minimum: 1 })),
  },
  { additionalProperties: false },
);
export type SaveSphereTypeUpdateRequest = Static<typeof SaveSphereTypeUpdateRequest>;

/** The requested IDs come first, in the order given; every other type keeps its place after them. A repeated or unknown ID refuses the whole request. */
export const SaveSphereTypeReorderRequest = Type.Object({ orderedIds: Type.Array(StructureId, { maxItems: SAVESPHERE_TYPES_REORDER_MAX }) }, { additionalProperties: false });
export type SaveSphereTypeReorderRequest = Static<typeof SaveSphereTypeReorderRequest>;

// ---- Moving items between types (PD-243) -----------------------------------------------------------------------------------------------------------

const MoveItemIds = Type.Array(Id, { minItems: 1, maxItems: SAVESPHERE_TYPE_MOVE_MAX_ITEMS });

/**
 * The selection of both steps. `:id` is the type the items are in now; `toTypeId` the type they go to (an owner type, or `builtin:note` to return to a plain note: an item's base kind never changes, so a target of
 * another base kind is refused with `type-immutable`). `itemIds` absent: every live item of the type, at most `SAVESPHERE_TYPE_MOVE_MAX_ITEMS` per request.
 */
export const SaveSphereTypeMovePreviewRequest = Type.Object({ toTypeId: StructureId, itemIds: Type.Optional(MoveItemIds) }, { additionalProperties: false });
export type SaveSphereTypeMovePreviewRequest = Static<typeof SaveSphereTypeMovePreviewRequest>;

export const SaveSphereTypeMoveRequest = Type.Object(
  { toTypeId: StructureId, itemIds: Type.Optional(MoveItemIds), confirmToken: Type.String({ minLength: 1, maxLength: 256 }) },
  { additionalProperties: false },
);
export type SaveSphereTypeMoveRequest = Static<typeof SaveSphereTypeMoveRequest>;

export const SaveSphereTypeMoveSummary = Type.Object({
  action: Type.String(),
  fromTypeId: StructureId,
  toTypeId: StructureId,
  /** Items the request would move. */
  items: Count,
  /** Live items of the source type in all, and whether the selection was cut at the per-request maximum. */
  eligibleTotal: Count,
  truncated: Type.Boolean(),
  /** Stored values that stay because the target type has a property of the same ID or (case-insensitively) the same name and kind. */
  valuesKept: Count,
  /** Stored values the move removes (a property the target type does not have): counts per property, so the owner sees what is lost. */
  valuesDropped: Count,
  droppedProperties: Type.Array(Type.Object({ propertyId: StructureId, name: Type.String({ maxLength: Limits.propertyNameMaxLength }), values: Count }), { maxItems: SAVESPHERE_PROPERTIES_PER_TYPE_MAX }),
});
export type SaveSphereTypeMoveSummary = Static<typeof SaveSphereTypeMoveSummary>;

export const SaveSphereTypeMovePreview = Type.Object({
  confirmToken: Type.String(),
  expiresAt: Type.String(),
  consequenceClass: Type.Array(Type.String()),
  summary: SaveSphereTypeMoveSummary,
});
export type SaveSphereTypeMovePreview = Static<typeof SaveSphereTypeMovePreview>;

export const SaveSphereTypeMoveResponse = Type.Object({ moved: Count, valuesKept: Count, valuesDropped: Count, remaining: Count });
export type SaveSphereTypeMoveResponse = Static<typeof SaveSphereTypeMoveResponse>;

// ---- Property definitions (PD-244, PD-245) ------------------------------------------------------------------------------------------------------------

export const SaveSpherePropertyListQuery = Type.Object({ typeId: StructureId, includeDeleted: Type.Optional(Bool) }, { additionalProperties: false });
export const SaveSpherePropertiesResponse = Type.Object({ properties: Type.Array(SaveSpherePropertyDef) });
export type SaveSpherePropertiesResponse = Static<typeof SaveSpherePropertiesResponse>;

/**
 * Defines a property on a type (at most 64 per type, a name unique within the type). `config` is the closed shape of the kind (`sanitizePropertyConfig`); omitted, the kind's default. A formula or rollup is
 * parsed, type-checked and cycle-checked by the formula engine before it is saved (`invalid-formula`, `cycle`).
 */
export const SaveSpherePropertyCreateRequest = Type.Object(
  {
    id: Type.Optional(Id),
    typeId: StructureId,
    name: Type.String({ minLength: 1, maxLength: Limits.propertyNameMaxLength }),
    kind: strEnum(SAVESPHERE_PROPERTY_DEF_KINDS),
    config: Type.Optional(SaveSpherePropertyConfig),
  },
  { additionalProperties: false },
);
export type SaveSpherePropertyCreateRequest = Static<typeof SaveSpherePropertyCreateRequest>;

/** `name`, `config` or both. A `kind` that differs from the stored one is refused with `kind-change-requires-preview` (use the kind-change routes); it is accepted here only so the refusal can say so. */
export const SaveSpherePropertyUpdateRequest = Type.Object(
  {
    name: Type.Optional(Type.String({ minLength: 1, maxLength: Limits.propertyNameMaxLength })),
    config: Type.Optional(SaveSpherePropertyConfig),
    kind: Type.Optional(strEnum(SAVESPHERE_PROPERTY_DEF_KINDS)),
    basedOnRevision: Type.Optional(Type.Integer({ minimum: 1 })),
  },
  { additionalProperties: false },
);
export type SaveSpherePropertyUpdateRequest = Static<typeof SaveSpherePropertyUpdateRequest>;

export const SaveSpherePropertyReorderRequest = Type.Object(
  { typeId: StructureId, orderedIds: Type.Array(StructureId, { maxItems: SAVESPHERE_PROPERTIES_PER_TYPE_MAX }) },
  { additionalProperties: false },
);
export type SaveSpherePropertyReorderRequest = Static<typeof SaveSpherePropertyReorderRequest>;

/** The deleted definition, and the formulas and rollups that read it (now broken, never coerced). */
export const SaveSpherePropertyDeleteResponse = Type.Object({
  property: SaveSpherePropertyDef,
  brokenDependents: Type.Array(Type.Object({ typeId: StructureId, propertyId: StructureId }), { maxItems: 1000 }),
});
export type SaveSpherePropertyDeleteResponse = Static<typeof SaveSpherePropertyDeleteResponse>;

// ---- The kind-change migration (PD-244) ---------------------------------------------------------------------------------------------------------------

export const SAVESPHERE_PROPERTY_CHANGE_OUTCOMES = ['converted', 'lossy', 'dropped'] as const;

/** The target kind and, optionally, its config (select options to convert onto, `includeTime`, a relation target). Absent: the kind's default, with select options created from text values. */
export const SaveSpherePropertyKindChangePreviewRequest = Type.Object({ kind: strEnum(SAVESPHERE_PROPERTY_DEF_KINDS), config: Type.Optional(SaveSpherePropertyConfig) }, { additionalProperties: false });
export type SaveSpherePropertyKindChangePreviewRequest = Static<typeof SaveSpherePropertyKindChangePreviewRequest>;

export const SaveSpherePropertyKindChangeRequest = Type.Object(
  { kind: strEnum(SAVESPHERE_PROPERTY_DEF_KINDS), config: Type.Optional(SaveSpherePropertyConfig), confirmToken: Type.String({ minLength: 1, maxLength: 256 }) },
  { additionalProperties: false },
);
export type SaveSpherePropertyKindChangeRequest = Static<typeof SaveSpherePropertyKindChangeRequest>;

export const SaveSpherePropertyKindChangeSummary = Type.Object({
  action: Type.String(),
  propertyId: StructureId,
  fromKind: strEnum(SAVESPHERE_PROPERTY_DEF_KINDS),
  toKind: strEnum(SAVESPHERE_PROPERTY_DEF_KINDS),
  /** The config the definition will have. */
  config: SaveSpherePropertyConfig,
  total: Count,
  /** Values that convert exactly. */
  convertible: Count,
  /** Values kept with information lost. */
  lossy: Count,
  /** Values removed: no representation in the new kind. */
  dropped: Count,
  /** True when nothing would change. */
  noop: Type.Boolean(),
  samples: Type.Array(
    Type.Object({ itemId: Id, from: SaveSpherePropertyValue, to: NullableValue, outcome: strEnum(SAVESPHERE_PROPERTY_CHANGE_OUTCOMES) }),
    { maxItems: SAVESPHERE_KIND_CHANGE_SAMPLES_MAX },
  ),
});
export type SaveSpherePropertyKindChangeSummary = Static<typeof SaveSpherePropertyKindChangeSummary>;

export const SaveSpherePropertyKindChangePreview = Type.Object({
  confirmToken: Type.String(),
  expiresAt: Type.String(),
  consequenceClass: Type.Array(Type.String()),
  summary: SaveSpherePropertyKindChangeSummary,
});
export type SaveSpherePropertyKindChangePreview = Static<typeof SaveSpherePropertyKindChangePreview>;

export const SaveSpherePropertyKindChangeResponse = Type.Object({ property: SaveSpherePropertyDef, total: Count, converted: Count, lossy: Count, dropped: Count });
export type SaveSpherePropertyKindChangeResponse = Static<typeof SaveSpherePropertyKindChangeResponse>;

// ---- One item's property values (PD-244) --------------------------------------------------------------------------------------------------------------

/** A stored value as an item reads it. A formula or rollup has no entry here: its value is computed where it is read (PD-245). */
export const SaveSphereItemPropertyValueEntry = Type.Object(
  { propertyId: StructureId, value: SaveSpherePropertyValue, revision: Type.Integer({ minimum: 1 }), updatedAt: Instant },
  { additionalProperties: false },
);
export type SaveSphereItemPropertyValueEntry = Static<typeof SaveSphereItemPropertyValueEntry>;

/**
 * The `source_meta` block, READ-ONLY (PD-244): `entries` is what stays after promotion (every key that no property now holds), `promotedKeys` the keys whose value a property holds. `source_meta` itself is never
 * changed or deleted. Null when the item has none.
 */
export const SaveSphereSourceMetaBlock = Type.Object(
  { entries: Type.Record(Type.String({ maxLength: 256 }), Type.Unknown()), promotedKeys: Type.Array(Type.String({ maxLength: 256 }), { maxItems: 1000 }) },
  { additionalProperties: false },
);
export type SaveSphereSourceMetaBlock = Static<typeof SaveSphereSourceMetaBlock>;

export const SaveSphereItemPropertiesResponse = Type.Object({
  itemId: Id,
  /** The item's type row: its `type_id`, or the built-in row of its base kind. */
  typeId: StructureId,
  /** The stored values of the live definitions of the type, in definition order. */
  values: Type.Array(SaveSphereItemPropertyValueEntry, { maxItems: SAVESPHERE_PROPERTIES_PER_TYPE_MAX }),
  sourceMeta: Type.Union([SaveSphereSourceMetaBlock, Type.Null()]),
});
export type SaveSphereItemPropertiesResponse = Static<typeof SaveSphereItemPropertiesResponse>;

// ---- One value on a selection (32-SS6, Milestone 1095) ------------------------------------------------------------------------------------------------

export const SaveSpherePropertyBulkSetPreviewRequest = Type.Object(
  { value: NullableValue, itemIds: Type.Array(Id, { minItems: 1, maxItems: SAVESPHERE_PROPERTY_BULK_SET_MAX_ITEMS }) },
  { additionalProperties: false },
);
export type SaveSpherePropertyBulkSetPreviewRequest = Static<typeof SaveSpherePropertyBulkSetPreviewRequest>;

/** What the Hub found, writing nothing: the items that would change (each with the revision and value to base the write on), and those that cannot. */
export const SaveSpherePropertyBulkSetPreview = Type.Object({
  total: Count,
  changes: Type.Array(Type.Object({ itemId: Id, basedOnRevision: Type.Integer({ minimum: 0 }), base: NullableValue }), { maxItems: SAVESPHERE_PROPERTY_BULK_SET_MAX_ITEMS }),
  unchanged: Count,
  /** Changes that replace or clear a value the item has now. */
  overwrites: Count,
  unreadable: Type.Array(Type.Object({ itemId: Id, message: Type.String() }), { maxItems: SAVESPHERE_PROPERTY_BULK_SET_MAX_ITEMS }),
});
export type SaveSpherePropertyBulkSetPreview = Static<typeof SaveSpherePropertyBulkSetPreview>;

/**
 * One change: set `value` or clear it (`null`). `basedOnRevision` is the revision of the value the editor saw (0: none). At the current revision the write applies as written; at an older one it is merged three
 * ways against `base` (the value the editor saw; absent, the Hub's stored base): multi-select and relation values merge as an add-wins set, text on the Hub, everything else last-writer-wins with a `conflict`
 * marker. `at` is when the edit was made on its device (ISO-8601 UTC); it defaults to the Hub's clock.
 */
export const SaveSpherePropertyChange = Type.Object(
  {
    propertyId: StructureId,
    value: NullableValue,
    basedOnRevision: Type.Integer({ minimum: 0 }),
    base: Type.Optional(NullableValue),
    at: Type.Optional(Instant),
  },
  { additionalProperties: false },
);
export type SaveSpherePropertyChange = Static<typeof SaveSpherePropertyChange>;

/** Several changes to one item, all or nothing: one invalid value refuses the whole request (400 `invalid-value`, with the property named in the message) and nothing is written. At most one change per property. */
export const SaveSphereItemPropertiesPatchRequest = Type.Object(
  { changes: Type.Array(SaveSpherePropertyChange, { minItems: 1, maxItems: SAVESPHERE_PROPERTIES_PER_TYPE_MAX }) },
  { additionalProperties: false },
);
export type SaveSphereItemPropertiesPatchRequest = Static<typeof SaveSphereItemPropertiesPatchRequest>;

/** `PUT /items/:id/properties/:propertyId`: the same change without the `propertyId` (it is in the path). */
export const SaveSphereItemPropertyPutRequest = Type.Object(
  { value: NullableValue, basedOnRevision: Type.Integer({ minimum: 0 }), base: Type.Optional(NullableValue), at: Type.Optional(Instant) },
  { additionalProperties: false },
);
export type SaveSphereItemPropertyPutRequest = Static<typeof SaveSphereItemPropertyPutRequest>;

/** `applied` (as written), `merged` (the value had moved on), `unchanged` (the merged value equals the stored one) or `cleared` (no row any more). */
export const SAVESPHERE_PROPERTY_WRITE_STATUSES = ['applied', 'merged', 'unchanged', 'cleared'] as const;
export const SAVESPHERE_PROPERTY_CONFLICT_REASONS = ['concurrent-edit', 'limit-exceeded'] as const;

export const SaveSpherePropertyWriteResult = Type.Object({
  propertyId: StructureId,
  status: strEnum(SAVESPHERE_PROPERTY_WRITE_STATUSES),
  /** The value now stored (null when cleared). */
  value: NullableValue,
  /** The row's revision after the write; 0 when there is no row. */
  revision: Type.Integer({ minimum: 0 }),
  updatedAt: Type.Union([Instant, Type.Null()]),
  /** Set when a lossy merge picked a side: why, and the value that did not make it. */
  conflict: Type.Union([Type.Object({ reason: strEnum(SAVESPHERE_PROPERTY_CONFLICT_REASONS), lost: NullableValue }, { additionalProperties: false }), Type.Null()]),
});
export type SaveSpherePropertyWriteResult = Static<typeof SaveSpherePropertyWriteResult>;

export const SaveSphereItemPropertiesWriteResponse = Type.Object({
  itemId: Id,
  results: Type.Array(SaveSpherePropertyWriteResult, { maxItems: SAVESPHERE_PROPERTIES_PER_TYPE_MAX }),
  /** `property` links added or removed by relation values in this request. */
  linksChanged: Count,
});
export type SaveSphereItemPropertiesWriteResponse = Static<typeof SaveSphereItemPropertiesWriteResponse>;

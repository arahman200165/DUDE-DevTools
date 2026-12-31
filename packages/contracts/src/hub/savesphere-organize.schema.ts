import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_AI_PATH } from './savesphere-ai-routes.schema.js';
import { HUB_SAVESPHERE_PATH, SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';
import { SaveSpherePropertyValue } from './savesphere-structure.schema.js';

/**
 * Confidence-gated organization (32-SS5, Milestone 1032, PD-257, PD-254, PD-263, PD-264): the suggestions an `ai.organize` job leaves for an item, how the owner accepts, edits or rejects them, the per-item pins and the
 * near-duplicate suggestions. A proposal is a stored `proposal` derived artifact (Hub-only: never in the change feed, a replica, an export or a support copy); the routes read it and the ONE apply layer
 * (`applyProposal` of `@dude-devtools/savesphere`, a pure function with a field allowlist) is the only thing that turns it into a change.
 *
 * Credential, route by route: OWNER only (owner cookie plus CSRF in the browser, owner bearer on desktop); a device token is 403, anything else 401, and none is in the gating allowlist. Every route answers
 * `Cache-Control: no-store`. A vault item has no `items` row, so every item route answers 404 for it like the rest of SaveSphere; nothing here ever touches the vault (PD-264).
 *
 * - `GET  /ai/proposals`              `?itemId=&status=open|applied|rejected|all&limit=` the suggestions (default `open`, newest first, at most 100): per field the value, the confidence and a one-line reason, the near-duplicates
 *                                     with their small diff. NEVER body text (a proposal has no field for it).
 * - `GET  /items/:id/proposal`        `{ proposal }`: the latest OPEN proposal of the item, or null. `stale: true` says the item's text changed since (accept is refused 409 `stale-proposal`; ask for a new one).
 * - `POST /ai/proposals/:id/accept`   `{ fields?, edits? }`: applies the named fields (default every suggested field) through the apply layer as ONE undoable revision attributed to "AI" (`savesphere.ai-proposal-applied`, counts
 *                                     and the mode only). `edits` is the owner's own value for a title, type, tag set or notebook: it is validated by the SAME allowlist (a new proposal with confidence 1) and, being the owner's choice,
 *                                     pins that field. 409 `stale-proposal` for changed content, 409 `proposal-decided` for one already accepted or rejected.
 * - `POST /ai/proposals/:id/reject`   `{ fields?, neverSuggestTags? }`: records the rejection (`savesphere.ai-proposal-rejected`), pins the rejected title, type, tags and destination on that item, counts the owner's decision in the Hub-local prior
 *                                     (never sent to a provider) and, for each name in `neverSuggestTags`, blocks that tag from future suggestions.
 * - `POST /ai/proposals/:id/undo`     takes an applied proposal's change back in one step (the title, type, tags, notebook, links and properties the apply made, each only while it still has the value the apply gave
 *                                     it, so a later edit of the owner's is never overwritten). It is the owner's rejection of what was applied: those fields are pinned and counted in the prior. Audit `savesphere.ai-proposal-undone`.
 * - `PUT  /items/:id/pins`            `{ pins }`: the owner sets the pinned fields explicitly. Audit `savesphere.ai-pin-set`.
 * - `DELETE /items/:id/pins/:field`   removes one pin (Milestone 1088). Audit `savesphere.ai-pin-removed`.
 * - `POST /items/:id/organize`        asks for a fresh proposal for any item the owner can see: it ONLY queues the `ai.organize` job (409 `unavailable` while the task is off or has no engine). The vault is 404.
 * - `GET  /items/:id/near-duplicates` the near-duplicate suggestions from the vectors (no model call; empty with a `reason` when vectors are unavailable). The AI never merges: `mergeHint` names the existing merge-by-hand flow.
 */

export const HUB_SAVESPHERE_AI_PROPOSALS_PATH = `${HUB_SAVESPHERE_AI_PATH}/proposals`;
export const saveSphereAiProposalAcceptPath = (id: string): string => `${HUB_SAVESPHERE_AI_PROPOSALS_PATH}/${encodeURIComponent(id)}/accept`;
export const saveSphereAiProposalRejectPath = (id: string): string => `${HUB_SAVESPHERE_AI_PROPOSALS_PATH}/${encodeURIComponent(id)}/reject`;
export const saveSphereAiProposalUndoPath = (id: string): string => `${HUB_SAVESPHERE_AI_PROPOSALS_PATH}/${encodeURIComponent(id)}/undo`;
export const saveSphereItemProposalPath = (itemId: string): string => `${HUB_SAVESPHERE_PATH}/items/${encodeURIComponent(itemId)}/proposal`;
export const saveSphereItemPinsPath = (itemId: string): string => `${HUB_SAVESPHERE_PATH}/items/${encodeURIComponent(itemId)}/pins`;
/** Removes one pin (32-SS6, Milestone 1088, PD-287). Audit `savesphere.ai-pin-removed`. */
export const saveSphereItemPinPath = (itemId: string, field: string): string => `${saveSphereItemPinsPath(itemId)}/${encodeURIComponent(field)}`;
export const saveSphereItemOrganizePath = (itemId: string): string => `${HUB_SAVESPHERE_PATH}/items/${encodeURIComponent(itemId)}/organize`;
export const saveSphereItemNearDuplicatesPath = (itemId: string): string => `${HUB_SAVESPHERE_PATH}/items/${encodeURIComponent(itemId)}/near-duplicates`;

/** The field kinds of the apply layer's allowlist (the portable `ORGANIZE_FIELD_KINDS`; a Hub spec holds the two equal). */
export const SAVESPHERE_ORGANIZE_FIELD_KINDS = ['title', 'type_id', 'tags', 'notebook', 'links', 'properties'] as const;
export type SaveSphereOrganizeFieldKind = (typeof SAVESPHERE_ORGANIZE_FIELD_KINDS)[number];
/** The pins (the portable `PIN_FIELDS`). */
export const SAVESPHERE_PIN_FIELDS = ['title', 'type', 'tags', 'destination'] as const;
export type SaveSpherePinField = (typeof SAVESPHERE_PIN_FIELDS)[number];
export const SAVESPHERE_PROPOSAL_STATUSES = ['open', 'applied', 'rejected'] as const;
export type SaveSphereProposalStatus = (typeof SAVESPHERE_PROPOSAL_STATUSES)[number];
/** Why the apply layer left a field alone (the portable `SKIP_REASONS`; a Hub spec holds the two equal). */
export const SAVESPHERE_ORGANIZE_SKIP_REASONS = [
  'not-accepted', 'pinned', 'not-auto-eligible', 'link-never-auto', 'below-threshold', 'invalid', 'unchanged', 'duplicate', 'limit', 'blocked',
  'unknown-type', 'type-crosses-base-kind', 'unknown-collection', 'new-not-allowed', 'unknown-tag', 'unknown-item', 'self-link', 'unknown-property', 'computed-property', 'already-set', 'empty-title',
  'wrong-item', 'stale', 'not-organizable', 'error',
] as const;
export const SAVESPHERE_ORGANIZE_LIMITS = { listDefault: 50, listMax: 100, editTags: 12, editTagChars: 64, neverTags: 20 } as const;

const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });
const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN });
const Instant = Type.String({ minLength: 1, maxLength: 40 });
const Confidence = Type.Number({ minimum: 0, maximum: 1 });
const Reason = Type.String({ maxLength: 200 });
const Label = Type.String({ maxLength: 300 });
const FieldKind = strEnum(SAVESPHERE_ORGANIZE_FIELD_KINDS);
const FieldKinds = Type.Array(FieldKind, { minItems: 1, maxItems: 6, uniqueItems: true });

export const SaveSpherePins = Type.Object(
  { title: Type.Optional(Type.Literal(true)), type: Type.Optional(Type.Literal(true)), tags: Type.Optional(Type.Literal(true)), destination: Type.Optional(Type.Literal(true)) },
  { additionalProperties: false },
);
export type SaveSpherePins = Static<typeof SaveSpherePins>;

/** One suggested value with its confidence and a one-line reason. `label` is a display name looked up by the Hub (the type's name, the notebook's, the linked item's title, the property's name). */
export const SaveSphereSuggestedTitle = Type.Object({ value: Type.String({ minLength: 1, maxLength: 300 }), confidence: Confidence, reason: Reason }, { additionalProperties: false });
export const SaveSphereSuggestedType = Type.Object({ value: Id, label: Type.Optional(Label), confidence: Confidence, reason: Reason }, { additionalProperties: false });
export const SaveSphereSuggestedTag = Type.Object({ name: Type.String({ minLength: 1, maxLength: 64 }), isNew: Type.Boolean(), confidence: Confidence, reason: Reason }, { additionalProperties: false });
export const SaveSphereSuggestedNotebook = Type.Object(
  { collectionId: Type.Optional(Id), newName: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })), label: Type.Optional(Label), confidence: Confidence, reason: Reason },
  { additionalProperties: false },
);
export const SaveSphereSuggestedLink = Type.Object(
  { targetItemId: Id, label: Type.Optional(Label), kind: strEnum(['related', 'source'] as const), confidence: Confidence, reason: Reason },
  { additionalProperties: false },
);
export const SaveSphereSuggestedProperty = Type.Object({ propertyId: Type.String({ minLength: 1, maxLength: 80 }), label: Type.Optional(Label), value: SaveSpherePropertyValue, confidence: Confidence, reason: Reason }, { additionalProperties: false });

/** A near-duplicate: "this looks like X" with the small field diff. The AI never merges; the owner merges by hand (`mergeHint`). */
export const SaveSphereNearDuplicate = Type.Object(
  {
    itemId: Id,
    title: Label,
    similarity: Confidence,
    reason: Reason,
    diff: Type.Optional(Type.Object({ titleEqual: Type.Boolean(), sameTags: Type.Boolean(), sameSourceUrl: Type.Boolean() }, { additionalProperties: false })),
  },
  { additionalProperties: false },
);
export type SaveSphereNearDuplicate = Static<typeof SaveSphereNearDuplicate>;

/** Where the existing merge-by-hand flow lives (PD-159 copy semantics): the owner opens the item and uses the existing needs-review and conflict-copy tools; nothing here merges. */
export const SaveSphereMergeHint = Type.Object({ flow: Type.Literal('merge-by-hand'), copy: Type.String({ maxLength: 300 }) }, { additionalProperties: false });
export type SaveSphereMergeHint = Static<typeof SaveSphereMergeHint>;

export const SaveSphereProposalFields = Type.Object(
  {
    title: Type.Optional(SaveSphereSuggestedTitle),
    typeId: Type.Optional(SaveSphereSuggestedType),
    tags: Type.Optional(Type.Object({ values: Type.Array(SaveSphereSuggestedTag, { maxItems: 12 }) }, { additionalProperties: false })),
    notebook: Type.Optional(SaveSphereSuggestedNotebook),
    links: Type.Optional(Type.Array(SaveSphereSuggestedLink, { maxItems: 10 })),
    properties: Type.Optional(Type.Array(SaveSphereSuggestedProperty, { maxItems: 20 })),
  },
  { additionalProperties: false },
);
export type SaveSphereProposalFields = Static<typeof SaveSphereProposalFields>;

export const SaveSphereOrganizeProposal = Type.Object(
  {
    /** The proposal's id (the derived artifact's). */
    id: Id,
    itemId: Id,
    status: strEnum(SAVESPHERE_PROPOSAL_STATUSES),
    createdAt: Instant,
    decidedAt: Type.Union([Instant, Type.Null()]),
    /** Provenance: `<name>@<version>` of the processor, and the provider and model the broker resolved. */
    processor: Type.String({ maxLength: 120 }),
    provider: Type.String({ maxLength: 64 }),
    model: Type.String({ maxLength: 128 }),
    /** True when the item's text changed since the proposal was made: accepting is refused with 409 `stale-proposal` (ask for a new proposal). */
    stale: Type.Boolean(),
    /** The number of suggested fields (a tag, a link or a property counts one each; a near-duplicate is not a field). */
    suggestionCount: Type.Integer({ minimum: 0, maximum: 100 }),
    fields: SaveSphereProposalFields,
    nearDuplicates: Type.Array(SaveSphereNearDuplicate, { maxItems: 3 }),
    mergeHint: Type.Union([SaveSphereMergeHint, Type.Null()]),
    /** The item's pins now. A pinned field is shown as pinned and cannot be accepted. */
    pins: SaveSpherePins,
    /** For a decided proposal: the field kinds that were applied (accepted) or rejected. */
    decidedFields: Type.Array(FieldKind, { maxItems: 6 }),
    /** The one undoable revision an accepted proposal made (`undoRevisionId` of the undo route), or null. */
    revisionId: Type.Union([Id, Type.Null()]),
  },
  { additionalProperties: false },
);
export type SaveSphereOrganizeProposal = Static<typeof SaveSphereOrganizeProposal>;

export const SaveSphereProposalsQuery = Type.Object(
  {
    itemId: Type.Optional(Id),
    status: Type.Optional(strEnum([...SAVESPHERE_PROPOSAL_STATUSES, 'all'] as const)),
    limit: Type.Optional(Type.String({ pattern: '^[1-9][0-9]{0,2}$' })),
  },
  { additionalProperties: false },
);
export type SaveSphereProposalsQuery = Static<typeof SaveSphereProposalsQuery>;

export const SaveSphereProposalsResponse = Type.Object({ proposals: Type.Array(SaveSphereOrganizeProposal, { maxItems: 100 }) }, { additionalProperties: false });
export type SaveSphereProposalsResponse = Static<typeof SaveSphereProposalsResponse>;

export const SaveSphereItemProposalResponse = Type.Object({ proposal: Type.Union([SaveSphereOrganizeProposal, Type.Null()]) }, { additionalProperties: false });
export type SaveSphereItemProposalResponse = Static<typeof SaveSphereItemProposalResponse>;

export const SaveSphereProposalParams = Type.Object({ id: Id }, { additionalProperties: false });
export type SaveSphereProposalParams = Static<typeof SaveSphereProposalParams>;
export const SaveSphereOrganizeItemParams = SaveSphereProposalParams;
export type SaveSphereOrganizeItemParams = Static<typeof SaveSphereOrganizeItemParams>;

/**
 * The owner's own values for an accept: each is validated by the apply layer exactly like a model's (a new proposal with confidence 1), so an edit cannot reach anything the allowlist does not. `tags` replaces the suggested
 * tag set (names; a name that does not exist is created, which is the owner's explicit choice); `collectionId` or `newName` replaces the notebook.
 */
export const SaveSphereProposalEdits = Type.Object(
  {
    title: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })),
    typeId: Type.Optional(Id),
    tags: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 64 }), { maxItems: 12 })),
    collectionId: Type.Optional(Id),
    newCollectionName: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
  },
  { additionalProperties: false, minProperties: 1 },
);
export type SaveSphereProposalEdits = Static<typeof SaveSphereProposalEdits>;

export const SaveSphereAcceptProposalRequest = Type.Object({ fields: Type.Optional(FieldKinds), edits: Type.Optional(SaveSphereProposalEdits) }, { additionalProperties: false });
export type SaveSphereAcceptProposalRequest = Static<typeof SaveSphereAcceptProposalRequest>;

export const SaveSphereAppliedField = Type.Object({ field: FieldKind, detail: Type.String({ maxLength: 80 }), confidence: Confidence, reason: Reason }, { additionalProperties: false });
export const SaveSphereSkippedField = Type.Object(
  { field: Type.Union([FieldKind, Type.Literal('proposal')]), reason: strEnum(SAVESPHERE_ORGANIZE_SKIP_REASONS), detail: Type.Optional(Type.String({ maxLength: 80 })) },
  { additionalProperties: false },
);

export const SaveSphereAcceptProposalResponse = Type.Object(
  {
    proposalId: Id,
    itemId: Id,
    mode: strEnum(['suggest', 'auto'] as const),
    applied: Type.Array(SaveSphereAppliedField, { maxItems: 100 }),
    skipped: Type.Array(SaveSphereSkippedField, { maxItems: 100 }),
    /** The one undoable revision (null when nothing applied). */
    revisionId: Type.Union([Id, Type.Null()]),
    /** The proposal's status after the call: `applied` when something was, else still `open`. */
    status: strEnum(SAVESPHERE_PROPOSAL_STATUSES),
  },
  { additionalProperties: false },
);
export type SaveSphereAcceptProposalResponse = Static<typeof SaveSphereAcceptProposalResponse>;

export const SaveSphereRejectProposalRequest = Type.Object(
  { fields: Type.Optional(FieldKinds), neverSuggestTags: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 64 }), { maxItems: 20 })) },
  { additionalProperties: false },
);
export type SaveSphereRejectProposalRequest = Static<typeof SaveSphereRejectProposalRequest>;

export const SaveSphereRejectProposalResponse = Type.Object(
  {
    proposalId: Id,
    itemId: Id,
    /** The field kinds that were rejected (every suggested field when none were named). */
    rejected: Type.Array(FieldKind, { maxItems: 6 }),
    /** The pins the rejection added. */
    pinned: Type.Array(strEnum(SAVESPHERE_PIN_FIELDS), { maxItems: 4 }),
    /** How many tag names were blocked by `neverSuggestTags`. */
    blockedTags: Type.Integer({ minimum: 0, maximum: 20 }),
    status: strEnum(SAVESPHERE_PROPOSAL_STATUSES),
  },
  { additionalProperties: false },
);
export type SaveSphereRejectProposalResponse = Static<typeof SaveSphereRejectProposalResponse>;

export const SaveSphereUndoProposalResponse = Type.Object(
  {
    proposalId: Id,
    itemId: Id,
    /** The parts put back (a title, a type move, each tag, the notebook, each link and each property count one each). */
    restored: Type.Integer({ minimum: 0, maximum: 200 }),
    /** The parts left alone because the owner changed them since (or they were already gone). */
    skipped: Type.Integer({ minimum: 0, maximum: 200 }),
    /** The pins the undo added (the fields the apply had changed). */
    pinned: Type.Array(strEnum(SAVESPHERE_PIN_FIELDS), { maxItems: 4 }),
    status: strEnum(SAVESPHERE_PROPOSAL_STATUSES),
  },
  { additionalProperties: false },
);
export type SaveSphereUndoProposalResponse = Static<typeof SaveSphereUndoProposalResponse>;

export const SaveSpherePinsRequest = Type.Object({ pins: SaveSpherePins }, { additionalProperties: false });
export type SaveSpherePinsRequest = Static<typeof SaveSpherePinsRequest>;
export const SaveSpherePinParams = Type.Object({ id: Id, field: Type.Unsafe<'title' | 'type' | 'tags' | 'destination'>({ type: 'string', enum: ['title', 'type', 'tags', 'destination'] }) });
export const SaveSpherePinsResponse = Type.Object({ itemId: Id, pins: SaveSpherePins, revision: Type.Integer({ minimum: 1 }) }, { additionalProperties: false });
export type SaveSpherePinsResponse = Static<typeof SaveSpherePinsResponse>;

/** `POST /items/:id/organize` and the undo take no input; the body is an empty object (or absent). */
export const SaveSphereOrganizeRequestBody = Type.Object({}, { additionalProperties: false });

/** `queued` is false when an equal job was already waiting. `reason` is a closed code when nothing could be queued. */
export const SaveSphereOrganizeRequestResponse = Type.Object(
  { itemId: Id, queued: Type.Boolean(), reason: Type.Optional(strEnum(['task-disabled', 'engine-missing', 'already-queued', 'paused'] as const)) },
  { additionalProperties: false },
);
export type SaveSphereOrganizeRequestResponse = Static<typeof SaveSphereOrganizeRequestResponse>;

export const SaveSphereNearDuplicatesResponse = Type.Object(
  {
    itemId: Id,
    duplicates: Type.Array(SaveSphereNearDuplicate, { maxItems: 3 }),
    /** Why the list may be empty for a reason other than "none found": vectors are unavailable, the item has no vector yet, or no embedding model. */
    reason: Type.Optional(strEnum(['vectors-unavailable', 'not-embedded', 'no-model'] as const)),
    mergeHint: SaveSphereMergeHint,
  },
  { additionalProperties: false },
);
export type SaveSphereNearDuplicatesResponse = Static<typeof SaveSphereNearDuplicatesResponse>;

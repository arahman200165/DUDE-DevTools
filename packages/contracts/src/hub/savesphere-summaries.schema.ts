import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_PATH, SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';
import { SaveSphereCopilotCitation, SaveSphereCopilotDisclosure, SaveSphereCopilotPreviewItem } from './savesphere-copilot.schema.js';

/**
 * Summaries and related items (32-SS5, Milestone 1037, PD-258 last bullet, PD-254, PD-255, PD-264). A SUMMARY is the model's short account of one item, a notebook or a collection, written from passages of the owner's own
 * notes through the AI broker only (task `summaries`), with the Copilot's discipline: passages are delimited DATA under opaque handles, the model cites handles, the Hub maps each handle back to a retrieved passage and flags a
 * point the passage does not support. It is stored by the Hub as a Hub-only, scrubbed `summaries` row with its provenance (processor, version, provider, model, time, the hash of what it covered) and the cited item and block IDs,
 * never a copy of a passage, SEPARATE from the owner's text: it is never written into an item body or into `doc_blocks`, never searched as the owner's words, never exported and never in the change feed. It is `stale` when
 * what it covered has changed (computed on read from the same content hashes: no job, no model call). The vault is never covered, a vault item's summary is gone, the trash is excluded.
 *
 * RELATED ITEMS are the item's links (outgoing `linked`, incoming `backlink`) and its nearest neighbours in the vector index (`similar`): no model call and no provider. Without embeddings only the links are returned, with
 * `degraded: 'no-embeddings'`. Never the item itself, the vault or the trash.
 *
 * Credential, route by route: OWNER only (owner cookie plus CSRF in the browser, owner bearer on desktop); a device token is 403, anything else 401; none is in the gating allowlist. Every route answers `Cache-Control: no-store`.
 *
 * - `POST /summaries`          `{ target: { kind, id } }`: retrieves the target's passages, calls the broker once (task `summaries`), verifies the citations, stores the summary (replacing the target's earlier one) and returns it with
 *                              `stale: false`. 409 with a closed `reason` (`SAVESPHERE_SUMMARY_REFUSAL_REASONS`). Audit `savesphere.summary-created` (counts only).
 * - `POST /summaries/preview`  the same retrieval and prompt WITHOUT any provider call: how many items and passages would be sent, the estimated cost and the cap check (the disclosure a cloud user sees first).
 * - `GET  /summaries`          `?targetKind=&targetId=` the target's latest summary with `stale` computed now, or `summary: null`.
 * - `DELETE /summaries/:id`    removes one summary. Audit `savesphere.summary-deleted`.
 * - `GET  /items/:id/related`  the related items.
 */
export const HUB_SAVESPHERE_SUMMARIES_PATH = `${HUB_SAVESPHERE_PATH}/summaries`;
export const HUB_SAVESPHERE_SUMMARIES_PREVIEW_PATH = `${HUB_SAVESPHERE_SUMMARIES_PATH}/preview`;
export const saveSphereSummaryPath = (id: string): string => `${HUB_SAVESPHERE_SUMMARIES_PATH}/${encodeURIComponent(id)}`;
export const saveSphereItemRelatedPath = (itemId: string): string => `${HUB_SAVESPHERE_PATH}/items/${encodeURIComponent(itemId)}/related`;

export const SAVESPHERE_SUMMARY_LIMITS = { maxPassages: 20, maxItems: 20, points: 12, relatedLinked: 30, relatedSimilar: 15 } as const;

/** What a summary can be of. A notebook is a ROOT collection and a collection a nested one (as everywhere in SaveSphere); both read the collection and its descendants. */
export const SAVESPHERE_SUMMARY_TARGET_KINDS = ['item', 'notebook', 'collection'] as const;
export type SaveSphereSummaryTargetKind = (typeof SAVESPHERE_SUMMARY_TARGET_KINDS)[number];

/** Why the Hub asked nothing of the model, or could not use the answer (409 `reason`; all are in `SAVESPHERE_ERROR_REASONS`). The Copilot's set without `thread-full`. */
export const SAVESPHERE_SUMMARY_REFUSAL_REASONS = [
  'task-disabled', 'paused', 'no-provider', 'vault', 'never-cloud', 'spend-cap', 'circuit-open', 'timeout', 'provider-error', 'provider-refused', 'invalid-response', 'unsupported-slot', 'input-too-large', 'aborted',
  'no-sources', 'bad-answer',
] as const;
export type SaveSphereSummaryRefusalReason = (typeof SAVESPHERE_SUMMARY_REFUSAL_REASONS)[number];

const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });
const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN });
const Instant = Type.String({ minLength: 1, maxLength: 40 });
const Count = Type.Integer({ minimum: 0, maximum: 1_000_000 });
const Micro = Type.Integer({ minimum: 0, maximum: 1_000_000_000_000 });

export const SaveSphereSummaryTarget = Type.Object({ kind: strEnum(SAVESPHERE_SUMMARY_TARGET_KINDS), id: Id }, { additionalProperties: false });
export type SaveSphereSummaryTarget = Static<typeof SaveSphereSummaryTarget>;

export const SaveSphereSummarizeRequest = Type.Object({ target: SaveSphereSummaryTarget }, { additionalProperties: false });
export type SaveSphereSummarizeRequest = Static<typeof SaveSphereSummarizeRequest>;

/** One point of a summary: the model's statement and the citations the Hub verified (item and block IDs, plus the item's title for the owner's own screen; never passage text). */
export const SaveSphereSummaryPoint = Type.Object(
  { text: Type.String({ minLength: 1, maxLength: 400 }), citations: Type.Array(SaveSphereCopilotCitation, { maxItems: 8 }), unsupported: Type.Boolean() },
  { additionalProperties: false },
);
export type SaveSphereSummaryPoint = Static<typeof SaveSphereSummaryPoint>;

export const SaveSphereSummary = Type.Object(
  {
    id: Id,
    target: SaveSphereSummaryTarget,
    /** The model's text. Always shown as "AI summary, not your text". The client renders it with the closed Markdown subset, never as HTML. */
    summary: Type.String({ minLength: 1, maxLength: 3000 }),
    points: Type.Array(SaveSphereSummaryPoint, { maxItems: SAVESPHERE_SUMMARY_LIMITS.points }),
    /** `general-knowledge` when no citation survived verification: the summary is then not shown as backed by the owner's notes. */
    source: strEnum(['notes', 'general-knowledge'] as const),
    hasUnsupported: Type.Boolean(),
    /** Provenance (PD-254). */
    processor: Type.String({ maxLength: 64 }),
    version: Type.String({ maxLength: 32 }),
    providerId: Type.String({ maxLength: 64 }),
    model: Type.String({ maxLength: 128 }),
    createdAt: Instant,
    /** How much was read: the passages sent and the items they came from, out of the items the target holds (a notebook or collection is covered by a bounded sample). */
    covered: Type.Object({ items: Count, passages: Count, candidateItems: Count, droppedPassages: Count }, { additionalProperties: false }),
    /** The source changed since (an item edited, an item added to or removed from the notebook or collection, an item moved to the vault or the trash). Computed on read from content hashes. */
    stale: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type SaveSphereSummary = Static<typeof SaveSphereSummary>;

export const SaveSphereSummarizeResponse = Type.Object({ summary: SaveSphereSummary, disclosure: SaveSphereCopilotDisclosure }, { additionalProperties: false });
export type SaveSphereSummarizeResponse = Static<typeof SaveSphereSummarizeResponse>;

export const SaveSphereSummaryPreviewResponse = Type.Object(
  {
    target: SaveSphereSummaryTarget,
    items: Type.Array(SaveSphereCopilotPreviewItem, { maxItems: SAVESPHERE_SUMMARY_LIMITS.maxPassages }),
    passageCount: Count,
    itemCount: Count,
    /** The live items the target holds that the bounded sample could consider. */
    candidateItems: Count,
    droppedPassages: Count,
    excludedNeverCloud: Count,
    egress: Type.Union([strEnum(['local', 'cloud'] as const), Type.Null()]),
    providerId: Type.Union([Type.String({ maxLength: 64 }), Type.Null()]),
    model: Type.Union([Type.String({ maxLength: 128 }), Type.Null()]),
    estimatedInputTokens: Count,
    estimatedCostMicroUsd: Type.Union([Micro, Type.Null()]),
    cap: Type.Object({ monthlyCapMicroUsd: Micro, spentMicroUsd: Micro, remainingMicroUsd: Micro, allowed: Type.Boolean() }, { additionalProperties: false }),
    refusal: Type.Union([strEnum(SAVESPHERE_SUMMARY_REFUSAL_REASONS), Type.Null()]),
    /** A summary of this target already exists and is current (a new one would replace it). */
    existing: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type SaveSphereSummaryPreviewResponse = Static<typeof SaveSphereSummaryPreviewResponse>;

export const SaveSphereSummaryQuery = Type.Object({ targetKind: strEnum(SAVESPHERE_SUMMARY_TARGET_KINDS), targetId: Id }, { additionalProperties: false });
export type SaveSphereSummaryQuery = Static<typeof SaveSphereSummaryQuery>;

export const SaveSphereSummaryGetResponse = Type.Object({ summary: Type.Union([SaveSphereSummary, Type.Null()]) }, { additionalProperties: false });
export type SaveSphereSummaryGetResponse = Static<typeof SaveSphereSummaryGetResponse>;

export const SaveSphereSummaryParams = Type.Object({ id: Id }, { additionalProperties: false });
export type SaveSphereSummaryParams = Static<typeof SaveSphereSummaryParams>;

export const SaveSphereSummaryDeleteResponse = Type.Object({ deleted: Count }, { additionalProperties: false });
export type SaveSphereSummaryDeleteResponse = Static<typeof SaveSphereSummaryDeleteResponse>;

export const SAVESPHERE_RELATED_REASONS = ['linked', 'backlink', 'similar'] as const;
export type SaveSphereRelatedReason = (typeof SAVESPHERE_RELATED_REASONS)[number];

export const SaveSphereRelatedItem = Type.Object(
  {
    itemId: Id,
    title: Type.String({ maxLength: 300 }),
    /** The built-in kind or the owner type's name is not needed here: the page links by id. */
    reason: strEnum(SAVESPHERE_RELATED_REASONS),
    /** Cosine similarity in [0, 1] for `similar`; null for a link. */
    similarity: Type.Union([Type.Number({ minimum: 0, maximum: 1 }), Type.Null()]),
  },
  { additionalProperties: false },
);
export type SaveSphereRelatedItem = Static<typeof SaveSphereRelatedItem>;

export const SaveSphereRelatedResponse = Type.Object(
  {
    /** Links first (`linked`, then `backlink`), then `similar` best first; one entry per item, the strongest reason. */
    items: Type.Array(SaveSphereRelatedItem, { maxItems: SAVESPHERE_SUMMARY_LIMITS.relatedLinked * 2 + SAVESPHERE_SUMMARY_LIMITS.relatedSimilar }),
    /** `no-embeddings` when the vector index could not be used (only links are returned), else null. */
    degraded: Type.Union([strEnum(['no-embeddings'] as const), Type.Null()]),
  },
  { additionalProperties: false },
);
export type SaveSphereRelatedResponse = Static<typeof SaveSphereRelatedResponse>;

export const SaveSphereRelatedParams = Type.Object({ id: Id }, { additionalProperties: false });
export type SaveSphereRelatedParams = Static<typeof SaveSphereRelatedParams>;

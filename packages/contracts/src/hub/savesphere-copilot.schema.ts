import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_PATH, SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';

/**
 * The Copilot (32-SS5, Milestone 1035, PD-258, PD-254, PD-263, PD-264): a question answered from the owner's own passages by a chat provider, through the AI broker only. The Copilot has NO tools: it cannot write, fetch,
 * send or read the vault. Retrieval is hybrid search over everything except the vault and the trash, bounded by the scope filters below; the passages go to the model as delimited DATA with opaque numeric handles, the
 * model cites handles, and the Hub maps each handle back to the retrieved passage, drops a citation that does not map and flags a claim the passage does not support (`unsupported`). An answer with no valid citation is
 * labelled `general-knowledge`, never as from the owner's notes.
 *
 * Credential, route by route: OWNER only (owner cookie plus CSRF in the browser, owner bearer on desktop); a device token is 403, anything else 401, and none is in the gating allowlist. Every route answers
 * `Cache-Control: no-store`. The vault is never retrieved, summarised or stored in a thread. Audit events carry counts only: never a question, an answer, a title or a passage.
 *
 * - `POST /copilot/ask`           `{ question, threadId?, scope?, allowGeneralKnowledge? }`: retrieves, calls the broker (task `copilot`), verifies the citations and appends the turn to a thread (a new one without `threadId`).
 *                                 Audit `savesphere.copilot-answer` (passage, citation and unsupported counts) and, for a new thread, `savesphere.copilot-thread-created`. 409 with a closed `reason` when nothing was asked of the
 *                                 model (see `SAVESPHERE_COPILOT_REFUSAL_REASONS`: the task is off or paused, no provider, the spend cap, an item marked never send to cloud, no sources, a thread that is full) or the answer could not be
 *                                 used (`bad-answer`: the model's JSON did not fit the schema; there is no repair prompt).
 * - `POST /copilot/preview`       the same retrieval and prompt WITHOUT any provider call (the broker is never called): which items and how many passages would be sent, the estimated tokens and cost and whether the
 *                                 broker would accept the call now (the spend-cap check). What the Ask panel shows before a cloud provider is used.
 * - `GET  /copilot/threads`       the owner's threads, most recently active first (at most 200).
 * - `GET  /copilot/threads/:id`   one thread with its turns, claims and citations (item and block ids, never passage copies).
 * - `DELETE /copilot/threads/:id` deletes one thread. Audit `savesphere.copilot-thread-deleted`.
 * - `DELETE /copilot/threads`     `{ confirm: true }` deletes every thread. Audit `savesphere.copilot-thread-deleted` (the count).
 */
export const HUB_SAVESPHERE_COPILOT_PATH = `${HUB_SAVESPHERE_PATH}/copilot`;
export const HUB_SAVESPHERE_COPILOT_ASK_PATH = `${HUB_SAVESPHERE_COPILOT_PATH}/ask`;
export const HUB_SAVESPHERE_COPILOT_PREVIEW_PATH = `${HUB_SAVESPHERE_COPILOT_PATH}/preview`;
export const HUB_SAVESPHERE_COPILOT_THREADS_PATH = `${HUB_SAVESPHERE_COPILOT_PATH}/threads`;
export const saveSphereCopilotThreadPath = (id: string): string => `${HUB_SAVESPHERE_COPILOT_THREADS_PATH}/${encodeURIComponent(id)}`;

export const SAVESPHERE_COPILOT_LIMITS = { questionChars: 2000, maxPassages: 20, maxThreads: 200, maxTurns: 50, titleChars: 80, claims: 40 } as const;

/** Why the Hub asked nothing of the model, or could not use the answer. A refusal is 409 with this as the envelope `reason`; the provider call log of a refused call stays empty except for `bad-answer` and the provider failures. */
export const SAVESPHERE_COPILOT_REFUSAL_REASONS = [
  'task-disabled', 'paused', 'no-provider', 'vault', 'never-cloud', 'spend-cap', 'circuit-open', 'timeout', 'provider-error', 'provider-refused', 'invalid-response', 'unsupported-slot', 'input-too-large', 'aborted',
  'no-sources', 'bad-answer', 'thread-full',
] as const;
export type SaveSphereCopilotRefusalReason = (typeof SAVESPHERE_COPILOT_REFUSAL_REASONS)[number];

const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });
const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN });
const Instant = Type.String({ minLength: 1, maxLength: 40 });
const Count = Type.Integer({ minimum: 0, maximum: 1_000_000 });
const Micro = Type.Integer({ minimum: 0, maximum: 1_000_000_000_000 });

/**
 * The scope filters (PD-258): a notebook, a collection, an item type (a built-in `builtin:<kind>` or an owner type id), a date range (an ISO date or instant, on the last-updated time) and "only this item and its links".
 * Every filter narrows; `onlyItemId` restricts to that item and the items it links to or is linked from.
 */
export const SaveSphereCopilotScope = Type.Object(
  {
    notebookId: Type.Optional(Id),
    collectionId: Type.Optional(Id),
    typeId: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
    dateFrom: Type.Optional(Instant),
    dateTo: Type.Optional(Instant),
    onlyItemId: Type.Optional(Id),
  },
  { additionalProperties: false },
);
export type SaveSphereCopilotScope = Static<typeof SaveSphereCopilotScope>;

export const SaveSphereCopilotAskRequest = Type.Object(
  {
    question: Type.String({ minLength: 1, maxLength: SAVESPHERE_COPILOT_LIMITS.questionChars }),
    threadId: Type.Optional(Id),
    scope: Type.Optional(SaveSphereCopilotScope),
    /** An unscoped question with no matching passage is answered from the model's own knowledge only when this is true (the answer is then labelled `general-knowledge`); otherwise 409 `no-sources`. */
    allowGeneralKnowledge: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);
export type SaveSphereCopilotAskRequest = Static<typeof SaveSphereCopilotAskRequest>;

export const SaveSphereCopilotPreviewRequest = Type.Object(
  { question: Type.String({ minLength: 1, maxLength: SAVESPHERE_COPILOT_LIMITS.questionChars }), threadId: Type.Optional(Id), scope: Type.Optional(SaveSphereCopilotScope) },
  { additionalProperties: false },
);
export type SaveSphereCopilotPreviewRequest = Static<typeof SaveSphereCopilotPreviewRequest>;

/** A citation: the item and the block (passage) that supports a claim. IDs only, plus the item's title for the owner's own screen; never passage text. */
export const SaveSphereCopilotCitation = Type.Object({ itemId: Id, blockId: Type.String({ minLength: 1, maxLength: 200 }), title: Type.String({ maxLength: 300 }), guestWritten: Type.Optional(Type.Boolean()) }, { additionalProperties: false });
export type SaveSphereCopilotCitation = Static<typeof SaveSphereCopilotCitation>;

export const SaveSphereCopilotClaim = Type.Object(
  {
    text: Type.String({ minLength: 1, maxLength: 600 }),
    /** Only the citations the Hub verified: a handle that did not map, or whose passage does not support the claim, is not here. */
    citations: Type.Array(SaveSphereCopilotCitation, { maxItems: 8 }),
    /** The claim cited something but no citation survived: shown without a citation and flagged. */
    unsupported: Type.Boolean(),
    /** Where the claim text first occurs in the answer, for marking it; null when it does not occur verbatim. */
    answerStart: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
    answerEnd: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
  },
  { additionalProperties: false },
);
export type SaveSphereCopilotClaim = Static<typeof SaveSphereCopilotClaim>;

export const SAVESPHERE_COPILOT_SOURCES = ['notes', 'general-knowledge'] as const;
export const SAVESPHERE_COPILOT_RETRIEVAL_MODES = ['hybrid', 'fts', 'semantic'] as const;

/** What was sent and what it cost: counts and closed names only. A local provider has no cost; a cloud one shows its estimate and the actual figure. */
export const SaveSphereCopilotDisclosure = Type.Object(
  {
    passageCount: Count,
    itemCount: Count,
    egress: strEnum(['local', 'cloud'] as const),
    providerId: Type.String({ maxLength: 64 }),
    model: Type.String({ maxLength: 128 }),
    estimatedCostMicroUsd: Type.Union([Micro, Type.Null()]),
    costMicroUsd: Micro,
    inputTokens: Count,
    outputTokens: Count,
  },
  { additionalProperties: false },
);
export type SaveSphereCopilotDisclosure = Static<typeof SaveSphereCopilotDisclosure>;

export const SaveSphereCopilotAskResponse = Type.Object(
  {
    threadId: Id,
    messageId: Id,
    /** The turn number in the thread, from 1. */
    turn: Type.Integer({ minimum: 1, maximum: SAVESPHERE_COPILOT_LIMITS.maxTurns }),
    /** The model's text as it wrote it, with links to items that were not retrieved replaced by their label. The client renders it with the closed Markdown subset. */
    answer: Type.String({ maxLength: 20_000 }),
    claims: Type.Array(SaveSphereCopilotClaim, { maxItems: SAVESPHERE_COPILOT_LIMITS.claims }),
    source: strEnum(SAVESPHERE_COPILOT_SOURCES),
    /** From the notes, with the model also saying part of it is general knowledge. */
    mixed: Type.Boolean(),
    hasUnsupported: Type.Boolean(),
    disclosure: SaveSphereCopilotDisclosure,
    /** How the passages were found (`fts` when the vector index was not usable) and why not. */
    retrievalMode: strEnum(SAVESPHERE_COPILOT_RETRIEVAL_MODES),
    degraded: Type.Union([Type.String({ maxLength: 40 }), Type.Null()]),
  },
  { additionalProperties: false },
);
export type SaveSphereCopilotAskResponse = Static<typeof SaveSphereCopilotAskResponse>;

export const SaveSphereCopilotPreviewItem = Type.Object({ itemId: Id, title: Type.String({ maxLength: 300 }), passages: Type.Integer({ minimum: 1, maximum: SAVESPHERE_COPILOT_LIMITS.maxPassages }) }, { additionalProperties: false });

export const SaveSphereCopilotPreviewResponse = Type.Object(
  {
    /** The items whose passages would be sent (the owner's own screen: ids and titles are fine). */
    items: Type.Array(SaveSphereCopilotPreviewItem, { maxItems: SAVESPHERE_COPILOT_LIMITS.maxPassages }),
    passageCount: Count,
    itemCount: Count,
    /** Passages found but left out of the prompt (over the count or the 24,000-token budget). */
    droppedPassages: Count,
    /** Items left out because they are marked never send to cloud and the provider is a cloud one. */
    excludedNeverCloud: Count,
    egress: Type.Union([strEnum(['local', 'cloud'] as const), Type.Null()]),
    providerId: Type.Union([Type.String({ maxLength: 64 }), Type.Null()]),
    model: Type.Union([Type.String({ maxLength: 128 }), Type.Null()]),
    estimatedInputTokens: Count,
    /** The broker's estimate for a cloud call; null for a local provider or a model with no price. */
    estimatedCostMicroUsd: Type.Union([Micro, Type.Null()]),
    cap: Type.Object(
      {
        monthlyCapMicroUsd: Micro,
        spentMicroUsd: Micro,
        remainingMicroUsd: Micro,
        /** True when the broker would not refuse the call for the cap (always true for a local provider). */
        allowed: Type.Boolean(),
      },
      { additionalProperties: false },
    ),
    /** Why an ask would be refused now (the task is off, paused, no provider, the cap, no sources), or null. */
    refusal: Type.Union([strEnum(SAVESPHERE_COPILOT_REFUSAL_REASONS), Type.Null()]),
    retrievalMode: strEnum(SAVESPHERE_COPILOT_RETRIEVAL_MODES),
    degraded: Type.Union([Type.String({ maxLength: 40 }), Type.Null()]),
  },
  { additionalProperties: false },
);
export type SaveSphereCopilotPreviewResponse = Static<typeof SaveSphereCopilotPreviewResponse>;

export const SaveSphereCopilotTurn = Type.Object(
  {
    id: Id,
    question: Type.String({ maxLength: SAVESPHERE_COPILOT_LIMITS.questionChars }),
    answer: Type.String({ maxLength: 20_000 }),
    claims: Type.Array(SaveSphereCopilotClaim, { maxItems: SAVESPHERE_COPILOT_LIMITS.claims }),
    source: strEnum(SAVESPHERE_COPILOT_SOURCES),
    mixed: Type.Boolean(),
    hasUnsupported: Type.Boolean(),
    passageCount: Count,
    itemCount: Count,
    at: Instant,
  },
  { additionalProperties: false },
);
export type SaveSphereCopilotTurn = Static<typeof SaveSphereCopilotTurn>;

export const SaveSphereCopilotThreadSummary = Type.Object(
  {
    id: Id,
    title: Type.String({ maxLength: 200 }),
    turns: Type.Integer({ minimum: 0, maximum: SAVESPHERE_COPILOT_LIMITS.maxTurns }),
    providerId: Type.String({ maxLength: 64 }),
    model: Type.String({ maxLength: 128 }),
    createdAt: Instant,
    updatedAt: Instant,
  },
  { additionalProperties: false },
);
export type SaveSphereCopilotThreadSummary = Static<typeof SaveSphereCopilotThreadSummary>;

export const SaveSphereCopilotThreadsResponse = Type.Object({ threads: Type.Array(SaveSphereCopilotThreadSummary, { maxItems: SAVESPHERE_COPILOT_LIMITS.maxThreads }) }, { additionalProperties: false });
export type SaveSphereCopilotThreadsResponse = Static<typeof SaveSphereCopilotThreadsResponse>;

export const SaveSphereCopilotThread = Type.Object(
  { ...SaveSphereCopilotThreadSummary.properties, messages: Type.Array(SaveSphereCopilotTurn, { maxItems: SAVESPHERE_COPILOT_LIMITS.maxTurns }) },
  { additionalProperties: false },
);
export type SaveSphereCopilotThread = Static<typeof SaveSphereCopilotThread>;

export const SaveSphereCopilotThreadParams = Type.Object({ id: Id }, { additionalProperties: false });
export type SaveSphereCopilotThreadParams = Static<typeof SaveSphereCopilotThreadParams>;

export const SaveSphereCopilotDeleteResponse = Type.Object({ deleted: Count }, { additionalProperties: false });
export type SaveSphereCopilotDeleteResponse = Static<typeof SaveSphereCopilotDeleteResponse>;

export const SaveSphereCopilotDeleteAllRequest = Type.Object({ confirm: Type.Literal(true) }, { additionalProperties: false });
export type SaveSphereCopilotDeleteAllRequest = Static<typeof SaveSphereCopilotDeleteAllRequest>;

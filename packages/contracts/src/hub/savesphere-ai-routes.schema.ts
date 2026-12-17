import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_PATH } from './savesphere-notes.schema.js';

/**
 * The SaveSphere AI settings, providers, keys, spend cap, usage ledger and disclosure routes (32-SS5, Milestone 1025, PD-252, PD-253, PD-263, PD-264). Nothing here calls a provider: the adapters arrive with Milestone 1026,
 * and with no provider configured every AI feature is absent and SaveSphere works unchanged. Every task is OFF and the monthly cloud cap is 0 until the owner changes them.
 *
 * Credential, route by route: OWNER only (owner cookie plus CSRF in the browser, owner bearer on desktop); a device token is 403, an ingest token or anything else 401, an anonymous request 401, and none of these routes is in
 * the gating allowlist. A replica never reads or sets any of it (PD-264: AI settings and keys are Hub-only and never visible to a guest). Adding or removing a provider, setting or clearing a key and changing the spend cap also
 * need step-up (the pattern of the IMAP password and the Cloudflare token); the settings read, the task and threshold update, the ledger, the usage and the disclosure do not. Audit events are the closed
 * `savesphere.ai-*` names of PD-263 and carry ids, counts and closed names only: never a key, a base URL, a prompt, a title or a model answer.
 *
 * - `GET  /ai/settings`        the settings: every task (enabled, provider, model), the providers (with `keyPresent`, never the key), the monthly cap, the auto-apply threshold, the global pause and `warnings`.
 * - `PUT  /ai/settings`        `{ tasks?, autoApplyThreshold?, paused?, organizeAutoFields? }` (at least one). Enabling a task needs a provider that exists; enabling a CLOUD task whose cap is 0 is allowed and the answer's `warnings` says no cloud call
 *                              runs until a cap is set. Audit `savesphere.ai-task-enabled|ai-task-disabled`.
 * - `POST /ai/providers`       adds a provider `{ id, kind, label, baseUrl?, models, confirmToken? }` (step-up). Audit `savesphere.ai-provider-added`. A `local-openai` base URL whose host is NOT loopback or a
 *                              private LAN address (RFC 1918, link-local, unique-local, loopback; names are resolved and EVERY address classified) is NOT added by the first call: the answer is 200
 *                              `{ status: 'confirmation-required', confirmToken, host, port, plaintext, ... }` naming the exact host, and nothing is written. The SAME request again with the `confirmToken` (single-use,
 *                              60 seconds, bound to this session, the provider id, the host and the port) adds it and records the host as the provider's `confirmedHost`; a missing, expired, used or foreign
 *                              token is 403 `confirmation-required`. A forbidden address (metadata, unspecified, multicast) or an unresolvable host is 400 and no confirmation can allow it. Anthropic has a fixed
 *                              address and takes no URL (PD-253).
 * - `DELETE /ai/providers/:id` removes it, its key, and turns off every task that used it (step-up). Audit `savesphere.ai-provider-removed`.
 * - `PUT  /ai/providers/:id/models` `{ models, prices? }` replaces a provider's model list and the owner's price estimates for them (step-up: a price changes what the spend cap estimates; Milestone 1033, additive).
 *                              Audit `savesphere.settings-changed`. A task that chose a model that is no longer listed forgets that model.
 * - `PUT  /ai/providers/:id/key`   `{ key }` stores the key as a Hub secret (step-up); the answer is presence only. Audit `savesphere.ai-key-set`.
 * - `DELETE /ai/providers/:id/key` clears it (step-up). Audit `savesphere.ai-key-cleared`.
 * - `PUT  /ai/cap`             `{ monthlyCapMicroUsd }` (step-up; 0 to 1,000,000,000,000). Audit `savesphere.ai-spend-cap-set`.
 * - `GET  /ai/ledger`          `?month=YYYY-MM&limit=` the usage ledger rows, newest first (counts, ids and micro-USD only).
 * - `GET  /ai/usage`           the month's totals by task and provider and the remaining cap.
 * - `GET  /ai/disclosure`      the plain-language disclosure of every task for local and cloud egress (one source for the settings panel and the ledger).
 */

export const HUB_SAVESPHERE_AI_PATH = `${HUB_SAVESPHERE_PATH}/ai`;
export const HUB_SAVESPHERE_AI_SETTINGS_PATH = `${HUB_SAVESPHERE_AI_PATH}/settings`;
export const HUB_SAVESPHERE_AI_PROVIDERS_PATH = `${HUB_SAVESPHERE_AI_PATH}/providers`;
export const HUB_SAVESPHERE_AI_CAP_PATH = `${HUB_SAVESPHERE_AI_PATH}/cap`;
export const HUB_SAVESPHERE_AI_LEDGER_PATH = `${HUB_SAVESPHERE_AI_PATH}/ledger`;
export const HUB_SAVESPHERE_AI_USAGE_PATH = `${HUB_SAVESPHERE_AI_PATH}/usage`;
export const HUB_SAVESPHERE_AI_DISCLOSURE_PATH = `${HUB_SAVESPHERE_AI_PATH}/disclosure`;
export const saveSphereAiProviderPath = (id: string): string => `${HUB_SAVESPHERE_AI_PROVIDERS_PATH}/${encodeURIComponent(id)}`;
/** The confirmation action of an outside-the-private-range local endpoint and its consequence class tags (the vocabulary of `@dude-devtools/domain` `ConsequenceClass`). */
export const SAVESPHERE_AI_ENDPOINT_CONFIRM_ACTION = 'savesphere.ai-local-endpoint';
export const SAVESPHERE_AI_ENDPOINT_CONSEQUENCE_CLASS = ['database-write'] as const;
export const saveSphereAiProviderModelsPath = (id: string): string => `${saveSphereAiProviderPath(id)}/models`;
export const saveSphereAiProviderKeyPath = (id: string): string => `${saveSphereAiProviderPath(id)}/key`;

/** The closed AI task list (the same names, in the same order, as `AI_TASKS` of `@dude-devtools/savesphere-ai`; a Hub spec holds the two equal). Each task is off until the owner enables it. */
export const SAVESPHERE_AI_TASKS = ['organization', 'summaries', 'copilot', 'cloud-recognition', 'transcription', 'embeddings', 'resurface-rank'] as const;
export type SaveSphereAiTask = (typeof SAVESPHERE_AI_TASKS)[number];
export const SAVESPHERE_AI_PROVIDER_KINDS = ['local-openai', 'anthropic'] as const;
export type SaveSphereAiProviderKind = (typeof SAVESPHERE_AI_PROVIDER_KINDS)[number];
export const SAVESPHERE_AI_EGRESS = ['local', 'cloud'] as const;
export const SAVESPHERE_AI_AUTO_APPLY_MIN = 0.5;
export const SAVESPHERE_AI_AUTO_APPLY_MAX = 0.99;
export const SAVESPHERE_AI_AUTO_APPLY_DEFAULT = 0.85;
/** 1,000,000 USD in micro-USD: the ceiling of the monthly cap. */
export const SAVESPHERE_AI_CAP_MAX_MICRO_USD = 1_000_000_000_000;
export const SAVESPHERE_AI_PROVIDERS_MAX = 10;
export const SAVESPHERE_AI_MODELS_MAX = 50;
export const SAVESPHERE_AI_LEDGER_LIMIT_MAX = 500;
/** What the Hub keeps: ledger rows for the newest 24 months, disclosure rows for the newest 5,000 calls. */
export const SAVESPHERE_AI_LEDGER_RETENTION_MONTHS = 24;
export const SAVESPHERE_AI_DISCLOSURE_RETENTION_ROWS = 5000;

/** 1,000 USD per million tokens, in micro-USD: the ceiling of a price estimate. */
export const SAVESPHERE_AI_PRICE_MAX_MICRO_USD = 1_000_000_000;

const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });
const ProviderId = Type.String({ pattern: '^[a-z0-9][a-z0-9_-]{0,47}$' });
const ModelId = Type.String({ minLength: 1, maxLength: 128 });
const Task = strEnum(SAVESPHERE_AI_TASKS);

export const SaveSphereAiProviderParams = Type.Object({ id: ProviderId }, { additionalProperties: false });
export type SaveSphereAiProviderParams = Static<typeof SaveSphereAiProviderParams>;

/** The owner's estimate for one model: integer micro-USD per one million tokens (the broker's cap estimate and the ledger use it; it is an estimate to match the owner's plan, never read from a provider). */
export const SaveSphereAiModelPrice = Type.Object(
  {
    inputMicroUsdPerMTok: Type.Integer({ minimum: 0, maximum: SAVESPHERE_AI_PRICE_MAX_MICRO_USD }),
    outputMicroUsdPerMTok: Type.Integer({ minimum: 0, maximum: SAVESPHERE_AI_PRICE_MAX_MICRO_USD }),
  },
  { additionalProperties: false },
);
export type SaveSphereAiModelPrice = Static<typeof SaveSphereAiModelPrice>;
/** Model id to the owner's price estimate. Only models the provider lists can have one. */
export const SaveSphereAiModelPrices = Type.Record(ModelId, SaveSphereAiModelPrice, { maxProperties: SAVESPHERE_AI_MODELS_MAX });
export type SaveSphereAiModelPrices = Static<typeof SaveSphereAiModelPrices>;

/** One configured provider. `egress` follows the kind (a local endpoint is `local`, Anthropic `cloud`); `keyPresent` is presence only; `adapterReady` says whether this Hub build has an adapter for it. */
export const SaveSphereAiProvider = Type.Object(
  {
    id: ProviderId,
    kind: strEnum(SAVESPHERE_AI_PROVIDER_KINDS),
    label: Type.String({ minLength: 1, maxLength: 80 }),
    baseUrl: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })),
    models: Type.Array(ModelId, { maxItems: SAVESPHERE_AI_MODELS_MAX, uniqueItems: true }),
    /** The prices a cloud provider's models are ESTIMATED at, by model id (Milestone 1033): the owner's edit, else the shipped catalog price of a known model; a model with neither has none and a cloud call with it is refused. Absent for a local provider (no cost). */
    prices: Type.Optional(SaveSphereAiModelPrices),
    /** The named host the owner confirmed for a base URL outside the private range (a local provider only). */
    confirmedHost: Type.Optional(Type.String({ minLength: 1, maxLength: 253 })),
    egress: strEnum(SAVESPHERE_AI_EGRESS),
    keyPresent: Type.Boolean(),
    adapterReady: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type SaveSphereAiProvider = Static<typeof SaveSphereAiProvider>;

export const SaveSphereAiProviderCreate = Type.Object(
  {
    id: ProviderId,
    kind: strEnum(SAVESPHERE_AI_PROVIDER_KINDS),
    label: Type.String({ minLength: 1, maxLength: 80 }),
    /** Required for a `local-openai` provider (http or https, no credentials in the URL); never accepted for `anthropic`. */
    baseUrl: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })),
    models: Type.Array(ModelId, { minItems: 1, maxItems: SAVESPHERE_AI_MODELS_MAX, uniqueItems: true }),
    /** The token of a `confirmation-required` answer, sent with the SAME request to confirm the named host. */
    confirmToken: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  },
  { additionalProperties: false },
);
export type SaveSphereAiProviderCreate = Static<typeof SaveSphereAiProviderCreate>;

/** The preview of a local endpoint outside the private range: nothing was written. Confirm by sending the same request with `confirmToken`. */
export const SaveSphereAiProviderConfirmation = Type.Object(
  {
    status: Type.Literal('confirmation-required'),
    confirmToken: Type.String({ minLength: 1, maxLength: 200 }),
    expiresAt: Type.String({ maxLength: 40 }),
    consequenceClass: Type.Array(Type.String({ maxLength: 40 }), { maxItems: 8 }),
    /** The exact host the confirmation names, as the guard compares it (lower-case, no brackets). */
    host: Type.String({ minLength: 1, maxLength: 253 }),
    port: Type.Integer({ minimum: 1, maximum: 65535 }),
    /** True for an `http` URL: the prompts would cross the network unencrypted. */
    plaintext: Type.Boolean(),
    summary: Type.String({ maxLength: 500 }),
  },
  { additionalProperties: false },
);
export type SaveSphereAiProviderConfirmation = Static<typeof SaveSphereAiProviderConfirmation>;
/** The answer of `POST /ai/providers`: the added provider, or the confirmation preview. */
export const SaveSphereAiProviderAddResponse = Type.Union([SaveSphereAiProvider, SaveSphereAiProviderConfirmation]);
export type SaveSphereAiProviderAddResponse = Static<typeof SaveSphereAiProviderAddResponse>;

/**
 * The field kinds the owner may let an organization proposal apply WITHOUT review (32-SS5, Milestone 1032, PD-257): the closed list of the apply layer's allowlist less `links` (an AI link is a derived link, drawn dashed
 * and never accepted automatically). The default is none; the setting is `organizeAutoFields` and `savesphere.ai:organizeAutoFields` in `SETTING_DEFINITIONS`.
 */
export const SAVESPHERE_ORGANIZE_AUTO_FIELD_KINDS = ['title', 'type_id', 'tags', 'notebook', 'properties'] as const;
export type SaveSphereOrganizeAutoFieldKind = (typeof SAVESPHERE_ORGANIZE_AUTO_FIELD_KINDS)[number];
const AutoFieldKinds = Type.Array(Type.Unsafe<SaveSphereOrganizeAutoFieldKind>({ type: 'string', enum: [...SAVESPHERE_ORGANIZE_AUTO_FIELD_KINDS] }), { maxItems: 5, uniqueItems: true });

export const SaveSphereAiTaskSetting = Type.Object(
  { enabled: Type.Boolean(), providerId: Type.Optional(ProviderId), model: Type.Optional(ModelId) },
  { additionalProperties: false },
);
export type SaveSphereAiTaskSetting = Static<typeof SaveSphereAiTaskSetting>;

export const SaveSphereAiSettings = Type.Object(
  {
    tasks: Type.Object({ organization: SaveSphereAiTaskSetting, summaries: SaveSphereAiTaskSetting, copilot: SaveSphereAiTaskSetting, 'cloud-recognition': SaveSphereAiTaskSetting, transcription: SaveSphereAiTaskSetting, embeddings: SaveSphereAiTaskSetting, 'resurface-rank': SaveSphereAiTaskSetting }, { additionalProperties: false }),
    providers: Type.Array(SaveSphereAiProvider, { maxItems: SAVESPHERE_AI_PROVIDERS_MAX }),
    monthlyCapMicroUsd: Type.Integer({ minimum: 0, maximum: SAVESPHERE_AI_CAP_MAX_MICRO_USD }),
    autoApplyThreshold: Type.Number({ minimum: SAVESPHERE_AI_AUTO_APPLY_MIN, maximum: SAVESPHERE_AI_AUTO_APPLY_MAX }),
    paused: Type.Boolean(),
    /** The field kinds an organization proposal may apply without review (Milestone 1032, PD-257); the default is none. Optional on the type so a client built before it still parses; the Hub always sends it. */
    organizeAutoFields: Type.Optional(AutoFieldKinds),
    /** Plain sentences the owner should read, for example that a cloud task is enabled while the cap is 0 so no cloud call will run. Empty when there is nothing to say. */
    warnings: Type.Array(Type.String({ maxLength: 300 }), { maxItems: 20 }),
  },
  { additionalProperties: false },
);
export type SaveSphereAiSettings = Static<typeof SaveSphereAiSettings>;

/** A partial update of one task: `providerId: null` and `model: null` clear the choice. */
export const SaveSphereAiTaskUpdate = Type.Object(
  {
    enabled: Type.Optional(Type.Boolean()),
    providerId: Type.Optional(Type.Union([ProviderId, Type.Null()])),
    model: Type.Optional(Type.Union([ModelId, Type.Null()])),
  },
  { additionalProperties: false, minProperties: 1 },
);
export type SaveSphereAiTaskUpdate = Static<typeof SaveSphereAiTaskUpdate>;

export const SaveSphereAiSettingsUpdate = Type.Object(
  {
    tasks: Type.Optional(Type.Object({ organization: Type.Optional(SaveSphereAiTaskUpdate), summaries: Type.Optional(SaveSphereAiTaskUpdate), copilot: Type.Optional(SaveSphereAiTaskUpdate), 'cloud-recognition': Type.Optional(SaveSphereAiTaskUpdate), transcription: Type.Optional(SaveSphereAiTaskUpdate), embeddings: Type.Optional(SaveSphereAiTaskUpdate), 'resurface-rank': Type.Optional(SaveSphereAiTaskUpdate) }, { additionalProperties: false, minProperties: 1 })),
    autoApplyThreshold: Type.Optional(Type.Number({ minimum: SAVESPHERE_AI_AUTO_APPLY_MIN, maximum: SAVESPHERE_AI_AUTO_APPLY_MAX })),
    paused: Type.Optional(Type.Boolean()),
    /** Replaces the whole set (Milestone 1032); `[]` turns every automatic field off. */
    organizeAutoFields: Type.Optional(AutoFieldKinds),
  },
  { additionalProperties: false, minProperties: 1 },
);
export type SaveSphereAiSettingsUpdate = Static<typeof SaveSphereAiSettingsUpdate>;

/** Replaces a provider's model list and price estimates (Milestone 1033). `prices` names only listed models; omitting it keeps the stored estimates of the models that stay. */
export const SaveSphereAiProviderModelsUpdate = Type.Object(
  { models: Type.Array(ModelId, { minItems: 1, maxItems: SAVESPHERE_AI_MODELS_MAX, uniqueItems: true }), prices: Type.Optional(SaveSphereAiModelPrices) },
  { additionalProperties: false },
);
export type SaveSphereAiProviderModelsUpdate = Static<typeof SaveSphereAiProviderModelsUpdate>;

/** The one request that carries a key. It is write-only: no response, audit row, log or error ever holds it. */
export const SaveSphereAiKeyRequest = Type.Object({ key: Type.String({ minLength: 8, maxLength: 512 }) }, { additionalProperties: false });
export type SaveSphereAiKeyRequest = Static<typeof SaveSphereAiKeyRequest>;

/** Presence only. */
export const SaveSphereAiKeyResponse = Type.Object({ providerId: ProviderId, keyPresent: Type.Boolean() }, { additionalProperties: false });
export type SaveSphereAiKeyResponse = Static<typeof SaveSphereAiKeyResponse>;

export const SaveSphereAiProviderRemoveResponse = Type.Object({ removed: Type.Literal(true), tasksDisabled: Type.Array(Task, { maxItems: 7 }) }, { additionalProperties: false });
export type SaveSphereAiProviderRemoveResponse = Static<typeof SaveSphereAiProviderRemoveResponse>;

export const SaveSphereAiCapRequest = Type.Object({ monthlyCapMicroUsd: Type.Integer({ minimum: 0, maximum: SAVESPHERE_AI_CAP_MAX_MICRO_USD }) }, { additionalProperties: false });
export type SaveSphereAiCapRequest = Static<typeof SaveSphereAiCapRequest>;
export const SaveSphereAiCapResponse = Type.Object({ monthlyCapMicroUsd: Type.Integer({ minimum: 0 }), warnings: Type.Array(Type.String({ maxLength: 300 }), { maxItems: 20 }) }, { additionalProperties: false });
export type SaveSphereAiCapResponse = Static<typeof SaveSphereAiCapResponse>;

export const SaveSphereAiLedgerQuery = Type.Object(
  { month: Type.Optional(Type.String({ pattern: '^[0-9]{4}-(0[1-9]|1[0-2])$' })), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: SAVESPHERE_AI_LEDGER_LIMIT_MAX })) },
  { additionalProperties: false },
);
export type SaveSphereAiLedgerQuery = Static<typeof SaveSphereAiLedgerQuery>;

export const SaveSphereAiLedgerRow = Type.Object(
  {
    id: Type.Integer({ minimum: 1 }),
    at: Type.Integer({ minimum: 0 }),
    month: Type.String({ pattern: '^[0-9]{4}-(0[1-9]|1[0-2])$' }),
    task: Task,
    providerId: Type.String({ minLength: 1, maxLength: 64 }),
    model: Type.String({ maxLength: 128 }),
    inputTokens: Type.Integer({ minimum: 0 }),
    outputTokens: Type.Integer({ minimum: 0 }),
    costMicroUsd: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);
export type SaveSphereAiLedgerRow = Static<typeof SaveSphereAiLedgerRow>;
export const SaveSphereAiLedgerResponse = Type.Object({ month: Type.String(), rows: Type.Array(SaveSphereAiLedgerRow, { maxItems: SAVESPHERE_AI_LEDGER_LIMIT_MAX }) }, { additionalProperties: false });
export type SaveSphereAiLedgerResponse = Static<typeof SaveSphereAiLedgerResponse>;

export const SaveSphereAiUsageGroup = Type.Object(
  { task: Task, providerId: Type.String({ minLength: 1, maxLength: 64 }), calls: Type.Integer({ minimum: 0 }), inputTokens: Type.Integer({ minimum: 0 }), outputTokens: Type.Integer({ minimum: 0 }), costMicroUsd: Type.Integer({ minimum: 0 }) },
  { additionalProperties: false },
);
export type SaveSphereAiUsageGroup = Static<typeof SaveSphereAiUsageGroup>;
export const SaveSphereAiUsageResponse = Type.Object(
  {
    month: Type.String({ pattern: '^[0-9]{4}-(0[1-9]|1[0-2])$' }),
    monthlyCapMicroUsd: Type.Integer({ minimum: 0 }),
    spentMicroUsd: Type.Integer({ minimum: 0 }),
    remainingMicroUsd: Type.Integer({ minimum: 0 }),
    groups: Type.Array(SaveSphereAiUsageGroup, { maxItems: 100 }),
    /**
     * The month's disclosure records by outcome (Milestone 1033, additive): `ok`, `failed` or a refusal as `refused:<code>`, with the number of calls. Counts and closed names only. Optional on the type so a client built
     * before it still parses; the Hub always sends it.
     */
    disclosures: Type.Optional(Type.Array(Type.Object({ outcome: Type.String({ minLength: 1, maxLength: 64 }), calls: Type.Integer({ minimum: 0 }) }, { additionalProperties: false }), { maxItems: 50 })),
  },
  { additionalProperties: false },
);
export type SaveSphereAiUsageResponse = Static<typeof SaveSphereAiUsageResponse>;

export const SaveSphereAiDisclosureEntry = Type.Object({ task: Task, local: Type.String({ maxLength: 600 }), cloud: Type.String({ maxLength: 900 }) }, { additionalProperties: false });
export const SaveSphereAiDisclosureResponse = Type.Object({ tasks: Type.Array(SaveSphereAiDisclosureEntry, { maxItems: 7 }) }, { additionalProperties: false });
export type SaveSphereAiDisclosureResponse = Static<typeof SaveSphereAiDisclosureResponse>;

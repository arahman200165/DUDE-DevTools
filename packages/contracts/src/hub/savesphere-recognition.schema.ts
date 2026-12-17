import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_PATH } from './savesphere-notes.schema.js';

/**
 * The recognition framework's owner routes (32-SS4, Milestone 983; PD-229, PD-230, PD-235, PD-236). Credential: the OWNER on every route (owner cookie with CSRF in the browser, owner bearer on desktop; a
 * device token is 403, an ingest token or anything else 401).
 *
 * - `GET  /api/v1/savesphere/recognition`                  the read model behind Settings > SaveSphere > Recognition: which engines exist and whether each is usable on this Hub, which one is active for OCR
 *                                                          and for ink and why, the settings, the cloud-provider slot and how many items still wait for text recognition. Read-only: no CSRF, no audit.
 * - `PUT  /api/v1/savesphere/recognition/settings`         changes the recognition language, the confidence threshold and the cloud settings (a partial body; only the fields sent change). Audit
 *                                                          `savesphere.settings-changed` (the setting names and the new values, which are numbers and words, never text).
 * - `POST /api/v1/savesphere/recognition/rerun/preview`    "Re-run recognition", step 1. Writes nothing; says how many items and pages hold text from an engine other than the active one and issues a
 *                                                          single-use, 60-second token bound to the session and to the exact state (the active engine and the counts). Step-up. 409 `unavailable` when no engine is installed.
 * - `POST /api/v1/savesphere/recognition/rerun`            step 2: the same token. Queues ONE `recognition.backfill` job in `rerun` mode (the job re-recognizes item by item; the text already stored stays
 *                                                          until a new result replaces it) and audits `savesphere.recognition-backfill-started`. Step-up.
 *
 * A new engine or a new engine version never re-runs anything by itself (PD-229): only this action does, and only after the preview. Vault items are never part of any count, any queue entry or any run (PD-138).
 */
export const HUB_SAVESPHERE_RECOGNITION_PATH = `${HUB_SAVESPHERE_PATH}/recognition`;
export const HUB_SAVESPHERE_RECOGNITION_SETTINGS_PATH = `${HUB_SAVESPHERE_RECOGNITION_PATH}/settings`;
export const HUB_SAVESPHERE_RECOGNITION_RERUN_PREVIEW_PATH = `${HUB_SAVESPHERE_RECOGNITION_PATH}/rerun/preview`;
export const HUB_SAVESPHERE_RECOGNITION_RERUN_PATH = `${HUB_SAVESPHERE_RECOGNITION_PATH}/rerun`;

/** The confirmation action of a re-run and its consequence class tags (the vocabulary of `@dude-devtools/domain` `ConsequenceClass`). */
export const SAVESPHERE_RECOGNITION_RERUN_ACTION = 'savesphere.recognition-rerun';
export const SAVESPHERE_RECOGNITION_RERUN_CONSEQUENCE_CLASS = ['database-write'] as const;

/** The two families of processor: OCR for images and pages, ink for strokes. */
export const SAVESPHERE_RECOGNITION_FAMILIES = ['ocr', 'ink'] as const;
export type SaveSphereRecognitionFamily = (typeof SAVESPHERE_RECOGNITION_FAMILIES)[number];

/** What an engine is on this Hub: `ready` (usable now), `not-installed` (no code is registered for it yet), `needs-consent`, `downloading` or `unavailable` (registered but its own check says no). */
export const SAVESPHERE_RECOGNITION_ENGINE_STATES = ['ready', 'not-installed', 'needs-consent', 'downloading', 'unavailable'] as const;
export type SaveSphereRecognitionEngineState = (typeof SAVESPHERE_RECOGNITION_ENGINE_STATES)[number];

/**
 * The disclosure the settings screen shows while the cloud slot has no usable provider (PD-229): nothing leaves the Hub. Once the AI broker's cloud-recognition task is on with a cloud provider, the status carries the broker's own
 * disclosure (`disclosureFor('cloud-recognition', 'cloud')`, one place) instead. Fixed text, so a client never composes its own claim.
 */
export const SAVESPHERE_RECOGNITION_CLOUD_DISCLOSURE =
  'Cloud text recognition is off. Text recognition runs on your own Hub and nothing is sent to a cloud service until you turn on the Cloud recognition AI task, choose a cloud provider with its key and set a monthly spend cap above zero. Vault items and items marked "never send to cloud" are never sent, and the monthly page cap below applies.';

/** The cloud recognition providers: `none`, or the AI broker's cloud-recognition task (32-SS5, Milestone 1031). Held equal to the persistence package's list by a spec. */
export const SAVESPHERE_RECOGNITION_CLOUD_PROVIDERS = ['none', 'broker'] as const;

const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });
const Count = Type.Integer({ minimum: 0 });

export const SaveSphereRecognitionEngine = Type.Object(
  {
    /** The stable processor id: `ocr.tesseract`, `ink.windows-ink`, `ink.tesseract`. */
    id: Type.String({ minLength: 1, maxLength: 64 }),
    family: strEnum(SAVESPHERE_RECOGNITION_FAMILIES),
    label: Type.String({ minLength: 1, maxLength: 80 }),
    state: strEnum(SAVESPHERE_RECOGNITION_ENGINE_STATES),
    /** The registered engine's version; null when none is registered. */
    version: Type.Union([Type.String({ minLength: 1, maxLength: 64 }), Type.Null()]),
    /** The engine the Hub uses now for its family. */
    active: Type.Boolean(),
    /** One fixed sentence: why it is, or is not, usable. */
    reason: Type.String({ maxLength: 200 }),
  },
  { additionalProperties: false },
);
export type SaveSphereRecognitionEngine = Static<typeof SaveSphereRecognitionEngine>;

export const SaveSphereRecognitionSettings = Type.Object(
  {
    language: strEnum(['en'] as const),
    /** 0.1 to 0.95. Pages below it are marked "low confidence". */
    confidenceThreshold: Type.Number({ minimum: 0.1, maximum: 0.95 }),
    cloudProvider: strEnum(SAVESPHERE_RECOGNITION_CLOUD_PROVIDERS),
    cloudMonthlyPageCap: Type.Integer({ minimum: 0, maximum: 100_000 }),
  },
  { additionalProperties: false },
);
export type SaveSphereRecognitionSettings = Static<typeof SaveSphereRecognitionSettings>;

export const SaveSphereRecognitionSettingsUpdate = Type.Object(
  {
    language: Type.Optional(strEnum(['en'] as const)),
    confidenceThreshold: Type.Optional(Type.Number({ minimum: 0.1, maximum: 0.95 })),
    cloudProvider: Type.Optional(strEnum(SAVESPHERE_RECOGNITION_CLOUD_PROVIDERS)),
    cloudMonthlyPageCap: Type.Optional(Type.Integer({ minimum: 0, maximum: 100_000 })),
  },
  { additionalProperties: false, minProperties: 1 },
);
export type SaveSphereRecognitionSettingsUpdate = Static<typeof SaveSphereRecognitionSettingsUpdate>;

export const SaveSphereRecognitionStatus = Type.Object(
  {
    engines: Type.Array(SaveSphereRecognitionEngine, { maxItems: 16 }),
    /** The processor id in use for each family; null when none is usable. */
    active: Type.Object({ ocr: Type.Union([Type.String({ maxLength: 64 }), Type.Null()]), ink: Type.Union([Type.String({ maxLength: 64 }), Type.Null()]) }, { additionalProperties: false }),
    /** Why that engine is the active one (Tesseract is the default OCR engine on every host, PD-229). */
    activeReason: Type.Object({ ocr: Type.String({ maxLength: 240 }), ink: Type.String({ maxLength: 240 }) }, { additionalProperties: false }),
    settings: SaveSphereRecognitionSettings,
    cloud: Type.Object(
      {
        /** The chosen provider setting. */
        provider: strEnum(SAVESPHERE_RECOGNITION_CLOUD_PROVIDERS),
        /** Whether the slot can send a page now: the AI broker has the cloud-recognition task on, a cloud provider with a vision or handwriting model, and a key. It says nothing about the caps. */
        available: Type.Boolean(),
        /** The fixed text above, or the broker's disclosure for the task once a provider is usable. */
        disclosure: Type.String({ maxLength: 600 }),
        /** The label of the AI provider the task uses, or null when none is usable. */
        providerLabel: Type.Optional(Type.Union([Type.String({ maxLength: 80 }), Type.Null()])),
        /** Pages sent in the current UTC month (the SS4 counter; a refused page is not counted). */
        pagesThisMonth: Type.Optional(Count),
      },
      { additionalProperties: false },
    ),
    /** Items (never vault items) that still carry the "awaiting text recognition" marker. */
    awaitingItems: Count,
  },
  { additionalProperties: false },
);
export type SaveSphereRecognitionStatus = Static<typeof SaveSphereRecognitionStatus>;

export const SaveSphereRecognitionRerunSummary = Type.Object(
  {
    action: Type.Literal(SAVESPHERE_RECOGNITION_RERUN_ACTION),
    /** The OCR engine the re-run would use, as `id@version`. */
    engine: Type.String({ minLength: 1, maxLength: 130 }),
    /** Items and pages whose stored text came from another engine or version. */
    items: Count,
    pages: Count,
    /** Items that still wait for text recognition and would be recognized by the same run. */
    awaitingItems: Count,
  },
  { additionalProperties: false },
);
export type SaveSphereRecognitionRerunSummary = Static<typeof SaveSphereRecognitionRerunSummary>;

export const SaveSphereRecognitionRerunPreview = Type.Object(
  {
    confirmToken: Type.String({ minLength: 1, maxLength: 256 }),
    expiresAt: Type.String({ minLength: 1, maxLength: 40 }),
    consequenceClass: Type.Array(Type.String({ maxLength: 32 }), { maxItems: 4 }),
    summary: SaveSphereRecognitionRerunSummary,
  },
  { additionalProperties: false },
);
export type SaveSphereRecognitionRerunPreview = Static<typeof SaveSphereRecognitionRerunPreview>;

export const SaveSphereRecognitionRerunRequest = Type.Object({ confirmToken: Type.String({ minLength: 1, maxLength: 256 }) }, { additionalProperties: false });
export type SaveSphereRecognitionRerunRequest = Static<typeof SaveSphereRecognitionRerunRequest>;

export const SaveSphereRecognitionRerunResponse = Type.Object(
  {
    /** The queue job (`recognition.backfill`); a re-run already queued for the same engine answers with the same job and `created: false`. */
    jobId: Type.String({ minLength: 1, maxLength: 64 }),
    created: Type.Boolean(),
    engine: Type.String({ minLength: 1, maxLength: 130 }),
  },
  { additionalProperties: false },
);
export type SaveSphereRecognitionRerunResponse = Static<typeof SaveSphereRecognitionRerunResponse>;

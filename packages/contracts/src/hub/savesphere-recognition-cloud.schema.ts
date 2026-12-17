import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_PATH, SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';

/**
 * Cloud recognition of one item through the AI broker (32-SS5, Milestone 1031; PD-229, PD-252, PD-254, PD-264). Credential: the OWNER on both routes (owner cookie with CSRF in the browser, owner bearer on desktop); a device
 * token is 403, an ingest token or anything else 401, and neither route is in the gating allowlist (a replica never steers any of it). Every answer is `Cache-Control: no-store`; a Hub with no cloud recognition service answers
 * 409 `unavailable`, an unknown, trashed or vault item is 404.
 *
 * - `POST /items/:id/recognize-cloud`  `{ mode?, dryRun? }`. Queues one `ai.recognize-cloud` job per page or image of the item that has no cloud result yet, up to what is left of the monthly page cap; the pages past the cap and
 *                                      every page of an item the owner or the vault refuses are counted in `refused` with the closed code, up front. It NEVER sends anything itself: the jobs run in the background and the broker (task
 *                                      enablement, spend cap, disclosure and ledger) has the last word on each page. `dryRun: true` computes the same answer and queues nothing (the confirm dialog's page count). Audit: the existing
 *                                      `savesphere.recognition-backfill-started` with `mode: 'cloud'` and counts, only when something was queued.
 * - `PUT  /items/:id/never-cloud`      `{ value }` sets or clears the per-item "never send to cloud" flag (PD-229). A flag set after a job was queued stops that job before the broker is called. A vault item has no flag (404). Audit
 *                                      `savesphere.settings-changed` (`setting: 'never-cloud'`, the item id and the value).
 */
export const saveSphereItemRecognizeCloudPath = (itemId: string): string => `${HUB_SAVESPHERE_PATH}/items/${encodeURIComponent(itemId)}/recognize-cloud`;
export const saveSphereItemNeverCloudPath = (itemId: string): string => `${HUB_SAVESPHERE_PATH}/items/${encodeURIComponent(itemId)}/never-cloud`;

/** The closed reasons a cloud page is refused. The Hub's `CLOUD_REFUSALS` is held equal to this list by a spec (and the web labels by another). */
export const SAVESPHERE_CLOUD_REFUSALS = ['no-provider', 'vault', 'never-cloud', 'page-cap', 'unsupported-kind', 'spend-cap'] as const;
export type SaveSphereCloudRefusal = (typeof SAVESPHERE_CLOUD_REFUSALS)[number];

/** `vision-ocr` reads printed text, `handwriting` reads handwritten pages; each uses its own broker slot. */
export const SAVESPHERE_CLOUD_RECOGNITION_MODES = ['vision-ocr', 'handwriting'] as const;
export type SaveSphereCloudRecognitionMode = (typeof SAVESPHERE_CLOUD_RECOGNITION_MODES)[number];

const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });
const Count = Type.Integer({ minimum: 0 });
const Id = Type.String({ minLength: 1, maxLength: 64, pattern: SAVESPHERE_ID_PATTERN });

export const SaveSphereCloudItemParams = Type.Object({ id: Id }, { additionalProperties: false });
export type SaveSphereCloudItemParams = Static<typeof SaveSphereCloudItemParams>;

export const SaveSphereRecognizeCloudRequest = Type.Object(
  { mode: Type.Optional(strEnum(SAVESPHERE_CLOUD_RECOGNITION_MODES)), dryRun: Type.Optional(Type.Boolean()) },
  { additionalProperties: false },
);
export type SaveSphereRecognizeCloudRequest = Static<typeof SaveSphereRecognizeCloudRequest>;

export const SaveSphereRecognizeCloudResponse = Type.Object(
  {
    dryRun: Type.Boolean(),
    mode: strEnum(SAVESPHERE_CLOUD_RECOGNITION_MODES),
    /** The label of the AI provider the pages would go to, or null when none is usable. */
    providerLabel: Type.Union([Type.String({ maxLength: 80 }), Type.Null()]),
    /** Pages and images of the item that cloud recognition could read. */
    pages: Count,
    /** Jobs queued (or, for a dry run, that would be queued). */
    queued: Count,
    /** Pages that already have a cloud result. */
    alreadyDone: Count,
    /** Pages refused up front, by closed code. */
    refused: Type.Array(Type.Object({ code: strEnum(SAVESPHERE_CLOUD_REFUSALS), pages: Count }, { additionalProperties: false }), { maxItems: 8 }),
    pagesThisMonth: Count,
    pageCap: Count,
    neverCloud: Type.Boolean(),
    /** The broker's disclosure for the task (what is sent and where), or the fixed "nothing leaves the Hub" text when no provider is usable. */
    disclosure: Type.String({ maxLength: 600 }),
  },
  { additionalProperties: false },
);
export type SaveSphereRecognizeCloudResponse = Static<typeof SaveSphereRecognizeCloudResponse>;

export const SaveSphereNeverCloudRequest = Type.Object({ value: Type.Boolean() }, { additionalProperties: false });
export type SaveSphereNeverCloudRequest = Static<typeof SaveSphereNeverCloudRequest>;

export const SaveSphereNeverCloudResponse = Type.Object({ itemId: Id, neverCloud: Type.Boolean() }, { additionalProperties: false });
export type SaveSphereNeverCloudResponse = Static<typeof SaveSphereNeverCloudResponse>;

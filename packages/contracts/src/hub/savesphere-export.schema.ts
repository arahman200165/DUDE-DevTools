import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_PATH, SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';

/**
 * The SaveSphere complete export (32-SS2, Milestone 885, PD-138, PD-178, PD-179). The owner asks the Hub for ONE package: a `.tar.gz` of Markdown per item,
 * the exact Yjs state of every note, every original file, a structure document (items, collections, tags, typed links, attachments), and a checksummed
 * manifest (the format is `@dude-devtools/savesphere` `export/format.ts`). History is not exported. Trashed items ARE exported, with their `trashedAt` flag.
 * Verified re-import of DUDE-DevTools's own package arrives with Milestone 886.
 *
 * Credential: the OWNER on every route (owner cookie with CSRF in the browser, owner bearer on desktop). A device token is 403, the Android vault token is 403
 * (the vault token opens vault routes only), an ingest token or anything else 401. Every response, errors and the download included, carries `Cache-Control: no-store`.
 *
 * - `POST   /export/preview`        counts, estimated bytes and the vault state; writes and audits nothing; issues a single-use 60-second token bound to the SESSION and to
 *                                   the choice (`includeVault`, and the vault item count when included).
 *                                   With `notebookId` (Milestone 1087) it counts and exports that notebook only: 404 for an unknown one, 400 with `includeVault`.
 * - `POST   /export`                starts the export (202, status `running`): that token, `includeVault`, and with the vault an `exportPassphrase`. STEP-UP is required when
 *                                   `includeVault` is true. One export runs at a time (409 `export-in-progress`); at most `SAVESPHERE_EXPORT_MAX_RETAINED` finished
 *                                   packages are kept (409 `export-limit`: delete one first). Audit `savesphere.export-created` (counts and bytes, when it finishes) and, with
 *                                   the vault, `savesphere.export-vault-included` (the item count and the part's size only).
 * - `GET    /export/jobs`           the jobs, newest first (expired packages are removed first).
 * - `GET    /export/jobs/:id`       one job (poll it while `running`).
 * - `GET    /export/jobs/:id/download`  the package, streamed; `Content-Disposition: attachment`, a strong `ETag` (the package SHA-256), `Accept-Ranges: bytes` and one `Range`.
 * - `DELETE /export/jobs/:id`       removes the package file and the job row. Audit `savesphere.export-deleted` (bytes and whether it held the vault part).
 *
 * The vault (PD-138, PD-178): excluded unless `includeVault` is true. Including it needs step-up, an UNLOCKED vault (409 `vault-locked`) and an `exportPassphrase`
 * (12 to 256 characters after NFKC and not trivially repetitive: 400 `weak-passphrase`). The vault items are decrypted in memory and re-encrypted under a key derived
 * from that passphrase (Argon2id, XChaCha20-Poly1305 frames); plaintext never touches disk, and the passphrase is never stored, logged or audited. An import needs it.
 * The packages are not backed up and are removed after `SAVESPHERE_EXPORT_RETENTION_DAYS` days.
 */
export const HUB_SAVESPHERE_EXPORT_PATH = `${HUB_SAVESPHERE_PATH}/export`;
export const HUB_SAVESPHERE_EXPORT_PATHS = {
  preview: `${HUB_SAVESPHERE_EXPORT_PATH}/preview`,
  create: HUB_SAVESPHERE_EXPORT_PATH,
  jobs: `${HUB_SAVESPHERE_EXPORT_PATH}/jobs`,
} as const;
export const saveSphereExportJobPath = (id: string): string => `${HUB_SAVESPHERE_EXPORT_PATHS.jobs}/${encodeURIComponent(id)}`;
export const saveSphereExportDownloadPath = (id: string): string => `${saveSphereExportJobPath(id)}/download`;

/** The confirmation action of an export and its consequence class tags (the vocabulary of `@dude-devtools/domain` `ConsequenceClass`). */
export const SAVESPHERE_EXPORT_ACTION = 'savesphere.export';
export const SAVESPHERE_EXPORT_CONSEQUENCE_CLASS = ['database-write', 'filesystem-write'] as const;
/** With the vault part: the package also carries the owner's secrets (re-encrypted under the export passphrase). */
export const SAVESPHERE_EXPORT_VAULT_CONSEQUENCE_CLASS = ['database-write', 'filesystem-write', 'secret-management'] as const;
/** Finished packages kept at once; a sixth export waits until one is deleted. */
export const SAVESPHERE_EXPORT_MAX_RETAINED = 5;
/** A finished package is removed this many days after it was made. */
export const SAVESPHERE_EXPORT_RETENTION_DAYS = 7;
export const SAVESPHERE_EXPORT_PASSPHRASE_MIN = 12;
export const SAVESPHERE_EXPORT_PASSPHRASE_MAX = 256;
export const SAVESPHERE_EXPORT_STATUSES = ['running', 'complete', 'failed'] as const;
export type SaveSphereExportStatus = (typeof SAVESPHERE_EXPORT_STATUSES)[number];

const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN });
const Instant = Type.String({ minLength: 1, maxLength: 40 });
const Count = Type.Integer({ minimum: 0 });
const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });

/** A notebook export (Milestone 1087): only this collection and its subtree. Never with the vault. */
const NotebookId = Type.Optional(Type.String({ pattern: SAVESPHERE_ID_PATTERN }));

export const SaveSphereExportPreviewRequest = Type.Object({ includeVault: Type.Optional(Type.Boolean()), notebookId: NotebookId }, { additionalProperties: false });
export type SaveSphereExportPreviewRequest = Static<typeof SaveSphereExportPreviewRequest>;

export const SaveSphereExportRequest = Type.Object(
  {
    includeVault: Type.Optional(Type.Boolean()),
    /** The same `notebookId` as the preview. */
    notebookId: NotebookId,
    /** Required with `includeVault`; refused without it. Never stored, logged or audited. */
    exportPassphrase: Type.Optional(Type.String({ minLength: 1, maxLength: 1024 })),
    confirmToken: Type.String({ minLength: 1, maxLength: 256 }),
  },
  { additionalProperties: false },
);
export type SaveSphereExportRequest = Static<typeof SaveSphereExportRequest>;

export const SaveSphereExportSummary = Type.Object({
  action: Type.String(),
  includeVault: Type.Boolean(),
  items: Count,
  notes: Count,
  files: Count,
  /** Items in the trash: included, with their flag. */
  trashedItems: Count,
  collections: Count,
  tags: Count,
  links: Count,
  attachments: Count,
  /** Distinct original files and their total size. */
  originals: Count,
  originalBytes: Count,
  /** The size of the notes' Markdown and exact states, uncompressed, estimated from the stored document bytes. */
  estimatedBytes: Count,
  /** The vault: where it is, and (readable while locked) how many items it holds; `included` is what this export would carry. */
  vault: Type.Object({ state: Type.String(), items: Count, trashed: Count, unlocked: Type.Boolean(), included: Count }),
  /** Whether an export is running now, finished packages kept and the cap. */
  running: Type.Boolean(),
  retained: Count,
  retainLimit: Count,
});
export type SaveSphereExportSummary = Static<typeof SaveSphereExportSummary>;

export const SaveSphereExportPreview = Type.Object({
  confirmToken: Type.String(),
  expiresAt: Type.String(),
  consequenceClass: Type.Array(Type.String()),
  summary: SaveSphereExportSummary,
});
export type SaveSphereExportPreview = Static<typeof SaveSphereExportPreview>;

export const SaveSphereExportJob = Type.Object({
  id: Id,
  status: strEnum(SAVESPHERE_EXPORT_STATUSES),
  createdAt: Instant,
  finishedAt: Type.Union([Instant, Type.Null()]),
  /** When a finished package is removed (created plus the retention). */
  expiresAt: Instant,
  includesVault: Type.Boolean(),
  items: Count,
  collections: Count,
  tags: Count,
  links: Count,
  attachments: Count,
  /** Parts in the package (not counting the manifest). */
  parts: Count,
  vaultItems: Count,
  /** The package size on disk. */
  bytes: Count,
  /** SHA-256 of the package file (also the download ETag); null until it is complete. */
  sha256: Type.Union([Type.String({ pattern: '^[0-9a-f]{64}$' }), Type.Null()]),
  /** The download name; null until it is complete. */
  fileName: Type.Union([Type.String(), Type.Null()]),
  /** A closed failure code (`interrupted`, `blob-missing`, `blob-corrupt`, `write-failed`, `vault-locked`, `vault-unreadable`, `failed`) when `status` is `failed`. */
  error: Type.Union([Type.String(), Type.Null()]),
});
export type SaveSphereExportJob = Static<typeof SaveSphereExportJob>;

export const SaveSphereExportJobsResponse = Type.Object({ jobs: Type.Array(SaveSphereExportJob), retainLimit: Count });
export type SaveSphereExportJobsResponse = Static<typeof SaveSphereExportJobsResponse>;

export const SaveSphereExportJobParams = Type.Object({ id: Type.String({ pattern: '^[A-Za-z0-9_-]{1,64}$' }) });
export type SaveSphereExportJobParams = Static<typeof SaveSphereExportJobParams>;

export const SaveSphereExportDeleteResponse = Type.Object({ deleted: Type.Boolean(), bytesFreed: Count });
export type SaveSphereExportDeleteResponse = Static<typeof SaveSphereExportDeleteResponse>;

/** The bytes of a package (the schema documents a stream, which bypasses the serializer). */
export const SaveSphereExportBytes = Type.Unsafe<Uint8Array>({ type: 'string', format: 'binary' });

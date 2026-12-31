import { createReadStream } from 'node:fs';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  HUB_SAVESPHERE_EXPORT_PATHS, SAVESPHERE_EXPORT_ACTION, SAVESPHERE_EXPORT_CONSEQUENCE_CLASS, SAVESPHERE_EXPORT_MAX_RETAINED, SAVESPHERE_EXPORT_VAULT_CONSEQUENCE_CLASS, SaveSphereErrorEnvelope,
  SaveSphereExportBytes, SaveSphereExportDeleteResponse, SaveSphereExportJob, SaveSphereExportJobParams, SaveSphereExportJobsResponse, SaveSphereExportPreview, SaveSphereExportPreviewRequest,
  SaveSphereExportRequest, parseStandbyRange,
} from '@dude-devtools/contracts/hub';
import type { HubErrorCode, SaveSphereErrorReason } from '@dude-devtools/contracts/hub';
import type { OwnerContext } from '../../auth/owner-auth.js';
import { isSteppedUp } from '../../auth/sessions.js';
import { ExportError, validateExportPassphrase } from '../../savesphere/export/export-service.js';
import type { ExportErrorCode, ExportService } from '../../savesphere/export/export-service.js';
import { VaultError } from '../../savesphere/vault/vault-types.js';
import type { VaultCaller } from '../../savesphere/vault/vault-types.js';
import { ConfirmationStore } from '../../security/confirmation-store.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, saveSphereFail } from './savesphere-route-support.js';
import { VAULT_FAILURES } from './savesphere-vault.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereExportRouteOptions {
  /** The owner session resolver (cookie or bearer). It refuses a device token and the Android vault token with 403. */
  requireOwner: Preparer;
  /** The export service, supplied by `run` once `savesphere.db` is open; without it every route answers 409 `unavailable`. */
  exports: () => ExportService | undefined;
  /** The Hub's single-use confirmation store (the preview issues a token, the start spends it) and its clock. */
  confirmations: ConfirmationStore;
  now: () => number;
}

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;
const DOWNLOAD_ERRORS = { ...ERRORS, 416: SaveSphereErrorEnvelope } as const;

/** The closed failure map of the export service onto the Hub's error envelope. */
export const EXPORT_FAILURES: Record<ExportErrorCode, { status: number; code: HubErrorCode; reason: SaveSphereErrorReason }> = {
  'in-progress': { status: 409, code: 'conflict', reason: 'export-in-progress' },
  'notebook-not-found': { status: 404, code: 'not-found', reason: 'not-found' },
  'scope-vault': { status: 400, code: 'bad-request', reason: 'invalid' },
  limit: { status: 409, code: 'conflict', reason: 'export-limit' },
  'passphrase-required': { status: 400, code: 'bad-request', reason: 'passphrase-required' },
  'passphrase-unexpected': { status: 400, code: 'bad-request', reason: 'invalid' },
  'weak-passphrase': { status: 400, code: 'bad-request', reason: 'weak-passphrase' },
  'not-found': { status: 404, code: 'not-found', reason: 'not-found' },
  'not-ready': { status: 409, code: 'conflict', reason: 'unavailable' },
};

/**
 * The SaveSphere export routes (32-SS2, Milestone 885, PD-178, PD-179). Contract: `@dude-devtools/contracts/hub` `savesphere-export.schema.ts`, which lists every route.
 * Credential: the OWNER only (owner cookie plus CSRF, or owner bearer). A device token and the Android vault token are 403 (`requireOwner`), an ingest token or
 * anything else 401. Every response carries `Cache-Control: no-store`, the download included (its ETag is the package hash, so a conditional request is honest).
 * The routes only translate: `ExportService` owns the rules, the single-use preview token follows the purge pattern (bound to the session and to the choice), and
 * an export that includes the vault needs step-up, an unlocked vault and an export passphrase that is never logged, audited or echoed back.
 */
export function registerSaveSphereExportRoutes(app: FastifyInstance, options: SaveSphereExportRouteOptions): void {
  const preHandler = options.requireOwner;
  const nostore = (reply: FastifyReply): void => void reply.header('Cache-Control', 'no-store');
  const unavailable = (reply: FastifyReply): FastifyReply => saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
  const ownerOf = (request: FastifyRequest): OwnerContext => request.owner as OwnerContext;

  function refuse(reply: FastifyReply, error: unknown): FastifyReply {
    if (error instanceof ExportError) {
      const failure = EXPORT_FAILURES[error.code];
      return saveSphereFail(reply, failure.status, failure.code, error.message, failure.reason);
    }
    if (error instanceof VaultError) {
      const failure = VAULT_FAILURES[error.code];
      return saveSphereFail(reply, failure.status, failure.code, error.message, failure.reason);
    }
    throw error;
  }

  /** The vault caller of this owner: the step-up proof is the session's own (a cookie's `steppedUpAt`; a bearer is always stepped up). */
  function callerOf(request: FastifyRequest): VaultCaller {
    const owner = ownerOf(request);
    const at = options.now();
    const actor = { kind: 'owner' as const, id: owner.ownerId };
    const verifiedAt = owner.kind === 'bearer' ? at : Date.parse(owner.session.steppedUpAt ?? '');
    return isSteppedUp(owner.session, at) && Number.isFinite(verifiedAt) ? { actor, stepUp: { kind: 'step-up', bindingId: owner.sessionHash, verifiedAt } } : { actor };
  }

  const withService = (reply: FastifyReply, work: (service: ExportService) => FastifyReply): FastifyReply => {
    nostore(reply);
    const service = options.exports();
    if (service === undefined) return unavailable(reply);
    try { return work(service); } catch (error) { return refuse(reply, error); }
  };

  // Every answer under the export carries `no-store`, including a request that fails validation before any handler runs and a 304.
  void app.register(async (scope) => {
    scope.addHook('onSend', async (_request, reply, payload) => {
      void reply.header('Cache-Control', 'no-store');
      return payload;
    });
    const typed = scope.withTypeProvider<TypeBoxTypeProvider>();

    typed.post(
      HUB_SAVESPHERE_EXPORT_PATHS.preview,
      { preHandler, schema: { body: SaveSphereExportPreviewRequest, response: { 200: SaveSphereExportPreview, ...ERRORS } } },
      async (request, reply) => withService(reply, (service) => {
        const includeVault = request.body.includeVault === true;
        const { notebookId } = request.body;
        const result = service.preview({ includeVault, ...(notebookId === undefined ? {} : { notebookId }) });
        const at = options.now();
        const confirmToken = options.confirmations.issue({ action: SAVESPHERE_EXPORT_ACTION, digest: result.digest, bindingId: ownerOf(request).sessionHash, now: at });
        return reply.code(200).send({
          confirmToken, expiresAt: ConfirmationStore.expiresAt(at), consequenceClass: [...(includeVault ? SAVESPHERE_EXPORT_VAULT_CONSEQUENCE_CLASS : SAVESPHERE_EXPORT_CONSEQUENCE_CLASS)],
          summary: { action: SAVESPHERE_EXPORT_ACTION, ...result.summary },
        });
      }),
    );

    typed.post(
      HUB_SAVESPHERE_EXPORT_PATHS.create,
      { preHandler, schema: { body: SaveSphereExportRequest, response: { 202: SaveSphereExportJob, ...ERRORS } } },
      async (request, reply) => withService(reply, (service) => {
        const { confirmToken, exportPassphrase, notebookId } = request.body;
        const includeVault = request.body.includeVault === true;
        if (includeVault) {
          // Step-up first: a session that cannot confirm the password learns nothing and spends no token.
          if (!isSteppedUp(ownerOf(request).session, options.now())) return saveSphereFail(reply, 403, 'step-up-required', 'Confirm your password to include the vault.', 'step-up-required');
          // Cheap request checks before the token is spent, so a typo in the passphrase does not cost a new preview.
          if (exportPassphrase === undefined) return saveSphereFail(reply, 400, 'bad-request', 'Including the vault needs an export passphrase.', 'passphrase-required');
          const weak = validateExportPassphrase(exportPassphrase);
          if (weak !== null) return saveSphereFail(reply, 400, 'bad-request', weak, 'weak-passphrase');
        } else if (exportPassphrase !== undefined) {
          return saveSphereFail(reply, 400, 'bad-request', 'An export passphrase is only for an export that includes the vault.', 'invalid');
        }
        // The token is spent on every attempt that gets this far; one for another choice, another session, a changed vault, a spent or expired one starts nothing.
        const verdict = options.confirmations.consumeDetailed({
          token: confirmToken, action: SAVESPHERE_EXPORT_ACTION, digest: service.digestFor(includeVault, notebookId), bindingId: ownerOf(request).sessionHash, now: options.now(),
        });
        if (verdict === 'invalid') return saveSphereFail(reply, 403, 'forbidden', 'The confirmation is missing, expired, already used or belongs to another export or session.', 'confirmation-required');
        if (verdict === 'digest-mismatch') return saveSphereFail(reply, 409, 'conflict', 'The vault changed since the preview. Preview the export again.', 'stale-plan');
        const { job } = service.start({ includeVault, ...(notebookId === undefined ? {} : { notebookId }), ...(exportPassphrase === undefined ? {} : { exportPassphrase }) }, callerOf(request));
        return reply.code(202).send(job);
      }),
    );

    typed.get(
      HUB_SAVESPHERE_EXPORT_PATHS.jobs,
      { preHandler, schema: { response: { 200: SaveSphereExportJobsResponse, ...ERRORS } } },
      async (_request, reply) => withService(reply, (service) => reply.code(200).send({ jobs: service.list(), retainLimit: SAVESPHERE_EXPORT_MAX_RETAINED })),
    );

    typed.get(
      `${HUB_SAVESPHERE_EXPORT_PATHS.jobs}/:id`,
      { preHandler, schema: { params: SaveSphereExportJobParams, response: { 200: SaveSphereExportJob, ...ERRORS } } },
      async (request, reply) => withService(reply, (service) => {
        const job = service.get(request.params.id);
        return job === undefined ? saveSphereFail(reply, 404, 'not-found', 'No export has that id.', 'not-found') : reply.code(200).send(job);
      }),
    );

    typed.delete(
      `${HUB_SAVESPHERE_EXPORT_PATHS.jobs}/:id`,
      { preHandler, schema: { params: SaveSphereExportJobParams, response: { 200: SaveSphereExportDeleteResponse, ...ERRORS } } },
      async (request, reply) => withService(reply, (service) => reply.code(200).send(service.delete(request.params.id, { kind: 'owner', id: ownerOf(request).ownerId }))),
    );

    typed.get(
      `${HUB_SAVESPHERE_EXPORT_PATHS.jobs}/:id/download`,
      { preHandler, schema: { params: SaveSphereExportJobParams, response: { 200: SaveSphereExportBytes, 206: SaveSphereExportBytes, ...DOWNLOAD_ERRORS } } },
      async (request, reply) => withService(reply, (service) => {
        const out: FastifyReply = reply;
        const file = service.download(request.params.id);
        const etag = `"${file.sha256}"`;
        void out.header('ETag', etag);
        const given = request.headers['if-none-match'];
        const tags = (Array.isArray(given) ? given.join(',') : given ?? '').split(',').map((tag) => tag.trim().replace(/^W\//, ''));
        if (tags.includes(etag) || tags.includes('*')) return out.code(304).send();
        const header = request.headers.range;
        const range = parseStandbyRange(Array.isArray(header) ? header.join(',') : header, file.size);
        if (range === 'unsatisfiable') {
          return out.code(416).header('Content-Range', `bytes */${file.size}`).send({ error: { code: 'bad-request', message: 'Only one satisfiable byte range is served.' } });
        }
        const start = range?.start ?? 0;
        const end = range?.end ?? file.size - 1;
        void out
          .code(range === null ? 200 : 206)
          .header('Content-Type', 'application/gzip')
          .header('Content-Disposition', `attachment; filename="${file.fileName}"`)
          .header('Accept-Ranges', 'bytes')
          .header('Content-Length', String(end - start + 1));
        if (range !== null) void out.header('Content-Range', `bytes ${start}-${end}/${file.size}`);
        // A stream bypasses the response serializer; the schema documents the bytes.
        return out.send(createReadStream(file.file, { start, end }));
      }),
    );
  });
}

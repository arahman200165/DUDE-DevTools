import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  HUB_SAVESPHERE_IMPORT_PATHS, SAVESPHERE_IMPORT_ACTION, SAVESPHERE_IMPORT_CONSEQUENCE_CLASS, SAVESPHERE_IMPORT_MAX_RETAINED, SAVESPHERE_IMPORT_VAULT_CONSEQUENCE_CLASS,
  SaveSphereErrorEnvelope, SaveSphereImportJob, SaveSphereImportJobParams, SaveSphereImportJobsResponse, SaveSphereImportPreview, SaveSphereImportPreviewRequest, SaveSphereImportRequest,
} from '@dude-devtools/contracts/hub';
import type { HubErrorCode, SaveSphereErrorReason } from '@dude-devtools/contracts/hub';
import type { OwnerContext } from '../../auth/owner-auth.js';
import { isSteppedUp } from '../../auth/sessions.js';
import { ImportError } from '../../savesphere/import/import-service.js';
import type { ImportErrorCode, ImportPrincipal, ImportService } from '../../savesphere/import/import-service.js';
import { VaultError } from '../../savesphere/vault/vault-types.js';
import type { VaultCaller } from '../../savesphere/vault/vault-types.js';
import { ConfirmationStore } from '../../security/confirmation-store.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, saveSphereFail } from './savesphere-route-support.js';
import { VAULT_FAILURES } from './savesphere-vault.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereImportRouteOptions {
  /** The owner session resolver (cookie or bearer). It refuses a device token and the Android vault token with 403. */
  requireOwner: Preparer;
  /** The import service, supplied by `run` once `savesphere.db` is open; without it every route answers 409 `unavailable`. */
  imports: () => ImportService | undefined;
  /** The Hub's single-use confirmation store (the preview issues a token, the start spends it) and its clock. */
  confirmations: ConfirmationStore;
  now: () => number;
}

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;

/** The closed failure map of the import service onto the Hub's error envelope. */
export const IMPORT_FAILURES: Record<ImportErrorCode, { status: number; code: HubErrorCode; reason: SaveSphereErrorReason }> = {
  'not-found': { status: 404, code: 'not-found', reason: 'not-found' },
  'upload-not-complete': { status: 409, code: 'conflict', reason: 'upload-not-complete' },
  'in-progress': { status: 409, code: 'conflict', reason: 'import-in-progress' },
  'library-not-empty': { status: 409, code: 'conflict', reason: 'library-not-empty' },
  'passphrase-required': { status: 400, code: 'bad-request', reason: 'passphrase-required' },
  'passphrase-unexpected': { status: 400, code: 'bad-request', reason: 'invalid' },
  refused: { status: 400, code: 'bad-request', reason: 'import-refused' },
};

/**
 * The SaveSphere import routes (32-SS2, Milestone 886, PD-178, PD-179). Contract: `@dude-devtools/contracts/hub` `savesphere-import.schema.ts`, which lists every route. Credential: the
 * OWNER only (owner cookie plus CSRF, or owner bearer); a device token and the Android vault token are 403 (`requireOwner`), an ingest token or anything else 401. Every response carries
 * `Cache-Control: no-store`. The routes only translate: `ImportService` owns the verification and every rule. The preview verifies the package and issues a single-use token bound to the
 * session and the package hash; the start ALWAYS needs step-up, then the cheap request checks, then the token. A refusal message names a closed reason code, never package content.
 */
export function registerSaveSphereImportRoutes(app: FastifyInstance, options: SaveSphereImportRouteOptions): void {
  const preHandler = options.requireOwner;
  const nostore = (reply: FastifyReply): void => void reply.header('Cache-Control', 'no-store');
  const unavailable = (reply: FastifyReply): FastifyReply => saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
  const ownerOf = (request: FastifyRequest): OwnerContext => request.owner as OwnerContext;
  const principalOf = (request: FastifyRequest): ImportPrincipal => ({ kind: 'owner', id: ownerOf(request).ownerId });

  function refuse(reply: FastifyReply, error: unknown): FastifyReply {
    if (error instanceof ImportError) {
      const failure = IMPORT_FAILURES[error.code];
      return saveSphereFail(reply, failure.status, failure.code, error.reason === undefined ? error.message : `${error.message} (${error.reason})`, failure.reason);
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

  const withService = async (reply: FastifyReply, work: (service: ImportService) => FastifyReply | Promise<FastifyReply>): Promise<FastifyReply> => {
    nostore(reply);
    const service = options.imports();
    if (service === undefined) return unavailable(reply);
    try { return await work(service); } catch (error) { return refuse(reply, error); }
  };

  // Every answer under the import carries `no-store`, including a request that fails validation before any handler runs.
  void app.register(async (scope) => {
    scope.addHook('onSend', async (_request, reply, payload) => {
      void reply.header('Cache-Control', 'no-store');
      return payload;
    });
    const typed = scope.withTypeProvider<TypeBoxTypeProvider>();

    typed.post(
      HUB_SAVESPHERE_IMPORT_PATHS.preview,
      { preHandler, schema: { body: SaveSphereImportPreviewRequest, response: { 200: SaveSphereImportPreview, ...ERRORS } } },
      async (request, reply) => withService(reply, async (service) => {
        const result = await service.preview(request.body.uploadId, principalOf(request));
        const at = options.now();
        const confirmToken = options.confirmations.issue({ action: SAVESPHERE_IMPORT_ACTION, digest: result.digest, bindingId: ownerOf(request).sessionHash, now: at });
        const vaultPart = result.summary.vault.present;
        return reply.code(200).send({
          confirmToken, expiresAt: ConfirmationStore.expiresAt(at), consequenceClass: [...(vaultPart ? SAVESPHERE_IMPORT_VAULT_CONSEQUENCE_CLASS : SAVESPHERE_IMPORT_CONSEQUENCE_CLASS)],
          summary: { action: SAVESPHERE_IMPORT_ACTION, ...result.summary },
        });
      }),
    );

    typed.post(
      HUB_SAVESPHERE_IMPORT_PATHS.create,
      { preHandler, schema: { body: SaveSphereImportRequest, response: { 202: SaveSphereImportJob, ...ERRORS } } },
      async (request, reply) => withService(reply, (service) => {
        const { confirmToken, uploadId, mode, exportPassphrase, skipVault } = request.body;
        // An import always needs step-up: a session that cannot confirm the password learns nothing and spends no token.
        if (!isSteppedUp(ownerOf(request).session, options.now())) return saveSphereFail(reply, 403, 'step-up-required', 'Confirm your password to import.', 'step-up-required');
        const principal = principalOf(request);
        const importRequest = {
          uploadId, ...(mode === undefined ? {} : { mode }), ...(exportPassphrase === undefined ? {} : { exportPassphrase }), ...(skipVault === undefined ? {} : { skipVault }),
        };
        const unconfirmed = (): FastifyReply => saveSphereFail(reply, 403, 'forbidden', 'The confirmation is missing, expired, already used or belongs to another package or session.', 'confirmation-required');
        // A spent or made-up token is answered as that, not by what the request checks find afterwards (a finished import releases its upload).
        if (!options.confirmations.isPending(confirmToken, options.now())) return unconfirmed();
        // Cheap request checks before the token is spent, so a typo or a library that is not empty does not cost a new preview.
        service.precheck(importRequest, callerOf(request), principal);
        const verdict = options.confirmations.consumeDetailed({
          token: confirmToken, action: SAVESPHERE_IMPORT_ACTION, digest: service.digestFor(uploadId, principal), bindingId: ownerOf(request).sessionHash, now: options.now(),
        });
        if (verdict === 'invalid') return unconfirmed();
        if (verdict === 'digest-mismatch') return saveSphereFail(reply, 409, 'conflict', 'The package changed since the preview. Preview the import again.', 'stale-plan');
        const { job } = service.start(importRequest, callerOf(request), principal);
        return reply.code(202).send(job);
      }),
    );

    typed.get(
      HUB_SAVESPHERE_IMPORT_PATHS.jobs,
      { preHandler, schema: { response: { 200: SaveSphereImportJobsResponse, ...ERRORS } } },
      async (_request, reply) => withService(reply, (service) => reply.code(200).send({ jobs: service.list(), retainLimit: SAVESPHERE_IMPORT_MAX_RETAINED })),
    );

    typed.get(
      `${HUB_SAVESPHERE_IMPORT_PATHS.jobs}/:id`,
      { preHandler, schema: { params: SaveSphereImportJobParams, response: { 200: SaveSphereImportJob, ...ERRORS } } },
      async (request, reply) => withService(reply, (service) => {
        const job = service.get(request.params.id);
        return job === undefined ? saveSphereFail(reply, 404, 'not-found', 'No import has that id.', 'not-found') : reply.code(200).send(job);
      }),
    );
  });
}

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Db } from '@dude-devtools/sqlite-store';
import {
  HUB_SAVESPHERE_VAULT_PATHS, SAVESPHERE_VAULT_BODY_LIMIT, SAVESPHERE_VAULT_DESTROY_ACTION, SAVESPHERE_VAULT_DESTROY_CONSEQUENCE_CLASS, SAVESPHERE_VAULT_TOKEN_SCOPE,
  SaveSphereErrorEnvelope, SaveSphereVaultCopyRequest, SaveSphereVaultCopyResponse, SaveSphereVaultCreateResponse, SaveSphereVaultDestroyPreview, SaveSphereVaultDestroyRequest,
  SaveSphereVaultDestroyResponse, SaveSphereVaultMovePreview, SaveSphereVaultMovePreviewRequest, SaveSphereVaultMoveRequest, SaveSphereVaultMoveResponse, SaveSphereVaultEmptyRequest, SaveSphereVaultIdParams, SaveSphereVaultItem, SaveSphereVaultItemCreateRequest, SaveSphereVaultItemSummary,
  SaveSphereVaultItemUpdateRequest, SaveSphereVaultListQuery, SaveSphereVaultListResponse, SaveSphereVaultLockRequest, SaveSphereVaultLockResponse, SaveSphereVaultRevisionParams,
  SaveSphereVaultRevisionsResponse, SaveSphereVaultRotateResponse, SaveSphereVaultSearchRequest, SaveSphereVaultStatus, SaveSphereVaultTokenRequest, SaveSphereVaultTokenResponse,
  SaveSphereVaultUnlockRecoveryRequest, SaveSphereVaultUnlockRequest, SaveSphereVaultUpdateResponse, VAULT_TOKEN_PREFIX,
  SAVESPHERE_VAULT_FILE_CHUNK_BODY_LIMIT, SAVESPHERE_VAULT_FILE_DELETE_ACTION, SaveSphereVaultFile, SaveSphereVaultFileBeginRequest, SaveSphereVaultFileBeginResponse, SaveSphereVaultFileChunk,
  SaveSphereVaultFileChunkAck, SaveSphereVaultFileChunkParams, SaveSphereVaultFileDeletePreview, SaveSphereVaultFileDeleteResponse, SaveSphereVaultFileListResponse, SaveSphereVaultFileParams,
} from '@dude-devtools/contracts/hub';
import type { HubErrorCode, SaveSphereErrorReason } from '@dude-devtools/contracts/hub';
import type { OwnerContext } from '../../auth/owner-auth.js';
import { checkOwnerPassword } from '../../auth/owner-password-check.js';
import { STEP_UP_WINDOW_MS, isSteppedUp } from '../../auth/sessions.js';
import { mintVaultToken, resolveVaultToken } from '../../auth/vault-tokens.js';
import { getDevice } from '../../devices/registry.js';
import type { SaveSphereActor } from '../../savesphere/context.js';
import type { VaultMoveService } from '../../savesphere/vault/move-service.js';
import type { VaultService } from '../../savesphere/vault/vault-service.js';
import { SaveSphereError } from '../../savesphere/context.js';
import { VaultError } from '../../savesphere/vault/vault-types.js';
import type { VaultCaller, VaultErrorCode } from '../../savesphere/vault/vault-types.js';
import { audit } from '../../security/audit.js';
import { classifyCredential } from '../../security/request-guard.js';
import { withPrincipalLimit } from '../../security/rate-limit.js';
import type { RateLimiter } from '../../security/rate-limit.js';
import { checkThrottleKeys, lockedReply, recordFailureKeys, recordSuccessKeys, throttleKeys } from '../../security/throttle.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, saveSphereFail, saveSphereRefuse } from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereVaultRouteOptions {
  /** `dude-devtools.db`: the vault token table, the owner password and its throttle counters, and the audit log. */
  db: Db;
  now: () => number;
  /** The owner session resolver (cookie or bearer; it refuses a device token or a vault token with 403). */
  requireOwner: Preparer;
  /** The device token resolver, used ONLY by `POST /vault/token`. */
  requireDevice: Preparer;
  limiter: RateLimiter;
  /** The vault service, supplied by `run` once `savesphere.db` is open and a machine key store exists; without it every route answers 409 `unavailable`. */
  vault: () => VaultService | undefined;
  /** Moving a library item into the vault (Milestone 1088); owner only. */
  move?: () => VaultMoveService | undefined;
}

/** Who a vault request acts as, after authentication (`request.vaultAccess`). */
export interface VaultAccess {
  kind: 'owner-cookie' | 'owner-bearer' | 'vault-token';
  caller: VaultCaller;
  /** The owner session hash (owner credentials) or `null` (a vault token). */
  sessionHash: string | null;
}

declare module 'fastify' {
  interface FastifyRequest { vaultAccess?: VaultAccess; vaultTokenId?: string }
}

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;
const THROTTLED = { ...ERRORS, 423: SaveSphereErrorEnvelope } as const;

/** The closed failure map of the vault service (Milestone 882) onto the Hub's error envelope. `locked` is 409 `vault-locked`, NOT the 423 `locked` of a password lockout. */
export const VAULT_FAILURES: Record<VaultErrorCode, { status: number; code: HubErrorCode; reason: SaveSphereErrorReason }> = {
  'no-vault': { status: 404, code: 'not-found', reason: 'no-vault' },
  exists: { status: 409, code: 'conflict', reason: 'vault-exists' },
  locked: { status: 409, code: 'conflict', reason: 'vault-locked' },
  'recovery-required': { status: 409, code: 'conflict', reason: 'recovery-required' },
  'step-up-required': { status: 403, code: 'step-up-required', reason: 'step-up-required' },
  'invalid-recovery-key': { status: 403, code: 'forbidden', reason: 'invalid-recovery-key' },
  invalid: { status: 400, code: 'bad-request', reason: 'invalid' },
  'not-found': { status: 404, code: 'not-found', reason: 'not-found' },
  'limit-exceeded': { status: 400, code: 'bad-request', reason: 'limit-exceeded' },
  'confirmation-required': { status: 403, code: 'forbidden', reason: 'confirmation-required' },
  'stale-plan': { status: 409, code: 'conflict', reason: 'stale-plan' },
};

const DESKTOP_PLATFORMS: readonly string[] = ['windows', 'macos', 'linux'];

/** A locked-out `POST /vault/token` is audited at most once per device per this long (the throttle still counts every attempt). */
export const VAULT_TOKEN_DENIED_AUDIT_MIN_MS = 60_000;
const AUDIT_MEMORY_MAX = 1024;

/**
 * The SaveSphere vault routes (32-SS2, Milestone 883, PD-156, PD-175, PD-176, PD-177). Contracts: `@dude-devtools/contracts/hub` `savesphere-vault.schema.ts`, which lists every
 * route, its credential and its refusals. The routes only translate: `VaultService` owns every rule, the encryption, the idle lock, the audit rows of its own
 * operations (ids, counts and field names only) and the single-use destroy token.
 *
 * Credentials. The owner session (cookie plus CSRF, or owner bearer) on every route but `token`; the Android VAULT TOKEN (`dvt_`) on the routes that list it
 * (`TOKEN_ROUTES` below: status, unlock, lock, items, revisions, search, copy) and refused 403 on create, unlock-recovery, rotate and destroy; a DEVICE TOKEN on
 * `POST /vault/token` only. A vault token is refused 403 on every owner route outside the vault (`auth/owner-auth.ts`) and a device token 403 here. The vault
 * token's lifetime is bounded (default 10 minutes, at most 15), it is per device (a new mint revokes the old one), and its minting IS the step-up of `unlock`:
 * the service gets a proof whose `bindingId` is `vault-token:<token id>` and whose `verifiedAt` is the mint time, so it can unlock only within the first
 * `STEP_UP_WINDOW_MS` of its life and the app mints again (password again) to unlock later. The owner bearer is always stepped up, like on the purge routes; a
 * cookie session is stepped up for five minutes after sign-in or `POST /auth/step-up`.
 *
 * Every response (success, refusal and a request that fails validation) carries `Cache-Control: no-store`. A vault item never appears in `/items`, `/search`, `/feed`
 * or the replica routes, and these routes never return an ordinary item.
 *
 * Throttling. `POST /vault/token` re-verifies the owner password through `checkOwnerPassword`, the same throttle keys as the owner login and step-up (so the phone
 * cannot get a second set of guesses and every wrong password counts against the owner's lockout). A wrong recovery key at `unlock-recovery` counts against the
 * `recovery-code` throttle. Both answer 423 `locked` with `Retry-After` while locked out.
 *
 * Audit. The service writes `savesphere.vault-*` (through the `savesphere.db` outbox). `POST /vault/token` writes `savesphere.vault-token-minted` (device id, token id,
 * lifetime) and `savesphere.vault-token-denied` (device id and a closed reason: `wrong-password`, `locked-out`, `unavailable`); never the password, the token or its hash.
 */
export function registerSaveSphereVaultRoutes(app: FastifyInstance, options: SaveSphereVaultRouteOptions): void {
  const { db, now } = options;
  const deniedAt = new Map<string, number>();

  const sendError = (reply: FastifyReply, status: number, code: HubErrorCode, message: string, reason?: SaveSphereErrorReason): FastifyReply =>
    saveSphereFail(reply, status, code, message, reason);
  const unavailable = (reply: FastifyReply): FastifyReply => sendError(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');

  /** Builds the vault caller of an authenticated owner: the step-up proof is the session's own (a cookie's `steppedUpAt`; a bearer is always stepped up). */
  const ownerAccess = (owner: OwnerContext): VaultAccess => {
    const at = now();
    const actor: SaveSphereActor = { kind: 'owner', id: owner.ownerId };
    const proven = isSteppedUp(owner.session, at);
    const verifiedAt = owner.kind === 'bearer' ? at : Date.parse(owner.session.steppedUpAt ?? '');
    const caller: VaultCaller = proven && Number.isFinite(verifiedAt) ? { actor, stepUp: { kind: 'step-up', bindingId: owner.sessionHash, verifiedAt } } : { actor };
    return { kind: owner.kind === 'bearer' ? 'owner-bearer' : 'owner-cookie', caller, sessionHash: owner.sessionHash };
  };

  /**
   * The vault authenticator. `allowToken` false is for the owner-only routes: a vault token there is 403, not 401. The principal rate limit is keyed by the token
   * id for a token (an owner session is already metered by `requireOwner`).
   */
  const requireVaultAccess = (allowToken: boolean): Preparer => withPrincipalLimit(options.limiter, async (request, reply) => {
    const credential = classifyCredential(request);
    const raw = credential.kind === 'bearer' && !credential.conflict ? credential.bearerToken : undefined;
    if (raw !== undefined && raw.startsWith(VAULT_TOKEN_PREFIX)) {
      if (!allowToken) return sendError(reply, 403, 'forbidden', 'A vault credential cannot do that. Use the owner session.');
      const token = resolveVaultToken(db, raw, now());
      if (token === null) return sendError(reply, 401, 'unauthorized', 'Authentication is required.');
      request.vaultAccess = {
        kind: 'vault-token',
        caller: { actor: { kind: 'device', id: token.deviceId }, stepUp: { kind: 'step-up', bindingId: `vault-token:${token.tokenId}`, verifiedAt: token.issuedAt } },
        sessionHash: null,
      };
      request.vaultTokenId = token.tokenId;
      return undefined;
    }
    const denied = await options.requireOwner(request, reply);
    if (denied !== undefined) return denied;
    request.vaultAccess = ownerAccess(request.owner as OwnerContext);
    return undefined;
  }, (request) => (request.vaultTokenId === undefined ? undefined : `vault:${request.vaultTokenId}`));

  /**
   * `client: 'desktop'` (Milestone 1043, PD-263): only a VAULT TOKEN whose device is a desktop PLATFORM (`windows`, `macos`, `linux`) may say it; an Android phone, a browser or an owner session may not (400 `invalid`).
   * Returns the device id to audit, or `undefined` after answering 400.
   */
  const desktopClaim = (request: FastifyRequest, reply: FastifyReply): string | undefined => {
    const access = request.vaultAccess as VaultAccess;
    const actor = access.caller.actor;
    const platform = access.kind === 'vault-token' && actor.kind === 'device' ? getDevice(db, actor.id ?? '')?.platform : undefined;
    if (actor.kind !== 'device' || platform === undefined || !DESKTOP_PLATFORMS.includes(platform)) {
      sendError(reply, 400, 'bad-request', 'Only the desktop app can say it is the desktop app.', 'invalid');
      return undefined;
    }
    return actor.id;
  };

  const anyCaller = requireVaultAccess(true);
  const ownerOnly = requireVaultAccess(false);

  /** Runs `work` on the vault service: 409 `unavailable` without one, the closed failure map for a `VaultError`, anything else is a 500. */
  const run = (reply: FastifyReply, work: (vault: VaultService) => FastifyReply): FastifyReply => {
    const vault = options.vault();
    if (vault === undefined) return unavailable(reply);
    try {
      return work(vault);
    } catch (error) {
      if (!(error instanceof VaultError)) throw error;
      const failure = VAULT_FAILURES[error.code];
      return sendError(reply, failure.status, failure.code, error.message, failure.reason);
    }
  };

  const runMove = async (reply: FastifyReply, work: (move: VaultMoveService) => Promise<FastifyReply>): Promise<FastifyReply> => {
    const move = options.move?.();
    if (move === undefined) return unavailable(reply);
    try {
      return await work(move);
    } catch (error) {
      if (error instanceof SaveSphereError) return saveSphereRefuse(reply, error);
      if (!(error instanceof VaultError)) throw error;
      const failure = VAULT_FAILURES[error.code];
      return sendError(reply, failure.status, failure.code, error.message, failure.reason);
    }
  };

  const callerOf = (request: FastifyRequest): VaultCaller => (request.vaultAccess as VaultAccess).caller;
  const actorOf = (request: FastifyRequest): SaveSphereActor => callerOf(request).actor;
  const ipOf = (request: FastifyRequest): string => request.ip || 'unknown';

  // Every answer under the vault carries `no-store`, including a request that fails validation before any handler runs.
  void app.register(async (scope) => {
    scope.addHook('onSend', async (_request, reply, payload) => {
      void reply.header('Cache-Control', 'no-store');
      return payload;
    });
    const typed = scope.withTypeProvider<TypeBoxTypeProvider>();

    typed.post(
      HUB_SAVESPHERE_VAULT_PATHS.movePreview,
      { preHandler: ownerOnly, schema: { body: SaveSphereVaultMovePreviewRequest, response: { 200: SaveSphereVaultMovePreview, ...ERRORS } } },
      async (request, reply) => runMove(reply, async (move) => reply.code(200).send(await move.preview(callerOf(request), request.body.itemId))),
    );

    typed.post(
      HUB_SAVESPHERE_VAULT_PATHS.move,
      { preHandler: ownerOnly, schema: { body: SaveSphereVaultMoveRequest, response: { 200: SaveSphereVaultMoveResponse, ...ERRORS } } },
      async (request, reply) => runMove(reply, async (move) => {
        const moved = await move.apply(callerOf(request), request.body);
        app.saveSphereDocSockets?.endItem(request.body.itemId);
        return reply.code(200).send(moved);
      }),
    );

    // ---- state ---------------------------------------------------------------------------------------------------------------------------------------

    typed.get(
      HUB_SAVESPHERE_VAULT_PATHS.status,
      { preHandler: anyCaller, schema: { response: { 200: SaveSphereVaultStatus, ...ERRORS } } },
      async (_request, reply) => run(reply, (vault) => reply.code(200).send(vault.status())),
    );

    typed.post(
      HUB_SAVESPHERE_VAULT_PATHS.create,
      { preHandler: ownerOnly, schema: { body: SaveSphereVaultEmptyRequest, response: { 200: SaveSphereVaultCreateResponse, ...ERRORS } } },
      async (request, reply) => run(reply, (vault) => reply.code(200).send(vault.create(callerOf(request)))),
    );

    typed.post(
      HUB_SAVESPHERE_VAULT_PATHS.unlock,
      { preHandler: anyCaller, schema: { body: SaveSphereVaultUnlockRequest, response: { 200: SaveSphereVaultStatus, ...ERRORS } } },
      async (request, reply) => {
        const desktopId = request.body.client === 'desktop' ? desktopClaim(request, reply) : undefined;
        if (request.body.client === 'desktop' && desktopId === undefined) return reply;
        return run(reply, (vault) => {
          const status = vault.unlock(callerOf(request));
          // Written only after the service opened (or already had open) the vault: ids, a count and nothing else.
          if (desktopId !== undefined) {
            const at = now();
            audit(db, { event: 'savesphere.vault-desktop-unlock', outcome: 'success', actorKind: 'device', actorId: desktopId, ip: ipOf(request), detail: { deviceId: desktopId, items: status.items }, now: at });
          }
          return reply.code(200).send(status);
        });
      },
    );

    typed.post(
      HUB_SAVESPHERE_VAULT_PATHS.unlockRecovery,
      { preHandler: ownerOnly, schema: { body: SaveSphereVaultUnlockRecoveryRequest, response: { 200: SaveSphereVaultStatus, ...THROTTLED } } },
      async (request, reply) => {
        const keys = throttleKeys['recovery-code'](ipOf(request));
        const decision = checkThrottleKeys(db, keys, now());
        if (!decision.allowed) return lockedReply(reply, decision.retryAfterMs);
        if (options.vault() === undefined) return unavailable(reply);
        let wrong = false;
        const answer = run(reply, (vault) => {
          try {
            const status = vault.unlockWithRecovery(callerOf(request), request.body.recoveryKey);
            return reply.code(200).send(status);
          } catch (error) {
            if (error instanceof VaultError && error.code === 'invalid-recovery-key') wrong = true;
            throw error;
          }
        });
        if (wrong) recordFailureKeys(db, keys, now());
        else if (reply.statusCode === 200) recordSuccessKeys(db, keys);
        return answer;
      },
    );

    typed.post(
      HUB_SAVESPHERE_VAULT_PATHS.lock,
      { preHandler: anyCaller, schema: { body: SaveSphereVaultLockRequest, response: { 200: SaveSphereVaultLockResponse, ...ERRORS } } },
      async (request, reply) => {
        const { client, reason } = request.body;
        if (reason !== undefined && client !== 'desktop') return sendError(reply, 400, 'bad-request', 'A lock reason is only for the desktop app.', 'invalid');
        const desktopId = client === 'desktop' ? desktopClaim(request, reply) : undefined;
        if (client === 'desktop' && desktopId === undefined) return reply;
        return run(reply, (vault) => {
          const wasUnlocked = vault.lock(actorOf(request));
          if (desktopId !== undefined) {
            audit(db, { event: 'savesphere.vault-desktop-lock', outcome: 'success', actorKind: 'device', actorId: desktopId, ip: ipOf(request), detail: { deviceId: desktopId, wasUnlocked, reason: reason ?? 'manual' }, now: now() });
          }
          return reply.code(200).send({ wasUnlocked, status: vault.status() });
        });
      },
    );

    // ---- items ---------------------------------------------------------------------------------------------------------------------------------------

    typed.post(
      HUB_SAVESPHERE_VAULT_PATHS.items,
      { preHandler: anyCaller, bodyLimit: SAVESPHERE_VAULT_BODY_LIMIT, schema: { body: SaveSphereVaultItemCreateRequest, response: { 201: SaveSphereVaultItem, ...ERRORS } } },
      async (request, reply) => run(reply, (vault) => reply.code(201).send(vault.createItem(actorOf(request), { type: request.body.type, title: request.body.title, fields: request.body.fields ?? {} }))),
    );

    typed.get(
      HUB_SAVESPHERE_VAULT_PATHS.items,
      { preHandler: anyCaller, schema: { querystring: SaveSphereVaultListQuery, response: { 200: SaveSphereVaultListResponse, ...ERRORS } } },
      async (request, reply) => run(reply, (vault) => reply.code(200).send({ items: vault.listItems({ trashed: request.query.trashed === 'true' }) })),
    );

    typed.get(
      `${HUB_SAVESPHERE_VAULT_PATHS.items}/:id`,
      { preHandler: anyCaller, schema: { params: SaveSphereVaultIdParams, response: { 200: SaveSphereVaultItem, ...ERRORS } } },
      async (request, reply) => run(reply, (vault) => reply.code(200).send(vault.getItem(actorOf(request), request.params.id))),
    );

    typed.patch(
      `${HUB_SAVESPHERE_VAULT_PATHS.items}/:id`,
      { preHandler: anyCaller, bodyLimit: SAVESPHERE_VAULT_BODY_LIMIT, schema: { params: SaveSphereVaultIdParams, body: SaveSphereVaultItemUpdateRequest, response: { 200: SaveSphereVaultUpdateResponse, ...ERRORS } } },
      async (request, reply) => run(reply, (vault) => {
        const { title, fields, basedOnRevision } = request.body;
        return reply.code(200).send(vault.updateItem(actorOf(request), request.params.id, {
          ...(title === undefined ? {} : { title }), ...(fields === undefined ? {} : { fields }), ...(basedOnRevision === undefined ? {} : { basedOnRevision }),
        }));
      }),
    );

    typed.post(
      `${HUB_SAVESPHERE_VAULT_PATHS.items}/:id/trash`,
      { preHandler: anyCaller, schema: { params: SaveSphereVaultIdParams, body: SaveSphereVaultEmptyRequest, response: { 200: SaveSphereVaultItemSummary, ...ERRORS } } },
      async (request, reply) => run(reply, (vault) => reply.code(200).send(vault.trashItem(actorOf(request), request.params.id))),
    );

    typed.post(
      `${HUB_SAVESPHERE_VAULT_PATHS.items}/:id/restore`,
      { preHandler: anyCaller, schema: { params: SaveSphereVaultIdParams, body: SaveSphereVaultEmptyRequest, response: { 200: SaveSphereVaultItemSummary, ...ERRORS } } },
      async (request, reply) => run(reply, (vault) => reply.code(200).send(vault.restoreItem(actorOf(request), request.params.id))),
    );

    typed.get(
      `${HUB_SAVESPHERE_VAULT_PATHS.items}/:id/revisions`,
      { preHandler: anyCaller, schema: { params: SaveSphereVaultIdParams, response: { 200: SaveSphereVaultRevisionsResponse, ...ERRORS } } },
      async (request, reply) => run(reply, (vault) => reply.code(200).send({ revisions: vault.listRevisions(request.params.id) })),
    );

    typed.get(
      `${HUB_SAVESPHERE_VAULT_PATHS.items}/:id/revisions/:revision`,
      { preHandler: anyCaller, schema: { params: SaveSphereVaultRevisionParams, response: { 200: SaveSphereVaultItem, ...ERRORS } } },
      async (request, reply) => run(reply, (vault) => reply.code(200).send(vault.getRevision(actorOf(request), request.params.id, Number(request.params.revision)))),
    );

    typed.post(
      HUB_SAVESPHERE_VAULT_PATHS.search,
      { preHandler: anyCaller, schema: { body: SaveSphereVaultSearchRequest, response: { 200: SaveSphereVaultListResponse, ...ERRORS } } },
      async (request, reply) => run(reply, (vault) => reply.code(200).send({
        items: vault.search(request.body.q, { ...(request.body.trashed === undefined ? {} : { trashed: request.body.trashed }), ...(request.body.limit === undefined ? {} : { limit: request.body.limit }) }),
      })),
    );

    typed.post(
      `${HUB_SAVESPHERE_VAULT_PATHS.items}/:id/copy`,
      { preHandler: anyCaller, schema: { params: SaveSphereVaultIdParams, body: SaveSphereVaultCopyRequest, response: { 200: SaveSphereVaultCopyResponse, ...ERRORS } } },
      async (request, reply) => run(reply, (vault) => reply.code(200).send(vault.copySecret(actorOf(request), request.params.id, request.body.field))),
    );

    // ---- files (Milestone 1088): the same credentials as the items ------------------------------------------------------------------------------------------

    const files = `${HUB_SAVESPHERE_VAULT_PATHS.items}/:id/files`;

    typed.post(
      files,
      { preHandler: anyCaller, schema: { params: SaveSphereVaultIdParams, body: SaveSphereVaultFileBeginRequest, response: { 201: SaveSphereVaultFileBeginResponse, ...ERRORS } } },
      async (request, reply) => run(reply, (vault) => reply.code(201).send(vault.beginFile(actorOf(request), request.params.id, request.body))),
    );

    typed.get(
      files,
      { preHandler: anyCaller, schema: { params: SaveSphereVaultIdParams, response: { 200: SaveSphereVaultFileListResponse, ...ERRORS } } },
      async (request, reply) => run(reply, (vault) => reply.code(200).send({ files: vault.listFiles(request.params.id) })),
    );

    typed.put(
      `${files}/:fileId/chunks/:index`,
      { preHandler: anyCaller, bodyLimit: SAVESPHERE_VAULT_FILE_CHUNK_BODY_LIMIT, schema: { params: SaveSphereVaultFileChunkParams, body: SaveSphereVaultFileChunk, response: { 200: SaveSphereVaultFileChunkAck, ...ERRORS } } },
      async (request, reply) => run(reply, (vault) => {
        const index = Number(request.params.index);
        vault.putFileChunk(actorOf(request), request.params.id, request.params.fileId, index, Buffer.from(request.body.data, 'base64'));
        return reply.code(200).send({ index });
      }),
    );

    typed.get(
      `${files}/:fileId/chunks/:index`,
      { preHandler: anyCaller, schema: { params: SaveSphereVaultFileChunkParams, response: { 200: SaveSphereVaultFileChunk, ...ERRORS } } },
      async (request, reply) => run(reply, (vault) => reply.code(200).send({
        data: Buffer.from(vault.getFileChunk(actorOf(request), request.params.id, request.params.fileId, Number(request.params.index))).toString('base64'),
      })),
    );

    typed.post(
      `${files}/:fileId/complete`,
      { preHandler: anyCaller, schema: { params: SaveSphereVaultFileParams, body: SaveSphereVaultEmptyRequest, response: { 200: SaveSphereVaultFile, ...ERRORS } } },
      async (request, reply) => run(reply, (vault) => reply.code(200).send(vault.completeFile(actorOf(request), request.params.id, request.params.fileId))),
    );

    typed.post(
      `${files}/:fileId/delete/preview`,
      { preHandler: anyCaller, schema: { params: SaveSphereVaultFileParams, body: SaveSphereVaultEmptyRequest, response: { 200: SaveSphereVaultFileDeletePreview, ...ERRORS } } },
      async (request, reply) => run(reply, (vault) => reply.code(200).send({
        ...vault.previewFileDelete(callerOf(request), request.params.id, request.params.fileId), action: SAVESPHERE_VAULT_FILE_DELETE_ACTION, consequenceClass: ['database-write'],
      })),
    );

    typed.post(
      `${files}/:fileId/delete`,
      { preHandler: anyCaller, schema: { params: SaveSphereVaultFileParams, body: SaveSphereVaultDestroyRequest, response: { 200: SaveSphereVaultFileDeleteResponse, ...ERRORS } } },
      async (request, reply) => run(reply, (vault) => {
        vault.applyFileDelete(callerOf(request), request.params.id, request.params.fileId, request.body.confirmToken);
        return reply.code(200).send({ deleted: true });
      }),
    );

    // ---- key management and destroy (owner only) -----------------------------------------------------------------------------------------------------

    typed.post(
      HUB_SAVESPHERE_VAULT_PATHS.rotate,
      { preHandler: ownerOnly, schema: { body: SaveSphereVaultEmptyRequest, response: { 200: SaveSphereVaultRotateResponse, ...ERRORS } } },
      async (request, reply) => run(reply, (vault) => reply.code(200).send(vault.rotate(callerOf(request)))),
    );

    // The Destructive-Action Contract (consequence class database-write and filesystem-write): the preview changes and audits nothing and issues a single-use,
    // 60-second token bound to the session and to the exact vault contents; the apply needs step-up and that token.
    typed.post(
      HUB_SAVESPHERE_VAULT_PATHS.destroyPreview,
      { preHandler: ownerOnly, schema: { body: SaveSphereVaultEmptyRequest, response: { 200: SaveSphereVaultDestroyPreview, ...ERRORS } } },
      async (request, reply) => run(reply, (vault) => {
        const preview = vault.previewDestroy(callerOf(request));
        return reply.code(200).send({ ...preview, action: SAVESPHERE_VAULT_DESTROY_ACTION, consequenceClass: [...SAVESPHERE_VAULT_DESTROY_CONSEQUENCE_CLASS] });
      }),
    );

    typed.post(
      HUB_SAVESPHERE_VAULT_PATHS.destroy,
      { preHandler: ownerOnly, schema: { body: SaveSphereVaultDestroyRequest, response: { 200: SaveSphereVaultDestroyResponse, ...ERRORS } } },
      async (request, reply) => run(reply, (vault) => reply.code(200).send(vault.applyDestroy(callerOf(request), request.body.confirmToken))),
    );

    // ---- the Android vault token (PD-177) --------------------------------------------------------------------------------------------------------------

    const noteDenied = (request: FastifyRequest, reason: 'wrong-password' | 'locked-out' | 'unavailable'): void => {
      const deviceId = request.device!.deviceId;
      const at = now();
      if (reason === 'locked-out') {
        const key = `${deviceId}:${reason}`;
        const last = deniedAt.get(key);
        if (last !== undefined && at - last < VAULT_TOKEN_DENIED_AUDIT_MIN_MS) return;
        deniedAt.delete(key);
        if (deniedAt.size >= AUDIT_MEMORY_MAX) deniedAt.delete(deniedAt.keys().next().value as string);
        deniedAt.set(key, at);
      }
      audit(db, { event: 'savesphere.vault-token-denied', outcome: 'denied', actorKind: 'device', actorId: deviceId, ip: ipOf(request), detail: { deviceId, reason }, now: at });
    };

    typed.post(
      HUB_SAVESPHERE_VAULT_PATHS.token,
      { preHandler: options.requireDevice, schema: { body: SaveSphereVaultTokenRequest, response: { 200: SaveSphereVaultTokenResponse, ...THROTTLED } } },
      async (request, reply) => {
        const deviceId = request.device!.deviceId;
        if (options.vault() === undefined) {
          noteDenied(request, 'unavailable');
          return unavailable(reply);
        }
        // The owner password, through the same throttled check as the owner login and step-up (a reply was sent when it fails).
        if (await checkOwnerPassword({ db, now }, request, reply, request.body.password, { kind: 'device', id: deviceId })) {
          noteDenied(request, reply.statusCode === 423 ? 'locked-out' : 'wrong-password');
          return reply;
        }
        const at = now();
        const minted = mintVaultToken(db, { deviceId, now: at, ...(request.body.ttlSeconds === undefined ? {} : { ttlSeconds: request.body.ttlSeconds }) });
        audit(db, {
          event: 'savesphere.vault-token-minted', outcome: 'success', actorKind: 'device', actorId: deviceId, ip: ipOf(request),
          detail: { deviceId, credentialId: minted.tokenId, ttlSeconds: Math.round((minted.expiresAt - at) / 1000) }, now: at,
        });
        const unlockUntil = Math.min(minted.expiresAt, minted.issuedAt + STEP_UP_WINDOW_MS);
        return reply.code(200).send({
          token: minted.token, scope: SAVESPHERE_VAULT_TOKEN_SCOPE, expiresAt: new Date(minted.expiresAt).toISOString(), unlockUntil: new Date(unlockUntil).toISOString(),
        });
      },
    );
  });
}

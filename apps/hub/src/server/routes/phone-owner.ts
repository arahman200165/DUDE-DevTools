import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Db } from '@dude-devtools/sqlite-store';
import {
  ErrorEnvelope, HUB_PHONE_OWNER_PATHS, OkResponse, PhoneOwnerSignInRequest, PhoneOwnerSignInResponse, PhoneOwnerStepUpRequest, PhoneOwnerStepUpResponse,
  PhoneOwnerTokenRequest, PhoneOwnerTokenResponse, PhoneSignInListResponse, PhoneSignInParams,
} from '@dude-devtools/contracts/hub';
import { getOwner } from '../../auth/owner.js';
import type { OwnerContext } from '../../auth/owner-auth.js';
import { checkOwnerPassword } from '../../auth/owner-password-check.js';
import {
  exchangePhoneSecret, isAndroidPhone, listPhoneSignIns, mintPhoneSignIn, revokePhoneSignIn, revokePhoneSignInsForDevice, stepUpPhoneToken,
} from '../../auth/phone-owner.js';
import { STEP_UP_WINDOW_MS } from '../../auth/sessions.js';
import { audit } from '../../security/audit.js';
import { checkThrottleKeys, lockedReply, recordFailureKeys, recordSuccessKeys, throttleKeys } from '../../security/throttle.js';
import { envelope } from '../errors.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface PhoneOwnerRouteOptions {
  db: Db;
  now: () => number;
  requireOwner: Preparer;
  requireDevice: Preparer;
}

const ipOf = (request: FastifyRequest): string => request.ip || 'unknown';
const ERRORS = { 400: ErrorEnvelope, 401: ErrorEnvelope, 403: ErrorEnvelope, 404: ErrorEnvelope, 423: ErrorEnvelope } as const;

/**
 * Android owner sign-in (PD-283). Credential types: device token (`sign-in` with the password, `token` with the stored secret, `sign-out`), phone owner token (`step-up`, with the password),
 * owner cookie or bearer session (list and revoke from Devices). Audit details carry credential and device ids only.
 */
export function registerPhoneOwnerRoutes(app: FastifyInstance, options: PhoneOwnerRouteOptions): void {
  const { db, now } = options;
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const nostore = (reply: FastifyReply): void => void reply.header('Cache-Control', 'no-store');
  const iso = (ms: number): string => new Date(ms).toISOString();
  const notAPhone = (reply: FastifyReply): FastifyReply => reply.code(403).send(envelope('forbidden', 'Only an enrolled Android phone can sign in this way.'));

  typed.post(
    HUB_PHONE_OWNER_PATHS.signIn,
    { preHandler: options.requireDevice, schema: { body: PhoneOwnerSignInRequest, response: { 200: PhoneOwnerSignInResponse, ...ERRORS } } },
    async (request, reply) => {
      nostore(reply);
      const deviceId = request.device!.deviceId;
      if (!isAndroidPhone(db, deviceId)) return notAPhone(reply);
      if (await checkOwnerPassword({ db, now }, request, reply, request.body.password, { kind: 'device', id: deviceId })) return reply;
      const owner = getOwner(db);
      if (owner === null) return reply.code(401).send(envelope('unauthorized', 'Authentication is required.'));
      const at = now();
      const minted = mintPhoneSignIn(db, { deviceId, ownerId: owner.ownerId, persist: request.body.persist, now: at });
      audit(db, {
        event: 'owner.phone-signed-in', outcome: 'success', actorKind: 'owner', actorId: owner.ownerId, ip: ipOf(request),
        detail: { deviceId, credentialId: minted.credentialId, stored: request.body.persist }, now: at,
      });
      return reply.code(200).send({
        secret: minted.secret, credentialExpiresAt: iso(minted.credentialExpiresAt), accessToken: minted.token, expiresAt: iso(minted.expiresAt),
        steppedUpUntil: iso(at + STEP_UP_WINDOW_MS), owner: { ownerId: owner.ownerId, displayName: owner.displayName },
      });
    },
  );

  typed.post(
    HUB_PHONE_OWNER_PATHS.token,
    { preHandler: options.requireDevice, config: { authLimited: true }, schema: { body: PhoneOwnerTokenRequest, response: { 200: PhoneOwnerTokenResponse, ...ERRORS } } },
    async (request, reply) => {
      nostore(reply);
      const deviceId = request.device!.deviceId;
      // The password bucket is not used: a refused stale secret must never lock the owner's password. The secret is 256 random bits, so this bounds noise, not guessing.
      const keys = throttleKeys['device-challenge'](ipOf(request));
      const decision = checkThrottleKeys(db, keys, now());
      if (!decision.allowed) return lockedReply(reply, decision.retryAfterMs);
      const at = now();
      const exchanged = exchangePhoneSecret(db, { deviceId, secret: request.body.secret, now: at });
      const owner = getOwner(db);
      if (exchanged === null || owner === null) {
        recordFailureKeys(db, keys, at);
        audit(db, { event: 'auth.failure', outcome: 'failure', actorKind: 'device', actorId: deviceId, ip: ipOf(request), detail: { kind: 'phone-sign-in' }, now: at });
        return reply.code(401).send(envelope('unauthorized', 'This phone is no longer signed in. Enter your password again.'));
      }
      recordSuccessKeys(db, keys);
      audit(db, { event: 'owner.phone-token-issued', outcome: 'success', actorKind: 'owner', actorId: owner.ownerId, ip: ipOf(request), detail: { deviceId, credentialId: exchanged.credentialId }, now: at });
      return reply.code(200).send({
        accessToken: exchanged.token, expiresAt: iso(exchanged.expiresAt), credentialExpiresAt: iso(exchanged.credentialExpiresAt),
        owner: { ownerId: owner.ownerId, displayName: owner.displayName },
      });
    },
  );

  typed.post(
    HUB_PHONE_OWNER_PATHS.stepUp,
    { preHandler: options.requireOwner, schema: { body: PhoneOwnerStepUpRequest, response: { 200: PhoneOwnerStepUpResponse, ...ERRORS } } },
    async (request, reply) => {
      nostore(reply);
      const ctx = request.owner as OwnerContext;
      if (ctx.phone === undefined) return reply.code(403).send(envelope('forbidden', 'This is the phone\'s password entry.'));
      if (await checkOwnerPassword({ db, now }, request, reply, request.body.password, { kind: 'owner', id: ctx.ownerId })) return reply;
      const at = now();
      const until = stepUpPhoneToken(db, ctx.sessionHash, at);
      audit(db, { event: 'owner.step-up', outcome: 'success', actorKind: 'owner', actorId: ctx.ownerId, ip: ipOf(request), detail: { kind: 'phone', deviceId: ctx.deviceId }, now: at });
      return reply.code(200).send({ ok: true, steppedUpUntil: iso(until) });
    },
  );

  typed.post(
    HUB_PHONE_OWNER_PATHS.signOut,
    { preHandler: options.requireDevice, schema: { response: { 200: OkResponse, ...ERRORS } } },
    async (request, reply) => {
      nostore(reply);
      const deviceId = request.device!.deviceId;
      for (const credentialId of revokePhoneSignInsForDevice(db, deviceId, now())) {
        audit(db, { event: 'owner.phone-signed-out', outcome: 'success', actorKind: 'device', actorId: deviceId, ip: ipOf(request), detail: { deviceId, credentialId }, now: now() });
      }
      return reply.code(200).send({ ok: true });
    },
  );

  typed.get(
    HUB_PHONE_OWNER_PATHS.list,
    { preHandler: options.requireOwner, schema: { response: { 200: PhoneSignInListResponse, ...ERRORS } } },
    async (_request, reply) => {
      nostore(reply);
      return reply.code(200).send(listPhoneSignIns(db, now()));
    },
  );

  // One step, like ending a single session: it only removes access, and the phone can sign in again with the password.
  typed.post(
    `${HUB_PHONE_OWNER_PATHS.list}/:credentialId/revoke`,
    { preHandler: options.requireOwner, schema: { params: PhoneSignInParams, response: { 200: OkResponse, ...ERRORS } } },
    async (request, reply) => {
      nostore(reply);
      const ctx = request.owner as OwnerContext;
      const { credentialId } = request.params;
      const revoked = revokePhoneSignIn(db, credentialId, now());
      if (revoked === null) return reply.code(404).send(envelope('not-found', 'No such phone sign-in.'));
      audit(db, { event: 'owner.phone-signed-out', outcome: 'success', actorKind: 'owner', actorId: ctx.ownerId, ip: ipOf(request), detail: { deviceId: revoked.deviceId, credentialId }, now: now() });
      return reply.code(200).send({ ok: true });
    },
  );
}

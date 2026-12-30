import type { FastifyReply, FastifyRequest } from 'fastify';
import { envelope } from '../server/errors.js';
import type { OwnerContext } from './owner-auth.js';
import { enteredPasswordRecently, isSteppedUp } from './sessions.js';

/** preHandler run after `requireOwner`: 403 `step-up-required` unless the session recently confirmed the owner password. */
export function createRequireStepUp(now: () => number) {
  return async function requireStepUp(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> {
    const ctx = request.owner as OwnerContext | undefined;
    if (ctx && isSteppedUp(ctx.session, now())) return undefined;
    return reply.code(403).type('application/json').header('Cache-Control', 'no-store').send(envelope('step-up-required', 'Confirm your password to continue.'));
  };
}

/** Whether the caller's session had the password entered within the step-up window. */
export function hasRecentPassword(request: FastifyRequest, now: number): boolean {
  const ctx = request.owner as OwnerContext | undefined;
  return ctx !== undefined && enteredPasswordRecently(ctx.session, now);
}

/** The 403 a route answers when `hasRecentPassword` is false. */
export const refuseWithoutPassword = (reply: FastifyReply): FastifyReply =>
  reply.code(403).type('application/json').header('Cache-Control', 'no-store').send(envelope('step-up-required', 'Confirm your password to continue.'));

/** Thrown out of a write's transaction when it would give more access and there is no recent password entry: the route answers `refuseWithoutPassword`. */
export class PasswordNeeded extends Error {}

/** For a service that judges, against the row it is about to change, whether the change widens access: it calls this, which throws `PasswordNeeded`. */
export const passwordConfirmation = (request: FastifyRequest, now: () => number) => (): void => {
  if (!hasRecentPassword(request, now())) throw new PasswordNeeded();
};

/** preHandler run after `requireOwner`: 403 `step-up-required` unless the password was entered within the step-up window, on a bearer session too (PD-279 as amended). */
export function createRequireRecentPassword(now: () => number) {
  return async function requireRecentPassword(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> {
    return hasRecentPassword(request, now()) ? undefined : refuseWithoutPassword(reply);
  };
}

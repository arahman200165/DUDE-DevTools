import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

/**
 * Credential checks before the request is read (32-SS6, Milestone 1094, PD-291). Fastify validates a route's schema BEFORE `preHandler`, so a guard declared there let an
 * unauthenticated caller get a 400 that describes the schema. This hook moves every route's `preHandler` guards to `onRequest`, before the body is read or validated, so a
 * route added later is covered without doing anything. A guard that needs the validated body is wrapped in `afterValidation` and stays where it is.
 */
type Guard = (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

const AFTER_VALIDATION = Symbol('after-validation');

export function afterValidation<G extends Guard>(guard: G): G {
  return Object.assign(guard, { [AFTER_VALIDATION]: true });
}

const listOf = (hook: unknown): unknown[] => (hook === undefined ? [] : Array.isArray(hook) ? hook : [hook]);
const late = (guard: unknown): boolean => (guard as { [AFTER_VALIDATION]?: boolean })[AFTER_VALIDATION] === true;

/** Call before the first route is registered. */
export function registerAuthBeforeValidation(app: FastifyInstance): void {
  app.addHook('onRoute', (route) => {
    const guards = listOf(route.preHandler);
    const early = guards.filter((guard) => !late(guard));
    if (early.length === 0) return;
    route.onRequest = [...listOf(route.onRequest), ...early] as NonNullable<typeof route.onRequest>;
    route.preHandler = guards.filter(late) as NonNullable<typeof route.preHandler>;
  });
}

/**
 * The email digest as a queue job (32-SS5, Milestone 1041, PD-260, PD-263): the `notify.email-digest` kind, a cheap TICK every five minutes (queued by the runner like the mail poll, with the scheduler's idempotency
 * key so one is queued or running at a time). Most ticks do nothing: the handler looks at the owner's schedule and returns. Kept apart from the service so `queue/` imports a constant, not the service.
 */
export const EMAIL_DIGEST_KIND = 'notify.email-digest';
export const EMAIL_DIGEST_TICK_MS = 5 * 60_000;
/** One tick may refresh a token, read a profile and send once, each call bounded at 30 seconds. */
export const EMAIL_DIGEST_JOB_TIMEOUT_MS = 3 * 60_000;

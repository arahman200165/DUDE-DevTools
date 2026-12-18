import { describe, expect, it } from 'vitest';
import { EMAIL_DIGEST_KIND, EMAIL_DIGEST_TICK_MS } from '../savesphere/notify/digest/digest-job.js';
import { createDefaultJobHandlers } from './handlers.js';
import { JOB_KINDS } from './job-kinds.js';
import { DEFAULT_QUEUE_SCHEDULES } from './queue-runtime.js';

/** The `notify.email-digest` tick (Milestone 1041): registered with its handler and a schedule, never throws, and its summary is a closed word. */
const run = async (digest: unknown) => {
  const handlers = createDefaultJobHandlers({ digest } as never) as unknown as Record<string, { maxAttempts?: number; run: (ctx: { signal: AbortSignal }) => Promise<{ summary: string; data?: Record<string, unknown>; attention?: boolean }> }>;
  return handlers[EMAIL_DIGEST_KIND]!.run({ signal: new AbortController().signal });
};

describe('the notify.email-digest tick', () => {
  it('is a registered kind with a handler (one attempt) and a five-minute schedule', () => {
    expect(JOB_KINDS).toContain(EMAIL_DIGEST_KIND);
    expect(EMAIL_DIGEST_KIND).toBe('notify.email-digest');
    const handlers = createDefaultJobHandlers({} as never) as unknown as Record<string, { maxAttempts?: number }>;
    expect(handlers[EMAIL_DIGEST_KIND]?.maxAttempts).toBe(1);
    expect(DEFAULT_QUEUE_SCHEDULES.find((s) => s.kind === EMAIL_DIGEST_KIND)?.intervalMs).toBe(EMAIL_DIGEST_TICK_MS);
    expect(EMAIL_DIGEST_TICK_MS).toBe(5 * 60_000);
  });

  it('does nothing on a Hub without the digest', async () => {
    expect(await run(undefined)).toEqual({ summary: 'The email digest is not set up on this Hub.' });
    expect(await run(() => undefined)).toEqual({ summary: 'The email digest is not set up on this Hub.' });
  });

  it('reports the outcome as a closed word and flags a failed send for attention', async () => {
    expect(await run(() => ({ runDue: () => Promise.resolve({ outcome: 'sent' }) }))).toMatchObject({ summary: 'Email digest: sent.', data: { outcome: 'sent' } });
    const failed = await run(() => ({ runDue: () => Promise.resolve({ outcome: 'failed', code: 'rate-limited' }) }));
    expect(failed).toMatchObject({ summary: 'Email digest: failed.', data: { outcome: 'failed', code: 'rate-limited' }, attention: true });
    expect((await run(() => ({ runDue: () => Promise.resolve({ outcome: 'not-due' }) }))).attention).toBeUndefined();
  });
});

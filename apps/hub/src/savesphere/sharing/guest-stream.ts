import { Transform, pipeline } from 'node:stream';
import type { Readable } from 'node:stream';
import type { Db } from '@dude-devtools/sqlite-store';
import type { GuestAccess } from './grant-resolver.js';

/**
 * Keeping a long answer to a guest under the same rules as a new request (32-SS6, Milestone 1060, PD-270): access is asked again while bytes are still going out, and a stream that stalls or runs too long is
 * cut. A cut stream is destroyed with an error, so the answer is visibly incomplete and never ends like a whole one.
 */
export interface GuestStreamLimits {
  /** Nothing moving for this long ends the stream. */
  idleMs: number;
  /** The longest a stream may run at all. */
  maxMs: number;
  /** The longest a resolved access is reused while the database is unchanged (an expiry is a matter of time, not of a write). */
  accessMs: number;
}

export const GUEST_STREAM_LIMITS: GuestStreamLimits = { idleMs: 60_000, maxMs: 30 * 60_000, accessMs: 1000 };

export class GuestStreamStopped extends Error {
  constructor(reason: 'access' | 'idle' | 'duration') {
    super(`guest-stream-stopped: ${reason}`);
    this.name = 'GuestStreamStopped';
  }
}

/**
 * The guest's access as of now, cheap enough to ask for every chunk: resolved again after any write to `savesphere.db` (by this connection or another) and after `accessMs`, otherwise reused, so a query share
 * is not run again for each chunk.
 */
export function currentAccess(options: { db: Db; resolve: () => GuestAccess; now: () => number; accessMs?: number }): () => GuestAccess {
  const { db, resolve, now } = options;
  const accessMs = options.accessMs ?? GUEST_STREAM_LIMITS.accessMs;
  const written = db.prepare('SELECT total_changes() AS n');
  const external = db.prepare('PRAGMA data_version');
  let held: { access: GuestAccess; stamp: string; at: number } | undefined;
  return () => {
    const stamp = `${(written.get() as { n: number | bigint }).n}:${(external.get() as { data_version: number | bigint }).data_version}`;
    const at = now();
    if (held === undefined || held.stamp !== stamp || at - held.at >= accessMs) held = { access: resolve(), stamp, at };
    return held.access;
  };
}

/** `allowed`, with anything that cannot be checked (a database closed under a restore) counted as no. */
export const stillAllowed = (allowed: () => boolean): boolean => {
  try { return allowed(); } catch { return false; }
};

/** `source`, passed on only while `allowed` answers yes (asked before every chunk), it keeps moving and it has not run too long. */
export function guardGuestStream(source: Readable, options: { allowed: () => boolean; limits?: Partial<GuestStreamLimits> | undefined }): Readable {
  const { idleMs, maxMs } = { ...GUEST_STREAM_LIMITS, ...options.limits };
  const out: Transform = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      if (!stillAllowed(options.allowed)) return done(new GuestStreamStopped('access'));
      idle.refresh();
      done(null, chunk);
    },
  });
  const idle = setTimeout(() => out.destroy(new GuestStreamStopped('idle')), idleMs);
  const longest = setTimeout(() => out.destroy(new GuestStreamStopped('duration')), maxMs);
  idle.unref();
  longest.unref();
  // On close, not when the source is used up: what is still waiting for the reader is bounded by the same timers.
  out.once('close', () => { clearTimeout(idle); clearTimeout(longest); });
  pipeline(source, out, () => undefined);
  return out;
}

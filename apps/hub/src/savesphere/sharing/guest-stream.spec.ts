import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { guardGuestStream } from './guest-stream.js';

/** The bounds on a stream to a guest (32-SS6, Milestone 1060); the access rules are proved over the routes in `server/guest-isolation.spec.ts`. */
const ending = (stream: NodeJS.ReadableStream): Promise<string> =>
  new Promise((resolve) => { stream.once('error', (error: Error) => resolve(error.message)); stream.once('end', () => resolve('end')); });

describe('a guarded guest stream', () => {
  it('passes everything on while it is allowed and moving', async () => {
    const source = new PassThrough();
    const out = guardGuestStream(source, { allowed: () => true });
    const parts: Buffer[] = [];
    out.on('data', (part: Buffer) => parts.push(part));
    const done = ending(out);
    source.end('all of it');
    expect(await done).toBe('end');
    expect(Buffer.concat(parts).toString()).toBe('all of it');
  });

  it('is cut when nothing moves, as when the reader has stopped', async () => {
    const source = new PassThrough();
    const out = guardGuestStream(source, { allowed: () => true, limits: { idleMs: 20 } });
    source.write(Buffer.alloc(1024 * 1024));
    expect(await ending(out)).toBe('guest-stream-stopped: idle');
    expect(source.destroyed).toBe(true);
  });

  it('is cut when it runs too long, even while it moves', async () => {
    const source = new PassThrough();
    const out = guardGuestStream(source, { allowed: () => true, limits: { idleMs: 10_000, maxMs: 40 } });
    out.resume();
    const feed = setInterval(() => source.write('x'), 5);
    try {
      expect(await ending(out)).toBe('guest-stream-stopped: duration');
    } finally {
      clearInterval(feed);
    }
  });

  it('is cut when the answer is no or cannot be had', async () => {
    for (const allowed of [() => false, () => { throw new Error('database is closed'); }]) {
      const source = new PassThrough();
      const out = guardGuestStream(source, { allowed });
      out.resume();
      const done = ending(out);
      source.write('secret');
      expect(await done).toBe('guest-stream-stopped: access');
    }
  });
});

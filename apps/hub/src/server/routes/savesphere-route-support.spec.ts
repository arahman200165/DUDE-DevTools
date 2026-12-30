import { EventEmitter } from 'node:events';
import { PassThrough, type Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { SAVESPHERE_BLOB_MAX_CONCURRENT_STREAMS as CAP } from '@dude-devtools/contracts/hub';
import type { BlobStreamInput } from './savesphere-route-support.js';
import { createBlobStreamer } from './savesphere-route-support.js';

const SHA = 'a'.repeat(64);
const db = { prepare: () => ({ get: () => ({ sha256: SHA, size: 4, created_at: '', verified_at: null, state: 'ok', unreferenced_since: null }) }) } as unknown as BlobStreamInput['db'];

interface Opening {
  resolve(stream: Readable): void;
  reject(error: Error): void;
}

function harness() {
  const openings: Opening[] = [];
  const stream = createBlobStreamer();
  const blobs = { open: () => new Promise<Readable>((resolve, reject) => void openings.push({ resolve, reject })) } as unknown as BlobStreamInput['blobs'];
  const request = () => {
    const raw = Object.assign(new EventEmitter(), { destroyed: false });
    const reply = { raw, status: 0, header: () => reply, code: (status: number) => ((reply.status = status), reply), send: () => reply };
    const done = stream({ reply: reply as unknown as BlobStreamInput['reply'], db, blobs, principal: 'p', sha: SHA, name: 'f', mediaType: 'text/plain', disposition: undefined, headers: {}, cacheControl: 'no-store' });
    const close = (): void => {
      raw.destroyed = true;
      raw.emit('close');
    };
    return { reply, done, close };
  };
  return { openings, request };
}

describe('the concurrent blob stream limit', () => {
  it('counts requests that are still opening their bytes', async () => {
    const { openings, request } = harness();
    const all = Array.from({ length: 60 }, request);
    expect(openings).toHaveLength(CAP);
    expect(all.filter((r) => r.reply.status === 429)).toHaveLength(60 - CAP);
  });

  it('gives the slot back when the bytes cannot be opened', async () => {
    const { openings, request } = harness();
    const first = Array.from({ length: CAP }, request);
    for (const opening of openings) opening.reject(new Error('gone'));
    await Promise.all(first.map((r) => r.done));
    expect(first.every((r) => r.reply.status === 409)).toBe(true);
    Array.from({ length: CAP }, request);
    expect(openings).toHaveLength(CAP * 2);
  });

  it('gives the slot back when the response closes while the bytes are still opening, and drops them', async () => {
    const { openings, request } = harness();
    const first = Array.from({ length: CAP }, request);
    for (const r of first) r.close();
    Array.from({ length: CAP }, request);
    expect(openings).toHaveLength(CAP * 2);
    const bytes = new PassThrough();
    openings[0]!.resolve(bytes);
    await first[0]!.done;
    expect(bytes.destroyed).toBe(true);
    // The late bytes released nothing twice: the limit still holds.
    expect(request().reply.status).toBe(429);
  });
});

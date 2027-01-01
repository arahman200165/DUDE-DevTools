import { describe, expect, it } from 'vitest';
import { createUuidv7Generator } from '@dude-devtools/savesphere/ids';
import { CAPTURE_PARTIAL_SWEEP_AGE_MS, serializeEnvelope, toWireEnvelope, type QueuedCaptureEnvelope } from './format';
import { createFakeCaptureFs } from './capture-fs.testing';
import { CaptureQueueError, createCaptureQueueStore } from './store';

function setup(options: { hash?: boolean; start?: number } = {}) {
  let clock = options.start ?? Date.parse('2026-12-08T10:00:00Z');
  const fs = createFakeCaptureFs();
  let counter = 0;
  const newKey = createUuidv7Generator(() => clock, () => Uint8Array.from({ length: 10 }, (_, i) => (counter + i * 7) & 0xff));
  const store = createCaptureQueueStore({
    fs, now: () => clock, newKey: () => { counter += 1; return newKey(); },
    ...(options.hash === false ? {} : { hashFile: async (_path: string, size: number) => (size > 100 ? null : 'c'.repeat(64)) }),
  });
  return { fs, store, advance: (ms: number) => { clock += ms; }, now: () => clock };
}

describe('creating a capture', () => {
  it('saves text with the marker first, the envelope last and the marker removed after it', async () => {
    const { fs, store } = setup();
    const capture = await store.create({ text: 'a thought', title: ' T ', remark: 'r' });
    expect(capture.envelope).toMatchObject({ channel: 'quick', text: 'a thought', title: 'T', remark: 'r', files: [] });
    expect(capture.envelope.idempotencyKey).toBe(capture.key);
    expect(capture.status).toEqual({ state: 'locally-saved', attempts: 0, nextAttemptAt: null, failure: null });
    expect(fs.log).toEqual([`write:${capture.key}/.partial`, `write:${capture.key}/envelope.json.tmp`, `rename:${capture.key}/envelope.json.tmp>${capture.key}/envelope.json`, `remove:${capture.key}/.partial`]);
    expect([...fs.files.keys()].sort()).toEqual([`${capture.key}/envelope.json`]);
  });

  it('stages picked files by copy (never through JavaScript), hashes small ones and records the sanitised name', async () => {
    const { fs, store } = setup();
    fs.addSource('content://picker/1', 50);
    fs.addSource('content://picker/2', 5000);
    const capture = await store.create({ url: 'https://example.com', files: [{ sourceUri: 'content://picker/1', name: '../photo.jpg', mime: 'image/jpeg' }, { sourceUri: 'content://picker/2', name: 'big.bin', mime: '' }] });
    expect(capture.envelope.files).toEqual([
      { name: '_photo.jpg', mime: 'image/jpeg', size: 50, sha256: 'c'.repeat(64), relPath: 'files/000-_photo.jpg' },
      { name: 'big.bin', mime: 'application/octet-stream', size: 5000, sha256: null, relPath: 'files/001-big.bin' },
    ]);
    expect(capture.totalBytes).toBe(5050);
    expect(await store.fileSize(capture.key, 'files/001-big.bin')).toBe(5000);
    expect(await store.filePath(capture.key, 'files/000-_photo.jpg')).toBe(`file:///data/user/0/app/files/savesphere-capture/${capture.key}/files/000-_photo.jpg`);
  });

  it('refuses an empty capture, an oversized text and too many files without leaving anything', async () => {
    const { fs, store } = setup();
    await expect(store.create({ text: '   ' })).rejects.toMatchObject({ code: 'empty' });
    await expect(store.create({ text: 'x'.repeat(256 * 1024 + 1) })).rejects.toMatchObject({ code: 'too-large' });
    await expect(store.create({ text: 'é'.repeat(140_000) })).rejects.toMatchObject({ code: 'too-large' });
    await expect(store.create({ files: Array.from({ length: 51 }, () => ({ sourceUri: 'u', name: 'a', mime: 'text/plain' })) })).rejects.toMatchObject({ code: 'too-many-files' });
    await expect(store.create({ url: `https://e.com/${'x'.repeat(9000)}` })).rejects.toMatchObject({ code: 'invalid' });
    expect(fs.files.size).toBe(0);
  });

  it('removes the whole directory when a file cannot be copied, so a half capture never exists', async () => {
    const { fs, store } = setup();
    fs.addSource('content://picker/1', 50);
    await expect(store.create({ text: 'hi', files: [{ sourceUri: 'content://picker/1', name: 'a', mime: 'text/plain' }, { sourceUri: 'content://gone', name: 'b', mime: 'text/plain' }] })).rejects.toBeInstanceOf(CaptureQueueError);
    expect(fs.files.size).toBe(0);
    expect((await store.scan()).incomplete).toEqual([]);
  });

  it('leaves a dead copy (not a capture) when the process dies between the files and the envelope', async () => {
    const { fs, store } = setup();
    fs.addSource('content://picker/1', 50);
    // A real crash also skips the cleanup: make the removal fail too.
    fs.failWhen((entry) => entry.startsWith('rename:') || entry.startsWith('removeDir:'), new Error('process died'));
    await expect(store.create({ files: [{ sourceUri: 'content://picker/1', name: 'a', mime: 'text/plain' }] })).rejects.toBeInstanceOf(CaptureQueueError);
    fs.clearFailures();
    const scan = await store.scan();
    expect(scan.captures).toEqual([]);
    expect(scan.incomplete).toHaveLength(1);
    expect([...fs.files.keys()].some((name) => name.endsWith('/envelope.json'))).toBe(false);
  });
});

describe('reading the queue', () => {
  it('lists complete captures oldest first and keeps incomplete and unreadable ones apart', async () => {
    const { fs, store, advance } = setup();
    const first = await store.create({ text: 'one' });
    advance(1000);
    const second = await store.create({ text: 'two' });
    // A Kotlin intake in progress, a directory with no envelope, a corrupt envelope, and something that is not a capture at all.
    advance(1000);
    const partial = '0198a1b2-0000-7000-8000-000000000001';
    fs.put(`${partial}/.partial`, '');
    fs.put(`${partial}/envelope.json`, serializeEnvelope({ version: 1, idempotencyKey: partial, channel: 'share-android', clientAt: '2026-12-08T10:00:00.000Z', files: [] }));
    const bare = '0198a1b2-0000-7000-8000-000000000002';
    fs.put(`${bare}/files/000-a`, 'x');
    const corrupt = '0198a1b2-0000-7000-8000-000000000003';
    fs.put(`${corrupt}/envelope.json`, '{ nope');
    fs.put('not-a-capture/envelope.json', '{}');
    const scan = await store.scan();
    expect(scan.captures.map((c) => c.key)).toEqual([first.key, second.key]);
    expect(scan.incomplete.sort()).toEqual([partial, bare].sort());
    expect(scan.unreadable).toEqual([{ key: corrupt, reason: 'not-json', createdAt: expect.any(Number) }]);
    expect(await store.get(partial)).toBeNull();
    expect(await store.get('not-a-capture')).toBeNull();
  });

  it('shows a capture the Kotlin worker marked failed as failed even though state.json says nothing', async () => {
    const { fs, store } = setup();
    const capture = await store.create({ text: 'one' });
    fs.put(`${capture.key}/failed.json`, JSON.stringify({ status: 400, at: 7 }));
    const read = await store.get(capture.key);
    expect(read?.status).toEqual({ state: 'failed', attempts: 0, nextAttemptAt: null, failure: 'refused' });
    expect(read?.failed).toEqual({ failure: 'refused', status: 400, at: 7 });
  });

  it('falls back to a new status for a damaged state.json or upload-state.json instead of losing the capture', async () => {
    const { fs, store } = setup();
    const capture = await store.create({ text: 'one' });
    fs.put(`${capture.key}/state.json`, 'garbage');
    fs.put(`${capture.key}/upload-state.json`, '{"uploads": 5}');
    const read = await store.get(capture.key);
    expect(read?.status.state).toBe('locally-saved');
    expect(read?.uploads.uploads).toEqual({});
  });
});

describe('atomic writes', () => {
  it('writes a temp file and renames it, so a failed rename leaves the old document whole', async () => {
    const { fs, store } = setup();
    const capture = await store.create({ text: 'one' });
    await store.setStatus(capture.key, { state: 'pending-upload', attempts: 1, nextAttemptAt: 99, failure: null });
    fs.log.length = 0;
    await store.setStatus(capture.key, { state: 'pending-upload', attempts: 2, nextAttemptAt: 199, failure: null });
    expect(fs.log).toEqual([`write:${capture.key}/state.json.tmp`, `rename:${capture.key}/state.json.tmp>${capture.key}/state.json`]);
    fs.failWhen((entry) => entry.startsWith('rename:'));
    await expect(store.setStatus(capture.key, { state: 'failed', attempts: 3, nextAttemptAt: null, failure: 'refused' })).rejects.toThrow();
    fs.clearFailures();
    expect((await store.get(capture.key))?.status).toEqual({ state: 'pending-upload', attempts: 2, nextAttemptAt: 199, failure: null });
    // The torn temp file is never read and is swept.
    expect(fs.files.has(`${capture.key}/state.json.tmp`)).toBe(true);
    expect(await store.sweep()).toEqual({ partialsRemoved: 0, temporaryRemoved: 1 });
    expect(fs.files.has(`${capture.key}/state.json.tmp`)).toBe(false);
  });

  it('keeps the upload session of each file and forgets one on request', async () => {
    const { store } = setup();
    const capture = await store.create({ text: 'one' });
    await store.recordUpload(capture.key, 'files/000-a', { uploadId: 'up1', done: false });
    await store.recordUpload(capture.key, 'files/001-b', { uploadId: 'up2', done: true, blobRef: 'upload:up2' });
    await store.recordUpload(capture.key, 'files/000-a', { uploadId: 'up1', done: true, blobRef: 'upload:up1' });
    expect((await store.get(capture.key))?.uploads.uploads).toEqual({ 'files/000-a': { uploadId: 'up1', done: true, blobRef: 'upload:up1' }, 'files/001-b': { uploadId: 'up2', done: true, blobRef: 'upload:up2' } });
    await store.dropUpload(capture.key, 'files/000-a');
    await store.dropUpload(capture.key, 'files/never');
    expect(Object.keys((await store.get(capture.key))?.uploads.uploads ?? {})).toEqual(['files/001-b']);
  });
});

describe('the startup sweep', () => {
  it('removes a dead .partial directory once it is old enough and never a recent one', async () => {
    const { fs, store, now, advance } = setup();
    const keyAt = (time: number): string => {
      const hex = time.toString(16).padStart(12, '0');
      return `${hex.slice(0, 8)}-${hex.slice(8)}-7000-8000-000000000000`;
    };
    const old = keyAt(now() - CAPTURE_PARTIAL_SWEEP_AGE_MS - 1);
    const recent = keyAt(now() - CAPTURE_PARTIAL_SWEEP_AGE_MS + 60_000);
    const noEnvelope = keyAt(now() - 2 * CAPTURE_PARTIAL_SWEEP_AGE_MS);
    for (const key of [old, recent]) { fs.put(`${key}/.partial`, ''); fs.put(`${key}/files/000-a`, 'x'); }
    fs.put(`${noEnvelope}/files/000-a`, 'x');
    expect(await store.sweep()).toEqual({ partialsRemoved: 2, temporaryRemoved: 0 });
    expect([...fs.files.keys()].map((name) => name.split('/')[0])).toEqual([recent, recent]);
    advance(CAPTURE_PARTIAL_SWEEP_AGE_MS);
    expect((await store.sweep()).partialsRemoved).toBe(1);
    expect(fs.files.size).toBe(0);
  });

  it('never removes a complete capture, however old', async () => {
    const { fs, store, advance } = setup();
    const capture = await store.create({ text: 'one' });
    advance(400 * 24 * 60 * 60 * 1000);
    expect(await store.sweep()).toEqual({ partialsRemoved: 0, temporaryRemoved: 0 });
    expect(await store.get(capture.key)).not.toBeNull();
    expect(fs.files.has(`${capture.key}/envelope.json`)).toBe(true);
  });

  it('never touches a capture this process is still creating', async () => {
    const { fs, store, advance } = setup();
    fs.addSource('content://picker/1', 50);
    const release = fs.holdCopies();
    const creating = store.create({ files: [{ sourceUri: 'content://picker/1', name: 'a', mime: 'text/plain' }] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    advance(10 * CAPTURE_PARTIAL_SWEEP_AGE_MS);
    expect(await store.sweep()).toEqual({ partialsRemoved: 0, temporaryRemoved: 0 });
    expect((await store.scan()).incomplete).toEqual([]);
    release();
    const capture = await creating;
    expect(capture.envelope.files).toHaveLength(1);
  });
});

describe('failing, retrying and discarding', () => {
  it('moves through locally saved, pending upload and failed, and Retry returns a failed capture to pending with no attempts', async () => {
    const { fs, store } = setup();
    const capture = await store.create({ text: 'one' });
    await store.setStatus(capture.key, { state: 'pending-upload', attempts: 3, nextAttemptAt: 50, failure: null });
    await store.markFailed(capture.key, { failure: 'refused', status: 422, at: 5 }, { state: 'failed', attempts: 4, nextAttemptAt: null, failure: 'refused' });
    const failed = await store.get(capture.key);
    expect(failed?.status).toEqual({ state: 'failed', attempts: 4, nextAttemptAt: null, failure: 'refused' });
    expect(fs.files.has(`${capture.key}/failed.json`)).toBe(true);
    const retried = await store.retry(capture.key);
    expect(retried?.status).toEqual({ state: 'pending-upload', attempts: 0, nextAttemptAt: null, failure: null });
    expect(retried?.failed).toBeNull();
    expect(fs.files.has(`${capture.key}/failed.json`)).toBe(false);
  });

  it('keeps the upload sessions across a Retry so the same upload resumes', async () => {
    const { store } = setup();
    const capture = await store.create({ text: 'one' });
    await store.recordUpload(capture.key, 'files/000-a', { uploadId: 'up1', done: false });
    await store.markFailed(capture.key, { failure: 'refused', at: 5 }, { state: 'failed', attempts: 1, nextAttemptAt: null, failure: 'refused' });
    expect((await store.retry(capture.key))?.uploads.uploads['files/000-a']?.uploadId).toBe('up1');
  });

  it('Retry leaves a capture that is not failed alone, and answers null for one that is gone', async () => {
    const { store } = setup();
    const capture = await store.create({ text: 'one' });
    expect((await store.retry(capture.key))?.status.state).toBe('locally-saved');
    expect(await store.retry('0198a1b2-0000-7000-8000-00000000ffff')).toBeNull();
  });

  it('Discard needs an explicit confirmation and then removes the whole directory', async () => {
    const { fs, store } = setup();
    fs.addSource('content://picker/1', 50);
    const capture = await store.create({ text: 'one', files: [{ sourceUri: 'content://picker/1', name: 'a', mime: 'text/plain' }] });
    await expect(store.discard(capture.key, undefined as unknown as boolean)).rejects.toMatchObject({ code: 'not-confirmed' });
    await expect(store.discard(capture.key, false)).rejects.toMatchObject({ code: 'not-confirmed' });
    expect(await store.get(capture.key)).not.toBeNull();
    await store.discard(capture.key, true);
    expect([...fs.files.keys()]).toEqual([]);
    await expect(store.discard('../../x', true)).rejects.toMatchObject({ code: 'not-found' });
  });

  it('remove (after a receipt) ignores anything that is not a capture key', async () => {
    const { fs, store } = setup();
    const capture = await store.create({ text: 'one' });
    fs.put('other/keep', 'x');
    await store.remove('other');
    await store.remove(capture.key);
    expect([...fs.files.keys()]).toEqual(['other/keep']);
  });
});

describe('the format is the one the Kotlin side writes', () => {
  it('reads an envelope written with the spike spellings and a completed staged file', async () => {
    const { fs, store } = setup();
    const key = '0198a1b2-0000-7000-8000-000000000010';
    const envelope: Record<string, unknown> = {
      version: 1, channel: 'share-android', key, createdAt: '2026-12-08T10:00:00.000Z', text: 'hello', subject: null, url: null,
      files: [{ name: 'scan.pdf', mime: 'application/pdf', size: 20, sha256: 'd'.repeat(64), relPath: 'files/000-scan.pdf', persistedGrant: false }],
    };
    fs.put(`${key}/envelope.json`, JSON.stringify(envelope));
    fs.put(`${key}/files/000-scan.pdf`, 'x'.repeat(20));
    const capture = await store.get(key);
    expect(capture?.envelope.files[0]).toMatchObject({ relPath: 'files/000-scan.pdf', size: 20 });
    expect(capture?.envelope.channel).toBe('share-android');
    const typed: QueuedCaptureEnvelope | undefined = capture?.envelope;
    expect(typed?.idempotencyKey).toBe(key);
  });
});

describe('the Work device switch (PD-193)', () => {
  it('labels captures made while it is on, sends the label as the source account, and stops when it is off', async () => {
    const { store } = setup();
    await store.setWorkDevice(true);
    expect(await store.workDevice()).toBe(true);
    const on = await store.create({ text: 'at work' });
    expect(on.envelope.account).toBe('work');
    expect(toWireEnvelope(on.envelope, [], 'dev-1').source).toEqual({ deviceId: 'dev-1', account: 'work' });
    await store.setWorkDevice(false);
    const off = await store.create({ text: 'at home' });
    expect(off.envelope).not.toHaveProperty('account');
    expect(toWireEnvelope(off.envelope, [], 'dev-1').source).toEqual({ deviceId: 'dev-1' });
    // the marker is not mistaken for a capture
    expect((await store.scan()).captures.map(capture => capture.key).sort()).toEqual([on.key, off.key].sort());
  });
});

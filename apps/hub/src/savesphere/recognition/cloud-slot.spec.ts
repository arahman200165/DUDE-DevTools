import { afterEach, describe, expect, it } from 'vitest';
import { SAVESPHERE_RECOGNITION_CLOUD_DISCLOSURE } from '@dude-devtools/contracts/hub';
import { SaveSphereError } from '../context.js';
import { CloudRefusedError, cloudEligible, createCloudSlot, neverCloud, setNeverCloud } from './cloud-slot.js';
import type { CloudRecognitionProvider } from './cloud-slot.js';
import { openFrameworkFixture } from './framework-fixture.js';
import type { FrameworkFixture } from './framework-fixture.js';

const open: FrameworkFixture[] = [];
const start = (options: Parameters<typeof openFrameworkFixture>[0] = {}): FrameworkFixture => { const h = openFrameworkFixture(options); open.push(h); return h; };
afterEach(() => { while (open.length > 0) open.pop()!.close(); });

const abort = (): AbortSignal => new AbortController().signal;
const request = { kind: 'vision-ocr' as const, bytes: new Uint8Array([1, 2, 3]), mediaType: 'image/png', language: 'en', page: 0 };

function fakeProvider(calls: number[]): CloudRecognitionProvider {
  return { id: 'fake-cloud', kinds: ['vision-ocr'], disclosure: 'Fake disclosure.', recognize: async () => { calls.push(1); return { page: 0, text: 'cloud text', confidence: 0.9, regions: [] }; } };
}

describe('the cloud-provider slot with no adapter (built empty in Milestone 983, PD-229; the broker adapter is registered by the Hub wiring, Milestone 1031)', () => {
  it('has no adapter: unavailable, the fixed "none" disclosure, and every request refused with no-provider', async () => {
    const h = start();
    expect(h.framework.cloud.available()).toBe(false);
    expect(h.framework.cloud.providers()).toEqual([]);
    expect(h.framework.cloud.disclosure()).toBe(SAVESPHERE_RECOGNITION_CLOUD_DISCLOSURE);
    expect(h.framework.cloud.disclosure()).toContain('Cloud text recognition is off');
    const { itemId } = await h.file(new Uint8Array([1, 2, 3]));
    await expect(h.framework.cloud.recognize(itemId, 'anything', request, abort())).rejects.toMatchObject({ name: 'CloudRefusedError', code: 'no-provider' });
  });

  it('cloudEligible is false for a vault item, by id, whatever else is true', async () => {
    const h = start();
    h.vaultItem('vault-1');
    expect(cloudEligible(h.fx.db, 'vault-1')).toBe(false);
    expect(neverCloud(h.fx.db, 'vault-1')).toBe(true);
    // A flag row, or its absence, cannot make a vault item eligible.
    const { itemId } = await h.file(new Uint8Array([4, 5, 6]));
    expect(cloudEligible(h.fx.db, itemId)).toBe(true);
    // The type check is defence in depth (`items.type` cannot hold a vault type): the id check above is the one that fires.
  });

  it('cloudEligible is false for a flagged item, an unknown item, a trashed item and a bad id, and never throws', async () => {
    const h = start();
    const { itemId } = await h.file(new Uint8Array([7, 8, 9]));
    expect(cloudEligible(h.fx.db, itemId)).toBe(true);
    setNeverCloud(h.fx.db, itemId, true, 't');
    expect(cloudEligible(h.fx.db, itemId)).toBe(false);
    setNeverCloud(h.fx.db, itemId, false, 't');
    expect(cloudEligible(h.fx.db, itemId)).toBe(true);
    expect(cloudEligible(h.fx.db, 'no-such-item')).toBe(false);
    expect(cloudEligible(h.fx.db, '')).toBe(false);
    expect(cloudEligible(h.fx.db, undefined as unknown as string)).toBe(false);
    h.fx.db.prepare("UPDATE items SET trashed_at = 't' WHERE id = ?").run(itemId);
    expect(cloudEligible(h.fx.db, itemId)).toBe(false);
  });

  it('refuses to flag a vault item or an unknown item', async () => {
    const h = start();
    h.vaultItem('vault-2');
    expect(() => setNeverCloud(h.fx.db, 'vault-2', true, 't')).toThrow(SaveSphereError);
    expect(() => setNeverCloud(h.fx.db, 'nope', true, 't')).toThrow(expect.objectContaining({ code: 'not-found' }));
  });

  it('with an adapter, still refuses a vault item, a flagged item and a request past the monthly page cap, and never calls out for them', async () => {
    const h = start();
    const calls: number[] = [];
    let cap = 2;
    const slot = createCloudSlot({ db: h.fx.db, pageCap: () => cap, now: h.fx.now, providers: [fakeProvider(calls)] });
    expect(slot.available()).toBe(true);
    expect(slot.disclosure()).toBe('Fake disclosure.');
    const { itemId } = await h.file(new Uint8Array([1, 1, 1]));
    h.vaultItem('vault-3');
    await expect(slot.recognize('vault-3', 'fake-cloud', request, abort())).rejects.toMatchObject({ code: 'vault' });
    await expect(slot.recognize(itemId, 'fake-cloud', { ...request, kind: 'handwriting' }, abort())).rejects.toMatchObject({ code: 'unsupported-kind' });
    setNeverCloud(h.fx.db, itemId, true, 't');
    await expect(slot.recognize(itemId, 'fake-cloud', request, abort())).rejects.toMatchObject({ code: 'never-cloud' });
    expect(calls).toEqual([]);
    setNeverCloud(h.fx.db, itemId, false, 't');
    await slot.recognize(itemId, 'fake-cloud', request, abort());
    await slot.recognize(itemId, 'fake-cloud', request, abort());
    expect(slot.pagesThisMonth()).toBe(2);
    await expect(slot.recognize(itemId, 'fake-cloud', request, abort())).rejects.toBeInstanceOf(CloudRefusedError);
    expect(calls).toHaveLength(2);
    cap = 3;
    await slot.recognize(itemId, 'fake-cloud', request, abort());
    expect(calls).toHaveLength(3);
    // A new calendar month starts the count again.
    h.fx.advance(40 * 24 * 3600_000);
    expect(slot.pagesThisMonth()).toBe(0);
  });

  it('counts a page before it leaves, so a failed call cannot be retried past the cap', async () => {
    const h = start();
    const failing: CloudRecognitionProvider = { id: 'bad', kinds: ['vision-ocr'], disclosure: 'x', recognize: async () => { throw new Error('network'); } };
    const slot = createCloudSlot({ db: h.fx.db, pageCap: () => 1, now: h.fx.now, providers: [failing] });
    const { itemId } = await h.file(new Uint8Array([2, 2, 2]));
    await expect(slot.recognize(itemId, 'bad', request, abort())).rejects.toThrow('network');
    await expect(slot.recognize(itemId, 'bad', request, abort())).rejects.toMatchObject({ code: 'page-cap' });
  });

  it('the cloud provider setting reads none and the framework reports the slot as unavailable', async () => {
    const h = start();
    const status = await h.framework.status();
    expect(status.cloud).toEqual({ provider: 'none', available: false, disclosure: SAVESPHERE_RECOGNITION_CLOUD_DISCLOSURE, providerLabel: null, pagesThisMonth: 0 });
    expect(status.settings.cloudProvider).toBe('none');
  });
});

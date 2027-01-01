import { afterEach, describe, expect, it, vi } from 'vitest';
import { bytesOf, hubItem } from './replica-fixtures.js';
import { cleanupReplicaDirs, makeRuntimeRig } from './replica-runtime-fixtures.js';

/**
 * The Agent replica at scale (32-SS6, Milestone 1106): a first sync of a 10,000-item library into a real database file through the runtime, then offline edits and their upload.
 * It writes a lot, so it runs only with DUDE_TEST_BIG=1 (`npm run test:agent:large`, the CI `backup-scale` job), never in `test:electron`.
 */

const ITEMS = Number(process.env['DUDE_TEST_SCALE_ITEMS'] ?? 10_000);
const BODY_EVERY = 20;
const EDITS = 200;

afterEach(cleanupReplicaDirs);

describe.skipIf(process.env['DUDE_TEST_BIG'] !== '1')(`a ${ITEMS}-item replica`, () => {
  it('bootstraps every item, reads them, and uploads a batch of offline edits', async () => {
    const rig = makeRuntimeRig();
    for (let i = 0; i < ITEMS; i++) {
      rig.hub.addItem(hubItem(`item-${i}`, { title: `Scale note ${i}` }));
      if (i % BODY_EVERY === 0) rig.hub.acceptDocUpdates(`item-${i}`, [bytesOf(1, 2, 3)]);
    }
    const started = performance.now();
    rig.runtime.start();
    await rig.runtime.call('savesphere.enable', {});
    await rig.runtime.call('savesphere.confirm', {});
    await vi.waitFor(() => {
      expect(rig.runtime.status().counts?.items).toBe(ITEMS);
      expect(rig.runtime.status().phase).toBe('idle');
    }, { timeout: 480_000, interval: 250 });
    console.log(`[scale] ${ITEMS} items bootstrapped in ${Math.round(performance.now() - started)} ms`);

    const last = `item-${ITEMS - 1}`;
    expect(await rig.runtime.call('savesphere.items.get', { itemId: last })).toMatchObject({ title: `Scale note ${ITEMS - 1}` });

    rig.manager.set('offline');
    const edits = Math.min(EDITS, ITEMS);
    for (let i = 0; i < edits; i++) await rig.runtime.call('savesphere.items.create', { title: `Offline ${i}` });
    rig.manager.set('online');
    await vi.waitFor(() => expect(rig.hub.items.size).toBe(ITEMS + edits), { timeout: 240_000, interval: 250 });
    await vi.waitFor(() => expect(rig.runtime.status().counts?.items).toBe(ITEMS + edits), { timeout: 240_000, interval: 250 });
  }, 900_000);
});

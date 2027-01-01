import { describe, expect, it, vi } from 'vitest';
import type { DesktopSaveSphereBridge } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { createDesktopReplicaGraph } from './graph.adapter';
import { sampleResponse } from './testing/graph-fixtures';

function setup(bridge: Partial<DesktopSaveSphereBridge> | undefined) {
  return createDesktopReplicaGraph(() => bridge as DesktopSaveSphereBridge | undefined);
}

describe('the desktop graph adapter', () => {
  it('asks the replica, sending only the filters that are set', async () => {
    const answer = sampleResponse();
    const graphLocal = vi.fn(async () => ({ ok: true as const, result: answer }));
    const graphGlobal = vi.fn(async () => ({ ok: true as const, result: answer }));
    const port = setup({ graphLocal, graphGlobal });
    expect(await port.local('n1', 2)).toBe(answer);
    expect(graphLocal).toHaveBeenCalledExactlyOnceWith({ itemId: 'n1', depth: 2 });
    await port.global({ types: [], tags: ['a'], q: undefined, showOrphans: true });
    expect(graphGlobal).toHaveBeenCalledExactlyOnceWith({ tags: ['a'], showOrphans: true });
  });

  it('maps a refusal and a missing bridge to a SaveSphereError', async () => {
    const refused = setup({ graphLocal: async () => ({ ok: false, error: { code: 'not-found', message: 'x' } }) });
    await expect(refused.local('n1', 1)).rejects.toMatchObject({ kind: 'not-found' });
    await expect(setup(undefined).global({})).rejects.toMatchObject({ kind: 'unavailable' });
  });
});

import { describe, expect, it, vi } from 'vitest';
import { createDesktopAuthoring, UNSYNCED_TAG_MESSAGE } from './desktop-authoring';

const ok = <T>(result: T) => ({ ok: true as const, result });
const setup = (savesphere: Record<string, unknown> = {}, ownerAnswer: unknown = ok({})) => {
  const bridge = { syncNow: vi.fn(async () => ok({})), ...savesphere };
  const owner = { call: vi.fn(async () => ownerAnswer as never), stepUp: vi.fn() };
  return { bridge, owner, port: createDesktopAuthoring({ bridge: () => bridge as never, owner: () => owner as never }) };
};

describe('desktop authoring', () => {
  it('writes notebooks, links and the review flag to the replica, with no owner call', async () => {
    const createCollection = vi.fn(async () => ok({ id: 'c1', kind: 'notebook', name: 'N', parentId: null, sort: 0, revision: 1, createdAt: 'x', updatedAt: 'x', trashedAt: null }));
    const removeLink = vi.fn(async () => ok({ removed: true }));
    const { port, owner } = setup({ createCollection, removeLink });
    await expect(port.createCollection({ name: 'N' })).resolves.toMatchObject({ id: 'c1' });
    await port.deleteLink('l1');
    expect(createCollection).toHaveBeenCalledWith({ name: 'N', parentId: null });
    expect(removeLink).toHaveBeenCalledWith({ linkId: 'l1' });
    expect(owner.call).not.toHaveBeenCalled();
  });

  it("keeps the replica's sentence for the owner's own mistake, and says needs the Hub without the method", async () => {
    const updateCollection = vi.fn(async () => ({ ok: false, error: { code: 'invalid', message: 'A collection cannot move under itself.' } }));
    const { port } = setup({ updateCollection });
    await expect(port.updateCollection('c1', { parentId: 'c2' })).rejects.toMatchObject({ kind: 'rejected', message: 'A collection cannot move under itself.' });
    await expect(port.resolveReview('i1')).rejects.toMatchObject({ kind: 'unavailable', reason: 'needs-hub' });
  });

  it('merges tags through the owner bridge and then syncs; an unsynced tag is refused without a call', async () => {
    const { port, owner, bridge } = setup();
    await port.mergeTags('a', 'b');
    expect(owner.call).toHaveBeenCalledWith('tags.merge', { id: 'a', body: { targetId: 'b' }, confirm: true });
    expect(bridge.syncNow).toHaveBeenCalledOnce();
    await expect(port.renameTag('local:x', 'y')).rejects.toMatchObject({ message: UNSYNCED_TAG_MESSAGE });
    expect(owner.call).toHaveBeenCalledOnce();
    await expect(setup({}, { ok: false, error: { code: 'signed-out', message: 'fixed' } }).port.trashAttachment('i', 'a')).rejects.toMatchObject({ kind: 'unauthorized', message: 'fixed' });
  });

  it('uploads piece by piece until done, reporting progress, and stops between pieces when cancelled', async () => {
    let n = 0;
    const uploadAttachmentPiece = vi.fn(async () => ok({ uploadId: 'u1', receivedBytes: ++n, totalBytes: 2, done: n === 2, sha256: n === 2 ? 'abc' : null }));
    const { port } = setup({ uploadAttachmentPiece });
    const onProgress = vi.fn();
    await expect(port.uploadFile({} as File, { onProgress })).resolves.toEqual({ uploadId: 'u1', sha256: 'abc', size: 2 });
    expect(uploadAttachmentPiece.mock.calls).toEqual([[{}, undefined], [{}, 'u1']]);
    expect(onProgress).toHaveBeenCalledTimes(2);

    n = 0;
    const abort = new AbortController();
    uploadAttachmentPiece.mockClear();
    await expect(port.uploadFile({} as File, { signal: abort.signal, onProgress: () => abort.abort() })).rejects.toMatchObject({ name: 'AbortError' });
    expect(uploadAttachmentPiece).toHaveBeenCalledOnce();
  });
});

import { describe, expect, it, vi } from 'vitest';
import { CardPreviewCache } from '@dude-devtools/savesphere-canvas';
import { SaveSphereError } from '../savesphere.port';
import { attachment, createFakeSaveSpherePort, item } from '../testing/fake-savesphere-port';
import { createReplicaChangeFeed } from './card-change-feed';
import { createPortCardPreviewSource } from './card-preview-source';

const SHA = 'c'.repeat(64);

describe('card previews from the SaveSphere port (Milestone 993, PD-234)', () => {
  it('a note is ready with title, at most three tags and its first lines', async () => {
    const port = createFakeSaveSpherePort({ getItem: vi.fn(async (id: string) => item(id, { title: 'Plan', tags: ['a', 'b', 'c', 'd'] })) });
    const source = createPortCardPreviewSource({ port: port as never, noteText: async () => 'First line\nSecond' });
    expect(await source.get('n1')).toEqual({ itemId: 'n1', state: 'ready', title: 'Plan', type: 'note', tags: ['a', 'b', 'c'], text: 'First line\nSecond' });
  });

  it('an unreadable body leaves the title and tags, not an unavailable card', async () => {
    const port = createFakeSaveSpherePort();
    const source = createPortCardPreviewSource({ port: port as never, noteText: async () => { throw new Error('no'); } });
    const preview = await source.get('n1');
    expect(preview.state).toBe('ready');
    expect(preview.text).toBeUndefined();
  });

  it('a trashed item is the trashed state with its title (Restore is offered), and carries no body or thumbnail', async () => {
    const noteText = vi.fn(async () => 'secret body');
    const port = createFakeSaveSpherePort({ getItem: vi.fn(async (id: string) => item(id, { trashedAt: '2026-12-02T10:00:00.000Z' })) });
    const preview = await createPortCardPreviewSource({ port: port as never, noteText }).get('n1');
    expect(preview).toMatchObject({ state: 'trashed', title: 'Title n1' });
    expect(preview.text).toBeUndefined();
    expect(noteText).not.toHaveBeenCalled();
  });

  it('a missing item is a tombstone, an unreachable Hub is unavailable', async () => {
    const missing = createFakeSaveSpherePort({ getItem: vi.fn(async () => { throw new SaveSphereError('not-found', 'gone'); }) });
    expect((await createPortCardPreviewSource({ port: missing as never }).get('n1')).state).toBe('tombstone');
    const down = createFakeSaveSpherePort({ getItem: vi.fn(async () => { throw new SaveSphereError('unreachable', 'down'); }) });
    expect((await createPortCardPreviewSource({ port: down as never }).get('n1')).state).toBe('unavailable');
    const odd = createFakeSaveSpherePort({ getItem: vi.fn(async () => { throw new TypeError('x'); }) });
    expect((await createPortCardPreviewSource({ port: odd as never }).get('n1')).state).toBe('unavailable');
  });

  it('a file item shows its image attachment as a thumbnail reference; SVG is never one; a PDF is a first-page reference', async () => {
    const onThumbnail = vi.fn();
    const list = vi.fn(async () => ({ attachments: [attachment('s', { mediaType: 'image/svg+xml', sha256: 'd'.repeat(64) }), attachment('p', { sha256: SHA })] }));
    const port = createFakeSaveSpherePort({ getItem: vi.fn(async (id: string) => item(id, { type: 'file' })), listAttachments: list });
    const preview = await createPortCardPreviewSource({ port: port as never, onThumbnail }).get('f1');
    expect(preview).toMatchObject({ state: 'ready', type: 'file', thumb: { kind: 'image', sha256: SHA } });
    expect(onThumbnail).toHaveBeenCalledWith(SHA, 'f1');
    const pdf = createFakeSaveSpherePort({
      getItem: vi.fn(async (id: string) => item(id, { type: 'file' })),
      listAttachments: vi.fn(async () => ({ attachments: [attachment('d', { mediaType: 'application/pdf', sha256: SHA }), attachment('t', { mediaType: 'image/png', trashedAt: '2026-12-02T10:00:00.000Z' })] })),
    });
    expect((await createPortCardPreviewSource({ port: pdf as never }).get('f1')).thumb).toEqual({ kind: 'pdf-page', sha256: SHA, page: 0 });
  });

  it('through the cache: a vault card never reaches the port, so the Hub web never shows a preview of it', async () => {
    const port = createFakeSaveSpherePort();
    const cache = new CardPreviewCache(createPortCardPreviewSource({ port: port as never }));
    const preview = cache.peekCard({ kind: 'card', data: { item: 'v1', vault: true } });
    expect(preview).toMatchObject({ state: 'vault-locked', title: 'Vault item' });
    await Promise.resolve();
    expect(port.getItem).not.toHaveBeenCalled();
    cache.dispose();
  });

  it('a hostile title cannot grow past the bounds once it passes the cache', async () => {
    const port = createFakeSaveSpherePort({ getItem: vi.fn(async (id: string) => item(id, { title: `<img onerror=x>${'t'.repeat(1000)}` })) });
    const cache = new CardPreviewCache(createPortCardPreviewSource({ port: port as never }));
    cache.peek('n1');
    await new Promise((r) => setTimeout(r, 0));
    expect(cache.peek('n1').title.length).toBeLessThanOrEqual(200);
    cache.dispose();
  });
});

describe('the replica change feed for cards', () => {
  const change = (items: string[], truncated = false) => ({ kind: 'changed' as const, change: { source: 'sync' as const, items, itemsTruncated: truncated, docs: [], state: false, outbox: false, blobs: false } });

  it('opens one listener with the first card and closes it with the last, and calls only the changed items', () => {
    let listener: ((e: ReturnType<typeof change>) => void) | null = null;
    const off = vi.fn();
    const replica = { subscribe: vi.fn((l: (e: ReturnType<typeof change>) => void) => { listener = l; return off; }) };
    const feed = createReplicaChangeFeed(replica as never);
    const a = vi.fn();
    const b = vi.fn();
    const stopA = feed.subscribe('a', a);
    const stopB = feed.subscribe('b', b);
    expect(replica.subscribe).toHaveBeenCalledTimes(1);
    listener!(change(['a']));
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
    listener!(change([], true));
    expect(a).toHaveBeenCalledTimes(2);
    expect(b).toHaveBeenCalledTimes(1);
    stopA();
    expect(off).not.toHaveBeenCalled();
    stopB();
    expect(off).toHaveBeenCalledTimes(1);
    listener!({ kind: 'status', status: {} } as never);
  });
});

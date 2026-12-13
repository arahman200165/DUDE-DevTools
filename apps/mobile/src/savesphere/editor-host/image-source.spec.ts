import { describe, expect, it, vi } from 'vitest';
import { BRIDGE_IMAGE_CHUNK_BYTES, BRIDGE_IMAGE_MAX_BYTES, encodeToEditor, parseToEditor } from '@dude-devtools/savesphere/bridge/index';
import type { AttachmentRow } from '../query';
import { imageDataMessages, loadNoteImage, type ImageSourceDeps } from './image-source';

const SHA = 'ab'.repeat(32);
const OTHER = 'cd'.repeat(32);
const ascii = (text: string): number[] => [...text].map(c => c.charCodeAt(0));
const be32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const png = (width: number, height: number, total: number): Uint8Array => {
  const out = new Uint8Array(total);
  out.set([0x89, ...ascii('PNG'), 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, ...ascii('IHDR'), ...be32(width), ...be32(height), 8, 6, 0, 0, 0]);
  return out;
};

const row = (overrides: Partial<AttachmentRow> = {}): AttachmentRow => ({
  id: 'att-1', itemId: 'note-1', sha256: SHA, name: 'cat.png', mediaType: 'image/png', size: 100, role: 'attachment', trashedAt: null, createdAt: '2026-12-10T10:00:00.000Z', blob: 'present', ...overrides,
});

interface Rig {
  deps: ImageSourceDeps;
  blobs: Map<string, Uint8Array>;
  rows: AttachmentRow[];
  fetched: string[];
  touched: string[];
  online: { value: boolean };
}

function rig(options: { rows?: AttachmentRow[]; itemType?: string | null; blobs?: Record<string, Uint8Array> } = {}): Rig {
  const blobs = new Map<string, Uint8Array>(Object.entries(options.blobs ?? { [SHA]: png(40, 30, 100) }));
  const rows = options.rows ?? [row()];
  const fetched: string[] = [];
  const touched: string[] = [];
  const online = { value: true };
  const deps: ImageSourceDeps = {
    replica: {
      getItem: async (id) => (id === 'note-1' && options.itemType !== null ? ({ type: (options.itemType ?? 'note') as 'note' }) : null),
      listAttachments: async (id) => rows.filter(r => r.itemId === id),
      touchBlob: async (sha) => { touched.push(sha); },
    },
    files: { read: async (sha, offset, length) => { const b = blobs.get(sha); return b === undefined ? null : b.slice(offset, offset + length); } },
    fetchAttachment: () => (online.value ? async (id: string) => { fetched.push(id); } : null),
  };
  return { deps, blobs, rows, fetched, touched, online };
}

describe('loadNoteImage', () => {
  it('answers the bytes of an attachment of the open note, typed from the bytes and not from the stored media type', async () => {
    const r = rig({ rows: [row({ mediaType: 'application/octet-stream', name: 'x.bin' })] });
    const answer = await loadNoteImage(r.deps, 'note-1', SHA);
    expect(answer).toMatchObject({ ok: true, mime: 'image/png' });
    expect(answer.ok && answer.bytes.byteLength).toBe(100);
    expect(r.touched).toEqual([SHA]);
  });

  it('reads a large blob piece by piece and returns every byte', async () => {
    const size = 5 * 1024 * 1024 + 7;
    const big = png(100, 100, size);
    big[size - 1] = 9;
    const r = rig({ rows: [row({ size })], blobs: { [SHA]: big } });
    const reads = vi.spyOn(r.deps.files, 'read');
    const answer = await loadNoteImage(r.deps, 'note-1', SHA);
    expect(answer.ok && answer.bytes[size - 1]).toBe(9);
    expect(reads.mock.calls.map(c => c[2])).toEqual([2 * 1024 * 1024, 2 * 1024 * 1024, 1024 * 1024 + 7]);
  });

  it('refuses a hash that is not an attachment of THIS item: another item, a trashed attachment, no attachment, a malformed hash', async () => {
    const other = rig({ rows: [row({ itemId: 'note-2' })] });
    expect(await loadNoteImage(other.deps, 'note-1', SHA)).toEqual({ ok: false, reason: 'not-attached' });
    const trashed = rig({ rows: [row({ trashedAt: '2026-12-10T11:00:00.000Z' })] });
    expect(await loadNoteImage(trashed.deps, 'note-1', SHA)).toEqual({ ok: false, reason: 'not-attached' });
    const none = rig({ rows: [], blobs: { [OTHER]: png(5, 5, 50) } });
    // The blob is on the phone (another note's picture), but this note does not own it.
    expect(await loadNoteImage(none.deps, 'note-1', OTHER)).toEqual({ ok: false, reason: 'not-attached' });
    for (const bad of ['', '../../x', SHA.toUpperCase(), SHA.slice(1), 'http://evil.test/a.png']) expect(await loadNoteImage(none.deps, 'note-1', bad)).toEqual({ ok: false, reason: 'not-attached' });
    expect(other.touched).toEqual([]);
  });

  it('refuses when the open item is missing, is not a note (a file, a canvas) or is a vault type', async () => {
    expect(await loadNoteImage(rig({ itemType: null }).deps, 'note-1', SHA)).toEqual({ ok: false, reason: 'not-attached' });
    for (const type of ['file', 'bookmark', 'vault']) expect(await loadNoteImage(rig({ itemType: type }).deps, 'note-1', SHA), type).toEqual({ ok: false, reason: 'not-attached' });
  });

  it('downloads a blob that is not on the phone through the sync path, then answers; offline or a failed download is not-cached', async () => {
    const absent = rig({ rows: [row({ blob: 'absent' })], blobs: {} });
    const bytes = png(40, 30, 100);
    absent.deps = { ...absent.deps, fetchAttachment: () => async (id: string) => { absent.fetched.push(id); absent.blobs.set(SHA, bytes); } };
    expect(await loadNoteImage(absent.deps, 'note-1', SHA)).toMatchObject({ ok: true, mime: 'image/png' });
    expect(absent.fetched).toEqual(['att-1']);

    const offline = rig({ rows: [row({ blob: 'absent' })], blobs: {} });
    offline.online.value = false;
    expect(await loadNoteImage(offline.deps, 'note-1', SHA)).toEqual({ ok: false, reason: 'not-cached' });

    const failing = rig({ rows: [row({ blob: 'absent' })], blobs: {} });
    failing.deps = { ...failing.deps, fetchAttachment: () => async () => { throw new Error('network'); } };
    expect(await loadNoteImage(failing.deps, 'note-1', SHA)).toEqual({ ok: false, reason: 'not-cached' });

    const silent = rig({ rows: [row({ blob: 'partial' })], blobs: {} });
    expect(await loadNoteImage(silent.deps, 'note-1', SHA)).toEqual({ ok: false, reason: 'not-cached' });
  });

  it('refuses a picture over the 50 MiB limit before reading anything', async () => {
    const r = rig({ rows: [row({ size: BRIDGE_IMAGE_MAX_BYTES + 1 })] });
    const reads = vi.spyOn(r.deps.files, 'read');
    expect(await loadNoteImage(r.deps, 'note-1', SHA)).toEqual({ ok: false, reason: 'too-large' });
    expect(reads).not.toHaveBeenCalled();
    // The limit itself is allowed: a blob shorter than its record then reads as not on the phone, not as too large.
    expect(await loadNoteImage(rig({ rows: [row({ size: BRIDGE_IMAGE_MAX_BYTES })], blobs: { [SHA]: png(2, 2, 64) } }).deps, 'note-1', SHA)).toEqual({ ok: false, reason: 'not-cached' });
  });

  it('refuses a huge-dimension picture by its header, however small the file', async () => {
    const r = rig({ blobs: { [SHA]: png(40_000, 40_000, 100) } });
    expect(await loadNoteImage(r.deps, 'note-1', SHA)).toEqual({ ok: false, reason: 'too-large' });
  });

  it('refuses SVG and anything else that is not a raster picture, even when the stored type says png', async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const asSvg = rig({ rows: [row({ size: svg.byteLength, name: 'cat.png', mediaType: 'image/png' })], blobs: { [SHA]: svg } });
    expect(await loadNoteImage(asSvg.deps, 'note-1', SHA)).toEqual({ ok: false, reason: 'type' });
    const html = new TextEncoder().encode('<html><body>hi</body></html>');
    expect(await loadNoteImage(rig({ rows: [row({ size: html.byteLength })], blobs: { [SHA]: html } }).deps, 'note-1', SHA)).toEqual({ ok: false, reason: 'type' });
    expect(await loadNoteImage(rig({ rows: [row({ size: 0 })] }).deps, 'note-1', SHA)).toEqual({ ok: false, reason: 'type' });
  });

  it('answers unavailable when the file layer or the replica throws, and never throws itself', async () => {
    const r = rig();
    r.deps = { ...r.deps, files: { read: async () => { throw new Error('disk'); } } };
    expect(await loadNoteImage(r.deps, 'note-1', SHA)).toEqual({ ok: false, reason: 'unavailable' });
    r.deps = { ...r.deps, replica: { ...r.deps.replica, getItem: async () => { throw new Error('db'); } } };
    expect(await loadNoteImage(r.deps, 'note-1', SHA)).toEqual({ ok: false, reason: 'unavailable' });
  });
});

describe('imageDataMessages', () => {
  it('splits an image into full chunks and a last one, and every frame passes the bridge parser', () => {
    const bytes = png(10, 10, BRIDGE_IMAGE_CHUNK_BYTES * 2 + 33);
    const messages = imageDataMessages('r1', SHA, 'image/png', bytes);
    expect(messages).toHaveLength(3);
    for (const message of messages) {
      const frame = encodeToEditor(message);
      expect(frame.ok).toBe(true);
      expect(frame.ok && parseToEditor(frame.frame).ok).toBe(true);
    }
    expect(messages.map(m => m.type === 'image-data' && [m.index, m.count, m.totalBytes])).toEqual([[0, 3, bytes.byteLength], [1, 3, bytes.byteLength], [2, 3, bytes.byteLength]]);
  });

  it('sends a tiny image as one chunk', () => {
    expect(imageDataMessages('r1', SHA, 'image/gif', png(1, 1, 30))).toHaveLength(1);
  });
});

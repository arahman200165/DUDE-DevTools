import type { BlobStore } from '../../../blobs/blob-store.js';
import { addBlobRef, recordBlob, removeBlobRef } from '../../../blobs/registry.js';
import { SaveSphereError, commit, iso } from '../../context.js';
import type { SaveSphereContext } from '../../context.js';
import { RECOVERY_LIMITS } from './ink-recovery.js';
import type { Pt } from './ink-recovery.js';
import { isVaultItem } from '../vault-guard.js';

/**
 * The hidden SaveSphere ink layer of a recovered PDF (32-SS4, Milestone 987; PD-231, PD-219): the strokes recovered from each handwritten page are KEPT as a derived artifact (kind `recovered-ink`, processor `samsung-ink-recovery`,
 * version `1`, source = the PDF's SHA-256), so recognition can be better later and the strokes can become editable ("Edit as ink" is a dated candidate, NOT built here, and the page is still shown as the PDF). It is hidden: nothing
 * lists it, searches it or shows it, and it is not a document layer.
 *
 * One artifact per source holds every page. Points are stored as integers in tenths of a point (the first point absolute, the rest as deltas), which keeps a page near 5 bytes a point. **Bounded**: a page keeps at most the ink
 * engine's own 150,000 points and 4,000 strokes (what recovery produced is already inside that), a layer at most `INK_LAYER_MAX_PAGES` pages and `INK_LAYER_MAX_BYTES`; a page that would break a bound is simply not kept (`layer-full`),
 * and recognition is unaffected. **Vault never**: refused by id before anything is read or written. The artifact is removed with its source like every derived artifact (the recognition sweep's orphan pruning, a purge's cascade).
 */
export const RECOVERED_INK_KIND = 'recovered-ink';
export const INK_LAYER_PROCESSOR = 'samsung-ink-recovery';
export const INK_LAYER_VERSION = '1';
export const INK_LAYER_MAX_BYTES = 8 * 1024 * 1024;
export const INK_LAYER_MAX_PAGES = 500;

export interface LayerPage { width: number; height: number; strokes: Pt[][] }
export type PutLayerOutcome = 'stored' | 'unchanged' | 'layer-full' | 'gone';

interface StoredPage { w: number; h: number; s: number[][] }
interface StoredLayer { v: 1; pages: Record<string, StoredPage> }

const tenths = (n: number): number => Math.round(n * 10);

export function encodeLayerPage(page: LayerPage): StoredPage {
  return {
    w: tenths(page.width), h: tenths(page.height),
    s: page.strokes.map((stroke) => {
      const flat: number[] = [];
      let px = 0, py = 0;
      stroke.forEach(([x, y], i) => { const ix = tenths(x), iy = tenths(y); flat.push(i === 0 ? ix : ix - px, i === 0 ? iy : iy - py); px = ix; py = iy; });
      return flat;
    }),
  };
}

export function decodeLayerPage(page: StoredPage): LayerPage {
  return {
    width: page.w / 10, height: page.h / 10,
    strokes: page.s.map((flat) => {
      const out: Pt[] = [];
      let x = 0, y = 0;
      for (let i = 0; i + 1 < flat.length; i += 2) { x = i === 0 ? flat[i]! : x + flat[i]!; y = i === 0 ? flat[i + 1]! : y + flat[i + 1]!; out.push([x / 10, y / 10]); }
      return out;
    }),
  };
}

function parseLayer(text: string): StoredLayer | undefined {
  try {
    const value = JSON.parse(text) as StoredLayer;
    return value.v === 1 && typeof value.pages === 'object' && value.pages !== null ? value : undefined;
  } catch { return undefined; }
}

export interface InkLayerStore {
  /** Adds or replaces one page's strokes in the source's layer. */
  put(itemId: string, source: string, pageNumber: number, page: LayerPage): Promise<PutLayerOutcome>;
  /** The kept strokes of a source by page number, or undefined when there is no layer. */
  read(itemId: string, source: string): Promise<Map<number, LayerPage> | undefined>;
}

export function createInkLayerStore(ctx: SaveSphereContext, deps: { blobs?: Pick<BlobStore, 'put' | 'open'> }): InkLayerStore {
  const { db } = ctx;
  let lock: Promise<unknown> = Promise.resolve();

  const rowOf = (itemId: string, source: string): { id: string; output_sha256: string | null } | undefined =>
    db.prepare('SELECT id, output_sha256 FROM derived_artifacts WHERE item_id = ? AND source_sha256 = ? AND processor = ? AND processor_version = ? AND kind = ?')
      .get(itemId, source, INK_LAYER_PROCESSOR, INK_LAYER_VERSION, RECOVERED_INK_KIND) as { id: string; output_sha256: string | null } | undefined;

  async function load(sha: string | null): Promise<StoredLayer> {
    if (sha === null || deps.blobs === undefined) return { v: 1, pages: {} };
    const chunks: Buffer[] = [];
    let length = 0;
    const stream = await deps.blobs.open(sha);
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      length += chunk.length;
      if (length > INK_LAYER_MAX_BYTES) { stream.destroy(); return { v: 1, pages: {} }; }
      chunks.push(chunk);
    }
    return parseLayer(Buffer.concat(chunks, length).toString('utf8')) ?? { v: 1, pages: {} };
  }

  async function putLocked(itemId: string, source: string, pageNumber: number, page: LayerPage): Promise<PutLayerOutcome> {
    if (isVaultItem(db, itemId)) throw new SaveSphereError('vault-type', 'A vault item is never recognized on the Hub.');
    if (deps.blobs === undefined) throw new SaveSphereError('invalid', 'Recognition results cannot be stored on this Hub.');
    const live = db.prepare('SELECT trashed_at FROM items WHERE id = ?').get(itemId) as { trashed_at: string | null } | undefined;
    if (live === undefined || live.trashed_at !== null) return 'gone';
    if (page.strokes.length > RECOVERY_LIMITS.maxStrokes || page.strokes.reduce((n, s) => n + s.length, 0) > RECOVERY_LIMITS.maxStrokePoints) return 'layer-full';
    const existing = rowOf(itemId, source);
    const layer = await load(existing?.output_sha256 ?? null);
    const key = String(pageNumber);
    if (!(key in layer.pages) && Object.keys(layer.pages).length >= INK_LAYER_MAX_PAGES) return 'layer-full';
    const encoded = encodeLayerPage(page);
    if (JSON.stringify(layer.pages[key]) === JSON.stringify(encoded)) return 'unchanged';
    layer.pages[key] = encoded;
    const file = Buffer.from(JSON.stringify(layer), 'utf8');
    if (file.length > INK_LAYER_MAX_BYTES) return 'layer-full';
    const stored = await deps.blobs.put(file, { maxBytes: INK_LAYER_MAX_BYTES });
    return commit(ctx, (): PutLayerOutcome => {
      const still = db.prepare('SELECT trashed_at FROM items WHERE id = ?').get(itemId) as { trashed_at: string | null } | undefined;
      if (still === undefined || still.trashed_at !== null) return 'gone';
      const at = ctx.now();
      recordBlob(db, { sha256: stored.sha256, size: stored.size, now: at, created: stored.created });
      const current = rowOf(itemId, source);
      if (current !== undefined) {
        if (current.output_sha256 !== null && current.output_sha256 !== stored.sha256) removeBlobRef(db, { sha256: current.output_sha256, ownerKind: 'derived-artifact', ownerId: current.id, now: at });
        db.prepare('UPDATE derived_artifacts SET output_sha256 = ?, output_size = ? WHERE id = ?').run(stored.sha256, stored.size, current.id);
        addBlobRef(db, { sha256: stored.sha256, ownerKind: 'derived-artifact', ownerId: current.id, now: at });
      } else {
        const id = ctx.newId();
        db.prepare(
          `INSERT INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, params_hash, state, error, output_sha256, output_size, created_at)
           VALUES(?, ?, ?, ?, ?, ?, 'ink-layer-1', 'ok', NULL, ?, ?, ?)`,
        ).run(id, itemId, RECOVERED_INK_KIND, source, INK_LAYER_PROCESSOR, INK_LAYER_VERSION, stored.sha256, stored.size, iso(at));
        addBlobRef(db, { sha256: stored.sha256, ownerKind: 'derived-artifact', ownerId: id, now: at });
      }
      return 'stored';
    });
  }

  return {
    put(itemId, source, pageNumber, page) {
      const run = lock.then(() => putLocked(itemId, source, pageNumber, page));
      lock = run.catch(() => undefined);
      return run;
    },
    async read(itemId, source) {
      if (isVaultItem(db, itemId)) return undefined;
      const row = rowOf(itemId, source);
      if (row === undefined || row.output_sha256 === null) return undefined;
      const layer = await load(row.output_sha256);
      const pages = new Map<number, LayerPage>();
      for (const [key, value] of Object.entries(layer.pages)) pages.set(Number(key), decodeLayerPage(value));
      return pages;
    },
  };
}

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { loadSqliteVecInto, probeSqliteVec } from '../../../db/sqlite-vec.js';
import type { SqliteVecState } from '../../../db/sqlite-vec.js';
import { VECTOR_DEFAULT_INT8_SCALE } from './vector-constants.js';
import { createVectorStore } from './vector-store.js';
import type { VectorModelMeta, VectorStore } from './vector-store.js';

/** Test-only helpers for the vector component specs (never imported by production code). */

/** The pinned Windows library vendored by `npm run hub:sqlite-vec`; the real-library specs skip with a clear message when it cannot load (another platform, not fetched). */
export const VENDORED_VEC = path.resolve(import.meta.dirname, '..', '..', '..', '..', '..', '..', 'build', 'vendor', 'sqlite-vec', 'vec0.dll');
export const realLoader = (db: DatabaseSync): SqliteVecState => loadSqliteVecInto(db, VENDORED_VEC);
export const realLibraryLoads: boolean = existsSync(VENDORED_VEC) && probeSqliteVec(VENDORED_VEC).available;
export const REAL_LIBRARY_SKIP_NOTE = 'skipped: the pinned sqlite-vec library does not load on this machine (run "npm run hub:sqlite-vec" on Windows x64)';

export const TEST_MODEL: VectorModelMeta = { modelId: 'bge-small-en-v1.5-int8', dimension: 384, quantization: 'int8', scale: VECTOR_DEFAULT_INT8_SCALE, tokenizerHash: 'tok-a' };

/** A seeded generator (xorshift32 + Box-Muller). */
export function seeded(seed: number): { u: () => number; g: () => number } {
  let s = seed >>> 0 || 1;
  const u = (): number => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return (s >>> 0) / 4294967296; };
  const g = (): number => Math.sqrt(-2 * Math.log(Math.max(u(), 1e-12))) * Math.cos(2 * Math.PI * u());
  return { u, g };
}

/** `n` deterministic UNIT vectors (components of std 1/sqrt(dimension), like the real model's L2-normalized output, so the global scale of 235.9 puts them well inside the int8 range). */
export function seededVectors(n: number, dimension = 384, seed = 7): Float32Array[] {
  const { g } = seeded(seed);
  return Array.from({ length: n }, () => {
    const v = Float32Array.from({ length: dimension }, () => g());
    let norm = 0;
    for (const x of v) norm += x * x;
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < v.length; i += 1) v[i] = (v[i] as number) / norm;
    return v;
  });
}

export interface StoreHarness { dir: string; file: string; store: VectorStore; reopen(): VectorStore; cleanup(): void }

export function openStoreHarness(options: { loadLibrary?: (db: DatabaseSync) => SqliteVecState; now?: () => number } = {}): StoreHarness {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dude-vectors-'));
  const file = path.join(dir, 'vectors.db');
  const stores: VectorStore[] = [];
  const make = (): VectorStore => { const s = createVectorStore({ file, loadLibrary: options.loadLibrary ?? realLoader, ...(options.now === undefined ? {} : { now: options.now }) }); stores.push(s); return s; };
  const first = make();
  return { dir, file, store: first, reopen: () => { first.close(); return make(); }, cleanup: () => { for (const s of stores) s.close(); rmSync(dir, { recursive: true, force: true }); } };
}

/** The brute-force oracle: L2 distance between the int8 quantizations (what the scan computes). */
export function bruteForceNearest(vectors: ReadonlyArray<{ id: string; q: Int8Array }>, query: Int8Array, k: number): Array<{ id: string; distance: number }> {
  return vectors.map((v) => {
    let sum = 0;
    for (let i = 0; i < query.length; i += 1) { const d = (v.q[i] as number) - (query[i] as number); sum += d * d; }
    return { id: v.id, distance: Math.sqrt(sum) };
  }).sort((a, b) => a.distance - b.distance || (a.id < b.id ? -1 : 1)).slice(0, k);
}

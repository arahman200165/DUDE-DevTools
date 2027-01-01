/**
 * The vector component's constants (32-SS5, Milestone 1028; PD-255 as amended by spike 1002, [RESULTS](../../../../../../docs/delivery/spikes/ss5/vectors/RESULTS.md)).
 *
 * - **Dimension.** 384 (bge-small-en-v1.5). It is a property of the stored model, not of the code: the `vec0` table is declared from the model meta, so another model of another size is a `reset`.
 * - **Quantization.** `int8` with ONE fixed global scale: 127 over the largest absolute component the model produces. The unit vectors of bge-small-en-v1.5 have a largest component of about 0.538 over the spike corpus,
 *   so the scale is 127 / 0.538 = **235.9** (the spike's `S = 127 / maxAbs(E)`), and `q = round(x * scale)` is clamped to -127..127. The scale is recorded in `vector_meta` with the model id, dimension and quantization, and the query vector uses the same scale. sqlite-vec's built-in `'unit'` mapping is NOT used (recall@10 0.900 at
 *   400,000 rows against 0.954 for the global scale). `float32` stays an owner setting (`savesphere.ai.embeddings:quantization`) but only int8 is built: the store refuses `float32` with `unsupported-quantization`.
 * - **Search.** An exact linear scan (sqlite-vec's `vec0` has no ANN index), about 0.65 ms per 1,000 int8 rows; `k` is capped at the library's 4,096. The table's chunk size is small (`VECTOR_CHUNK_SIZE`) because the library picks each chunk's best `min(k, chunk)` with one linear pass per pick: at its default of 1,024 rows, k = 800 (a filtered search) cost twice k = 200; at 128 they cost about the same (Milestone 1116).
 */
export const VECTOR_SCHEMA_VERSION = 1;
export const VECTOR_DEFAULT_DIMENSION = 384;
/** The largest absolute component of a bge-small-en-v1.5 unit vector over the spike corpus (127 / 235.9). */
export const VECTOR_INT8_MAX_ABS = 127 / 235.9;
/** The fixed global int8 scale of bge-small-en-v1.5: 127 over the largest absolute component, 235.9 (PD-255, spike 1002). A unit vector times this scale fills the int8 range. */
export const VECTOR_DEFAULT_INT8_SCALE = 235.9;
export const VECTOR_KNN_K_MAX = 4096;
/** Rows per `vec0` chunk of a store created or reset from now on; an older store keeps its 1,024 (same results, slower at a large `k`) until its vectors are rebuilt. */
export const VECTOR_CHUNK_SIZE = 128;
export const VECTORS_DB_FILE = 'vectors.db';
export const VECTOR_QUANTIZATIONS = ['int8', 'float32'] as const;
export type VectorQuantization = (typeof VECTOR_QUANTIZATIONS)[number];

/** The kind of a passage that is NOT embedded: a summary restates the item it summarizes. Every other `doc_blocks` row with text is embeddable (a body block, a property, an `ink` snapshot, an `ocr`, `transcript` or `annotation` passage). */
export const VECTOR_EXCLUDED_PASSAGE_KINDS = ['summary'] as const;

/** The cosine similarity of two unit vectors from the store's L2 distance over int8 units: `1 - (d / scale)^2 / 2`, clamped to 0..1. */
export function similarityOfDistance(distance: number, scale: number): number {
  const ratio = distance / (scale > 0 ? scale : VECTOR_DEFAULT_INT8_SCALE);
  return Math.max(0, Math.min(1, 1 - (ratio * ratio) / 2));
}

/** Quantizes a float vector to int8 with the global scale: `round(x * scale)` clamped to -127..127 (a non-finite component is 0). */
export function quantizeInt8(vector: ArrayLike<number>, scale: number = VECTOR_DEFAULT_INT8_SCALE, out: Int8Array = new Int8Array(vector.length)): Int8Array {
  for (let i = 0; i < vector.length; i += 1) {
    const x = Math.round((vector[i] as number) * scale);
    out[i] = Number.isFinite(x) ? (x > 127 ? 127 : x < -127 ? -127 : x) : 0;
  }
  return out;
}

/** The inverse of `quantizeInt8` (an approximation: the rounding error is at most `0.5 / scale` per component). */
export function dequantizeInt8(vector: ArrayLike<number>, scale: number = VECTOR_DEFAULT_INT8_SCALE): Float32Array {
  const out = new Float32Array(vector.length);
  for (let i = 0; i < vector.length; i += 1) out[i] = (vector[i] as number) / scale;
  return out;
}

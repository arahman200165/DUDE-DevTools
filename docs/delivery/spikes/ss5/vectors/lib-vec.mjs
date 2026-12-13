// Shared helpers for the scale and recall scripts: loading the real embeddings, the seeded synthetic generator, quantizers and a vec0 opener (hash-pinned vec0.dll).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';

export const D = 384;
export const DLL = path.resolve(import.meta.dirname, '../../../../../build/vendor/sqlite-vec/vec0.dll');
export const DLL_SHA256 = 'fcf98662a7ad9dce394b96a88f91032047823831b951c76636787c312a6476e6';
export function openVec(file) {
  if (createHash('sha256').update(readFileSync(DLL)).digest('hex') !== DLL_SHA256) throw new Error('vec0.dll hash mismatch');
  const db = new DatabaseSync(file, { allowExtension: true });
  db.loadExtension(DLL); db.enableLoadExtension(false);
  for (const p of ['journal_mode = WAL', 'synchronous = FULL', 'foreign_keys = ON', 'busy_timeout = 5000']) db.exec(`PRAGMA ${p}`);
  return db;
}
export const loadF32 = (file) => { const b = readFileSync(file); return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4); };
export const realEmbeddings = (tag = 'bge-small-fp32') => ({ E: loadF32(`embeddings/${tag}.f32`), Q: loadF32(`embeddings/${tag}.queries.f32`) });
export function rng(seed) { let s = seed >>> 0; const u = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; }; const g = () => { const a = Math.max(u(), 1e-12), b = u(); return Math.sqrt(-2 * Math.log(a)) * Math.cos(2 * Math.PI * b); }; return { u, g }; }
/** Row r (0-based): the real vector while r < n0, otherwise a seeded perturbation of a random real vector (cosine to its base about 0.65 to 0.96). SYNTHETIC. */
export function makeRowFn(E, n0, seed = 4242) {
  const r = rng(seed); const baseOf = new Int32Array(0);
  return (i, out) => {
    if (i < n0) { out.set(E.subarray(i * D, (i + 1) * D)); return; }
    const g = rng(seed ^ Math.imul(i, 2654435761)); const b = Math.floor(g.u() * n0); const a = 0.3 + g.u() * 0.9;
    let nn = 0; const noise = new Float32Array(D); for (let d = 0; d < D; d++) { noise[d] = g.g(); nn += noise[d] * noise[d]; } nn = Math.sqrt(nn);
    let vn = 0; for (let d = 0; d < D; d++) { out[d] = E[b * D + d] + (a * noise[d]) / nn; vn += out[d] * out[d]; } vn = Math.sqrt(vn);
    for (let d = 0; d < D; d++) out[d] /= vn;
  };
}
export const f32bytes = (v) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
export function maxAbs(E) { let m = 0; for (let i = 0; i < E.length; i++) { const a = Math.abs(E[i]); if (a > m) m = a; } return m; }
export function quantInt8(v, scale, out = new Int8Array(D)) { for (let d = 0; d < D; d++) { const x = Math.round(v[d] * scale); out[d] = x > 127 ? 127 : x < -127 ? -127 : x; } return out; }
export const i8bytes = (v) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
/** Variants: how the column is declared and how a float vector is bound on insert and on query. */
export function variantSpec(name, E) {
  const S = 127 / maxAbs(E); const tmp = new Int8Array(D);
  switch (name) {
    case 'float': return { ddl: `embedding float[${D}]`, insertExpr: '?', queryExpr: '?', bind: (v) => f32bytes(v), bytesPerRow: D * 4 };
    case 'float-cos': return { ddl: `embedding float[${D}] distance_metric=cosine`, insertExpr: '?', queryExpr: '?', bind: (v) => f32bytes(v), bytesPerRow: D * 4 };
    case 'int8': return { ddl: `embedding int8[${D}]`, insertExpr: 'vec_int8(?)', queryExpr: 'vec_int8(?)', bind: (v) => i8bytes(quantInt8(v, S, tmp)), bytesPerRow: D, note: `global scale ${S.toFixed(2)} (127/max|x|)` };
    case 'int8unit': return { ddl: `embedding int8[${D}]`, insertExpr: "vec_quantize_int8(?, 'unit')", queryExpr: "vec_quantize_int8(?, 'unit')", bind: (v) => f32bytes(v), bytesPerRow: D, note: "sqlite-vec built-in 'unit' (x*127, clamped)" };
    case 'bit': return { ddl: `embedding bit[${D}]`, insertExpr: 'vec_quantize_binary(?)', queryExpr: 'vec_quantize_binary(?)', bind: (v) => f32bytes(v), bytesPerRow: D / 8 };
    default: throw new Error(`unknown variant ${name}`);
  }
}
export const pct = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

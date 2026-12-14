/**
 * A small protobuf reader and writer (32-SS5, Milestone 1019, PD-250): only what the three Anki messages need, no dependency.
 *
 * Reading is bounded and total: truncated input, group wire types (3 and 4), a varint over 10 bytes or over 2^53, field number 0 and more than
 * `maxFields` fields are a `ProtoError`; nothing else is ever thrown. Length-delimited values are views (`subarray`), never copies.
 */
export class ProtoError extends Error {
  constructor() {
    super('The protobuf data is malformed.');
    this.name = 'ProtoError';
  }
}

export type ProtoField =
  | { field: number; wire: 0; value: number }
  | { field: number; wire: 1 | 5; value: Uint8Array }
  | { field: number; wire: 2; value: Uint8Array };

/** Reads one varint; returns the value and the next position. Throws `ProtoError`. */
export function readVarint(buf: Uint8Array, pos: number): [value: number, next: number] {
  let result = 0;
  let mul = 1;
  for (let i = 0; i < 10; i++) {
    if (pos >= buf.length) throw new ProtoError();
    const b = buf[pos++]!;
    result += (b & 0x7f) * mul;
    mul *= 128;
    if (result > Number.MAX_SAFE_INTEGER) throw new ProtoError();
    if ((b & 0x80) === 0) return [result, pos];
  }
  throw new ProtoError();
}

/** Decodes every field of a message, in order. Throws `ProtoError` only. */
export function readFields(buf: Uint8Array, maxFields = 100_000): ProtoField[] {
  const out: ProtoField[] = [];
  let pos = 0;
  while (pos < buf.length) {
    if (out.length >= maxFields) throw new ProtoError();
    let key: number;
    [key, pos] = readVarint(buf, pos);
    const field = Math.floor(key / 8);
    const wire = key % 8;
    if (field === 0) throw new ProtoError();
    if (wire === 0) {
      let value: number;
      [value, pos] = readVarint(buf, pos);
      out.push({ field, wire, value });
    } else if (wire === 2) {
      let len: number;
      [len, pos] = readVarint(buf, pos);
      if (pos + len > buf.length) throw new ProtoError();
      out.push({ field, wire, value: buf.subarray(pos, pos + len) });
      pos += len;
    } else if (wire === 1 || wire === 5) {
      const size = wire === 1 ? 8 : 4;
      if (pos + size > buf.length) throw new ProtoError();
      out.push({ field, wire, value: buf.subarray(pos, pos + size) });
      pos += size;
    } else throw new ProtoError();
  }
  return out;
}

export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

export function encodeVarint(n: number): Uint8Array {
  if (!Number.isFinite(n) || n < 0 || n > Number.MAX_SAFE_INTEGER) throw new RangeError('A varint must be a non-negative safe integer.');
  const out: number[] = [];
  let v = Math.floor(n);
  while (v >= 128) { out.push((v % 128) | 0x80); v = Math.floor(v / 128); }
  out.push(v);
  return Uint8Array.from(out);
}

export const encodeVarintField = (field: number, n: number): Uint8Array => concatBytes([encodeVarint(field * 8), encodeVarint(n)]);
export const encodeBytesField = (field: number, bytes: Uint8Array): Uint8Array => concatBytes([encodeVarint(field * 8 + 2), encodeVarint(bytes.length), bytes]);

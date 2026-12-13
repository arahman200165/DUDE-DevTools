// Minimal protobuf codec for the three Anki messages the importer needs (no dependency; protobufjs is not used). Field numbers from ankitects/anki
// proto/anki/import_export.proto and notetypes.proto (read 2026-12-13): PackageMetadata { Version version = 1 }, MediaEntries { repeated MediaEntry entries = 1 },
// MediaEntry { string name = 1; uint32 size = 2; bytes sha1 = 3; optional uint32 legacy_zip_filename = 255 }, Notetype.Config { Kind kind = 1 (0 normal, 1 cloze) ... },
// Notetype.Template.Config { string q_format = 1; string a_format = 2 }.
// Decoding is bounded: truncated input, groups (wire types 3 and 4), varints over 10 bytes and more than `maxFields` fields are errors.
export class ProtoError extends Error { constructor() { super('The protobuf data is malformed.'); this.name = 'ProtoError'; } }

export function readVarint(buf, pos) {
  let result = 0, mul = 1;
  for (let i = 0; i < 10; i++) {
    if (pos >= buf.length) throw new ProtoError();
    const b = buf[pos++]; result += (b & 0x7f) * mul; mul *= 128;
    if ((b & 0x80) === 0) return [result, pos];
  }
  throw new ProtoError();
}

export function* fieldsOf(buf, maxFields = 100_000) {
  let pos = 0, count = 0;
  while (pos < buf.length) {
    if (++count > maxFields) throw new ProtoError();
    let key; [key, pos] = readVarint(buf, pos); const field = Math.floor(key / 8), wire = key % 8;
    if (wire === 0) { let v; [v, pos] = readVarint(buf, pos); yield { field, wire, value: v }; }
    else if (wire === 2) { let len; [len, pos] = readVarint(buf, pos); if (pos + len > buf.length) throw new ProtoError(); yield { field, wire, value: buf.subarray(pos, pos + len) }; pos += len; }
    else if (wire === 1) { if (pos + 8 > buf.length) throw new ProtoError(); yield { field, wire, value: buf.subarray(pos, pos + 8) }; pos += 8; }
    else if (wire === 5) { if (pos + 4 > buf.length) throw new ProtoError(); yield { field, wire, value: buf.subarray(pos, pos + 4) }; pos += 4; }
    else throw new ProtoError();
  }
}

const varint = (n) => { const out = []; while (n >= 128) { out.push((n % 128) | 0x80); n = Math.floor(n / 128); } out.push(n); return Buffer.from(out); };
export const encVarintField = (field, n) => Buffer.concat([varint(field * 8), varint(n)]);
export const encBytesField = (field, bytes) => { const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes); return Buffer.concat([varint(field * 8 + 2), varint(b.length), b]); };

export const PACKAGE_VERSION = { UNKNOWN: 0, LEGACY_1: 1, LEGACY_2: 2, LATEST: 3 };
export const decodePackageMetadata = (buf) => { let version = 0; for (const f of fieldsOf(buf, 16)) if (f.field === 1 && f.wire === 0) version = f.value; return version; };
export const encodePackageMetadata = (version) => encVarintField(1, version);

export function decodeMediaEntries(buf, maxEntries) {
  const out = [];
  for (const f of fieldsOf(buf, maxEntries * 5 + 16)) {
    if (f.field !== 1 || f.wire !== 2) continue;
    if (out.length >= maxEntries) throw new RangeError('too-many-media');
    const e = { name: '', size: 0, sha1: null, legacyIndex: null };
    for (const g of fieldsOf(f.value, 16)) {
      if (g.field === 1 && g.wire === 2) e.name = g.value.toString('utf8'); else if (g.field === 2 && g.wire === 0) e.size = g.value; else if (g.field === 3 && g.wire === 2) e.sha1 = g.value.toString('hex'); else if (g.field === 255 && g.wire === 0) e.legacyIndex = g.value;
    }
    out.push(e);
  }
  return out;
}
export const encodeMediaEntries = (entries) => Buffer.concat(entries.map((e) => encBytesField(1, Buffer.concat([encBytesField(1, e.name), encVarintField(2, e.size), encBytesField(3, Buffer.from(e.sha1, 'hex'))]))));

export const encodeNotetypeConfig = ({ kind = 0, css = '' }) => Buffer.concat([encVarintField(1, kind), encBytesField(3, css)]);
export const notetypeKind = (buf) => { let k = 0; for (const f of fieldsOf(buf, 64)) if (f.field === 1 && f.wire === 0) k = f.value; return k; };
export const encodeTemplateConfig = ({ qfmt, afmt }) => Buffer.concat([encBytesField(1, qfmt), encBytesField(2, afmt)]);
export const templateFormats = (buf) => { let q = '', a = ''; for (const f of fieldsOf(buf, 64)) { if (f.field === 1 && f.wire === 2) q = f.value.toString('utf8'); else if (f.field === 2 && f.wire === 2) a = f.value.toString('utf8'); } return { qfmt: q, afmt: a }; };

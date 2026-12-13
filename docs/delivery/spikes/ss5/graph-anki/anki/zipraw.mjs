// A tiny ZIP writer for fixtures and the hostile corpus: arbitrary entry names (as bytes), duplicates, NUL, unix modes (symlinks), stored or raw-deflate entries.
// (fflate's zipSync keys entries by name in an object, so it cannot write duplicates or odd names.) No ZIP64, no encryption flag unless asked.
import { deflateRawSync } from 'node:zlib';
const crcTable = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(buf, crc = 0) { crc = ~crc >>> 0; for (let i = 0; i < buf.length; i++) crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8); return ~crc >>> 0; }
/** entries: [{ name: string|Buffer, data: Buffer, method?: 0|8, unixMode?: number, encrypted?: boolean, rawDeflated?: Buffer (precompressed body for `method 8`), uncompressedSize?, crc? }] */
export function buildZip(entries, { comment = '' } = {}) {
  const parts = []; const cd = []; let offset = 0;
  for (const e of entries) {
    const name = Buffer.isBuffer(e.name) ? e.name : Buffer.from(e.name, 'utf8'); const method = e.method ?? 0;
    const body = e.rawDeflated ?? (method === 8 ? deflateRawSync(e.data, { level: 6 }) : e.data); const usize = e.uncompressedSize ?? e.data?.length ?? 0; const crc = e.crc ?? (e.data ? crc32(e.data) : 0);
    const flags = (e.encrypted ? 1 : 0) | 0x800;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags, 6); lh.writeUInt16LE(method, 8); lh.writeUInt32LE(0x58210000, 10); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(usize, 22); lh.writeUInt16LE(name.length, 26);
    parts.push(lh, name, body);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE((e.unixMode !== undefined ? 3 << 8 : 0) | 20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(flags, 8); ch.writeUInt16LE(method, 10); ch.writeUInt32LE(0x58210000, 12); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(usize, 24); ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(e.unixMode !== undefined ? (e.unixMode << 16) >>> 0 : 0, 38); ch.writeUInt32LE(offset, 42); cd.push(ch, name);
    offset += lh.length + name.length + body.length;
  }
  const cdBuf = Buffer.concat(cd); const eocd = Buffer.alloc(22); const c = Buffer.from(comment); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10); eocd.writeUInt32LE(cdBuf.length, 12); eocd.writeUInt32LE(offset, 16); eocd.writeUInt16LE(c.length, 20);
  return Buffer.concat([...parts, cdBuf, eocd, c]);
}

import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { test } from 'node:test';
import { BLANK_SHARE, check, contentShare, isBlank } from '../apps/mobile/.maestro/live/screenshot-blank.mjs';

// The assertion helper of the live FLAG_SECURE flow (32-SS5, Milestone 1042, PD-261): a PNG is "blank" when it is uniformly black, which is how a FLAG_SECURE window is captured.
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = buffer => { let c = 0xffffffff; for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) { const length = Buffer.alloc(4); length.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type, 'latin1'), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body)); return Buffer.concat([length, body, crc]); }
/** An RGBA PNG whose pixel (x, y) is `pixel(x, y)`, every row stored with `filter` (0 none, 1 sub, 2 up) so the un-filtering is exercised. */
function png(width, height, pixel, filter = 0) {
  const stride = width * 4; const rows = []; let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(stride); for (let x = 0; x < width; x++) Buffer.from(pixel(x, y)).copy(row, x * 4);
    const out = Buffer.alloc(stride + 1); out[0] = filter;
    for (let i = 0; i < stride; i++) out[i + 1] = (row[i] - (filter === 1 ? (i >= 4 ? row[i - 4] : 0) : filter === 2 ? previous[i] : 0)) & 0xff;
    rows.push(out); previous = row;
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

const BLACK = [0, 0, 0, 255];
test('an opaque black screenshot (what FLAG_SECURE produces) is blank, whichever row filter the encoder used', () => {
  for (const filter of [0, 1, 2]) assert.equal(isBlank(png(60, 40, () => BLACK, filter)), true, `filter ${filter}`);
});
test('a screenshot with real content is not blank', () => {
  const page = png(60, 40, (x, y) => (y < 20 ? [30, 30, 30, 255] : [250, 250, 250, 255]), 2);
  assert.equal(isBlank(page), false);
  assert.ok(contentShare(page).share > 0.4);
});
test('a handful of stray bright pixels stays under the threshold, a larger patch does not', () => {
  const stray = png(100, 100, (x, y) => (x === 3 && y === 3 ? [255, 255, 255, 255] : BLACK));
  assert.ok(contentShare(stray).share <= BLANK_SHARE && isBlank(stray));
  assert.equal(isBlank(png(100, 100, (x, y) => (x < 20 && y < 20 ? [255, 255, 255, 255] : BLACK))), false);
});
test('check demands blank vault screenshots AND a visible control, and reports unreadable files instead of passing', () => {
  const files = { 'vault.png': png(20, 20, () => BLACK), 'home.png': png(20, 20, () => [200, 200, 200, 255]), 'leak.png': png(20, 20, () => [200, 200, 200, 255]), 'dead.png': png(20, 20, () => BLACK), 'junk.png': Buffer.from('not a png at all, really not') };
  const read = file => files[file];
  assert.deepEqual(check({ blank: ['vault.png'], visible: ['home.png'] }, read), []);
  assert.match(check({ blank: ['leak.png'], visible: [] }, read)[0], /NOT blank/);
  assert.match(check({ blank: ['vault.png'], visible: ['dead.png'] }, read)[0], /proves nothing/);
  assert.match(check({ blank: ['junk.png'], visible: [] }, read)[0], /not a PNG/);
  assert.match(check({ blank: [], visible: ['home.png'] }, read)[0], /no --blank/);
});

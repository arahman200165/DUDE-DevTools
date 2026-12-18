// Decides whether a PNG screenshot is blank (32-SS5, Milestone 1042, PD-261, OWED-ANDROID-FLAG-SECURE-DEVICE). A window with FLAG_SECURE comes out of adb screencap and Maestro's takeScreenshot as a uniformly
// black image. Dependency-free: it reads 8-bit, non-interlaced RGB or RGBA PNG (what screencap writes), un-filters it and measures the share of pixels that are not near black.
//   node apps/mobile/.maestro/live/screenshot-blank.mjs --blank vault-secure-locked.png vault-secure-unlock.png --visible home-control.png
// Exit 0 when every --blank file is blank and every --visible file is not; exit 1 and a line per failure otherwise. Prints no pixel content.
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** A pixel counts as content when any channel is above this (0 to 255). */
export const NEAR_BLACK = 16;
/** The image is blank when at most this share of its pixels is content. */
export const BLANK_SHARE = 0.002;

/** `{ width, height, share }`: the share (0 to 1) of pixels with a channel above NEAR_BLACK. Throws on anything it does not understand (never guesses "blank"). */
export function contentShare(png) {
  if (png.length < 33 || !png.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG');
  let width = 0; let height = 0; let channels = 0;
  const idat = [];
  for (let offset = 8; offset + 8 <= png.length;) {
    const length = png.readUInt32BE(offset); const type = png.toString('latin1', offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      const depth = data[8]; const colour = data[9]; const interlace = data[12];
      if (depth !== 8 || interlace !== 0 || (colour !== 2 && colour !== 6)) throw new Error('only 8-bit non-interlaced RGB or RGBA PNG is supported');
      channels = colour === 6 ? 4 : 3;
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    offset += 12 + length;
  }
  if (width === 0 || height === 0 || idat.length === 0) throw new Error('incomplete PNG');
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  if (raw.length !== (stride + 1) * height) throw new Error('unexpected PNG data length');
  let previous = Buffer.alloc(stride);
  let content = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const row = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? row[x - channels] : 0; const up = previous[x]; const upLeft = x >= channels ? previous[x - channels] : 0;
      let add = 0;
      if (filter === 1) add = left; else if (filter === 2) add = up; else if (filter === 3) add = (left + up) >> 1;
      else if (filter === 4) { const p = left + up - upLeft; const pa = Math.abs(p - left); const pb = Math.abs(p - up); const pc = Math.abs(p - upLeft); add = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft; }
      else if (filter !== 0) throw new Error('unknown PNG filter');
      row[x] = (row[x] + add) & 0xff;
    }
    for (let x = 0; x < width; x++) { const base = x * channels; if (row[base] > NEAR_BLACK || row[base + 1] > NEAR_BLACK || row[base + 2] > NEAR_BLACK) content++; }
    previous = row;
  }
  return { width, height, share: content / (width * height) };
}

export const isBlank = (png) => contentShare(png).share <= BLANK_SHARE;

/** Checks the two lists; returns the failures as sentences (empty is a pass). */
export function check({ blank, visible }, read = (file) => readFileSync(file)) {
  const failures = [];
  if (blank.length === 0) failures.push('no --blank screenshot was named');
  for (const file of blank) { try { if (!isBlank(read(file))) failures.push(`${file} is NOT blank: the screen could be captured`); } catch (error) { failures.push(`${file}: ${error.message}`); } }
  for (const file of visible) { try { if (isBlank(read(file))) failures.push(`${file} is blank: the control screenshot shows nothing, so the proof proves nothing`); } catch (error) { failures.push(`${file}: ${error.message}`); } }
  return failures;
}

if (process.argv[1] && import.meta.url === new URL(`file:///${process.argv[1].replaceAll('\\', '/').replace(/^\//, '')}`).href) {
  const lists = { blank: [], visible: [] }; let mode = null;
  for (const argument of process.argv.slice(2)) { if (argument === '--blank') mode = 'blank'; else if (argument === '--visible') mode = 'visible'; else if (mode !== null) lists[mode].push(argument); }
  const failures = check(lists);
  for (const failure of failures) console.error(failure);
  if (failures.length === 0) console.log(`ok: ${lists.blank.length} blank, ${lists.visible.length} visible`);
  process.exit(failures.length === 0 ? 0 : 1);
}

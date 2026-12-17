/**
 * Audio format detection by magic bytes (32-SS5, Milestone 1030; PD-256 as amended by spike 1003). The sidecar reads EXACTLY this list: WAV (PCM 8-bit, PCM 16-bit and float32, any rate or channel count), AIFF, FLAC, MP3 and
 * Ogg Vorbis. Everything else (M4A and AAC, MP4 and every video container, Ogg Opus, WebM, Matroska, AMR, WMA, AC3, 24-bit WAV, anything unknown) fails in the sidecar with exit code 11, so it is refused HERE with the one closed
 * outcome `needs-audio-extraction`: the item is marked and the job finishes without a failure storm. The extension and the declared media type are never trusted; only the bytes are.
 */
export type NativeAudioFormat = 'wav-pcm8' | 'wav-pcm16' | 'wav-float32' | 'aiff' | 'flac' | 'mp3' | 'ogg-vorbis';

export interface WavFormatInfo { kind: 'pcm' | 'float'; bits: 8 | 16 | 32; channels: number; rate: number; dataOffset: number; dataBytes: number }

export type FormatVerdict =
  | { ok: true; format: NativeAudioFormat; wav?: WavFormatInfo }
  | { ok: false; reason: 'needs-audio-extraction'; detected: string };

/** How many leading bytes `detectAudioFormat` needs (a WAV whose `fmt ` chunk sits behind a large `LIST` chunk is the reason it is not 12). */
export const FORMAT_DETECT_HEAD_BYTES = 64 * 1024;

const ascii = (b: Uint8Array, at: number, n: number): string => { let s = ''; for (let i = at; i < at + n && i < b.length; i += 1) s += String.fromCharCode(b[i] as number); return s; };
const u16 = (b: Uint8Array, at: number): number => (b[at] as number) | ((b[at + 1] as number) << 8);
const u32 = (b: Uint8Array, at: number): number => ((b[at] as number) | ((b[at + 1] as number) << 8) | ((b[at + 2] as number) << 16) | ((b[at + 3] as number) << 24)) >>> 0;

const refuse = (detected: string): FormatVerdict => ({ ok: false, reason: 'needs-audio-extraction', detected });

/** Parses the RIFF chunk list in `head` for the `fmt ` and `data` chunks. `dataBytes` is clamped by the caller to the file size (a streamed WAV declares 0 or 0xFFFFFFFF). */
export function parseWavHeader(head: Uint8Array): { ok: true; wav: WavFormatInfo; format: NativeAudioFormat } | { ok: false; detected: string } {
  let offset = 12;
  let fmt: { tag: number; channels: number; rate: number; bits: number } | undefined;
  while (offset + 8 <= head.length) {
    const id = ascii(head, offset, 4);
    const size = u32(head, offset + 4);
    if (id === 'fmt ') {
      if (size < 16 || offset + 8 + 16 > head.length) return { ok: false, detected: 'wav-truncated' };
      let tag = u16(head, offset + 8);
      const channels = u16(head, offset + 10);
      const rate = u32(head, offset + 12);
      const bits = u16(head, offset + 22);
      if (tag === 0xfffe) {
        // WAVE_FORMAT_EXTENSIBLE: the sub-format's first two bytes are the real tag (1 PCM, 3 float).
        if (size < 40 || offset + 8 + 26 > head.length) return { ok: false, detected: 'wav-extensible' };
        tag = u16(head, offset + 8 + 24);
      }
      fmt = { tag, channels, rate, bits };
    } else if (id === 'data') {
      if (fmt === undefined) return { ok: false, detected: 'wav-no-format' };
      const dataOffset = offset + 8;
      const { tag, channels, rate, bits } = fmt;
      if (channels < 1 || channels > 32 || rate < 1_000 || rate > 768_000) return { ok: false, detected: 'wav-parameters' };
      if (tag === 1 && (bits === 8 || bits === 16)) return { ok: true, format: bits === 8 ? 'wav-pcm8' : 'wav-pcm16', wav: { kind: 'pcm', bits, channels, rate, dataOffset, dataBytes: size } };
      if (tag === 3 && bits === 32) return { ok: true, format: 'wav-float32', wav: { kind: 'float', bits: 32, channels, rate, dataOffset, dataBytes: size } };
      return { ok: false, detected: `wav-${tag === 1 ? 'pcm' : tag === 3 ? 'float' : `tag${tag}`}-${bits}` };
    }
    offset += 8 + size + (size & 1);
    if (size > 0x7fffffff) break;
  }
  return { ok: false, detected: 'wav-no-data' };
}

/** A valid MPEG audio frame header with layer III (MP3), at `at`. */
function isMp3Frame(b: Uint8Array, at: number): boolean {
  if (at + 4 > b.length) return false;
  const b1 = b[at + 1] as number;
  const b2 = b[at + 2] as number;
  if (b[at] !== 0xff || (b1 & 0xe0) !== 0xe0) return false;
  const version = (b1 >> 3) & 3; // 1 is reserved
  const layer = (b1 >> 1) & 3; // 1 is layer III
  const bitrate = b2 >> 4;
  const sample = (b2 >> 2) & 3;
  return version !== 1 && layer === 1 && bitrate !== 0 && bitrate !== 15 && sample !== 3;
}

export function detectAudioFormat(head: Uint8Array): FormatVerdict {
  if (head.length < 4) return refuse('unknown');
  const tag4 = ascii(head, 0, 4);
  if (tag4 === 'RIFF' && ascii(head, 8, 4) === 'WAVE') {
    const parsed = parseWavHeader(head);
    return parsed.ok ? { ok: true, format: parsed.format, wav: parsed.wav } : refuse(parsed.detected);
  }
  if (tag4 === 'FORM') {
    const kind = ascii(head, 8, 4);
    if (kind === 'AIFF') return { ok: true, format: 'aiff' };
    if (kind !== 'AIFC') return refuse('unknown');
    // AIFF-C: only uncompressed PCM (`NONE`, or `sowt`, little-endian, which is what the spike's AIFF file was) is read; the compression type is 18 bytes into the COMM chunk.
    for (let at = 12; at + 8 <= head.length;) {
      const size = ((head[at + 4] as number) << 24 | (head[at + 5] as number) << 16 | (head[at + 6] as number) << 8 | (head[at + 7] as number)) >>> 0;
      if (ascii(head, at, 4) === 'COMM') { const compression = ascii(head, at + 8 + 18, 4); return compression === 'NONE' || compression === 'sowt' ? { ok: true, format: 'aiff' } : refuse('aifc'); }
      at += 8 + size + (size & 1);
    }
    return refuse('aifc');
  }
  if (tag4 === 'fLaC') return { ok: true, format: 'flac' };
  if (tag4 === 'OggS') {
    // The first packet of the first page names the codec: `\x01vorbis` is Vorbis; Opus (`OpusHead`, the messaging voice note) and Ogg FLAC, Speex or Theora are refused.
    const segments = head[26] ?? 0;
    const first = 27 + segments;
    if (ascii(head, first, 7) === '\u0001vorbis') return { ok: true, format: 'ogg-vorbis' };
    if (ascii(head, first, 8) === 'OpusHead') return refuse('ogg-opus');
    return refuse('ogg-other');
  }
  if (tag4.startsWith('ID3')) {
    // An ID3v2 tag, then the first frame: syncsafe size at 6..9, the frame follows (a tag larger than the head is trusted: an AAC stream with an ID3 tag in front is rare and still ends in the sidecar's refusal).
    const size = ((head[6] as number) & 0x7f) * 0x200000 + ((head[7] as number) & 0x7f) * 0x4000 + ((head[8] as number) & 0x7f) * 0x80 + ((head[9] as number) & 0x7f);
    const at = 10 + size + (((head[5] as number) & 0x10) === 0x10 ? 10 : 0);
    if (at + 4 > head.length) return { ok: true, format: 'mp3' };
    return isMp3Frame(head, at) ? { ok: true, format: 'mp3' } : refuse('id3-other');
  }
  if (isMp3Frame(head, 0)) return { ok: true, format: 'mp3' };
  if (ascii(head, 4, 4) === 'ftyp') return refuse(/^(M4A |M4B |mp42|isom|iso2|avc1|dash|MSNV|3gp|qt  )/.test(ascii(head, 8, 4)) ? 'mp4-m4a' : 'mp4');
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return refuse('webm-matroska');
  if (ascii(head, 0, 5) === '#!AMR') return refuse('amr');
  if (head[0] === 0x30 && head[1] === 0x26 && head[2] === 0xb2 && head[3] === 0x75) return refuse('wma');
  if (head[0] === 0x0b && head[1] === 0x77) return refuse('ac3');
  if (head[0] === 0xff && ((head[1] as number) & 0xf6) === 0xf0) return refuse('aac');
  return refuse('unknown');
}

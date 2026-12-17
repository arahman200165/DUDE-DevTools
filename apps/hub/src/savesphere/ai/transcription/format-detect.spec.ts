import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectAudioFormat } from './format-detect.js';

const b = (...parts: Array<string | number[] | Buffer>): Buffer => Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : Buffer.from(p as number[]))));
const le16 = (n: number): number[] => [n & 255, (n >> 8) & 255];
const le32 = (n: number): number[] => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
const wav = (tag: number, bits: number, extra: Buffer = Buffer.alloc(0)): Buffer => b('RIFF', le32(100), 'WAVE', extra, 'fmt ', le32(16), le16(tag), le16(2), le32(44100), le32(176400), le16(4), le16(bits), 'data', le32(0));
const ogg = (codec: string): Buffer => b('OggS', [0, 2], new Array(20).fill(0), [1, 30], codec);

/** Milestone 1030: exactly the native list is accepted (PD-256 as amended by spike 1003); everything else is `needs-audio-extraction`. */
describe('the native list', () => {
  it.each([
    ['WAV PCM8', wav(1, 8), 'wav-pcm8'], ['WAV PCM16', wav(1, 16), 'wav-pcm16'], ['WAV float32', wav(3, 32), 'wav-float32'],
    ['WAV after a LIST chunk', wav(1, 16, b('LIST', le32(4), 'INFO')), 'wav-pcm16'],
    ['AIFF', b('FORM', [0, 0, 0, 40], 'AIFF', 'COMM'), 'aiff'], ['FLAC', b('fLaC', [0, 0, 0, 34]), 'flac'],
    ['MP3 frame', b([0xff, 0xfb, 0x90, 0x00]), 'mp3'], ['MP3 after ID3', b('ID3', [4, 0, 0, 0, 0, 0, 4], [0, 0, 0, 0], [0xff, 0xfb, 0x90, 0x00]), 'mp3'],
    ['Ogg Vorbis', ogg('\u0001vorbis'), 'ogg-vorbis'],
  ])('accepts %s', (_name, bytes, format) => {
    expect(detectAudioFormat(bytes)).toMatchObject({ ok: true, format });
  });

  it('reads the WAV parameters', () => {
    expect(detectAudioFormat(wav(1, 16))).toMatchObject({ ok: true, wav: { kind: 'pcm', bits: 16, channels: 2, rate: 44100 } });
  });

  it.each([
    ['Ogg Opus (a messaging voice note)', ogg('OpusHead')], ['Ogg FLAC', ogg('\u007fFLAC')],
    ['M4A', b([0, 0, 0, 32], 'ftypM4A ', [0, 0, 0, 0])], ['MP4', b([0, 0, 0, 32], 'ftypisom', [0, 0, 0, 0])],
    ['WebM or Matroska', b([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0])], ['AMR', b('#!AMR\n')], ['WMA', b([0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66])],
    ['AC3', b([0x0b, 0x77, 0, 0])], ['raw AAC (ADTS)', b([0xff, 0xf1, 0x50, 0x80])], ['AIFC', b('FORM', [0, 0, 0, 40], 'AIFC')],
    ['24-bit WAV', wav(1, 24)], ['WAV with another tag (ADPCM)', wav(2, 4)], ['empty', Buffer.alloc(0)], ['text', b('hello, this is not audio')],
  ])('refuses %s as needs-audio-extraction', (_name, bytes) => {
    expect(detectAudioFormat(bytes)).toMatchObject({ ok: false, reason: 'needs-audio-extraction' });
  });
});

const fmt = path.resolve(import.meta.dirname, '..', '..', '..', '..', '..', '..', 'docs', 'delivery', 'spikes', 'ss5', 'transcription', 'corpus', 'fmt');
describe.skipIf(!existsSync(fmt))(`the spike's real format files${existsSync(fmt) ? '' : ' (skipped: the git-ignored spike corpus is not on this machine)'}`, () => {
  const read = (name: string): Buffer => readFileSync(path.join(fmt, name)).subarray(0, 65536);
  it.each(['pcm16-16k-mono.wav', 'pcm16-44k-stereo.wav', 'float32-48k-stereo.wav', 'pcm8-8k-mono.wav', 'aiff.aiff', 'flac.flac', 'mp3-128k.mp3', 'mp3-32k-22k.mp3', 'vorbis.ogg'])('accepts %s', (name) => {
    expect(detectAudioFormat(read(name)).ok).toBe(true);
  });
  it.each(['aac-64k.m4a', 'aac-64k-ipod.m4a', 'aac-adts.aac', 'ac3.ac3', 'amr-nb.amr', 'h264-aac.mp4', 'mp3-in-mp4.mp4', 'opus.mkv', 'opus.webm', 'opus-24k.opus', 'opus-in-ogg.ogg', 'vorbis.webm', 'wma.wma'])('refuses %s', (name) => {
    expect(detectAudioFormat(read(name)).ok).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { AudioConvertError, CONVERT_MAX_INPUT_BYTES, convertToWav, encodeWav } from './savesphere-audio-wav';
import type { DecodedAudio } from './savesphere-audio-wav';

const audio = (...channels: number[][]): DecodedAudio => ({ numberOfChannels: channels.length, length: channels[0]?.length ?? 0, getChannelData: (i) => Float32Array.from(channels[i]!) });
const text = (bytes: Uint8Array, at: number): string => String.fromCharCode(...bytes.slice(at, at + 4));

describe('audio to WAV', () => {
  it('writes a 16 kHz mono PCM16 WAV, averaging the channels and clamping', () => {
    const wav = encodeWav(audio([1, -1, 2, 0.5], [1, -1, 2, -0.5]));
    const view = new DataView(wav.buffer);
    expect([text(wav, 0), text(wav, 8), text(wav, 36)]).toEqual(['RIFF', 'WAVE', 'data']);
    expect([view.getUint16(20, true), view.getUint16(22, true), view.getUint32(24, true), view.getUint16(34, true), view.getUint32(40, true)]).toEqual([1, 1, 16_000, 16, 8]);
    expect([0, 1, 2, 3].map((i) => view.getInt16(44 + i * 2, true))).toEqual([32767, -32768, 32767, 0]);
  });

  it('refuses a file it cannot decode, an empty one and one too large to try', async () => {
    const source = new Blob([new Uint8Array(8)]);
    await expect(convertToWav(source, () => Promise.reject(new Error('EncodingError')))).rejects.toBeInstanceOf(AudioConvertError);
    await expect(convertToWav(source, async () => audio([]))).rejects.toThrow('holds no audio');
    await expect(convertToWav({ size: CONVERT_MAX_INPUT_BYTES + 1 } as Blob, async () => audio([0]))).rejects.toThrow('too long');
    expect((await convertToWav(source, async () => audio([0, 0]))).length).toBe(48);
  });
});

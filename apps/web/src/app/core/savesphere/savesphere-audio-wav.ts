import { InjectionToken } from '@angular/core';

/**
 * Audio the Hub's transcriber cannot read (M4A, Opus), turned into the WAV it can (32-SS6, Milestone 1091): the browser's own decoder, resampled to 16 kHz (what the speech model reads), mixed to mono, PCM 16-bit.
 * No dependency; which formats decode is the browser's business (Chromium, Firefox and Edge read AAC in MP4 and Opus in Ogg and WebM).
 */
export const WAV_RATE = 16_000;
/** The largest recording this browser tries to decode, and the largest WAV the Hub takes (`TRANSCRIBE_MAX_BYTES`, about 109 minutes). */
export const CONVERT_MAX_INPUT_BYTES = 100 * 1024 * 1024;
export const CONVERT_MAX_WAV_BYTES = 200 * 1024 * 1024;

export interface DecodedAudio {
  readonly numberOfChannels: number;
  readonly length: number;
  getChannelData(channel: number): Float32Array;
}

/** Decodes compressed audio, resampled to `WAV_RATE`. */
export type AudioDecoder = (bytes: ArrayBuffer) => Promise<DecodedAudio>;

export const SAVESPHERE_AUDIO_DECODER = new InjectionToken<AudioDecoder>('SAVESPHERE_AUDIO_DECODER', {
  providedIn: 'root',
  // An offline context decodes at its own rate and plays nothing.
  factory: () => (bytes) => new OfflineAudioContext(1, 1, WAV_RATE).decodeAudioData(bytes),
});

/** A failure whose message is shown to the owner as it is. */
export class AudioConvertError extends Error {
  override readonly name = 'AudioConvertError';
}

const TOO_LONG = 'This recording is too long to convert here (about 100 minutes at most). Split it first.';

/** A mono PCM 16-bit WAV of the decoded audio (the channels averaged). */
export function encodeWav(audio: DecodedAudio, rate: number = WAV_RATE): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(44 + audio.length * 2);
  const view = new DataView(bytes.buffer);
  const tag = (at: number, text: string): void => { for (let i = 0; i < text.length; i += 1) view.setUint8(at + i, text.charCodeAt(i)); };
  tag(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); tag(8, 'WAVE');
  tag(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  tag(36, 'data'); view.setUint32(40, audio.length * 2, true);
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
  for (let i = 0; i < audio.length; i += 1) {
    let sum = 0;
    for (const channel of channels) sum += channel[i] ?? 0;
    const sample = Math.max(-1, Math.min(1, sum / channels.length));
    view.setInt16(44 + i * 2, Math.round(sample < 0 ? sample * 0x8000 : sample * 0x7fff), true);
  }
  return bytes;
}

export async function convertToWav(source: Blob, decode: AudioDecoder): Promise<Uint8Array<ArrayBuffer>> {
  if (source.size > CONVERT_MAX_INPUT_BYTES) throw new AudioConvertError(TOO_LONG);
  let audio: DecodedAudio;
  try {
    audio = await decode(await source.arrayBuffer());
  } catch {
    throw new AudioConvertError('This browser cannot read the audio in this file.');
  }
  if (audio.length === 0 || audio.numberOfChannels === 0) throw new AudioConvertError('This file holds no audio.');
  if (44 + audio.length * 2 > CONVERT_MAX_WAV_BYTES) throw new AudioConvertError(TOO_LONG);
  return encodeWav(audio);
}

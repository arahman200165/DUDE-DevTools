import { describe, expect, it } from 'vitest';
import {
  ACTIVE_GRACE_MS, SEEK_MAX_SECONDS, activeSegmentIndex, formatTimestamp, isRecording, panelStateOf, parseSeekRequest, parseSeekSeconds, progressLine, seekQueryParams,
} from './savesphere-transcript';

const params = (o: Record<string, string>) => ({ get: (name: string): string | null => o[name] ?? null });

describe('formatTimestamp', () => {
  it('is mm:ss under an hour and h:mm:ss from an hour, rounding down', () => {
    expect(formatTimestamp(0)).toBe('00:00');
    expect(formatTimestamp(999)).toBe('00:00');
    expect(formatTimestamp(65_000)).toBe('01:05');
    expect(formatTimestamp(3_599_999)).toBe('59:59');
    expect(formatTimestamp(3_600_000)).toBe('1:00:00');
    expect(formatTimestamp(3_725_400)).toBe('1:02:05');
  });
  it('reads a negative or non-finite value as 00:00', () => {
    for (const v of [-5, Number.NaN, Infinity, -Infinity]) expect(formatTimestamp(v)).toBe('00:00');
  });
});

describe('parseSeekSeconds', () => {
  it('accepts plain digits with up to three decimals within the bound', () => {
    expect(parseSeekSeconds('0')).toBe(0);
    expect(parseSeekSeconds('65')).toBe(65);
    expect(parseSeekSeconds('65.25')).toBe(65.25);
    expect(parseSeekSeconds(String(SEEK_MAX_SECONDS))).toBe(SEEK_MAX_SECONDS);
  });
  it('refuses everything else: out of range, signs, exponents, blanks, long digits, a fourth decimal', () => {
    for (const v of [String(SEEK_MAX_SECONDS + 1), '-1', '+5', '1e3', '', ' 5', '5 ', '0x10', '1,5', '.5', '5.', '1234567', '1.2345', 'NaN', 'Infinity', null, undefined]) {
      expect(parseSeekSeconds(v), String(v)).toBeNull();
    }
  });
});

describe('parseSeekRequest and seekQueryParams', () => {
  it('reads t and an optional well-formed a, and drops a malformed a', () => {
    expect(parseSeekRequest(params({ t: '125', a: 'att-1' }))).toEqual({ seconds: 125, attachmentId: 'att-1' });
    expect(parseSeekRequest(params({ t: '125' }))).toEqual({ seconds: 125, attachmentId: null });
    expect(parseSeekRequest(params({ t: '125', a: 'bad id!' }))).toEqual({ seconds: 125, attachmentId: null });
    expect(parseSeekRequest(params({ t: '125', a: 'x'.repeat(65) }))).toEqual({ seconds: 125, attachmentId: null });
  });
  it('is null without a valid t', () => {
    expect(parseSeekRequest(params({}))).toBeNull();
    expect(parseSeekRequest(params({ a: 'att-1' }))).toBeNull();
    expect(parseSeekRequest(params({ t: 'abc' }))).toBeNull();
    expect(parseSeekRequest(params({ t: '99999999' }))).toBeNull();
  });
  it('builds the link parameters in whole seconds, bounded, with the recording when it is well formed', () => {
    expect(seekQueryParams(65_900, 'att-1')).toEqual({ t: '65', a: 'att-1' });
    expect(seekQueryParams(65_900, null)).toEqual({ t: '65' });
    expect(seekQueryParams(65_900, 'bad id')).toEqual({ t: '65' });
    expect(seekQueryParams(-1, undefined)).toEqual({ t: '0' });
    expect(seekQueryParams(Number.NaN, undefined)).toEqual({ t: '0' });
    expect(seekQueryParams(1e12, undefined)).toEqual({ t: String(SEEK_MAX_SECONDS) });
    // what the link builds, the page reads back
    expect(parseSeekRequest(params(seekQueryParams(125_000, 'att-1')))).toEqual({ seconds: 125, attachmentId: 'att-1' });
  });
});

describe('activeSegmentIndex', () => {
  const segments = [{ startMs: 1000, endMs: 3000 }, { startMs: 3000, endMs: 6000 }, { startMs: 10_000, endMs: 12_000 }];
  it('is -1 for no segments, before the first, and a non-finite time', () => {
    expect(activeSegmentIndex([], 500)).toBe(-1);
    expect(activeSegmentIndex(segments, 999)).toBe(-1);
    expect(activeSegmentIndex(segments, Number.NaN)).toBe(-1);
  });
  it('picks the last segment that has started, on its boundaries', () => {
    expect(activeSegmentIndex(segments, 1000)).toBe(0);
    expect(activeSegmentIndex(segments, 2999)).toBe(0);
    expect(activeSegmentIndex(segments, 3000)).toBe(1);
    expect(activeSegmentIndex(segments, 10_000)).toBe(2);
    expect(activeSegmentIndex(segments, 11_999)).toBe(2);
  });
  it('keeps a segment for the grace period after its end, then falls back to -1 in a silence', () => {
    expect(activeSegmentIndex(segments, 6000 + ACTIVE_GRACE_MS)).toBe(1);
    expect(activeSegmentIndex(segments, 6000 + ACTIVE_GRACE_MS + 1)).toBe(-1);
    expect(activeSegmentIndex(segments, 12_000 + ACTIVE_GRACE_MS + 5000)).toBe(-1);
  });
  it('finds the right segment among thousands', () => {
    const many = Array.from({ length: 5000 }, (_v, i) => ({ startMs: i * 3000, endMs: i * 3000 + 2500 }));
    expect(activeSegmentIndex(many, 4321 * 3000 + 100)).toBe(4321);
    expect(activeSegmentIndex(many, 0)).toBe(0);
    expect(activeSegmentIndex(many, 4999 * 3000 + 2500)).toBe(4999);
  });
  it('handles segments that touch or share a start by taking the last', () => {
    expect(activeSegmentIndex([{ startMs: 0, endMs: 0 }, { startMs: 0, endMs: 2000 }], 0)).toBe(1);
  });
});

describe('isRecording', () => {
  it('follows the media type, then the extension', () => {
    expect(isRecording('audio/wav', 'x')).toBe(true);
    expect(isRecording('VIDEO/mp4', 'x')).toBe(true);
    expect(isRecording('application/octet-stream', 'talk.M4A')).toBe(true);
    expect(isRecording('application/pdf', 'doc.pdf')).toBe(false);
    expect(isRecording('application/octet-stream', 'noextension')).toBe(false);
  });
});

describe('progressLine', () => {
  it('names the part, the audio read and the real-time factor when known', () => {
    expect(progressLine({ chunk: 2, chunks: 5, audioSeconds: 600, elapsedSeconds: 42 }, 0.129)).toBe('Transcribing: part 2 of 5 (10:00 of audio), 42 s so far, 0.13× real time');
    expect(progressLine({ chunk: 9, chunks: 5, audioSeconds: 60, elapsedSeconds: 1 }, null)).toBe('Transcribing: part 5 of 5 (01:00 of audio), 1 s so far');
    expect(progressLine(null, null)).toBe('Transcribing…');
    expect(progressLine({ chunk: 0, chunks: 0, audioSeconds: 0, elapsedSeconds: 0 }, 0.1)).toBe('Transcribing…, 0.10× real time');
  });
});

describe('panelStateOf', () => {
  const ready = { engine: 'ready', sidecar: 'present', taskEnabled: true } as const;
  it('reports the recording state first', () => {
    expect(panelStateOf({ state: 'done', code: null }, null)).toEqual({ kind: 'done' });
    expect(panelStateOf({ state: 'running', code: null }, ready)).toEqual({ kind: 'running' });
    expect(panelStateOf({ state: 'queued', code: null }, ready)).toEqual({ kind: 'queued' });
    expect(panelStateOf({ state: 'failed', code: 'needs-audio-extraction' }, ready)).toEqual({ kind: 'failed', code: 'needs-audio-extraction' });
    expect(panelStateOf({ state: 'failed', code: 'too-large' }, ready)).toEqual({ kind: 'failed', code: 'too-large' });
  });
  it('a cancelled recording is startable again (the committed chunks resume)', () => {
    expect(panelStateOf({ state: 'failed', code: 'cancelled' }, ready)).toEqual({ kind: 'ready' });
  });
  it('an untouched recording needs the task on, the program and the model', () => {
    expect(panelStateOf({ state: 'none', code: null }, ready)).toEqual({ kind: 'ready' });
    expect(panelStateOf({ state: 'none', code: null }, null)).toEqual({ kind: 'ready' });
    expect(panelStateOf({ state: 'none', code: null }, { ...ready, taskEnabled: false })).toEqual({ kind: 'task-off' });
    expect(panelStateOf({ state: 'none', code: null }, { ...ready, engine: 'missing' })).toEqual({ kind: 'no-engine', reason: 'model' });
    expect(panelStateOf({ state: 'none', code: null }, { engine: 'missing', sidecar: 'missing', taskEnabled: true })).toEqual({ kind: 'no-engine', reason: 'sidecar' });
  });
});

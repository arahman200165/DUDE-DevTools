import { REPETITION_FEW_DISTINCT_WORDS, REPETITION_LONG_SEGMENT_MS } from './transcribe-constants.js';

/**
 * The repetition-loop guard (32-SS5, Milestone 1030; PD-254 as amended by spike 1003). Whisper can fall into a loop on a repeated sound ("asterisk, asterisk, ..." for a whole 30-second window) and lose the real text that
 * follows. A segment is FLAGGED when
 *  - it lasts `REPETITION_LONG_SEGMENT_MS` (25 s) or more with at most `REPETITION_FEW_DISTINCT_WORDS` distinct words, or
 *  - at least 8 words and one word is at least half of them, or one 2-, 3- or 4-word phrase repeats at least 4 times and covers at least 60 % of the words.
 * The engine re-runs only the flagged window from a fresh start (`engine.ts`) and marks `repetition-flagged` if the new text is still bad. A recommendation from the spike, not a proven cure: a fresh start moved the window and the text
 * came back in one quick test, and no systematic measurement exists.
 */
export interface GuardSegment { from: number; to: number; text: string }
export type RepetitionReason = 'long-low-variety' | 'repeated-token' | 'repeated-phrase';

export const wordsOf = (text: string): string[] => text.toLowerCase().replace(/[^a-z0-9'\s]+/g, ' ').split(/\s+/).filter((w) => w.length > 0);

export function repetitionReason(text: string, durationMs: number): RepetitionReason | undefined {
  const words = wordsOf(text);
  if (words.length === 0) return undefined;
  const distinct = new Set(words);
  if (durationMs >= REPETITION_LONG_SEGMENT_MS && distinct.size <= REPETITION_FEW_DISTINCT_WORDS) return 'long-low-variety';
  if (words.length < 8) return undefined;
  const counts = new Map<string, number>();
  for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1);
  if (Math.max(...counts.values()) * 2 >= words.length) return 'repeated-token';
  for (let n = 2; n <= 4; n += 1) {
    const phrases = new Map<string, number>();
    for (let i = 0; i + n <= words.length; i += 1) { const key = words.slice(i, i + n).join(' '); phrases.set(key, (phrases.get(key) ?? 0) + 1); }
    const top = Math.max(...phrases.values());
    if (top >= 4 && (top * n) / words.length >= 0.6) return 'repeated-phrase';
  }
  return undefined;
}

export interface RepetitionFinding { index: number; reason: RepetitionReason }

/** The indexes of the flagged segments, in order. */
export function findRepetition(segments: readonly GuardSegment[]): RepetitionFinding[] {
  const found: RepetitionFinding[] = [];
  segments.forEach((s, index) => { const reason = repetitionReason(s.text, s.to - s.from); if (reason !== undefined) found.push({ index, reason }); });
  return found;
}

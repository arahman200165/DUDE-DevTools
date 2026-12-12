import type { DecodedStrokeSet, RecognitionStroke } from '@dude-devtools/savesphere';
import type { Pt } from './ink-recovery.js';

/**
 * Recovered page strokes as the ink engines' input (32-SS4, Milestone 987; PD-231). A PDF holds no pressure and no timing, so: a CONSTANT pressure of 0.5, and SYNTHETIC timestamps (a stroke starts 150 ms after the last one ended and
 * its points are 7.5 ms apart), which keeps the file order the recognizer needs. The Milestone 964 spike found the page-point-to-pixel scale and the resampling density made no difference to the result; points are scaled by 3 (the
 * characterised 30 to 60 px letter height range) because engines and the stroke rasteriser (`stroke-png.ts`) are tuned for CSS pixels.
 */
export const RECOVERED_POINTS_TO_PX = 3;
const GAP_MS = 150;
const STEP_MS = 7.5;

export function toStrokeSet(strokes: readonly (readonly Pt[])[], page: { width: number; height: number }): DecodedStrokeSet {
  let clock = 0;
  const out: RecognitionStroke[] = [];
  strokes.forEach((stroke, index) => {
    clock += GAP_MS;
    const startTime = Math.round(clock);
    const t = stroke.map((_, k) => Math.round(k * STEP_MS));
    out.push({
      id: `s${index + 1}`, startTime, t,
      x: stroke.map(([x]) => Math.round(x * RECOVERED_POINTS_TO_PX * 100) / 100), y: stroke.map(([, y]) => Math.round(y * RECOVERED_POINTS_TO_PX * 100) / 100),
      pressure: stroke.map(() => 0.5),
    });
    clock += Math.max(0, (stroke.length - 1) * STEP_MS);
  });
  return { strokes: out, width: Math.ceil(page.width * RECOVERED_POINTS_TO_PX), height: Math.ceil(page.height * RECOVERED_POINTS_TO_PX) };
}

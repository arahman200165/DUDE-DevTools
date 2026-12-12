import type { JobHandle } from '../../jobs/job-status.js';
import type { InkRecognitionService, RecognitionSweepResult } from './ink-recognition-service.js';

/** The `savesphere-recognition-sweep` job runs every five minutes (32-SS4, Milestone 973, PD-224, PD-235); since Milestone 986 the same run also re-queues lost text extraction and recognition jobs (PD-230). */
export const RECOGNITION_SWEEP_INTERVAL_MS = 5 * 60_000;
/** The first run waits this long after start so it never competes with the start-up catch-up. */
export const RECOGNITION_SWEEP_INITIAL_DELAY_MS = 3 * 60_000;

export function recognitionSweepSummary(result: RecognitionSweepResult): string {
  const ocr = result.ocr;
  const coverage = ocr === undefined ? '' : [
    ocr.extractionQueued > 0 ? ` Queued ${ocr.extractionQueued} lost text extraction job${ocr.extractionQueued === 1 ? '' : 's'}.` : '',
    ocr.recognitionQueued > 0 ? ` Queued ${ocr.recognitionQueued} lost text recognition job${ocr.recognitionQueued === 1 ? '' : 's'}.` : '',
    ocr.pruned > 0 ? ` Removed the text of ${ocr.pruned} file${ocr.pruned === 1 ? '' : 's'} no longer attached.` : '',
  ].join('');
  if (result.state === 'no-engine') return `No handwriting recognition engine is available on this Hub, so nothing was scanned.${coverage}`;
  const scanned = `${result.documents} document${result.documents === 1 ? '' : 's'}`;
  if (result.queued === 0) return `${result.documents === 0 ? 'No updated document had ink to recognize.' : `Checked ${scanned}; no handwriting needed recognizing.`}${coverage}`;
  return `Queued ${result.queued} handwriting recognition job${result.queued === 1 ? '' : 's'} from ${scanned}.${coverage}`;
}

/**
 * Runs `InkRecognitionService.sweep` every five minutes (the first run after `initialDelayMs`) and reports each run to the job registry; a run with no engine is `skipped`. A failing run is rethrown by
 * `track` after it is recorded and caught here, so the timer survives. The sweep queues work only; the queue's `ink.recognize` handler does it. Returns the stop function.
 */
export function startRecognitionSweep(service: Pick<InkRecognitionService, 'sweep'>, options: { intervalMs?: number; initialDelayMs?: number; job?: JobHandle; onError?: (error: unknown) => void } = {}): () => void {
  let running = false;
  const run = (): void => {
    if (running) return;
    running = true;
    const work = async (): Promise<void> => {
      try {
        if (options.job) {
          await options.job.track(() => service.sweep(), (result) => ({ outcome: result.state === 'no-engine' ? 'skipped' : 'success', summary: recognitionSweepSummary(result) }));
        } else {
          await service.sweep();
        }
      } catch (error) {
        options.onError?.(error);
      } finally {
        running = false;
      }
    };
    void work();
  };
  let interval: NodeJS.Timeout | undefined;
  const first = setTimeout(() => {
    run();
    interval = setInterval(run, options.intervalMs ?? RECOGNITION_SWEEP_INTERVAL_MS);
    interval.unref();
  }, options.initialDelayMs ?? RECOGNITION_SWEEP_INITIAL_DELAY_MS);
  first.unref();
  return () => { clearTimeout(first); if (interval !== undefined) clearInterval(interval); };
}

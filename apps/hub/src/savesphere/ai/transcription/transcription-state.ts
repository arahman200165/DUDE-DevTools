/**
 * What the transcription engine is doing right now, for the status route and the owner's cancel (32-SS5, Milestone 1030; PD-256): ONE running job at a time (the queue's per-kind limit is 1 and the engine refuses a
 * second), its chunk progress, the real-time factor of finished runs and the abort that kills the sidecar's process tree. Counts and ids only; never audio, text or a path.
 */
export interface TranscriptionProgress {
  itemId: string;
  attachmentId: string;
  chunk: number;
  chunks: number;
  audioMs: number;
  startedAt: number;
}

export interface RtfSummary { last: number | null; average: number | null; samples: number }

export interface TranscriptionTracker {
  /** Starts tracking a job; `signal` aborts when the job's own signal does or when the owner cancels. */
  begin(job: { itemId: string; attachmentId: string }, parent: AbortSignal): { signal: AbortSignal; progress(chunk: number, chunks: number, audioMs: number): void; end(rtf: number | undefined): void };
  /** The owner's cancel: aborts the running job (the engine kills the sidecar tree). True when one was running. */
  cancelRunning(): boolean;
  current(): TranscriptionProgress | null;
  rtf(): RtfSummary;
}

const RTF_WINDOW = 20;

export function createTranscriptionTracker(now: () => number = Date.now): TranscriptionTracker {
  let controller: AbortController | undefined;
  let progress: TranscriptionProgress | null = null;
  const samples: number[] = [];
  return {
    begin(job, parent) {
      const own = new AbortController();
      const onParent = (): void => own.abort();
      if (parent.aborted) own.abort(); else parent.addEventListener('abort', onParent, { once: true });
      controller = own;
      progress = { ...job, chunk: 0, chunks: 0, audioMs: 0, startedAt: now() };
      return {
        signal: own.signal,
        progress(chunk, chunks, audioMs) { if (controller === own && progress !== null) progress = { ...progress, chunk, chunks, audioMs }; },
        end(rtf) {
          parent.removeEventListener('abort', onParent);
          if (controller === own) { controller = undefined; progress = null; }
          if (rtf !== undefined && Number.isFinite(rtf) && rtf > 0) { samples.push(rtf); if (samples.length > RTF_WINDOW) samples.shift(); }
        },
      };
    },
    cancelRunning() {
      if (controller === undefined || controller.signal.aborted) return false;
      controller.abort();
      return true;
    },
    current: () => progress,
    rtf() {
      if (samples.length === 0) return { last: null, average: null, samples: 0 };
      const average = samples.reduce((a, b) => a + b, 0) / samples.length;
      return { last: samples[samples.length - 1] as number, average: Math.round(average * 1000) / 1000, samples: samples.length };
    },
  };
}

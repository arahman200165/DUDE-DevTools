import { AiError } from './errors.js';
import type { ClockPort } from './ports.js';

export interface Deadline {
  signal: AbortSignal;
  timedOut(): boolean;
  /** Resolves with `promise`, or rejects `aborted` as soon as the signal fires (a provider that ignores its signal cannot outlive the deadline). */
  race<T>(promise: Promise<T>): Promise<T>;
  dispose(): void;
}

/**
 * One signal for a call: it fires on the timeout (counted from the first line of the call, so a semaphore wait is inside it) or when the caller's own
 * signal aborts. `timedOut()` tells the broker which one it was.
 */
export function createDeadline(clock: ClockPort, timeoutMs: number, parent?: AbortSignal): Deadline {
  const controller = new AbortController();
  let timedOut = false;
  const onParent = () => controller.abort();
  const timer = clock.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  if (parent?.aborted) controller.abort();
  else parent?.addEventListener('abort', onParent, { once: true });
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    race<T>(promise: Promise<T>): Promise<T> {
      promise.catch(() => undefined);
      return new Promise<T>((resolve, reject) => {
        if (controller.signal.aborted) return reject(new AiError('aborted'));
        const onAbort = () => reject(new AiError('aborted'));
        controller.signal.addEventListener('abort', onAbort, { once: true });
        promise.then(
          (value) => {
            controller.signal.removeEventListener('abort', onAbort);
            resolve(value);
          },
          (error) => {
            controller.signal.removeEventListener('abort', onAbort);
            reject(error);
          },
        );
      });
    },
    dispose() {
      clock.clearTimeout(timer);
      parent?.removeEventListener('abort', onParent);
    },
  };
}

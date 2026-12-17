import { AiError } from './errors.js';

/** A bounded FIFO semaphore. A waiter is removed and rejected with `aborted` when its signal fires (the broker turns that into `timeout` or `aborted`). */
export class Semaphore {
  private active = 0;
  private readonly waiters: Array<{ grant: () => void; reject: (error: AiError) => void; signal: AbortSignal; onAbort: () => void }> = [];

  constructor(private readonly limit: number) {}

  acquire(signal: AbortSignal): Promise<() => void> {
    if (signal.aborted) return Promise.reject(new AiError('aborted'));
    if (this.active < this.limit) {
      this.active += 1;
      return Promise.resolve(this.releaser());
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        signal,
        grant: () => {
          signal.removeEventListener('abort', waiter.onAbort);
          this.active += 1;
          resolve(this.releaser());
        },
        reject,
        onAbort: () => {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) this.waiters.splice(index, 1);
          reject(new AiError('aborted'));
        },
      };
      signal.addEventListener('abort', waiter.onAbort, { once: true });
      this.waiters.push(waiter);
    });
  }

  private releaser(): () => void {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.active -= 1;
      this.waiters.shift()?.grant();
    };
  }
}

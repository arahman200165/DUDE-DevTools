import type { ClockPort } from './ports.js';

export interface BreakerOptions {
  /** Consecutive timeout or provider-error failures that open the circuit. */
  failureThreshold: number;
  /** Milliseconds the circuit stays open before one half-open probe is allowed. */
  cooldownMs: number;
}

export const DEFAULT_BREAKER: BreakerOptions = { failureThreshold: 5, cooldownMs: 60_000 };

export type BreakerCheck = 'closed' | 'probe' | 'open';

/**
 * A per-provider circuit breaker. `closed` counts consecutive failures; at the threshold it opens for the cooldown; after the cooldown exactly one
 * call (the probe) is let through (half-open): its success closes the circuit, its failure re-opens it. The caller decides what counts as a failure.
 */
export class CircuitBreaker {
  private failures = 0;
  private openedAt: number | null = null;
  private probing = false;

  constructor(
    private readonly clock: ClockPort,
    private readonly options: BreakerOptions,
  ) {}

  /** Ask before a call. `probe` means this call is the half-open probe and must report back. */
  check(): BreakerCheck {
    if (this.openedAt === null) return 'closed';
    if (this.clock.now() - this.openedAt < this.options.cooldownMs) return 'open';
    if (this.probing) return 'open';
    this.probing = true;
    return 'probe';
  }

  /** Non-consuming: true while the cooldown has not elapsed. */
  isCoolingDown(): boolean {
    return this.openedAt !== null && this.clock.now() - this.openedAt < this.options.cooldownMs;
  }

  success(): void {
    this.failures = 0;
    this.openedAt = null;
    this.probing = false;
  }

  /** A provider answered with a refusal or an invalid response: it is alive, so a probe closes the circuit and the count is left alone. */
  neutral(): void {
    if (this.probing) this.success();
  }

  failure(): void {
    if (this.probing) {
      this.probing = false;
      this.openedAt = this.clock.now();
      return;
    }
    this.failures += 1;
    if (this.failures >= this.options.failureThreshold) this.openedAt = this.clock.now();
  }

  /** The caller cancelled (or never sent): give a probe slot back without a verdict. */
  release(): void {
    this.probing = false;
  }
}

import type { ComputedColumnsService } from './computed-columns.js';

/**
 * The `structure.recompute-formulas` queue job (32-SS5, Milestone 1011, PD-245, PD-263): the backfill of a newly created or rebuilt materialized column and the drain of the maintenance queue when a write touched
 * more than the inline walk allows. It runs inline in the Hub in bounded steps (`recomputeStep`: one reconcile, one flush batch, one backfill batch of 200 items), is safe to run again (a column resumes at
 * `built_through`; a cell is an upsert) and is queued with the idempotency key `recompute-formulas`, so a burst of changes is one job. Until a column is `ready` the views over it evaluate by candidate scan.
 */
export const RECOMPUTE_FORMULAS_KIND = 'structure.recompute-formulas';
export const RECOMPUTE_FORMULAS_TIMEOUT_MS = 10 * 60_000;

export const recomputeFormulasJob = (): { kind: string; payload: Record<string, never>; idempotencyKey: string } => ({ kind: RECOMPUTE_FORMULAS_KIND, payload: {}, idempotencyKey: 'recompute-formulas' });

/** Runs steps until nothing is left or `signal` aborts; `yieldToLoop` lets the Hub serve requests between batches. */
export async function runRecomputeFormulas(service: Pick<ComputedColumnsService, 'recomputeStep'>, signal: AbortSignal | undefined, yieldToLoop: () => Promise<void>): Promise<{ steps: number; flushed: number; backfilled: number }> {
  let steps = 0;
  let flushed = 0;
  let backfilled = 0;
  for (;;) {
    if (signal?.aborted === true) break;
    const step = service.recomputeStep();
    steps += 1;
    flushed += step.flushed;
    backfilled += step.backfilled;
    if (step.done) break;
    await yieldToLoop();
  }
  return { steps, flushed, backfilled };
}

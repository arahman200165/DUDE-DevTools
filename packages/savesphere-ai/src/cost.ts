import type { Usage } from './requests.js';
import type { AiSlot, ModelPrice, SlotRequestMap } from './slots.js';
import { estimateInputTokens, estimateOutputTokens } from './tokens.js';

const MILLION = 1_000_000;

/** UTC `YYYY-MM` key of an epoch-millisecond time: the spend cap's month. */
export function monthKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 7);
}

function units(slot: AiSlot, input: Record<string, unknown>, price: ModelPrice): number {
  if (slot === 'vision' || slot === 'handwriting') {
    return (price.perPageMicroUsd ?? 0) * Math.max(1, Number(input.pages ?? 1));
  }
  if (slot === 'transcription') return Math.ceil((price.perAudioSecondMicroUsd ?? 0) * Math.max(0, Number(input.durationSeconds ?? 0)));
  return 0;
}

function tokenCost(inputTokens: number, outputTokens: number, price: ModelPrice): number {
  return Math.ceil((inputTokens * price.inputMicroUsdPerMTok) / MILLION) + Math.ceil((outputTokens * price.outputMicroUsdPerMTok) / MILLION);
}

/** Pre-call cost estimate in integer micro-USD, from the price table, the token estimate and the per-unit prices. */
export function estimateCostMicroUsd<S extends AiSlot>(slot: S, input: Omit<SlotRequestMap[S], 'model'>, price: ModelPrice): number {
  return (
    tokenCost(estimateInputTokens(slot, input), estimateOutputTokens(slot, input), price) +
    units(slot, input as Record<string, unknown>, price)
  );
}

/** Cost of a finished call from the provider's reported usage. */
export function actualCostMicroUsd(slot: AiSlot, input: Record<string, unknown>, usage: Usage, price: ModelPrice): number {
  return tokenCost(usage.inputTokens, usage.outputTokens, price) + units(slot, input, price);
}

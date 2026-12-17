import type { AiSlot, SlotResultMap } from './slots.js';

function isUsage(value: unknown): boolean {
  const usage = value as { inputTokens?: unknown; outputTokens?: unknown } | undefined;
  return !!usage && Number.isFinite(usage.inputTokens) && Number.isFinite(usage.outputTokens);
}

/** Structural check of a provider result before the broker trusts it; a failure is `invalid-response`. `expectedTexts` is the number of embed inputs. */
export function isValidResult<S extends AiSlot>(slot: S, result: unknown, expectedTexts: number): result is SlotResultMap[S] {
  const r = result as Record<string, unknown> | null | undefined;
  if (!r || typeof r !== 'object' || !isUsage(r.usage)) return false;
  switch (slot) {
    case 'chat':
    case 'vision':
    case 'handwriting':
      return typeof r.text === 'string';
    case 'embeddings': {
      const vectors = r.vectors;
      return (
        Array.isArray(vectors) &&
        vectors.length === expectedTexts &&
        vectors.every((v) => Array.isArray(v) && v.every((n) => typeof n === 'number' && Number.isFinite(n)))
      );
    }
    case 'transcription':
      return Array.isArray(r.segments) && r.segments.every((s) => s && typeof s.text === 'string');
  }
  return false;
}

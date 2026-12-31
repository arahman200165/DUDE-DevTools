import type { CitationEmbeddingSimilarity, CopilotAnswer } from '@dude-devtools/savesphere-ai';
import type { PassageEmbedder } from './embed-core.js';

/** The local embedder a citation check may use, when the Hub has one that is ready. */
export interface CitationEmbedderDeps {
  embedder?: PassageEmbedder;
  embeddingsReady?: () => boolean;
}

const cosine = (a: Float32Array, b: Float32Array): number => {
  let sum = 0; let na = 0; let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) { const x = a[i] as number; const y = b[i] as number; sum += x * y; na += x * x; nb += y * y; }
  return na === 0 || nb === 0 ? 0 : sum / Math.sqrt(na * nb);
};

/** A synchronous claim-to-passage similarity from the local embedder, computed up front for the claims that cited something and the passages they cited. Undefined when the embedder is absent or fails. */
export async function citationSimilarity(deps: CitationEmbedderDeps, answer: CopilotAnswer, byHandle: ReadonlyMap<number, string>): Promise<CitationEmbeddingSimilarity | undefined> {
  if (deps.embedder === undefined || deps.embeddingsReady?.() !== true) return undefined;
  const claims = [...new Set(answer.claims.filter((c) => c.handles.some((h) => byHandle.has(h))).map((c) => c.text))];
  const passages = [...new Set(answer.claims.flatMap((c) => c.handles).filter((h) => byHandle.has(h)).map((h) => byHandle.get(h) as string))];
  if (claims.length === 0 || passages.length === 0) return undefined;
  let windows: Float32Array[][];
  try { windows = await deps.embedder.embed([...claims, ...passages]); } catch { return undefined; }
  if (windows.length !== claims.length + passages.length) return undefined;
  const vectors = new Map<string, Float32Array[]>();
  [...claims, ...passages].forEach((text, index) => { vectors.set(text, windows[index] ?? []); });
  return (claim, passage) => {
    let best = 0;
    for (const a of vectors.get(claim) ?? []) for (const b of vectors.get(passage) ?? []) best = Math.max(best, cosine(a, b));
    return best;
  };
}

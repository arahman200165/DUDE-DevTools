import type { ResurfaceCandidate } from './engine.js';
import { RESURFACE_RULES } from './model.js';

/**
 * The optional re-rank (32-SS5, Milestone 1038, PD-259): the order of the rule candidates, nothing else. `similarity` is the cosine of an item's stored vectors to the centroid of the owner's recent-activity vectors (the
 * Hub computes it from `vectors.db`; this function neither knows nor calls a model). Within EACH RULE the candidates are ordered best similarity first, a candidate with no similarity (no vector) after the ones that have one,
 * ties and missing values keeping the rules' own order; the rule groups themselves never move, so a due reminder stays above a merely similar note. It is a permutation by construction: nothing is added, removed or edited
 * except `rank`, which is renumbered. `isPermutationOf` is the check a spec and the Hub run on any re-ranked list before it is used.
 */
export function rerankCandidates(candidates: readonly ResurfaceCandidate[], similarity: (itemId: string) => number | null | undefined): ResurfaceCandidate[] {
  const out: ResurfaceCandidate[] = [];
  for (const rule of RESURFACE_RULES) {
    const group = candidates.map((candidate, index) => ({ candidate, index })).filter((entry) => entry.candidate.rule === rule);
    const score = (itemId: string): number => {
      const value = similarity(itemId);
      return typeof value === 'number' && Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY;
    };
    group.sort((a, b) => {
      const x = score(a.candidate.itemId);
      const y = score(b.candidate.itemId);
      if (x !== y) return x === Number.NEGATIVE_INFINITY ? 1 : y === Number.NEGATIVE_INFINITY ? -1 : y - x;
      return a.index - b.index;
    });
    for (const entry of group) out.push(entry.candidate);
  }
  return out.map((candidate, index) => ({ ...candidate, rank: index + 1 }));
}

/** True when `after` holds exactly the candidates of `before` (same item, rule and reason each), in any order. */
export function isPermutationOf(before: readonly ResurfaceCandidate[], after: readonly ResurfaceCandidate[]): boolean {
  if (before.length !== after.length) return false;
  const key = (c: ResurfaceCandidate): string => `${c.itemId}\u0000${c.rule}\u0000${c.reason}`;
  const counts = new Map<string, number>();
  for (const c of before) counts.set(key(c), (counts.get(key(c)) ?? 0) + 1);
  for (const c of after) {
    const left = counts.get(key(c));
    if (left === undefined || left === 0) return false;
    counts.set(key(c), left - 1);
  }
  return true;
}

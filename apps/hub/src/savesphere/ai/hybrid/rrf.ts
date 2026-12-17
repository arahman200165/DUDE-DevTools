/**
 * Reciprocal rank fusion and the link boost (32-SS5, Milestone 1029; PD-255). Pure: ranks in, fused scores out; no database, no clock.
 *
 * **Reciprocal rank fusion.** An item's score is the sum over the legs that found it of `weight / (RRF_K + rank)`, rank being its 1-based position in that leg's list (a leg lists an item once, at its best position).
 * `RRF_K` is the conventional 60 (Cormack, Clarke and Buettcher 2009, the constant the spike 1002 `fts-fusion.mjs` also used): large enough that the top few ranks of one leg do not drown a strong hit of the other, small enough
 * that rank 1 still beats rank 10 by about 15 percent. The two weights are FIXED at 1 (no tuning knob, no learned weight): keyword evidence and meaning evidence count the same, and an item that BOTH legs found always beats
 * an item found by one leg at the same rank. Only ranks matter, never BM25 values or distances, so the two scales never need to be reconciled.
 *
 * **The link boost.** The best `LINK_BOOST_TOP_N` items of the fused ranking (before any boost) are the "top hits". A candidate that is linked with a DIFFERENT top hit (either direction: the top hit links to it, or it links to
 * the top hit) is promoted by `LINK_BOOST_FRACTION` (5 percent) of its OWN fused score, once however many top hits link it. So the boost is bounded two ways: it can never exceed 5 percent of what the item earned from the legs (in one list of 50 it moves an item up a few places, an item below rank 4 of a single list can never reach rank 1), and an item
 * linked from a top hit but found by neither leg is never added (the boost reorders the pool, it does not widen it). Linked-from-a-lower-hit earns nothing.
 *
 * Ties (equal score) break by the better keyword rank, then the better vector rank, then the id, so the order is deterministic.
 */
export const RRF_K = 60;
export const RRF_WEIGHT_FTS = 1;
export const RRF_WEIGHT_VECTOR = 1;
export const LINK_BOOST_TOP_N = 5;
export const LINK_BOOST_FRACTION = 0.05;

export interface FusionLegs {
  /** Item ids, best first, each once. */
  fts: readonly string[];
  vector: readonly string[];
}

export interface FusedEntry {
  id: string;
  /** The final score (the RRF score plus the link boost); higher is better. */
  score: number;
  /** The reciprocal-rank-fusion score alone. */
  rrf: number;
  /** What the link boost added (0 when none). */
  boost: number;
  /** 1-based rank in the keyword leg, or null when that leg did not find the item. */
  ftsRank: number | null;
  vectorRank: number | null;
}

export interface FusionWeights { fts: number; vector: number }
export const DEFAULT_FUSION_WEIGHTS: FusionWeights = { fts: RRF_WEIGHT_FTS, vector: RRF_WEIGHT_VECTOR };

const byRank = (x: FusedEntry, y: FusedEntry): number =>
  y.score - x.score
  || (x.ftsRank ?? Number.POSITIVE_INFINITY) - (y.ftsRank ?? Number.POSITIVE_INFINITY)
  || (x.vectorRank ?? Number.POSITIVE_INFINITY) - (y.vectorRank ?? Number.POSITIVE_INFINITY)
  || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);

/** Fuses the two legs by reciprocal rank (an id repeated within one leg counts at its first position only). Best first. */
export function fuseRanks(legs: FusionLegs, weights: FusionWeights = DEFAULT_FUSION_WEIGHTS, k: number = RRF_K): FusedEntry[] {
  const entries = new Map<string, FusedEntry>();
  const add = (ids: readonly string[], weight: number, leg: 'ftsRank' | 'vectorRank'): void => {
    let rank = 0;
    for (const id of ids) {
      let entry = entries.get(id);
      if (entry === undefined) { entry = { id, score: 0, rrf: 0, boost: 0, ftsRank: null, vectorRank: null }; entries.set(id, entry); }
      if (entry[leg] !== null) continue;
      rank += 1;
      entry[leg] = rank;
      entry.rrf += weight / (k + rank);
      entry.score = entry.rrf;
    }
  };
  add(legs.fts, weights.fts, 'ftsRank');
  add(legs.vector, weights.vector, 'vectorRank');
  return [...entries.values()].sort(byRank);
}

/** The ids of the top hits whose links the boost reads (the first `topN` of an already fused, boost-free ranking). */
export const topHitIds = (fused: readonly FusedEntry[], topN: number = LINK_BOOST_TOP_N): string[] => fused.slice(0, topN).map((entry) => entry.id);

/**
 * Applies the link boost. `links` are undirected pairs `[a, b]` (a link in either direction, already restricted by the caller to live, non-vault items). Returns a NEW list, best first; `fused` is not changed. The top hits are
 * taken from `fused` as given, so call it once on the boost-free fusion.
 */
export function applyLinkBoost(
  fused: readonly FusedEntry[], links: ReadonlyArray<readonly [string, string]>,
  options: { topN?: number; fraction?: number } = {},
): FusedEntry[] {
  const fraction = options.fraction ?? LINK_BOOST_FRACTION;
  const top = new Set(topHitIds(fused, options.topN ?? LINK_BOOST_TOP_N));
  const pool = new Set(fused.map((entry) => entry.id));
  const boosted = new Set<string>();
  for (const [a, b] of links) {
    if (a === b) continue;
    if (top.has(a) && pool.has(b)) boosted.add(b);
    if (top.has(b) && pool.has(a)) boosted.add(a);
  }
  return fused.map((entry) => {
    if (!boosted.has(entry.id)) return { ...entry };
    const boost = fraction * entry.rrf;
    return { ...entry, boost, score: entry.rrf + boost };
  }).sort(byRank);
}

import { isItemId } from '../ids.js';
import type { NearDuplicateDiff, NearDuplicateSuggestion } from './proposal.js';
import { PROPOSAL_LIMITS } from './proposal.js';

/**
 * Near-duplicate suggestions (32-SS5, Milestone 1032, PD-257): "this looks like X", with a small field diff and the existing merge-by-hand flow (PD-159 copy semantics). The Hub supplies candidates with their vector
 * similarity; this module only ranks, bounds and explains. It NEVER merges, deletes or links anything: the output is a list of suggestions.
 */
export const NEAR_DUPLICATE_THRESHOLD_DEFAULT = 0.92;
export const NEAR_DUPLICATE_THRESHOLD_MIN = 0.5;

export interface NearDuplicateSubject {
  itemId: string;
  title: string;
  tags: readonly string[];
  sourceUrl?: string | null;
}

export interface NearDuplicateCandidate {
  itemId: string;
  /** Cosine similarity of the item and the candidate, from the Hub's vectors. */
  similarity: number;
  title: string;
  tags: readonly string[];
  sourceUrl?: string | null;
}

export interface NearDuplicateOptions {
  /** In [0.5, 1]; default 0.92. */
  threshold?: number;
}

const norm = (text: string): string => text.normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
const sameTagSet = (a: readonly string[], b: readonly string[]): boolean => {
  const left = new Set(a.map(norm));
  const right = new Set(b.map(norm));
  return left.size === right.size && [...left].every((tag) => right.has(tag));
};

export function diffNearDuplicate(subject: NearDuplicateSubject, candidate: NearDuplicateCandidate): NearDuplicateDiff {
  return {
    titleEqual: norm(subject.title) === norm(candidate.title),
    sameTags: sameTagSet(subject.tags, candidate.tags),
    sameSourceUrl: typeof subject.sourceUrl === 'string' && subject.sourceUrl.length > 0 && typeof candidate.sourceUrl === 'string' && subject.sourceUrl.trim() === candidate.sourceUrl.trim(),
  };
}

function reasonFor(similarity: number, diff: NearDuplicateDiff): string {
  const same = [diff.titleEqual ? 'title' : null, diff.sameTags ? 'tags' : null, diff.sameSourceUrl ? 'source URL' : null].filter((part): part is string => part !== null);
  return `${Math.round(similarity * 100)}% similar${same.length > 0 ? `; same ${same.join(', ')}` : ''}`;
}

/** At most three suggestions, most similar first (ties by item ID), every one at or above the threshold. The item itself, a repeated candidate, an unusable ID or a non-finite or out-of-range similarity is ignored. */
export function suggestNearDuplicates(subject: NearDuplicateSubject, candidates: readonly NearDuplicateCandidate[], options: NearDuplicateOptions = {}): NearDuplicateSuggestion[] {
  const requested = options.threshold;
  const threshold = typeof requested === 'number' && Number.isFinite(requested) ? Math.min(1, Math.max(NEAR_DUPLICATE_THRESHOLD_MIN, requested)) : NEAR_DUPLICATE_THRESHOLD_DEFAULT;
  const seen = new Set<string>();
  const eligible: NearDuplicateCandidate[] = [];
  for (const candidate of candidates) {
    if (candidate === null || typeof candidate !== 'object' || !isItemId(candidate.itemId) || candidate.itemId === subject.itemId || seen.has(candidate.itemId)) continue;
    if (typeof candidate.similarity !== 'number' || !Number.isFinite(candidate.similarity) || candidate.similarity < threshold || candidate.similarity > 1) continue;
    seen.add(candidate.itemId);
    eligible.push(candidate);
  }
  eligible.sort((a, b) => b.similarity - a.similarity || (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0));
  return eligible.slice(0, PROPOSAL_LIMITS.nearDuplicates).map((candidate) => {
    const diff = diffNearDuplicate(subject, candidate);
    return { itemId: candidate.itemId, similarity: candidate.similarity, reason: reasonFor(candidate.similarity, diff), diff };
  });
}

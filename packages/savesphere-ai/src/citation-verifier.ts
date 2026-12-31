import type { CopilotAnswer } from './copilot-answer.js';

/**
 * The citation verifier (32-SS5, Milestone 1035, PD-258). Pure and deterministic: the Hub passes the parsed answer, the handle -> passage text map of THIS retrieval and, optionally, an embedding-similarity function.
 *
 * - A cited handle that is not in the map (fabricated, out of range, not an integer) is DROPPED and listed in `fabricatedHandles`.
 * - A claim is checked against EACH passage it cites on its own, never against the others or their union, so a claim cannot borrow support from a passage it did not cite (or from another cited one). Support is lexical
 *   (the share of the claim's content words found in that passage, and every number in the claim must appear in it) or, when `embeddingSimilarity` is given, a similarity at or above its threshold.
 * - A claim that cited something but kept no supported handle is returned with `handles: []` and `unsupported: true`. A claim that cited nothing is `unsupported: false` and uncited (it is the model's own statement).
 * - `source` is `'notes'` when at least one citation survived, else `'general-knowledge'`: an answer with no valid citation is never labelled as from the owner's notes. `mixed` is true when it is from the notes but the model
 *   also flagged general knowledge.
 * - The output carries handles, flags and the claim text the model wrote. It never copies passage text.
 */
export const CITATION_LEXICAL_THRESHOLD = 0.6;
export const CITATION_EMBEDDING_THRESHOLD = 0.75;

export type CitationEmbeddingSimilarity = (claim: string, passage: string) => number;

export interface VerifyCitationsInput {
  answer: CopilotAnswer;
  /** Handle -> text of the passage that was SENT under that handle (the kept passages of `buildCopilotPrompt`). */
  passagesByHandle: ReadonlyMap<number, string>;
  /** Optional additional support signal, cosine similarity in [0, 1] (or any scale the threshold matches). A throw or a non-finite result counts as no support. */
  embeddingSimilarity?: CitationEmbeddingSimilarity;
  lexicalThreshold?: number;
  embeddingThreshold?: number;
}

export interface VerifiedClaim {
  text: string;
  /** The handles that map to a retrieved passage AND support the claim, in the model's order. */
  handles: number[];
  /** Cited, but no handle survived. */
  unsupported: boolean;
  /** Where the claim text first occurs in the answer (case-insensitive), for marking it; null when it does not occur verbatim. */
  answerStart: number | null;
  answerEnd: number | null;
}

export type CopilotSource = 'notes' | 'general-knowledge';

export interface VerifiedAnswer {
  answer: string;
  claims: VerifiedClaim[];
  source: CopilotSource;
  /** From the notes, with the model also admitting general knowledge. */
  mixed: boolean;
  /** Every surviving handle, ascending: what the thread stores (as item and block IDs, never as text). */
  citedHandles: number[];
  /** Cited handles that were not retrieved, ascending (a model that invents handles is itself a signal). */
  fabricatedHandles: number[];
  /** True when any claim is unsupported. */
  hasUnsupported: boolean;
}

const STOP_WORDS: ReadonlySet<string> = new Set(
  (
    'a an the and or but if then else of to in on at by for with from as is are was were be been being am do does did done has have had having it its this that these those there here ' +
    'i you he she we they me him her us them my your his our their not no so than too very can could should would will shall may might must about into over under up down out off ' +
    'also just only such any all some each which who whom what when where why how'
  ).split(' '),
);

/** Lowercase, canonical-decomposed with combining marks removed, so accents and case do not change the words. */
function normalise(text: string): string {
  return text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function stem(word: string): string {
  if (/^\d+$/.test(word)) return word;
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

/** The set of content words (letters and digits, stop words and one-letter words removed, lightly stemmed) of a text. */
export function contentWords(text: string): Set<string> {
  const words = new Set<string>();
  const matches = normalise(text).match(/[\p{L}\p{N}]+/gu);
  if (!matches) return words;
  for (const raw of matches) {
    if (STOP_WORDS.has(raw)) continue;
    if (raw.length < 2 && !/\d/.test(raw)) continue;
    words.add(stem(raw));
  }
  return words;
}

/**
 * Lexical support of `claim` by `passage`, 0 to 1: the share of the claim's content words found in the passage. A claim with no content word scores 0 (it cannot be verified), and a claim containing a number the
 * passage does not contain scores 0 (a changed figure is the commonest fabrication).
 */
export function lexicalSupport(claim: string, passage: string): number {
  const claimWords = contentWords(claim);
  if (claimWords.size === 0) return 0;
  const passageWords = contentWords(passage);
  let found = 0;
  for (const word of claimWords) {
    if (passageWords.has(word)) found++;
    else if (/\d/.test(word)) return 0;
  }
  return found / claimWords.size;
}

const NEGATION = /\b(?:not|no|never|none|nor|neither|nothing|nobody|nowhere|without|cannot)\b|n['’]t\b/u;

/** Whether a sentence or claim says that something is NOT so. */
function negated(text: string): boolean {
  return NEGATION.test(normalise(text));
}

/**
 * Whether the claim says the opposite of the passage: the sentences (or `but` clauses) of the passage sharing the most content words with the claim (every one when none shares a word, a paraphrase) all differ from it
 * in being negated or not. Both kinds of support miss this: a negation is a stop word to the lexical count and barely moves an embedding. A heuristic: it does not see antonyms, scope or double negation.
 */
export function contradictsByNegation(claim: string, passage: string): boolean {
  const words = contentWords(claim);
  const sentences = passage.split(/(?<=[.!?;])\s+|\n+|,?\s+but\s+/u).filter((s) => s.trim() !== '');
  const shared = sentences.map((sentence) => { const found = contentWords(sentence); return [...words].filter((w) => found.has(w)).length; });
  const most = Math.max(0, ...shared);
  const polarity = negated(claim);
  const closest = sentences.filter((_, i) => shared[i] === most);
  return closest.length > 0 && closest.every((sentence) => negated(sentence) !== polarity);
}

function locate(answer: string, claim: string): { start: number | null; end: number | null } {
  const needle = claim.trim();
  if (needle.length === 0) return { start: null, end: null };
  const at = answer.toLowerCase().indexOf(needle.toLowerCase());
  // Lowercasing can change the length for a few characters; a hit is only trusted when the slice matches.
  if (at < 0 || answer.slice(at, at + needle.length).toLowerCase() !== needle.toLowerCase()) return { start: null, end: null };
  return { start: at, end: at + needle.length };
}

export function verifyCitations(input: VerifyCitationsInput): VerifiedAnswer {
  const lexicalThreshold = input.lexicalThreshold ?? CITATION_LEXICAL_THRESHOLD;
  const embeddingThreshold = input.embeddingThreshold ?? CITATION_EMBEDDING_THRESHOLD;
  const embed = input.embeddingSimilarity;
  const fabricated = new Set<number>();
  const cited = new Set<number>();

  const supports = (claim: string, passage: string): boolean => {
    if (contradictsByNegation(claim, passage)) return false;
    if (lexicalSupport(claim, passage) >= lexicalThreshold) return true;
    if (embed === undefined) return false;
    try {
      const score = embed(claim, passage);
      return Number.isFinite(score) && score >= embeddingThreshold;
    } catch {
      return false;
    }
  };

  const claims: VerifiedClaim[] = input.answer.claims.map((claim) => {
    const kept: number[] = [];
    for (const handle of claim.handles) {
      const passage = Number.isSafeInteger(handle) ? input.passagesByHandle.get(handle) : undefined;
      if (typeof passage !== 'string') {
        fabricated.add(handle);
        continue;
      }
      // Each cited passage is judged alone: support never comes from a passage the claim did not cite, nor from two passages together.
      if (supports(claim.text, passage) && !kept.includes(handle)) kept.push(handle);
    }
    for (const handle of kept) cited.add(handle);
    const where = locate(input.answer.answer, claim.text);
    return { text: claim.text, handles: kept, unsupported: claim.handles.length > 0 && kept.length === 0, answerStart: where.start, answerEnd: where.end };
  });

  const source: CopilotSource = cited.size > 0 ? 'notes' : 'general-knowledge';
  return {
    answer: input.answer.answer,
    claims,
    source,
    mixed: source === 'notes' && input.answer.generalKnowledge,
    citedHandles: [...cited].sort((a, b) => a - b),
    fabricatedHandles: [...fabricated].sort((a, b) => a - b),
    hasUnsupported: claims.some((claim) => claim.unsupported),
  };
}

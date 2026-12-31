import { describe, expect, it } from 'vitest';
import { CITATION_EMBEDDING_THRESHOLD, CITATION_LEXICAL_THRESHOLD, contentWords, contradictsByNegation, lexicalSupport, verifyCitations } from './citation-verifier.js';
import type { CopilotAnswer } from './copilot-answer.js';

const passages = new Map<number, string>([
  [1, 'Soak the rice noodles in warm water for 30 minutes before frying them with tofu.'],
  [2, 'The quarterly budget review is scheduled for Thursday at 14:00 in room Orion.'],
  [3, 'Tamarind paste gives pad thai its sour flavour; palm sugar balances it.'],
]);
const answer = (claims: CopilotAnswer['claims'], extra: Partial<CopilotAnswer> = {}): CopilotAnswer => ({ answer: 'Soak the noodles for 30 minutes. The review is on Thursday.', claims, generalKnowledge: false, ...extra });

describe('verifyCitations', () => {
  it('keeps a supported citation and labels the answer as from the notes', () => {
    const result = verifyCitations({ answer: answer([{ text: 'Soak the noodles for 30 minutes.', handles: [1] }, { text: 'The review is on Thursday.', handles: [2] }]), passagesByHandle: passages });
    expect(result.source).toBe('notes');
    expect(result.mixed).toBe(false);
    expect(result.claims.map((c) => [c.handles, c.unsupported])).toEqual([[[1], false], [[2], false]]);
    expect(result.citedHandles).toEqual([1, 2]);
    expect(result.fabricatedHandles).toEqual([]);
    expect(result.claims[0]).toMatchObject({ answerStart: 0, answerEnd: 'Soak the noodles for 30 minutes.'.length });
  });

  it('drops a fabricated or out-of-range handle and flags the claim unsupported', () => {
    const result = verifyCitations({ answer: answer([{ text: 'Soak the noodles for 30 minutes.', handles: [7] }, { text: 'The review is on Thursday.', handles: [0, -1, 2, 99] }]), passagesByHandle: passages });
    expect(result.claims[0]).toMatchObject({ handles: [], unsupported: true });
    expect(result.claims[1]).toMatchObject({ handles: [2], unsupported: false });
    expect(result.fabricatedHandles).toEqual([-1, 0, 7, 99]);
    expect(result.citedHandles).toEqual([2]);
  });

  it('does not let a claim borrow support from a passage it did not cite', () => {
    // The noodles claim is supported by passage 1, but cites passage 2 only.
    const borrowed = verifyCitations({ answer: answer([{ text: 'Soak the rice noodles for 30 minutes.', handles: [2] }]), passagesByHandle: passages });
    expect(borrowed.claims[0]).toMatchObject({ handles: [], unsupported: true });
    expect(borrowed.source).toBe('general-knowledge');
    // Support is per passage, never the union: half the words in 1, half in 3 supports nothing when cited together.
    const split = verifyCitations({ answer: answer([{ text: 'Soak noodles water minutes tamarind sour flavour sugar', handles: [1, 3] }]), passagesByHandle: passages });
    expect(split.claims[0]!.handles).toEqual([]);
    // Citing the right one among several keeps only the right one.
    const mixed = verifyCitations({ answer: answer([{ text: 'Soak the rice noodles for 30 minutes.', handles: [2, 1, 3] }]), passagesByHandle: passages });
    expect(mixed.claims[0]!.handles).toEqual([1]);
  });

  it('flags an unsupported claim (invented content, changed figure) with no citation', () => {
    const result = verifyCitations({ answer: answer([
      { text: 'The review moved to Friday in the Atlas room.', handles: [2] },
      { text: 'Soak the rice noodles for 45 minutes.', handles: [1] },
    ]), passagesByHandle: passages });
    expect(result.claims.every((c) => c.handles.length === 0 && c.unsupported)).toBe(true);
    expect(result.hasUnsupported).toBe(true);
    expect(result.source).toBe('general-knowledge');
  });

  it('labels an answer with no valid citation as general knowledge, whatever the model says', () => {
    for (const claims of [[], [{ text: 'Paris is the capital of France.', handles: [] }], [{ text: 'Paris is the capital.', handles: [5] }]]) {
      const result = verifyCitations({ answer: answer(claims, { generalKnowledge: false }), passagesByHandle: passages });
      expect(result.source).toBe('general-knowledge');
      expect(result.citedHandles).toEqual([]);
    }
    // An uncited claim is not "unsupported" (it claimed no source); a claim whose only citation failed is.
    const uncited = verifyCitations({ answer: answer([{ text: 'Paris is the capital of France.', handles: [] }]), passagesByHandle: passages });
    expect(uncited.claims[0]!.unsupported).toBe(false);
    // Notes plus the model's own admission is `mixed`.
    const mixed = verifyCitations({ answer: answer([{ text: 'Soak the noodles for 30 minutes.', handles: [1] }], { generalKnowledge: true }), passagesByHandle: passages });
    expect(mixed).toMatchObject({ source: 'notes', mixed: true });
  });

  it('accepts an injected embedding similarity as extra support, and treats throws and NaN as none', () => {
    const paraphrase = { text: 'Rice noodles need a warm bath first.', handles: [1] };
    expect(verifyCitations({ answer: answer([paraphrase]), passagesByHandle: passages }).claims[0]!.unsupported).toBe(true);
    const high = verifyCitations({ answer: answer([paraphrase]), passagesByHandle: passages, embeddingSimilarity: () => CITATION_EMBEDDING_THRESHOLD });
    expect(high.claims[0]).toMatchObject({ handles: [1], unsupported: false });
    const low = verifyCitations({ answer: answer([paraphrase]), passagesByHandle: passages, embeddingSimilarity: () => CITATION_EMBEDDING_THRESHOLD - 0.01 });
    expect(low.claims[0]!.unsupported).toBe(true);
    for (const bad of [() => NaN, () => { throw new Error('x'); }, () => Infinity * 0]) {
      expect(verifyCitations({ answer: answer([paraphrase]), passagesByHandle: passages, embeddingSimilarity: bad }).claims[0]!.unsupported).toBe(true);
    }
    // The embedding is still per cited passage: it is called only for passages the claim cited.
    const seen: string[] = [];
    verifyCitations({ answer: answer([{ text: 'Rice noodles need a warm bath first.', handles: [1] }]), passagesByHandle: passages, embeddingSimilarity: (_c, p) => (seen.push(p), 0) });
    expect(seen).toEqual([passages.get(1)]);
  });

  it('never copies passage text into its output', () => {
    const result = verifyCitations({ answer: answer([{ text: 'Soak the noodles for 30 minutes.', handles: [1] }]), passagesByHandle: passages });
    const json = JSON.stringify(result);
    for (const passage of passages.values()) expect(json).not.toContain(passage);
    expect(Object.keys(result.claims[0]!).sort()).toEqual(['answerEnd', 'answerStart', 'handles', 'text', 'unsupported']);
  });

  it('is deterministic and survives hostile handles', () => {
    const hostile = { answer: 'x', generalKnowledge: false, claims: [{ text: 'Soak noodles', handles: [NaN, Infinity, 1.5, 2 ** 60, 1] }] };
    const a = verifyCitations({ answer: hostile, passagesByHandle: passages });
    expect(verifyCitations({ answer: hostile, passagesByHandle: passages })).toEqual(a);
    expect(a.claims[0]!.handles).toEqual([1]);
  });
});

describe('lexical support', () => {
  it('scores the share of content words found, ignoring case, accents, stop words and simple plurals', () => {
    expect(contentWords('The Noodles are SOAKED, café!').has('noodle')).toBe(true);
    expect(lexicalSupport('Soak the noodles', passages.get(1)!)).toBeGreaterThanOrEqual(CITATION_LEXICAL_THRESHOLD);
    expect(lexicalSupport('quantum chromodynamics lattice', passages.get(1)!)).toBe(0);
    expect(lexicalSupport('the of and', passages.get(1)!)).toBe(0);
    expect(lexicalSupport('', 'anything')).toBe(0);
  });
  it('fails a claim whose number is not in the passage, even when every other word matches', () => {
    expect(lexicalSupport('Soak the rice noodles for 30 minutes', passages.get(1)!)).toBe(1);
    expect(lexicalSupport('Soak the rice noodles for 40 minutes', passages.get(1)!)).toBe(0);
  });
});

describe('negation', () => {
  it('refuses a claim that flips the negation of its passage, even when the words and the embedding match', () => {
    const shop = new Map([[1, 'The bakery is not open on Mondays. It sells rye bread.']]);
    const claim = (text: string, similarity = 0): boolean => verifyCitations({ answer: answer([{ text, handles: [1] }]), passagesByHandle: shop, embeddingSimilarity: () => similarity }).claims[0]!.unsupported;
    expect(claim('The bakery is open on Mondays.', 0.99)).toBe(true);
    expect(claim("The bakery isn't open on Mondays.")).toBe(false);
    expect(claim('The bakery never sells rye bread.', 0.99)).toBe(true);
    expect(claim('The bakery sells rye bread.')).toBe(false);
  });

  it('judges the closest clause, not the whole passage', () => {
    const passage = 'We do not ship on Friday, but we ship on Saturday.';
    expect(contradictsByNegation('We ship on Saturday', passage)).toBe(false);
    expect(contradictsByNegation('We ship on Friday', passage)).toBe(true);
    expect(contradictsByNegation('Deliveries happen weekly', 'No parcel leaves the depot.')).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import { PLAN_LIMITS, cardKeyOf, filterNewCards, hash128, planDigest, planFlashcards, type PlanInput } from './make-flashcards.js';

const input = (blocks: { blockId: string; text: string }[], over: Partial<PlanInput> = {}): PlanInput => ({ noteId: 'note-1', title: 'Biology', deckId: 'deck-1', blocks, ...over });

describe('planFlashcards', () => {
  it('plans cloze cards per cloze number from a block', () => {
    const plan = planFlashcards(input([{ blockId: 'b1', text: 'The {{c1::heart}} pumps {{c2::blood}}.' }]));
    expect(plan.cards.map((c) => [c.kind, c.ordinal, c.front, c.back])).toEqual([
      ['cloze', 0, 'The […] pumps blood.', 'The **heart** pumps blood.'],
      ['cloze', 1, 'The heart pumps […].', 'The heart pumps **blood**.'],
    ]);
    expect(plan.cards[0].source).toEqual({ itemId: 'note-1', blockId: 'b1' });
    expect(plan.skipped).toEqual([]);
  });

  it('plans Q:/A: and Front:/Back: pairs, several per block, and a question answered by the next block', () => {
    const plan = planFlashcards(input([
      { blockId: 'b1', text: 'Q: What is 2+2?\nA: 4\nFront: Sky colour\nBack: Blue\nextra line' },
      { blockId: 'b2', text: 'Q: Capital of Italy?' },
      { blockId: 'b3', text: 'A: Rome' },
      { blockId: 'b4', text: 'Ordinary paragraph about the question: nothing to do here.' },
    ]));
    expect(plan.cards.map((c) => [c.source.blockId, c.ordinal, c.front, c.back])).toEqual([
      ['b1', 0, 'What is 2+2?', '4'],
      ['b1', 1, 'Sky colour', 'Blue\nextra line'],
      ['b2', 0, 'Capital of Italy?', 'Rome'],
    ]);
    expect(plan.skipped).toEqual([]);
  });

  it('skips with a reason instead of failing', () => {
    const plan = planFlashcards(input([
      { blockId: 'c1', text: '{{c1::open' },
      { blockId: 'c2', text: 'a {{c1::b {{c2::c}} d}}' },
      { blockId: 'q1', text: 'Q: lonely question' },
      { blockId: 'gap', text: 'just prose' },
      { blockId: 'a1', text: 'A: lonely answer' },
      { blockId: 'e1', text: 'Q:\nA: x' },
      { blockId: 'ok', text: 'Q: fine\nA: yes' },
    ]));
    expect(plan.skipped).toEqual([
      { blockId: 'c1', reason: 'unclosed-cloze' },
      { blockId: 'c2', reason: 'nested-cloze' },
      { blockId: 'q1', reason: 'question-without-answer' },
      { blockId: 'a1', reason: 'answer-without-question' },
      { blockId: 'e1', reason: 'empty-side' },
    ]);
    expect(plan.cards.map((c) => c.source.blockId)).toEqual(['ok']);
  });

  it('is idempotent: re-running gives identical keys and an identical digest, keys depend on note, block and ordinal', () => {
    const blocks = [{ blockId: 'b1', text: '{{c1::a}} {{c2::b}}' }, { blockId: 'b2', text: 'Q: q\nA: a' }];
    const one = planFlashcards(input(blocks));
    const two = planFlashcards(input(blocks));
    expect(two).toEqual(one);
    expect(planDigest(two)).toBe(planDigest(one));
    expect(new Set(one.cards.map((c) => c.cardKey)).size).toBe(3);
    expect(planFlashcards(input(blocks, { noteId: 'note-2' })).cards[0].cardKey).not.toBe(one.cards[0].cardKey);
    expect(one.cards[0].cardKey).toBe(cardKeyOf('note-1', 'b1', 0));
    expect(one.cards[0].cardKey).toMatch(/^fc_[0-9a-f]{32}$/);
    // Editing a card's text keeps its key (it is the same card) but changes the digest.
    const edited = planFlashcards(input([{ blockId: 'b1', text: '{{c1::a}} {{c2::B}}' }, blocks[1]]));
    expect(edited.cards.map((c) => c.cardKey)).toEqual(one.cards.map((c) => c.cardKey));
    expect(planDigest(edited)).not.toBe(planDigest(one));
    expect(planDigest(planFlashcards(input(blocks, { deckId: 'deck-2' })))).not.toBe(planDigest(one));
  });

  it('filterNewCards drops what the Hub already has', () => {
    const plan = planFlashcards(input([{ blockId: 'b1', text: '{{c1::a}} {{c2::b}}' }]));
    const next = filterNewCards(plan, new Set([plan.cards[0].cardKey]));
    expect(next.cards.map((c) => c.ordinal)).toEqual([1]);
    expect(next.skipped).toEqual([{ blockId: 'b1', reason: 'already-exists' }]);
    expect(filterNewCards(plan, plan.cards.map((c) => c.cardKey)).cards).toEqual([]);
  });

  it('caps a run at 200 cards', () => {
    const blocks = Array.from({ length: 250 }, (_, i) => ({ blockId: `b${i}`, text: `Q: q${i}\nA: a${i}` }));
    const plan = planFlashcards(input(blocks));
    expect(plan.cards).toHaveLength(PLAN_LIMITS.maxCards);
    expect(plan.skipped).toHaveLength(50);
    expect(plan.skipped.every((s) => s.reason === 'card-cap')).toBe(true);
  });

  it('ignores empty and oversized blocks, and never throws on hostile input', () => {
    const plan = planFlashcards(input([
      { blockId: 'e', text: '   ' },
      { blockId: 'big', text: `Q: ${'x'.repeat(30_000)}\nA: y` },
      { blockId: 'plain', text: 'x'.repeat(30_000) },
      { blockId: 'weird', text: 'Q: \u0000\nA: {{c1::' },
    ] as never));
    expect(plan.cards).toEqual([]);
    expect(plan.skipped.find((s) => s.blockId === 'big')?.reason).toBe('text-too-long');
    expect(plan.skipped.find((s) => s.blockId === 'plain')).toBeUndefined();
  });
});

describe('hash128', () => {
  it('is stable, 32 hex characters and spreads small changes', () => {
    expect(hash128('abc')).toBe(hash128('abc'));
    expect(hash128('abc')).toMatch(/^[0-9a-f]{32}$/);
    const seen = new Set(Array.from({ length: 5000 }, (_, i) => hash128(`note|${i}`)));
    expect(seen.size).toBe(5000);
    expect(hash128('')).not.toBe(hash128('\0'));
  });
});

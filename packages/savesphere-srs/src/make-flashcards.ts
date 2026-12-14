/**
 * "Make flashcards from this note" (32-SS5, Milestone 1018, PD-250): the pure planner.
 *
 * Two steps. This module only PLANS: the input is plain data (the note's blocks as `{blockId, text}`, taken from the `savesphere-doc` passages by
 * the caller, so this package stays Yjs-free) and the output is a preview. Nothing is created until the owner confirms; the Hub binds the confirm
 * token to `planDigest(plan)` and creates one `flashcard` item per planned card, linked to its source block. The AI is not involved (PD-250).
 *
 * What it finds in a block:
 * - cloze deletions, `{{c1::text}}` or `{{c1::text::hint}}`: one card per distinct cloze number (ordinal = number - 1);
 * - `Q:` / `A:` or `Front:` / `Back:` line pairs: one basic card per pair (ordinal = the pair's index in the block). A `Q:` block whose answer is
 *   the NEXT block (a paragraph break between them) is paired too, keyed to the question block.
 *
 * Idempotence. A card's `cardKey` is a pure function of (note ID, block ID, ordinal): re-running the planner over an unchanged note yields the
 * same keys, so the Hub can refuse a key it already has (`filterNewCards`) and never duplicates. The key is the 128-bit `hash128` below, which is
 * NOT cryptographic (four FNV-1a lanes with distinct seeds and a final avalanche): it identifies, it does not authenticate. The Hub's confirm
 * token is signed by the Hub; the digest only has to be stable.
 */
import { CARD_LIMITS, clozeNumbers, parseCloze, renderCloze, type CardKind } from './card-kinds.js';

export const PLAN_LIMITS = { maxCards: 200 } as const;

export interface PlanBlock {
  blockId: string;
  text: string;
}

export interface PlanInput {
  noteId: string;
  title: string;
  blocks: readonly PlanBlock[];
  deckId: string;
}

export interface PlannedCard {
  /** Deterministic: a hash of the note ID, block ID and ordinal. */
  cardKey: string;
  kind: CardKind;
  ordinal: number;
  front: string;
  back: string;
  source: { itemId: string; blockId: string };
}

export type PlanSkipReason =
  | 'unclosed-cloze'
  | 'nested-cloze'
  | 'empty-cloze'
  | 'bad-cloze-number'
  | 'too-many-clozes'
  | 'text-too-long'
  | 'side-too-long'
  | 'empty-side'
  | 'question-without-answer'
  | 'answer-without-question'
  | 'card-cap'
  | 'already-exists';

export interface FlashcardPlan {
  noteId: string;
  noteTitle: string;
  deckId: string;
  cards: PlannedCard[];
  skipped: { blockId: string; reason: PlanSkipReason }[];
}

/** A 128-bit non-cryptographic hash of a string as 32 hex characters (see the file header). */
export function hash128(input: string): string {
  const seeds = [0x811c9dc5, 0x9e3779b1, 0x85ebca6b, 0xc2b2ae35];
  const lanes = seeds.map((s) => s | 0);
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    for (let l = 0; l < 4; l++) {
      lanes[l] = Math.imul(lanes[l] ^ (c + l * 0x9e), 0x01000193 + (l << 1));
      lanes[l] ^= lanes[(l + 1) & 3] >>> 13;
    }
  }
  for (let r = 0; r < 2; r++) {
    for (let l = 0; l < 4; l++) {
      let h = lanes[l] ^ lanes[(l + 3) & 3];
      h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b);
      h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35);
      h ^= h >>> 16;
      lanes[l] = h;
    }
  }
  return lanes.map((n) => (n >>> 0).toString(16).padStart(8, '0')).join('');
}

export function cardKeyOf(noteId: string, blockId: string, ordinal: number): string {
  return `fc_${hash128(`${noteId.length}:${noteId}|${blockId.length}:${blockId}|${ordinal}`)}`;
}

/** A stable digest of a plan for the Hub's confirm token: it changes if the note, the deck or any card (key, kind, text, source) changes. */
export function planDigest(plan: FlashcardPlan): string {
  const parts: unknown[] = [plan.noteId, plan.deckId];
  for (const c of plan.cards) parts.push([c.cardKey, c.kind, c.ordinal, c.front, c.back, c.source.itemId, c.source.blockId]);
  return `fp1_${hash128(JSON.stringify(parts))}`;
}

/** Drops the planned cards whose key the Hub already stores (a re-run never duplicates); each is reported as skipped `already-exists`. */
export function filterNewCards(plan: FlashcardPlan, existingKeys: ReadonlySet<string> | readonly string[]): FlashcardPlan {
  const have = existingKeys instanceof Set ? existingKeys : new Set(existingKeys);
  const cards: PlannedCard[] = [];
  const skipped = [...plan.skipped];
  for (const card of plan.cards) {
    if (have.has(card.cardKey)) skipped.push({ blockId: card.source.blockId, reason: 'already-exists' });
    else cards.push(card);
  }
  return { ...plan, cards, skipped };
}

const QUESTION = /^\s*(?:Q|Front)\s*:\s?(.*)$/i;
const ANSWER = /^\s*(?:A|Back)\s*:\s?(.*)$/i;
const HAS_QA_LINE = /(^|\n)\s*(?:Q|Front|A|Back)\s*:/i;

interface Pair { question: string; answer: string }
type Candidate = { cards: Omit<PlannedCard, 'cardKey' | 'source'>[] } | { reason: PlanSkipReason };

function qaPairs(text: string): { pairs: Pair[]; dangling: 'question' | 'answer' | null } {
  const pairs: Pair[] = [];
  let question: string[] | null = null;
  let answer: string[] | null = null;
  let orphanAnswer = false;
  const flush = () => {
    if (question && answer) pairs.push({ question: question.join('\n').trim(), answer: answer.join('\n').trim() });
    question = null; answer = null;
  };
  for (const line of text.split(/\r?\n/)) {
    const q = QUESTION.exec(line);
    const a = ANSWER.exec(line);
    if (q) { flush(); question = [q[1]]; continue; }
    if (a) {
      if (question && !answer) { answer = [a[1]]; continue; }
      orphanAnswer = true;
      continue;
    }
    if (line.trim() === '') { if (answer) flush(); continue; }
    if (answer) answer.push(line);
    else if (question) question.push(line);
  }
  const unfinishedQuestion = question !== null && answer === null;
  flush();
  return { pairs, dangling: unfinishedQuestion ? 'question' : pairs.length === 0 && orphanAnswer ? 'answer' : null };
}

function fromCloze(text: string): Candidate | null {
  if (!text.includes('{{c')) return null;
  const parsed = parseCloze(text);
  if (!parsed.ok) return { reason: parsed.error.code as PlanSkipReason };
  if (parsed.value.length === 0) return null;
  const cards: Omit<PlannedCard, 'cardKey' | 'source'>[] = [];
  for (const number of clozeNumbers(parsed.value)) {
    const front = renderCloze(text, number - 1, 'question');
    const back = renderCloze(text, number - 1, 'answer');
    if (!front.ok) return { reason: front.error.code as PlanSkipReason };
    if (!back.ok) return { reason: back.error.code as PlanSkipReason };
    cards.push({ kind: 'cloze', ordinal: number - 1, front: front.value, back: back.value });
  }
  return { cards };
}

function fromPairs(pairs: Pair[]): Candidate {
  const cards: Omit<PlannedCard, 'cardKey' | 'source'>[] = [];
  for (let i = 0; i < pairs.length; i++) {
    const { question, answer } = pairs[i];
    if (question === '' || answer === '') return { reason: 'empty-side' };
    if (question.length > CARD_LIMITS.maxSideChars || answer.length > CARD_LIMITS.maxSideChars) return { reason: 'side-too-long' };
    cards.push({ kind: 'basic', ordinal: i, front: question, back: answer });
  }
  return { cards };
}

/** Plans the cards of a note. Pure and deterministic; never throws; at most 200 cards (the rest are skipped `card-cap`). */
export function planFlashcards(input: PlanInput): FlashcardPlan {
  const plan: FlashcardPlan = { noteId: input.noteId, noteTitle: input.title, deckId: input.deckId, cards: [], skipped: [] };
  const add = (blockId: string, candidate: Candidate) => {
    if ('reason' in candidate) { plan.skipped.push({ blockId, reason: candidate.reason }); return; }
    if (plan.cards.length + candidate.cards.length > PLAN_LIMITS.maxCards) { plan.skipped.push({ blockId, reason: 'card-cap' }); return; }
    for (const card of candidate.cards) plan.cards.push({ ...card, cardKey: cardKeyOf(input.noteId, blockId, card.ordinal), source: { itemId: input.noteId, blockId } });
  };
  const blocks = input.blocks;
  for (let i = 0; i < blocks.length; i++) {
    const { blockId, text } = blocks[i];
    if (typeof text !== 'string' || text.trim() === '') continue;
    if (text.length > CARD_LIMITS.maxSideChars * 2) {
      if (text.includes('{{c') || HAS_QA_LINE.test(text)) plan.skipped.push({ blockId, reason: 'text-too-long' });
      continue;
    }
    const cloze = fromCloze(text);
    if (cloze) { add(blockId, cloze); continue; }
    if (!HAS_QA_LINE.test(text)) continue;
    let { pairs, dangling } = qaPairs(text);
    // A question block answered by the next block ("Q: ..." then a paragraph break and "A: ...").
    if (dangling === 'question' && i + 1 < blocks.length) {
      const next = blocks[i + 1].text;
      const nextFirst = typeof next === 'string' ? ANSWER.exec(next.split(/\r?\n/)[0] ?? '') : null;
      if (nextFirst) {
        const merged = qaPairs(`${text}\n${next}`);
        if (merged.dangling === null && merged.pairs.length > 0) { pairs = merged.pairs; dangling = null; i++; }
      }
    }
    if (dangling === 'question') plan.skipped.push({ blockId, reason: 'question-without-answer' });
    else if (dangling === 'answer') plan.skipped.push({ blockId, reason: 'answer-without-question' });
    if (pairs.length > 0) add(blockId, fromPairs(pairs));
  }
  return plan;
}

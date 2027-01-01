import type { SaveSphereDeckExportFormat, SaveSphereCardsMakePreview, SaveSphereCardsResetPreview, SaveSphereCardsResetResponse, SaveSphereCardsMakeResponse, SaveSphereDeck, SaveSphereQueueCard, SaveSphereQueueResponse } from '@dude-devtools/contracts/hub';
import type { CardKind } from '@dude-devtools/savesphere-srs';
import { CONFIRM_TTL_MS, canConfirm, previewExpired, type TwoStepState } from '../types/confirm-flow';

export type Rating = 1 | 2 | 3 | 4;

/** The four rating buttons, in order: the label, the key and a one-line meaning (the interval each gives comes from the Hub's queue card). */
export const RATINGS: readonly { readonly rating: Rating; readonly name: string; readonly key: string; readonly hint: string }[] = [
  { rating: 1, name: 'Again', key: '1', hint: 'I did not remember it' },
  { rating: 2, name: 'Hard', key: '2', hint: 'I remembered it with difficulty' },
  { rating: 3, name: 'Good', key: '3', hint: 'I remembered it' },
  { rating: 4, name: 'Easy', key: '4', hint: 'I remembered it with no effort' },
];

export const KIND_LABELS: Readonly<Record<CardKind, string>> = { basic: 'Basic', reversed: 'Reversed', cloze: 'Cloze' };

// ---- Card text: Markdown as text runs, never as markup --------------------------------------------------------------------------------------------

/** One styled run of text. The template prints `text` through interpolation (escaped by Angular) inside an element chosen from the flags: no run is ever turned into markup, so a card text cannot inject any. */
export interface CardRun { readonly text: string; readonly bold: boolean; readonly italic: boolean; readonly code: boolean }
/** One line of a card side: its runs, and whether it was a list item (the bullet is the first run). A blank line separates paragraphs. */
export interface CardLine { readonly runs: readonly CardRun[]; readonly blank: boolean }

const MAX_LINES = 200;
const MAX_CHARS = 20_000;
const INLINE = /(\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`|\*[^*\s\n][^*\n]*\*|_[^_\s\n][^_\n]*_)/;

function inlineRuns(line: string, base: { bold: boolean; code: boolean }): CardRun[] {
  const out: CardRun[] = [];
  for (const part of line.split(INLINE)) {
    if (part === '') continue;
    if (/^(\*\*|__)[\s\S]+\1$/.test(part) && part.length > 4) out.push({ text: part.slice(2, -2), bold: true, italic: false, code: base.code });
    else if (part.startsWith('`') && part.endsWith('`') && part.length > 2) out.push({ text: part.slice(1, -1), bold: base.bold, italic: false, code: true });
    else if (/^[*_][\s\S]+[*_]$/.test(part) && part.length > 2 && INLINE.test(part)) out.push({ text: part.slice(1, -1), bold: base.bold, italic: true, code: base.code });
    else out.push({ text: part, bold: base.bold, italic: false, code: base.code });
  }
  return out;
}

/**
 * The text of a card side as lines of styled runs. A deliberately small subset of Markdown (bold, italic, inline code, headings as bold lines, bullets, quotes, fenced code, link and image labels) read as TEXT: nothing
 * here produces HTML, so a hostile card cannot inject markup (the card is also bounded to 20,000 characters and 200 lines). The answer of a cloze card arrives with its deletion in bold.
 */
export function renderCardText(text: string): CardLine[] {
  const lines: CardLine[] = [];
  let fenced = false;
  for (const raw of text.slice(0, MAX_CHARS).split(/\r?\n/)) {
    if (lines.length >= MAX_LINES) break;
    if (/^\s*(```|~~~)/.test(raw)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) {
      lines.push({ runs: [{ text: raw, bold: false, italic: false, code: true }], blank: false });
      continue;
    }
    let line = raw.replace(/\s+$/, '');
    if (line.trim() === '') {
      if (lines.length > 0 && !lines[lines.length - 1]!.blank) lines.push({ runs: [], blank: true });
      continue;
    }
    line = line.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
    let bold = false;
    const heading = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
    if (heading !== null) {
      line = heading[1] as string;
      bold = true;
    }
    line = line.replace(/^\s*>\s?/, '');
    const bullet = /^\s*[-*+]\s+(?:\[[ xX]\]\s+)?(.*)$/.exec(line);
    const numbered = bullet === null ? /^\s*(\d+[.)])\s+(.*)$/.exec(line) : null;
    const runs = inlineRuns(bullet !== null ? (bullet[1] as string) : numbered !== null ? (numbered[2] as string) : line, { bold, code: false });
    if (bullet !== null) runs.unshift({ text: '• ', bold: false, italic: false, code: false });
    if (numbered !== null) runs.unshift({ text: `${numbered[1]} `, bold: false, italic: false, code: false });
    lines.push({ runs, blank: false });
  }
  while (lines.length > 0 && lines[lines.length - 1]!.blank) lines.pop();
  return lines;
}

/** The plain text of a side (for the live region and for the preview lists), cut to `max` characters. */
export function plainText(text: string, max = 400): string {
  const joined = renderCardText(text).map((line) => (line.blank ? '' : line.runs.map((run) => run.text).join(''))).join(' ').replace(/\s+/g, ' ').trim();
  return joined.length > max ? `${joined.slice(0, max - 1)}…` : joined;
}

// ---- The card view model ---------------------------------------------------------------------------------------------------------------------------

export interface RatingButton { readonly rating: Rating; readonly name: string; readonly key: string; readonly hint: string; readonly interval: string }

export interface CardView {
  readonly kind: CardKind;
  readonly kindLabel: string;
  /** What is asked: a basic or reversed card's front, a cloze card's text with the deletion shown as `[…]`. */
  readonly question: readonly CardLine[];
  /** What is answered: the back (a cloze card's back is the full text with the answer in bold). */
  readonly answer: readonly CardLine[];
  readonly buttons: readonly RatingButton[];
  readonly questionText: string;
  readonly answerText: string;
}

/** The interval label the Hub's queue card gives for a rating ("10m", "3d"), or an empty string when it gave none. */
export const intervalLabel = (card: Pick<SaveSphereQueueCard, 'intervals'>, rating: Rating): string => card.intervals.find((entry) => entry.rating === rating)?.label ?? '';

export function cardView(card: SaveSphereQueueCard): CardView {
  return {
    kind: card.kind,
    kindLabel: KIND_LABELS[card.kind],
    question: renderCardText(card.front),
    answer: renderCardText(card.back),
    buttons: RATINGS.map((entry) => ({ ...entry, interval: intervalLabel(card, entry.rating) })),
    questionText: plainText(card.front),
    answerText: plainText(card.back),
  };
}

/** What the live region says when a card appears: its place, its kind and the question. */
export const questionAnnouncement = (position: number, total: number, view: Pick<CardView, 'kindLabel' | 'questionText'>): string => `Card ${position} of ${total}. ${view.kindLabel}. Question: ${view.questionText}`;
export const answerAnnouncement = (view: Pick<CardView, 'answerText'>): string => `Answer: ${view.answerText}`;

// ---- Keyboard --------------------------------------------------------------------------------------------------------------------------------------

export type ReviewAction = { readonly kind: 'show' } | { readonly kind: 'rate'; readonly rating: Rating } | { readonly kind: 'undo' } | { readonly kind: 'leave' };

/** What a key press carries that the mapping needs (the page copies it off the event, so the mapping stays pure). */
export interface KeyInput {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly repeat?: boolean;
  readonly targetTag?: string;
  readonly targetEditable?: boolean;
}

export interface KeyState { readonly hasCard: boolean; readonly answerShown: boolean; readonly canUndo: boolean }

const FIELD_TAGS: ReadonlySet<string> = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
const ACTIVATABLE_TAGS: ReadonlySet<string> = new Set(['BUTTON', 'A', 'SUMMARY']);

/**
 * The keyboard of a review: Space or Enter shows the answer (and, with the answer showing, rates Good), 1 to 4 rate Again, Hard, Good and Easy, `U` or Ctrl+Z (Cmd+Z) undo the last rating and Esc leaves.
 * Nothing fires while a field has focus, an Alt chord is never read, a held key does not repeat, and Space or Enter on a focused button is left to the button (so a keyboard user's Tab and Enter still work).
 */
export function reviewKeyAction(input: KeyInput, state: KeyState): ReviewAction | null {
  if (input.altKey || input.repeat === true) return null;
  const tag = (input.targetTag ?? '').toUpperCase();
  if (FIELD_TAGS.has(tag) || input.targetEditable === true) return null;
  const key = input.key;
  if (key === 'Escape') return { kind: 'leave' };
  if ((input.ctrlKey || input.metaKey) && !input.shiftKey && key.toLowerCase() === 'z') return state.canUndo ? { kind: 'undo' } : null;
  if (input.ctrlKey || input.metaKey) return null;
  if (key === ' ' || key === 'Enter') {
    if (ACTIVATABLE_TAGS.has(tag) || !state.hasCard) return null;
    return state.answerShown ? { kind: 'rate', rating: 3 } : { kind: 'show' };
  }
  if ((key === 'u' || key === 'U') && !input.shiftKey) return state.canUndo ? { kind: 'undo' } : null;
  if (key >= '1' && key <= '4' && state.hasCard && state.answerShown) return { kind: 'rate', rating: Number(key) as Rating };
  return null;
}

// ---- Session numbers ---------------------------------------------------------------------------------------------------------------------------------

export type RatingCounts = Readonly<Record<Rating, number>>;
export const NO_RATINGS: RatingCounts = { 1: 0, 2: 0, 3: 0, 4: 0 };

export const totalRated = (counts: RatingCounts): number => counts[1] + counts[2] + counts[3] + counts[4];

const plural = (n: number, one: string, many: string): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** The sentence of the done screen. */
export function doneText(counts: RatingCounts): string {
  const total = totalRated(counts);
  if (total === 0) return 'Nothing was due. Come back later.';
  return `You reviewed ${plural(total, 'card', 'cards')}: ${counts[1]} Again, ${counts[2]} Hard, ${counts[3]} Good, ${counts[4]} Easy.`;
}

/** The daily limits as the screen shows them: "New 3 of 20 today" and "Reviews 12 of 200 today". */
export function limitsText(limits: SaveSphereQueueResponse['limits']): { readonly newText: string; readonly reviewText: string } {
  return { newText: `New ${limits.doneNew.toLocaleString('en-US')} of ${limits.newPerDay.toLocaleString('en-US')} today`, reviewText: `Reviews ${limits.doneReview.toLocaleString('en-US')} of ${limits.reviewsPerDay.toLocaleString('en-US')} today` };
}

/** The counts of a deck row: what is new, in learning and due, and the size of today's queue. */
export function deckCountsText(deck: Pick<SaveSphereDeck, 'new' | 'learning' | 'due' | 'total'>): string {
  return `${deck.new.toLocaleString('en-US')} new, ${deck.learning.toLocaleString('en-US')} learning, ${deck.due.toLocaleString('en-US')} due, ${deck.total.toLocaleString('en-US')} in all`;
}

/** The duration of a rating: from the moment its question was shown to the moment the rating was pressed, kept inside the Hub's accepted range (0 to 24 hours). */
export const ratingDurationMs = (shownAt: number, now: number): number => Math.min(86_400_000, Math.max(0, Math.round(now - shownAt)));

/** Whether a queued card is one the owner has never reviewed (counts against the new-card limit). */
export const isNewCard = (card: Pick<SaveSphereQueueCard, 'state'>): boolean => card.state.state === 'new';

// ---- Make flashcards and Reset scheduling: the two-step flows --------------------------------------------------------------------------------------

export type MakeFlow = TwoStepState<{ readonly noteId: string; readonly deckId: string }, SaveSphereCardsMakePreview, SaveSphereCardsMakeResponse>;
export type ResetFlow = TwoStepState<{ readonly deckId: string }, SaveSphereCardsResetPreview, SaveSphereCardsResetResponse>;

/** The fixed sentence for each closed reason a block of a note made no card. */
export const SKIP_REASON_TEXT: Readonly<Record<string, string>> = {
  'unclosed-cloze': 'A cloze deletion is not closed',
  'nested-cloze': 'Cloze deletions are nested',
  'empty-cloze': 'A cloze deletion is empty',
  'bad-cloze-number': 'A cloze number is not between 1 and 99',
  'too-many-clozes': 'Too many cloze deletions in one block',
  'text-too-long': 'The text is too long',
  'side-too-long': 'One side of the card is too long',
  'empty-side': 'One side of the card is empty',
  'question-without-answer': 'A question has no answer after it',
  'answer-without-question': 'An answer has no question before it',
  'card-cap': 'The note already makes the most cards allowed in one go (200)',
  'already-exists': 'A card was already made from this line',
};

export interface SkipGroup { readonly reason: string; readonly text: string; readonly count: number }

/** The skipped blocks of a preview grouped by reason, in the order the reasons first appear. */
export function skipGroups(skipped: SaveSphereCardsMakePreview['summary']['skipped']): SkipGroup[] {
  const groups = new Map<string, number>();
  for (const entry of skipped) groups.set(entry.reason, (groups.get(entry.reason) ?? 0) + 1);
  return [...groups].map(([reason, count]) => ({ reason, text: SKIP_REASON_TEXT[reason] ?? 'Skipped', count }));
}

export interface PreviewRow { readonly label: string; readonly value: string }

export function makeRows(preview: SaveSphereCardsMakePreview): PreviewRow[] {
  const s = preview.summary;
  const rows: PreviewRow[] = [
    { label: 'Cards that would be made', value: s.cards.toLocaleString('en-US') },
    { label: 'Flashcard items', value: s.items.toLocaleString('en-US') },
    { label: 'Lines skipped', value: s.skipped.length.toLocaleString('en-US') },
  ];
  if (s.deckIsNew) rows.push({ label: 'Deck', value: 'The collection becomes a deck' });
  return rows;
}

export function makeResultText(result: SaveSphereCardsMakeResponse): string {
  return `Made ${plural(result.cards, 'card', 'cards')} in ${plural(result.items, 'flashcard item', 'flashcard items')}. ${plural(result.skipped, 'line was', 'lines were')} skipped.`;
}

export function resetRows(preview: SaveSphereCardsResetPreview): PreviewRow[] {
  return [
    { label: 'Cards that go back to new', value: preview.summary.cards.toLocaleString('en-US') },
    { label: 'Reviews that are cancelled', value: preview.summary.reviews.toLocaleString('en-US') },
  ];
}

/** The export formats a deck can be taken out in (Milestone 1019, PD-250): the chip label and what the file is for. */
export const DECK_EXPORT_FORMATS: readonly { readonly format: SaveSphereDeckExportFormat; readonly label: string; readonly hint: string }[] = [
  { format: 'apkg', label: 'Anki package', hint: 'A .apkg file Anki opens, with the media and the review history.' },
  { format: 'markdown', label: 'Markdown', hint: 'A plain list of the cards, one section per deck.' },
  { format: 'csv', label: 'CSV', hint: 'A spreadsheet with front, back, deck and tags columns.' },
];

export const deckExportDoneText = (format: SaveSphereDeckExportFormat, where = 'Your browser saved the file.'): string => `Exported the deck as ${DECK_EXPORT_FORMATS.find((f) => f.format === format)?.label ?? 'a file'}. ${where}`;
export const DECK_EXPORT_NOTE = 'The vault is never part of a deck export.';

export const RESET_EXPLAIN = 'Resetting makes every card of the deck new again, on every device. The review history is kept (each review is cancelled by a new entry, never deleted), and the reset can be undone right after.';

export const resetResultText = (result: SaveSphereCardsResetResponse): string => `${plural(result.cards, 'card is', 'cards are')} new again (${plural(result.reviews, 'review', 'reviews')} cancelled).`;
export const resetUndoneText = (cards: number): string => `Restored the schedule of ${plural(cards, 'card', 'cards')}.`;

export interface FlowView { readonly confirmEnabled: boolean; readonly expired: boolean; readonly secondsLeft: number | null; readonly expiryText: string | null }

/** The Confirm button's state and the 60-second expiry sentence of either flow. */
export function flowView(flow: TwoStepState<unknown, unknown, unknown>, now: number): FlowView {
  const hasPreview = flow.phase === 'ready' || flow.phase === 'applying';
  const expired = flow.phase === 'ready' && previewExpired(flow, now);
  const secondsLeft = hasPreview && flow.arrivedAt !== null ? Math.max(0, Math.ceil((CONFIRM_TTL_MS - (now - flow.arrivedAt)) / 1000)) : null;
  let expiryText: string | null = null;
  if (flow.phase === 'ready') expiryText = expired ? 'This preview has expired, so nothing was changed. Preview again to continue.' : `This preview is valid for ${plural(secondsLeft ?? 0, 'more second', 'more seconds')}, then you preview again.`;
  return { confirmEnabled: canConfirm(flow, now, false), expired, secondsLeft, expiryText };
}

/** The deck-name check for "create a deck": 1 to 120 characters once trimmed. */
export function deckNameProblem(raw: string): string | null {
  const name = raw.trim();
  if (name === '') return 'Give the deck a name.';
  if (name.length > 120) return 'A deck name is at most 120 characters.';
  return null;
}

/**
 * Card kinds and cloze parsing (32-SS5, Milestone 1018, PD-250).
 *
 * A flashcard item's body is the built-in template `## Front` / `## Back` (`builtin:flashcard` in `@dude-devtools/savesphere`): the front
 * and back are Markdown body sections, and the card kind (`basic`, `reversed`, `cloze`) is the one `card_kind` property. A cloze card keeps
 * its text, with `{{c1::answer}}` or `{{c1::answer::hint}}` deletions, in the Front section (the whole body when there is no Front heading) and
 * treats the Back section as optional extra text shown with the answer.
 *
 * Nothing here renders HTML: every output is Markdown text, and a hostile input yields a typed error, never an exception.
 */

export type CardKind = 'basic' | 'reversed' | 'cloze';
export const CARD_KINDS: readonly CardKind[] = ['basic', 'reversed', 'cloze'];

export const CARD_LIMITS = {
  /** Cloze deletions (occurrences, not distinct numbers) in one note. */
  maxClozes: 20,
  /** Characters on one side of a card (and in a cloze text). */
  maxSideChars: 10_000,
  /** The highest cloze number (`c1` to `c99`); a card ordinal is the number minus 1. */
  maxClozeNumber: 99,
} as const;

export type SrsErrorCode =
  | 'unclosed-cloze'
  | 'nested-cloze'
  | 'empty-cloze'
  | 'bad-cloze-number'
  | 'too-many-clozes'
  | 'no-cloze'
  | 'text-too-long'
  | 'side-too-long'
  | 'missing-front'
  | 'missing-back'
  | 'empty-side'
  | 'unknown-kind'
  | 'ordinal-out-of-range';

export interface SrsError {
  code: SrsErrorCode;
  message: string;
  /** A character offset in the text that was parsed, when the error has one. */
  position?: number;
}

export type SrsResult<T> = { ok: true; value: T } | { ok: false; error: SrsError };

const fail = (code: SrsErrorCode, message: string, position?: number): { ok: false; error: SrsError } => ({
  ok: false,
  error: position === undefined ? { code, message } : { code, message, position },
});

export interface Cloze {
  /** The cloze number (`c1` is 1). */
  number: number;
  answer: string;
  hint?: string;
  /** Offset of the opening `{{` in the parsed text. */
  start: number;
  /** Offset just after the closing `}}`. */
  end: number;
}

const OPEN = /^\{\{c(\d{1,6})::/;

/** Finds every cloze in `text`. Nesting is not supported and is a typed error; so are an unclosed deletion, an empty answer, a number outside 1 to 99, more than 20 deletions and a text over 10,000 characters. */
export function parseCloze(text: string): SrsResult<Cloze[]> {
  if (text.length > CARD_LIMITS.maxSideChars) return fail('text-too-long', `A cloze text is limited to ${CARD_LIMITS.maxSideChars} characters`);
  const clozes: Cloze[] = [];
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('{{c', i);
    if (open < 0) break;
    const head = OPEN.exec(text.slice(open, open + 12));
    if (!head) { i = open + 3; continue; } // `{{c` that is not a deletion is ordinary text
    const number = Number(head[1]);
    const bodyStart = open + head[0].length;
    // Scan to the closing braces; another opening before it is nesting.
    let j = bodyStart;
    let close = -1;
    while (j < text.length) {
      if (text.startsWith('}}', j)) { close = j; break; }
      if (text.startsWith('{{c', j) && OPEN.test(text.slice(j, j + 12))) return fail('nested-cloze', 'A cloze cannot contain another cloze', j);
      j++;
    }
    if (close < 0) return fail('unclosed-cloze', 'A cloze is missing its closing }}', open);
    if (number < 1 || number > CARD_LIMITS.maxClozeNumber) return fail('bad-cloze-number', `A cloze number is 1 to ${CARD_LIMITS.maxClozeNumber}`, open);
    const inner = text.slice(bodyStart, close);
    const sep = inner.indexOf('::');
    const answer = sep < 0 ? inner : inner.slice(0, sep);
    const hint = sep < 0 ? undefined : inner.slice(sep + 2);
    if (answer.trim() === '') return fail('empty-cloze', 'A cloze needs an answer', open);
    if (clozes.length >= CARD_LIMITS.maxClozes) return fail('too-many-clozes', `A note is limited to ${CARD_LIMITS.maxClozes} clozes`, open);
    const cloze: Cloze = { number, answer, start: open, end: close + 2 };
    if (hint !== undefined && hint.trim() !== '') cloze.hint = hint;
    clozes.push(cloze);
    i = close + 2;
  }
  return { ok: true, value: clozes };
}

/** The distinct cloze numbers of a parsed text, ascending. */
export function clozeNumbers(clozes: readonly Cloze[]): number[] {
  return [...new Set(clozes.map((c) => c.number))].sort((a, b) => a - b);
}

export type ClozeSide = 'question' | 'answer';

/**
 * Renders the card whose ordinal is `ordinal` (the cloze number minus 1) as Markdown text. The question side shows `[…]` (or `[hint]`) for the deletions of
 * that number; the answer side shows their answers in bold; deletions of other numbers are always shown as their plain answers.
 */
export function renderCloze(text: string, ordinal: number, side: ClozeSide): SrsResult<string> {
  const parsed = parseCloze(text);
  if (!parsed.ok) return parsed;
  if (!Number.isInteger(ordinal) || ordinal < 0 || ordinal >= CARD_LIMITS.maxClozeNumber) return fail('ordinal-out-of-range', 'The card ordinal is out of range');
  const target = ordinal + 1;
  let out = '';
  let at = 0;
  for (const cloze of parsed.value) {
    out += text.slice(at, cloze.start);
    if (cloze.number !== target) out += cloze.answer;
    else if (side === 'question') out += cloze.hint ? `[${cloze.hint}]` : '[…]';
    else out += `**${cloze.answer}**`;
    at = cloze.end;
  }
  out += text.slice(at);
  return { ok: true, value: out };
}

export interface ParsedCard {
  /** 0 for a basic card, 0 and 1 for the two sides of a reversed note, the cloze number minus 1 for a cloze. */
  ordinal: number;
  /** Markdown. */
  front: string;
  /** Markdown. */
  back: string;
}

const HEADING = /^ {0,3}#{1,6}[ \t]+(.*?)[ \t]*#*[ \t]*$/;

/** The text of the `## Front` and `## Back` sections of a note body (a heading of any level named Front or Back, case-insensitively; a section ends at the next heading). */
export function splitSections(body: string): { front?: string; back?: string } {
  const sections: { front?: string[]; back?: string[] } = {};
  let current: string[] | null = null;
  for (const line of body.split(/\r?\n/)) {
    const heading = HEADING.exec(line);
    if (heading) {
      const name = heading[1].trim().toLowerCase();
      if (name === 'front' && !sections.front) { current = sections.front = []; continue; }
      if (name === 'back' && !sections.back) { current = sections.back = []; continue; }
      current = null;
      continue;
    }
    current?.push(line);
  }
  return {
    ...(sections.front ? { front: sections.front.join('\n').trim() } : {}),
    ...(sections.back ? { back: sections.back.join('\n').trim() } : {}),
  };
}

function checkSide(text: string, name: string): SrsError | null {
  if (text.length > CARD_LIMITS.maxSideChars) return { code: 'side-too-long', message: `The ${name} is limited to ${CARD_LIMITS.maxSideChars} characters` };
  return null;
}

/** The cards of a flashcard note body. Never throws; an unknown kind is a typed error. */
export function parseCards(body: string, kind: CardKind): SrsResult<ParsedCard[]> {
  if (!CARD_KINDS.includes(kind)) return fail('unknown-kind', `Unknown card kind ${String(kind)}`);
  const { front, back } = splitSections(body);
  if (kind === 'cloze') {
    const text = front ?? (back === undefined ? body.trim() : '');
    if (text === '') return fail('missing-front', 'A cloze card needs text in its Front section');
    const tooLong = checkSide(text, 'front') ?? checkSide(back ?? '', 'back');
    if (tooLong) return { ok: false, error: tooLong };
    const parsed = parseCloze(text);
    if (!parsed.ok) return parsed;
    if (parsed.value.length === 0) return fail('no-cloze', 'A cloze card needs at least one {{c1::…}} deletion');
    const extra = back ?? '';
    const cards: ParsedCard[] = [];
    for (const number of clozeNumbers(parsed.value)) {
      const question = renderCloze(text, number - 1, 'question');
      const answer = renderCloze(text, number - 1, 'answer');
      if (!question.ok) return question;
      if (!answer.ok) return answer;
      cards.push({ ordinal: number - 1, front: question.value, back: extra ? `${answer.value}\n\n${extra}` : answer.value });
    }
    return { ok: true, value: cards };
  }
  if (front === undefined || front === '') return fail('missing-front', 'The card needs text in its Front section');
  if (back === undefined || back === '') return fail('missing-back', 'The card needs text in its Back section');
  const tooLong = checkSide(front, 'front') ?? checkSide(back, 'back');
  if (tooLong) return { ok: false, error: tooLong };
  const cards: ParsedCard[] = [{ ordinal: 0, front, back }];
  if (kind === 'reversed') cards.push({ ordinal: 1, front: back, back: front });
  return { ok: true, value: cards };
}

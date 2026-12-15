import { parseCards } from './card-kinds.js';
import type { CardKind } from './card-kinds.js';

/** One derived passage of a note body: its field kind (`heading`, `paragraph`, `list-item`, ...) and its plain text. */
export interface BodyPassage {
  kind: string;
  text: string;
}

/**
 * The Markdown a flashcard note body had, rebuilt from the passages a replica holds in document order (32-SS5, Milestone 1021). A replica stores no document text, only the passages its renderer derived from the document: a
 * heading passage becomes `## text` (the heading level is not kept, and `parseCards` accepts any level named Front or Back) and every other passage is its plain text as a paragraph. Inline formatting is therefore lost, but the
 * `## Front` and `## Back` sections and every `{{c1::answer::hint}}` deletion survive, which is all a card needs.
 */
export function bodyFromPassages(passages: readonly BodyPassage[]): string {
  return passages.map((p) => (p.kind === 'heading' ? `## ${p.text}` : p.text)).join('\n\n');
}

/**
 * The front and the back of card `ordinal` of a flashcard whose passages are `passages`, rendered as the Hub's queue does (`parseCards`, cloze included). A body with no card sections yet, an unreadable one or an
 * ordinal it does not have shows the item's title as the front and an empty back, exactly as the Hub's queue does.
 */
export function cardSidesFromPassages(passages: readonly BodyPassage[], ordinal: number, kind: CardKind, title: string): { front: string; back: string } {
  if (passages.length > 0) {
    const parsed = parseCards(bodyFromPassages(passages), kind);
    if (parsed.ok) {
      const card = parsed.value.find((entry) => entry.ordinal === ordinal);
      if (card !== undefined) return { front: card.front, back: card.back };
    }
  }
  return { front: title, back: '' };
}

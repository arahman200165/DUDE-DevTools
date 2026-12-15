import { describe, expect, it } from 'vitest';
import { bodyFromPassages, cardSidesFromPassages } from './card-sides.js';

const p = (kind: string, text: string) => ({ kind, text });

describe('card sides from passages', () => {
  it('rebuilds the sections of a basic card in document order', () => {
    const passages = [p('heading', 'Front'), p('paragraph', 'Capital of France?'), p('heading', 'Back'), p('paragraph', 'Paris')];
    expect(bodyFromPassages(passages)).toBe('## Front\n\nCapital of France?\n\n## Back\n\nParis');
    expect(cardSidesFromPassages(passages, 0, 'basic', 'Geography')).toEqual({ front: 'Capital of France?', back: 'Paris' });
  });

  it('renders the second side of a reversed card and the numbered card of a cloze note', () => {
    const reversed = [p('heading', 'Front'), p('paragraph', 'Hola'), p('heading', 'Back'), p('paragraph', 'Hello')];
    expect(cardSidesFromPassages(reversed, 1, 'reversed', 'T')).toEqual({ front: 'Hello', back: 'Hola' });
    const cloze = [p('heading', 'Front'), p('paragraph', '{{c1::Paris}} is in {{c2::France}}')];
    expect(cardSidesFromPassages(cloze, 0, 'cloze', 'T')).toEqual({ front: '[…] is in France', back: '**Paris** is in France' });
    expect(cardSidesFromPassages(cloze, 1, 'cloze', 'T')).toEqual({ front: 'Paris is in […]', back: 'Paris is in **France**' });
  });

  it('shows the title when there are no passages, the body is not a card, or the ordinal does not exist', () => {
    expect(cardSidesFromPassages([], 0, 'basic', 'Title')).toEqual({ front: 'Title', back: '' });
    expect(cardSidesFromPassages([p('paragraph', 'no sections')], 0, 'basic', 'Title')).toEqual({ front: 'Title', back: '' });
    expect(cardSidesFromPassages([p('heading', 'Front'), p('paragraph', 'a'), p('heading', 'Back'), p('paragraph', 'b')], 4, 'basic', 'Title')).toEqual({ front: 'Title', back: '' });
  });
});

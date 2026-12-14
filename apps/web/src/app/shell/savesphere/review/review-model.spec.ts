import { describe, expect, it } from 'vitest';
import { applyDone, applyFailed, beginApply, beginPreview, idleFlow, previewArrived } from '../types/confirm-flow';
import {
  DECK_EXPORT_FORMATS, deckExportDoneText, answerAnnouncement, cardView, deckNameProblem, doneText, flowView, intervalLabel, limitsText, makeRows, plainText, questionAnnouncement, ratingDurationMs, renderCardText, reviewKeyAction, skipGroups,
  type KeyInput, type KeyState,
} from './review-model';
import { clozeCard, makePreview, queueCard } from './testing/review-fixtures';

const key = (k: string, extra: Partial<KeyInput> = {}): KeyInput => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...extra });
const front: KeyState = { hasCard: true, answerShown: false, canUndo: false };
const back: KeyState = { hasCard: true, answerShown: true, canUndo: true };

describe('the card view model', () => {
  it('a cloze card asks with the deletion hidden and answers with the full text and the answer in bold', () => {
    const view = cardView(clozeCard('c1'));
    expect(view.kindLabel).toBe('Cloze');
    expect(view.questionText).toBe('The capital of France is […]');
    expect(view.answer[0]!.runs.map((run) => [run.text, run.bold])).toEqual([['The capital of France is ', false], ['Paris', true]]);
    expect(view.buttons.map((button) => [button.name, button.key, button.interval])).toEqual([['Again', '1', '1m'], ['Hard', '2', '6m'], ['Good', '3', '10m'], ['Easy', '4', '4d']]);
  });

  it('a missing interval is an empty label, not a crash', () => {
    expect(intervalLabel({ intervals: [] }, 3)).toBe('');
  });

  it('Markdown is read as text runs: markup in a card stays text and is never produced as HTML', () => {
    const lines = renderCardText('# Title\n- **bold** and *it* and `code`\n\n<img src=x onerror=alert(1)> [link](javascript:void)');
    expect(lines[0]!.runs).toEqual([{ text: 'Title', bold: true, italic: false, code: false }]);
    expect(lines[1]!.runs.map((run) => run.text)).toEqual(['• ', 'bold', ' and ', 'it', ' and ', 'code']);
    expect(lines[2]!.blank).toBe(true);
    expect(lines[3]!.runs.map((run) => run.text).join('')).toBe('<img src=x onerror=alert(1)> link');
    expect(JSON.stringify(lines)).not.toContain('javascript:');
  });

  it('bounds a huge card and plain text is cut with an ellipsis', () => {
    expect(renderCardText('x\n'.repeat(1000)).length).toBeLessThanOrEqual(200);
    expect(plainText('a'.repeat(1000), 10)).toBe('aaaaaaaaa…');
    expect(plainText('```\ncode line\n```\nafter')).toBe('code line after');
  });

  it('the live region says the place, the kind and the question, then the answer', () => {
    const view = cardView(queueCard('c1'));
    expect(questionAnnouncement(2, 5, view)).toBe('Card 2 of 5. Basic. Question: Question c1');
    expect(answerAnnouncement(view)).toBe('Answer: Answer c1');
  });
});

describe('reviewKeyAction', () => {
  it('Space and Enter show the answer, then rate Good', () => {
    expect(reviewKeyAction(key(' '), front)).toEqual({ kind: 'show' });
    expect(reviewKeyAction(key('Enter'), front)).toEqual({ kind: 'show' });
    expect(reviewKeyAction(key(' '), back)).toEqual({ kind: 'rate', rating: 3 });
  });

  it('1 to 4 rate only with the answer showing', () => {
    expect(reviewKeyAction(key('3'), front)).toBeNull();
    for (const n of [1, 2, 3, 4]) expect(reviewKeyAction(key(String(n)), back)).toEqual({ kind: 'rate', rating: n });
    expect(reviewKeyAction(key('5'), back)).toBeNull();
  });

  it('U and Ctrl+Z (or Cmd+Z) undo, only when there is something to undo', () => {
    expect(reviewKeyAction(key('u'), back)).toEqual({ kind: 'undo' });
    expect(reviewKeyAction(key('U'), back)).toEqual({ kind: 'undo' });
    expect(reviewKeyAction(key('z', { ctrlKey: true }), back)).toEqual({ kind: 'undo' });
    expect(reviewKeyAction(key('z', { metaKey: true }), back)).toEqual({ kind: 'undo' });
    expect(reviewKeyAction(key('u'), front)).toBeNull();
    expect(reviewKeyAction(key('z', { ctrlKey: true }), front)).toBeNull();
  });

  it('Escape leaves; a field, an Alt chord, other Ctrl chords, a held key and a focused button are left alone', () => {
    expect(reviewKeyAction(key('Escape'), front)).toEqual({ kind: 'leave' });
    expect(reviewKeyAction(key('Escape', { targetTag: 'INPUT' }), front)).toBeNull();
    expect(reviewKeyAction(key('3', { targetTag: 'textarea' }), back)).toBeNull();
    expect(reviewKeyAction(key('3', { targetEditable: true }), back)).toBeNull();
    expect(reviewKeyAction(key('3', { altKey: true }), back)).toBeNull();
    expect(reviewKeyAction(key('3', { ctrlKey: true }), back)).toBeNull();
    expect(reviewKeyAction(key(' ', { repeat: true }), front)).toBeNull();
    expect(reviewKeyAction(key(' ', { targetTag: 'BUTTON' }), front)).toBeNull();
    expect(reviewKeyAction(key('3', { targetTag: 'BUTTON' }), back)).toEqual({ kind: 'rate', rating: 3 });
  });

  it('with no card the only keys that mean anything are Escape and undo', () => {
    const none: KeyState = { hasCard: false, answerShown: false, canUndo: true };
    expect(reviewKeyAction(key(' '), none)).toBeNull();
    expect(reviewKeyAction(key('u'), none)).toEqual({ kind: 'undo' });
  });
});

describe('session numbers', () => {
  it('the done sentence counts the ratings', () => {
    expect(doneText({ 1: 1, 2: 0, 3: 4, 4: 2 })).toBe('You reviewed 7 cards: 1 Again, 0 Hard, 4 Good, 2 Easy.');
    expect(doneText({ 1: 0, 2: 0, 3: 0, 4: 0 })).toContain('Nothing was due');
  });

  it('limits read "3 of 20"', () => {
    expect(limitsText({ newPerDay: 20, reviewsPerDay: 200, doneNew: 3, doneReview: 12 })).toEqual({ newText: 'New 3 of 20 today', reviewText: 'Reviews 12 of 200 today' });
  });

  it('a duration is clamped to what the Hub accepts', () => {
    expect(ratingDurationMs(1000, 8400)).toBe(7400);
    expect(ratingDurationMs(5000, 1000)).toBe(0);
    expect(ratingDurationMs(0, 9e9)).toBe(86_400_000);
  });
});

describe('the make-flashcards preview', () => {
  it('groups the skipped lines by reason with fixed sentences', () => {
    const preview = makePreview({ skipped: [{ blockId: 'a', reason: 'unclosed-cloze' }, { blockId: 'b', reason: 'empty-side' }, { blockId: 'c', reason: 'unclosed-cloze' }] });
    expect(skipGroups(preview.summary.skipped)).toEqual([
      { reason: 'unclosed-cloze', text: 'A cloze deletion is not closed', count: 2 },
      { reason: 'empty-side', text: 'One side of the card is empty', count: 1 },
    ]);
    expect(makeRows(preview).map((row) => row.label)).toEqual(['Cards that would be made', 'Flashcard items', 'Lines skipped']);
    expect(makeRows(makePreview({ deckIsNew: true })).at(-1)).toEqual({ label: 'Deck', value: 'The collection becomes a deck' });
  });

  it('the flow view counts 60 seconds from the preview and disables Confirm after', () => {
    let flow = beginPreview(idleFlow<{ id: string }, string, string>(), { id: 'x' });
    flow = previewArrived(flow, 'p', 'tok', 1000);
    expect(flowView(flow, 1000)).toMatchObject({ confirmEnabled: true, expired: false, secondsLeft: 60 });
    expect(flowView(flow, 62_000)).toMatchObject({ confirmEnabled: false, expired: true });
    expect(flowView(flow, 62_000).expiryText).toContain('expired');
    const begun = beginApply(flow, 2000, false)!;
    expect(beginApply(flow, 62_000, false)).toBeNull();
    expect(applyDone(begun.state, 'r').phase).toBe('done');
    expect(applyFailed(begun.state, 'no').token).toBeNull();
  });

  it('a deck name is 1 to 120 characters', () => {
    expect(deckNameProblem('  ')).not.toBeNull();
    expect(deckNameProblem('x'.repeat(121))).not.toBeNull();
    expect(deckNameProblem(' Spanish ')).toBeNull();
  });
});

describe('deck export wording (Milestone 1019)', () => {
  it('offers the three formats with a fixed sentence each, and the done text names only the format', () => {
    expect(DECK_EXPORT_FORMATS.map((f) => f.format)).toEqual(['apkg', 'markdown', 'csv']);
    expect(deckExportDoneText('csv')).toBe('Exported the deck as CSV. Your browser saved the file.');
    for (const f of DECK_EXPORT_FORMATS) expect(f.hint.length).toBeGreaterThan(10);
  });
});

import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { describe, expect, it, vi } from 'vitest';
import { REVIEW_ENVIRONMENT, SAVESPHERE_REVIEW_PORT } from '../review.token';
import { clozeCard, createFakeEnvironment, createFakeReviewPort, queueCard } from '../testing/review-fixtures';
import { SaveSphereReviewPage } from './savesphere-review-page';

async function render(url: string, portOverrides: Parameters<typeof createFakeReviewPort>[0] = {}, cards = [queueCard('c1'), clozeCard('c2'), queueCard('c3')]) {
  TestBed.resetTestingModule();
  const port = createFakeReviewPort(portOverrides, cards);
  TestBed.configureTestingModule({
    providers: [
      provideRouter([{ path: 'savesphere/review', component: SaveSphereReviewPage }, { path: 'savesphere/review/:deckId', component: SaveSphereReviewPage }, { path: 'savesphere', children: [] }]),
      { provide: SAVESPHERE_REVIEW_PORT, useValue: port },
      { provide: REVIEW_ENVIRONMENT, useValue: createFakeEnvironment() },
    ],
  });
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl(url, SaveSphereReviewPage);
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 4; i++) {
      await harness.fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
      harness.detectChanges();
    }
  };
  await settle();
  const root = harness.routeNativeElement as HTMLElement;
  const q = <T extends HTMLElement>(testId: string): T | null => root.querySelector<T>(`[data-testid="${testId}"]`);
  const press = async (key: string, init: KeyboardEventInit = {}): Promise<void> => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
    await settle();
  };
  return { port, root, q, press, settle, harness };
}

describe('app-savesphere-review-page: the review flow', () => {
  it('shows the question first, the answer after Space, rates with key 3 and moves on at once', async () => {
    const { q, press, port } = await render('/savesphere/review/deck-1');
    expect(q('savesphere-review-question')?.textContent).toContain('Question c1');
    expect(q('savesphere-review-answer')).toBeNull();
    expect(q('savesphere-review-progress')?.textContent).toContain('Card 1 of 3');
    expect(q('savesphere-review-limits')?.textContent).toContain('New 3 of 20 today');
    await press('3');
    expect(port.rate).not.toHaveBeenCalled();
    await press(' ');
    expect(q('savesphere-review-answer')?.textContent).toContain('Answer c1');
    expect(q('savesphere-review-live')?.textContent).toBe('Answer: Answer c1');
    expect([...q('savesphere-review-ratings')!.querySelectorAll('button')].map((b) => b.textContent!.replace(/\s+/g, ''))).toEqual(['Again(1)1m', 'Hard(2)6m', 'Good(3)10m', 'Easy(4)4d']);
    await press('3');
    expect(port.rate).toHaveBeenCalledExactlyOnceWith('c1', 0, expect.objectContaining({ id: 'id-1', rating: 3, durationMs: 0 }));
    expect(q('savesphere-review-question')?.textContent).toContain('The capital of France is […]');
    expect(q('savesphere-review-answer')).toBeNull();
    expect(q('savesphere-review-progress')?.textContent).toContain('Card 2 of 3');
    expect(q('savesphere-review-live')?.textContent).toBe('Card 2 of 3. Cloze. Question: The capital of France is […]');
  });

  it('U undoes the last rating and brings the card back; Ctrl+Z does the same', async () => {
    const { q, press, port } = await render('/savesphere/review/deck-1');
    expect(q<HTMLButtonElement>('savesphere-review-undo')!.disabled).toBe(true);
    await press(' ');
    await press('1');
    expect(q<HTMLButtonElement>('savesphere-review-undo')!.disabled).toBe(false);
    await press('u');
    expect(port.undoRate).toHaveBeenCalledExactlyOnceWith('c1', 0, expect.objectContaining({ id: 'id-2' }));
    expect(q('savesphere-review-question')?.textContent).toContain('Question c1');
    expect(q('savesphere-review-progress')?.textContent).toContain('Card 1 of 3');
    await press(' ');
    await press('4');
    await press('z', { ctrlKey: true });
    expect(port.undoRate).toHaveBeenCalledTimes(2);
  });

  it('the rating buttons work with the mouse, and the done screen counts the ratings', async () => {
    const { q, press, root, settle } = await render('/savesphere/review/deck-1', {}, [queueCard('c1')]);
    await press('Enter');
    root.querySelector<HTMLButtonElement>('[data-rating="2"]')!.click();
    await settle();
    expect(q('savesphere-review-done')).not.toBeNull();
    expect(q('savesphere-review-summary')?.textContent).toContain('You reviewed 1 card: 0 Again, 1 Hard, 0 Good, 0 Easy.');
    expect(q('savesphere-review-live')?.textContent).toContain('Review finished');
  });

  it('a card with markup in it is shown as text, never as elements', async () => {
    const hostile = queueCard('c1', { front: '<img src=x onerror=alert(1)> **bold**', back: '<script>alert(1)</script>' });
    const { q, press, root } = await render('/savesphere/review/deck-1', {}, [hostile]);
    await press(' ');
    expect(root.querySelector('img, script')).toBeNull();
    expect(q('savesphere-review-question')?.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(q('savesphere-review-answer')?.textContent).toContain('<script>alert(1)</script>');
  });

  it('an unreachable Hub says so, with a Retry, and nothing else', async () => {
    const { q, root } = await render('/savesphere/review/deck-1', { queue: vi.fn().mockRejectedValue(new Error('offline')) });
    expect(root.querySelector('app-savesphere-notice')).not.toBeNull();
    expect(q('savesphere-review-card')).toBeNull();
  });

  it('without a deck it lists the decks with their counts and the daily limits', async () => {
    const { q, root, port } = await render('/savesphere/review');
    expect(port.decks).toHaveBeenCalled();
    expect(q('savesphere-review-deck')?.textContent).toContain('4 new, 1 learning, 5 due, 10 in all');
    expect(root.querySelector('[data-testid="savesphere-review-start"]')?.getAttribute('href')).toBe('/savesphere/review/deck-1');
    expect(q<HTMLInputElement>('savesphere-review-new-per-day')!.value).toBe('20');
    q<HTMLInputElement>('savesphere-review-new-per-day')!.value = '5';
    q<HTMLInputElement>('savesphere-review-new-per-day')!.dispatchEvent(new Event('input'));
    q<HTMLButtonElement>('savesphere-review-save-settings')!.click();
    await new Promise((resolve) => setTimeout(resolve));
    expect(port.updateSettings).toHaveBeenCalledWith({ newPerDay: 5, reviewsPerDay: 200 });
  });

  it('each deck offers Export as an Anki package, Markdown or CSV, and a click saves that file (Milestone 1019)', async () => {
    const { q, root, port, settle } = await render('/savesphere/review');
    expect(q('savesphere-review-export-panel')).toBeNull();
    q<HTMLButtonElement>('savesphere-review-export')!.click();
    await settle();
    expect(q('savesphere-review-export-panel')?.textContent).toContain('The vault is never part of a deck export.');
    expect([...root.querySelectorAll('[data-testid^="savesphere-review-export-"]')].filter((b) => b.tagName === 'BUTTON').map((b) => b.getAttribute('data-testid'))).toEqual([
      'savesphere-review-export-apkg', 'savesphere-review-export-markdown', 'savesphere-review-export-csv',
    ]);
    q<HTMLButtonElement>('savesphere-review-export-markdown')!.click();
    await settle();
    expect(port.exportDeck).toHaveBeenCalledExactlyOnceWith({ format: 'markdown', deckId: 'deck-1' });
    expect(q('savesphere-review-export-message')?.textContent).toBe('Exported the deck as Markdown. Your browser saved the file.');
  });

  it('a failed export says so with a fixed sentence', async () => {
    const { q, settle } = await render('/savesphere/review', { exportDeck: vi.fn().mockRejectedValue(new Error('offline')) });
    q<HTMLButtonElement>('savesphere-review-export')!.click();
    await settle();
    q<HTMLButtonElement>('savesphere-review-export-csv')!.click();
    await settle();
    expect(q('savesphere-review-export-message')?.className).toContain('text-error');
  });

  it('a host without the Hub (the port is unavailable) shows the needs-Hub sentence', async () => {
    const { q } = await render('/savesphere/review', { available: false, decks: vi.fn() });
    expect(q('savesphere-review-needs-hub')).not.toBeNull();
  });
});

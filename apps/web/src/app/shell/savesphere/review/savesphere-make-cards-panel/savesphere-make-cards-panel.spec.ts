import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SAVESPHERE } from '../../../../core/savesphere/savesphere.token';
import { SaveSphereStore } from '../../../../core/savesphere/savesphere.store';
import { createFakeSaveSpherePort, treeNode } from '../../../../core/savesphere/testing/fake-savesphere-port';
import { REVIEW_ENVIRONMENT, SAVESPHERE_REVIEW_PORT } from '../review.token';
import { createFakeEnvironment, createFakeReviewPort, makePreview } from '../testing/review-fixtures';
import { SaveSphereMakeCardsPanel } from './savesphere-make-cards-panel';

const flush = async (fixture: { detectChanges(): void; whenStable(): Promise<void> }): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  }
};

async function render(overrides: Parameters<typeof createFakeReviewPort>[0] = {}) {
  TestBed.resetTestingModule();
  const port = createFakeReviewPort(overrides);
  const env = createFakeEnvironment();
  TestBed.configureTestingModule({
    providers: [provideRouter([]), { provide: SAVESPHERE_REVIEW_PORT, useValue: port }, { provide: REVIEW_ENVIRONMENT, useValue: env }, { provide: SAVESPHERE, useValue: createFakeSaveSpherePort({ collectionTree: vi.fn(async () => ({ collections: [treeNode('deck-1', [], { name: 'Networking' })] })) }) }],
  });
  const library = TestBed.inject(SaveSphereStore);
  await library.loadFacets();
  const fixture = TestBed.createComponent(SaveSphereMakeCardsPanel);
  fixture.componentRef.setInput('itemId', 'note-1');
  fixture.detectChanges();
  await flush(fixture);
  const root = fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement>(testId: string): T | null => root.querySelector<T>(`[data-testid="${testId}"]`);
  const click = async (testId: string): Promise<void> => {
    q(testId)!.click();
    await flush(fixture);
  };
  const pickDeck = async (): Promise<void> => {
    const select = q<HTMLSelectElement>('savesphere-make-cards-deck')!;
    select.value = 'deck-1';
    select.dispatchEvent(new Event('change'));
    await flush(fixture);
  };
  return { fixture, root, port, env, q, click, pickDeck, library };
}

afterEach(() => vi.useRealTimers());

describe('app-savesphere-make-cards-panel (the confirmation boundary)', () => {
  it('opens closed: nothing is read, previewed or made, and no control takes focus', async () => {
    const { q, port, root } = await render();
    expect(q('savesphere-make-cards-body')).toBeNull();
    expect(port.previewMake).not.toHaveBeenCalled();
    expect(port.confirmMake).not.toHaveBeenCalled();
    expect(root.contains(document.activeElement) && document.activeElement?.tagName === 'BUTTON').toBe(false);
  });

  it('Preview lists the cards and the skipped lines and writes nothing; Make cards is only then offered', async () => {
    const { q, click, pickDeck, port } = await render();
    await click('savesphere-make-cards-toggle');
    expect(q<HTMLButtonElement>('savesphere-make-cards-preview')!.disabled).toBe(true);
    await pickDeck();
    expect(q('savesphere-make-cards-confirm')).toBeNull();
    await click('savesphere-make-cards-preview');
    expect(port.previewMake).toHaveBeenCalledExactlyOnceWith({ noteId: 'note-1', deckId: 'deck-1' });
    expect(port.confirmMake).not.toHaveBeenCalled();
    const list = q('savesphere-make-cards-list')!.textContent!;
    expect(list).toContain('Front: What is DNS?');
    expect(list).toContain('Back: The Domain Name System');
    expect(q('savesphere-make-cards-skipped')?.textContent).toContain('A cloze deletion is not closed (1)');
    expect(q('savesphere-make-cards-expiry')?.textContent).toContain('valid for');
    expect(q('savesphere-make-cards-confirm')?.textContent).toContain('Make 2 cards');
  });

  it('Make cards sends the same note and deck with the preview token, reports the counts and offers Review now', async () => {
    const { q, click, pickDeck, port } = await render();
    await click('savesphere-make-cards-toggle');
    await pickDeck();
    await click('savesphere-make-cards-preview');
    await click('savesphere-make-cards-confirm');
    expect(port.confirmMake).toHaveBeenCalledExactlyOnceWith({ noteId: 'note-1', deckId: 'deck-1', confirmToken: 'make-token' });
    expect(q('savesphere-make-cards-result')?.textContent).toContain('Made 2 cards in 2 flashcard items. 1 line was skipped.');
    expect(q('savesphere-make-cards-review-now')?.getAttribute('href')).toBe('/savesphere/review/deck-1');
    expect(q('savesphere-make-cards-confirm')).toBeNull();
  });

  it('the preview expires after 60 seconds: Make cards is disabled, nothing is sent, and a new preview is offered', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const { q, click, pickDeck, port, env, fixture } = await render();
    await click('savesphere-make-cards-toggle');
    await pickDeck();
    await click('savesphere-make-cards-preview');
    expect(q<HTMLButtonElement>('savesphere-make-cards-confirm')!.disabled).toBe(false);
    env.advance(61_000);
    vi.advanceTimersByTime(61_000);
    await flush(fixture);
    expect(q<HTMLButtonElement>('savesphere-make-cards-confirm')!.disabled).toBe(true);
    expect(q('savesphere-make-cards-expiry')?.textContent).toContain('expired');
    q<HTMLButtonElement>('savesphere-make-cards-confirm')!.click();
    expect(port.confirmMake).not.toHaveBeenCalled();
    await click('savesphere-make-cards-preview-again');
    expect(port.previewMake).toHaveBeenCalledTimes(2);
  });

  it('a note that makes no card offers no Make button, and a refused confirmation shows a sentence and asks to preview again', async () => {
    const empty = await render({ previewMake: vi.fn(async () => makePreview({ cards: 0, items: 0 }, [])) });
    await empty.click('savesphere-make-cards-toggle');
    await empty.pickDeck();
    await empty.click('savesphere-make-cards-preview');
    expect(empty.q('savesphere-make-cards-confirm')).toBeNull();
    expect(empty.q('savesphere-make-cards-empty')).not.toBeNull();
    const refused = await render({ confirmMake: vi.fn(async () => { throw new Error('stale'); }) });
    await refused.click('savesphere-make-cards-toggle');
    await refused.pickDeck();
    await refused.click('savesphere-make-cards-preview');
    await refused.click('savesphere-make-cards-confirm');
    expect(refused.q('savesphere-make-cards-error')).not.toBeNull();
    expect(refused.q('savesphere-make-cards-confirm')).toBeNull();
    expect(refused.q('savesphere-make-cards-preview')?.textContent).toContain('Preview again');
  });

  it('opening with a token (Ctrl+K) shows the panel; a new deck is created only by its own button, with no card made', async () => {
    const { fixture, q, click, port, library } = await render();
    const create = vi.spyOn(library, 'createCollection').mockResolvedValue(null);
    fixture.componentRef.setInput('openToken', 'abc');
    await flush(fixture);
    expect(q('savesphere-make-cards-body')).not.toBeNull();
    const select = q<HTMLSelectElement>('savesphere-make-cards-deck')!;
    select.value = '__new__';
    select.dispatchEvent(new Event('change'));
    await flush(fixture);
    const name = q<HTMLInputElement>('savesphere-make-cards-new-name')!;
    name.value = 'Spanish';
    name.dispatchEvent(new Event('input'));
    expect(create).not.toHaveBeenCalled();
    await click('savesphere-make-cards-create-deck');
    expect(create).toHaveBeenCalledExactlyOnceWith('Spanish', null);
    expect(port.previewMake).not.toHaveBeenCalled();
    expect(port.confirmMake).not.toHaveBeenCalled();
  });
});

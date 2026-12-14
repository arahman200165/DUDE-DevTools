import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { REVIEW_ENVIRONMENT, SAVESPHERE_REVIEW_PORT } from '../review.token';
import { createFakeEnvironment, createFakeReviewPort } from '../testing/review-fixtures';
import { SaveSphereResetCardsPanel } from './savesphere-reset-cards-panel';

const flush = async (fixture: { detectChanges(): void; whenStable(): Promise<void> }): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  }
};

async function render() {
  TestBed.resetTestingModule();
  const port = createFakeReviewPort();
  TestBed.configureTestingModule({ providers: [{ provide: SAVESPHERE_REVIEW_PORT, useValue: port }, { provide: REVIEW_ENVIRONMENT, useValue: createFakeEnvironment() }] });
  const fixture = TestBed.createComponent(SaveSphereResetCardsPanel);
  fixture.componentRef.setInput('deckId', 'deck-1');
  fixture.componentRef.setInput('deckName', 'Networking');
  fixture.detectChanges();
  await flush(fixture);
  const root = fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement>(testId: string): T | null => root.querySelector<T>(`[data-testid="${testId}"]`);
  const click = async (testId: string): Promise<void> => {
    q(testId)!.click();
    await flush(fixture);
  };
  return { root, port, q, click };
}

describe('app-savesphere-reset-cards-panel (the confirmation boundary)', () => {
  it('opens with Preview only: nothing is previewed or reset and no button takes focus', async () => {
    const { q, port, root } = await render();
    expect(q('savesphere-reset-preview')).not.toBeNull();
    expect(q('savesphere-reset-confirm')).toBeNull();
    expect(port.previewReset).not.toHaveBeenCalled();
    expect(root.contains(document.activeElement) && document.activeElement?.tagName === 'BUTTON').toBe(false);
  });

  it('Preview shows the counts and changes nothing; Reset sends the preview token; Undo sends the revision', async () => {
    const { q, click, port } = await render();
    await click('savesphere-reset-preview');
    expect(port.previewReset).toHaveBeenCalledExactlyOnceWith({ deckId: 'deck-1' });
    expect(port.confirmReset).not.toHaveBeenCalled();
    expect(q('savesphere-reset-rows')?.textContent).toContain('31');
    expect(q('savesphere-reset-expiry')?.textContent).toContain('valid for');
    await click('savesphere-reset-confirm');
    expect(port.confirmReset).toHaveBeenCalledExactlyOnceWith({ deckId: 'deck-1', confirmToken: 'reset-token' });
    expect(q('savesphere-reset-result')?.textContent).toContain('7 cards are new again');
    await click('savesphere-reset-undo');
    expect(port.undoReset).toHaveBeenCalledExactlyOnceWith({ revisionId: 'rev-1' });
    expect(q('savesphere-reset-undone')?.textContent).toContain('Restored the schedule of 7 cards');
  });
});

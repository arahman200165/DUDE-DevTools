import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SAVESPHERE } from '../../../../core/savesphere/savesphere.token';
import { SAVESPHERE_DOC_TRANSPORT } from '../../../../core/savesphere/savesphere-doc.token';
import { UNAVAILABLE_SAVESPHERE_DOC_TRANSPORT } from '../../../../core/savesphere/savesphere-doc-transport';
import { SaveSphereSearchesStore } from '../searches.store';
import { SAVESPHERE_SEARCHES_PORT } from '../searches.token';
import { createFakeSearchesPort, fakeLibraryPort, freezePreview, savedSearch } from '../testing/searches-fixtures';
import { SaveSphereFreezePanel } from './savesphere-freeze-panel';

const flush = async (fixture: { detectChanges(): void; whenStable(): Promise<void> }): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  }
};

async function render(searches: Parameters<typeof createFakeSearchesPort>[0] = {}) {
  TestBed.resetTestingModule();
  const port = createFakeSearchesPort({ listSearches: vi.fn(async () => ({ savedSearches: [savedSearch('s1', { smartCollectionOf: 'c1' })] })), ...searches });
  TestBed.configureTestingModule({
    providers: [provideRouter([]), { provide: SAVESPHERE_SEARCHES_PORT, useValue: port }, { provide: SAVESPHERE, useValue: fakeLibraryPort() }, { provide: SAVESPHERE_DOC_TRANSPORT, useValue: UNAVAILABLE_SAVESPHERE_DOC_TRANSPORT }],
  });
  await TestBed.inject(SaveSphereSearchesStore).load();
  const fixture = TestBed.createComponent(SaveSphereFreezePanel);
  fixture.componentRef.setInput('collectionId', 'c1');
  fixture.detectChanges();
  await flush(fixture);
  const root = fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement>(testId: string): T | null => root.querySelector<T>(`[data-testid="${testId}"]`);
  const click = async (testId: string): Promise<void> => {
    q(testId)!.click();
    await flush(fixture);
  };
  return { fixture, root, port, q, click, store: TestBed.inject(SaveSphereSearchesStore) };
}

afterEach(() => vi.useRealTimers());

describe('app-savesphere-freeze-panel (the confirmation boundary)', () => {
  it('opens with Preview only: nothing is previewed or frozen by opening, and no button takes focus', async () => {
    const { q, port, root } = await render();
    expect(q('savesphere-freeze-preview')).not.toBeNull();
    expect(q('savesphere-freeze-confirm')).toBeNull();
    expect(port.previewFreeze).not.toHaveBeenCalled();
    expect(port.freeze).not.toHaveBeenCalled();
    expect(root.contains(document.activeElement) && document.activeElement?.tagName === 'BUTTON').toBe(false);
  });

  it('Preview changes nothing; Freeze is only then offered and sends the preview token for exactly this collection', async () => {
    const { q, click, port } = await render();
    await click('savesphere-freeze-preview');
    expect(port.previewFreeze).toHaveBeenCalledExactlyOnceWith('c1');
    expect(port.freeze).not.toHaveBeenCalled();
    expect(q('savesphere-freeze-rows')?.textContent).toContain('12');
    expect(q('savesphere-freeze-rows')?.textContent).toContain('Skipped (in the trash)');
    expect(q('savesphere-freeze-expiry')?.textContent).toContain('valid for');
    const confirm = q<HTMLButtonElement>('savesphere-freeze-confirm')!;
    expect(confirm.disabled).toBe(false);
    expect(confirm.textContent).toContain('Freeze 12 items');
    await click('savesphere-freeze-confirm');
    expect(port.freeze).toHaveBeenCalledExactlyOnceWith('c1', { confirmToken: 'freeze-token' });
    expect(q('savesphere-freeze-result')?.textContent).toContain('Frozen');
    expect(q('savesphere-freeze-confirm')).toBeNull();
  });

  it('Undo calls the undo route with the freeze revision and says the collection is smart again', async () => {
    const { q, click, port } = await render();
    await click('savesphere-freeze-preview');
    await click('savesphere-freeze-confirm');
    expect(port.undoFreeze).not.toHaveBeenCalled();
    await click('savesphere-freeze-undo');
    expect(port.undoFreeze).toHaveBeenCalledExactlyOnceWith('c1', { revisionId: 'rev-1' });
    expect(q('savesphere-freeze-undone')?.textContent).toContain('smart collection again');
    expect(q('savesphere-freeze-undo')).toBeNull();
  });

  it('the preview expires after 60 seconds: Freeze is disabled, the sentence says so, and nothing is sent', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const { q, click, port, fixture } = await render();
    await click('savesphere-freeze-preview');
    expect(q<HTMLButtonElement>('savesphere-freeze-confirm')!.disabled).toBe(false);
    vi.advanceTimersByTime(61_000);
    await flush(fixture);
    expect(q<HTMLButtonElement>('savesphere-freeze-confirm')!.disabled).toBe(true);
    expect(q('savesphere-freeze-expiry')?.textContent).toContain('expired');
    q<HTMLButtonElement>('savesphere-freeze-confirm')!.click();
    expect(port.freeze).not.toHaveBeenCalled();
    await click('savesphere-freeze-preview-again');
    expect(port.previewFreeze).toHaveBeenCalledTimes(2);
  });

  it('a preview with nothing to freeze offers no Freeze button, and a truncated one says only the first 5,000 are frozen', async () => {
    const empty = await render({ previewFreeze: vi.fn(async () => freezePreview({ members: 0, skippedTrashed: 0 })) });
    await empty.click('savesphere-freeze-preview');
    expect(empty.q('savesphere-freeze-confirm')).toBeNull();
    expect(empty.q('savesphere-freeze-empty')).not.toBeNull();
    const cut = await render({ previewFreeze: vi.fn(async () => freezePreview({ members: 5000, truncated: true })) });
    await cut.click('savesphere-freeze-preview');
    expect(cut.q('savesphere-freeze-rows')?.textContent).toContain('only the first 5,000 are frozen');
  });

  it('a refused confirmation shows the sentence, spends the token and asks to preview again', async () => {
    const { q, click, port } = await render({ freeze: vi.fn(async () => { throw new Error('boom'); }) });
    await click('savesphere-freeze-preview');
    await click('savesphere-freeze-confirm');
    expect(port.freeze).toHaveBeenCalledTimes(1);
    expect(q('savesphere-freeze-error')).not.toBeNull();
    expect(q('savesphere-freeze-confirm')).toBeNull();
    expect(q('savesphere-freeze-preview')?.textContent).toContain('Preview again');
  });
});

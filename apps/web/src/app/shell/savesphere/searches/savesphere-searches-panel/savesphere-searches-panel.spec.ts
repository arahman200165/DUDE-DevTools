import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { SAVESPHERE } from '../../../../core/savesphere/savesphere.token';
import { SAVESPHERE_DOC_TRANSPORT } from '../../../../core/savesphere/savesphere-doc.token';
import { UNAVAILABLE_SAVESPHERE_DOC_TRANSPORT } from '../../../../core/savesphere/savesphere-doc-transport';
import { SaveSphereSearchesStore } from '../searches.store';
import { SAVESPHERE_SEARCHES_PORT } from '../searches.token';
import { createFakeSearchesPort, fakeLibraryPort, savedSearch } from '../testing/searches-fixtures';
import { SaveSphereSearchesPanel } from './savesphere-searches-panel';

const flush = async (fixture: { detectChanges(): void; whenStable(): Promise<void> }): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  }
};

async function render(searches: Parameters<typeof createFakeSearchesPort>[0] = {}) {
  TestBed.resetTestingModule();
  const port = createFakeSearchesPort({
    listSearches: vi.fn(async () => ({ savedSearches: [savedSearch('a', { name: 'Weekly review', position: 0 }), savedSearch('s', { name: 'Reading list', position: 1, smartCollectionOf: 'c1' })] })),
    ...searches,
  });
  TestBed.configureTestingModule({
    providers: [provideRouter([]), { provide: SAVESPHERE_SEARCHES_PORT, useValue: port }, { provide: SAVESPHERE, useValue: fakeLibraryPort() }, { provide: SAVESPHERE_DOC_TRANSPORT, useValue: UNAVAILABLE_SAVESPHERE_DOC_TRANSPORT }],
  });
  const fixture = TestBed.createComponent(SaveSphereSearchesPanel);
  fixture.detectChanges();
  await flush(fixture);
  const root = fixture.nativeElement as HTMLElement;
  const click = async (element: Element | null): Promise<void> => {
    (element as HTMLElement).click();
    await flush(fixture);
  };
  const row = (id: string): HTMLElement => root.querySelector<HTMLElement>(`[data-search-id="${id}"]`)!;
  return { fixture, root, port, click, row, store: TestBed.inject(SaveSphereSearchesStore) };
}

describe('app-savesphere-searches-panel: the delete is two steps', () => {
  it('Delete only asks; nothing is deleted until the confirmation is pressed, and Keep it leaves the search', async () => {
    const { root, port, click, row } = await render();
    await click(row('a').querySelector('button[aria-label^="Manage"]'));
    await click(row('a').querySelector('[data-testid="savesphere-search-delete"]'));
    expect(root.querySelector('[data-testid="savesphere-search-delete-confirm"]')).not.toBeNull();
    expect(port.deleteSearch).not.toHaveBeenCalled();
    await click(Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Keep it') ?? null);
    expect(root.querySelector('[data-testid="savesphere-search-delete-confirm"]')).toBeNull();
    expect(port.deleteSearch).not.toHaveBeenCalled();
    await click(row('a').querySelector('[data-testid="savesphere-search-delete"]'));
    await click(root.querySelector('[data-testid="savesphere-search-delete-confirm-button"]'));
    expect(port.deleteSearch).toHaveBeenCalledExactlyOnceWith('a');
    expect(row('a')).toBeNull();
    expect(row('s')).not.toBeNull();
  });

  it('a smart collection is labelled Smart with its own icon and offers Freeze, never Delete', async () => {
    const { click, row } = await render();
    const smart = row('s');
    expect(smart.querySelector('[data-testid="savesphere-smart-label"]')?.textContent?.trim()).toBe('Smart');
    expect(smart.querySelector('[data-search-icon="smart"]')).not.toBeNull();
    expect(row('a').querySelector('[data-testid="savesphere-smart-label"]')).toBeNull();
    expect(row('a').querySelector('[data-search-icon="saved"]')).not.toBeNull();
    await click(smart.querySelector('button[aria-label^="Manage"]'));
    expect(smart.querySelector('[data-testid="savesphere-search-freeze"]')).not.toBeNull();
    expect(smart.querySelector('[data-testid="savesphere-search-delete"]')).toBeNull();
    expect(smart.querySelector('[data-testid="savesphere-search-make-smart"]')).toBeNull();
  });

  it('opening an entry opens it in the main column: a saved search as itself, a smart collection as its members', async () => {
    const { click, row, store } = await render();
    await click(row('a').querySelector('[data-testid="savesphere-search-open"]'));
    expect(store.target()).toEqual({ kind: 'saved', id: 'a' });
    await click(row('s').querySelector('[data-testid="savesphere-search-open"]'));
    expect(store.target()).toEqual({ kind: 'smart', collectionId: 'c1' });
  });

  it('an unreachable Hub is a visible error with Retry, not an empty list', async () => {
    const list = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ savedSearches: [savedSearch('a')] });
    const { root, click, row } = await render({ listSearches: list });
    expect(root.querySelector('[data-error-kind="unreachable"]')).not.toBeNull();
    await click(Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Retry') ?? null);
    expect(row('a')).not.toBeNull();
  });

  it('renders nothing where the host has no Hub', async () => {
    const { root } = await render({ available: false });
    expect(root.querySelector('[data-testid="savesphere-searches-panel"]')).toBeNull();
  });
});

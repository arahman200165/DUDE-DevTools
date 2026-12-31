import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { SAVESPHERE } from '../../../core/savesphere/savesphere.token';
import { createFakeSaveSpherePort, item, treeNode } from '../../../core/savesphere/testing/fake-savesphere-port';
import { SaveSphereDetail } from './savesphere-detail';

/** The page as a full page load of `/savesphere/a` sees it: a fresh store that no list page has filled. */
async function openByAddress(overrides: Parameters<typeof createFakeSaveSpherePort>[0]) {
  const port = createFakeSaveSpherePort({ getItem: vi.fn(async () => item('a', { collectionIds: ['n'] })), ...overrides });
  const params = convertToParamMap({ itemId: 'a' });
  const query = convertToParamMap({});
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: SAVESPHERE, useValue: port },
      { provide: ActivatedRoute, useValue: { paramMap: of(params), queryParamMap: of(query), snapshot: { paramMap: params, queryParamMap: query } } },
    ],
  });
  const fixture = TestBed.createComponent(SaveSphereDetail);
  for (let i = 0; i < 4; i++) {
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve));
  }
  fixture.detectChanges();
  const section = (fixture.nativeElement as HTMLElement).querySelector('[data-testid="savesphere-collections"]');
  return { port, section: () => section?.textContent ?? '', options: () => [...(section?.querySelectorAll('option') ?? [])].map((option) => option.textContent?.trim()) };
}

describe('SaveSphereDetail opened by its address', () => {
  it('loads the notebooks itself and offers them', async () => {
    const { section, options } = await openByAddress({ collectionTree: vi.fn(async () => ({ collections: [treeNode('n'), treeNode('other')] })) });
    expect(options()).toContain('OTHER');
    expect(section()).not.toContain('No notebooks yet');
  });

  it('claims neither "no notebooks" nor "trashed" while they are loading', async () => {
    const { section } = await openByAddress({ collectionTree: vi.fn(() => new Promise<never>(() => undefined)) });
    expect(section()).toContain('Loading collections');
    expect(section()).not.toContain('No notebooks yet');
    expect(section()).not.toContain('Trashed collection');
  });

  it('says they could not be loaded when only the collections fail', async () => {
    const { section } = await openByAddress({ collectionTree: vi.fn(async () => { throw new SaveSphereError('unreachable', 'The Hub could not be reached.'); }) });
    expect(section()).toContain('Collections could not be loaded.');
    expect(section()).not.toContain('No notebooks yet');
  });
});

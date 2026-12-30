import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import type { SaveSphereShareOverviewResponse } from '@dude-devtools/contracts/hub';
import { filingExposure } from './filing-warning-model';
import { SaveSphereFilingGuard } from './savesphere-filing-guard';
import { itemChips, notebookChips } from './share-marks-model';
import { SharingMarksStore } from './sharing-marks.store';
import { SAVESPHERE_SHARING } from './sharing.token';
import { fakeSharing } from './testing/fake-sharing';

const overview: SaveSphereShareOverviewResponse = {
  targets: [],
  notebooks: [{ notebookId: 'open', people: true, link: true, tasksOnly: false }, { notebookId: 'jobs', people: true, link: false, tasksOnly: true }],
  guestNotebooks: [],
  guestTags: [],
  activity: [],
};

describe('filing warnings', () => {
  it('names only what would newly show something', () => {
    const ids = (request: Parameters<typeof filingExposure>[1]) => filingExposure(overview, request).map((e) => e.notebookId);
    expect(ids({ notebookIds: ['open', 'jobs', 'private'], what: 'x' })).toEqual(['open', 'jobs']);
    expect(ids({ notebookIds: ['open', 'jobs'], itemTypes: ['note'], what: 'x' })).toEqual(['open']);
    expect(ids({ notebookIds: ['open', 'jobs'], itemTypes: ['task'], taskListsOnly: true, what: 'x' })).toEqual(['jobs']);
    expect(ids({ notebookIds: ['open'], itemTypes: ['journal'], what: 'x' })).toEqual([]);
  });

  it('asks before the change and answers what the owner chose; an unshared notebook asks nothing', async () => {
    const { gateway } = fakeSharing({ overview: async () => overview });
    TestBed.configureTestingModule({ providers: [{ provide: SAVESPHERE_SHARING, useValue: gateway }] });
    const guard = TestBed.inject(SaveSphereFilingGuard);
    expect(await guard.confirm({ notebookIds: ['private'], what: 'this item' })).toBe(true);
    for (const [button, answer] of [['filing-cancel', false], ['filing-continue', true]] as const) {
      const pending = guard.confirm({ notebookIds: ['open'], what: 'this item' });
      const dialog = await vi.waitFor(() => {
        TestBed.tick();
        const found = document.querySelector('[data-testid="filing-warning"]');
        expect(found?.textContent).toContain('this item will be visible to the people it is shared with and anyone with its public link');
        return found!;
      });
      dialog.querySelector<HTMLButtonElement>(`[data-testid="${button}"]`)!.click();
      expect(await pending).toBe(answer);
      expect(document.querySelector('[data-testid="filing-warning"]')).toBeNull();
    }
  });
});

describe('share marks', () => {
  it('says shared, linked and guest in words', () => {
    expect(itemChips({ itemId: 'a', people: true, link: true, via: ['notebook'], guestCreated: true, guestWritten: true }).map((c) => c.label)).toEqual(['Shared', 'Public link', 'Added by a guest', 'Guest writing']);
    expect(itemChips(undefined)).toEqual([]);
    expect(notebookChips(overview, 'jobs').map((c) => c.label)).toEqual(['Tasks shared']);
  });

  it('asks for the marks drawn in one turn together', async () => {
    const marks = vi.fn(async (ids: readonly string[]) => ({ items: ids.map((itemId) => ({ itemId, people: true, link: false, via: [], guestCreated: false, guestWritten: false })) }));
    TestBed.configureTestingModule({ providers: [{ provide: SAVESPHERE_SHARING, useValue: fakeSharing({ marks }).gateway }] });
    const store = TestBed.inject(SharingMarksStore);
    store.request('a');
    store.request('b');
    store.request('a');
    await vi.waitFor(() => expect(store.items().size).toBe(2));
    expect(marks).toHaveBeenCalledExactlyOnceWith(['a', 'b']);
  });
});

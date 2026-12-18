import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { HUB_ADMIN } from '../../../../core/hub/hub-admin.token';
import { SAVESPHERE } from '../../../../core/savesphere/savesphere.token';
import { SAVESPHERE_DOC_TRANSPORT } from '../../../../core/savesphere/savesphere-doc.token';
import { UNAVAILABLE_SAVESPHERE_DOC_TRANSPORT } from '../../../../core/savesphere/savesphere-doc-transport';
import { createFakeSaveSpherePort, treeNode } from '../../../../core/savesphere/testing/fake-savesphere-port';
import { fakeHubAdmin } from '../../../hub/fake-hub-admin.spec-helper';
import { SAVESPHERE_STRUCTURE } from '../../types/structure.token';
import { createFakeStructurePort } from '../../types/testing/structure-fixtures';
import { ID_A, THREAD_1, THREAD_2, aiSettings, answer, preview, thread, threadSummary } from './ask-fixtures';

export const byId = (el: HTMLElement, id: string): HTMLElement | null => el.querySelector(`[data-testid="${id}"]`);
export const allById = (el: HTMLElement, id: string): HTMLElement[] => Array.from(el.querySelectorAll(`[data-testid="${id}"]`));

/** The Hub admin port with the Copilot members (the Hub web adapter has them; the desktop adapter does not). */
export function copilotAdmin(over: Record<string, unknown> = {}) {
  return Object.assign(fakeHubAdmin(), {
    getAiSettings: vi.fn(async () => aiSettings()),
    previewCopilot: vi.fn(async () => preview()),
    askCopilot: vi.fn(async () => answer()),
    listCopilotThreads: vi.fn(async () => ({ threads: [threadSummary(THREAD_1, 'About tomatoes', 2), threadSummary(THREAD_2, 'Seeds', 1)] })),
    getCopilotThread: vi.fn(async (id: string) => thread(id)),
    deleteCopilotThread: vi.fn(async () => ({ deleted: 1 })),
    deleteAllCopilotThreads: vi.fn(async () => ({ deleted: 2 })),
    ...over,
  });
}

/** The providers every Ask spec needs: a Hub admin port, a SaveSphere port with a small collection tree, the structure port and the router. */
export function provideAsk(admin: unknown, options: { item?: string } = {}) {
  const library = createFakeSaveSpherePort({ collectionTree: vi.fn(async () => ({ collections: [treeNode(ID_A, [treeNode('0198f8a0-0000-7000-8000-0000000000bb', [], { parentId: ID_A, name: 'Seeds' })], { name: 'Garden' })] })) });
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: HUB_ADMIN, useValue: admin },
      { provide: SAVESPHERE, useValue: library },
      { provide: SAVESPHERE_STRUCTURE, useValue: createFakeStructurePort() },
      { provide: SAVESPHERE_DOC_TRANSPORT, useValue: UNAVAILABLE_SAVESPHERE_DOC_TRANSPORT },
      ...(options.item === undefined ? [] : [{ provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({ item: options.item }) } } }]),
    ],
  });
  return library;
}

import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import * as Y from 'yjs';
import type { HubRequest, HubResponse } from '@dude-devtools/api-client/transport';
import { CanvasStore, cardData } from '@dude-devtools/savesphere-canvas';
import { AnnotationLayer } from '@dude-devtools/savesphere-pdf/annotations';
import { PDF_RUNTIME_LOADER, type PdfRuntime } from '../core/savesphere/pdf/savesphere-pdf-runtime';
import { GUEST_BYTES, GUEST_TRANSPORT } from './guest-api';
import { GuestApp } from './guest-app';
import { GUEST_LAUNCH } from './guest-launch';
import { guestRoutes } from './guest.routes';

const SESSION = { guest: { displayName: 'Sam', email: 'sam@example.com' }, csrfToken: 'csrf-1', expiresAt: '2027-01-30T00:00:00.000Z' };
const ok = (body: unknown): HubResponse => ({ status: 200, headers: {}, body });
const notFound: HubResponse = { status: 404, headers: {}, body: { error: { code: 'not-found', message: 'Not found.' } } };
const item = (id: string, type: string, title: string, capabilities: string[] = []) => ok({
  item: { id, type, title, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z', capabilities, tags: [], notebooks: [], properties: [], links: [], backlinks: [] },
});
const state = (doc: Y.Doc): string => btoa(String.fromCharCode(...Y.encodeStateAsUpdate(doc)));

async function open(path: string, answers: Record<string, HubResponse>, providers: unknown[] = []) {
  const requests: HubRequest[] = [];
  const bytes: string[] = [];
  TestBed.configureTestingModule({
    providers: [
      provideRouter(guestRoutes, withComponentInputBinding()),
      { provide: GUEST_LAUNCH, useValue: {} },
      { provide: GUEST_BYTES, useValue: async (url: string) => (bytes.push(url), new Blob(['%PDF'])) },
      {
        provide: GUEST_TRANSPORT,
        useValue: {
          request: async (req: HubRequest): Promise<HubResponse> => {
            requests.push(req);
            const key = req.path.replace('/api/v1/guest', '');
            return key === '/session' ? ok(SESSION) : (answers[key] ?? notFound);
          },
        },
      },
      ...(providers as never[]),
    ],
  });
  const fixture = TestBed.createComponent(GuestApp);
  await TestBed.inject(Router).navigateByUrl(path);
  const element = fixture.nativeElement as HTMLElement;
  for (let i = 0; i < 8; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    fixture.detectChanges();
    await fixture.whenStable();
  }
  return { element, requests, bytes, fixture };
}

/** Records what the reader asks of the viewer; it draws no page. */
function fakeRuntime() {
  const listeners = new Map<string, (payload: never) => void>();
  const emit = (name: string, payload: unknown): void => listeners.get(name)?.(payload as never);
  const viewer = {
    scrollElement: document.createElement('div'),
    loaded: null as Uint8Array | null,
    on: (name: string, listener: (payload: never) => void) => (listeners.set(name, listener), () => listeners.delete(name)),
    getRenderedPages: () => [],
    getOutline: async () => [],
    setAnnotationMarkers: (markers: unknown) => emit('markerschange', { markers }),
    load: async (source: { bytes: Uint8Array }) => {
      viewer.loaded = source.bytes;
      emit('documentloaded', { numPages: 3 });
    },
    destroy: () => undefined,
  };
  const runtime = {
    createViewer: () => ({ viewer, dispose: () => undefined }),
    ThumbnailStrip: class { revealCurrent(): void {} destroy(): void {} },
  } as unknown as PdfRuntime;
  return { viewer, runtime };
}

describe('guest PDF reader', () => {
  const files = ok({ attachments: [{ id: 'file-2', name: 'guide.pdf', mediaType: 'application/pdf', size: 4, role: 'attachment', createdAt: '2026-12-01T00:00:00.000Z', annotationDocId: 'pdf:file-2' }] });

  function annotated(): string {
    const doc = new Y.Doc();
    new AnnotationLayer(doc, { newId: () => 'a1' }).addComment({ pageIndex: 0, target: { point: [10, 10] }, text: 'Check this', createdAt: 1 });
    return state(doc);
  }

  it('opens the attachment bytes with its annotation layer, read only', async () => {
    const { viewer, runtime } = fakeRuntime();
    const page = await open('/shared/items/note-1/pdf/file-2', {
      '/items/note-1': item('note-1', 'file', 'Guide', ['download']),
      '/items/note-1/attachments': files,
      '/items/note-1/document?docId=pdf%3Afile-2': ok({ docId: 'pdf:file-2', kind: 'pdf-annotations', stateBase64: annotated() }),
    }, [{ provide: PDF_RUNTIME_LOADER, useValue: async () => runtime }]);
    expect(page.bytes).toEqual(['/api/v1/guest/items/note-1/attachments/file-2?disposition=inline']);
    expect(viewer.loaded?.length).toBe(4);
    expect(page.element.querySelector('h1')?.textContent).toContain('guide.pdf');
    expect(page.element.textContent).toContain('of 3');
    const toggle = [...page.element.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Outline')!;
    toggle.click();
    page.fixture.detectChanges();
    [...page.element.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Notes')!.click();
    page.fixture.detectChanges();
    expect(page.element.querySelector('aside')?.textContent).toContain('Check this');
    expect(page.requests.every((request) => request.method === 'GET')).toBe(true);
  });

  it('refuses an attachment the guest is not told of', async () => {
    const page = await open('/shared/items/note-1/pdf/other', { '/items/note-1': item('note-1', 'file', 'Guide'), '/items/note-1/attachments': files },
      [{ provide: PDF_RUNTIME_LOADER, useValue: async () => fakeRuntime().runtime }]);
    expect(page.element.querySelector('[role="alert"]')?.textContent).toContain('not shared');
    expect(page.bytes).toEqual([]);
  });
});

describe('guest canvas reader', () => {
  const saved = { getContext: HTMLCanvasElement.prototype.getContext, rect: HTMLElement.prototype.getBoundingClientRect, path: (globalThis as { Path2D?: unknown }).Path2D };
  beforeAll(() => {
    // jsdom draws nothing: a context that accepts every call.
    const context: unknown = new Proxy({} as Record<string | symbol, unknown>, { get: (target, key) => (key in target ? target[key] : () => context), set: (target, key, value) => ((target[key] = value), true) });
    HTMLCanvasElement.prototype.getContext = (() => context) as never;
    HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, toJSON: () => null }) as DOMRect;
    (globalThis as { Path2D?: unknown }).Path2D = class { moveTo(): void {} lineTo(): void {} closePath(): void {} rect(): void {} ellipse(): void {} arc(): void {} quadraticCurveTo(): void {} bezierCurveTo(): void {} addPath(): void {} };
  });
  afterAll(() => {
    HTMLCanvasElement.prototype.getContext = saved.getContext;
    HTMLElement.prototype.getBoundingClientRect = saved.rect;
    (globalThis as { Path2D?: unknown }).Path2D = saved.path;
  });

  it('names a shared card by its live title and any other as a private item', async () => {
    const doc = new Y.Doc();
    const store = new CanvasStore(doc);
    store.add({ id: 'c1', kind: 'card', w: 280, h: 160, data: cardData('shared-1') });
    store.add({ id: 'c2', kind: 'card', w: 280, h: 160, transform: [1, 0, 0, 1, 320, 0], data: cardData('secret-1') });
    store.add({ id: 'c3', kind: 'card', w: 280, h: 160, transform: [1, 0, 0, 1, 0, 200], data: cardData('vault-1', true) });
    store.add({ id: 't1', kind: 'text', w: 200, h: 40, transform: [1, 0, 0, 1, 320, 200], text: 'Canvas words' });
    const page = await open('/shared/items/canvas-1/canvas', {
      '/items/canvas-1': item('canvas-1', 'canvas', 'Board'),
      '/items/canvas-1/attachments': ok({ attachments: [] }),
      '/items/canvas-1/document': ok({ docId: 'canvas:canvas-1', kind: 'canvas', stateBase64: state(doc) }),
      '/items/shared-1': item('shared-1', 'note', 'Packing list'),
    });
    const contents = page.element.querySelector('ul[aria-label="Canvas contents"]')!;
    expect([...contents.querySelectorAll('li')].map((li) => li.textContent?.trim())).toEqual(['Packing list', 'Private item', 'Private item', 'Canvas words']);
    expect(contents.querySelector('a')?.getAttribute('href')).toBe('/shared/items/shared-1');
    expect(page.element.querySelector('h1')?.textContent).toContain('Board');
    expect(page.element.querySelector('[role="application"]')).not.toBeNull();
    // A vault card is never looked up.
    expect(page.requests.map((request) => request.path)).not.toContain('/api/v1/guest/items/vault-1');
    expect(page.requests.every((request) => request.method === 'GET')).toBe(true);
  });
});

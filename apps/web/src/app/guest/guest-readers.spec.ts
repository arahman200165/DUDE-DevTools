import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import * as Y from 'yjs';
import type { HubRequest, HubResponse } from '@dude-devtools/api-client/transport';
import { createNoteDoc } from '@dude-devtools/savesphere-doc';
import { GUEST_BYTES, GUEST_TRANSPORT } from './guest-api';
import { GuestApp } from './guest-app';
import { segmentsOf, valueLabel } from './guest-labels';
import { GUEST_LAUNCH } from './guest-launch';
import { guestRoutes } from './guest.routes';

const SESSION = { guest: { displayName: 'Sam', email: 'sam@example.com' }, csrfToken: 'csrf-1', expiresAt: '2027-01-30T00:00:00.000Z' };
const SHA = 'a'.repeat(64);
const ok = (body: unknown): HubResponse => ({ status: 200, headers: {}, body });
const notFound: HubResponse = { status: 404, headers: {}, body: { error: { code: 'not-found', message: 'Not found.' } } };

/** A note with a link to a shared item, a link to a private one and one image. */
function noteState(extra = 'Hello'): string {
  const doc = createNoteDoc();
  const paragraph = new Y.XmlElement('paragraph');
  const link = (target: string): Y.XmlElement => {
    const node = new Y.XmlElement('wikilink');
    node.setAttribute('targetItemId', target);
    return node;
  };
  paragraph.insert(0, [new Y.XmlText(extra), link('shared-1'), link('private-1')]);
  const image = new Y.XmlElement('image');
  image.setAttribute('sha256', SHA);
  doc.getXmlFragment('content').insert(0, [paragraph, image]);
  return btoa(String.fromCharCode(...Y.encodeStateAsUpdate(doc)));
}

const item = (over: Record<string, unknown> = {}) => ({
  id: 'note-1', type: 'note', title: 'Plan', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z', capabilities: ['download', 'history', 'search'], tags: ['travel'], notebooks: [],
  properties: [{ propertyId: 'p1', name: 'Total', kind: 'formula', private: true, value: null }, { propertyId: 'p2', name: 'Owner', kind: 'relation', private: false, value: null, related: [{ private: true }] }],
  links: [{ kind: 'wikilink', target: { itemId: 'shared-1', title: 'Packing list' } }, { kind: 'wikilink', target: { private: true } }],
  backlinks: [], ...over,
});
const FILES = [
  { id: 'file-1', name: 'map.png', mediaType: 'image/png', size: 2000, role: 'attachment', createdAt: '2026-12-01T00:00:00.000Z', sha256: SHA, annotationDocId: null },
  { id: 'file-2', name: 'guide.pdf', mediaType: 'application/pdf', size: 3_000_000, role: 'attachment', createdAt: '2026-12-01T00:00:00.000Z', annotationDocId: null },
];

async function open(path: string, answers: Record<string, HubResponse>) {
  const requests: string[] = [];
  const bytes: string[] = [];
  TestBed.configureTestingModule({
    providers: [
      provideRouter(guestRoutes, withComponentInputBinding()),
      { provide: GUEST_LAUNCH, useValue: {} },
      { provide: GUEST_BYTES, useValue: async (url: string) => (bytes.push(url), new Blob(['x'])) },
      {
        provide: GUEST_TRANSPORT,
        useValue: {
          request: async (req: HubRequest): Promise<HubResponse> => {
            const key = req.path.replace('/api/v1/guest', '');
            requests.push(key);
            return key === '/session' ? ok(SESSION) : (answers[key] ?? notFound);
          },
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(GuestApp);
  await TestBed.inject(Router).navigateByUrl(path);
  const element = fixture.nativeElement as HTMLElement;
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      fixture.detectChanges();
      await fixture.whenStable();
    }
  };
  await settle();
  return { element, requests, bytes, settle };
}

const noteAnswers = (over: Record<string, unknown> = {}): Record<string, HubResponse> => ({
  '/items/note-1': ok({ item: item(over) }),
  '/items/note-1/attachments': ok({ attachments: FILES }),
  '/items/note-1/document': ok({ docId: 'note-1', kind: 'note-body', stateBase64: noteState() }),
});

describe('guest labels', () => {
  it('marks matched runs as text segments', () => {
    expect(segmentsOf('<b>map</b>', [{ start: 3, end: 6 }])).toEqual([{ text: '<b>', mark: false }, { text: 'map', mark: true }, { text: '</b>', mark: false }]);
  });

  it('keeps a date-only value as written', () => {
    expect(valueLabel('date', '2026-12-01')).toBe('2026-12-01');
    expect(valueLabel('checkbox', false)).toBe('No');
  });
});

describe('guest item page', () => {
  beforeAll(() => {
    // jsdom has no object URLs for its own blobs.
    URL.createObjectURL = () => 'blob:guest';
    URL.revokeObjectURL = () => undefined;
  });

  it('draws a note read only, naming only shared links, with images from the attachments route', async () => {
    const page = await open('/shared/items/note-1', noteAnswers());
    const body = page.element.querySelector<HTMLElement>('[aria-label="Note body"]')!;
    expect(body.getAttribute('contenteditable')).toBe('false');
    expect([...body.querySelectorAll('a[data-wikilink]')].map((a) => a.textContent)).toEqual(['Packing list', 'Private item']);
    expect(page.bytes).toEqual(['/api/v1/guest/items/note-1/attachments/file-1?disposition=inline']);
    expect(body.querySelector('figure img')?.getAttribute('src')).toBe('blob:guest');
    expect(page.element.querySelector('dl')?.textContent).toContain('Private item');
    expect(page.element.querySelector('h1')?.textContent).toContain('Plan');
  });

  it('offers export, download and history only where the share allows them', async () => {
    const allowed = await open('/shared/items/note-1', noteAnswers());
    expect(allowed.element.querySelector('a[href="/api/v1/guest/items/note-1/export"]')).not.toBeNull();
    expect(allowed.element.querySelector('a[href="/api/v1/guest/items/note-1/attachments/file-2?disposition=attachment"]')).not.toBeNull();
    expect(allowed.element.textContent).toContain('Version history');
    TestBed.resetTestingModule();
    const denied = await open('/shared/items/note-1', noteAnswers({ capabilities: [] }));
    expect(denied.element.querySelector('a[download]')).toBeNull();
    expect(denied.element.textContent).not.toContain('Version history');
    expect(denied.element.textContent).toContain('guide.pdf');
    expect(denied.element.querySelector('a[href="/shared/items/note-1/pdf/file-2"]')).not.toBeNull();
  });

  it('loads a version only when asked, and draws it read only', async () => {
    const page = await open('/shared/items/note-1', {
      ...noteAnswers(),
      '/items/note-1/history': ok({ versions: [{ versionId: 'v1', createdAt: '2026-12-01T10:00:00.000Z' }], nextCursor: null }),
      '/items/note-1/history/v1': ok({ versionId: 'v1', createdAt: '2026-12-01T10:00:00.000Z', stateBase64: noteState('Before') }),
    });
    expect(page.requests).not.toContain('/items/note-1/history');
    const button = (name: string) => [...page.element.querySelectorAll('button')].find((b) => b.textContent?.includes(name))!;
    button('Version history').click();
    await page.settle();
    page.element.querySelector<HTMLButtonElement>('[aria-label="Saved versions"] button')!.click();
    await page.settle();
    expect([...page.element.querySelectorAll('[aria-label="Note body"]')].at(-1)?.textContent).toContain('Before');
  });

  it('shows a bookmark address as a link only when it is a web address', async () => {
    const bookmark = (url: string) => noteAnswers({ type: 'bookmark', bookmark: { url, siteName: 'Example', description: null } });
    const web = await open('/shared/items/note-1', bookmark('https://example.com/a'));
    expect(web.element.querySelector('a[target="_blank"]')?.getAttribute('rel')).toBe('noopener noreferrer');
    TestBed.resetTestingModule();
    const script = await open('/shared/items/note-1', bookmark('javascript:alert(1)'));
    expect(script.element.querySelector('a[target="_blank"]')).toBeNull();
    expect(script.element.textContent).toContain('javascript:alert(1)');
  });

  it('sends a canvas to its own route and says so when an item is not shared', async () => {
    const canvas = await open('/shared/items/note-1', { '/items/note-1': ok({ item: item({ type: 'canvas' }) }), '/items/note-1/attachments': ok({ attachments: [] }) });
    expect(canvas.element.querySelector('a[href="/shared/items/note-1/canvas"]')).not.toBeNull();
    expect(canvas.requests).not.toContain('/items/note-1/document');
    TestBed.resetTestingModule();
    const gone = await open('/shared/items/note-1', {});
    expect(gone.element.textContent).toContain('not shared with you');
  });

  it('lists a share with links, search and export', async () => {
    const share = { shareId: 's1', kind: 'task-list', title: 'Chores', capabilities: ['search', 'download'], expiresAt: null };
    const page = await open('/shared/shares/s1', {
      '/shares/s1': ok({ share, notebooks: [] }),
      '/shares/s1/items': ok({ items: [{ id: 't1', type: 'task', title: 'Sweep', createdAt: share.shareId, updatedAt: '2026-12-02T00:00:00.000Z', capabilities: [], task: { status: 'todo', due: '2027-01-02', priority: 'high' } }], nextCursor: null }),
      '/search?q=swe&shareId=s1': ok({ results: [{ item: { id: 't1', type: 'task', title: 'Sweep', capabilities: [] }, titleRanges: [{ start: 0, end: 3 }], snippet: null }], nextCursor: null }),
    });
    expect(page.element.querySelector('a[href="/shared/items/t1?share=s1"]')).not.toBeNull();
    expect(page.element.querySelector('a[href="/api/v1/guest/shares/s1/export"]')).not.toBeNull();
    expect(page.element.textContent).toContain('To do · due 2027-01-02 · High priority');
    const box = page.element.querySelector<HTMLInputElement>('input[type="search"]')!;
    box.value = 'swe';
    page.element.querySelector('form')!.dispatchEvent(new Event('submit'));
    await page.settle();
    expect(page.element.querySelector('[aria-label="Search results"] mark')?.textContent).toBe('Swe');
  });
});

import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import type { HubRequest, HubResponse } from '@dude-devtools/api-client/transport';
import { GUEST_BYTES, GUEST_TRANSPORT } from '../guest-api';
import { GuestApp } from '../guest-app';
import { GUEST_LAUNCH, takeGuestLaunch, type GuestLaunch } from '../guest-launch';
import { guestRoutes } from '../guest.routes';

const TOKEN = 'a'.repeat(43);
const VISIT = { linkId: 'link-1', expiresAt: '2027-01-30T00:00:00.000Z', hideDownloads: false };
const ok = (body: unknown): HubResponse => ({ status: 200, headers: {}, body });
const fail = (status: number, code: string, message: string): HubResponse => ({ status, headers: {}, body: { error: { code, message } } });

const AT = '2026-12-01T00:00:00.000Z';
const listed = { id: 'item-1', type: 'bookmark', title: 'Reading', createdAt: AT, updatedAt: AT };
const detail = { ...listed, notebooks: [], links: [{ kind: 'wikilink', target: { private: true } }], backlinks: [], bookmark: { url: 'https://example.com/a', siteName: 'Example', description: null } };
const FILES = [
  { id: 'file-1', name: 'guide.pdf', mediaType: 'application/pdf', size: 10, role: 'attachment', createdAt: AT, annotationDocId: null, available: true },
  { id: 'file-2', name: 'scan.tiff', mediaType: 'image/tiff', role: 'attachment', createdAt: AT, annotationDocId: null, available: false },
];

const content = (kind = 'item'): Record<string, HubResponse> => ({
  'GET /links/link-1/visit': ok(VISIT),
  'GET /links/link-1/share': ok({ share: { kind, title: 'Reading' }, notebooks: [] }),
  'GET /links/link-1/items': ok({ items: [listed], nextCursor: null }),
  'GET /links/link-1/items/item-1': ok({ item: detail }),
  'GET /links/link-1/items/item-1/attachments': ok({ attachments: FILES }),
});

async function open(path: string, answers: Record<string, HubResponse>, launch: GuestLaunch = { publicPage: true }) {
  const requests: HubRequest[] = [];
  const map = new Map(Object.entries(answers));
  TestBed.configureTestingModule({
    providers: [
      provideRouter(guestRoutes, withComponentInputBinding()),
      { provide: GUEST_LAUNCH, useValue: launch },
      { provide: GUEST_BYTES, useValue: async () => new Blob(['x']) },
      {
        provide: GUEST_TRANSPORT,
        useValue: {
          request: async (req: HubRequest): Promise<HubResponse> => {
            requests.push(req);
            return map.get(`${req.method} ${req.path.replace('/api/v1/public', '')}`) ?? fail(404, 'not-found', 'This link is not available.');
          },
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(GuestApp);
  const router = TestBed.inject(Router);
  await router.navigateByUrl(path);
  const element = fixture.nativeElement as HTMLElement;
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 8; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      fixture.detectChanges();
      await fixture.whenStable();
    }
  };
  await settle();
  const sent = (): string[] => requests.map((req) => `${req.method} ${req.path.replace('/api/v1/public', '')}`);
  return { element, router, requests, sent, settle, answers: map };
}

describe('takeGuestLaunch on a public page', () => {
  const run = (hash: string, pathname = '/s/') => {
    const replaced: string[] = [];
    const launch = takeGuestLaunch({ pathname, search: '', hash }, { state: null, replaceState: (_s, _t, url) => void replaced.push(String(url)) });
    return { launch, replaced };
  };

  it('takes the token out of the address bar', () => {
    expect(run(`#${TOKEN}`)).toEqual({ launch: { publicPage: true, linkToken: TOKEN }, replaced: ['/s/'] });
    expect(run('#not-a-token', '/s')).toEqual({ launch: { publicPage: true }, replaced: ['/s'] });
    expect(run('', '/s/link-1')).toEqual({ launch: { publicPage: true }, replaced: [] });
    expect(run('', '/shared').launch).toEqual({});
  });
});

describe('the public link page', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('opens the link once, names it by id and shows the one item with no guest request', async () => {
    const page = await open('/s', { 'POST /open': ok({ status: 'open', visit: VISIT }), ...content() }, { publicPage: true, linkToken: TOKEN });

    expect(page.router.url).toBe('/s/link-1');
    expect(page.sent().filter((key) => key === 'POST /open')).toHaveLength(1);
    expect(page.sent()).not.toContain('GET /links/link-1/visit');
    expect(page.requests.every((req) => req.path.startsWith('/api/v1/public/'))).toBe(true);
    const text = page.element.textContent ?? '';
    expect(text).toContain('https://example.com/a');
    expect(text).toContain('Private item');
    expect(text).toContain('not shown while photo details are removed');
    expect(text).not.toContain('Sign in');
    expect(text).not.toContain('Export');
    expect(text).not.toContain('Version history');
    expect(page.element.querySelector('a[download="guide.pdf"]')?.getAttribute('href')).toBe('/api/v1/public/links/link-1/items/item-1/attachments/file-1?disposition=attachment');
    expect(page.element.querySelector('a[download="scan.tiff"]')).toBeNull();
  });

  it('picks the visit up again after a reload without opening it, and hides downloads when the link says so', async () => {
    const page = await open('/s/link-1/items/item-1', { ...content(), 'GET /links/link-1/visit': ok({ ...VISIT, hideDownloads: true }) });

    expect(page.sent()[0]).toBe('GET /links/link-1/visit');
    expect(page.sent()).not.toContain('POST /open');
    expect(page.element.textContent).toContain('guide.pdf');
    expect(page.element.querySelector('a[download]')).toBeNull();
    expect(page.element.querySelector('a[href="/s/link-1/items/item-1/pdf/file-1"]')).not.toBeNull();
  });

  it('lists a notebook link', async () => {
    const page = await open('/s/link-1', content('notebook'));

    expect(page.element.querySelector('a[href="/s/link-1/items/item-1"]')?.textContent).toContain('Reading');
  });

  it('asks for the password, says when it is wrong and opens with the right one', async () => {
    const page = await open('/s', { 'POST /open': ok({ status: 'password-required' }), ...content('notebook') }, { publicPage: true, linkToken: TOKEN });
    const input = page.element.querySelector<HTMLInputElement>('input[type="password"]')!;
    const submit = async (value: string, answer: HubResponse): Promise<void> => {
      page.answers.set('POST /open', answer);
      input.value = value;
      input.dispatchEvent(new Event('input'));
      page.element.querySelector('form')!.dispatchEvent(new Event('submit'));
      await page.settle();
    };

    await submit('wrong', fail(403, 'forbidden', 'The password is not correct.'));
    expect(page.element.textContent).toContain('The password is not correct.');

    await submit('right', ok({ status: 'open', visit: VISIT }));
    expect(page.requests.filter((req) => req.method === 'POST').at(-1)?.body).toEqual({ token: TOKEN, password: 'right' });
    expect(page.router.url).toBe('/s/link-1');
  });

  it.each([
    [fail(404, 'not-found', 'This link is not available.'), 'expired, been revoked or reached its view limit'],
    [fail(403, 'forbidden', 'Sharing is not turned on.'), 'turned sharing off or paused it'],
    [fail(423, 'locked', 'Too many failed attempts.'), 'Too many attempts'],
    [fail(429, 'rate-limited', 'Slow down.'), 'Too many attempts'],
  ])('says why a link cannot be opened (%#)', async (answer, sentence) => {
    const page = await open('/s', { 'POST /open': answer }, { publicPage: true, linkToken: TOKEN });

    expect(page.element.textContent).toContain(sentence);
  });

  it('says to open the link again when it has no token or the visit has ended', async () => {
    expect((await open('/s', {})).element.textContent).toContain('Open the link you were sent');
    TestBed.resetTestingModule();
    const ended = await open('/s/link-1', { 'GET /links/link-1/visit': fail(401, 'unauthorized', 'Open the link again.') });
    expect(ended.element.textContent).toContain('This visit has ended');
    expect(ended.element.querySelector('button')).toBeNull();
  });
});

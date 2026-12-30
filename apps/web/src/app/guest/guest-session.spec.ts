import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import type { HubRequest, HubResponse } from '@dude-devtools/api-client/transport';
import { GUEST_TRANSPORT, GuestCsrf } from './guest-api';
import { GuestApp } from './guest-app';
import { followSystemAppearance } from './guest-appearance';
import { GUEST_LAUNCH, takeGuestLaunch, type GuestLaunch } from './guest-launch';
import { GUEST_NAVIGATE, GuestSession, SESSION_ENDED_NOTICE } from './guest-session.service';
import { guestRoutes } from './guest.routes';

const AUTHORIZE = 'https://accounts.google.test/authorize?state=1';
const SESSION = { guest: { displayName: 'Sam', email: 'sam@example.com' }, csrfToken: 'csrf-1', expiresAt: '2027-01-30T00:00:00.000Z' };
const ok = (body: unknown): HubResponse => ({ status: 200, headers: {}, body });
const fail = (status: number, code: string, message: string): HubResponse => ({ status, headers: {}, body: { error: { code, message } } });
const SIGNED_OUT = fail(401, 'unauthorized', 'Authentication is required.');
const OFF = fail(403, 'forbidden', 'Sharing is not turned on.');

interface Harness {
  session: GuestSession;
  requests: HubRequest[];
  visited: string[];
  answers: Map<string, HubResponse>;
}

function setup(answers: Record<string, HubResponse>, launch: GuestLaunch = {}): Harness {
  const requests: HubRequest[] = [];
  const visited: string[] = [];
  const map = new Map(Object.entries(answers));
  TestBed.configureTestingModule({
    providers: [
      provideRouter(guestRoutes, withComponentInputBinding()),
      { provide: GUEST_LAUNCH, useValue: launch },
      { provide: GUEST_NAVIGATE, useValue: (url: string) => visited.push(url) },
      {
        provide: GUEST_TRANSPORT,
        useValue: {
          request: async (req: HubRequest): Promise<HubResponse> => {
            requests.push(req);
            const answer = map.get(`${req.method} ${req.path.replace('/api/v1/guest', '')}`);
            if (answer === undefined) throw new TypeError('offline');
            return answer;
          },
        },
      },
    ],
  });
  return { session: TestBed.inject(GuestSession), requests, visited, answers: map };
}

describe('takeGuestLaunch', () => {
  const run = (hash: string, search = '') => {
    const replaced: string[] = [];
    const launch = takeGuestLaunch({ pathname: '/shared', search, hash }, { state: null, replaceState: (_s, _t, url) => void replaced.push(String(url)) });
    return { launch, replaced };
  };

  it('takes the invite token out of the address bar', () => {
    expect(run('#invite=tok_1-2')).toEqual({ launch: { inviteToken: 'tok_1-2' }, replaced: ['/shared'] });
  });

  it('reads a known sign-in result, drops it and ignores an unknown one', () => {
    expect(run('', '?signIn=locked')).toEqual({ launch: { signInResult: 'locked' }, replaced: ['/shared'] });
    expect(run('', '?signIn=nonsense')).toEqual({ launch: {}, replaced: ['/shared'] });
  });

  it('leaves a plain address alone', () => {
    expect(run('')).toEqual({ launch: {}, replaced: [] });
  });
});

describe('GuestSession', () => {
  it('shows sign-in when there is no session, and goes to the provider with no credential', async () => {
    const h = setup({ 'GET /session': SIGNED_OUT, 'POST /sign-in/start': ok({ authorizationUrl: AUTHORIZE, expiresAt: 'x' }) });
    await h.session.start();
    expect(h.session.state()).toBe('signed-out');
    expect(h.session.notice()).toBeNull();
    await h.session.signIn();
    expect(h.visited).toEqual([AUTHORIZE]);
    expect(h.session.busy()).toBe(true);
    expect(h.requests.at(-1)?.headers).toBeUndefined();
  });

  it('redeems an invite with the token in the body, without asking for the session first', async () => {
    const h = setup({ 'POST /invite/start': ok({ authorizationUrl: AUTHORIZE, expiresAt: 'x' }) }, { inviteToken: 'tok' });
    await h.session.start();
    expect(h.session.state()).toBe('invite');
    expect(h.requests).toEqual([]);
    await h.session.redeemInvite();
    expect(h.requests[0]).toMatchObject({ method: 'POST', path: '/api/v1/guest/invite/start', body: { inviteToken: 'tok' } });
    expect(h.visited).toEqual([AUTHORIZE]);
  });

  it('tells why an invite is refused and can be put aside', async () => {
    const h = setup({ 'POST /invite/start': fail(403, 'forbidden', 'This invitation is not valid or has expired. Ask for a new one.'), 'GET /session': SIGNED_OUT }, { inviteToken: 'old' });
    await h.session.start();
    await h.session.redeemInvite();
    expect(h.session.notice()).toContain('not valid or has expired');
    expect(h.session.busy()).toBe(false);
    await h.session.dismissInvite();
    expect(h.session.state()).toBe('signed-out');
    await h.session.redeemInvite();
    expect(h.visited).toEqual([]);
  });

  it('refuses a sign-in address that is not https', async () => {
    const h = setup({ 'POST /sign-in/start': ok({ authorizationUrl: 'javascript:alert(1)', expiresAt: 'x' }) });
    await h.session.signIn();
    expect(h.visited).toEqual([]);
    expect(h.session.busy()).toBe(false);
  });

  it('carries the CSRF value on sign-out and forgets the guest', async () => {
    const h = setup({ 'GET /session': ok(SESSION), 'POST /sign-out': ok({ ok: true }) });
    await h.session.start();
    expect(h.session.state()).toBe('signed-in');
    expect(h.session.guest()?.email).toBe('sam@example.com');
    expect(TestBed.inject(GuestCsrf).token).toBe('csrf-1');
    await h.session.signOut();
    expect(h.session.state()).toBe('signed-out');
    expect(h.session.guest()).toBeNull();
    expect(TestBed.inject(GuestCsrf).token).toBeUndefined();
  });

  it('keeps the guest signed in when sign-out fails', async () => {
    const h = setup({ 'GET /session': ok(SESSION) });
    await h.session.start();
    await h.session.signOut();
    expect(h.session.state()).toBe('signed-in');
    expect(h.session.notice()).toContain('Sign-out did not work');
  });

  it('notices an expired session, from a page call or on looking at the tab again', async () => {
    const h = setup({ 'GET /session': ok(SESSION) });
    await h.session.start();
    h.answers.set('GET /session', SIGNED_OUT);
    await h.session.check();
    expect(h.session.state()).toBe('signed-out');
    expect(h.session.notice()).toBe(SESSION_ENDED_NOTICE);
  });

  it('turns a 403 into the sharing-off state', async () => {
    const h = setup({ 'GET /session': OFF });
    await h.session.start();
    expect(h.session.state()).toBe('sharing-off');
    expect(h.session.notice()).toBe('Sharing is not turned on.');
  });

  it('shows the sign-in result from the address', async () => {
    const h = setup({ 'GET /session': SIGNED_OUT }, { signInResult: 'retry' });
    await h.session.start();
    expect(h.session.notice()).toContain('the browser that started it');
  });

  it('offers a retry when the Hub cannot be reached, then recovers', async () => {
    const h = setup({});
    await h.session.start();
    expect(h.session.state()).toBe('error');
    expect(h.session.notice()).toContain('cannot be reached');
    h.answers.set('GET /session', ok(SESSION));
    await h.session.check();
    expect(h.session.state()).toBe('signed-in');
    expect(h.session.notice()).toBeNull();
  });
});

describe('GuestApp', () => {
  const settle = async (fixture: { whenStable(): Promise<unknown>; detectChanges(): void }) => {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  };

  it('offers Google sign-in by a named button, and announces notices', async () => {
    setup({ 'GET /session': SIGNED_OUT }, { signInResult: 'failed' });
    const fixture = TestBed.createComponent(GuestApp);
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('h1')?.textContent).toContain('Sign in');
    expect([...el.querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual(['Sign in with Google']);
    expect(el.querySelector('[role="status"]')?.textContent).toContain('Sign-in did not work');
  });

  it('lists what is shared and one share’s items, and drops them when the session ends', async () => {
    const h = setup({
      'GET /session': ok(SESSION),
      'GET /shares': ok({ shares: [{ shareId: 'share1', kind: 'notebook', title: 'Trip plans', capabilities: [], expiresAt: null }] }),
      'GET /shares/share1': ok({ share: { shareId: 'share1', kind: 'notebook', title: 'Trip plans', capabilities: [], expiresAt: null }, notebooks: [] }),
      'GET /shares/share1/items': ok({ items: [{ id: 'i1', type: 'note', title: 'Packing list', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-02T00:00:00Z', capabilities: [] }], nextCursor: null }),
    });
    const fixture = TestBed.createComponent(GuestApp);
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/shared');
    await settle(fixture);
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('header')?.textContent).toContain('sam@example.com');
    expect(el.querySelector('header a[href="/app"]')?.textContent).toContain('Developer tools');
    expect(el.querySelector('main li a')?.getAttribute('href')).toBe('/shared/shares/share1');
    expect(el.textContent).toContain('Trip plans');

    await router.navigateByUrl('/shared/shares/share1');
    await settle(fixture);
    await settle(fixture);
    expect(el.textContent).toContain('Packing list');

    h.answers.set('GET /session', SIGNED_OUT);
    await h.session.check();
    await settle(fixture);
    expect(el.textContent).not.toContain('Packing list');
    expect(el.textContent).toContain(SESSION_ENDED_NOTICE);
  });
});

describe('followSystemAppearance', () => {
  it('sets the theme attributes from the system preferences only', () => {
    const doc = document.implementation.createHTMLDocument();
    const matching = new Set(['(prefers-color-scheme: light)']);
    followSystemAppearance({ document: doc, matchMedia: (query: string) => ({ matches: matching.has(query) }) as MediaQueryList });
    expect(doc.documentElement.getAttribute('data-theme')).toBe('light');
    expect(doc.documentElement.hasAttribute('data-contrast')).toBe(false);
  });
});

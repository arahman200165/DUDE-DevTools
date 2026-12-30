import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, InjectionToken, inject, signal } from '@angular/core';
import { HubApiError } from '@dude-devtools/api-client/errors';
import type { HubGuestSignInResult } from '@dude-devtools/contracts/hub/guest-paths';
import type { SaveSphereGuestSelf } from '@dude-devtools/contracts/hub/savesphere-guest-view.schema';
import { GuestApi, GuestCsrf, GuestOfflineError } from './guest-api';
import { GUEST_LAUNCH, takeGuestLaunch, type GuestLaunch } from './guest-launch';

/** Leaves the page for the provider's sign-in. A seam for specs. */
export const GUEST_NAVIGATE = new InjectionToken<(url: string) => void>('dude.guest.navigate', {
  providedIn: 'root',
  factory: () => {
    const document = inject(DOCUMENT);
    return (url: string) => document.defaultView?.location.assign(url);
  },
});

export type GuestState = 'loading' | 'invite' | 'signed-out' | 'signed-in' | 'sharing-off' | 'error';

const SIGN_IN_NOTICES: Readonly<Record<HubGuestSignInResult, string>> = {
  failed: 'Sign-in did not work. Use the Google account that was invited, or ask for a new invitation.',
  unavailable: 'Sign-in is not available right now. Try again later.',
  locked: 'Too many attempts. Wait a few minutes, then try again.',
  retry: 'Sign-in has to finish in the browser that started it. Start again here.',
};
export const SESSION_ENDED_NOTICE = 'Your session has ended. Sign in again.';

/** What to tell the guest about a failed call that does not change who they are. */
export function guestErrorMessage(error: unknown): string {
  if (error instanceof GuestOfflineError) return error.message;
  if (error instanceof HubApiError) {
    if (error.status === 404) return 'This is not shared with you, or is no longer shared.';
    if (error.status === 423 || error.status === 429) return 'Too many requests. Wait a moment, then try again.';
    if (error.status < 500 || error.code === 'oidc-unavailable') return error.message;
  }
  return 'Something went wrong on the Hub. Try again.';
}

/**
 * Who the visitor of `/shared` is (32-SS6, Milestone 1063, PD-269): invite redemption, returning sign-in, sign-out, session expiry and the sharing-off state. Nothing here is persisted; the session
 * is the Hub's `HttpOnly` cookie, which this code never sees. A page that gets 401 or 403 back reports it through `failed`, and the shell then drops every page with what it held.
 */
@Injectable({ providedIn: 'root' })
export class GuestSession {
  private readonly api = inject(GuestApi);
  private readonly csrf = inject(GuestCsrf);
  private readonly navigate = inject(GUEST_NAVIGATE);
  private readonly document = inject(DOCUMENT);
  private inviteToken: string | undefined;
  private launch: GuestLaunch = inject(GUEST_LAUNCH);

  private readonly stateSignal = signal<GuestState>('loading');
  private readonly guestSignal = signal<SaveSphereGuestSelf | null>(null);
  private readonly noticeSignal = signal<string | null>(null);
  private readonly busySignal = signal(false);
  readonly state = this.stateSignal.asReadonly();
  readonly guest = this.guestSignal.asReadonly();
  /** A sentence about the last thing that happened, announced by the shell. */
  readonly notice = this.noticeSignal.asReadonly();
  readonly busy = this.busySignal.asReadonly();

  constructor() {
    const view = this.document.defaultView;
    if (view === null) return;
    // An invite link opened in a tab already on this page changes only the fragment: no reload.
    const onHash = (): void => {
      const next = takeGuestLaunch(view.location, view.history);
      if (next.inviteToken !== undefined) this.offerInvite(next.inviteToken);
    };
    // Back from the provider's page out of the back/forward cache: the buttons must work again.
    const onShow = (event: PageTransitionEvent): void => {
      if (event.persisted) this.busySignal.set(false);
    };
    // A session ended elsewhere (revoked, paused, expired) shows when the tab is looked at again.
    const onVisible = (): void => {
      if (this.document.visibilityState === 'visible' && this.stateSignal() === 'signed-in') void this.check();
    };
    view.addEventListener('hashchange', onHash);
    view.addEventListener('pageshow', onShow);
    this.document.addEventListener('visibilitychange', onVisible);
    inject(DestroyRef).onDestroy(() => {
      view.removeEventListener('hashchange', onHash);
      view.removeEventListener('pageshow', onShow);
      this.document.removeEventListener('visibilitychange', onVisible);
    });
  }

  /** First load: an invite in the address comes first; otherwise ask the Hub whether this browser is signed in. */
  async start(): Promise<void> {
    const { inviteToken, signInResult } = this.launch;
    this.launch = {};
    if (inviteToken !== undefined) return this.offerInvite(inviteToken);
    if (signInResult !== undefined) this.noticeSignal.set(SIGN_IN_NOTICES[signInResult]);
    await this.check();
  }

  /** Asks again who is signed in (first load, and "Try again"). */
  async check(): Promise<void> {
    // "Try again": what was said about the failure no longer holds.
    if (this.stateSignal() === 'error' || this.stateSignal() === 'sharing-off') {
      this.noticeSignal.set(null);
      this.stateSignal.set('loading');
    }
    try {
      const session = await this.api.session();
      this.guestSignal.set(session.guest);
      // A refused sign-in found beside a live session is still told; a later check of the same session clears it.
      if (this.stateSignal() === 'signed-in') this.noticeSignal.set(null);
      this.stateSignal.set('signed-in');
    } catch (error) {
      if (error instanceof HubApiError && error.status === 401) return this.end(this.stateSignal() === 'signed-in' ? SESSION_ENDED_NOTICE : this.noticeSignal());
      if (error instanceof HubApiError && error.status === 403) return this.off(error.message);
      // A page already open stays: being offline must not drop what it holds (a note's unsent changes, Milestone 1071).
      if (this.stateSignal() === 'signed-in') return this.noticeSignal.set(guestErrorMessage(error));
      this.noticeSignal.set(guestErrorMessage(error));
      this.stateSignal.set('error');
    }
  }

  redeemInvite(): Promise<void> {
    const token = this.inviteToken;
    return token === undefined ? Promise.resolve() : this.leaveFor(() => this.api.inviteStart(token));
  }

  signIn(): Promise<void> {
    return this.leaveFor(() => this.api.signInStart());
  }

  /** Forgets the invite and shows whatever this browser may already see. */
  async dismissInvite(): Promise<void> {
    this.inviteToken = undefined;
    this.noticeSignal.set(null);
    this.stateSignal.set('loading');
    await this.check();
  }

  async signOut(): Promise<void> {
    this.busySignal.set(true);
    try {
      await this.api.signOut();
      this.end('You are signed out.');
    } catch (error) {
      if (error instanceof HubApiError && error.status === 401) this.end('You are signed out.');
      else this.noticeSignal.set(`Sign-out did not work. ${guestErrorMessage(error)}`);
    } finally {
      this.busySignal.set(false);
    }
  }

  /** A page's call failed. Returns the sentence to show in the page, or null when the failure changed the whole app's state. */
  failed(error: unknown): string | null {
    if (error instanceof HubApiError && error.status === 401) {
      this.end(SESSION_ENDED_NOTICE);
      return null;
    }
    if (error instanceof HubApiError && error.status === 403) {
      this.off(error.message);
      return null;
    }
    return guestErrorMessage(error);
  }

  private offerInvite(token: string): void {
    this.inviteToken = token;
    this.noticeSignal.set(null);
    this.busySignal.set(false);
    this.stateSignal.set('invite');
  }

  private async leaveFor(start: () => Promise<{ authorizationUrl: string }>): Promise<void> {
    if (this.busySignal()) return;
    this.busySignal.set(true);
    this.noticeSignal.set(null);
    try {
      const { authorizationUrl } = await start();
      if (new URL(authorizationUrl).protocol !== 'https:') throw new Error('Refusing a sign-in address that is not https.');
      this.navigate(authorizationUrl);
      // Stays busy: the page is being left.
    } catch (error) {
      this.busySignal.set(false);
      // 403 is either sharing off or a dead invite; the Hub's sentence says which.
      this.noticeSignal.set(guestErrorMessage(error));
    }
  }

  private end(notice: string | null): void {
    this.csrf.token = undefined;
    this.guestSignal.set(null);
    this.noticeSignal.set(notice);
    this.stateSignal.set('signed-out');
  }

  private off(message: string): void {
    this.noticeSignal.set(message);
    this.stateSignal.set('sharing-off');
  }
}

import { InjectionToken } from '@angular/core';
import { HUB_GUEST_INVITE_FRAGMENT, HUB_GUEST_SIGN_IN_QUERY, HUB_GUEST_SIGN_IN_RESULTS, type HubGuestSignInResult } from '@dude-devtools/contracts/hub/guest-paths';

/** What the address the guest arrived at carried. Held in memory only. */
export interface GuestLaunch {
  /** The one-time token of an invite link (`/shared#invite=<token>`). */
  readonly inviteToken?: string;
  /** How a Google sign-in was refused (`/shared?signIn=…`). */
  readonly signInResult?: HubGuestSignInResult;
}

export const GUEST_LAUNCH = new InjectionToken<GuestLaunch>('dude.guest.launch', { providedIn: 'root', factory: () => ({}) });

/** Reads what the address carries and removes it from the address bar (and so from this history entry) at once. */
export function takeGuestLaunch(location: Pick<Location, 'pathname' | 'search' | 'hash'>, history: Pick<History, 'replaceState' | 'state'>): GuestLaunch {
  const fragment = new URLSearchParams(location.hash.replace(/^#/, ''));
  const query = new URLSearchParams(location.search);
  const inviteToken = fragment.get(HUB_GUEST_INVITE_FRAGMENT) || undefined;
  const result = query.get(HUB_GUEST_SIGN_IN_QUERY);
  const signInResult = HUB_GUEST_SIGN_IN_RESULTS.find((known) => known === result);
  if (fragment.has(HUB_GUEST_INVITE_FRAGMENT) || result !== null) {
    query.delete(HUB_GUEST_SIGN_IN_QUERY);
    const rest = query.toString();
    history.replaceState(history.state, '', `${location.pathname}${rest === '' ? '' : `?${rest}`}`);
  }
  return { ...(inviteToken === undefined ? {} : { inviteToken }), ...(signInResult === undefined ? {} : { signInResult }) };
}

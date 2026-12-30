import { HubApiError } from '@dude-devtools/api-client';
import { MobileHubError } from '../../hub/types';
import { PHONE_OWNER_MESSAGES, PhoneOwnerError } from '../owner/phone-owner';

export const SHARING_MESSAGES = {
  stepUp: 'Confirm your password to continue.',
  offline: 'Your Hub could not be reached. If you were changing something, check it before trying again.',
  google: 'Set up Google sign-in on your Hub before inviting guests.',
  stale: 'This share changed somewhere else. It was reloaded; apply your change again.',
  limit: 'A sharing limit was reached (guests, shares, links or included items). Remove one first.',
  notFound: 'That no longer exists.',
  conflict: 'That cannot be done now.',
  invalid: 'Your Hub did not accept that.',
  rate: 'Too many requests. Wait a moment and try again.',
  forbidden: 'That is not allowed.',
  failed: 'The Hub request failed.',
} as const;

export interface SharingFailure {
  /** A fixed sentence: nothing from the Hub's answer and nothing from a value. */
  readonly message: string;
  /** A password entry (not a biometric) would let the action through. */
  readonly passwordNeeded: boolean;
  readonly stale: boolean;
}

const plain = (message: string, extra?: Partial<SharingFailure>): SharingFailure => ({ message, passwordNeeded: false, stale: false, ...extra });

/** The Hub wants the password again before it does this. */
export const needsStepUp = (error: unknown): boolean => error instanceof HubApiError && error.code === 'step-up-required';

export function describeSharingError(error: unknown): SharingFailure {
  // No usable token: a biometric was cancelled or nothing is stored. The password is the way in, unless the phone is not connected at all.
  if (error instanceof PhoneOwnerError) return plain(error.message, { passwordNeeded: error.message !== PHONE_OWNER_MESSAGES.notConnected });
  if (error instanceof HubApiError) {
    if (error.code === 'step-up-required') return plain(SHARING_MESSAGES.stepUp, { passwordNeeded: true });
    if (error.code === 'oidc-unavailable') return plain(SHARING_MESSAGES.google);
    if (error.reason === 'stale-revision') return plain(SHARING_MESSAGES.stale, { stale: true });
    if (error.reason === 'limit-exceeded') return plain(SHARING_MESSAGES.limit);
    if (error.status === 401) return plain(PHONE_OWNER_MESSAGES.again, { passwordNeeded: true });
    if (error.status === 403) return plain(SHARING_MESSAGES.forbidden);
    if (error.status === 404) return plain(SHARING_MESSAGES.notFound);
    if (error.status === 409) return plain(SHARING_MESSAGES.conflict);
    if (error.status === 400) return plain(SHARING_MESSAGES.invalid);
    if (error.status === 429) return plain(SHARING_MESSAGES.rate);
    return plain(SHARING_MESSAGES.failed);
  }
  if (error instanceof MobileHubError) return plain(error.message);
  return plain(SHARING_MESSAGES.offline);
}

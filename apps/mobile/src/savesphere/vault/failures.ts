import { HubApiError } from '@dude-devtools/api-client';
import { MobileHubError } from '../../hub/types';
import type { VaultFailureKind } from './model';

/**
 * Turns a Hub or transport failure into a closed kind and a FIXED sentence (Milestone 884). The Hub's own message is never shown or kept (a refusal carries no value, but a
 * fixed sentence cannot leak one), and a wrong password never says whether an account exists: every refusal of the password reads the same.
 */
export interface VaultFailure { readonly kind: VaultFailureKind; readonly message: string }

const MESSAGES: Readonly<Record<VaultFailureKind, string>> = {
  'wrong-password': 'That password was not accepted. Check it and try again.',
  'locked-out': 'Too many wrong passwords. The Hub is not accepting passwords right now; wait a few minutes before trying again.',
  'device-rejected': 'Your Hub did not accept this phone. Review the connection in Settings, Environment & Hub.',
  expired: 'The vault session ended, so the vault was locked. Unlock it again to continue.',
  'vault-locked': 'The vault was locked on your Hub. Unlock it again to continue.',
  'no-vault': 'There is no vault on your Hub yet. Create it from DUDE-DevTools on your desktop or in the browser; a phone cannot create one.',
  'recovery-required': 'The vault needs its recovery key on the Hub. Open it from DUDE-DevTools on your desktop first.',
  'hub-unavailable': 'This Hub does not offer the vault to phones.',
  'not-found': 'That vault item no longer exists.',
  invalid: 'The Hub refused those values. Check the lengths and try again.',
  'not-connected': 'Connect this phone to your Hub first (Settings, Environment & Hub).',
  offline: 'Could not reach your Hub. The vault works only while the Hub is reachable.',
  refused: 'The Hub could not complete that. Try again.',
  busy: 'The vault is busy. Try again in a moment.',
  'not-unlocked': 'The vault is locked. Unlock it first.',
  'step-up': 'Deleting a file needs a password entered in the last 5 minutes. Lock the vault, unlock it again, then delete.',
  file: 'The file could not be read or saved.',
};

export const failureMessage = (kind: VaultFailureKind): string => MESSAGES[kind];
const failure = (kind: VaultFailureKind): VaultFailure => ({ kind, message: MESSAGES[kind] });

/** `mint`: `POST /vault/token` (a 403 is the wrong password, a 401 the device itself). `call`: any vault call with the token (a 401 or 403 means the token is gone). */
export function classifyFailure(error: unknown, context: 'mint' | 'call'): VaultFailure {
  if (error instanceof HubApiError) {
    // A 403 that only asks for a newer password: the token is still good, so the vault stays open.
    if (context === 'call' && error.reason === 'step-up-required') return failure('step-up');
    if (error.status === 423) return failure('locked-out');
    if (context === 'mint') {
      if (error.status === 403) return failure('wrong-password');
      if (error.status === 401) return failure('device-rejected');
      if (error.status === 400) return failure('wrong-password');
      if (error.status === 404) return failure('hub-unavailable');
    } else if (error.status === 401 || error.status === 403) return failure('expired');
    if (error.status === 409) {
      if (error.reason === 'vault-locked') return failure('vault-locked');
      if (error.reason === 'recovery-required') return failure('recovery-required');
      if (error.reason === 'unavailable') return failure('hub-unavailable');
      return failure('refused');
    }
    if (error.status === 404) return failure(error.reason === 'no-vault' ? 'no-vault' : 'not-found');
    if (error.status === 400) return failure('invalid');
    return failure('refused');
  }
  if (error instanceof MobileHubError) {
    if (error.code === 'not-enrolled') return failure('not-connected');
    return failure('device-rejected');
  }
  // Anything else is the transport: no route to the Hub, a timeout, a malformed answer.
  return failure('offline');
}

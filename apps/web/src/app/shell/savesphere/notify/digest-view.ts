import type { DigestFailureCode, DigestProvider, DigestSendProvider, SaveSphereDigestAccount, SaveSphereDigestState } from '@dude-devtools/contracts/hub';

/**
 * The pure model of the email digest section (32-SS5, Milestone 1041; PD-260). No signal, no port and no clock (the Hub reports the zone and the times), so every sentence is testable without a component.
 * Every sentence is FIXED text chosen by a closed code: nothing the Hub, Google or Microsoft wrote is ever shown, and an address is never invented (the Hub keeps only a masked hint).
 */

export const DIGEST_NEEDS_HUB = 'The email digest needs your Hub: open DUDE-DevTools from your Hub in a browser.';
export const DIGEST_ABOUT = 'Once a day or once a week your Hub emails you a short digest from your own Gmail or Microsoft 365 account, to that same account. It holds four counts and one link to your Hub; no titles and no text.';
/** The explicit consent text, shown before the sign-in at the provider is started. Must not change without a decision. */
export const DIGEST_CONSENT_TEXT = 'DUDE-DevTools will be able to send email from your account. This digest goes only to yourself and includes no titles or text. The same permission sends share invites only if you also allow invite email.';
export const DIGEST_NO_HUB_URL_NOTE = 'Set up your Hub address first: the digest needs one link to your Hub.';
export const DIGEST_IMAP_NOTE = 'IMAP connections cannot send email';
export const DIGEST_PREVIEW_LABEL = 'Example with sample numbers';
export const DIGEST_NO_ACCOUNTS = 'No mailbox is connected yet. Connect Gmail or Microsoft 365 in Settings > SaveSphere, then come back here to allow sending.';
export const DIGEST_NEVER_SENT = 'Nothing has been sent yet.';
export const DIGEST_NOT_SCHEDULED = 'No send is scheduled.';

export const PROVIDER_NAMES: Readonly<Record<DigestProvider, string>> = { gmail: 'Gmail', microsoft: 'Microsoft 365', imap: 'IMAP' };

/** One fixed sentence per closed failure code (a spec holds this table equal to the contract's `DIGEST_FAILURE_CODES`; the first group are set-up problems, the second the provider's answers). */
export const DIGEST_FAILURE_WORDS: Readonly<Record<DigestFailureCode, string>> = {
  'no-hub-url': 'This Hub has no public address, so the digest has no link to give.',
  'no-account': 'Choose the account the digest is sent from.',
  'account-missing': 'The chosen account is no longer connected. Choose another account.',
  'imap-cannot-send': 'IMAP connections cannot send email; use Gmail or Microsoft 365.',
  'send-scope-missing': 'DUDE-DevTools is not allowed to send from this account yet.',
  'account-mismatch': 'The account that approved is not the account connected here. Sign in with the connected account and try again.',
  'reauthorize-needed': 'The provider no longer accepts the saved sign-in. Allow sending again to renew it.',
  'client-missing': 'The Hub has no sign-in client set up for this provider. Check the Hub setup.',
  'secret-unreadable': 'The Hub could not read its stored sign-in for this account. Connect the account again.',
  'rate-limited': 'The provider asked the Hub to slow down. The digest will try again at the next scheduled time.',
  unavailable: 'The provider could not be reached from the Hub. The digest will try again at the next scheduled time.',
  timeout: 'The provider did not answer in time. The digest will try again at the next scheduled time.',
  rejected: 'The provider refused the message. Check that the account is allowed to send mail.',
  internal: 'The Hub could not send the digest because of an internal problem.',
  'too-many-failures': 'The digest stopped after repeated failures. Save the schedule again or send a test to turn it back on.',
};

const isFailureCode = (code: string | null | undefined): code is DigestFailureCode => code != null && Object.hasOwn(DIGEST_FAILURE_WORDS, code);

/** The sentence for a closed failure code; an unknown or missing one gets a generic line, never the raw word. */
export function failureWords(code: string | null | undefined): string {
  return isFailureCode(code) ? DIGEST_FAILURE_WORDS[code] : 'The digest could not be sent.';
}

/** Fixed words for a failed call, by the closed error code the port keeps (the Hub's own text is never shown). */
export function digestErrorWords(code: string): string {
  if (isFailureCode(code)) return DIGEST_FAILURE_WORDS[code];
  switch (code) {
    case 'no-send-account': return 'Choose an account that is allowed to send first: allow sending on a Gmail or Microsoft 365 account, then choose it.';
    case 'step-up-required': return 'Your password was not confirmed, so nothing was done.';
    case 'forbidden': return 'The password was not accepted, so nothing was done.';
    case 'network': return 'The Hub could not be reached. Check that it is running.';
    case 'unauthorized': return 'Your owner session ended. Sign in again.';
    case 'rate-limited': case 'locked': return 'Too many attempts. Wait a moment and try again.';
    case 'not-found': return 'That account no longer exists. The list was refreshed.';
    case 'bad-request': case 'invalid': case 'invalid-request': return 'The Hub refused those details. Check them and try again.';
    case 'unavailable': return 'The Hub cannot do that right now.';
    default: return 'The Hub could not do that. Try again.';
  }
}

/** Formats an instant in the Hub-reported zone (e.g. "Dec 18, 2026, 8:00 AM"); null when the value is missing or unreadable. A zone the runtime does not know falls back to the browser's. */
export function formatDigestTime(instant: string | null | undefined, timeZone: string, locale?: string): string | null {
  if (instant == null) return null;
  const at = new Date(instant);
  if (Number.isNaN(at.getTime())) return null;
  const options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' };
  try {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone }).format(at);
  } catch {
    return new Intl.DateTimeFormat(locale, options).format(at);
  }
}

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;

/** "Sent at 08:00 in Europe/London." (daily) or "Sent on Monday at 08:00 in Europe/London." (weekly). */
export function scheduleLine(schedule: { readonly cadence: 'daily' | 'weekly'; readonly time: string; readonly weekday: number }, timeZone: string): string {
  const day = schedule.cadence === 'weekly' ? `on ${WEEKDAYS[schedule.weekday - 1] ?? 'Monday'} ` : '';
  return `Sent ${day}at ${schedule.time} in ${timeZone}.`;
}

/** Provider name and the Hub's masked hint ("Gmail, a***@example.com"); with no hint, just the name. Never an address. */
export function accountLabel(account: Pick<SaveSphereDigestAccount, 'provider' | 'accountHint'>): string {
  const name = PROVIDER_NAMES[account.provider];
  const hint = account.accountHint.trim();
  return hint === '' ? name : `${name}, ${hint}`;
}

export type AccountStatusTone = 'ok' | 'wait' | 'off';
export interface AccountView {
  readonly id: string;
  readonly provider: DigestProvider;
  readonly label: string;
  /** Can be chosen as the digest account. */
  readonly selectable: boolean;
  readonly tone: AccountStatusTone;
  readonly status: string;
  /** The note under a disabled account, or null. */
  readonly note: string | null;
  /** The button shown for the account: allow, stop, or none (IMAP). */
  readonly action: 'allow' | 'revoke' | null;
}

export function accountView(account: SaveSphereDigestAccount): AccountView {
  const label = accountLabel(account);
  if (!account.canSend) return { id: account.id, provider: account.provider, label, selectable: false, tone: 'off', status: 'Cannot send', note: DIGEST_IMAP_NOTE, action: null };
  if (account.sendScopeGranted) return { id: account.id, provider: account.provider, label, selectable: true, tone: 'ok', status: 'Sending allowed', note: null, action: 'revoke' };
  return { id: account.id, provider: account.provider, label, selectable: true, tone: 'wait', status: 'Sending not allowed yet', note: null, action: 'allow' };
}

export const accountViews = (state: Pick<SaveSphereDigestState, 'accounts'>): AccountView[] => state.accounts.map(accountView);

/** The one-line "last result" of the state, or the never-sent sentence. */
export function lastOutcomeLine(state: Pick<SaveSphereDigestState, 'lastOutcome' | 'lastSentAt' | 'timeZone'>, locale?: string): string {
  const outcome = state.lastOutcome;
  if (outcome === null) {
    const sent = formatDigestTime(state.lastSentAt, state.timeZone, locale);
    return sent === null ? DIGEST_NEVER_SENT : `Last digest sent: ${sent}`;
  }
  const when = formatDigestTime(outcome.at, state.timeZone, locale);
  const at = when === null ? '' : ` (${when})`;
  switch (outcome.outcome) {
    case 'sent': return when === null ? 'The last digest was sent.' : `Last digest sent: ${when}`;
    case 'nothing-to-send': return when === null ? 'At the last time nothing was due, so no email was sent.' : `At ${when}, nothing was due, so no email was sent.`;
    case 'failed': return `The last digest could not be sent${at}. ${failureWords(outcome.code)}`;
    default: return DIGEST_NEVER_SENT;
  }
}

/** Why the digest will not send right now (set-up problem or the breaker), or null. */
export const disabledReasonLine = (state: Pick<SaveSphereDigestState, 'disabledReason'>): string | null => (state.disabledReason === null ? null : failureWords(state.disabledReason));

export const nextSendLine = (state: Pick<SaveSphereDigestState, 'nextAt' | 'timeZone'>, locale?: string): string => {
  const next = formatDigestTime(state.nextAt, state.timeZone, locale);
  return next === null ? DIGEST_NOT_SCHEDULED : `Next send: ${next}`;
};

export const lastSendLine = (state: Pick<SaveSphereDigestState, 'lastSentAt' | 'timeZone'>, locale?: string): string => {
  const last = formatDigestTime(state.lastSentAt, state.timeZone, locale);
  return last === null ? DIGEST_NEVER_SENT : `Last send: ${last}`;
};

/** The result sentence of "Send test digest now". */
export function testResultLine(result: { readonly sent: boolean; readonly code: string | null; readonly provider: DigestSendProvider | null }): string {
  if (result.sent) return `A test digest was sent${result.provider === null ? '' : ` from your ${PROVIDER_NAMES[result.provider]} account`}, to the same account. It has example numbers.`;
  return `The test digest was not sent. ${failureWords(result.code)}`;
}

/** What turning the digest off says about the grant. */
export function revokeNote(provider: DigestSendProvider, providerRevoked: boolean): string {
  if (provider === 'microsoft') {
    return 'Sending is no longer allowed here. Microsoft has no revoke call for this, so also remove DUDE-DevTools on your Microsoft account\'s app access page (My Account > Privacy > App access) to remove the grant there.';
  }
  return `${providerRevoked ? 'Sending is no longer allowed here, and Google was asked to revoke the access.' : 'Sending is no longer allowed here. Google could not be asked to revoke it; you can remove DUDE-DevTools under third-party access in your Google account.'} Revoking may also ask you to link the account again for capture.`;
}

export const REVOKE_MICROSOFT_HINT = 'Microsoft has no revocation call, so after stopping you also remove the grant on your account\'s app access page.';
export const REVOKE_GOOGLE_HINT = 'Revoking at Google may also ask you to link the account again for capture.';

export const CONSENT_EXPIRED_TEXT = 'The sign-in window ran out before it was finished, so nothing was changed. Start again.';
export const CONSENT_GRANTED_TEXT = 'Sending is allowed for this account.';
/** A send consent that came back without the send permission (the generic words talk about read-only access). */
export const CONSENT_SEND_REFUSED_TEXT = 'The permission to send was not granted, so nothing was changed.';
/** How long a consent is polled at most, whatever the Hub's expiry says (it also stops at the expiry). */
export const CONSENT_MAX_WAIT_MS = 10 * 60 * 1000;

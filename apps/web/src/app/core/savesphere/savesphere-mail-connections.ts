import {
  GMAIL_LABEL_NAME_MAX, GMAIL_LABEL_NAME_PATTERN, GRAPH_AUTHORITIES, GRAPH_CATEGORY_MAX, GRAPH_CATEGORY_PATTERN, IMAP_DEFAULT_FOLDER, IMAP_HOST_PATTERN, IMAP_TEXT_PATTERN,
  type GmailClientState, type GmailConnectionError, type GmailConnectionState, type GmailConnectionWarning, type GmailConsentFailure, type GmailConsentStatus, type GmailPollCounts,
  type GraphAuthority, type GraphConnection, type GraphConnectionError, type GraphConnectionState, type GraphConsentFailure, type GraphConsentRequest, type GraphConsentStatus, type GraphPollCounts,
  type GraphTeamsError, type ImapConnection, type ImapConnectionError, type ImapCreateRequest, type ImapPollCounts, type ImapSecurity, type MailConnection, type MailConnectionsResponse,
} from '@dude-devtools/contracts/hub';
import { employerReminderRequired } from './savesphere-work-device';

/**
 * The pure rules of Settings > SaveSphere > Mailbox connections (32-SS3, Milestone 908 part B; PD-192): the Gmail and Microsoft Graph connection views, the link forms, the closed words for every state,
 * error and consent failure, and the Destructive-Action tags for removing a connection. No signal, no network: the panels call the `HubAdminPort` and these only decide what is shown and what is valid.
 * Every sentence is fixed text. Nothing the Hub, Google or Microsoft wrote is ever shown, and no token is modelled here at all (the Hub never returns one).
 */

/** Destructive-Action Contract class of removing a connection: the Hub deletes the stored refresh token (a secret) and, for Gmail, asks Google to revoke it (a remote write). */
export const MAIL_CONNECTION_REMOVE_CONSEQUENCE_CLASS = ['remote-write', 'secret-management'] as const;
export const MAIL_CONNECTION_REMOVE_ACTION = 'savesphere.mail-connection-remove';

export type ConnectionProvider = 'gmail' | 'microsoft';
export type StateTone = 'ok' | 'wait' | 'bad' | 'off';

/** A state is always a word plus a tone (the panel pairs the tone with a glyph and colour; the word carries the meaning). */
export interface StateView { readonly label: string; readonly tone: StateTone }

const formatWhen = (iso: string | null): string => {
  if (iso === null) return 'never';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? 'unknown' : date.toLocaleString();
};

const STATE_WORDS: Readonly<Record<GmailConnectionState & GraphConnectionState, StateView>> = {
  'never-polled': { label: 'Not checked yet', tone: 'wait' },
  ok: { label: 'Working', tone: 'ok' },
  partial: { label: 'Working, more to fetch', tone: 'ok' },
  backoff: { label: 'Waiting to retry', tone: 'wait' },
  error: { label: 'Needs attention', tone: 'bad' },
};

/** The state of a connection: a paused one reads Paused whatever the last poll said. An unknown state from a newer Hub is worded safely. */
export function connectionState(state: string, enabled: boolean): StateView {
  if (!enabled) return { label: 'Paused', tone: 'off' };
  return (STATE_WORDS as Readonly<Record<string, StateView>>)[state] ?? { label: 'Unknown', tone: 'wait' };
}

// ---- Gmail --------------------------------------------------------------------------------------------------------------------------------------

export const GMAIL_ERROR_WORDS: Readonly<Record<GmailConnectionError, string>> = {
  'reauthorize-needed': 'Google no longer accepts the saved sign-in (it expired or was revoked). Link the account again.',
  'label-not-found': 'The watched label does not exist in this mailbox. Create it in Gmail or choose another label name.',
  'label-is-system': 'That label is one of Gmail\'s own (Inbox, Sent and so on). Choose a label you created.',
  'api-disabled': 'The Gmail API is not switched on in your Google Cloud project. Enable it there, then poll again.',
  'client-missing': 'The Google sign-in client of this Hub is missing or incomplete. Set Google sign-in up again on the Hub.',
  'secret-unreadable': 'The stored sign-in could not be read on this Hub (for example after a restore). Link the account again.',
  'rate-limited': 'Google asked the Hub to slow down. It tries again by itself.',
  unavailable: 'Google could not be reached. The Hub tries again by itself.',
  internal: 'The Hub hit an unexpected problem checking this mailbox. Poll again later.',
};

export const GMAIL_WARNING_WORDS: Readonly<Record<GmailConnectionWarning, string>> = {
  'testing-status-expiry': 'If your Google app is still in "Testing" status, Google expires its sign-in after 7 days and you must link again. Publish the app (or add yourself as a test user and relink weekly) to avoid that.',
  'unverified-app-screen': 'Google may show an "unverified app" screen while you approve. That is expected for your own client: continue through it.',
  'likely-testing-expiry': 'The sign-in stopped inside the first 8 days, which is typical of an app in "Testing" status. Publish the app, then link the account again.',
};

export const GMAIL_CLIENT_STATE_WORDS: Readonly<Record<GmailClientState, string>> = {
  ready: 'Your Hub\'s Google sign-in client can be used for Gmail.',
  'not-configured': 'Google sign-in is not set up on this Hub, and Gmail reuses that client. Set Google sign-in up first.',
  'not-google': 'This Hub signs in with another provider, so Gmail cannot be linked.',
  'secret-missing': 'The Google client secret is missing on this Hub. Enter it again in the Hub setup, then come back.',
};

export const GMAIL_TESTING_STATUS_NOTE =
  'Google keeps a client in "Testing" status unless you publish it, and in that status the sign-in this link creates expires after 7 days. Publish the client to Production (it stays private to your own account) to avoid relinking every week.';
export const GMAIL_READ_ONLY_NOTE = 'DUDE-DevTools asks only for read-only access (gmail.readonly) and never changes, labels or deletes anything in your mailbox.';

export const GMAIL_CONSENT_FAILURE_WORDS: Readonly<Partial<Record<GmailConsentFailure, string>>> = {
  declined: 'You declined the request, so nothing was linked.',
  access_denied: 'Google refused the request, so nothing was linked.',
  'no-refresh-token': 'Google did not hand over a lasting sign-in. Remove DUDE-DevTools from your Google account\'s third-party access list and link again.',
  'scope-refused': 'The consent asked for more than read-only access, so DUDE-DevTools refused and linked nothing.',
  'api-disabled': 'The Gmail API is not switched on in your Google Cloud project. Enable it there and link again.',
  'limit-reached': 'The Hub already holds the most Gmail accounts it allows. Remove one first.',
  invalid_client: 'Google does not accept this Hub\'s client. Check the client ID and secret in the Hub setup.',
  unauthorized_client: 'Google does not allow this client to ask for that access. Check the client in your Google Cloud project.',
  unreachable: 'Google could not be reached from the Hub. Try again.',
  'store-failed': 'The Hub could not store the sign-in, so nothing was linked.',
  'account-mismatch': 'You signed in with a different Google account than the one connected here, so nothing was changed. Choose the connected account at Google and try again.',
};
const GMAIL_CONSENT_FAILURE_FALLBACK = 'The link did not finish and nothing was linked. Try again, and check that the redirect address below is registered on your Google client.';

export const gmailConsentFailureWords = (reason: GmailConsentFailure | null): string => (reason === null ? GMAIL_CONSENT_FAILURE_FALLBACK : GMAIL_CONSENT_FAILURE_WORDS[reason] ?? GMAIL_CONSENT_FAILURE_FALLBACK);

/** A label name as Gmail and the Hub accept it: not blank, no control characters, no edge spaces, at most 225 characters. */
export function validateGmailLabel(value: string): string | null {
  const name = value.trim();
  if (name === '') return 'Enter the name of the Gmail label to watch.';
  if (name.length > GMAIL_LABEL_NAME_MAX) return `A label name is at most ${GMAIL_LABEL_NAME_MAX} characters.`;
  return new RegExp(GMAIL_LABEL_NAME_PATTERN).test(name) ? null : 'A label name cannot contain control characters.';
}

export const countsSentence = (counts: GmailPollCounts | GraphPollCounts | ImapPollCounts | null): string => {
  if (counts === null) return 'No check has finished yet.';
  const parts = [`${counts.captured} saved`, `${counts.duplicates} already saved`, `${counts.skipped} skipped`, `${counts.failed} failed`];
  if ('teams' in counts) parts.push(`${counts.teams} Teams ${counts.teams === 1 ? 'message' : 'messages'}`);
  return `Last check: ${parts.join(', ')}.`;
};

export interface GmailConnectionView {
  readonly id: string;
  readonly account: string;
  readonly label: string;
  readonly labelFound: string;
  readonly enabled: boolean;
  readonly state: StateView;
  readonly error: string | null;
  readonly warnings: readonly string[];
  readonly lastChecked: string;
  readonly lastSucceeded: string;
  readonly counts: string;
  readonly toggleLabel: string;
}

export function toGmailConnectionView(c: MailConnection): GmailConnectionView {
  return {
    id: c.id,
    account: c.accountHint,
    label: c.labelName,
    labelFound: c.labelResolved ? 'found' : 'not checked yet',
    enabled: c.enabled,
    state: connectionState(c.state, c.enabled),
    error: c.lastError === null ? null : GMAIL_ERROR_WORDS[c.lastError] ?? 'This mailbox has a problem the Hub could not name. Poll again later.',
    warnings: c.warnings.map((w) => GMAIL_WARNING_WORDS[w]).filter((w): w is string => w !== undefined),
    lastChecked: formatWhen(c.lastPolledAt),
    lastSucceeded: formatWhen(c.lastSucceededAt),
    counts: countsSentence(c.lastCounts),
    toggleLabel: c.enabled ? 'Pause' : 'Resume',
  };
}

export interface GmailLinkView {
  readonly ready: boolean;
  readonly clientWords: string;
  /** The exact address to register as an authorised redirect URI on the Google client; null when there is none yet. */
  readonly redirectUri: string | null;
  readonly full: boolean;
  readonly defaultLabel: string;
  readonly intervalWords: string;
}

export function toGmailLinkView(response: MailConnectionsResponse, max: number): GmailLinkView {
  const client = response.google.client;
  return {
    ready: client === 'ready',
    clientWords: GMAIL_CLIENT_STATE_WORDS[client] ?? 'The state of the Google client is not known to this version.',
    redirectUri: response.google.redirectUri,
    full: response.connections.length >= max,
    defaultLabel: response.defaultLabel,
    intervalWords: `Checked every ${response.pollIntervalMinutes} minutes, or when you press Poll now.`,
  };
}

// ---- Microsoft Graph ----------------------------------------------------------------------------------------------------------------------------

export const GRAPH_ERROR_WORDS: Readonly<Record<GraphConnectionError, string>> = {
  'reauthorize-needed': 'Microsoft no longer accepts the saved sign-in (it expired or was revoked). Link the account again.',
  'admin-consent-required': 'Your organisation blocked this app, so the mailbox cannot be read. Forward or copy the mail into save@ (or the capture page) instead, or ask your IT administrator to approve the app.',
  'client-rejected': 'Microsoft does not accept this app registration. Check the client ID and that the registration is a "Mobile and desktop applications" (public client) one.',
  'folder-not-found': 'The watched folder no longer exists in this mailbox. Choose another folder.',
  'category-not-found': 'The watched category was not found.',
  'secret-unreadable': 'The stored sign-in could not be read on this Hub (for example after a restore). Link the account again.',
  'rate-limited': 'Microsoft asked the Hub to slow down. It tries again by itself.',
  unavailable: 'Microsoft could not be reached. The Hub tries again by itself.',
  internal: 'The Hub hit an unexpected problem checking this mailbox. Poll again later.',
};

export const GRAPH_TEAMS_ERROR_WORDS: Readonly<Record<GraphTeamsError, string>> = {
  'teams-chat-not-found': 'The Teams self-chat (your "Notes to self" chat) was not found. Send yourself a message in Teams first.',
  'teams-forbidden': 'Your organisation does not allow the Teams chat to be read. Mail is unaffected.',
  'teams-unavailable': 'The Teams chat could not be read just now. Mail is unaffected; the Hub tries again.',
};

export const GRAPH_CONSENT_FAILURE_WORDS: Readonly<Partial<Record<GraphConsentFailure, string>>> = {
  declined: 'You declined the request, so nothing was linked.',
  access_denied: 'Microsoft refused the request, so nothing was linked.',
  'admin-consent-required': GRAPH_ERROR_WORDS['admin-consent-required'],
  'client-not-public': GRAPH_ERROR_WORDS['client-rejected'],
  invalid_client: GRAPH_ERROR_WORDS['client-rejected'],
  unauthorized_client: GRAPH_ERROR_WORDS['client-rejected'],
  'scope-refused': 'The consent granted more than read-only access, so DUDE-DevTools refused and linked nothing.',
  'no-refresh-token': 'Microsoft did not hand over a lasting sign-in. Try again and accept every permission.',
  'limit-reached': 'The Hub already holds the most Microsoft accounts it allows. Remove one first.',
  'folder-not-found': 'The chosen folder was not found in that mailbox, so nothing was linked.',
  unreachable: 'Microsoft could not be reached from the Hub. Try again.',
  'store-failed': 'The Hub could not store the sign-in, so nothing was linked.',
  'account-mismatch': 'You signed in with a different Microsoft account than the one connected here, so nothing was changed. Choose the connected account and try again.',
};
const GRAPH_CONSENT_FAILURE_FALLBACK = 'The link did not finish and nothing was linked. Try again, and check that the redirect address below is registered on your Azure app.';

export const graphConsentFailureWords = (reason: GraphConsentFailure | null): string => (reason === null ? GRAPH_CONSENT_FAILURE_FALLBACK : GRAPH_CONSENT_FAILURE_WORDS[reason] ?? GRAPH_CONSENT_FAILURE_FALLBACK);

export const GRAPH_READ_ONLY_NOTE = 'DUDE-DevTools asks only for read-only access (mail, and the Teams self-chat if you turn it on) and never changes or deletes anything in your mailbox.';
export const GRAPH_REGISTRATION_NOTE =
  'You use your own Azure app registration: a "Mobile and desktop applications" platform (a public client, no secret) with the redirect address below added to it. Microsoft has no revoke call for this, so after removing a connection you can also remove the app\'s access on your Microsoft account page.';

export const GRAPH_AUTHORITY_OPTIONS: ReadonlyArray<{ readonly value: GraphAuthority; readonly label: string; readonly hint: string }> = [
  { value: 'common', label: 'Any Microsoft account', hint: 'Personal, work or school: Microsoft decides from the sign-in.' },
  { value: 'consumers', label: 'Personal accounts only', hint: 'Outlook.com, Hotmail, Live. Teams is not available.' },
  { value: 'organizations', label: 'Work or school accounts only', hint: 'Needed to include the Teams self-chat.' },
];

export const TEAMS_PERSONAL_EXPLANATION = 'The Teams self-chat needs a work or school account. Choose "Work or school accounts only" above to offer it; a personal account cannot use it.';
export const TEAMS_RELINK_EXPLANATION = 'This work account was linked without the Teams permission. Remove it and link again with the Teams box ticked.';

export interface GraphLinkForm {
  readonly clientId: string;
  readonly authority: GraphAuthority;
  readonly category: string;
  readonly teams: boolean;
}
export const EMPTY_GRAPH_LINK_FORM: GraphLinkForm = { clientId: '', authority: 'common', category: '', teams: false };

export function validateClientId(value: string): string | null {
  const id = value.trim();
  if (id === '') return 'Enter the application (client) ID of your Azure app registration.';
  if (id.length < 8 || id.length > 64 || !/^[A-Za-z0-9._-]+$/.test(id)) return 'A client ID is 8 to 64 letters, digits, dots, dashes or underscores (normally a GUID).';
  return null;
}

export function validateCategory(value: string): string | null {
  const category = value.trim();
  if (category === '') return null;
  if (category.length > GRAPH_CATEGORY_MAX) return `A category is at most ${GRAPH_CATEGORY_MAX} characters.`;
  return new RegExp(GRAPH_CATEGORY_PATTERN).test(category) ? null : 'A category cannot contain control characters.';
}

/** Whether the Teams box can be ticked at link time: only a work or school sign-in can carry it, and only the `organizations` authority guarantees one. */
export const teamsOfferedForAuthority = (authority: GraphAuthority): boolean => authority === 'organizations';

export const isGraphAuthority = (value: string): value is GraphAuthority => (GRAPH_AUTHORITIES as readonly string[]).includes(value);

export type GraphConsentCheck = { readonly ok: true; readonly request: GraphConsentRequest } | { readonly ok: false; readonly message: string };

/**
 * The consent-start body for a form. The employer-policy acknowledgement is needed for every authority but `consumers` (and always on a Work device); without it nothing is built. `acknowledgedEmployerPolicy`
 * is sent as `true` only when the owner ticked it. Teams is sent only with `organizations`. The folder stays the Hub's default (Inbox) at link time: the folder picker needs the linked mailbox.
 */
export function toGraphConsentRequest(form: GraphLinkForm, acknowledged: boolean, workDevice: boolean): GraphConsentCheck {
  const clientProblem = validateClientId(form.clientId);
  if (clientProblem !== null) return { ok: false, message: clientProblem };
  const categoryProblem = validateCategory(form.category);
  if (categoryProblem !== null) return { ok: false, message: categoryProblem };
  if (employerReminderRequired('graph', { workDevice, authority: form.authority }) && !acknowledged) return { ok: false, message: 'Tick the box to confirm your employer allows this before you continue.' };
  const category = form.category.trim();
  return {
    ok: true,
    request: {
      clientId: form.clientId.trim(),
      authority: form.authority,
      ...(acknowledged ? { acknowledgedEmployerPolicy: true } : {}),
      ...(category === '' ? {} : { category }),
      ...(form.teams && teamsOfferedForAuthority(form.authority) ? { teams: true } : {}),
    },
  };
}

export interface TeamsView {
  /** True when the switch can be used now. */
  readonly canToggle: boolean;
  readonly on: boolean;
  /** Why it cannot be used, or the state of the chat; always shown as text. */
  readonly note: string | null;
}

export function toTeamsView(c: GraphConnection): TeamsView {
  if (c.accountKind !== 'work') return { canToggle: false, on: false, note: TEAMS_PERSONAL_EXPLANATION };
  if (!c.teamsAvailable) return { canToggle: false, on: false, note: TEAMS_RELINK_EXPLANATION };
  return { canToggle: true, on: c.teams, note: c.teamsError === null ? null : GRAPH_TEAMS_ERROR_WORDS[c.teamsError] ?? 'The Teams chat has a problem the Hub could not name.' };
}

export interface GraphConnectionView {
  readonly id: string;
  readonly account: string;
  readonly kind: string;
  readonly authority: string;
  readonly watch: string;
  readonly enabled: boolean;
  readonly state: StateView;
  readonly error: string | null;
  readonly adminBlocked: boolean;
  readonly teams: TeamsView;
  readonly employer: string | null;
  readonly lastChecked: string;
  readonly counts: string;
  readonly toggleLabel: string;
}

const AUTHORITY_LABELS: Readonly<Record<GraphAuthority, string>> = { common: 'any Microsoft account', consumers: 'personal accounts only', organizations: 'work or school accounts only' };

export function describeGraphWatch(c: Pick<GraphConnection, 'folderId' | 'folderName' | 'category'>): string {
  const folder = c.folderName ?? (c.folderId === null ? null : c.folderId === 'inbox' ? 'Inbox' : 'a chosen folder');
  if (c.category !== null && folder === null) return `Messages carrying the category "${c.category}"`;
  if (c.category !== null) return `Messages in ${folder} carrying the category "${c.category}"`;
  return `Folder: ${folder ?? 'Inbox'}`;
}

export function toGraphConnectionView(c: GraphConnection): GraphConnectionView {
  return {
    id: c.id,
    account: c.accountHint,
    kind: c.accountKind === 'work' ? 'Work or school account' : 'Personal account',
    authority: `Signs in through: ${AUTHORITY_LABELS[c.authority] ?? c.authority}`,
    watch: describeGraphWatch(c),
    enabled: c.enabled,
    state: connectionState(c.state, c.enabled),
    error: c.lastError === null ? null : GRAPH_ERROR_WORDS[c.lastError] ?? 'This mailbox has a problem the Hub could not name. Poll again later.',
    adminBlocked: c.lastError === 'admin-consent-required',
    teams: toTeamsView(c),
    employer: c.employerPolicyAcknowledged ? 'You confirmed your employer allows this connection.' : null,
    lastChecked: formatWhen(c.lastPolledAt),
    counts: countsSentence(c.lastCounts),
    toggleLabel: c.enabled ? 'Pause' : 'Resume',
  };
}

// ---- Consent polling and errors -------------------------------------------------------------------------------------------------------------------

export type ConsentOutcome =
  | { readonly kind: 'waiting' }
  | { readonly kind: 'done' }
  | { readonly kind: 'failed'; readonly message: string };

const CONSENT_EXPIRED = 'The sign-in window ran out before it was finished, so nothing was linked. Start again.';
const CONSENT_UNKNOWN = 'The Hub no longer knows this sign-in (it may have restarted). Start again.';

export function toConsentOutcome(provider: ConnectionProvider, status: GmailConsentStatus | GraphConsentStatus): ConsentOutcome {
  switch (status.state) {
    case 'waiting': return { kind: 'waiting' };
    case 'authorized': return { kind: 'done' };
    case 'expired': return { kind: 'failed', message: CONSENT_EXPIRED };
    case 'failed': return { kind: 'failed', message: provider === 'gmail' ? gmailConsentFailureWords(status.reason as GmailConsentFailure | null) : graphConsentFailureWords(status.reason as GraphConsentFailure | null) };
    default: return { kind: 'failed', message: CONSENT_UNKNOWN };
  }
}

/** Only an absolute https address may be offered as the provider's sign-in link. */
export const isSafeConsentUrl = (url: string): boolean => /^https:\/\/[^\s]+$/i.test(url);

/** Fixed words for a failed call, by the closed Hub error code (never the Hub's own text). */
export function connectionErrorWords(code: string, doing: string): string {
  switch (code) {
    case 'step-up-required': return `Your password was not confirmed, so nothing was changed. ${doing}`;
    case 'forbidden': return 'The password was not accepted, so nothing was changed.';
    case 'network': return 'The Hub could not be reached. Check that it is running.';
    case 'unauthorized': return 'Your owner session ended. Sign in again.';
    case 'rate-limited': case 'locked': return 'Too many attempts. Wait a moment and try again.';
    case 'conflict': case 'unavailable': return 'The Hub cannot do that right now (for example a public address or the sign-in client is not set up). Check the notes above.';
    case 'bad-request': case 'invalid': case 'invalid-request': return 'The Hub refused those details. Check them and try again.';
    case 'not-found': return 'That connection no longer exists. The list was refreshed.';
    default: return 'The Hub could not do that. Try again.';
  }
}

export function pollOutcomeWords(outcome: string): string {
  switch (outcome) {
    case 'ok': return 'Checked just now.';
    case 'partial': return 'Checked part of the mailbox; the rest follows on the next check.';
    case 'backoff': return 'The provider asked the Hub to wait; it will try again by itself.';
    case 'busy': return 'A check is already running.';
    case 'disabled': return 'This connection is paused, so nothing was checked. Resume it first.';
    case 'error': return 'The check failed. See the problem listed on the connection.';
    default: return 'The check finished.';
  }
}

export const REMOVE_GMAIL_CONSEQUENCES: readonly string[] = [
  'The Hub deletes its stored sign-in for this Google account and asks Google to revoke it.',
  'Polling stops. Nothing is changed or deleted in your mailbox.',
  'Notes already saved from this mailbox stay in SaveSphere.',
];
export const REMOVE_GRAPH_CONSEQUENCES: readonly string[] = [
  'The Hub deletes its stored sign-in for this Microsoft account. Microsoft has no revoke call here, so remove the app\'s access on your Microsoft account page too if you want it gone there.',
  'Polling stops, for mail and for Teams. Nothing is changed or deleted in your mailbox.',
  'Notes already saved from this mailbox stay in SaveSphere.',
];

/** The glyph kind (`app-status-glyph`) that goes with a tone; the word beside it is the accessible name. */
export function toneGlyph(tone: StateTone): 'success' | 'warning' | 'error' | 'idle' {
  return tone === 'ok' ? 'success' : tone === 'bad' ? 'error' : tone === 'wait' ? 'warning' : 'idle';
}

/** How often the panel asks where a consent stands, and how long it keeps asking after the Hub's own expiry time. */
export const CONSENT_POLL_INTERVAL_MS = 3000;

// ---- IMAP (Milestone 909) -----------------------------------------------------------------------------------------------------------------------

export const IMAP_READ_ONLY_NOTE = 'The Hub only reads: it opens the folder read-only, never marks a message read, and never moves or deletes anything. Nothing is sent over an unencrypted connection.';
export const IMAP_APP_PASSWORD_NOTE =
  'Use an app password, not your main password: Gmail, Outlook.com and most providers let you create one in the account security page. The Hub keeps it only in its protected secret store, never in a backup, and you cannot read it back.';
export const IMAP_PASSWORD_CLEARED_NOTE = 'Used once and forgotten by this page. It is cleared from this box as soon as you press Link, so you type it again to retry.';
export const IMAP_SELF_SIGNED_NOTE =
  'Only for a server on your own network whose certificate is not from a public authority. The connection is still encrypted, but the Hub cannot tell the server from an impostor, so only tick this for an address you control.';

export const IMAP_SECURITY_OPTIONS: ReadonlyArray<{ readonly value: ImapSecurity; readonly label: string; readonly port: number }> = [
  { value: 'tls', label: 'TLS from the start (usually port 993)', port: 993 },
  { value: 'starttls', label: 'STARTTLS (usually port 143)', port: 143 },
];
export const isImapSecurity = (value: string): value is ImapSecurity => IMAP_SECURITY_OPTIONS.some((o) => o.value === value);
export const defaultImapPort = (security: ImapSecurity): number => IMAP_SECURITY_OPTIONS.find((o) => o.value === security)?.port ?? 993;

/** Why a connection is not working, by the closed code. The server's own text is never shown. */
export const IMAP_ERROR_WORDS: Readonly<Record<ImapConnectionError, string>> = {
  'auth-failed': 'The server refused the user name or password (it was changed or revoked, or this Hub was restored and no longer holds it). Link the mailbox again with the app password.',
  'tls-failed': 'The secure connection could not be trusted (the certificate did not verify or did not match the name, or the server does not offer STARTTLS). Check the address and security setting.',
  'host-unreachable': 'The server could not be reached, or its address is one the Hub never connects to. Check the host and port.',
  'folder-not-found': 'The watched folder no longer exists on the server. Choose another folder.',
  'rate-limited': 'The server asked the Hub to slow down. It tries again by itself.',
  unavailable: 'The server did not answer in time or closed the connection. The Hub tries again by itself.',
  'secret-unreadable': 'The stored password could not be read on this Hub (for example after a restore). Link the mailbox again with the app password.',
  internal: 'The Hub hit an unexpected problem checking this mailbox. Poll again later.',
};

/** Why linking or changing the folder was refused: the Hub tested the login first, so nothing was stored. Keyed by the Hub's closed `imap-*` reason. */
export const IMAP_REFUSAL_WORDS: Readonly<Record<string, string>> = {
  'imap-auth-failed': 'The server refused that user name or password. Nothing was saved. Use an app password and type it again.',
  'imap-tls-failed': 'The secure connection could not be trusted (certificate not verified or not matching, or STARTTLS not offered). Nothing was saved. Check the host and the security setting.',
  'imap-host-unreachable': 'The server could not be reached, or that address is one the Hub never connects to. Nothing was saved. Check the host and port.',
  'imap-folder-not-found': 'The server has no folder with that name. Nothing was changed. Folder names are case-sensitive on many servers.',
  'imap-rate-limited': 'The server asked the Hub to slow down. Nothing was saved. Wait a moment and try again.',
};

export function imapErrorWords(code: string, doing: string): string {
  return IMAP_REFUSAL_WORDS[code] ?? connectionErrorWords(code, doing);
}

export interface ImapLinkForm {
  readonly host: string;
  readonly port: string;
  readonly security: ImapSecurity;
  readonly username: string;
  readonly folder: string;
  readonly includeExisting: boolean;
  readonly allowSelfSigned: boolean;
}
export const EMPTY_IMAP_LINK_FORM: ImapLinkForm = { host: '', port: '993', security: 'tls', username: '', folder: '', includeExisting: false, allowSelfSigned: false };

export function validateImapHost(value: string): string | null {
  const host = value.trim();
  if (host === '') return 'Enter the server name, for example imap.example.com.';
  if (host.length > 253 || !new RegExp(IMAP_HOST_PATTERN).test(host)) return 'Enter only the server name or address (no http://, no port, no spaces).';
  return null;
}

export function validateImapPort(value: string): string | null {
  const text = value.trim();
  if (!/^\d{1,5}$/.test(text)) return 'The port is a number from 1 to 65535.';
  const port = Number(text);
  return port >= 1 && port <= 65535 ? null : 'The port is a number from 1 to 65535.';
}

export function validateImapUsername(value: string): string | null {
  const name = value.trim();
  if (name === '') return 'Enter the user name (usually your email address).';
  if (name.length > 256 || !new RegExp(IMAP_TEXT_PATTERN).test(name)) return 'The user name is at most 256 characters with no control characters.';
  return null;
}

/** An empty folder means the Inbox. */
export function validateImapFolder(value: string): string | null {
  const folder = value.trim();
  if (folder === '') return null;
  if (folder.length > 512 || !new RegExp(IMAP_TEXT_PATTERN).test(folder)) return 'A folder name is at most 512 characters with no control characters.';
  return null;
}

/** The SHAPE of a password: all the panel keeps of it. `ok` when it is usable, never the value. */
export type ImapPasswordShape = 'empty' | 'invalid' | 'ok';
export function imapPasswordShape(value: string): ImapPasswordShape {
  if (value === '') return 'empty';
  return value.length <= 512 && new RegExp(IMAP_TEXT_PATTERN).test(value) ? 'ok' : 'invalid';
}
export const IMAP_PASSWORD_SHAPE_MESSAGE = 'Enter the app password (up to 512 characters, no line breaks).';

export type ImapDetailsCheck = { readonly ok: true; readonly details: Omit<ImapCreateRequest, 'password'> } | { readonly ok: false; readonly message: string };

/** The create request without the password (the panel adds it at the moment of the call). The folder is left out when empty so the Hub uses the Inbox. */
export function toImapDetails(form: ImapLinkForm): ImapDetailsCheck {
  const problem = validateImapHost(form.host) ?? validateImapPort(form.port) ?? validateImapUsername(form.username) ?? validateImapFolder(form.folder);
  if (problem !== null) return { ok: false, message: problem };
  const folder = form.folder.trim();
  return {
    ok: true,
    details: {
      host: form.host.trim(), port: Number(form.port.trim()), security: form.security, username: form.username.trim(),
      ...(folder === '' ? {} : { folder }), includeExisting: form.includeExisting, ...(form.allowSelfSigned ? { allowSelfSigned: true } : {}),
    },
  };
}

export interface ImapConnectionView {
  readonly id: string;
  readonly account: string;
  readonly server: string;
  readonly folder: string;
  readonly selfSigned: boolean;
  readonly enabled: boolean;
  readonly state: StateView;
  readonly error: string | null;
  readonly lastChecked: string;
  readonly counts: string;
  readonly toggleLabel: string;
}

export function toImapConnectionView(c: ImapConnection): ImapConnectionView {
  return {
    id: c.id,
    account: c.usernameHint,
    server: `${c.host}:${c.port}, ${c.security === 'tls' ? 'TLS' : 'STARTTLS'}`,
    folder: c.folder === IMAP_DEFAULT_FOLDER ? 'Inbox' : c.folder,
    selfSigned: c.allowSelfSigned,
    enabled: c.enabled,
    state: connectionState(c.state, c.enabled),
    error: c.lastError === null ? null : IMAP_ERROR_WORDS[c.lastError] ?? 'This mailbox has a problem the Hub could not name. Poll again later.',
    lastChecked: formatWhen(c.lastPolledAt),
    counts: countsSentence(c.lastCounts),
    toggleLabel: c.enabled ? 'Pause' : 'Resume',
  };
}

/** Removing an IMAP connection deletes a stored secret (the app password) and nothing remote: the Hub never writes to the mailbox. */
export const IMAP_REMOVE_CONSEQUENCE_CLASS = ['secret-management'] as const;
export const REMOVE_IMAP_CONSEQUENCES: readonly string[] = [
  'The Hub deletes the stored app password for this mailbox. Nothing is sent to the server: revoke the app password in your provider\'s account page too if you want it gone there.',
  'Polling stops. Nothing is changed or deleted in your mailbox.',
  'Notes already saved from this mailbox stay in SaveSphere.',
];

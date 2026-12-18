import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_PATH, SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';

/**
 * The Gmail connector (32-SS3, Milestone 907, PD-192): the owner links a Google account with an INCREMENTAL, read-only consent (`gmail.readonly`, through the owner's OWN Google OAuth client, the one
 * the Google sign-in uses) and the Hub polls ONE label of that mailbox every five minutes through the History API. Applying the label to a message captures the whole thread; later replies in a
 * labelled thread are added. The Hub NEVER writes to the mailbox (no label, trash or modify call: only `GET`).
 *
 * Credential types, route by route (every route here but the callback is the OWNER; "step-up" means a recent password confirmation as well):
 * - `GET    /api/v1/savesphere/mail/connections`                           the connections, the state of the Google client and the redirect URI to register.
 * - `POST   /api/v1/savesphere/mail/connections/google/consent`            step-up. Starts ONE in-memory authorization (replacing any earlier) and returns Google's consent URL.
 * - `GET    /api/v1/savesphere/mail/connections/google/consent/:pendingId`  where that authorization stands (the owner is approving in the browser).
 * - `GET    /api/v1/savesphere/mail/google/callback`                       NO credential and session-less: Google's redirect. It is on the anonymous allowlist in the Drive and OneDrive pattern (the
 *                                                                           cross-site exemption applies only while a consent waits; the single-use `state` is the authority). It exchanges the code,
 *                                                                           stores the refresh token (machine-bound secret store, never the database) and records the connection, then answers a static page.
 * - `POST   /api/v1/savesphere/mail/connections/:id/label`                 step-up. Changes the watched label; the next poll captures what carries the new label.
 * - `POST   /api/v1/savesphere/mail/connections/:id/enabled`               enable or disable polling (the stored token stays).
 * - `POST   /api/v1/savesphere/mail/connections/:id/poll`                  "Poll now": one bounded run, the same code the five-minute job runs.
 * - `DELETE /api/v1/savesphere/mail/connections/:id`                       step-up. Deletes the stored token (and asks Google to revoke it); everything captured stays.
 *
 * Everything the Hub says about a connection is a closed word or a count: never a token, a message id, a subject or an address (`accountHint` is the owner's own address with its local part masked).
 */
export const HUB_SAVESPHERE_MAIL_CONNECTIONS_PATH = `${HUB_SAVESPHERE_PATH}/mail/connections`;
export const HUB_SAVESPHERE_GMAIL_CONSENT_PATH = `${HUB_SAVESPHERE_MAIL_CONNECTIONS_PATH}/google/consent`;
export const HUB_SAVESPHERE_GMAIL_CALLBACK_PATH = `${HUB_SAVESPHERE_PATH}/mail/google/callback`;
export const saveSphereGmailConsentStatusPath = (pendingId: string): string => `${HUB_SAVESPHERE_GMAIL_CONSENT_PATH}/${encodeURIComponent(pendingId)}`;
export const saveSphereMailConnectionPath = (id: string): string => `${HUB_SAVESPHERE_MAIL_CONNECTIONS_PATH}/${encodeURIComponent(id)}`;

/** The one read-only scope the consent asks for. */
export const GMAIL_READONLY_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
/** The label watched when the owner chooses none. */
export const GMAIL_DEFAULT_LABEL = 'SaveSphere';
export const GMAIL_LABEL_NAME_MAX = 225;
/** How often the Hub polls each enabled connection. */
export const GMAIL_POLL_INTERVAL_MINUTES = 5;
/** Linked Google accounts at most (one connection each). */
export const GMAIL_CONNECTIONS_MAX = 5;

/** Where a connection stands. `partial`: a run stopped at its per-run cap and carries on at the next poll. `backoff`: Google said slow down or was unreachable; the next poll waits. */
export const GMAIL_CONNECTION_STATES = ['never-polled', 'ok', 'partial', 'backoff', 'error'] as const;
export type GmailConnectionState = (typeof GMAIL_CONNECTION_STATES)[number];

/**
 * Why a connection is not working (closed). `reauthorize-needed`: Google refused the stored token (revoked, expired, a password change, or a client in "Testing" status whose refresh tokens last
 * seven days) or the token is gone (a restore onto another machine); link the account again. `label-not-found`: no label of that name exists in the mailbox. `label-is-system`: the name is one of
 * Gmail's own labels (INBOX, STARRED, ...), which would capture the owner's whole mail. `api-disabled`: the Gmail API is not enabled in the owner's Google Cloud project. `client-missing`: the Google
 * client (the sign-in client) is not set up or its secret is not stored. `secret-unreadable`: the stored token could not be read. `rate-limited` and `unavailable`: Google said slow down, or was unreachable.
 */
export const GMAIL_CONNECTION_ERRORS = [
  'reauthorize-needed', 'label-not-found', 'label-is-system', 'api-disabled', 'client-missing', 'secret-unreadable', 'rate-limited', 'unavailable', 'internal',
] as const;
export type GmailConnectionError = (typeof GMAIL_CONNECTION_ERRORS)[number];

/**
 * Setup warnings (closed). `testing-status-expiry`: a Google client left in "Testing" status expires refresh tokens every seven days (shown until a poll has worked for more than eight days after linking).
 * `unverified-app-screen`: an unverified client shows Google's "unverified app" screen once at consent (shown until the first poll works). `likely-testing-expiry`: the token was refused within eight days of linking,
 * which is what a Testing-status client does; publish the client to "In production" (a personal-use client needs no verification review for one's own account) or link the account again every week.
 */
export const GMAIL_CONNECTION_WARNINGS = ['testing-status-expiry', 'unverified-app-screen', 'likely-testing-expiry'] as const;
export type GmailConnectionWarning = (typeof GMAIL_CONNECTION_WARNINGS)[number];

/** What a poll did, as counts only. `skipped`: drafts, messages over 25 MiB, messages the parser refused and threads that vanished. `failed`: single messages that failed transiently and will be tried again. */
export const GMAIL_POLL_MODES = ['initial', 'incremental', 'resync'] as const;
export type GmailPollMode = (typeof GMAIL_POLL_MODES)[number];
export const GMAIL_POLL_OUTCOMES = ['ok', 'partial', 'backoff', 'error', 'busy', 'disabled'] as const;
export type GmailPollOutcome = (typeof GMAIL_POLL_OUTCOMES)[number];

const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });

export const GmailPollCounts = Type.Object(
  {
    mode: strEnum(GMAIL_POLL_MODES),
    /** Messages added to the library (a new note, or a section added to the thread's note). */
    captured: Type.Integer({ minimum: 0 }),
    /** Messages the library already held (a replay or the same Message-ID): nothing was added. */
    duplicates: Type.Integer({ minimum: 0 }),
    skipped: Type.Integer({ minimum: 0 }),
    failed: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);
export type GmailPollCounts = Static<typeof GmailPollCounts>;

const Instant = Type.Union([Type.String({ minLength: 1, maxLength: 40 }), Type.Null()]);

export const MailConnection = Type.Object(
  {
    id: Type.String({ pattern: SAVESPHERE_ID_PATTERN }),
    provider: Type.Literal('gmail'),
    /** The linked Google address with its local part masked (`a***@gmail.com`); the Hub keeps only a hash of the address. */
    accountHint: Type.String({ minLength: 1, maxLength: 320 }),
    labelName: Type.String({ minLength: 1, maxLength: GMAIL_LABEL_NAME_MAX }),
    /** True once the label's id has been found in the mailbox. */
    labelResolved: Type.Boolean(),
    enabled: Type.Boolean(),
    state: strEnum(GMAIL_CONNECTION_STATES),
    lastError: Type.Union([strEnum(GMAIL_CONNECTION_ERRORS), Type.Null()]),
    lastPolledAt: Instant,
    lastSucceededAt: Instant,
    nextPollAt: Instant,
    linkedAt: Type.String({ minLength: 1, maxLength: 40 }),
    lastCounts: Type.Union([GmailPollCounts, Type.Null()]),
    warnings: Type.Array(strEnum(GMAIL_CONNECTION_WARNINGS), { maxItems: GMAIL_CONNECTION_WARNINGS.length }),
  },
  { additionalProperties: false },
);
export type MailConnection = Static<typeof MailConnection>;

/** `ready`; `not-configured` (no Google sign-in client); `not-google` (the sign-in provider is not Google); `secret-missing` (the client secret is not stored). */
export const GMAIL_CLIENT_STATES = ['ready', 'not-configured', 'not-google', 'secret-missing'] as const;
export type GmailClientState = (typeof GMAIL_CLIENT_STATES)[number];

export const MailConnectionsResponse = Type.Object(
  {
    connections: Type.Array(MailConnection, { maxItems: GMAIL_CONNECTIONS_MAX }),
    google: Type.Object(
      {
        client: strEnum(GMAIL_CLIENT_STATES),
        /** The redirect URI to register on the Google OAuth client before linking (null while the client is not set up). */
        redirectUri: Type.Union([Type.String({ minLength: 1, maxLength: 512 }), Type.Null()]),
      },
      { additionalProperties: false },
    ),
    defaultLabel: Type.String({ minLength: 1, maxLength: GMAIL_LABEL_NAME_MAX }),
    pollIntervalMinutes: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
);
export type MailConnectionsResponse = Static<typeof MailConnectionsResponse>;

/** A label name as Gmail allows it: printable text without control characters, no leading or trailing space. */
export const GMAIL_LABEL_NAME_PATTERN = String.raw`^[^\x00-\x1f\x7f\s](?:[^\x00-\x1f\x7f]*[^\x00-\x1f\x7f\s])?$`;
const LabelName = Type.String({ minLength: 1, maxLength: GMAIL_LABEL_NAME_MAX, pattern: GMAIL_LABEL_NAME_PATTERN });

export const GmailConsentRequest = Type.Object({ labelName: Type.Optional(LabelName) }, { additionalProperties: false });
export type GmailConsentRequest = Static<typeof GmailConsentRequest>;

export const GmailConsentStart = Type.Object(
  {
    pendingId: Type.String({ minLength: 32, maxLength: 32 }),
    authorizationUrl: Type.String({ minLength: 1, maxLength: 4096 }),
    redirectUri: Type.String({ minLength: 1, maxLength: 512 }),
    expiresAt: Type.String({ minLength: 1, maxLength: 40 }),
  },
  { additionalProperties: false },
);
export type GmailConsentStart = Static<typeof GmailConsentStart>;

/** Why a consent did not complete (closed). The first group is the callback's own; the rest are Google's OAuth error names and the Hub's own steps. */
export const GMAIL_CONSENT_FAILURES = [
  'declined', 'provider-error', 'no-code',
  'invalid_request', 'invalid_client', 'invalid_grant', 'unauthorized_client', 'unsupported_grant_type', 'invalid_scope', 'access_denied', 'unknown',
  'no-refresh-token', 'scope-refused', 'invalid-response', 'unreachable', 'api-disabled', 'profile-failed', 'store-failed', 'limit-reached', 'account-mismatch',
] as const;
export type GmailConsentFailure = (typeof GMAIL_CONSENT_FAILURES)[number];

export const GMAIL_CONSENT_STATES = ['waiting', 'authorized', 'failed', 'expired', 'unknown'] as const;
export type GmailConsentState = (typeof GMAIL_CONSENT_STATES)[number];

export const GmailConsentStatus = Type.Object(
  {
    state: strEnum(GMAIL_CONSENT_STATES),
    reason: Type.Union([strEnum(GMAIL_CONSENT_FAILURES), Type.Null()]),
    /** The connection the finished consent made or refreshed. */
    connectionId: Type.Union([Type.String({ pattern: SAVESPHERE_ID_PATTERN }), Type.Null()]),
  },
  { additionalProperties: false },
);
export type GmailConsentStatus = Static<typeof GmailConsentStatus>;

export const MailConnectionLabelRequest = Type.Object({ labelName: LabelName }, { additionalProperties: false });
export type MailConnectionLabelRequest = Static<typeof MailConnectionLabelRequest>;

export const MailConnectionEnabledRequest = Type.Object({ enabled: Type.Boolean() }, { additionalProperties: false });
export type MailConnectionEnabledRequest = Static<typeof MailConnectionEnabledRequest>;

export const MailConnectionParams = Type.Object({ id: Type.String({ pattern: SAVESPHERE_ID_PATTERN }) });
export const GmailConsentParams = Type.Object({ pendingId: Type.String({ pattern: '^[0-9a-f]{32}$' }) });

export const MailConnectionPollResponse = Type.Object(
  {
    connection: MailConnection,
    outcome: strEnum(GMAIL_POLL_OUTCOMES),
    /** Null when nothing ran (`busy` or `disabled`). */
    counts: Type.Union([GmailPollCounts, Type.Null()]),
  },
  { additionalProperties: false },
);
export type MailConnectionPollResponse = Static<typeof MailConnectionPollResponse>;

export const MailConnectionRemoveResponse = Type.Object(
  {
    removed: Type.Literal(true),
    /** True when Google confirmed it revoked the token (best effort; the stored token is gone either way). */
    revoked: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type MailConnectionRemoveResponse = Static<typeof MailConnectionRemoveResponse>;

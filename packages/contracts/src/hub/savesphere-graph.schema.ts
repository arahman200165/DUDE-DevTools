import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_MAIL_CONNECTIONS_PATH } from './savesphere-gmail.schema.js';
import { HUB_SAVESPHERE_PATH, SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';

/**
 * The Microsoft Graph mail and Teams connector (32-SS3, Milestone 908, PD-192): the owner links a Microsoft account (a personal account or an employer tenant) through THEIR OWN Azure app registration
 * (each connection carries its own `clientId` and `authority`), and the Hub polls ONE Outlook folder (delta), or ONE category, every five minutes; a work or school account may also have its Teams
 * self-chat read. The Hub NEVER writes to the mailbox or to Teams: the Graph client has no verb but `GET`, and the consent asks only for delegated read scopes.
 *
 * Credential types, route by route (every route here but the callback is the OWNER; "step-up" means a recent password confirmation as well). The paths sit under the mail connections of the Gmail
 * connector, in their own `microsoft` namespace:
 * - `GET    /api/v1/savesphere/mail/connections/microsoft`                          the connections, the redirect URI to register on the app registration and the limits.
 * - `POST   /api/v1/savesphere/mail/connections/microsoft/consent`                  step-up. Starts ONE in-memory authorization (replacing any earlier) and returns Microsoft's consent URL. An employer
 *                                                                                   tenant (any authority but `consumers`) needs `acknowledgedEmployerPolicy: true`, else 400 `employer-policy-unacknowledged`.
 * - `GET    /api/v1/savesphere/mail/connections/microsoft/consent/:pendingId`        where that authorization stands.
 * - `GET    /api/v1/savesphere/mail/microsoft/callback`                             NO credential and session-less: Microsoft's redirect (the Drive, OneDrive and Gmail pattern: exempt from the cross-site
 *                                                                                   refusal only while a consent waits, the single-use `state` is the authority). It exchanges the code, learns the account
 *                                                                                   kind from the id token's tenant, stores the refresh token in the secret store and records the connection.
 * - `GET    /api/v1/savesphere/mail/connections/microsoft/:id/folders`              read-only: the folders of the connected mailbox, so the owner can pick one.
 * - `POST   /api/v1/savesphere/mail/connections/microsoft/:id/watch`                step-up. Changes the watched folder and/or category; the next poll starts again for it.
 * - `POST   /api/v1/savesphere/mail/connections/microsoft/:id/teams`                step-up. Turns the Teams self-chat on or off (work or school accounts only; 400 `teams-not-supported` for a personal account).
 * - `POST   /api/v1/savesphere/mail/connections/microsoft/:id/enabled`              pause or resume polling.
 * - `POST   /api/v1/savesphere/mail/connections/microsoft/:id/poll`                 "Poll now": one bounded run of the same code the five-minute job runs.
 * - `DELETE /api/v1/savesphere/mail/connections/microsoft/:id`                      step-up. Deletes the stored token; everything captured stays (Microsoft has no revoke endpoint: the owner removes the app at
 *                                                                                   Microsoft's own app-access page).
 *
 * Everything the Hub says about a connection is a closed word, a count or an identifier the owner already owns: never a token, a message id, a subject or an address (`accountHint` is the owner's address
 * with its local part masked).
 */
export const HUB_SAVESPHERE_GRAPH_CONNECTIONS_PATH = `${HUB_SAVESPHERE_MAIL_CONNECTIONS_PATH}/microsoft`;
export const HUB_SAVESPHERE_GRAPH_CONSENT_PATH = `${HUB_SAVESPHERE_GRAPH_CONNECTIONS_PATH}/consent`;
export const HUB_SAVESPHERE_GRAPH_CALLBACK_PATH = `${HUB_SAVESPHERE_PATH}/mail/microsoft/callback`;
export const saveSphereGraphConsentStatusPath = (pendingId: string): string => `${HUB_SAVESPHERE_GRAPH_CONSENT_PATH}/${encodeURIComponent(pendingId)}`;
export const saveSphereGraphConnectionPath = (id: string): string => `${HUB_SAVESPHERE_GRAPH_CONNECTIONS_PATH}/${encodeURIComponent(id)}`;

/** The delegated scopes every connection asks for. `openid` only returns the id token that names the tenant (and so the account kind); the data scopes are read-only. */
export const GRAPH_BASE_SCOPES = ['openid', 'offline_access', 'User.Read', 'Notes.Read', 'Mail.Read'] as const;
/** Asked for ONLY by a work or school consent that turns Teams on: Microsoft documents delegated personal-account chat APIs as unsupported. */
export const GRAPH_CHAT_SCOPE = 'Chat.Read';
/** The tenant id Microsoft gives every personal account. */
export const GRAPH_CONSUMER_TENANT_ID = '9188040d-6c67-4c5b-b112-36a304b66dad';
/** `common`: any organisational directory and personal accounts; `consumers`: personal only; `organizations`: work or school only. */
export const GRAPH_AUTHORITIES = ['common', 'consumers', 'organizations'] as const;
export type GraphAuthority = (typeof GRAPH_AUTHORITIES)[number];
export const GRAPH_ACCOUNT_KINDS = ['personal', 'work'] as const;
export type GraphAccountKind = (typeof GRAPH_ACCOUNT_KINDS)[number];
/** How often the Hub polls each enabled connection. */
export const GRAPH_POLL_INTERVAL_MINUTES = 5;
/** Linked Microsoft accounts at most (one connection each). */
export const GRAPH_CONNECTIONS_MAX = 5;
/** The folder watched when the owner chooses none (Outlook's well-known Inbox). */
export const GRAPH_DEFAULT_FOLDER = 'inbox';
export const GRAPH_CATEGORY_MAX = 255;
export const GRAPH_FOLDER_ID_MAX = 512;

export const GRAPH_CONNECTION_STATES = ['never-polled', 'ok', 'partial', 'backoff', 'error'] as const;
export type GraphConnectionState = (typeof GRAPH_CONNECTION_STATES)[number];

/**
 * Why a connection is not working (closed). `reauthorize-needed`: Microsoft refused the stored token (revoked, expired, a password change, a policy that needs interaction) or the token is gone (a restore onto
 * another machine); link the account again. `admin-consent-required`: the tenant needs an administrator's consent, blocks the app or denies the mailbox read; forwarding or copying mail into `save@` stays the path.
 * `client-rejected`: Microsoft does not know the app registration (its client id) or refused it. `folder-not-found` and `category-not-found`: the watched folder no longer exists, or Outlook has no such category.
 * `secret-unreadable`: the stored token could not be read. `rate-limited` and `unavailable`: Microsoft said slow down, or was unreachable.
 */
export const GRAPH_CONNECTION_ERRORS = [
  'reauthorize-needed', 'admin-consent-required', 'client-rejected', 'folder-not-found', 'category-not-found', 'secret-unreadable', 'rate-limited', 'unavailable', 'internal',
] as const;
export type GraphConnectionError = (typeof GRAPH_CONNECTION_ERRORS)[number];

/** Why the Teams self-chat is not being read (closed; it never stops the mail poll). */
export const GRAPH_TEAMS_ERRORS = ['teams-chat-not-found', 'teams-forbidden', 'teams-unavailable'] as const;
export type GraphTeamsError = (typeof GRAPH_TEAMS_ERRORS)[number];

/** `category` is the category-only watch (no folder). `initial` is the first delta walk of the chosen folder and `resync` a restart after Microsoft dropped the delta token. */
export const GRAPH_POLL_MODES = ['initial', 'incremental', 'resync', 'category'] as const;
export type GraphPollMode = (typeof GRAPH_POLL_MODES)[number];
export const GRAPH_POLL_OUTCOMES = ['ok', 'partial', 'backoff', 'error', 'busy', 'disabled'] as const;
export type GraphPollOutcome = (typeof GRAPH_POLL_OUTCOMES)[number];

const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });

export const GraphPollCounts = Type.Object(
  {
    mode: strEnum(GRAPH_POLL_MODES),
    /** Mail messages added to the library (a new note, or a section added to the thread's note). */
    captured: Type.Integer({ minimum: 0 }),
    /** Mail messages the library already held (a replay or the same Message-ID): nothing was added. */
    duplicates: Type.Integer({ minimum: 0 }),
    skipped: Type.Integer({ minimum: 0 }),
    failed: Type.Integer({ minimum: 0 }),
    /** Teams self-chat messages added as notes. */
    teams: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);
export type GraphPollCounts = Static<typeof GraphPollCounts>;

const Instant = Type.Union([Type.String({ minLength: 1, maxLength: 40 }), Type.Null()]);
const NullableText = (max: number) => Type.Union([Type.String({ minLength: 1, maxLength: max }), Type.Null()]);

export const GraphConnection = Type.Object(
  {
    id: Type.String({ pattern: SAVESPHERE_ID_PATTERN }),
    provider: Type.Literal('microsoft'),
    /** The linked address with its local part masked (`a***@outlook.com`); the Hub keeps only a hash of the account. */
    accountHint: Type.String({ minLength: 1, maxLength: 320 }),
    accountKind: strEnum(GRAPH_ACCOUNT_KINDS),
    /** The tenant the account belongs to (the consumer tenant for a personal account); a captured item's source is `work:<tenantId>` or `personal`. */
    tenantId: Type.String({ minLength: 1, maxLength: 64 }),
    authority: strEnum(GRAPH_AUTHORITIES),
    /** The owner's own app registration (an identifier, not a secret). */
    clientId: Type.String({ minLength: 1, maxLength: 64 }),
    folderId: NullableText(GRAPH_FOLDER_ID_MAX),
    folderName: NullableText(256),
    category: NullableText(GRAPH_CATEGORY_MAX),
    teams: Type.Boolean(),
    /** True for a work or school account whose consent included `Chat.Read`: only then can Teams be turned on. */
    teamsAvailable: Type.Boolean(),
    teamsError: Type.Union([strEnum(GRAPH_TEAMS_ERRORS), Type.Null()]),
    /** True when the owner acknowledged the employer-policy reminder for this (employer) connection. */
    employerPolicyAcknowledged: Type.Boolean(),
    enabled: Type.Boolean(),
    state: strEnum(GRAPH_CONNECTION_STATES),
    lastError: Type.Union([strEnum(GRAPH_CONNECTION_ERRORS), Type.Null()]),
    lastPolledAt: Instant,
    lastSucceededAt: Instant,
    nextPollAt: Instant,
    linkedAt: Type.String({ minLength: 1, maxLength: 40 }),
    lastCounts: Type.Union([GraphPollCounts, Type.Null()]),
  },
  { additionalProperties: false },
);
export type GraphConnection = Static<typeof GraphConnection>;

export const GraphConnectionsResponse = Type.Object(
  {
    connections: Type.Array(GraphConnection, { maxItems: GRAPH_CONNECTIONS_MAX }),
    /** The redirect URI to register on the app registration before linking ("Mobile and desktop applications", a public client); null while the Hub has no public address. */
    redirectUri: Type.Union([Type.String({ minLength: 1, maxLength: 512 }), Type.Null()]),
    defaultFolder: Type.String({ minLength: 1, maxLength: 64 }),
    pollIntervalMinutes: Type.Integer({ minimum: 1 }),
    maxConnections: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
);
export type GraphConnectionsResponse = Static<typeof GraphConnectionsResponse>;

/** A well-known folder name (`inbox`) or a Graph folder id. */
export const GRAPH_FOLDER_ID_PATTERN = String.raw`^[A-Za-z0-9_=+./-]{1,512}$`;
/** A category name as Outlook allows it: printable text without control characters, no leading or trailing space. */
export const GRAPH_CATEGORY_PATTERN = String.raw`^[^\x00-\x1f\x7f\s](?:[^\x00-\x1f\x7f]*[^\x00-\x1f\x7f\s])?$`;
const FolderId = Type.String({ minLength: 1, maxLength: GRAPH_FOLDER_ID_MAX, pattern: GRAPH_FOLDER_ID_PATTERN });
const Category = Type.String({ minLength: 1, maxLength: GRAPH_CATEGORY_MAX, pattern: GRAPH_CATEGORY_PATTERN });
const ClientId = Type.String({ minLength: 8, maxLength: 64, pattern: '^[A-Za-z0-9._-]+$' });

/**
 * The consent start. `folderId` defaults to the Inbox and `category` to none (a category with no folder watches the whole mailbox for it; both together read the folder and keep only that category).
 * `includeExisting` says whether the first poll captures what is already there (default: yes, except for the Inbox, where the first poll starts from now). `teams: true` also asks for `Chat.Read` and is
 * only allowed with the `organizations` authority. `acknowledgedEmployerPolicy` must be `true` for every authority but `consumers`.
 */
export const GraphConsentRequest = Type.Object(
  {
    clientId: ClientId,
    authority: strEnum(GRAPH_AUTHORITIES),
    acknowledgedEmployerPolicy: Type.Optional(Type.Boolean()),
    folderId: Type.Optional(FolderId),
    category: Type.Optional(Category),
    includeExisting: Type.Optional(Type.Boolean()),
    teams: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);
export type GraphConsentRequest = Static<typeof GraphConsentRequest>;

export const GraphConsentStart = Type.Object(
  {
    pendingId: Type.String({ minLength: 32, maxLength: 32 }),
    authorizationUrl: Type.String({ minLength: 1, maxLength: 4096 }),
    redirectUri: Type.String({ minLength: 1, maxLength: 512 }),
    expiresAt: Type.String({ minLength: 1, maxLength: 40 }),
  },
  { additionalProperties: false },
);
export type GraphConsentStart = Static<typeof GraphConsentStart>;

/** Why a consent did not complete (closed). The first group is the callback's own; then Microsoft's OAuth error names and the Hub's own steps. `admin-consent-required`: the tenant needs an administrator, or blocks the app. */
export const GRAPH_CONSENT_FAILURES = [
  'declined', 'provider-error', 'no-code',
  'admin-consent-required', 'client-not-public', 'invalid_request', 'invalid_client', 'invalid_grant', 'unauthorized_client', 'unsupported_grant_type', 'invalid_scope', 'access_denied',
  'interaction_required', 'consent_required', 'login_required', 'unknown',
  'no-refresh-token', 'scope-refused', 'invalid-response', 'unreachable', 'profile-failed', 'store-failed', 'limit-reached', 'folder-not-found', 'account-mismatch',
] as const;
export type GraphConsentFailure = (typeof GRAPH_CONSENT_FAILURES)[number];

export const GRAPH_CONSENT_STATES = ['waiting', 'authorized', 'failed', 'expired', 'unknown'] as const;
export type GraphConsentState = (typeof GRAPH_CONSENT_STATES)[number];

export const GraphConsentStatus = Type.Object(
  {
    state: strEnum(GRAPH_CONSENT_STATES),
    reason: Type.Union([strEnum(GRAPH_CONSENT_FAILURES), Type.Null()]),
    /** The connection the finished consent made or refreshed. */
    connectionId: Type.Union([Type.String({ pattern: SAVESPHERE_ID_PATTERN }), Type.Null()]),
  },
  { additionalProperties: false },
);
export type GraphConsentStatus = Static<typeof GraphConsentStatus>;
export const GraphConsentParams = Type.Object({ pendingId: Type.String({ pattern: '^[0-9a-f]{32}$' }) });
export const GraphConnectionParams = Type.Object({ id: Type.String({ pattern: SAVESPHERE_ID_PATTERN }) });

/** The new watch: at least one of `folderId` and `category` (the other is cleared when it is `null`). */
export const GraphWatchRequest = Type.Object(
  {
    folderId: Type.Union([FolderId, Type.Null()]),
    category: Type.Union([Category, Type.Null()]),
    includeExisting: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);
export type GraphWatchRequest = Static<typeof GraphWatchRequest>;

export const GraphTeamsRequest = Type.Object({ enabled: Type.Boolean(), includeExisting: Type.Optional(Type.Boolean()) }, { additionalProperties: false });
export type GraphTeamsRequest = Static<typeof GraphTeamsRequest>;

export const GraphEnabledRequest = Type.Object({ enabled: Type.Boolean() }, { additionalProperties: false });
export type GraphEnabledRequest = Static<typeof GraphEnabledRequest>;

export const GRAPH_FOLDERS_MAX = 200;
export const GraphFolder = Type.Object(
  {
    id: Type.String({ minLength: 1, maxLength: GRAPH_FOLDER_ID_MAX }),
    name: Type.String({ minLength: 1, maxLength: 256 }),
    /** Null for a top-level folder. */
    parentId: NullableText(GRAPH_FOLDER_ID_MAX),
    totalItems: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);
export type GraphFolder = Static<typeof GraphFolder>;

export const GraphFoldersResponse = Type.Object(
  {
    folders: Type.Array(GraphFolder, { maxItems: GRAPH_FOLDERS_MAX }),
    /** True when the mailbox has more folders than were listed. */
    truncated: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type GraphFoldersResponse = Static<typeof GraphFoldersResponse>;

export const GraphConnectionPollResponse = Type.Object(
  {
    connection: GraphConnection,
    outcome: strEnum(GRAPH_POLL_OUTCOMES),
    /** Null when nothing ran (`busy` or `disabled`). */
    counts: Type.Union([GraphPollCounts, Type.Null()]),
  },
  { additionalProperties: false },
);
export type GraphConnectionPollResponse = Static<typeof GraphConnectionPollResponse>;

export const GraphConnectionRemoveResponse = Type.Object({ removed: Type.Literal(true) }, { additionalProperties: false });
export type GraphConnectionRemoveResponse = Static<typeof GraphConnectionRemoveResponse>;

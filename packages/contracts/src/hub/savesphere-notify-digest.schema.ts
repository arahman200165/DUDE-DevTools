import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_NOTIFICATIONS_PATH, SaveSphereNotifyPreferences } from './savesphere-notify.schema.js';
import { SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';

/**
 * The email digest (32-SS5, Milestone 1041, PD-260, PD-263, PD-264). A daily or weekly email the Hub sends through the owner's OWN connected Gmail or Microsoft 365 account, to that same account's own address, with
 * a FIXED template: four counts (reminders, tasks due, cards due, items to review) and ONE link to the Hub. **No title, no excerpt, no item text** reaches the message, and no owner text reaches a header. Sending needs
 * a SEND scope (`gmail.send`, `Mail.Send`), a separate, explicit, owner-started re-consent per account: never asked with the read scopes, never silently upgraded. An IMAP connection cannot send (`imap-cannot-send`).
 *
 * Credential, route by route: OWNER only (cookie plus CSRF in the browser, owner bearer on desktop); a device token is 403, anything else 401; `Cache-Control: no-store` everywhere. Step-up (a fresh owner
 * confirmation) is required to START the send consent, to REVOKE it and to SEND A TEST (a real email), the same as the other connector changes; reading the state and saving the schedule need only the owner.
 *
 * - `GET  /notifications/digest`          the state: the connected accounts (id, provider, masked address, whether each can send and has the grant), the schedule, the zone, the last send, the next one, the last
 *                                         outcome as a closed code, why it is disabled, and the EXACT fixed text with example counts.
 * - `PUT  /notifications/digest`          the schedule and the account (`enabled`, `cadence`, `time`, `weekday`, `accountId`). Enabling needs a send-granted non-IMAP account and a Hub address; the closed refusal says which.
 * - `POST /notifications/digest/test`     step-up. Sends the same fixed template, with example counts and a "test" line, to the owner's own address now. Always 200: the result carries a closed `code` when it did not send.
 * - `POST /notifications/digest/consent`  step-up. Starts the send re-consent for one connection; the response is the provider's consent URL. Poll the existing connector consent-status route of that provider with `pendingId`.
 * - `POST /notifications/digest/revoke`   step-up. Forgets the send grant (and asks Google to revoke it; Microsoft has no revocation endpoint, so the owner removes it on the app-access page).
 *
 * Audit (counts, ids and closed words only, never an address or content): `savesphere.email-digest-sent`, `savesphere.mail-send-scope-granted`, `savesphere.mail-send-scope-revoked`, and `savesphere.settings-changed` for a schedule change.
 */
export const HUB_SAVESPHERE_NOTIFY_DIGEST_PATH = `${HUB_SAVESPHERE_NOTIFICATIONS_PATH}/digest`;
export const HUB_SAVESPHERE_NOTIFY_DIGEST_TEST_PATH = `${HUB_SAVESPHERE_NOTIFY_DIGEST_PATH}/test`;
export const HUB_SAVESPHERE_NOTIFY_DIGEST_CONSENT_PATH = `${HUB_SAVESPHERE_NOTIFY_DIGEST_PATH}/consent`;
export const HUB_SAVESPHERE_NOTIFY_DIGEST_REVOKE_PATH = `${HUB_SAVESPHERE_NOTIFY_DIGEST_PATH}/revoke`;

/** The OAuth scopes of a send consent. Requested ONLY by the explicit digest consent, never with the read scopes. */
export const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
export const GRAPH_MAIL_SEND_SCOPE = 'Mail.Send';

export const DIGEST_PROVIDERS = ['gmail', 'microsoft', 'imap'] as const;
export type DigestProvider = (typeof DIGEST_PROVIDERS)[number];
/** The providers the Hub can send through. */
export const DIGEST_SEND_PROVIDERS = ['gmail', 'microsoft'] as const;
export type DigestSendProvider = (typeof DIGEST_SEND_PROVIDERS)[number];

/** Why a digest was not sent or cannot be set up (closed). The first group are set-up problems the owner fixes; the second are the provider's answers. */
export const DIGEST_FAILURE_CODES = [
  'no-hub-url', 'no-account', 'account-missing', 'imap-cannot-send', 'send-scope-missing', 'account-mismatch', 'reauthorize-needed', 'client-missing', 'secret-unreadable',
  'rate-limited', 'unavailable', 'timeout', 'rejected', 'internal', 'too-many-failures',
] as const;
export type DigestFailureCode = (typeof DIGEST_FAILURE_CODES)[number];

export const DIGEST_OUTCOMES = ['sent', 'nothing-to-send', 'failed'] as const;
export type DigestOutcome = (typeof DIGEST_OUTCOMES)[number];

const strEnum = <T extends readonly string[]>(values: T) => Type.Unsafe<T[number]>(Type.String({ enum: [...values] }));
const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN });
const Time = Type.String({ pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$', minLength: 5, maxLength: 5 });
const Instant = Type.String({ minLength: 1, maxLength: 40 });

export const SaveSphereDigestAccount = Type.Object({
  id: Id,
  provider: strEnum(DIGEST_PROVIDERS),
  /** A masked address (`a***@example.com`): the Hub keeps no address. */
  accountHint: Type.String({ minLength: 0, maxLength: 320 }),
  /** False for an IMAP connection (`reason: imap-cannot-send`). */
  canSend: Type.Boolean(),
  sendScopeGranted: Type.Boolean(),
  reason: Type.Union([Type.Literal('imap-cannot-send'), Type.Null()]),
}, { additionalProperties: false });
export type SaveSphereDigestAccount = Static<typeof SaveSphereDigestAccount>;

export const SaveSphereDigestState = Type.Object({
  accounts: Type.Array(SaveSphereDigestAccount, { maxItems: 32 }),
  accountId: Type.Union([Id, Type.Null()]),
  schedule: Type.Object({ enabled: Type.Boolean(), cadence: strEnum(['daily', 'weekly'] as const), time: Time, weekday: Type.Integer({ minimum: 1, maximum: 7 }) }, { additionalProperties: false }),
  /** The IANA zone the schedule time is read in (the owner's reminder zone, else the Hub host's). */
  timeZone: Type.String({ minLength: 1, maxLength: 64 }),
  hubUrlConfigured: Type.Boolean(),
  lastSentAt: Type.Union([Instant, Type.Null()]),
  nextAt: Type.Union([Instant, Type.Null()]),
  lastOutcome: Type.Union([Type.Object({ at: Instant, outcome: strEnum(DIGEST_OUTCOMES), code: Type.Union([strEnum(DIGEST_FAILURE_CODES), Type.Null()]) }, { additionalProperties: false }), Type.Null()]),
  /** Why the digest will not send right now (a set-up problem or the breaker), or null. */
  disabledReason: Type.Union([strEnum(DIGEST_FAILURE_CODES), Type.Null()]),
  /** Consecutive failures counted toward the breaker. */
  failures: Type.Integer({ minimum: 0, maximum: 1000 }),
  /** The exact fixed text of a digest, rendered with example counts (the real one differs only in the numbers). */
  preview: Type.Object({ subject: Type.String({ maxLength: 200 }), text: Type.String({ maxLength: 2000 }) }, { additionalProperties: false }),
}, { additionalProperties: false });
export type SaveSphereDigestState = Static<typeof SaveSphereDigestState>;

export const SaveSphereDigestUpdate = Type.Object({
  enabled: Type.Boolean(),
  cadence: strEnum(['daily', 'weekly'] as const),
  time: Time,
  weekday: Type.Integer({ minimum: 1, maximum: 7 }),
  accountId: Type.Union([Id, Type.Null()]),
}, { additionalProperties: false });
export type SaveSphereDigestUpdate = Static<typeof SaveSphereDigestUpdate>;

export const SaveSphereDigestTestResponse = Type.Object({
  sent: Type.Boolean(),
  code: Type.Union([strEnum(DIGEST_FAILURE_CODES), Type.Null()]),
  provider: Type.Union([strEnum(DIGEST_SEND_PROVIDERS), Type.Null()]),
}, { additionalProperties: false });
export type SaveSphereDigestTestResponse = Static<typeof SaveSphereDigestTestResponse>;

export const SaveSphereDigestConsentRequest = Type.Object({ connectionId: Id }, { additionalProperties: false });
export type SaveSphereDigestConsentRequest = Static<typeof SaveSphereDigestConsentRequest>;

export const SaveSphereDigestConsentStart = Type.Object({
  provider: strEnum(DIGEST_SEND_PROVIDERS),
  pendingId: Type.String({ minLength: 32, maxLength: 32 }),
  authorizationUrl: Type.String({ minLength: 1, maxLength: 4096 }),
  redirectUri: Type.String({ minLength: 1, maxLength: 512 }),
  expiresAt: Instant,
}, { additionalProperties: false });
export type SaveSphereDigestConsentStart = Static<typeof SaveSphereDigestConsentStart>;

export const SaveSphereDigestRevokeRequest = SaveSphereDigestConsentRequest;
export type SaveSphereDigestRevokeRequest = Static<typeof SaveSphereDigestConsentRequest>;

export const SaveSphereDigestRevokeResponse = Type.Object({
  revoked: Type.Literal(true),
  /** True when the provider confirmed the revocation; false when only the Hub forgot the grant (always so for Microsoft, which has no revocation endpoint). */
  providerRevoked: Type.Boolean(),
  provider: strEnum(DIGEST_SEND_PROVIDERS),
}, { additionalProperties: false });
export type SaveSphereDigestRevokeResponse = Static<typeof SaveSphereDigestRevokeResponse>;

/** The preferences document, re-exported for the digest section's convenience (the schedule is part of it). */
export type SaveSphereDigestSchedule = SaveSphereNotifyPreferences['digest'];

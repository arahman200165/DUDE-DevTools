import type { DigestFailureCode, DigestSendProvider } from '@dude-devtools/contracts/hub';
import type { SaveSphereActor } from '../context.js';

/**
 * What the email digest (32-SS5, Milestone 1041, PD-260) needs of a mail connector: the EXPLICIT send consent, the send grant and a way to open one account for ONE send. Both the Gmail and the Microsoft Graph connectors implement it;
 * the digest service (`notify/digest/`) sees nothing else of them. IMAP connections have none (they cannot send).
 *
 * The send grant is a SEPARATE refresh token (a second entry of the connector's secret map, never the read token), made only by an owner-started consent that asks for the send scope and nothing else, never together with the
 * read scopes at link time and never by upgrading the read grant silently. Failures are `DigestSendError`s of a closed code: no provider text, token or address in a message.
 */
export class DigestSendError extends Error {
  constructor(readonly code: DigestFailureCode) {
    super(`The digest cannot be sent (${code}).`);
    this.name = 'DigestSendError';
  }
}

/** The secret-map key of a connection's SEND token (the read token's key is the connection id itself). */
export const sendTokenKey = (connectionId: string): string => `send:${connectionId}`;

export interface OpenedMailSend {
  provider: DigestSendProvider;
  /** The account's OWN address as the provider reports it (checked against the connection), the one From and To of a digest. */
  address: string;
  /** A fresh access token for the SEND grant; `forceRefresh` after a 401. */
  getToken(options?: { forceRefresh?: boolean }): Promise<string>;
  /** The provider endpoint base the sender posts under (a fixed constant; a spec seam replaces it with a loopback fake). */
  apiBase: string;
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
}

export interface MailSendConsentStart { pendingId: string; authorizationUrl: string; redirectUri: string; expiresAt: string }

export interface MailSendAccess {
  /** Whether the connection holds a send grant (the secret exists; an unreadable secret store reads as no). */
  hasSendGrant(connectionId: string): boolean;
  /** Starts the explicit send consent (a closed setup error is thrown when the provider client is not set up). The connector's own consent-status route reports the result. */
  startConsent(connectionId: string, actor: SaveSphereActor): MailSendConsentStart;
  /** Forgets the grant and asks the provider to revoke it where it can; audits `savesphere.mail-send-scope-revoked`. */
  revoke(connectionId: string, actor: SaveSphereActor): Promise<{ providerRevoked: boolean }>;
  /** Opens one account for one send: refreshes nothing yet, reads the address, checks it against the connection. */
  open(connectionId: string): Promise<OpenedMailSend>;
}

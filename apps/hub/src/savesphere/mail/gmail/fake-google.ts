import { GMAIL_READONLY_SCOPE } from '@dude-devtools/contracts/hub';
import { GOOGLE_GMAIL_ENDPOINTS } from './gmail-oauth.js';

/**
 * Spec-only stand-in for Google's token endpoint and the Gmail REST API (32-SS3, Milestone 907): one in-memory mailbox behind an injectable `fetch`, so no spec touches the network. It records EVERY
 * request (method, host, path), which is how the specs prove the connector only ever issues `GET` to Gmail, and it can fail on demand (a status per path, a revoked grant, an expired history position).
 * Never imported by production code.
 */
export const FAKE_ACCESS_TOKEN = 'ya29.ACCESS-MARKER-0001';
export const FAKE_REFRESH_TOKEN = '1//REFRESH-MARKER-0001';
export const FAKE_CLIENT_SECRET = 'GOCSPX-CLIENT-SECRET-MARKER';
/** The SEND grant (Milestone 1041): its own refresh and access tokens, issued only for the code `send-code-ok`. */
export const FAKE_SEND_REFRESH_TOKEN = '1//SEND-REFRESH-MARKER-0001';
export const FAKE_SEND_ACCESS_TOKEN = 'ya29.SEND-ACCESS-MARKER-0001';
export const SEND_PATH = '/gmail/v1/users/me/messages/send';

export interface FakeMessage { id: string; threadId: string; labelIds: string[]; raw: Uint8Array; sizeEstimate?: number }
export interface FakeRequest { method: string; host: string; path: string; query: URLSearchParams; body: string | null }
interface HistoryRecord { id: number; messagesAdded?: FakeMessage[]; labelsAdded?: Array<{ message: FakeMessage; labelIds: string[] }> }

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export class FakeGoogle {
  readonly requests: FakeRequest[] = [];
  email = 'owner@example.test';
  /** A user label named `SaveSphere` exists by default; tests add or rename. */
  labels: Array<{ id: string; name: string; type: 'system' | 'user' }> = [
    { id: 'INBOX', name: 'INBOX', type: 'system' }, { id: 'Label_7', name: 'SaveSphere', type: 'user' }, { id: 'Label_9', name: 'Other', type: 'user' },
  ];
  readonly messages = new Map<string, FakeMessage>();
  private readonly history: HistoryRecord[] = [];
  private historyCounter = 1000;
  private idCounter = 0;
  /** History positions at or below this are gone (Gmail answers 404). */
  minHistory = 0;
  /** The refresh token Google accepts; `null` = revoked (`invalid_grant`). */
  validRefreshToken: string | null = FAKE_REFRESH_TOKEN;
  /** Scopes the code exchange reports (default exactly the read-only scope). */
  grantedScope = GMAIL_READONLY_SCOPE;
  returnRefreshToken = true;
  revoked: string[] = [];
  revokeStatus = 200;
  /** The send consent (Milestone 1041): the scopes the exchange reports, the address its id token names, whether the send refresh token still works, and every message `messages.send` received. */
  sendGrantedScope = 'https://www.googleapis.com/auth/gmail.send openid https://www.googleapis.com/auth/userinfo.email';
  sendEmail: string | null = 'owner@example.test';
  sendRefreshValid = true;
  readonly sent: Array<{ authorization: string | null; raw: string }> = [];
  /** `path prefix -> statuses` consumed one per matching request (a status of 0 is a network error). Body defaults to `{}`; `reasons` become the error reasons. */
  readonly failures = new Map<string, Array<{ status: number; reason?: string }>>();
  /** When set, a request to this path waits for the promise first (concurrency specs). */
  gate: { path: string; promise: Promise<void> } | null = null;

  get historyId(): string { return String(this.historyCounter); }
  private bump(): number { this.historyCounter += 1; return this.historyCounter; }

  newId(prefix = 'm'): string { this.idCounter += 1; return `${prefix}${this.idCounter.toString(16).padStart(6, '0')}`; }

  /** A new message arrives (`messageAdded` in the history). */
  addMessage(input: { threadId: string; labelIds?: string[]; raw: Uint8Array; id?: string; sizeEstimate?: number }): FakeMessage {
    const message: FakeMessage = { id: input.id ?? this.newId(), threadId: input.threadId, labelIds: [...(input.labelIds ?? ['INBOX'])], raw: input.raw, ...(input.sizeEstimate === undefined ? {} : { sizeEstimate: input.sizeEstimate }) };
    this.messages.set(message.id, message);
    this.history.push({ id: this.bump(), messagesAdded: [message] });
    return message;
  }

  /** The owner applies a label to a message (`labelAdded`). */
  addLabel(messageId: string, labelId: string): void {
    const message = this.messages.get(messageId)!;
    if (!message.labelIds.includes(labelId)) message.labelIds.push(labelId);
    this.history.push({ id: this.bump(), labelsAdded: [{ message, labelIds: [labelId] }] });
  }

  /** Gmail forgets every history position up to now. */
  expireHistory(): void { this.minHistory = this.historyCounter + 1; this.bump(); }

  requestsTo(host: string): FakeRequest[] { return this.requests.filter((r) => r.host === host); }
  gmailRequests(): FakeRequest[] { return this.requestsTo('gmail.googleapis.com'); }

  private take(path: string): { status: number; reason?: string } | undefined {
    for (const [prefix, queue] of this.failures) if (path.startsWith(prefix) && queue.length > 0) return queue.shift();
    return undefined;
  }

  readonly fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? init.body : null;
    const request: FakeRequest = { method, host: url.host, path: url.pathname, query: url.searchParams, body };
    this.requests.push(request);
    if (init?.redirect !== undefined && init.redirect !== 'error' && init.redirect !== 'manual') throw new Error('redirects must never be followed');
    if (url.host === 'oauth2.googleapis.com') return this.oauth(request);
    if (url.host !== 'gmail.googleapis.com') throw new Error(`unexpected host ${url.host}`);
    if (this.gate !== null && url.pathname.endsWith(this.gate.path)) await this.gate.promise;
    const failure = this.take(url.pathname);
    if (failure !== undefined) {
      if (failure.status === 0) throw new TypeError('fetch failed');
      return json(failure.status, { error: { code: failure.status, message: 'Marker error text that must never be kept: subject Subject-MARKER', ...(failure.reason === undefined ? {} : { errors: [{ reason: failure.reason }] }) } });
    }
    const authorization = (init?.headers as Record<string, string> | undefined)?.authorization;
    if (url.pathname === SEND_PATH) {
      if (method !== 'POST' || authorization !== `Bearer ${FAKE_SEND_ACCESS_TOKEN}`) return json(401, { error: { code: 401, message: 'Invalid Credentials' } });
      this.sent.push({ authorization: authorization ?? null, raw: (JSON.parse(body ?? '{}') as { raw?: string }).raw ?? '' });
      return json(200, { id: this.newId('s'), threadId: this.newId('t'), labelIds: ['SENT'] });
    }
    if (authorization !== `Bearer ${FAKE_ACCESS_TOKEN}`) return json(401, { error: { code: 401, message: 'Invalid Credentials' } });
    return this.gmail(request);
  };

  private oauth(request: FakeRequest): Response {
    const form = new URLSearchParams(request.body ?? '');
    if (request.path === '/revoke') { this.revoked.push(form.get('token') ?? ''); return json(this.revokeStatus, {}); }
    if (request.method !== 'POST' || request.path !== '/token') return json(404, {});
    if (form.get('client_secret') !== FAKE_CLIENT_SECRET) return json(401, { error: 'invalid_client' });
    if (form.get('grant_type') === 'authorization_code' && form.get('code') === 'send-code-ok') {
      if ((form.get('code_verifier') ?? '').length < 43) return json(400, { error: 'invalid_grant' });
      const idToken = this.sendEmail === null ? {} : { id_token: `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify({ email: this.sendEmail, email_verified: true })).toString('base64url')}.sig` };
      return json(200, { access_token: FAKE_SEND_ACCESS_TOKEN, expires_in: 3599, token_type: 'Bearer', scope: this.sendGrantedScope, refresh_token: FAKE_SEND_REFRESH_TOKEN, ...idToken });
    }
    if (form.get('grant_type') === 'authorization_code') {
      if (form.get('code') !== 'code-ok' || (form.get('code_verifier') ?? '').length < 43) return json(400, { error: 'invalid_grant' });
      return json(200, {
        access_token: FAKE_ACCESS_TOKEN, expires_in: 3599, token_type: 'Bearer', scope: this.grantedScope, ...(this.returnRefreshToken ? { refresh_token: FAKE_REFRESH_TOKEN } : {}),
      });
    }
    if (form.get('grant_type') === 'refresh_token' && form.get('refresh_token') === FAKE_SEND_REFRESH_TOKEN) {
      if (!this.sendRefreshValid) return json(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
      return json(200, { access_token: FAKE_SEND_ACCESS_TOKEN, expires_in: 3599, token_type: 'Bearer' });
    }
    if (form.get('grant_type') === 'refresh_token') {
      if (this.validRefreshToken === null || form.get('refresh_token') !== this.validRefreshToken) return json(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
      return json(200, { access_token: FAKE_ACCESS_TOKEN, expires_in: 3599, token_type: 'Bearer' });
    }
    return json(400, { error: 'unsupported_grant_type' });
  }

  private gmail(request: FakeRequest): Response {
    const { path, query } = request;
    const base = '/gmail/v1/users/me';
    const ref = (m: FakeMessage) => ({ id: m.id, threadId: m.threadId, labelIds: [...m.labelIds] });
    if (!path.startsWith(`${base}/`)) return json(404, {});
    const rest = path.slice(base.length);
    if (rest === '/profile') return json(200, { emailAddress: this.email, messagesTotal: this.messages.size, threadsTotal: 1, historyId: this.historyId });
    if (rest === '/labels') return json(200, { labels: this.labels });
    if (rest === '/history') {
      const start = Number(query.get('startHistoryId'));
      if (!(start >= this.minHistory)) return json(404, { error: { code: 404, message: 'Requested entity was not found.' } });
      const max = Number(query.get('maxResults') ?? '100');
      const after = this.history.filter((h) => h.id > start);
      const page = after.slice(0, max);
      return json(200, {
        ...(page.length === 0 ? {} : { history: page.map((h) => ({ id: String(h.id), ...(h.messagesAdded ? { messagesAdded: h.messagesAdded.map((m) => ({ message: ref(m) })) } : {}), ...(h.labelsAdded ? { labelsAdded: h.labelsAdded.map((l) => ({ message: ref(l.message), labelIds: l.labelIds })) } : {}) })) }),
        ...(after.length > page.length ? { nextPageToken: `p${page.length}` } : {}), historyId: this.historyId,
      });
    }
    if (rest === '/messages') {
      const label = query.get('labelIds') ?? '';
      const max = Number(query.get('maxResults') ?? '100');
      const offset = Number((query.get('pageToken') ?? 'o0').slice(1));
      const all = [...this.messages.values()].filter((m) => m.labelIds.includes(label));
      const page = all.slice(offset, offset + max);
      return json(200, { ...(page.length === 0 ? {} : { messages: page.map((m) => ({ id: m.id, threadId: m.threadId })) }), ...(offset + max < all.length ? { nextPageToken: `o${offset + max}` } : {}) });
    }
    const thread = /^\/threads\/([^/]+)$/.exec(rest);
    if (thread !== null) {
      const id = decodeURIComponent(thread[1]!);
      const messages = [...this.messages.values()].filter((m) => m.threadId === id);
      if (messages.length === 0) return json(404, { error: { code: 404, message: 'Requested entity was not found.' } });
      return json(200, { id, messages: messages.map((m) => ({ ...ref(m), sizeEstimate: m.sizeEstimate ?? m.raw.byteLength })) });
    }
    const message = /^\/messages\/([^/]+)$/.exec(rest);
    if (message !== null) {
      const found = this.messages.get(decodeURIComponent(message[1]!));
      if (found === undefined) return json(404, { error: { code: 404, message: 'Requested entity was not found.' } });
      return json(200, { ...ref(found), raw: Buffer.from(found.raw).toString('base64url'), sizeEstimate: found.sizeEstimate ?? found.raw.byteLength });
    }
    return json(404, {});
  }
}

export const GMAIL_HOST = new URL(GOOGLE_GMAIL_ENDPOINTS.apiBase).host;

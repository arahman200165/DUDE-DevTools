import { createHash } from 'node:crypto';
import { CAPTURE_TEXT_MAX_BYTES, deriveCaptureKey } from '@dude-devtools/savesphere';
import {
  GRAPH_CATEGORY_PATTERN, GRAPH_CONNECTIONS_MAX, GRAPH_CONSENT_FAILURES, GRAPH_DEFAULT_FOLDER, GRAPH_FOLDERS_MAX, GRAPH_FOLDER_ID_PATTERN, GRAPH_POLL_INTERVAL_MINUTES, HUB_SAVESPHERE_GRAPH_CALLBACK_PATH,
} from '@dude-devtools/contracts/hub';
import type {
  GraphAccountKind, GraphConnection, GraphConnectionError, GraphConnectionPollResponse, GraphConnectionRemoveResponse, GraphConnectionsResponse, GraphConsentFailure, GraphConsentRequest, GraphConsentStart, GraphConsentStatus,
  GraphFolder, GraphFoldersResponse, GraphPollCounts, GraphPollMode, GraphPollOutcome, GraphTeamsError, GraphTeamsRequest, GraphWatchRequest, SaveSphereErrorReason,
} from '@dude-devtools/contracts/hub';
import { createOAuthAuthorizations } from '../../../hub/oauth-authorization.js';
import type { OAuthAuthorizations } from '../../../hub/oauth-authorization.js';
import type { CaptureService } from '../../capture/capture-service.js';
import { SYSTEM_ACTOR, SaveSphereError, auditEvent, commit, iso } from '../../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../../context.js';
import type { MailCaptureService } from '../mail-capture-service.js';
import { maskAddress } from '../gmail/gmail-store.js';
import { GraphApiError, createGraphClient } from './graph-client.js';
import type { GraphChatMessage, GraphClient, GraphMailItem } from './graph-client.js';
import { GRAPH_SEND_CONSENT_SCOPES, MICROSOFT_GRAPH_ENDPOINTS, accountKindOf, buildGraphAuthorizationUrl, classifyGraphCallbackError, exchangeGraphCode, exchangeGraphSendCode, graphScopes, refreshGraphAccessToken } from './graph-oauth.js';
import type { GraphEndpoints, GraphFetch } from './graph-oauth.js';
import { createGraphStore, graphAccountHashOf } from './graph-store.js';
import type { GraphConnectionRow, GraphStore } from './graph-store.js';
import { DigestSendError, sendTokenKey } from '../mail-send-access.js';
import type { MailSendAccess } from '../mail-send-access.js';

/**
 * The Microsoft Graph connector (32-SS3, Milestone 908, PD-192): delegated, read-only consent per linked Microsoft account (a personal account or an employer tenant, each through the owner's OWN app
 * registration), and a poll that captures ONE watched Outlook folder or category into the mail pipeline and, for a work or school account that turned it on, the Teams self-chat.
 *
 * **Read-only, by construction.** Every Graph call is a `GET` (`graph-client.ts` has no other verb) and the scopes are delegated reads: the Hub never moves, deletes, marks or sends. Microsoft has no token
 * revocation endpoint, so removing a connection deletes the stored token and leaves the app-access page of the owner's account as the place to revoke the grant.
 *
 * **What a poll does.** It refreshes an access token (Microsoft rotates the refresh token: the new one is stored first), then
 * - FOLDER watch (`folder_id`, optionally with `category`): the folder's message delta (`/me/mailFolders/{id}/messages/delta`). The first walk captures what the folder holds (or what is newer than `since_at`),
 *   a later poll reads from the stored delta link, a walk that stopped at a cap resumes from the stored next link, and a 410 (the delta token expired) is a bounded re-walk deduplicated by receipt and
 *   Message-ID. When a category is also chosen a delta item is kept only when its `categories` has it (a category cannot be a server-side delta filter);
 * - CATEGORY-only watch: `GET /me/messages?$filter=...categories/any(...)` ordered by `lastModifiedDateTime` from a stored high-water mark (so a category applied to an OLD message is still seen);
 * - each message is read as raw MIME (`/me/messages/{id}/$value`) and handed to `MailCaptureService.captureRaw` (channel `graph-mail`, source id `<account ref>:<message id>`, account `work:<tenant>` or
 *   `personal`); threads form by References and In-Reply-To there, and the same Message-ID by another channel is `seen-again`. Message ids are immutable ids (they survive a move);
 * - TEAMS self-chat (work or school accounts that consented to `Chat.Read` and turned it on): the chat `48:notes`, else the one-on-one chat whose only member is the owner, read newest first by
 *   `lastModifiedDateTime` above a stored high-water mark; each message becomes a note through `CaptureService.capture` (channel `teams`, a stable key per message id). A Teams failure sets `teams_error` and
 *   never stops the mail poll. A personal account can never turn Teams on (`teams-not-supported`).
 *
 * **Trust.** The owner's OWN mailbox: no sender allowlist and no DKIM apply. The content is still hostile: raw MIME goes through the same parse worker and sanitising converter as every other mail.
 *
 * **Employer tenants.** Connecting needs `acknowledgedEmployerPolicy: true` (every authority but `consumers`); the capture source is `work:<tenant id>`. An administrator's refusal (AADSTS65001, 90094, 53003 and
 * relatives, or a 403 on the mailbox) is the closed `admin-consent-required`: forwarding or copying into `save@` stays the path.
 *
 * **Bounds.** Per run at most `GRAPH_RUN_MESSAGE_CAP` raw messages, `GRAPH_RUN_CALL_CAP` calls and `GRAPH_RUN_PAGE_CAP` pages, and `GRAPH_RUN_TEAMS_CAP` Teams messages; a run that hits a cap ends `partial` and carries on at
 * the next poll from a position that never skips unfinished work (captured messages are skipped by their receipts). 429 and 5xx (after the client's own `Retry-After` handling) and network errors back off (5
 * minutes doubling to an hour). **Audit and logs.** `savesphere.mail-connection-changed` and `savesphere.mail-connector-polled` (the Gmail events, with `provider: microsoft`): connection ids, closed words and
 * counts only, never a token, a message id, a subject, an address or a tenant. No log line is written here.
 */
export const GRAPH_RUN_MESSAGE_CAP = 50;
export const GRAPH_RUN_CALL_CAP = 150;
export const GRAPH_RUN_PAGE_CAP = 20;
export const GRAPH_RUN_TEAMS_CAP = 100;
/** Messages one delta or category page asks for. */
export const GRAPH_PAGE_SIZE = 25;
/** Chat pages one run reads (50 messages each) before it processes what it has. */
export const GRAPH_TEAMS_PAGE_CAP = 40;
export const GRAPH_BACKOFF_BASE_MS = GRAPH_POLL_INTERVAL_MINUTES * 60_000;
export const GRAPH_BACKOFF_MAX_MS = 60 * 60_000;

/** The refresh tokens (`secrets/mail-microsoft-store.ts`), structurally: `auth/` and `server/` never import the secret store. */
export interface GraphSecrets {
  getToken(connectionId: string): string | null;
  putToken(connectionId: string, token: string): void;
  deleteToken(connectionId: string): boolean;
}

export interface GraphConnectorDeps {
  /** The mail pipeline (needs its parser). Without it a mail poll reports `internal`. */
  mail: Pick<MailCaptureService, 'captureRaw'> | undefined;
  /** The capture service the Teams messages become notes through. Without it Teams reports `teams-unavailable`. */
  capture: Pick<CaptureService, 'capture'> | undefined;
  /** The Hub's public origin (the redirect URI is `<origin>/api/v1/savesphere/mail/microsoft/callback`); undefined while there is none. Re-read per call. */
  origin: () => string | undefined;
  secrets: GraphSecrets;
  /** Microsoft's login and Graph hosts. Specs inject a fake. */
  fetch?: GraphFetch;
  endpoints?: GraphEndpoints;
  /** Records that the `savesphere.mail.microsoft` purpose is (not) expected, so a restore shows `needsReentry`. */
  markSecretExpected?: (expected: boolean) => void;
  caps?: Partial<{ messages: number; calls: number; pages: number; teams: number }>;
  /** Spec seams for the client's throttle handling. */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

/** A refusal the route answers with a closed reason (`SAVESPHERE_ERROR_REASONS`). */
export class GraphRefusal extends Error {
  constructor(readonly status: 400 | 409, readonly reason: SaveSphereErrorReason, message: string) {
    super(message);
    this.name = 'GraphRefusal';
  }
}

/**
 * What the import framework needs of a connection (Milestone 918, OneNote and Teams through Graph): the same delegated, read-only token and client the poll uses, opened for one slice of an import job.
 * `describe` is a database read (no token); `open` refreshes the access token (the rotated refresh token is stored first, exactly as for a poll) and returns a client over it. Failures are the closed
 * `GraphImportAccessError` kinds, never Microsoft text. The client is read only like every Graph client (a spec records the verbs).
 */
export type GraphImportAccessFailure = 'connection-missing' | 'reauthorize-needed' | 'admin-consent-required' | 'client-rejected' | 'secret-unreadable' | 'unavailable';

export class GraphImportAccessError extends Error {
  constructor(readonly kind: GraphImportAccessFailure) {
    super(`The Microsoft connection cannot be used (${kind}).`);
    this.name = 'GraphImportAccessError';
  }
}

export interface GraphImportConnection {
  id: string;
  accountKind: GraphAccountKind;
  /** A work or school account that granted `Chat.Read`: the Teams self-chat can be read. */
  teamsAvailable: boolean;
  /** A stable, non-reversible reference of the Microsoft account (the connection's account hash): it names the Teams note, so relinking the same account keeps one note. */
  accountHash: string;
}

export interface GraphImportAccess {
  describe(connectionId: string): GraphImportConnection | undefined;
  /** `wrapFetch` wraps ONLY the calls to Graph (the throttle), never the token endpoint; `maxRetries: 0` leaves a 429 to the caller's own backoff. */
  open(connectionId: string, options?: { wrapFetch?: (base: GraphFetch) => GraphFetch; maxRetries?: number }): Promise<GraphClient>;
}

export interface GraphPollRunResult { outcome: GraphPollOutcome; counts: GraphPollCounts | null }

export interface GraphConnector {
  list(): GraphConnectionsResponse;
  startConsent(input: GraphConsentRequest, actor: SaveSphereActor): GraphConsentStart;
  consentStatus(pendingId: string): GraphConsentStatus;
  /** The in-memory authorization the callback route spends. */
  readonly authorizations: OAuthAuthorizations;
  /** The explicit SEND consent and grant of the email digest (Milestone 1041). The read link never asks for it. */
  readonly send: MailSendAccess;
  listFolders(id: string): Promise<GraphFoldersResponse>;
  setWatch(id: string, watch: GraphWatchRequest, actor: SaveSphereActor): GraphConnection;
  setTeams(id: string, request: GraphTeamsRequest, actor: SaveSphereActor): GraphConnection;
  setEnabled(id: string, enabled: boolean, actor: SaveSphereActor): GraphConnection;
  remove(id: string, actor: SaveSphereActor): Promise<GraphConnectionRemoveResponse>;
  /** "Poll now": one run of the same code the job runs. */
  pollNow(id: string, actor: SaveSphereActor): Promise<GraphConnectionPollResponse>;
  /** The access the import framework uses for OneNote and the Teams self-chat (Milestone 918). */
  readonly importAccess: GraphImportAccess;
  /** The scheduled sweep: every enabled connection that is due, one after another. */
  pollDue(signal?: AbortSignal): Promise<{ polled: number; attention: boolean }>;
}

interface SyncCursor {
  mode: 'initial' | 'incremental' | 'resync';
  /** The next link of the walk's last finished page. */
  next: string;
}

const readCursor = (json: string | null): SyncCursor | null => {
  if (json === null) return null;
  try {
    const v = JSON.parse(json) as Record<string, unknown>;
    return (v['mode'] === 'initial' || v['mode'] === 'incremental' || v['mode'] === 'resync') && typeof v['next'] === 'string' ? { mode: v['mode'], next: v['next'] } : null;
  } catch { return null; }
};

/** A run ended early on purpose or on an error that decides the connection's state. */
class RunStop extends Error {
  constructor(readonly kind: 'partial' | GraphConnectionError) { super(kind); this.name = 'RunStop'; }
}

const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const ID_PATTERN = new RegExp(GRAPH_FOLDER_ID_PATTERN);
const CATEGORY_PATTERN = new RegExp(GRAPH_CATEGORY_PATTERN);

const errorOfApi = (error: GraphApiError): GraphConnectionError =>
  error.kind === 'unauthorized' ? 'reauthorize-needed'
    : error.kind === 'forbidden' ? 'admin-consent-required'
      : error.kind === 'rate-limited' ? 'rate-limited'
        : error.kind === 'unavailable' || error.kind === 'invalid-response' || error.kind === 'gone' ? 'unavailable'
          : 'internal';

const teamsErrorOfApi = (error: GraphApiError): GraphTeamsError =>
  error.kind === 'forbidden' ? 'teams-forbidden' : error.kind === 'not-found' ? 'teams-chat-not-found' : 'teams-unavailable';

const TRANSIENT: ReadonlySet<GraphConnectionError> = new Set(['rate-limited', 'unavailable', 'internal']);
/** The sweep leaves these alone until the owner links again; "Poll now" still works. */
const SWEEP_SKIPS: ReadonlySet<GraphConnectionError> = new Set(['reauthorize-needed', 'client-rejected']);

/** Removes `<...>` tags with `indexOf` (linear, unlike `/<[^>]*>/g` on a run of `<`), repeating while a pass still removed something so `<<b>script>` cannot leave a tag behind. A `<` with no closing `>` stays. */
function stripTags(html: string): string {
  let text = html;
  for (let pass = 0; pass < 8; pass++) {
    let out = '';
    let i = 0;
    for (;;) {
      const lt = text.indexOf('<', i);
      const gt = lt < 0 ? -1 : text.indexOf('>', lt + 1);
      if (gt < 0) { out += text.slice(i); break; }
      out += text.slice(i, lt);
      i = gt + 1;
    }
    if (out === text) break;
    text = out;
  }
  return text;
}

/** A Teams message body as plain text: tags removed, block ends become line breaks, entities decoded. The result is capture text (read as Markdown by the capture service), capped at its byte limit. */
export function chatBodyText(message: Pick<GraphChatMessage, 'contentType' | 'content'>): string {
  let text = message.content;
  if (message.contentType === 'html') {
    text = stripTags(text.replace(/<(br|\/p|\/div|\/li|\/h[1-6])\b[^>]*>/gi, '\n'))
      .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  }
  text = text.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const bytes = Buffer.from(text, 'utf8');
  return bytes.byteLength <= CAPTURE_TEXT_MAX_BYTES ? text : bytes.subarray(0, CAPTURE_TEXT_MAX_BYTES).toString('utf8').replace(/�+$/, '');
}

export function createGraphConnector(ctx: SaveSphereContext, deps: GraphConnectorDeps): GraphConnector {
  const { db } = ctx;
  const store: GraphStore = createGraphStore(db);
  const endpoints = deps.endpoints ?? MICROSOFT_GRAPH_ENDPOINTS;
  const doFetch: GraphFetch = deps.fetch ?? ((input, init) => fetch(input, init));
  const caps = { messages: deps.caps?.messages ?? GRAPH_RUN_MESSAGE_CAP, calls: deps.caps?.calls ?? GRAPH_RUN_CALL_CAP, pages: deps.caps?.pages ?? GRAPH_RUN_PAGE_CAP, teams: deps.caps?.teams ?? GRAPH_RUN_TEAMS_CAP };
  const running = new Set<string>();
  const seams = { ...(deps.sleep === undefined ? {} : { sleep: deps.sleep }), ...(deps.random === undefined ? {} : { random: deps.random }) };

  /** What the one waiting consent was started for (never a secret). */
  interface ConsentMeta {
    pendingId: string; clientId: string; authority: GraphConsentRequest['authority']; acknowledged: boolean; folderId: string | null; category: string | null; includeExisting: boolean; teams: boolean;
    scopes: string[]; connectionId?: string; purpose?: 'send';
  }
  let meta: ConsentMeta | undefined;
  let building: ConsentMeta | undefined;

  const redirectUriOf = (origin: string | undefined): string | null => (origin === undefined ? null : `${origin}${HUB_SAVESPHERE_GRAPH_CALLBACK_PATH}`);

  const auditChange = (actor: SaveSphereActor, connection: string, change: string, extra: Record<string, string | number | boolean> = {}): void => {
    auditEvent(ctx, { event: 'savesphere.mail-connection-changed', actor, at: ctx.now(), dedupeKey: `graph.changed:${ctx.newId()}`, detail: { provider: 'microsoft', connection, change, ...extra } });
  };

  const sourceOf = (row: GraphConnectionRow): string => (row.accountKind === 'work' ? `work:${row.tenantId}` : 'personal');

  const viewOf = (row: GraphConnectionRow): GraphConnection => ({
    id: row.id, provider: 'microsoft', accountHint: row.accountHint, accountKind: row.accountKind, tenantId: row.tenantId, authority: row.authority, clientId: row.clientId, folderId: row.folderId, folderName: row.folderName,
    category: row.category, teams: row.teams, teamsAvailable: row.accountKind === 'work' && row.chatScope, teamsError: row.teamsError, employerPolicyAcknowledged: row.employerAck, enabled: row.enabled, state: row.state,
    lastError: row.lastError, lastPolledAt: row.lastPollAt, lastSucceededAt: row.lastOkAt, nextPollAt: row.nextPollAt, linkedAt: row.linkedAt, lastCounts: row.lastCounts,
  });

  const need = (id: string): GraphConnectionRow => {
    const row = store.get(id);
    if (row === undefined) throw new SaveSphereError('not-found', 'That mail connection does not exist.');
    return row;
  };

  // ---- watch validation ---------------------------------------------------------------------------------------------------------------------

  /** Normalises a watch: at least one of folder and category, patterns checked again here (the wire schema is the first lock). The Inbox alias is lower case. */
  function checkedWatch(folderIn: string | null | undefined, categoryIn: string | null | undefined): { folderId: string | null; category: string | null } {
    const folder = folderIn === undefined || folderIn === null ? null : folderIn.trim();
    const category = categoryIn === undefined || categoryIn === null ? null : categoryIn.trim();
    if ((folder !== null && !ID_PATTERN.test(folder)) || (category !== null && (category.length > 255 || !CATEGORY_PATTERN.test(category)))) throw new SaveSphereError('invalid', 'The folder or category is not valid.');
    if (folder === null && category === null) throw new SaveSphereError('invalid', 'Choose a folder, a category or both to watch.');
    return { folderId: folder === null ? null : folder.toLowerCase() === GRAPH_DEFAULT_FOLDER ? GRAPH_DEFAULT_FOLDER : folder, category };
  }

  /** The default for "capture what is already there": no for the whole Inbox (a first poll starts from now), yes for a chosen folder or a category. */
  const includeExistingDefault = (watch: { folderId: string | null; category: string | null }): boolean => !(watch.folderId === GRAPH_DEFAULT_FOLDER && watch.category === null);

  // ---- consent ------------------------------------------------------------------------------------------------------------------------------

  const failureReason = (reason: string): GraphConsentFailure => ((GRAPH_CONSENT_FAILURES as readonly string[]).includes(reason) ? reason as GraphConsentFailure : 'unknown');

  /** The whole link, inside the callback: exchange the code, read the account once, store the token, record the connection. Closed failures only. */
  async function completeLink(input: { clientId: string; clientSecret: string; redirectUri: string; code: string; codeVerifier: string }): Promise<
    { status: 'ok'; refreshToken: string } | { status: 'rejected'; error: string } | { status: 'no-refresh-token' | 'scope-refused' | 'invalid-response' | 'unreachable' }
  > {
    const m = meta;
    if (m === undefined) return { status: 'rejected', error: 'unknown' };
    const exchanged = await exchangeGraphCode({ fetch: doFetch, endpoints, authority: m.authority, clientId: input.clientId, redirectUri: input.redirectUri, code: input.code, codeVerifier: input.codeVerifier, scopes: m.scopes });
    if (exchanged.status === 'rejected') return { status: 'rejected', error: exchanged.error };
    if (exchanged.status !== 'ok') return { status: exchanged.status };
    const { refreshToken, accessToken, claims } = exchanged;
    const kind = accountKindOf(claims.tenantId);
    const client = createGraphClient({ fetch: doFetch, endpoints, getToken: () => Promise.resolve(accessToken), ...seams });
    let address: string;
    let folderName: string | null = null;
    try {
      address = (await client.getMe()).address;
    } catch { return { status: 'rejected', error: 'profile-failed' }; }
    if (m.folderId !== null) {
      try { folderName = (await client.getFolder(m.folderId)).name; } catch (error) {
        return { status: 'rejected', error: error instanceof GraphApiError && error.kind === 'not-found' ? 'folder-not-found' : error instanceof GraphApiError && error.kind === 'forbidden' ? 'admin-consent-required' : 'profile-failed' };
      }
    }
    const chat = exchanged.chat && kind === 'work';
    const accountHash = graphAccountHashOf(claims.tenantId, claims.objectId);
    const at = ctx.now();
    const existing = store.findByAccount(accountHash);
    if (existing === undefined && store.count() >= GRAPH_CONNECTIONS_MAX) return { status: 'rejected', error: 'limit-reached' };
    const id = existing?.id ?? ctx.newId();
    let previousToken: string | null = null;
    try { previousToken = deps.secrets.getToken(id); } catch { previousToken = null; }
    const sinceAt = m.includeExisting ? null : iso(at);
    try {
      deps.secrets.putToken(id, refreshToken);
      commit(ctx, () => {
        const base = { accountHint: maskAddress(address), accountKind: kind, tenantId: claims.tenantId, authority: m.authority, clientId: input.clientId, employerAck: kind === 'work' && m.acknowledged, chatScope: chat };
        if (existing === undefined) {
          store.insert({
            id, accountHash, ...base, folderId: m.folderId, folderName, category: m.category, sinceAt, teams: chat && m.teams, teamsHw: chat && m.teams ? sinceAt : null, at: iso(at),
          });
        } else {
          // A relink: the failure state and the clock start again; a different client, tenant or watch starts a first run for it (the old delta link belongs to the old watch).
          const watchChanged = existing.folderId !== m.folderId || existing.category !== m.category || existing.clientId !== input.clientId || existing.tenantId !== claims.tenantId;
          const teams = chat && (m.teams || existing.teams);
          store.update(id, {
            ...base, linkedAt: iso(at), enabled: true, state: 'never-polled', lastError: null, failures: 0, nextPollAt: null, teams, teamsError: null,
            ...(teams && !existing.teams ? { teamsHw: sinceAt } : {}),
            ...(watchChanged ? { folderId: m.folderId, folderName, category: m.category, sinceAt, deltaLink: null, syncCursor: null, mailHw: null } : { folderName: folderName ?? existing.folderName }),
          }, iso(at));
        }
        auditChange({ kind: 'owner' }, id, 'linked', { relinked: existing !== undefined, accountKind: kind, employer: kind === 'work', teams: chat && (m.teams || existing?.teams === true) });
      });
    } catch {
      try { if (previousToken !== null) deps.secrets.putToken(id, previousToken); else deps.secrets.deleteToken(id); } catch { /* the next link replaces it */ }
      return { status: 'rejected', error: 'store-failed' };
    }
    try { deps.markSecretExpected?.(true); } catch { /* provisioning status only */ }
    m.connectionId = id;
    return { status: 'ok', refreshToken: '' };
  }

  const auditSend = (actor: SaveSphereActor, connection: string, event: 'savesphere.mail-send-scope-granted' | 'savesphere.mail-send-scope-revoked', extra: Record<string, boolean> = {}): void => {
    auditEvent(ctx, { event, actor, at: ctx.now(), dedupeKey: `graph.send-scope:${ctx.newId()}`, detail: { provider: 'microsoft', connection, ...extra } });
  };

  /**
   * The SEND consent's callback (Milestone 1041): exchanges the code for `Mail.Send` (and `openid`, `offline_access`), proves from the id token's tenant and object id that the account that consented IS the connection's own
   * (a different account is refused: `account-mismatch`; Microsoft has no revocation endpoint, so nothing is stored and the owner removes it on the app-access page) and stores the send refresh token as a SECOND entry of the
   * secret map. The read token is untouched.
   */
  async function completeSend(input: { clientId: string; clientSecret: string; redirectUri: string; code: string; codeVerifier: string }): Promise<
    { status: 'ok'; refreshToken: string } | { status: 'rejected'; error: string } | { status: 'no-refresh-token' | 'scope-refused' | 'invalid-response' | 'unreachable' }
  > {
    const m = meta;
    const row = m?.purpose === 'send' && m.connectionId !== undefined ? store.get(m.connectionId) : undefined;
    if (m === undefined || row === undefined) return { status: 'rejected', error: 'unknown' };
    const exchanged = await exchangeGraphSendCode({ fetch: doFetch, endpoints, authority: m.authority, clientId: input.clientId, redirectUri: input.redirectUri, code: input.code, codeVerifier: input.codeVerifier });
    if (exchanged.status === 'rejected') return { status: 'rejected', error: exchanged.error };
    if (exchanged.status !== 'ok') return { status: exchanged.status };
    if (graphAccountHashOf(exchanged.claims.tenantId, exchanged.claims.objectId) !== row.accountHash) return { status: 'rejected', error: 'account-mismatch' };
    const key = sendTokenKey(row.id);
    let previous: string | null = null;
    try { previous = deps.secrets.getToken(key); } catch { previous = null; }
    try {
      deps.secrets.putToken(key, exchanged.refreshToken);
      commit(ctx, () => { auditSend({ kind: 'owner' }, row.id, 'savesphere.mail-send-scope-granted'); });
    } catch {
      try { if (previous !== null) deps.secrets.putToken(key, previous); else deps.secrets.deleteToken(key); } catch { /* the next consent replaces it */ }
      return { status: 'rejected', error: 'store-failed' };
    }
    try { deps.markSecretExpected?.(true); } catch { /* provisioning status only */ }
    return { status: 'ok', refreshToken: '' };
  }

  const authorizations = createOAuthAuthorizations({
    callbackPath: HUB_SAVESPHERE_GRAPH_CALLBACK_PATH,
    completesInline: true,
    classifyCallbackError: classifyGraphCallbackError,
    buildAuthorizationUrl: (input) => buildGraphAuthorizationUrl({ endpoints, authority: building!.authority, scopes: building!.scopes, ...input }),
    exchangeCode: (input) => (meta?.purpose === 'send' ? completeSend(input) : completeLink(input)),
  }, { now: ctx.now });

  // ---- the poll -----------------------------------------------------------------------------------------------------------------------------

  interface Budget { messages: number; calls: number; pages: number }
  interface Run {
    row: GraphConnectionRow;
    accountRef: string;
    source: string;
    client: GraphClient;
    budget: Budget;
    counts: GraphPollCounts;
  }

  const receiptExists = (key: string): boolean => db.prepare('SELECT 1 AS x FROM capture_receipts WHERE key = ?').get(key) !== undefined;
  const spendCall = (run: Run): void => { if (run.budget.calls <= 0) throw new RunStop('partial'); run.budget.calls -= 1; };
  const patch = (run: Run, changes: Parameters<GraphStore['update']>[1]): void => {
    run.row = { ...run.row, ...changes } as GraphConnectionRow;
    store.update(run.row.id, changes, iso(ctx.now()));
  };

  /** One message: the receipt check (cheap, no fetch), the raw MIME, the mail pipeline. `quiet` leaves an already captured message out of the counts (the boundary re-read of a high-water mark). */
  async function captureMessage(run: Run, item: GraphMailItem, quiet: boolean): Promise<void> {
    if (item.isDraft) { if (!quiet) run.counts.skipped += 1; return; }
    const sourceId = `${run.accountRef}:${item.id}`;
    if (receiptExists(deriveCaptureKey('graph-mail', sourceId, sha256Hex))) { if (!quiet) run.counts.duplicates += 1; return; }
    if (run.budget.messages <= 0) throw new RunStop('partial');
    spendCall(run);
    run.budget.messages -= 1;
    let raw: Uint8Array;
    try { raw = await run.client.getRawMessage(item.id); } catch (error) {
      if (error instanceof GraphApiError && (error.kind === 'not-found' || error.kind === 'too-large')) { run.counts.skipped += 1; return; }
      throw error;
    }
    if (deps.mail === undefined) throw new RunStop('internal');
    try {
      const outcome = await deps.mail.captureRaw(raw, { channel: 'graph-mail', sourceId, account: run.source, actor: SYSTEM_ACTOR });
      if (!outcome.ok) {
        // A message the parser refused is already audited and is never retried; a crashed worker is a transient failure of the Hub: stop and try again later.
        if (outcome.retryable) throw new RunStop('unavailable');
        run.counts.skipped += 1;
      } else if (outcome.replay || outcome.thread === 'seen-again') run.counts.duplicates += 1;
      else run.counts.captured += 1;
    } catch (error) {
      if (error instanceof SaveSphereError && (error.code === 'limit-exceeded' || error.code === 'invalid')) { run.counts.skipped += 1; return; }
      throw error;
    }
  }

  const hasCategory = (item: GraphMailItem, category: string | null): boolean => category === null || item.categories.some((c) => c.toLowerCase() === category.toLowerCase());

  /** The folder walk: delta pages, resumable. */
  async function folderWalk(run: Run): Promise<void> {
    const folderId = run.row.folderId!;
    spendCall(run);
    let folder: Awaited<ReturnType<GraphClient['getFolder']>>;
    try { folder = await run.client.getFolder(folderId); } catch (error) {
      if (error instanceof GraphApiError && error.kind === 'not-found') throw new RunStop('folder-not-found');
      throw error;
    }
    if (folder.name !== run.row.folderName) patch(run, { folderName: folder.name });

    const stored = readCursor(run.row.syncCursor);
    let mode: SyncCursor['mode'] = stored?.mode ?? (run.row.deltaLink === null ? 'initial' : 'incremental');
    let link: string | undefined = stored?.next ?? run.row.deltaLink ?? undefined;
    run.counts.mode = mode;
    let resynced = false;
    for (;;) {
      if (run.budget.pages <= 0) throw new RunStop('partial');
      run.budget.pages -= 1;
      spendCall(run);
      const page = await run.client.mailDeltaPage({ folderId, ...(link === undefined ? {} : { link }), since: link === undefined ? run.row.sinceAt : null, pageSize: GRAPH_PAGE_SIZE });
      if (page.resync) {
        // Microsoft no longer knows the delta position: a bounded re-walk of the folder, deduplicated by receipt and Message-ID (once per run).
        if (resynced) throw new RunStop('unavailable');
        resynced = true;
        mode = 'resync';
        run.counts.mode = 'resync';
        link = undefined;
        patch(run, { deltaLink: null, syncCursor: null });
        continue;
      }
      for (const item of page.items) if (hasCategory(item, run.row.category)) await captureMessage(run, item, false);
      // The page is finished: only now does the stored position move past it (a stop above re-reads the page; its captured messages are skipped by their receipts).
      if (page.nextLink !== null) {
        patch(run, { syncCursor: JSON.stringify({ mode, next: page.nextLink } satisfies SyncCursor) });
        link = page.nextLink;
        continue;
      }
      patch(run, { deltaLink: page.deltaLink ?? run.row.deltaLink, syncCursor: null });
      return;
    }
  }

  /** The category-only watch: pages of `lastModifiedDateTime`-ordered matches from the high-water mark. */
  async function categoryWalk(run: Run): Promise<void> {
    const category = run.row.category!;
    run.counts.mode = 'category';
    const start = run.row.mailHw ?? run.row.sinceAt;
    let link: string | undefined;
    let hw = start;
    for (;;) {
      if (run.budget.pages <= 0) throw new RunStop('partial');
      run.budget.pages -= 1;
      spendCall(run);
      const page = await run.client.categoryPage({ category, from: start, ...(link === undefined ? {} : { link }), pageSize: GRAPH_PAGE_SIZE });
      for (const item of page.items) {
        // The filter is `ge`: a message AT the mark was handled by the last run, and is neither re-counted nor re-fetched.
        await captureMessage(run, item, start !== null && item.modifiedAt !== null && item.modifiedAt <= start);
        if (item.modifiedAt !== null && (hw === null || item.modifiedAt > hw)) { hw = item.modifiedAt; patch(run, { mailHw: hw }); }
      }
      if (page.nextLink === null) return;
      link = page.nextLink;
    }
  }

  /** The Teams self-chat. Its own failures are recorded in `teams_error` and never stop the mail poll; only a refused token (or a cap) stops the run. */
  async function teamsPoll(run: Run): Promise<void> {
    try {
      if (deps.capture === undefined) throw new GraphApiError('unavailable', null);
      let chatId = run.row.teamsChatId;
      if (chatId === null) {
        spendCall(run);
        const me = await run.client.getMe();
        spendCall(run);
        const chat = await run.client.findSelfChat(me.id);
        if (chat === null) { patch(run, { teamsError: 'teams-chat-not-found' }); return; }
        chatId = chat.id;
        patch(run, { teamsChatId: chatId });
      }
      // Newest first: collect every page above the mark, then capture oldest first. The mark only moves past what was handled.
      const collected: GraphChatMessage[] = [];
      let link: string | undefined;
      for (let pages = 0; pages < GRAPH_TEAMS_PAGE_CAP; pages += 1) {
        spendCall(run);
        const page = await run.client.chatMessagesPage({ chatId, since: run.row.teamsHw, ...(link === undefined ? {} : { link }), pageSize: 50 });
        collected.push(...page.items);
        if (page.nextLink === null) break;
        link = page.nextLink;
      }
      collected.sort((a, b) => (a.modifiedAt < b.modifiedAt ? -1 : a.modifiedAt > b.modifiedAt ? 1 : 0));
      let hw = run.row.teamsHw;
      let budget = caps.teams;
      let capped = false;
      for (const message of collected) {
        if (message.messageType === 'message' && !message.deleted) {
          const text = chatBodyText(message);
          if (text.length > 0) {
            const sourceId = `${run.accountRef}:${message.id}`;
            if (budget <= 0) { capped = true; break; }
            budget -= 1;
            try {
              const outcome = deps.capture.capture(
                { idempotencyKey: deriveCaptureKey('teams', sourceId, sha256Hex), channel: 'teams', source: { account: run.source, sourceId }, ...(message.createdAt === null ? {} : { clientAt: message.createdAt }), text },
                { actor: SYSTEM_ACTOR, principal: { kind: 'system', id: 'graph-teams' } },
              );
              if (outcome.replay || outcome.result.outcome === 'seen-again') run.counts.duplicates += 1; else run.counts.teams += 1;
            } catch (error) {
              if (!(error instanceof SaveSphereError) || (error.code !== 'limit-exceeded' && error.code !== 'invalid')) throw error;
              run.counts.skipped += 1;
            }
          }
        }
        hw = message.modifiedAt;
      }
      patch(run, { teamsHw: hw, teamsError: null });
      if (capped) throw new RunStop('partial');
    } catch (error) {
      if (error instanceof RunStop) throw error;
      if (error instanceof GraphApiError) {
        if (error.kind === 'unauthorized') throw new RunStop('reauthorize-needed');
        patch(run, { teamsError: teamsErrorOfApi(error), ...(error.kind === 'not-found' ? { teamsChatId: null } : {}) });
        return;
      }
      throw error;
    }
  }

  /** Writes the result of a run (state, counts, backoff) and the audit rows. */
  function finish(row: GraphConnectionRow, trigger: 'schedule' | 'owner', counts: GraphPollCounts, stop: 'ok' | 'partial' | GraphConnectionError, actor: SaveSphereActor): GraphPollRunResult {
    const at = ctx.now();
    const previous = store.get(row.id) ?? row;
    const ok = stop === 'ok' || stop === 'partial';
    const transient = !ok && TRANSIENT.has(stop as GraphConnectionError);
    const failures = ok ? 0 : transient ? previous.failures + 1 : previous.failures;
    const delay = ok ? null
      : transient ? Math.min(GRAPH_BACKOFF_BASE_MS * 2 ** Math.max(0, failures - 1), GRAPH_BACKOFF_MAX_MS)
        : stop === 'reauthorize-needed' || stop === 'client-rejected' ? null
          : stop === 'admin-consent-required' ? GRAPH_BACKOFF_MAX_MS : GRAPH_BACKOFF_BASE_MS * 3;
    const state = ok ? (stop === 'partial' ? 'partial' as const : 'ok' as const) : transient && stop !== 'internal' ? 'backoff' as const : 'error' as const;
    const outcome: GraphPollOutcome = ok ? (stop as 'ok' | 'partial') : state === 'backoff' ? 'backoff' : 'error';
    const lastError = ok ? null : stop as GraphConnectionError;
    const total = counts.captured + counts.duplicates + counts.skipped + counts.failed + counts.teams;
    commit(ctx, () => {
      if (store.get(row.id) === undefined) return; // removed while the poll ran
      store.update(row.id, { state, lastError, failures, nextPollAt: delay === null ? null : iso(at + delay), lastPollAt: iso(at), ...(ok ? { lastOkAt: iso(at) } : {}), lastCounts: counts }, iso(at));
      // A run that found nothing and changed nothing is not audited (five-minute polls would fill the log); a run that did something, or whose state changed for the worse, is.
      if (total > 0 || (!ok && previous.lastError !== lastError)) {
        auditEvent(ctx, {
          event: 'savesphere.mail-connector-polled', outcome: ok ? 'success' : 'failure', actor, at, dedupeKey: `graph.polled:${ctx.newId()}`,
          detail: {
            provider: 'microsoft', connection: row.id, trigger, mode: counts.mode, outcome, captured: counts.captured, duplicates: counts.duplicates, skipped: counts.skipped, failed: counts.failed, teams: counts.teams,
            ...(lastError === null ? {} : { error: lastError }),
          },
        });
      }
      if ((stop === 'reauthorize-needed' || stop === 'admin-consent-required') && previous.lastError !== stop) auditChange(SYSTEM_ACTOR, row.id, stop);
    });
    return { outcome, counts };
  }

  /** A fresh access token for a connection: the stored refresh token, refreshed (and, when Microsoft rotated it, the new one stored FIRST). Throws `RunStop` with the closed reason. */
  function tokenSource(rowIn: GraphConnectionRow): () => Promise<string> {
    let current: string | null = null;
    return async () => {
      if (current === null) {
        try { current = deps.secrets.getToken(rowIn.id); } catch { throw new RunStop('secret-unreadable'); }
        if (current === null) throw new RunStop('reauthorize-needed');
      }
      const refreshed = await refreshGraphAccessToken({ fetch: doFetch, endpoints, authority: rowIn.authority, clientId: rowIn.clientId, refreshToken: current });
      if (refreshed.status === 'revoked') throw new RunStop('reauthorize-needed');
      if (refreshed.status === 'admin-consent-required') throw new RunStop('admin-consent-required');
      if (refreshed.status === 'client-rejected') throw new RunStop('client-rejected');
      if (refreshed.status !== 'ok') throw new RunStop('unavailable');
      if (refreshed.refreshToken !== undefined && refreshed.refreshToken !== current) {
        try { deps.secrets.putToken(rowIn.id, refreshed.refreshToken); } catch { throw new RunStop('secret-unreadable'); }
        current = refreshed.refreshToken;
      }
      return refreshed.accessToken;
    };
  }

  /** A client over a fresh token; a 401 asks the client for ONE forced refresh. */
  async function clientFor(row: GraphConnectionRow, extra: { wrapFetch?: (base: GraphFetch) => GraphFetch; maxRetries?: number; importErrors?: boolean } = {}): Promise<GraphClient> {
    const refresh = tokenSource(row);
    let access = await refresh();
    return createGraphClient({
      fetch: extra.wrapFetch === undefined ? doFetch : extra.wrapFetch(doFetch), endpoints, ...seams, ...(extra.maxRetries === undefined ? {} : { maxRetries: extra.maxRetries }),
      getToken: async (opts) => {
        if (opts?.forceRefresh !== true) return access;
        // A refresh in the middle of a long import run can fail for the same closed reasons as the first: the importer sees them as `GraphImportAccessError`, never as the connector's internal stop.
        try { access = await refresh(); } catch (error) { throw extra.importErrors === true ? importFailureOf(error) : error; }
        return access;
      },
    });
  }

  const importFailureOf = (error: unknown): GraphImportAccessError => {
    if (error instanceof GraphImportAccessError) return error;
    if (error instanceof RunStop && error.kind !== 'partial') {
      const kind = error.kind;
      return new GraphImportAccessError(kind === 'reauthorize-needed' || kind === 'admin-consent-required' || kind === 'client-rejected' || kind === 'secret-unreadable' ? kind : 'unavailable');
    }
    return new GraphImportAccessError('unavailable');
  };

  // ---- the send grant (the email digest, Milestone 1041) -------------------------------------------------------------------------------------

  const readSendToken = (id: string): string | null => {
    try { return deps.secrets.getToken(sendTokenKey(id)); } catch { return null; }
  };

  /** An access token for the SEND grant; Microsoft rotates the refresh token, so a rotated one is stored FIRST (under the send key). */
  function sendTokenSource(row: GraphConnectionRow): (options?: { forceRefresh?: boolean }) => Promise<string> {
    const key = sendTokenKey(row.id);
    return async () => {
      let current: string | null;
      try { current = deps.secrets.getToken(key); } catch { throw new DigestSendError('secret-unreadable'); }
      if (current === null) throw new DigestSendError('send-scope-missing');
      const refreshed = await refreshGraphAccessToken({ fetch: doFetch, endpoints, authority: row.authority, clientId: row.clientId, refreshToken: current });
      if (refreshed.status === 'revoked') throw new DigestSendError('reauthorize-needed');
      if (refreshed.status === 'admin-consent-required') throw new DigestSendError('send-scope-missing');
      if (refreshed.status === 'client-rejected') throw new DigestSendError('client-missing');
      if (refreshed.status !== 'ok') throw new DigestSendError('unavailable');
      if (refreshed.refreshToken !== undefined && refreshed.refreshToken !== current) {
        try { deps.secrets.putToken(key, refreshed.refreshToken); } catch { throw new DigestSendError('secret-unreadable'); }
      }
      return refreshed.accessToken;
    };
  }

  const send: MailSendAccess = {
    hasSendGrant: (id) => store.get(id) !== undefined && readSendToken(id) !== null,

    startConsent(id) {
      const row = need(id);
      const origin = deps.origin();
      if (origin === undefined) throw new GraphRefusal(409, 'unavailable', 'This Hub has no public address yet, so Microsoft has nowhere to redirect to. Set up the Hub address first.');
      building = {
        pendingId: '', clientId: row.clientId, authority: row.authority, acknowledged: row.employerAck, folderId: row.folderId, category: row.category, includeExisting: false, teams: false,
        scopes: [...GRAPH_SEND_CONSENT_SCOPES], connectionId: id, purpose: 'send',
      };
      const started = authorizations.begin({ clientId: row.clientId, clientSecret: '', redirectOrigin: origin });
      building.pendingId = started.pendingId;
      meta = building;
      return { pendingId: started.pendingId, authorizationUrl: started.authorizationUrl, redirectUri: started.redirectUri, expiresAt: started.expiresAt };
    },

    revoke(id, actor) {
      need(id);
      try { deps.secrets.deleteToken(sendTokenKey(id)); } catch { /* an unreadable map cannot be edited; the grant is never read again */ }
      commit(ctx, () => { auditSend(actor, id, 'savesphere.mail-send-scope-revoked', { providerRevoked: false }); });
      // Microsoft has no token revocation endpoint: the owner removes the grant on the app-access page of the account.
      return Promise.resolve({ providerRevoked: false });
    },

    async open(id) {
      const row = store.get(id);
      if (row === undefined) throw new DigestSendError('account-missing');
      if (readSendToken(id) === null) throw new DigestSendError('send-scope-missing');
      // The address is Microsoft's answer for the connected account (read with the read grant) and must be the account this connection was linked for (tenant and object id).
      let me: { id: string; address: string };
      try { me = await (await clientFor(row)).getMe(); } catch (error) {
        if (error instanceof RunStop) throw new DigestSendError(error.kind === 'reauthorize-needed' || error.kind === 'secret-unreadable' || error.kind === 'client-rejected' ? (error.kind === 'client-rejected' ? 'client-missing' : error.kind) : 'unavailable');
        throw new DigestSendError(error instanceof GraphApiError && error.kind === 'unauthorized' ? 'reauthorize-needed' : 'unavailable');
      }
      if (graphAccountHashOf(row.tenantId, me.id) !== row.accountHash) throw new DigestSendError('account-mismatch');
      return { provider: 'microsoft', address: me.address, getToken: sendTokenSource(row), apiBase: endpoints.apiBase, fetch: doFetch };
    },
  };

  const importAccess: GraphImportAccess = {
    describe(connectionId) {
      const row = store.get(connectionId);
      return row === undefined ? undefined : { id: row.id, accountKind: row.accountKind, teamsAvailable: row.accountKind === 'work' && row.chatScope, accountHash: row.accountHash };
    },
    async open(connectionId, options) {
      const row = store.get(connectionId);
      if (row === undefined) throw new GraphImportAccessError('connection-missing');
      try {
        return await clientFor(row, { ...options, importErrors: true });
      } catch (error) {
        throw importFailureOf(error);
      }
    },
  };

  async function poll(rowIn: GraphConnectionRow, trigger: 'schedule' | 'owner', actor: SaveSphereActor): Promise<GraphPollRunResult> {
    const mode: GraphPollMode = rowIn.folderId === null ? 'category' : readCursor(rowIn.syncCursor)?.mode ?? (rowIn.deltaLink === null ? 'initial' : 'incremental');
    const counts: GraphPollCounts = { mode, captured: 0, duplicates: 0, skipped: 0, failed: 0, teams: 0 };
    let stop: 'ok' | 'partial' | GraphConnectionError = 'ok';
    try {
      const client = await clientFor(rowIn);
      const run: Run = {
        row: rowIn, accountRef: rowIn.accountHash.slice(0, 32), source: sourceOf(rowIn), client, counts,
        budget: { messages: caps.messages, calls: caps.calls, pages: caps.pages },
      };
      let partial = false;
      const step = async (fn: () => Promise<void>): Promise<void> => {
        try { await fn(); } catch (error) {
          if (error instanceof RunStop && error.kind === 'partial') { partial = true; return; }
          throw error;
        }
      };
      try {
        await step(() => (rowIn.folderId !== null ? folderWalk(run) : categoryWalk(run)));
        if (run.row.teams && run.row.accountKind === 'work' && run.row.chatScope) await step(() => teamsPoll(run));
      } catch (error) {
        if (error instanceof RunStop) throw error;
        if (error instanceof GraphApiError) throw new RunStop(errorOfApi(error));
        throw new RunStop('internal');
      }
      if (partial) stop = 'partial';
    } catch (error) {
      if (error instanceof RunStop) stop = error.kind;
      else if (error instanceof GraphApiError) stop = errorOfApi(error);
      else stop = 'internal';
    }
    return finish(rowIn, trigger, counts, stop, actor);
  }

  async function pollOne(id: string, trigger: 'schedule' | 'owner', actor: SaveSphereActor): Promise<GraphConnectionPollResponse> {
    const row = need(id);
    if (!row.enabled) return { connection: viewOf(row), outcome: 'disabled', counts: null };
    if (running.has(id)) return { connection: viewOf(row), outcome: 'busy', counts: null };
    running.add(id);
    try {
      const result = await poll(row, trigger, actor);
      return { connection: viewOf(store.get(id) ?? row), outcome: result.outcome, counts: result.counts };
    } finally {
      running.delete(id);
    }
  }

  // ---- the service --------------------------------------------------------------------------------------------------------------------------

  return {
    authorizations,
    send,
    importAccess,

    list() {
      return {
        connections: store.list().map(viewOf), redirectUri: redirectUriOf(deps.origin()), defaultFolder: GRAPH_DEFAULT_FOLDER, pollIntervalMinutes: GRAPH_POLL_INTERVAL_MINUTES, maxConnections: GRAPH_CONNECTIONS_MAX,
      };
    },

    startConsent(input) {
      const origin = deps.origin();
      if (origin === undefined) throw new GraphRefusal(409, 'unavailable', 'This Hub has no public address yet, so Microsoft has nowhere to redirect to. Set up the Hub address first.');
      if (input.authority !== 'consumers' && input.acknowledgedEmployerPolicy !== true) {
        throw new GraphRefusal(400, 'employer-policy-unacknowledged', 'Connecting a work or school account needs your acknowledgement that your employer allows it.');
      }
      if (input.teams === true && input.authority !== 'organizations') {
        throw new GraphRefusal(400, 'teams-not-supported', 'Teams is available only for work or school accounts: choose the work or school authority.');
      }
      const watch = input.folderId === undefined && input.category === undefined ? checkedWatch(GRAPH_DEFAULT_FOLDER, null) : checkedWatch(input.folderId, input.category);
      const teams = input.teams === true;
      building = {
        pendingId: '', clientId: input.clientId, authority: input.authority, acknowledged: input.acknowledgedEmployerPolicy === true, ...watch, includeExisting: input.includeExisting ?? includeExistingDefault(watch),
        teams, scopes: graphScopes({ authority: input.authority, chat: teams }),
      };
      const started = authorizations.begin({ clientId: input.clientId, clientSecret: '', redirectOrigin: origin });
      building.pendingId = started.pendingId;
      meta = building;
      return { pendingId: started.pendingId, authorizationUrl: started.authorizationUrl, redirectUri: started.redirectUri, expiresAt: started.expiresAt };
    },

    consentStatus(pendingId) {
      const status = authorizations.status(pendingId);
      if (status.state === 'failed') return { state: 'failed', reason: failureReason(status.reason), connectionId: null };
      if (status.state === 'authorized') return { state: 'authorized', reason: null, connectionId: meta?.pendingId === pendingId ? meta.connectionId ?? null : null };
      return { state: status.state, reason: null, connectionId: null };
    },

    async listFolders(id) {
      const row = need(id);
      try {
        const client = await clientFor(row);
        const top = await client.listFolders();
        const folders: GraphFolder[] = [];
        let truncated = false;
        const add = (f: { id: string; name: string; totalItems: number }, parentId: string | null): void => {
          if (folders.length >= GRAPH_FOLDERS_MAX) { truncated = true; return; }
          folders.push({ id: f.id, name: f.name, parentId, totalItems: f.totalItems });
        };
        for (const folder of top) add(folder, null);
        for (const folder of top) {
          if (folder.childCount === 0) continue;
          if (folders.length >= GRAPH_FOLDERS_MAX) { truncated = true; break; }
          for (const child of await client.listChildFolders(folder.id)) add(child, folder.id);
        }
        return { folders, truncated };
      } catch (error) {
        const reason = error instanceof RunStop ? error.kind : error instanceof GraphApiError ? errorOfApi(error) : 'internal';
        throw new GraphRefusal(409, 'unavailable', `The mailbox folders could not be read (${reason}).`);
      }
    },

    setWatch(id, watch, actor) {
      need(id);
      const next = checkedWatch(watch.folderId, watch.category);
      const includeExisting = watch.includeExisting ?? includeExistingDefault(next);
      return commit(ctx, () => {
        const at = ctx.now();
        store.update(id, {
          folderId: next.folderId, folderName: null, category: next.category, sinceAt: includeExisting ? null : iso(at), deltaLink: null, syncCursor: null, mailHw: null,
          state: 'never-polled', lastError: null, failures: 0, nextPollAt: null,
        }, iso(at));
        auditChange(actor, id, 'watch-changed', { folder: next.folderId !== null, category: next.category !== null });
        return viewOf(need(id));
      });
    },

    setTeams(id, request, actor) {
      const row = need(id);
      if (request.enabled) {
        if (row.accountKind !== 'work') throw new GraphRefusal(400, 'teams-not-supported', 'Teams is available only for work or school accounts.');
        if (!row.chatScope) throw new GraphRefusal(400, 'teams-consent-needed', 'This account was linked without the Teams permission: link it again with Teams turned on.');
      }
      return commit(ctx, () => {
        const at = ctx.now();
        store.update(id, request.enabled
          ? { teams: true, teamsError: null, teamsHw: (request.includeExisting ?? false) ? null : iso(at) }
          : { teams: false, teamsError: null }, iso(at));
        auditChange(actor, id, request.enabled ? 'teams-enabled' : 'teams-disabled');
        return viewOf(need(id));
      });
    },

    setEnabled(id, enabled, actor) {
      need(id);
      return commit(ctx, () => {
        store.update(id, { enabled, ...(enabled ? { nextPollAt: null } : {}) }, iso(ctx.now()));
        auditChange(actor, id, enabled ? 'enabled' : 'disabled');
        return viewOf(need(id));
      });
    },

    remove(id, actor) {
      need(id);
      const hadSend = readSendToken(id) !== null;
      try { deps.secrets.deleteToken(sendTokenKey(id)); } catch { /* the same */ }
      try { deps.secrets.deleteToken(id); } catch { /* an unreadable map cannot be edited; the row is removed regardless and the token never read again */ }
      commit(ctx, () => {
        store.delete(id);
        auditChange(actor, id, 'removed');
        if (hadSend) auditSend(actor, id, 'savesphere.mail-send-scope-revoked', { providerRevoked: false, removed: true });
      });
      if (store.count() === 0) { try { deps.markSecretExpected?.(false); } catch { /* provisioning status only */ } }
      return Promise.resolve({ removed: true as const });
    },

    pollNow: (id, actor) => pollOne(id, 'owner', actor),

    async pollDue(signal) {
      const at = ctx.now();
      let polled = 0;
      let attention = false;
      for (const row of store.list()) {
        if (signal?.aborted === true) break;
        if (!row.enabled || (row.state === 'error' && row.lastError !== null && SWEEP_SKIPS.has(row.lastError))) continue;
        if (row.nextPollAt !== null && Date.parse(row.nextPollAt) > at) continue;
        try {
          const result = await pollOne(row.id, 'schedule', SYSTEM_ACTOR);
          if (result.outcome !== 'busy' && result.outcome !== 'disabled') polled += 1;
          if (result.outcome === 'error' || result.outcome === 'backoff') attention = true;
        } catch { attention = true; }
      }
      return { polled, attention };
    },
  };
}

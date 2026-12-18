import { createHash } from 'node:crypto';
import { deriveCaptureKey } from '@dude-devtools/savesphere';
import {
  GMAIL_CONNECTIONS_MAX, GMAIL_CONSENT_FAILURES, GMAIL_DEFAULT_LABEL, GMAIL_LABEL_NAME_MAX, GMAIL_LABEL_NAME_PATTERN, GMAIL_POLL_INTERVAL_MINUTES, HUB_SAVESPHERE_GMAIL_CALLBACK_PATH,
} from '@dude-devtools/contracts/hub';
import type {
  GmailClientState, GmailConnectionError, GmailConnectionWarning, GmailConsentFailure, GmailConsentStart, GmailConsentStatus, GmailPollCounts, GmailPollOutcome, MailConnection,
  MailConnectionPollResponse, MailConnectionRemoveResponse, MailConnectionsResponse,
} from '@dude-devtools/contracts/hub';
import { createOAuthAuthorizations } from '../../../hub/oauth-authorization.js';
import type { OAuthAuthorizations } from '../../../hub/oauth-authorization.js';
import { SYSTEM_ACTOR, SaveSphereError, auditEvent, commit, iso } from '../../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../../context.js';
import type { MailCaptureService } from '../mail-capture-service.js';
import { GmailApiError, GMAIL_MESSAGE_MAX_BYTES, createGmailClient } from './gmail-client.js';
import type { GmailClient } from './gmail-client.js';
import { GOOGLE_GMAIL_ENDPOINTS, buildGmailAuthorizationUrl, buildGmailSendAuthorizationUrl, exchangeGmailCode, exchangeGmailSendCode, refreshGmailAccessToken, revokeGmailToken } from './gmail-oauth.js';
import type { GmailEndpoints, GmailFetch } from './gmail-oauth.js';
import { accountHashOf, createGmailStore, maskAddress } from './gmail-store.js';
import type { ConnectionRow, GmailStore } from './gmail-store.js';
import { DigestSendError, sendTokenKey } from '../mail-send-access.js';
import type { MailSendAccess } from '../mail-send-access.js';

/**
 * The Gmail connector (32-SS3, Milestone 907, PD-192): incremental `gmail.readonly` consent per linked Google account, and a poll that captures the threads of ONE watched label into the mail pipeline.
 *
 * **Read-only, by construction.** Every Gmail call is a `GET` (`gmail-client.ts` has no other verb): the Hub never labels, trashes, modifies or sends. Revoking a token at Google (`remove`) is the only
 * write-like call and it touches the grant, not the mailbox.
 *
 * **What a poll does.** It refreshes an access token (a `reauthorize-needed` error when Google refuses the refresh token), finds the label's id by name (`labels.list`), then:
 * - the FIRST run (no `history_id`) records the mailbox's current history position, lists the messages that carry the label (`messages.list`, bounded pages) and captures each message's WHOLE thread;
 * - later runs read `history.list` from the stored position (`labelAdded` for the label and `messageAdded`) and capture the thread of a message that gained the label, or that is a reply in a thread already
 *   captured (Gmail does not label a later reply, so the connector remembers captured thread ids in `mail_gmail_threads`);
 * - a history position Gmail no longer has (404) is a bounded RE-SYNC: the label listing again, then every remembered thread, deduplicated by the capture receipt and the Message-ID.
 * A thread is captured as `threads.get(format=minimal)` for the message ids, then `messages.get(format=raw)` per message, base64url-decoded to the raw RFC 822 and handed to
 * `MailCaptureService.captureRaw` (the mail parse worker), channel `gmail`, source id `<account ref>:<Gmail message id>`, so the same message never makes a second section.
 *
 * **Trust.** This is the owner's OWN mailbox, not mail that arrived from outside: no sender allowlist and no DKIM check apply (those exist because `save@` accepts mail from anyone).
 *
 * **Bounds.** Per run at most `GMAIL_RUN_MESSAGE_CAP` raw messages are fetched and `GMAIL_RUN_CALL_CAP` calls made; a message over 25 MiB is skipped. A run that hits a cap stops cleanly with state `partial`
 * and carries on at the next poll, from a position that never skips unfinished work (captured messages are skipped by their receipt, so re-reading is cheap). 429, 5xx and network errors back off
 * (5 minutes doubling to an hour); a refused token is `reauthorize-needed` and the connection waits for the owner to link the account again.
 *
 * **Audit and logs.** `savesphere.mail-connection-changed` (the change, the connection id) and `savesphere.mail-connector-polled` (counts and a closed outcome, only when a run did or failed
 * something): never a token, a message id, a subject or an address. No log line is written here.
 */
export const GMAIL_RUN_MESSAGE_CAP = 50;
export const GMAIL_RUN_CALL_CAP = 150;
/** Message ids one `messages.list` page asks for during a first run or a re-sync. */
export const GMAIL_LIST_PAGE_SIZE = 25;
/** History records one `history.list` page asks for. */
export const GMAIL_HISTORY_PAGE_SIZE = 100;
/** At most this many pages of either kind in one run. */
export const GMAIL_RUN_PAGE_CAP = 20;
/** Thread ids remembered per connection (the oldest are pruned). */
export const GMAIL_THREAD_TRACK_MAX = 2000;
export const GMAIL_BACKOFF_BASE_MS = GMAIL_POLL_INTERVAL_MINUTES * 60_000;
export const GMAIL_BACKOFF_MAX_MS = 60 * 60_000;
const TESTING_WINDOW_MS = 8 * 24 * 3600_000;

export type GoogleClientConfig =
  | { state: 'ready'; clientId: string; clientSecret: string; redirectOrigin: string }
  | { state: Exclude<GmailClientState, 'ready'>; redirectOrigin?: string };

/** The refresh tokens (`secrets/mail-google-store.ts`), structurally: `auth/` and `server/` never import the secret store. */
export interface GmailSecrets {
  getToken(connectionId: string): string | null;
  putToken(connectionId: string, token: string): void;
  deleteToken(connectionId: string): boolean;
}

export interface GmailConnectorDeps {
  /** The mail pipeline (needs its parser). Without it a poll reports `internal`. */
  mail: Pick<MailCaptureService, 'captureRaw'> | undefined;
  /** The owner's Google OAuth client (the sign-in client): re-read per call, so a reconfiguration takes effect at once. */
  google: () => GoogleClientConfig;
  secrets: GmailSecrets;
  /** Google's token and Gmail hosts. Specs inject a fake. */
  fetch?: GmailFetch;
  endpoints?: GmailEndpoints;
  /** Records that the `savesphere.mail.google` purpose is (not) expected, so a restore shows `needsReentry`. */
  markSecretExpected?: (expected: boolean) => void;
  caps?: Partial<{ messages: number; calls: number; pages: number }>;
}

export class GmailSetupError extends Error {
  constructor(readonly state: Exclude<GmailClientState, 'ready'>) {
    super(state === 'not-configured' ? 'Google sign-in is not set up on this Hub: the Gmail connector uses the same Google OAuth client.'
      : state === 'not-google' ? 'The Hub signs in with a provider other than Google; the Gmail connector needs the Google OAuth client.'
        : 'The Google OAuth client secret is not stored on this Hub; configure Google sign-in again.');
    this.name = 'GmailSetupError';
  }
}

export interface PollRunResult { outcome: GmailPollOutcome; counts: GmailPollCounts | null }

export interface GmailConnector {
  list(): MailConnectionsResponse;
  startConsent(input: { labelName?: string }, actor: SaveSphereActor): GmailConsentStart;
  consentStatus(pendingId: string): GmailConsentStatus;
  /** The in-memory authorization the callback route spends. */
  readonly authorizations: OAuthAuthorizations;
  /** The explicit SEND consent and grant of the email digest (Milestone 1041). The read link never asks for it. */
  readonly send: MailSendAccess;
  setLabel(id: string, labelName: string, actor: SaveSphereActor): MailConnection;
  setEnabled(id: string, enabled: boolean, actor: SaveSphereActor): MailConnection;
  remove(id: string, actor: SaveSphereActor): Promise<MailConnectionRemoveResponse>;
  /** "Poll now": one run of the same code the job runs. */
  pollNow(id: string, actor: SaveSphereActor): Promise<MailConnectionPollResponse>;
  /** The scheduled sweep: every enabled connection that is due, one after another. */
  pollDue(signal?: AbortSignal): Promise<{ polled: number; attention: boolean }>;
}

interface SyncCursor {
  mode: 'initial' | 'resync';
  /** The mailbox history position taken BEFORE listing; it becomes the stored position when the walk completes. */
  start: string;
  phase: 'label' | 'threads';
  /** `messages.list` page token of the label phase. */
  token?: string;
  /** The last remembered thread id handled in the threads phase. */
  after?: string;
}

const isCursor = (value: unknown): value is SyncCursor => {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (v.mode === 'initial' || v.mode === 'resync') && typeof v.start === 'string' && (v.phase === 'label' || v.phase === 'threads')
    && (v.token === undefined || typeof v.token === 'string') && (v.after === undefined || typeof v.after === 'string');
};
const readCursor = (json: string | null): SyncCursor | null => {
  if (json === null) return null;
  try { const parsed: unknown = JSON.parse(json); return isCursor(parsed) ? parsed : null; } catch { return null; }
};

/** A run ended early on purpose or on an error that decides the connection's state. */
class RunStop extends Error {
  constructor(readonly kind: 'partial' | GmailConnectionError) { super(kind); this.name = 'RunStop'; }
}

const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

export function createGmailConnector(ctx: SaveSphereContext, deps: GmailConnectorDeps): GmailConnector {
  const { db } = ctx;
  const store: GmailStore = createGmailStore(db);
  const endpoints = deps.endpoints ?? GOOGLE_GMAIL_ENDPOINTS;
  const doFetch: GmailFetch = deps.fetch ?? ((input, init) => fetch(input, init));
  const caps = { messages: deps.caps?.messages ?? GMAIL_RUN_MESSAGE_CAP, calls: deps.caps?.calls ?? GMAIL_RUN_CALL_CAP, pages: deps.caps?.pages ?? GMAIL_RUN_PAGE_CAP };
  const running = new Set<string>();
  /** What the one waiting consent was started for (never a secret). */
  let meta: { pendingId: string; labelName: string; connectionId?: string; purpose?: 'send' } | undefined;
  /** True only while the send consent's authorization URL is being built (the one `begin` call of `send.startConsent`). */
  let buildingSend = false;

  // ---- audit -------------------------------------------------------------------------------------------------------------------------------

  const auditChange = (actor: SaveSphereActor, connection: string, change: string, extra: Record<string, string | number | boolean> = {}): void => {
    auditEvent(ctx, { event: 'savesphere.mail-connection-changed', actor, at: ctx.now(), dedupeKey: `gmail.changed:${ctx.newId()}`, detail: { connection, change, ...extra } });
  };

  // ---- views -------------------------------------------------------------------------------------------------------------------------------

  function warningsOf(row: ConnectionRow): GmailConnectionWarning[] {
    const linked = Date.parse(row.linkedAt);
    const proven = row.lastOkAt !== null && Date.parse(row.lastOkAt) - linked > TESTING_WINDOW_MS;
    if (proven) return [];
    const warnings: GmailConnectionWarning[] = ['testing-status-expiry'];
    if (row.lastOkAt === null) warnings.push('unverified-app-screen');
    if (row.lastError === 'reauthorize-needed' && Date.parse(row.lastPollAt ?? row.linkedAt) - linked < TESTING_WINDOW_MS) warnings.push('likely-testing-expiry');
    return warnings;
  }

  const viewOf = (row: ConnectionRow): MailConnection => ({
    id: row.id, provider: 'gmail', accountHint: row.accountHint, labelName: row.labelName, labelResolved: row.labelId !== null, enabled: row.enabled, state: row.state, lastError: row.lastError,
    lastPolledAt: row.lastPollAt, lastSucceededAt: row.lastOkAt, nextPollAt: row.nextPollAt, linkedAt: row.linkedAt, lastCounts: row.lastCounts, warnings: warningsOf(row),
  });

  const need = (id: string): ConnectionRow => {
    const row = store.get(id);
    if (row === undefined) throw new SaveSphereError('not-found', 'That mail connection does not exist.');
    return row;
  };

  const redirectUriOf = (origin: string | undefined): string | null => (origin === undefined ? null : `${origin}${HUB_SAVESPHERE_GMAIL_CALLBACK_PATH}`);

  // ---- consent -----------------------------------------------------------------------------------------------------------------------------

  const failureReason = (reason: string): GmailConsentFailure => ((GMAIL_CONSENT_FAILURES as readonly string[]).includes(reason) ? reason as GmailConsentFailure : 'unknown');

  const revoke = (refreshToken: string): Promise<boolean> => revokeGmailToken({ fetch: doFetch, endpoints, refreshToken });

  /** The whole link, inside the callback: exchange the code, read the account once, store the token, record the connection. Closed failures only. */
  async function completeLink(input: { clientId: string; clientSecret: string; redirectUri: string; code: string; codeVerifier: string }): Promise<
    { status: 'ok'; refreshToken: string } | { status: 'rejected'; error: string } | { status: 'no-refresh-token' | 'scope-refused' | 'invalid-response' | 'unreachable' }
  > {
    const exchanged = await exchangeGmailCode({ fetch: doFetch, endpoints, ...input });
    if (exchanged.status === 'rejected') return { status: 'rejected', error: exchanged.error };
    if (exchanged.status !== 'ok') return { status: exchanged.status };
    const { refreshToken, accessToken } = exchanged;
    let address: string;
    try {
      address = (await createGmailClient({ fetch: doFetch, endpoints, accessToken }).getProfile()).emailAddress;
    } catch (error) {
      await revoke(refreshToken);
      return { status: 'rejected', error: error instanceof GmailApiError && error.kind === 'api-disabled' ? 'api-disabled' : 'profile-failed' };
    }
    const labelName = meta?.labelName ?? GMAIL_DEFAULT_LABEL;
    const accountHash = accountHashOf('gmail', address);
    const at = ctx.now();
    const existing = store.findByAccount(accountHash);
    if (existing === undefined && store.count() >= GMAIL_CONNECTIONS_MAX) {
      await revoke(refreshToken);
      return { status: 'rejected', error: 'limit-reached' };
    }
    const id = existing?.id ?? ctx.newId();
    let previousToken: string | null = null;
    try { previousToken = deps.secrets.getToken(id); } catch { previousToken = null; }
    try {
      deps.secrets.putToken(id, refreshToken);
      commit(ctx, () => {
        if (existing === undefined) {
          store.insert({ id, accountHash, accountHint: maskAddress(address), labelName, at: iso(at) });
        } else {
          // A relink: the position is kept (Gmail may still know it), the failure state and the testing-window clock start again. A different label starts a first run for it.
          const labelChanged = existing.labelName !== labelName;
          store.update(id, {
            linkedAt: iso(at), enabled: true, state: 'never-polled', lastError: null, failures: 0, nextPollAt: null, accountHint: maskAddress(address),
            ...(labelChanged ? { labelName, labelId: null, historyId: null, syncCursor: null } : {}),
          }, iso(at));
        }
        auditChange({ kind: 'owner' }, id, 'linked', { relinked: existing !== undefined });
      });
    } catch {
      try { if (previousToken !== null) deps.secrets.putToken(id, previousToken); else deps.secrets.deleteToken(id); } catch { /* the next link replaces it */ }
      await revoke(refreshToken);
      return { status: 'rejected', error: 'store-failed' };
    }
    try { deps.markSecretExpected?.(true); } catch { /* provisioning status only */ }
    if (meta !== undefined) meta.connectionId = id;
    return { status: 'ok', refreshToken: '' };
  }

  const auditSend = (actor: SaveSphereActor, connection: string, event: 'savesphere.mail-send-scope-granted' | 'savesphere.mail-send-scope-revoked', extra: Record<string, boolean> = {}): void => {
    auditEvent(ctx, { event, actor, at: ctx.now(), dedupeKey: `gmail.send-scope:${ctx.newId()}`, detail: { provider: 'gmail', connection, ...extra } });
  };

  /**
   * The SEND consent's callback (Milestone 1041): exchanges the code, proves from the id token that the account that consented IS the connection's own (a different account is revoked and refused: `account-mismatch`),
   * and stores the send refresh token as a SECOND entry of the secret map (the read token is untouched). The send grant never replaces the read grant and the read link never asks for it.
   */
  async function completeSend(input: { clientId: string; clientSecret: string; redirectUri: string; code: string; codeVerifier: string }): Promise<
    { status: 'ok'; refreshToken: string } | { status: 'rejected'; error: string } | { status: 'no-refresh-token' | 'scope-refused' | 'invalid-response' | 'unreachable' }
  > {
    const connectionId = meta?.purpose === 'send' ? meta.connectionId : undefined;
    const row = connectionId === undefined ? undefined : store.get(connectionId);
    if (row === undefined) return { status: 'rejected', error: 'unknown' };
    const exchanged = await exchangeGmailSendCode({ fetch: doFetch, endpoints, ...input });
    if (exchanged.status === 'rejected') return { status: 'rejected', error: exchanged.error };
    if (exchanged.status !== 'ok') return { status: exchanged.status };
    const { refreshToken, email } = exchanged;
    if (accountHashOf('gmail', email) !== row.accountHash) {
      await revoke(refreshToken);
      return { status: 'rejected', error: 'account-mismatch' };
    }
    const key = sendTokenKey(row.id);
    let previous: string | null = null;
    try { previous = deps.secrets.getToken(key); } catch { previous = null; }
    try {
      deps.secrets.putToken(key, refreshToken);
      commit(ctx, () => { auditSend({ kind: 'owner' }, row.id, 'savesphere.mail-send-scope-granted'); });
    } catch {
      try { if (previous !== null) deps.secrets.putToken(key, previous); else deps.secrets.deleteToken(key); } catch { /* the next consent replaces it */ }
      await revoke(refreshToken);
      return { status: 'rejected', error: 'store-failed' };
    }
    try { deps.markSecretExpected?.(true); } catch { /* provisioning status only */ }
    return { status: 'ok', refreshToken: '' };
  }

  const authorizations = createOAuthAuthorizations({
    callbackPath: HUB_SAVESPHERE_GMAIL_CALLBACK_PATH,
    completesInline: true,
    buildAuthorizationUrl: (input) => (buildingSend ? buildGmailSendAuthorizationUrl : buildGmailAuthorizationUrl)({ endpoints, ...input }),
    exchangeCode: (input) => (meta?.purpose === 'send' ? completeSend(input) : completeLink(input)),
  }, { now: ctx.now });

  const validLabel = (raw: unknown): string => {
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (name.length === 0 || name.length > GMAIL_LABEL_NAME_MAX || !new RegExp(GMAIL_LABEL_NAME_PATTERN).test(name)) throw new SaveSphereError('invalid', 'The label name is not valid.');
    return name;
  };

  // ---- the poll ----------------------------------------------------------------------------------------------------------------------------

  interface Budget { messages: number; calls: number; pages: number }
  interface Run {
    row: ConnectionRow;
    accountRef: string;
    client: GmailClient;
    labelId: string;
    budget: Budget;
    counts: GmailPollCounts;
    /** Threads already handled in this run. */
    seen: Set<string>;
  }

  const receiptExists = (key: string): boolean => db.prepare('SELECT 1 AS x FROM capture_receipts WHERE key = ?').get(key) !== undefined;
  const spendCall = (run: Run): void => { if (run.budget.calls <= 0) throw new RunStop('partial'); run.budget.calls -= 1; };

  /** Captures every message of a Gmail thread, oldest first. Throws `RunStop('partial')` when a cap is reached. */
  async function captureThread(run: Run, threadId: string): Promise<void> {
    if (run.seen.has(threadId)) return;
    spendCall(run);
    let messages: Awaited<ReturnType<GmailClient['getThread']>>;
    try { messages = await run.client.getThread(threadId); } catch (error) {
      if (error instanceof GmailApiError && error.kind === 'not-found') { run.counts.skipped += 1; run.seen.add(threadId); return; }
      throw error;
    }
    // Remember the thread FIRST: a later reply (which Gmail does not label) is then recognised even when this run stops at a cap.
    commit(ctx, () => { store.addThread(run.row.id, threadId, iso(ctx.now())); store.pruneThreads(run.row.id, GMAIL_THREAD_TRACK_MAX); });
    for (const message of messages) {
      if (message.labelIds.includes('DRAFT')) { run.counts.skipped += 1; continue; }
      const sourceId = `${run.accountRef}:${message.id}`;
      if (receiptExists(deriveCaptureKey('gmail', sourceId, (bytes) => sha256Hex(bytes)))) { run.counts.duplicates += 1; continue; }
      if (message.sizeEstimate !== null && message.sizeEstimate > GMAIL_MESSAGE_MAX_BYTES) { run.counts.skipped += 1; continue; }
      if (run.budget.messages <= 0) throw new RunStop('partial');
      spendCall(run);
      run.budget.messages -= 1;
      let raw: Uint8Array;
      try { raw = (await run.client.getRawMessage(message.id)).raw; } catch (error) {
        if (error instanceof GmailApiError && (error.kind === 'not-found' || error.kind === 'too-large')) { run.counts.skipped += 1; continue; }
        throw error;
      }
      if (deps.mail === undefined) throw new RunStop('internal');
      try {
        const outcome = await deps.mail.captureRaw(raw, { channel: 'gmail', sourceId, account: run.accountRef, actor: SYSTEM_ACTOR });
        if (!outcome.ok) {
          // A message the parser refused is already audited and is never retried; a crashed worker is a transient failure of the Hub: stop and try again later.
          if (outcome.retryable) throw new RunStop('unavailable');
          run.counts.skipped += 1;
        } else if (outcome.replay || outcome.thread === 'seen-again') run.counts.duplicates += 1;
        else run.counts.captured += 1;
      } catch (error) {
        if (error instanceof SaveSphereError && (error.code === 'limit-exceeded' || error.code === 'invalid')) { run.counts.skipped += 1; continue; }
        throw error;
      }
    }
    run.seen.add(threadId);
  }

  const persistCursor = (run: Run, cursor: SyncCursor | null, historyId?: string): void => {
    run.row = { ...run.row, syncCursor: cursor === null ? null : JSON.stringify(cursor), ...(historyId === undefined ? {} : { historyId }) };
    store.update(run.row.id, { syncCursor: run.row.syncCursor, ...(historyId === undefined ? {} : { historyId }) }, iso(ctx.now()));
  };

  /** The label listing, then (a re-sync only) every remembered thread. Resumable through the cursor. */
  async function fullSync(run: Run, mode: 'initial' | 'resync', start: SyncCursor): Promise<void> {
    let cursor = start;
    persistCursor(run, cursor);
    if (cursor.phase === 'label') {
      for (;;) {
        if (run.budget.pages <= 0) throw new RunStop('partial');
        run.budget.pages -= 1;
        spendCall(run);
        const page = await run.client.listMessages({ labelId: run.labelId, ...(cursor.token === undefined ? {} : { pageToken: cursor.token }), maxResults: GMAIL_LIST_PAGE_SIZE });
        const threads = [...new Set(page.messages.map((m) => m.threadId))];
        for (const threadId of threads) await captureThread(run, threadId);
        // The page is finished: only now does the cursor move past it (a stop above re-reads the page, and its captured messages are skipped by their receipts).
        const next: SyncCursor = { ...cursor };
        delete next.token;
        cursor = page.nextPageToken === null ? { ...next, phase: 'threads' } : { ...next, token: page.nextPageToken };
        persistCursor(run, cursor);
        if (page.nextPageToken === null) break;
      }
    }
    if (mode === 'resync') {
      for (;;) {
        const batch = store.threadIdsAfter(run.row.id, cursor.after ?? '', 25);
        if (batch.length === 0) break;
        for (const threadId of batch) {
          await captureThread(run, threadId);
          cursor = { ...cursor, after: threadId };
          persistCursor(run, cursor);
        }
      }
    }
    persistCursor(run, null, cursor.start);
  }

  /** Starts a first run or a re-sync: takes the mailbox's current position BEFORE listing, so nothing that arrives during the walk is missed by the history that follows. */
  async function beginFullSync(run: Run, mode: 'initial' | 'resync'): Promise<void> {
    spendCall(run);
    const profile = await run.client.getProfile();
    run.counts.mode = mode;
    await fullSync(run, mode, { mode, start: profile.historyId, phase: 'label' });
  }

  async function incremental(run: Run): Promise<void> {
    run.counts.mode = 'incremental';
    for (;;) {
      if (run.budget.pages <= 0) throw new RunStop('partial');
      run.budget.pages -= 1;
      spendCall(run);
      let page: Awaited<ReturnType<GmailClient['listHistory']>>;
      try {
        page = await run.client.listHistory({ startHistoryId: run.row.historyId!, maxResults: GMAIL_HISTORY_PAGE_SIZE });
      } catch (error) {
        // Gmail no longer knows the position (it keeps about a week of history): a bounded re-sync, deduplicated by receipt and Message-ID.
        if (error instanceof GmailApiError && error.kind === 'not-found') { await beginFullSync(run, 'resync'); return; }
        throw error;
      }
      for (const record of page.records) {
        const threads: string[] = [];
        for (const added of record.labelsAdded) if (added.labelIds.includes(run.labelId)) threads.push(added.message.threadId);
        for (const added of record.messagesAdded) if (added.labelIds.includes(run.labelId) || store.hasThread(run.row.id, added.threadId)) threads.push(added.threadId);
        for (const threadId of new Set(threads)) await captureThread(run, threadId);
        // This record is done: the stored position moves past it, so a stop at a cap never repeats or skips finished work. The next page is a new read from this position.
        persistCursor(run, null, record.id);
      }
      if (page.nextPageToken === null) { persistCursor(run, null, page.historyId ?? run.row.historyId!); return; }
    }
  }

  const errorOfApi = (error: GmailApiError): GmailConnectionError =>
    error.kind === 'unauthorized' || error.kind === 'insufficient-scope' ? 'reauthorize-needed'
      : error.kind === 'api-disabled' ? 'api-disabled'
        : error.kind === 'rate-limited' ? 'rate-limited'
          : error.kind === 'unavailable' || error.kind === 'invalid-response' ? 'unavailable'
            : 'internal';

  const TRANSIENT: ReadonlySet<GmailConnectionError> = new Set(['rate-limited', 'unavailable', 'internal']);

  /** Writes the result of a run (state, counts, backoff) and the audit rows. */
  function finish(row: ConnectionRow, trigger: 'schedule' | 'owner', counts: GmailPollCounts, stop: 'ok' | 'partial' | GmailConnectionError, actor: SaveSphereActor): PollRunResult {
    const at = ctx.now();
    const previous = row;
    const ok = stop === 'ok' || stop === 'partial';
    const failures = ok ? 0 : TRANSIENT.has(stop as GmailConnectionError) ? previous.failures + 1 : previous.failures;
    const delay = ok ? null : TRANSIENT.has(stop as GmailConnectionError) ? Math.min(GMAIL_BACKOFF_BASE_MS * 2 ** Math.max(0, failures - 1), GMAIL_BACKOFF_MAX_MS) : stop === 'reauthorize-needed' ? null : GMAIL_BACKOFF_BASE_MS * 3;
    const state = ok ? (stop === 'partial' ? 'partial' as const : 'ok' as const) : TRANSIENT.has(stop as GmailConnectionError) && stop !== 'internal' ? 'backoff' as const : 'error' as const;
    const outcome: GmailPollOutcome = ok ? (stop as 'ok' | 'partial') : state === 'backoff' ? 'backoff' : 'error';
    const lastError = ok ? null : stop as GmailConnectionError;
    const total = counts.captured + counts.duplicates + counts.skipped + counts.failed;
    commit(ctx, () => {
      if (store.get(row.id) === undefined) return; // removed while the poll ran
      store.update(row.id, {
        state, lastError, failures, nextPollAt: delay === null ? null : iso(at + delay), lastPollAt: iso(at), ...(ok ? { lastOkAt: iso(at) } : {}), lastCounts: counts,
      }, iso(at));
      // A run that found nothing and changed nothing is not audited (five-minute polls would fill the log); a run that did something, or whose state changed for the worse, is.
      if (total > 0 || (!ok && previous.lastError !== lastError)) {
        auditEvent(ctx, {
          event: 'savesphere.mail-connector-polled', outcome: ok ? 'success' : 'failure', actor, at, dedupeKey: `gmail.polled:${ctx.newId()}`,
          detail: { connection: row.id, trigger, mode: counts.mode, outcome, captured: counts.captured, duplicates: counts.duplicates, skipped: counts.skipped, failed: counts.failed, ...(lastError === null ? {} : { error: lastError }) },
        });
      }
      if (stop === 'reauthorize-needed' && previous.lastError !== 'reauthorize-needed') auditChange(SYSTEM_ACTOR, row.id, 'reauthorize-needed');
    });
    return { outcome, counts };
  }

  async function poll(rowIn: ConnectionRow, trigger: 'schedule' | 'owner', actor: SaveSphereActor): Promise<PollRunResult> {
    const counts: GmailPollCounts = { mode: rowIn.syncCursor !== null ? (readCursor(rowIn.syncCursor)?.mode ?? 'initial') : rowIn.historyId === null ? 'initial' : 'incremental', captured: 0, duplicates: 0, skipped: 0, failed: 0 };
    let stop: 'ok' | 'partial' | GmailConnectionError = 'ok';
    try {
      const google = deps.google();
      if (google.state !== 'ready') throw new RunStop('client-missing');
      let token: string | null;
      try { token = deps.secrets.getToken(rowIn.id); } catch { throw new RunStop('secret-unreadable'); }
      if (token === null) throw new RunStop('reauthorize-needed');
      const refreshed = await refreshGmailAccessToken({ fetch: doFetch, endpoints, clientId: google.clientId, clientSecret: google.clientSecret, refreshToken: token });
      if (refreshed.status === 'revoked') throw new RunStop('reauthorize-needed');
      if (refreshed.status === 'rejected') throw new RunStop(refreshed.error === 'invalid_client' ? 'client-missing' : 'unavailable');
      if (refreshed.status !== 'ok') throw new RunStop('unavailable');
      const client = createGmailClient({ fetch: doFetch, endpoints, accessToken: refreshed.accessToken });

      // The label: its id by name (a renamed label keeps its id; a deleted and recreated one gets a new id, which starts a first run).
      const budget: Budget = { messages: caps.messages, calls: caps.calls, pages: caps.pages };
      budget.calls -= 1;
      const labels = await client.listLabels();
      const wanted = rowIn.labelName.toLowerCase();
      const found = labels.find((label) => rowIn.labelId !== null && label.id === rowIn.labelId) ?? labels.find((label) => label.name.toLowerCase() === wanted);
      if (found === undefined) throw new RunStop('label-not-found');
      if (found.type === 'system') throw new RunStop('label-is-system');
      let row = rowIn;
      if (found.id !== row.labelId) {
        const reset = row.labelId !== null;
        store.update(row.id, { labelId: found.id, ...(reset ? { historyId: null, syncCursor: null } : {}) }, iso(ctx.now()));
        row = { ...row, labelId: found.id, ...(reset ? { historyId: null, syncCursor: null } : {}) };
      }
      const run: Run = { row, accountRef: row.accountHash.slice(0, 32), client, labelId: found.id, budget, counts, seen: new Set() };

      const cursor = readCursor(row.syncCursor);
      try {
        if (cursor !== null) { counts.mode = cursor.mode; await fullSync(run, cursor.mode, cursor); }
        else if (row.historyId === null) await beginFullSync(run, 'initial');
        else await incremental(run);
      } catch (error) {
        if (error instanceof RunStop) throw error;
        if (error instanceof GmailApiError) throw new RunStop(errorOfApi(error));
        throw new RunStop('internal');
      }
    } catch (error) {
      if (error instanceof RunStop) stop = error.kind;
      else if (error instanceof GmailApiError) stop = errorOfApi(error);
      else stop = 'internal';
    }
    return finish(rowIn, trigger, counts, stop, actor);
  }

  async function pollOne(id: string, trigger: 'schedule' | 'owner', actor: SaveSphereActor): Promise<MailConnectionPollResponse> {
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

  // ---- the send grant (the email digest, Milestone 1041) -------------------------------------------------------------------------------------

  const readSendToken = (id: string): string | null => {
    try { return deps.secrets.getToken(sendTokenKey(id)); } catch { return null; }
  };

  const send: MailSendAccess = {
    hasSendGrant: (id) => store.get(id) !== undefined && readSendToken(id) !== null,

    startConsent(id) {
      const row = need(id);
      const google = deps.google();
      if (google.state !== 'ready') throw new GmailSetupError(google.state);
      buildingSend = true;
      let started: ReturnType<typeof authorizations.begin>;
      try { started = authorizations.begin({ clientId: google.clientId, clientSecret: google.clientSecret, redirectOrigin: google.redirectOrigin }); } finally { buildingSend = false; }
      meta = { pendingId: started.pendingId, labelName: row.labelName, connectionId: id, purpose: 'send' };
      return { pendingId: started.pendingId, authorizationUrl: started.authorizationUrl, redirectUri: started.redirectUri, expiresAt: started.expiresAt };
    },

    async revoke(id, actor) {
      need(id);
      const token = readSendToken(id);
      try { deps.secrets.deleteToken(sendTokenKey(id)); } catch { /* an unreadable map cannot be edited; the grant is never read again */ }
      const providerRevoked = token === null ? false : await revoke(token);
      commit(ctx, () => { auditSend(actor, id, 'savesphere.mail-send-scope-revoked', { providerRevoked }); });
      return { providerRevoked };
    },

    async open(id) {
      const row = store.get(id);
      if (row === undefined) throw new DigestSendError('account-missing');
      const google = deps.google();
      if (google.state !== 'ready') throw new DigestSendError('client-missing');
      let sendToken: string | null;
      let readToken: string | null;
      try { sendToken = deps.secrets.getToken(sendTokenKey(id)); readToken = deps.secrets.getToken(id); } catch { throw new DigestSendError('secret-unreadable'); }
      if (sendToken === null) throw new DigestSendError('send-scope-missing');
      if (readToken === null) throw new DigestSendError('reauthorize-needed');
      const refresh = async (token: string): Promise<string> => {
        const refreshed = await refreshGmailAccessToken({ fetch: doFetch, endpoints, clientId: google.clientId, clientSecret: google.clientSecret, refreshToken: token });
        if (refreshed.status === 'revoked') throw new DigestSendError('reauthorize-needed');
        if (refreshed.status === 'rejected') throw new DigestSendError(refreshed.error === 'invalid_client' ? 'client-missing' : 'unavailable');
        if (refreshed.status !== 'ok') throw new DigestSendError('unavailable');
        return refreshed.accessToken;
      };
      // The address is the PROVIDER's answer for the connected account (read with the read grant), and must be the account this connection was linked for.
      let address: string;
      try { address = (await createGmailClient({ fetch: doFetch, endpoints, accessToken: await refresh(readToken) }).getProfile()).emailAddress; } catch (error) {
        if (error instanceof DigestSendError) throw error;
        throw new DigestSendError(error instanceof GmailApiError && error.kind === 'unauthorized' ? 'reauthorize-needed' : 'unavailable');
      }
      if (accountHashOf('gmail', address) !== row.accountHash) throw new DigestSendError('account-mismatch');
      return { provider: 'gmail', address, getToken: () => refresh(sendToken), apiBase: endpoints.apiBase, fetch: doFetch };
    },
  };

  // ---- the service -------------------------------------------------------------------------------------------------------------------------

  return {
    authorizations,
    send,

    list() {
      const google = deps.google();
      return {
        connections: store.list().map(viewOf),
        google: { client: google.state, redirectUri: redirectUriOf(google.redirectOrigin) },
        defaultLabel: GMAIL_DEFAULT_LABEL,
        pollIntervalMinutes: GMAIL_POLL_INTERVAL_MINUTES,
      };
    },

    startConsent(input) {
      const google = deps.google();
      if (google.state !== 'ready') throw new GmailSetupError(google.state);
      const labelName = input.labelName === undefined ? GMAIL_DEFAULT_LABEL : validLabel(input.labelName);
      const started = authorizations.begin({ clientId: google.clientId, clientSecret: google.clientSecret, redirectOrigin: google.redirectOrigin });
      meta = { pendingId: started.pendingId, labelName };
      return { pendingId: started.pendingId, authorizationUrl: started.authorizationUrl, redirectUri: started.redirectUri, expiresAt: started.expiresAt };
    },

    consentStatus(pendingId) {
      const status = authorizations.status(pendingId);
      if (status.state === 'failed') return { state: 'failed', reason: failureReason(status.reason), connectionId: null };
      if (status.state === 'authorized') return { state: 'authorized', reason: null, connectionId: meta?.pendingId === pendingId ? meta.connectionId ?? null : null };
      return { state: status.state, reason: null, connectionId: null };
    },

    setLabel(id, labelName, actor) {
      need(id);
      const name = validLabel(labelName);
      return commit(ctx, () => {
        const at = iso(ctx.now());
        store.update(id, { labelName: name, labelId: null, historyId: null, syncCursor: null, state: 'never-polled', lastError: null, failures: 0, nextPollAt: null }, at);
        auditChange(actor, id, 'label-changed');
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

    async remove(id, actor) {
      need(id);
      let token: string | null = null;
      try { token = deps.secrets.getToken(id); } catch { token = null; }
      const sendToken = readSendToken(id);
      try { deps.secrets.deleteToken(id); } catch { /* an unreadable map cannot be edited; the row is removed regardless and the token never read again */ }
      try { deps.secrets.deleteToken(sendTokenKey(id)); } catch { /* the same */ }
      if (sendToken !== null) { const providerRevoked = await revoke(sendToken); commit(ctx, () => { auditSend(actor, id, 'savesphere.mail-send-scope-revoked', { providerRevoked, removed: true }); }); }
      const revoked = token === null ? false : await revoke(token);
      commit(ctx, () => {
        store.delete(id);
        auditChange(actor, id, 'removed', { revoked });
      });
      if (store.count() === 0) { try { deps.markSecretExpected?.(false); } catch { /* provisioning status only */ } }
      return { removed: true, revoked };
    },

    pollNow: (id, actor) => pollOne(id, 'owner', actor),

    async pollDue(signal) {
      const at = ctx.now();
      let polled = 0;
      let attention = false;
      for (const row of store.list()) {
        if (signal?.aborted === true) break;
        if (!row.enabled || (row.state === 'error' && row.lastError === 'reauthorize-needed')) continue;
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


import { NOTIFY_KINDS, digestDue, hostTimeZone, isInQuietHours, nextDigestAt } from '@dude-devtools/savesphere';
import type { NotifyAllCounts, NotifyPreferences } from '@dude-devtools/savesphere';
import type {
  DigestFailureCode, DigestSendProvider, SaveSphereDigestAccount, SaveSphereDigestConsentStart, SaveSphereDigestRevokeResponse, SaveSphereDigestState, SaveSphereDigestTestResponse, SaveSphereDigestUpdate,
} from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import { SYSTEM_ACTOR, SaveSphereError, auditEvent, commit, iso } from '../../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../../context.js';
import { DigestSendError } from '../../mail/mail-send-access.js';
import type { MailSendAccess } from '../../mail/mail-send-access.js';
import type { ResurfaceService } from '../../resurface/resurface-service.js';
import { countGuestActivity } from '../../sharing/guest-records.js';
import { readSharingSettings } from '../../sharing/sharing-settings.js';
import { readReminderSettings } from '../../structure/reminder-settings.js';
import { readNotifyPreferences } from '../notify-service.js';
import type { NotifyService } from '../notify-service.js';
import { DIGEST_EXAMPLE_COUNTS, DIGEST_EXAMPLE_GUEST_ACTIVITY, buildDigestMessage, validateDigestHubUrl } from './digest-template.js';
import type { DigestMessage } from './digest-template.js';
import { sendDigestViaGmail } from './gmail-sender.js';
import { sendDigestViaGraph } from './graph-sender.js';
import { readDigestState, writeDigestState } from './digest-state.js';
import type { DigestStateRow } from './digest-state.js';
import type { SendResult } from './send-failure.js';

/**
 * The email digest (32-SS5, Milestone 1041; PD-260, PD-263, PD-264): the schedule tick (the queue kind `notify.email-digest`), the owner's routes and the breaker. It sends ONE fixed-template message (`digest-template.ts`) through the
 * owner's own connected Gmail or Microsoft 365 account (`gmail-sender.ts`, `graph-sender.ts`), to that account's own address, and writes counts to the audit log, never content.
 *
 * **When.** The schedule is the `digest` group of the notification preferences (daily or weekly, a wall-clock time in the owner's zone: the reminder settings' zone, else the Hub host's, and the state says which). `nextDigestAt`
 * (portable) answers from the baseline (the last send, or when the schedule was turned on or changed): a Hub that was down finds ONE due slot and sends ONCE (at most one catch-up), then the baseline moves to that send.
 *
 * **What decides whether it goes.** In order: the schedule is on and no breaker is set; the retry clock has passed; the digest is due; the Hub has a usable address for the link; the chosen account exists, is not IMAP and has a send grant;
 * then the counts of `collectDueCounts` for the `email-digest` channel (the vault, trash and archive never counted; kinds the owner turned off are zero): **paused** (the global switch) skips this tick and leaves the digest due, so it goes
 * once after the pause; **quiet hours** defer the digest to the window's end (the portable rule `decideDelivery` already applies to the digest; nothing is dropped); **all zero** sends nothing (`nothing-to-send`) and the baseline moves, so the
 * next look is the next slot. An empty digest is never sent.
 *
 * **Failures.** A closed code (`DigestFailureCode`). Transient ones (`rate-limited`, `unavailable`, `timeout`, `internal`, `rejected`) back off (5 minutes, then x4, to 6 hours) and count toward the breaker; after `DIGEST_BREAKER_FAILURES` in a row the
 * digest stops (`too-many-failures`). A problem only the owner can fix (a missing or mismatched send grant, a refused token, a missing client or secret, a removed account) stops it at once, visibly (`disabledReason`). Saving the
 * schedule again, or a successful test send, clears it. A set-up gap (`no-hub-url`, `no-account`) is rechecked hourly and never counts toward the breaker.
 */
export const DIGEST_BREAKER_FAILURES = 5;
export const DIGEST_BACKOFF_BASE_MS = 5 * 60_000;
export const DIGEST_BACKOFF_MAX_MS = 6 * 3600_000;
export const DIGEST_SETUP_RECHECK_MS = 3600_000;

const TRANSIENT: ReadonlySet<DigestFailureCode> = new Set(['rate-limited', 'unavailable', 'timeout', 'internal', 'rejected']);
const OWNER_ACTION: ReadonlySet<DigestFailureCode> = new Set(['send-scope-missing', 'account-mismatch', 'reauthorize-needed', 'client-missing', 'secret-unreadable', 'account-missing', 'imap-cannot-send']);

/** A refusal of an owner request, answered with a closed reason (`SAVESPHERE_ERROR_REASONS`). */
export class DigestRefusal extends Error {
  constructor(readonly reason: 'imap-cannot-send' | 'no-hub-url' | 'no-send-account' | 'send-scope-missing', message: string) {
    super(message);
    this.name = 'DigestRefusal';
  }
}

export type DigestRunOutcome = 'off' | 'disabled' | 'backoff' | 'not-due' | 'busy' | 'paused' | 'quiet-hours' | 'nothing-to-send' | 'sent' | 'failed';
export interface DigestRunResult { outcome: DigestRunOutcome; code?: DigestFailureCode }

/** What the digest needs of a connection list: id, provider and a masked address hint. */
interface ConnectionLists {
  gmail: (() => Array<{ id: string; accountHint: string }>) | undefined;
  graph: (() => Array<{ id: string; accountHint: string }>) | undefined;
  imap: (() => Array<{ id: string; usernameHint: string }>) | undefined;
}

export interface DigestServiceDeps {
  ctx: SaveSphereContext;
  resurface: Pick<ResurfaceService, 'dueCounts'>;
  notify: Pick<NotifyService, 'updatePreferences'>;
  /** The connectors' send access and connection lists; any may be absent. */
  gmail?: { send: MailSendAccess; list(): { connections: Array<{ id: string; accountHint: string }> } } | undefined;
  graph?: { send: MailSendAccess; list(): { connections: Array<{ id: string; accountHint: string }> } } | undefined;
  imap?: { list(): { connections: Array<{ id: string; usernameHint: string }> } } | undefined;
  /** The Hub's public address (the one link of the digest), re-read per use; `undefined` while there is none. */
  hubUrl: () => string | undefined;
  /** Spec seams. */
  random?: (size: number) => Buffer;
  timeoutMs?: number;
}

export interface DigestService {
  state(): SaveSphereDigestState;
  update(input: SaveSphereDigestUpdate, actor: SaveSphereActor): SaveSphereDigestState;
  sendTest(actor: SaveSphereActor): Promise<SaveSphereDigestTestResponse>;
  startConsent(connectionId: string, actor: SaveSphereActor): SaveSphereDigestConsentStart;
  revoke(connectionId: string, actor: SaveSphereActor): Promise<SaveSphereDigestRevokeResponse>;
  /** The scheduled tick (queue kind `notify.email-digest`): at most one send, never throws. */
  runDue(signal?: AbortSignal): Promise<DigestRunResult>;
}

const backoffMs = (failures: number): number => Math.min(DIGEST_BACKOFF_BASE_MS * 4 ** Math.max(0, failures - 1), DIGEST_BACKOFF_MAX_MS);

export function createDigestService(deps: DigestServiceDeps): DigestService {
  const { ctx } = deps;
  const db: Db = ctx.db;
  let running = false;

  const zone = (): string => {
    const tz = readReminderSettings(db).ownerTimeZone;
    return tz === '' ? hostTimeZone() : tz;
  };

  interface Account { id: string; provider: 'gmail' | 'microsoft' | 'imap'; accountHint: string }
  const accounts = (): Account[] => {
    const out: Account[] = [];
    try { for (const c of deps.gmail?.list().connections ?? []) out.push({ id: c.id, provider: 'gmail', accountHint: c.accountHint }); } catch { /* a connector that cannot list contributes nothing */ }
    try { for (const c of deps.graph?.list().connections ?? []) out.push({ id: c.id, provider: 'microsoft', accountHint: c.accountHint }); } catch { /* the same */ }
    try { for (const c of deps.imap?.list().connections ?? []) out.push({ id: c.id, provider: 'imap', accountHint: c.usernameHint }); } catch { /* the same */ }
    return out;
  };
  const accessOf = (provider: Account['provider']): MailSendAccess | undefined => (provider === 'gmail' ? deps.gmail?.send : provider === 'microsoft' ? deps.graph?.send : undefined);
  const grantedOf = (account: Account): boolean => account.provider !== 'imap' && accessOf(account.provider)?.hasSendGrant(account.id) === true;

  const accountView = (account: Account): SaveSphereDigestAccount => ({
    id: account.id, provider: account.provider, accountHint: account.accountHint.slice(0, 320), canSend: account.provider !== 'imap', sendScopeGranted: grantedOf(account),
    reason: account.provider === 'imap' ? 'imap-cannot-send' : null,
  });

  /** Guest updates the digest would report since its baseline; 0 when the owner does not want them there or has paused. */
  const guestCount = (prefs: NotifyPreferences, since: string | null): number =>
    prefs.pauseAll || !prefs.channels['email-digest'].enabled || !prefs.guestActivity.digest ? 0 : countGuestActivity(db, since);
  /** The sample count of the preview and the test send: shown only when the digest can have a guest line. */
  const exampleGuests = (): number => (readSharingSettings(db).enabled && readNotifyPreferences(db).guestActivity.digest ? DIGEST_EXAMPLE_GUEST_ACTIVITY : 0);

  const urlOf = (): string | null => validateDigestHubUrl(deps.hubUrl());

  /** The set-up problem that stops a send right now, in the order the owner fixes them, or null. */
  function setupProblem(state: DigestStateRow): DigestFailureCode | null {
    if (urlOf() === null) return 'no-hub-url';
    if (state.accountId === null) return 'no-account';
    const account = accounts().find((a) => a.id === state.accountId);
    if (account === undefined) return 'account-missing';
    if (account.provider === 'imap') return 'imap-cannot-send';
    if (!grantedOf(account)) return 'send-scope-missing';
    return null;
  }

  const save = (state: DigestStateRow): void => { writeDigestState(db, state, iso(ctx.now())); };

  function auditSent(actor: SaveSphereActor, input: { provider: DigestSendProvider | 'unknown'; accountId: string; counts: NotifyAllCounts; guestActivity: number; total: number; test: boolean; code: DigestFailureCode | null }): void {
    auditEvent(ctx, {
      event: 'savesphere.email-digest-sent', actor, at: ctx.now(), outcome: input.code === null ? 'success' : 'failure', dedupeKey: `email-digest:${ctx.newId()}`,
      detail: {
        total: input.total, reminder: input.counts.reminder, task: input.counts.task, cards: input.counts.cards, review: input.counts.review, provider: input.provider, account: input.accountId, test: input.test,
        ...(input.guestActivity === 0 ? {} : { guest: input.guestActivity }),
        ...(input.code === null ? {} : { failure: input.code }),
      },
    });
  }

  /** Opens the account and sends one message. Never throws: a closed code. */
  async function transmit(account: Account, message: DigestMessage): Promise<{ provider: DigestSendProvider; result: SendResult } | { provider: DigestSendProvider | null; code: DigestFailureCode }> {
    const access = accessOf(account.provider);
    if (account.provider === 'imap') return { provider: null, code: 'imap-cannot-send' };
    if (access === undefined) return { provider: account.provider, code: 'internal' };
    try {
      const opened = await access.open(account.id);
      const now = new Date(ctx.now());
      const timeout = deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs };
      const result = opened.provider === 'gmail'
        ? await sendDigestViaGmail({ fetch: opened.fetch, apiBase: opened.apiBase, getToken: opened.getToken, accountAddress: opened.address, message, now, ...timeout, ...(deps.random === undefined ? {} : { random: deps.random }) })
        : await sendDigestViaGraph({ fetch: opened.fetch, apiBase: opened.apiBase, getToken: opened.getToken, accountAddress: opened.address, message, ...timeout });
      return { provider: opened.provider, result };
    } catch (error) {
      return { provider: account.provider, code: error instanceof DigestSendError ? error.code : 'internal' };
    }
  }

  /** Records a failed scheduled attempt: backoff and the breaker for a transient code, a stop for an owner-action code, a recheck for a set-up gap. */
  function recordFailure(state: DigestStateRow, code: DigestFailureCode): void {
    const at = ctx.now();
    const next: DigestStateRow = { ...state, lastOutcome: { at: iso(at), outcome: 'failed', code } };
    if (OWNER_ACTION.has(code)) {
      next.disabled = code;
      next.nextAttemptAt = null;
    } else if (TRANSIENT.has(code)) {
      next.failures = state.failures + 1;
      if (next.failures >= DIGEST_BREAKER_FAILURES) { next.disabled = 'too-many-failures'; next.nextAttemptAt = null; } else next.nextAttemptAt = iso(at + backoffMs(next.failures));
    } else {
      next.nextAttemptAt = iso(at + DIGEST_SETUP_RECHECK_MS);
    }
    save(next);
  }

  // ---- the tick ---------------------------------------------------------------------------------------------------------------------------

  async function runDueInner(signal?: AbortSignal): Promise<DigestRunResult> {
    const prefs = readNotifyPreferences(db);
    if (!prefs.digest.enabled) return { outcome: 'off' };
    let state = readDigestState(db);
    if (state.disabled !== null) return { outcome: 'disabled', code: state.disabled };
    const at = ctx.now();
    if (state.nextAttemptAt !== null && at < Date.parse(state.nextAttemptAt)) return { outcome: 'backoff' };
    if (state.since === null && state.lastSentAt === null) {
      // The schedule was turned on by the general preferences route (no baseline yet): start counting from now.
      state = { ...state, since: iso(at) };
      save(state);
      return { outcome: 'not-due' };
    }
    const tz = zone();
    if (!digestDue(prefs, tz, state.since ?? state.lastSentAt ?? iso(at), at)) return { outcome: 'not-due' };
    if (signal?.aborted === true) return { outcome: 'busy' };

    const problem = setupProblem(state);
    if (problem !== null) {
      recordFailure(state, problem);
      return { outcome: 'failed', code: problem };
    }
    const counted = deps.resurface.dueCounts({ prefs, channel: 'email-digest', tz });
    const guestActivity = guestCount(prefs, state.since ?? state.lastSentAt);
    // The due counts are already zero inside quiet hours; the guest line waits for the window's end with them.
    if (guestActivity > 0 && isInQuietHours(prefs, at, tz)) return { outcome: 'quiet-hours' };
    const total = NOTIFY_KINDS.reduce((sum, kind) => sum + counted.counts[kind], guestActivity);
    if (total === 0) {
      if (prefs.pauseAll) return { outcome: 'paused' };
      if (counted.deferUntil !== undefined) return { outcome: 'quiet-hours' };
      save({ ...state, since: iso(at), lastOutcome: { at: iso(at), outcome: 'nothing-to-send', code: null } });
      return { outcome: 'nothing-to-send' };
    }
    const message = buildDigestMessage({ counts: counted.counts, guestActivity, hubUrl: deps.hubUrl() });
    if (typeof message === 'string') {
      if (message === 'no-hub-url') { recordFailure(state, 'no-hub-url'); return { outcome: 'failed', code: 'no-hub-url' }; }
      save({ ...state, since: iso(at), lastOutcome: { at: iso(at), outcome: 'nothing-to-send', code: null } });
      return { outcome: 'nothing-to-send' };
    }
    const account = accounts().find((a) => a.id === state.accountId)!;
    const sent = await transmit(account, message);
    const provider: DigestSendProvider | 'unknown' = sent.provider ?? 'unknown';
    if ('code' in sent) {
      commit(ctx, () => { auditSent(SYSTEM_ACTOR, { provider, accountId: account.id, counts: message.counts, guestActivity: message.guestActivity, total: message.total, test: false, code: sent.code }); recordFailure(state, sent.code); });
      return { outcome: 'failed', code: sent.code };
    }
    if (sent.result.status === 'failed') {
      const code = sent.result.code;
      commit(ctx, () => { auditSent(SYSTEM_ACTOR, { provider, accountId: account.id, counts: message.counts, guestActivity: message.guestActivity, total: message.total, test: false, code }); recordFailure(state, code); });
      return { outcome: 'failed', code };
    }
    const sentAt = iso(ctx.now());
    commit(ctx, () => {
      save({ ...state, since: sentAt, lastSentAt: sentAt, lastOutcome: { at: sentAt, outcome: 'sent', code: null }, failures: 0, nextAttemptAt: null });
      auditSent(SYSTEM_ACTOR, { provider, accountId: account.id, counts: message.counts, guestActivity: message.guestActivity, total: message.total, test: false, code: null });
    });
    return { outcome: 'sent' };
  }

  const exampleState = (): SaveSphereDigestState['preview'] => {
    const message = buildDigestMessage({ counts: DIGEST_EXAMPLE_COUNTS, guestActivity: exampleGuests(), hubUrl: urlOf() ?? 'https://your-hub.example' });
    return typeof message === 'string' ? { subject: '', text: '' } : { subject: message.subject, text: message.text.replace(/\r\n/g, '\n') };
  };

  // ---- the service -----------------------------------------------------------------------------------------------------------------------

  const view = (): SaveSphereDigestState => {
    const prefs = readNotifyPreferences(db);
    const state = readDigestState(db);
    const tz = zone();
    const list = accounts();
    const at = ctx.now();
    let nextAt: string | null = null;
    if (prefs.digest.enabled && state.disabled === null) {
      const base = nextDigestAt(prefs, tz, state.since ?? state.lastSentAt ?? iso(at), at);
      if (base !== null) {
        const retry = state.nextAttemptAt === null ? 0 : Date.parse(state.nextAttemptAt);
        nextAt = new Date(Math.max(base.getTime(), retry)).toISOString();
      }
    }
    const disabledReason = state.disabled ?? (prefs.digest.enabled ? setupProblem(state) : null);
    return {
      accounts: list.map(accountView), accountId: state.accountId, schedule: { ...prefs.digest }, timeZone: tz, hubUrlConfigured: urlOf() !== null,
      lastSentAt: state.lastSentAt, nextAt, lastOutcome: state.lastOutcome, disabledReason, failures: state.failures, preview: exampleState(),
    };
  };

  return {
    state: view,

    update(input, actor) {
      const list = accounts();
      const account = input.accountId === null ? undefined : list.find((a) => a.id === input.accountId);
      if (input.accountId !== null && account === undefined) throw new SaveSphereError('not-found', 'That mail connection does not exist.');
      if (account?.provider === 'imap') throw new DigestRefusal('imap-cannot-send', 'An IMAP connection cannot send email. Choose a Gmail or Microsoft 365 account.');
      if (input.enabled) {
        if (account === undefined) throw new DigestRefusal('no-send-account', 'Choose the Gmail or Microsoft 365 account the digest is sent from.');
        if (urlOf() === null) throw new DigestRefusal('no-hub-url', 'This Hub has no public address yet, so the digest has no link to give. Set up the Hub address first.');
        if (!grantedOf(account)) throw new DigestRefusal('send-scope-missing', 'Allow DUDE-DevTools to send the digest from this account first.');
      }
      const prefs = readNotifyPreferences(db);
      const before = readDigestState(db);
      const scheduleChanged = prefs.digest.enabled !== input.enabled || prefs.digest.cadence !== input.cadence || prefs.digest.time !== input.time || prefs.digest.weekday !== input.weekday;
      const accountChanged = before.accountId !== input.accountId;
      deps.notify.updatePreferences({
        ...prefs,
        channels: { ...prefs.channels, 'email-digest': { ...prefs.channels['email-digest'], enabled: input.enabled } },
        digest: { enabled: input.enabled, cadence: input.cadence, time: input.time, weekday: input.weekday },
      }, actor);
      commit(ctx, () => {
        const at = ctx.now();
        const next: DigestStateRow = { ...before, accountId: input.accountId };
        // Saving with the digest on starts counting from now whenever the schedule or the account changed, and always clears a stop (the owner has looked at it).
        if (input.enabled) {
          if (scheduleChanged || accountChanged || before.since === null) next.since = iso(at);
          next.failures = 0; next.nextAttemptAt = null; next.disabled = null;
        }
        save(next);
        if (accountChanged) auditEvent(ctx, { event: 'savesphere.settings-changed', actor, at, dedupeKey: `settings.changed:${ctx.newId()}`, detail: { setting: 'notify-digest', changed: 'account' } });
      });
      return view();
    },

    async sendTest(actor) {
      if (running) return { sent: false, code: 'internal', provider: null };
      running = true;
      try {
        const state = readDigestState(db);
        const problem = setupProblem(state);
        if (problem !== null) return { sent: false, code: problem, provider: null };
        const message = buildDigestMessage({ counts: DIGEST_EXAMPLE_COUNTS, guestActivity: exampleGuests(), hubUrl: deps.hubUrl(), test: true });
        if (typeof message === 'string') return { sent: false, code: message === 'no-hub-url' ? 'no-hub-url' : 'internal', provider: null };
        const account = accounts().find((a) => a.id === state.accountId)!;
        const sent = await transmit(account, message);
        const code: DigestFailureCode | null = 'code' in sent ? sent.code : sent.result.status === 'failed' ? sent.result.code : null;
        const provider = sent.provider === null || sent.provider === undefined ? 'unknown' as const : sent.provider;
        commit(ctx, () => {
          auditSent(actor, { provider, accountId: account.id, counts: message.counts, guestActivity: message.guestActivity, total: message.total, test: true, code });
          // A working test proves the account sends: it clears a stop (but never moves the schedule's baseline: a test is not a digest).
          if (code === null && (state.disabled !== null || state.failures > 0 || state.nextAttemptAt !== null)) save({ ...state, disabled: null, failures: 0, nextAttemptAt: null });
        });
        return { sent: code === null, code, provider: provider === 'unknown' ? null : provider };
      } finally {
        running = false;
      }
    },

    startConsent(connectionId, actor) {
      const account = accounts().find((a) => a.id === connectionId);
      if (account === undefined) throw new SaveSphereError('not-found', 'That mail connection does not exist.');
      if (account.provider === 'imap') throw new DigestRefusal('imap-cannot-send', 'An IMAP connection cannot send email. Choose a Gmail or Microsoft 365 account.');
      const access = accessOf(account.provider);
      if (access === undefined) throw new SaveSphereError('not-found', 'That mail connection does not exist.');
      return { provider: account.provider, ...access.startConsent(connectionId, actor) };
    },

    async revoke(connectionId, actor) {
      const account = accounts().find((a) => a.id === connectionId);
      if (account === undefined) throw new SaveSphereError('not-found', 'That mail connection does not exist.');
      if (account.provider === 'imap') throw new DigestRefusal('imap-cannot-send', 'An IMAP connection cannot send email, so it has no send grant.');
      const access = accessOf(account.provider);
      if (access === undefined) throw new SaveSphereError('not-found', 'That mail connection does not exist.');
      const { providerRevoked } = await access.revoke(connectionId, actor);
      // Revoking the grant of the sending account turns the digest off: it could not send, and it must not look as if it will.
      const state = readDigestState(db);
      if (state.accountId === connectionId && readNotifyPreferences(db).digest.enabled) {
        const prefs = readNotifyPreferences(db);
        deps.notify.updatePreferences({ ...prefs, channels: { ...prefs.channels, 'email-digest': { ...prefs.channels['email-digest'], enabled: false } }, digest: { ...prefs.digest, enabled: false } }, actor);
      }
      return { revoked: true, providerRevoked, provider: account.provider };
    },

    async runDue(signal) {
      if (running) return { outcome: 'busy' };
      running = true;
      try {
        return await runDueInner(signal);
      } catch {
        return { outcome: 'failed', code: 'internal' };
      } finally {
        running = false;
      }
    },
  };
}


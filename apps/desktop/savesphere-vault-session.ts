import { SAVESPHERE_VAULT_DESKTOP_LOCK_REASONS, SAVESPHERE_VAULT_TOKEN_TTL_SECONDS } from '@dude-devtools/contracts/hub';
import type { SaveSphereVaultDesktopLockReason } from '@dude-devtools/contracts/hub';
import { VAULT_FAILURE_MESSAGES } from '@dude-devtools/contracts';
import type { VaultAgentOp, VaultFailureCode, VaultOpParams, VaultOpResults } from '@dude-devtools/contracts';
import type { DesktopVaultLockReason, DesktopVaultStatus, DesktopVaultUnavailableReason } from '@dude-devtools/contracts/shared/models/platform-bridge.model';

/**
 * The desktop vault session (32-SS5, Milestone 1043, PD-261, PD-264). PURE: the Hub port, the availability probe, the clock and the timers are injected, so the whole state machine runs under node with a fake clock.
 * This module imports no Electron, no `node:fs`, no storage, no clipboard and no logging (`savesphere-vault-session.spec.ts` scans for each).
 *
 *   unavailable <--(availability)--> locked --unlock(password)--> unlocking --> unlocked --lock / idle / suspend / lock-screen / token expiry / Hub refusal / renderer reset--> locked
 *
 * Where the secrets live, and why main:
 * - The owner PASSWORD is a parameter of `unlock`, handed to the Hub port once and not kept (a JavaScript string cannot be overwritten; no field, closure or error ever references it after the call returns).
 * - The vault TOKEN (`dvt_`, 15 minutes at most) is held as the bytes of a `Buffer` in this closure only and is OVERWRITTEN with zeros at every lock; the string form exists only for the duration of one call. It goes to
 *   the Hub port and nowhere else: not to a view, an error, an event, a file, the Device State Store or the renderer. The Device Agent (a separate resident process that holds the device credential and the pinned Hub
 *   connection) only carries each call, statelessly; the session, and so every secret, is main's (`vault-proxy.ts` in the Agent).
 * - Every lock bumps an epoch: an answer that arrives after a lock is dropped, so a slow request can never repopulate a locked session or reset its timers.
 * - Idle: every validated request restarts the idle timer (the Hub's own idle timeout, clamped to 1 to 30 minutes, else five minutes); when it fires the session locks and tells the Hub (best effort).
 * - Online-only: `availability` is a LOCAL question (the Agent's connection status, no Hub request). Not available means no mint and no call; a vault request that finds the Hub unreachable locks the session.
 * - Unlock failures: five wrong passwords in a row, or the Hub's own 423 lockout, stop `unlock` from making any call for a minute (`retryAfterMs`); the Hub's throttle is the real limit and this only keeps main from adding to it.
 */

export const VAULT_IDLE_DEFAULT_MS = 5 * 60_000;
export const VAULT_IDLE_MIN_MS = 60_000;
export const VAULT_IDLE_MAX_MS = 30 * 60_000;
/** The token is requested for its longest life (`SAVESPHERE_VAULT_TOKEN_TTL_SECONDS.max`); the session locks this long before it ends so the last call never meets a dead token. */
export const VAULT_TOKEN_EXPIRY_MARGIN_MS = 5_000;
export const VAULT_UNLOCK_FAILURES_MAX = 5;
export const VAULT_UNLOCK_COOLDOWN_MS = 60_000;
/** How long a best-effort remote lock may take (quit and suspend must not wait on the network). */
export const VAULT_REMOTE_LOCK_TIMEOUT_MS = 3_000;
/** The owner typing or clicking on the vault page reaches the Hub at most this often (both idle clocks restart together). Under the shortest idle timeout. */
export const VAULT_ACTIVITY_MIN_MS = 15_000;
export const VAULT_TOKEN_LIFE_MAX_MS = SAVESPHERE_VAULT_TOKEN_TTL_SECONDS.max * 1000;

export class VaultSessionError extends Error {
  constructor(readonly code: VaultFailureCode, readonly retryAfterMs?: number, readonly unavailableReason?: DesktopVaultUnavailableReason) {
    super(VAULT_FAILURE_MESSAGES[code]);
    this.name = 'VaultSessionError';
  }
}

/** What the session needs of the Hub, as main's transport provides it. It throws `VaultSessionError` with a closed code, never a Hub message. */
export interface VaultSessionHub {
  mint(password: string): Promise<{ readonly token: string; readonly expiresAt: string }>;
  call(token: string, op: VaultAgentOp, params: object): Promise<unknown>;
}
export type VaultAvailability = { readonly available: true } | { readonly available: false; readonly reason: DesktopVaultUnavailableReason };
export interface VaultSessionTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}
export interface VaultSessionDeps {
  readonly hub: VaultSessionHub;
  /** A local question (the Agent's Hub connection state): no request to the Hub. */
  readonly availability: () => Promise<VaultAvailability>;
  readonly now: () => number;
  readonly timers: VaultSessionTimers;
  /** Called after every state change with the content-free status. */
  readonly onChange?: (status: DesktopVaultStatus) => void;
}

export interface VaultSession {
  /** The status now, after asking whether the vault can be used at all (a local question). */
  status(): Promise<DesktopVaultStatus>;
  /** The status without any question (what `onChange` carries). */
  snapshot(): DesktopVaultStatus;
  unlock(password: string): Promise<DesktopVaultStatus>;
  /** Locks at once, locally and synchronously; with `remote` also tells the Hub, best effort, and resolves when that settled or timed out. */
  lock(reason: DesktopVaultLockReason, options?: { readonly remote?: boolean }): Promise<DesktopVaultStatus>;
  request<O extends VaultAgentOp>(op: O, params: VaultOpParams[O]): Promise<VaultOpResults[O]>;
  /** Real user input on the vault page: restarts the idle clocks, never unlocks and never extends the token. */
  activity(): Promise<DesktopVaultStatus>;
  isUnlocked(): boolean;
}

const HUB_LOCK_REASONS: readonly string[] = SAVESPHERE_VAULT_DESKTOP_LOCK_REASONS;
const hubReason = (reason: DesktopVaultLockReason): SaveSphereVaultDesktopLockReason => (HUB_LOCK_REASONS.includes(reason) ? (reason as SaveSphereVaultDesktopLockReason) : 'manual');
const clampIdle = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(VAULT_IDLE_MAX_MS, Math.max(VAULT_IDLE_MIN_MS, Math.trunc(value))) : VAULT_IDLE_DEFAULT_MS;
const asCode = (error: unknown): VaultFailureCode => (error instanceof VaultSessionError ? error.code : 'failed');

export function createVaultSession(deps: VaultSessionDeps): VaultSession {
  const { hub, now, timers } = deps;
  let state: 'locked' | 'unlocking' | 'unlocked' = 'locked';
  let unavailable: DesktopVaultUnavailableReason | null = null;
  let lastLock: DesktopVaultLockReason | null = null;
  /** The token's bytes. Only this closure holds them; `zero` overwrites them. */
  let token: Buffer | null = null;
  let tokenExpiresAt: number | null = null;
  let idleMs = VAULT_IDLE_DEFAULT_MS;
  let idleDeadline: number | null = null;
  let idleTimer: unknown = null;
  let expiryTimer: unknown = null;
  let epoch = 0;
  let wrongInARow = 0;
  let blockedUntil = 0;

  const snapshot = (): DesktopVaultStatus => {
    const at = now();
    return {
      state: state === 'locked' && unavailable !== null ? 'unavailable' : state,
      unavailableReason: state === 'locked' ? unavailable : null,
      lastLock,
      idleTimeoutMs: idleMs,
      idleRemainingMs: state === 'unlocked' && idleDeadline !== null ? Math.max(0, idleDeadline - at) : null,
      tokenRemainingMs: state === 'unlocked' && tokenExpiresAt !== null ? Math.max(0, tokenExpiresAt - at) : null,
      retryAfterMs: blockedUntil > at ? blockedUntil - at : null,
    };
  };
  const emit = (): void => {
    try { deps.onChange?.(snapshot()); } catch { /* a listener never breaks the vault */ }
  };

  const clearTimers = (): void => {
    if (idleTimer !== null) timers.clearTimeout(idleTimer);
    if (expiryTimer !== null) timers.clearTimeout(expiryTimer);
    idleTimer = null;
    expiryTimer = null;
    idleDeadline = null;
  };
  /** Overwrites the token bytes and drops every reference. */
  const zero = (): void => {
    if (token !== null) token.fill(0);
    token = null;
    tokenExpiresAt = null;
  };
  const tokenText = (): string => (token === null ? '' : token.toString('latin1'));

  const armIdle = (): void => {
    if (idleTimer !== null) timers.clearTimeout(idleTimer);
    idleDeadline = now() + idleMs;
    const myEpoch = epoch;
    idleTimer = timers.setTimeout(() => { if (epoch === myEpoch) void lock('idle', { remote: true }); }, idleMs);
  };

  /** The local part of a lock: synchronous, always completes, returns the token text the remote part may still use once. */
  function lockLocal(reason: DesktopVaultLockReason): string | null {
    const had = state === 'unlocked' || state === 'unlocking';
    const text = state === 'unlocked' ? tokenText() : null;
    epoch += 1;
    clearTimers();
    zero();
    state = 'locked';
    if (had) lastLock = reason;
    emit();
    return text;
  }

  async function lock(reason: DesktopVaultLockReason, options: { readonly remote?: boolean } = {}): Promise<DesktopVaultStatus> {
    const text = lockLocal(reason);
    if (options.remote === true && text !== null && text !== '') {
      let timer: unknown = null;
      const timeout = new Promise<void>((resolve) => { timer = timers.setTimeout(resolve, VAULT_REMOTE_LOCK_TIMEOUT_MS); });
      try {
        await Promise.race([hub.call(text, 'lock', { reason: hubReason(reason) }).then(() => undefined, () => undefined), timeout]);
      } finally {
        if (timer !== null) timers.clearTimeout(timer);
      }
    }
    return snapshot();
  }

  async function refreshAvailability(): Promise<VaultAvailability> {
    let answer: VaultAvailability;
    try {
      answer = await deps.availability();
    } catch {
      answer = { available: false, reason: 'agent' };
    }
    const next = answer.available ? null : answer.reason;
    if (next !== unavailable) {
      unavailable = next;
      emit();
    }
    return answer;
  }

  const session: VaultSession = {
    snapshot,
    isUnlocked: () => state === 'unlocked',

    async status() {
      if (state !== 'unlocked' && state !== 'unlocking') await refreshAvailability();
      return snapshot();
    },

    async unlock(password) {
      if (state === 'unlocked') { armIdle(); return snapshot(); }
      if (state === 'unlocking') throw new VaultSessionError('conflict');
      const at = now();
      if (blockedUntil > at) throw new VaultSessionError('locked-out', blockedUntil - at);
      const availability = await refreshAvailability();
      if (!availability.available) throw new VaultSessionError('unavailable', undefined, availability.reason);
      const myEpoch = ++epoch;
      state = 'unlocking';
      emit();
      const failed = (code: VaultFailureCode): never => {
        if (epoch === myEpoch) { epoch += 1; zero(); clearTimers(); state = 'locked'; emit(); }
        if (code === 'wrong-password') {
          wrongInARow += 1;
          if (wrongInARow >= VAULT_UNLOCK_FAILURES_MAX) { blockedUntil = now() + VAULT_UNLOCK_COOLDOWN_MS; wrongInARow = 0; }
        } else if (code === 'locked-out') {
          blockedUntil = now() + VAULT_UNLOCK_COOLDOWN_MS;
        }
        throw new VaultSessionError(code, blockedUntil > now() ? blockedUntil - now() : undefined);
      };
      let minted: { readonly token: string; readonly expiresAt: string };
      try {
        minted = await hub.mint(password);
      } catch (error) {
        return failed(asCode(error));
      }
      if (epoch !== myEpoch) return failed('conflict');
      token = Buffer.from(minted.token, 'latin1');
      const expires = Date.parse(minted.expiresAt);
      tokenExpiresAt = Number.isFinite(expires) ? Math.min(expires, now() + VAULT_TOKEN_LIFE_MAX_MS) : now() + 60_000;
      let opened: { idleTimeoutMs?: unknown };
      try {
        opened = (await hub.call(tokenText(), 'unlock', {})) as { idleTimeoutMs?: unknown };
      } catch (error) {
        return failed(asCode(error));
      }
      if (epoch !== myEpoch) return failed('conflict');
      wrongInARow = 0;
      blockedUntil = 0;
      idleMs = clampIdle(opened.idleTimeoutMs);
      state = 'unlocked';
      unavailable = null;
      lastLock = null;
      armIdle();
      const toExpiry = Math.max(0, (tokenExpiresAt ?? now()) - now() - VAULT_TOKEN_EXPIRY_MARGIN_MS);
      expiryTimer = timers.setTimeout(() => { if (epoch === myEpoch) void lock('token-expired', { remote: true }); }, toExpiry);
      emit();
      return snapshot();
    },

    lock,

    async request(op, params) {
      if (state !== 'unlocked' || token === null) throw new VaultSessionError('vault-locked');
      const myEpoch = epoch;
      const availability = await refreshAvailability();
      if (epoch !== myEpoch) throw new VaultSessionError('vault-locked');
      if (!availability.available) {
        lockLocal('unavailable');
        throw new VaultSessionError('unavailable', undefined, availability.reason);
      }
      armIdle();
      let result: unknown;
      try {
        result = await hub.call(tokenText(), op, params);
      } catch (error) {
        const code = asCode(error);
        if (epoch === myEpoch) {
          // The Hub says the session is over (its own idle lock, a dead token) or cannot be reached: nothing here is still open, and the Hub needs no word from us.
          if (code === 'vault-locked') lockLocal('hub-locked');
          else if (code === 'session-ended') lockLocal('session-ended');
          else if (code === 'unavailable') lockLocal('unavailable');
        }
        throw new VaultSessionError(code);
      }
      // A lock that happened while the call was out: the answer is dropped, never returned.
      if (epoch !== myEpoch) throw new VaultSessionError('vault-locked');
      return result as VaultOpResults[typeof op];
    },

    async activity() {
      if (state !== 'unlocked' || idleDeadline === null || now() - (idleDeadline - idleMs) < VAULT_ACTIVITY_MIN_MS) return snapshot();
      // The Hub holds the idle lock that matters for a save, so it must hear too. A list read restarts its clock, is not audited, and its answer is dropped here.
      try {
        await session.request('list', {});
      } catch {
        // `request` has already locked where that is right.
      }
      return snapshot();
    },
  };
  return session;
}

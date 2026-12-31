import { BrowserWindow, app, ipcMain, powerMonitor } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { VAULT_FAILURE_MESSAGES, VAULT_METHODS, VAULT_OP_PARSERS, isVaultFailureCode, vaultFailureOfRpcCode } from '@dude-devtools/contracts';
import type { VaultAgentOp, VaultFailureCode, VaultOpParams, VaultParsed } from '@dude-devtools/contracts';
import type { DesktopHubResult, DesktopVaultErrorCode, DesktopVaultStatus, DesktopVaultUnavailableReason } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { DeviceStoreError } from './device-store/agent-host';
import type { DeviceStoreHost } from './device-store/agent-host';
import { getDeviceStoreHost } from './device-store/store-client';
import { isAllowedRendererNavigation } from './navigation-guard';
import { VaultSessionError, createVaultSession } from './savesphere-vault-session';
import type { VaultAvailability, VaultSession, VaultSessionHub } from './savesphere-vault-session';

/**
 * The desktop vault IPC (32-SS5, Milestone 1043, PD-261, PD-264): `window.dude.savesphereVault`, ten channels generated from ONE table (`VAULT_REQUESTS`), over the main-process session (`savesphere-vault-session.ts`).
 * There is no generic passthrough: a channel exists only because a row names it, and a row names exactly one session operation and the strict grammar of its parameters (`VAULT_OP_PARSERS` of
 * `@dude-devtools/contracts`, the same grammar the Device Agent applies again).
 *
 * Every request, in this order, before the session or the Agent sees anything:
 *   1. SENDER: the call must come from the app window's own top frame at the app's own origin (`isVaultSender`): this window's `webContents`, not destroyed, a `senderFrame` that IS `webContents.mainFrame`, whose URL
 *      is on the renderer origin (`dude-devtools-app://app` or the dev server). A subframe, another window, a destroyed frame or a missing frame is refused (fail closed, unlike the older bridges, which accept a
 *      missing frame).
 *   2. RATE: a sliding window of requests per window of time; over it the answer is `rate-limited` (the session is not touched, so a flood cannot keep the idle timer alive either).
 *   3. SHAPE: exactly the arity the row says, and a serialised size under `VAULT_REQUEST_MAX_BYTES`.
 *   4. GRAMMAR: the row's strict parser (closed keys, UUID ids, bounded strings, closed field names, no prototype-pollution keys).
 * Then the session. An answer larger than `VAULT_RESPONSE_MAX_BYTES` is not returned (`too-large`). Every failure is `{ ok: false, error: { code, message, retryAfterMs? } }` with a FIXED sentence per closed code: no Hub
 * text, no stack, no value. Nothing here logs; the password and the token never appear in an answer, an event or an error.
 *
 * The `dude:savesphereVault:stateChanged` push carries the content-free status only (state, closed reasons, times).
 */

export const VAULT_CHANNEL_PREFIX = 'dude:savesphereVault:';
export const VAULT_STATE_CHANNEL = `${VAULT_CHANNEL_PREFIX}stateChanged`;
export const VAULT_REQUEST_MAX_BYTES = 8 * 1024 * 1024;
export const VAULT_RESPONSE_MAX_BYTES = 8 * 1024 * 1024;
export const VAULT_RATE_MAX = 40;
export const VAULT_RATE_WINDOW_MS = 10_000;

type Method = 'status' | 'unlock' | 'lock' | 'list' | 'get' | 'create' | 'update' | 'trash' | 'restore' | 'copy';
interface Row {
  readonly channel: string;
  /** 0: no argument; 1: one plain object. */
  readonly arity: 0 | 1;
  readonly parse: (value: unknown) => VaultParsed<unknown>;
}
const noArgs = (): VaultParsed<unknown> => ({ ok: true, params: {} });
const op = <O extends VaultAgentOp>(o: O): Row['parse'] => VAULT_OP_PARSERS[o] as (value: unknown) => VaultParsed<VaultOpParams[O]>;

/** The one allowlist: method name to channel, arity and parser. Nothing else is registered. */
export const VAULT_REQUESTS: { readonly [M in Method]: Row } = {
  status: { channel: `${VAULT_CHANNEL_PREFIX}status`, arity: 0, parse: noArgs },
  unlock: { channel: `${VAULT_CHANNEL_PREFIX}unlock`, arity: 1, parse: VAULT_METHODS['vault.mint'].parse },
  lock: { channel: `${VAULT_CHANNEL_PREFIX}lock`, arity: 0, parse: noArgs },
  list: { channel: `${VAULT_CHANNEL_PREFIX}list`, arity: 1, parse: op('list') },
  get: { channel: `${VAULT_CHANNEL_PREFIX}get`, arity: 1, parse: op('get') },
  create: { channel: `${VAULT_CHANNEL_PREFIX}create`, arity: 1, parse: op('create') },
  update: { channel: `${VAULT_CHANNEL_PREFIX}update`, arity: 1, parse: op('update') },
  trash: { channel: `${VAULT_CHANNEL_PREFIX}trash`, arity: 1, parse: op('trash') },
  restore: { channel: `${VAULT_CHANNEL_PREFIX}restore`, arity: 1, parse: op('restore') },
  copy: { channel: `${VAULT_CHANNEL_PREFIX}copy`, arity: 1, parse: op('copy') },
};
export const VAULT_METHOD_NAMES = Object.keys(VAULT_REQUESTS) as Method[];

const RENDERER_MESSAGES: Readonly<Record<'forbidden' | 'bad-request' | 'rate-limited' | 'too-large' | 'internal', string>> = {
  forbidden: 'Not allowed.',
  'bad-request': 'That request was not valid.',
  'rate-limited': 'Too many vault requests. Wait a moment.',
  'too-large': 'That is too large for the vault.',
  internal: 'The vault request failed.',
};
const messageOf = (code: DesktopVaultErrorCode): string => (isVaultFailureCode(code) ? VAULT_FAILURE_MESSAGES[code] : RENDERER_MESSAGES[code as keyof typeof RENDERER_MESSAGES]);
export const vaultFail = (code: DesktopVaultErrorCode, retryAfterMs?: number): DesktopHubResult<never> => ({
  ok: false,
  error: { code, message: messageOf(code), ...(retryAfterMs === undefined ? {} : { retryAfterMs }) },
});

/** The sender check (see the module note). `origin` answers the renderer's base URL once the window has one. */
export function isVaultSender(
  event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>,
  window: Pick<BrowserWindow, 'isDestroyed' | 'webContents'>,
  baseUrl: () => string | null,
): boolean {
  if (window.isDestroyed()) return false;
  const sender = event.sender;
  if (!sender || sender !== window.webContents || sender.isDestroyed()) return false;
  const frame = event.senderFrame;
  if (!frame || frame !== sender.mainFrame) return false;
  const base = baseUrl();
  if (base === null || typeof frame.url !== 'string') return false;
  return isAllowedRendererNavigation(frame.url, base);
}

/** A sliding-window limiter on an injected clock. */
export function createRateLimiter(now: () => number, max: number, windowMs: number): () => number {
  const hits: number[] = [];
  /** 0 when allowed (and counted), else the milliseconds until a slot frees. */
  return () => {
    const at = now();
    while (hits.length > 0 && at - hits[0]! >= windowMs) hits.shift();
    if (hits.length >= max) return Math.max(1, windowMs - (at - hits[0]!));
    hits.push(at);
    return 0;
  };
}

/** The local reading of the Agent's Hub connection state. No Hub request. */
export function availabilityOf(status: { state: string; enrollment: unknown } | null): VaultAvailability {
  if (status === null) return { available: false, reason: 'agent' };
  if (status.state === 'online' && status.enrollment !== null) return { available: true };
  const reason: DesktopVaultUnavailableReason =
    status.state === 'standalone' ? 'not-enrolled' : status.state === 'offline' || status.state === 'connecting' ? 'offline' : 'blocked';
  return { available: false, reason };
}

/** The session's Hub port over the Device Agent (`vault.mint`, `vault.call`). A failure is the closed code the Agent gave, else `unavailable`; the Agent's message is never used. */
export function createAgentVaultHub(host: () => DeviceStoreHost | null): VaultSessionHub {
  const fail = (error: unknown): never => {
    if (error instanceof DeviceStoreError) throw new VaultSessionError(vaultFailureOfRpcCode(error.code) ?? 'unavailable');
    throw new VaultSessionError('unavailable');
  };
  return {
    async mint(password) {
      const h = host();
      if (!h) throw new VaultSessionError('unavailable', undefined, 'agent');
      try {
        const answer = await h.call('vault.mint', { password }, { timeoutMs: 30_000 });
        return { token: answer.token, expiresAt: answer.expiresAt };
      } catch (error) {
        return fail(error);
      }
    },
    async call(token, o, params) {
      const h = host();
      if (!h) throw new VaultSessionError('unavailable', undefined, 'agent');
      try {
        return await h.call('vault.call', { token, op: o, params }, { timeoutMs: 30_000 });
      } catch (error) {
        return fail(error);
      }
    },
  };
}

export interface VaultPowerSource {
  on(event: 'suspend' | 'lock-screen' | 'shutdown', listener: () => void): unknown;
  removeListener(event: 'suspend' | 'lock-screen' | 'shutdown', listener: () => void): unknown;
}

/** Locks on suspend, on the Windows lock screen and on shutdown (all three locally at once; the Hub is told best effort). Returns the unsubscribe function. */
export function installVaultPowerLock(session: Pick<VaultSession, 'lock'>, power: VaultPowerSource): () => void {
  const onSuspend = (): void => { void session.lock('suspend', { remote: true }); };
  const onLockScreen = (): void => { void session.lock('lock-screen', { remote: true }); };
  const onShutdown = (): void => { void session.lock('quit', { remote: true }); };
  power.on('suspend', onSuspend);
  power.on('lock-screen', onLockScreen);
  power.on('shutdown', onShutdown);
  return () => {
    power.removeListener('suspend', onSuspend);
    power.removeListener('lock-screen', onLockScreen);
    power.removeListener('shutdown', onShutdown);
  };
}

/** The handlers over a session (exported so the spec drives them without Electron). */
export function createVaultHandlers(session: VaultSession, deps: { readonly now: () => number; readonly allowed: () => number }) {
  /** `ok`, `large` (over the limit) or `bad` (cannot be serialised: a cycle, a function, a bigint). */
  const measure = (value: unknown, max: number): 'ok' | 'large' | 'bad' => {
    try {
      const text = JSON.stringify(value);
      return text === undefined || text.length <= max ? 'ok' : 'large';
    } catch {
      return 'bad';
    }
  };

  return async function handle(method: Method, args: readonly unknown[], senderOk: boolean): Promise<DesktopHubResult<unknown>> {
    if (!senderOk) return vaultFail('forbidden');
    const wait = deps.allowed();
    if (wait > 0) return vaultFail('rate-limited', wait);
    const row = VAULT_REQUESTS[method];
    if (args.length !== row.arity) return vaultFail('bad-request');
    if (row.arity === 1) {
      const size = measure(args[0], VAULT_REQUEST_MAX_BYTES);
      if (size !== 'ok') return vaultFail(size === 'large' ? 'too-large' : 'bad-request');
    }
    const parsed = row.parse(row.arity === 0 ? {} : args[0]);
    if (!parsed.ok) return vaultFail('bad-request');
    try {
      let result: unknown;
      switch (method) {
        case 'status': result = await session.status(); break;
        case 'unlock': result = await session.unlock((parsed.params as { password: string }).password); break;
        case 'lock': result = await session.lock('manual', { remote: true }); break;
        default: result = await session.request(method, parsed.params as never); break;
      }
      if (measure(result, VAULT_RESPONSE_MAX_BYTES) !== 'ok') return vaultFail('too-large');
      return { ok: true, result };
    } catch (error) {
      if (error instanceof VaultSessionError) return vaultFail(error.code, error.retryAfterMs);
      return vaultFail('internal');
    }
  };
}

export interface VaultRegistration {
  readonly session: VaultSession;
  dispose(): void;
}

/** Registers the channels for the app window and wires the power, window and quit locks. Returns the session (for the spec and for quit). */
export function registerSaveSphereVaultHandlers(
  window: BrowserWindow,
  baseUrl: () => string | null,
  host: () => DeviceStoreHost | null = getDeviceStoreHost,
): VaultRegistration {
  const now = (): number => Date.now();
  const push = (status: DesktopVaultStatus): void => {
    if (window.isDestroyed() || window.webContents.isDestroyed()) return;
    window.webContents.send(VAULT_STATE_CHANNEL, status);
  };
  const session = createVaultSession({
    hub: createAgentVaultHub(host),
    availability: async () => {
      const h = host();
      if (!h) return availabilityOf(null);
      try {
        return availabilityOf(await h.call('hub.status', {}));
      } catch {
        return availabilityOf(null);
      }
    },
    now,
    timers: { setTimeout: (cb, ms) => setTimeout(cb, ms), clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) },
    onChange: push,
  });
  const handle = createVaultHandlers(session, { now, allowed: createRateLimiter(now, VAULT_RATE_MAX, VAULT_RATE_WINDOW_MS) });

  for (const method of VAULT_METHOD_NAMES) {
    ipcMain.handle(VAULT_REQUESTS[method].channel, (event, ...args: unknown[]) => handle(method, args, isVaultSender(event, window, baseUrl)));
  }

  const offPower = installVaultPowerLock(session, powerMonitor as unknown as VaultPowerSource);
  // A reload or navigation of the main frame, or a dead renderer, ends what the renderer showed: lock at once.
  const onNavigate = (details: { isMainFrame: boolean; isSameDocument: boolean }): void => { if (details.isMainFrame && !details.isSameDocument) void session.lock('renderer-reset', { remote: true }); };
  const onGone = (): void => { void session.lock('renderer-reset', { remote: true }); };
  window.webContents.on('did-start-navigation', onNavigate as never);
  window.webContents.on('render-process-gone', onGone);
  const onQuit = (): void => { void session.lock('quit', { remote: true }); };
  app.on('before-quit', onQuit);
  window.once('closed', () => { void session.lock('quit'); });

  return {
    session,
    dispose: () => {
      offPower();
      app.removeListener('before-quit', onQuit);
      for (const method of VAULT_METHOD_NAMES) ipcMain.removeHandler(VAULT_REQUESTS[method].channel);
    },
  };
}

export type { VaultFailureCode };

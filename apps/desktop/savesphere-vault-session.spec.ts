import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { VaultAgentOp } from '@dude-devtools/contracts';
import type { DesktopVaultStatus } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import {
  VAULT_IDLE_DEFAULT_MS, VAULT_REMOTE_LOCK_TIMEOUT_MS, VAULT_TOKEN_EXPIRY_MARGIN_MS, VAULT_UNLOCK_COOLDOWN_MS, VAULT_UNLOCK_FAILURES_MAX, VaultSessionError, createVaultSession,
} from './savesphere-vault-session';
import type { VaultAvailability, VaultSessionHub } from './savesphere-vault-session';

const TOKEN = `dvt_${'T'.repeat(43)}`;
const PASSWORD = 'sentinel-owner-password';

/** A hand-driven clock and timer queue. */
function clock() {
  let t = 1_000_000;
  const queue: Array<{ id: number; at: number; cb: () => void }> = [];
  let next = 1;
  return {
    now: () => t,
    timers: {
      setTimeout: (cb: () => void, ms: number) => { const id = next++; queue.push({ id, at: t + ms, cb }); return id; },
      clearTimeout: (handle: unknown) => { const i = queue.findIndex((e) => e.id === handle); if (i >= 0) queue.splice(i, 1); },
    },
    pending: () => queue.length,
    async advance(ms: number) {
      const end = t + ms;
      for (;;) {
        queue.sort((a, b) => a.at - b.at);
        const due = queue[0];
        if (!due || due.at > end) break;
        queue.shift();
        t = due.at;
        due.cb();
        await Promise.resolve();
        await Promise.resolve();
      }
      t = end;
    },
  };
}

interface Call { op: VaultAgentOp | 'mint'; token?: string; params?: unknown }
function setup(options: { availability?: () => VaultAvailability; unlockStatus?: object; expiresInMs?: number } = {}) {
  const c = clock();
  const calls: Call[] = [];
  let avail: () => VaultAvailability = options.availability ?? (() => ({ available: true }));
  const behaviour: { mint?: () => Promise<unknown>; call?: (op: VaultAgentOp, params: unknown) => Promise<unknown> } = {};
  const hub: VaultSessionHub = {
    mint: async (password) => {
      calls.push({ op: 'mint', params: { password } });
      if (behaviour.mint) return (await behaviour.mint()) as { token: string; expiresAt: string };
      return { token: TOKEN, expiresAt: new Date(c.now() + (options.expiresInMs ?? 900_000)).toISOString() };
    },
    call: async (token, op, params) => {
      calls.push({ op, token, params });
      if (behaviour.call) return behaviour.call(op, params);
      if (op === 'unlock') return options.unlockStatus ?? { state: 'unlocked', idleTimeoutMs: VAULT_IDLE_DEFAULT_MS };
      return { ok: op };
    },
  };
  const changes: DesktopVaultStatus[] = [];
  const session = createVaultSession({ hub, availability: async () => avail(), now: c.now, timers: c.timers, onChange: (s) => changes.push(s) });
  return { c, calls, session, behaviour, changes, setAvail: (f: () => VaultAvailability) => { avail = f; } };
}

describe('unlocking', () => {
  it('mints with the password once, opens the vault with the token and starts the idle and expiry timers', async () => {
    const { session, calls, c } = setup();
    const status = await session.unlock(PASSWORD);
    expect(status).toMatchObject({ state: 'unlocked', idleRemainingMs: VAULT_IDLE_DEFAULT_MS, lastLock: null });
    expect(calls.map((x) => x.op)).toEqual(['mint', 'unlock']);
    expect(calls[0]!.params).toEqual({ password: PASSWORD });
    expect(calls[1]!.token).toBe(TOKEN);
    expect(c.pending()).toBe(2);
    // The password is in no later call and in no status.
    expect(JSON.stringify([calls.slice(1), status])).not.toContain(PASSWORD);
  });

  it('takes the Hub idle timeout, clamped to one to thirty minutes', async () => {
    for (const [given, expected] of [[120_000, 120_000], [1_000, 60_000], [99 * 60_000, 30 * 60_000], ['x', VAULT_IDLE_DEFAULT_MS]] as const) {
      const { session } = setup({ unlockStatus: { idleTimeoutMs: given } });
      expect((await session.unlock(PASSWORD)).idleTimeoutMs).toBe(expected);
    }
  });

  it('is idempotent when already unlocked (no second mint) and refuses a second unlock in flight', async () => {
    const { session, calls, behaviour } = setup();
    await session.unlock(PASSWORD);
    await session.unlock(PASSWORD);
    expect(calls.filter((x) => x.op === 'mint')).toHaveLength(1);

    const other = setup();
    let release: (v: unknown) => void = () => undefined;
    other.behaviour.mint = () => new Promise((resolve) => { release = resolve; });
    const first = other.session.unlock(PASSWORD);
    await Promise.resolve();
    await Promise.resolve();
    await expect(other.session.unlock(PASSWORD)).rejects.toMatchObject({ code: 'conflict' });
    release({ token: TOKEN, expiresAt: new Date(other.c.now() + 900_000).toISOString() });
    await expect(first).resolves.toMatchObject({ state: 'unlocked' });
    void behaviour;
  });

  it('makes NO call when the vault is unavailable (offline, not enrolled, no agent) and says why', async () => {
    for (const reason of ['offline', 'not-enrolled', 'blocked', 'agent'] as const) {
      const { session, calls } = setup({ availability: () => ({ available: false, reason }) });
      await expect(session.unlock(PASSWORD)).rejects.toMatchObject({ code: 'unavailable', unavailableReason: reason });
      expect(calls).toEqual([]);
      expect(await session.status()).toMatchObject({ state: 'unavailable', unavailableReason: reason });
    }
  });

  it('fails closed: a wrong password leaves it locked with no token, and five in a row stop every call for a minute', async () => {
    const { session, calls, behaviour, c } = setup();
    behaviour.mint = async () => { throw new VaultSessionError('wrong-password'); };
    for (let i = 0; i < VAULT_UNLOCK_FAILURES_MAX - 1; i++) await expect(session.unlock('nope')).rejects.toMatchObject({ code: 'wrong-password' });
    await expect(session.unlock('nope')).rejects.toMatchObject({ code: 'wrong-password', retryAfterMs: VAULT_UNLOCK_COOLDOWN_MS });
    const before = calls.length;
    await expect(session.unlock(PASSWORD)).rejects.toMatchObject({ code: 'locked-out' });
    expect(calls.length).toBe(before);
    expect(session.snapshot().retryAfterMs).toBeGreaterThan(0);
    await c.advance(VAULT_UNLOCK_COOLDOWN_MS + 1);
    behaviour.mint = undefined;
    await expect(session.unlock(PASSWORD)).resolves.toMatchObject({ state: 'unlocked', retryAfterMs: null });
  });

  it('mirrors the Hub lockout (423) with the same minute and drops the token when the vault itself refuses', async () => {
    const hubLocked = setup();
    hubLocked.behaviour.mint = async () => { throw new VaultSessionError('locked-out'); };
    await expect(hubLocked.session.unlock(PASSWORD)).rejects.toMatchObject({ code: 'locked-out', retryAfterMs: VAULT_UNLOCK_COOLDOWN_MS });

    const noVault = setup();
    noVault.behaviour.call = async () => { throw new VaultSessionError('no-vault'); };
    await expect(noVault.session.unlock(PASSWORD)).rejects.toMatchObject({ code: 'no-vault' });
    expect(noVault.session.snapshot()).toMatchObject({ state: 'locked', tokenRemainingMs: null });
    await expect(noVault.session.request('list', {})).rejects.toMatchObject({ code: 'vault-locked' });
  });
});

describe('the idle lock', () => {
  it('locks after the idle time, tells the Hub, and restarts the clock on each request', async () => {
    const { session, c, calls } = setup();
    await session.unlock(PASSWORD);
    await c.advance(VAULT_IDLE_DEFAULT_MS - 1_000);
    await session.request('list', {});
    expect(session.snapshot().idleRemainingMs).toBe(VAULT_IDLE_DEFAULT_MS);
    await c.advance(VAULT_IDLE_DEFAULT_MS - 1_000);
    expect(session.isUnlocked()).toBe(true);
    await c.advance(1_001);
    expect(session.snapshot()).toMatchObject({ state: 'locked', lastLock: 'idle', idleRemainingMs: null });
    expect(calls.at(-1)).toMatchObject({ op: 'lock', token: TOKEN, params: { reason: 'idle' } });
    await expect(session.request('list', {})).rejects.toMatchObject({ code: 'vault-locked' });
  });

  it('locks before the token ends (token-expired) even while the owner is active', async () => {
    const { session, c, calls } = setup({ expiresInMs: 120_000, unlockStatus: { idleTimeoutMs: 30 * 60_000 } });
    await session.unlock(PASSWORD);
    await c.advance(120_000 - VAULT_TOKEN_EXPIRY_MARGIN_MS + 1);
    expect(session.snapshot()).toMatchObject({ state: 'locked', lastLock: 'token-expired' });
    expect(calls.at(-1)).toMatchObject({ op: 'lock', params: { reason: 'token-expired' } });
  });

  it('a request that is refused or is not a request does not restart the idle clock (nothing reaches the session)', async () => {
    const { session, c } = setup();
    await session.unlock(PASSWORD);
    await c.advance(60_000);
    const remaining = session.snapshot().idleRemainingMs;
    expect(remaining).toBe(VAULT_IDLE_DEFAULT_MS - 60_000);
    await session.status();
    expect(session.snapshot().idleRemainingMs).toBe(remaining);
  });
});

describe('locking', () => {
  it('locks synchronously and locally first, zeroes the token bytes and drops every timer', async () => {
    const { session, c } = setup();
    const fill = vi.spyOn(Buffer.prototype, 'fill');
    await session.unlock(PASSWORD);
    const pending = session.lock('suspend', { remote: true });
    // Local state is already locked before the remote call settles.
    expect(session.snapshot()).toMatchObject({ state: 'locked', lastLock: 'suspend', tokenRemainingMs: null });
    expect(fill).toHaveBeenCalledWith(0);
    await pending;
    expect(c.pending()).toBe(0);
    fill.mockRestore();
  });

  it('the remote lock never blocks on a hung Hub for longer than its timeout', async () => {
    const { session, c, behaviour } = setup();
    await session.unlock(PASSWORD);
    behaviour.call = () => new Promise(() => undefined);
    let done = false;
    const pending = session.lock('quit', { remote: true }).then(() => { done = true; });
    await c.advance(VAULT_REMOTE_LOCK_TIMEOUT_MS + 1);
    await pending;
    expect(done).toBe(true);
  });

  it('is idempotent and a lock while locked changes nothing', async () => {
    const { session, calls } = setup();
    await session.lock('manual', { remote: true });
    expect(calls).toEqual([]);
    expect(session.snapshot().lastLock).toBeNull();
  });

  it('drops an answer that arrives after a lock and never repopulates', async () => {
    const { session, behaviour } = setup();
    await session.unlock(PASSWORD);
    let release: (v: unknown) => void = () => undefined;
    behaviour.call = () => new Promise((resolve) => { release = resolve; });
    const pending = session.request('get', { id: '0197c9a0-0000-7000-8000-000000000001' });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await session.lock('lock-screen');
    release({ fields: { body: 'late plaintext' } });
    await expect(pending).rejects.toMatchObject({ code: 'vault-locked' });
  });

  it('a lock during unlock wins: the late token is dropped and the session stays locked', async () => {
    const { session, behaviour, c } = setup();
    let release: (v: unknown) => void = () => undefined;
    behaviour.mint = () => new Promise((resolve) => { release = resolve; });
    const pending = session.unlock(PASSWORD);
    await Promise.resolve();
    await Promise.resolve();
    await session.lock('quit');
    release({ token: TOKEN, expiresAt: new Date(c.now() + 900_000).toISOString() });
    await expect(pending).rejects.toBeInstanceOf(VaultSessionError);
    expect(session.snapshot().state).toBe('locked');
  });
});

describe('the Hub ends the session', () => {
  it.each([
    ['vault-locked', 'hub-locked'],
    ['session-ended', 'session-ended'],
    ['unavailable', 'unavailable'],
  ] as const)('%s locks locally as %s and sends no lock call', async (code, lastLock) => {
    const { session, behaviour, calls } = setup();
    await session.unlock(PASSWORD);
    behaviour.call = async () => { throw new VaultSessionError(code); };
    await expect(session.request('list', {})).rejects.toMatchObject({ code });
    expect(session.snapshot()).toMatchObject({ state: 'locked', lastLock });
    expect(calls.filter((x) => x.op === 'lock')).toEqual([]);
  });

  it('a domain refusal (not-found, invalid) leaves the vault open', async () => {
    const { session, behaviour } = setup();
    await session.unlock(PASSWORD);
    behaviour.call = async () => { throw new VaultSessionError('not-found'); };
    await expect(session.request('get', { id: '0197c9a0-0000-7000-8000-000000000001' })).rejects.toMatchObject({ code: 'not-found' });
    expect(session.isUnlocked()).toBe(true);
  });

  it('going offline while unlocked makes no call and locks', async () => {
    const { session, setAvail, calls } = setup();
    await session.unlock(PASSWORD);
    const before = calls.length;
    setAvail(() => ({ available: false, reason: 'offline' }));
    await expect(session.request('list', {})).rejects.toMatchObject({ code: 'unavailable', unavailableReason: 'offline' });
    expect(calls.length).toBe(before);
    expect(session.snapshot()).toMatchObject({ state: 'unavailable', lastLock: 'unavailable' });
  });
});

describe('secrets and the disk', () => {
  it('no status, error or change event ever holds the password or the token', async () => {
    const { session, changes, behaviour } = setup();
    const seen: unknown[] = [];
    seen.push(await session.unlock(PASSWORD));
    seen.push(await session.status());
    behaviour.call = async () => { throw new VaultSessionError('failed'); };
    seen.push(await session.request('list', {}).catch((e: unknown) => ({ code: (e as VaultSessionError).code, message: (e as Error).message })));
    seen.push(await session.lock('manual'));
    const text = JSON.stringify([seen, changes]);
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain(TOKEN);
  });

  it('the module imports no Electron, file, storage, clipboard or logging code and keeps the token only as a Buffer', () => {
    const source = readFileSync(resolve(__dirname, 'savesphere-vault-session.ts'), 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(source).not.toMatch(/from 'electron'|from 'node:fs|from 'fs|safeStorage|localStorage|clipboard|console\.|writeFile|appendFile|createWriteStream|device-store|agent-host/);
    expect(source).toMatch(/Buffer\.from\(minted\.token/);
    expect(source).toMatch(/token\.fill\(0\)/);
  });
});

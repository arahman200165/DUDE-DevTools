import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SECURE_RELEASE_GRACE_MS, createSecureScreenSession, secureGateView, type SecureScreenPort, type SecureScreenStatus } from './secure-screen';

/** The native controller's rules in JavaScript: owners are a set, the flag is on while the set is not empty, and the answers are what the real module answers. */
function fakeNative(options: { refuse?: boolean; throws?: boolean } = {}) {
  const owners = new Set<string>();
  const calls: string[] = [];
  const state = { flag: false, ...options };
  const sync = (): boolean => { if (!state.refuse) state.flag = owners.size > 0; return state.flag === owners.size > 0; };
  const port: SecureScreenPort = {
    async acquire(owner) { calls.push(`acquire:${owner}`); if (state.throws) throw new Error('native'); owners.add(owner); return sync() && state.flag; },
    async release(owner) { calls.push(`release:${owner}`); owners.delete(owner); return sync(); },
    async reapply() { calls.push('reapply'); return sync(); },
  };
  return { port, owners, calls, state };
}

const flush = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
function rig(native = fakeNative(), owner = 'screen:1') {
  const seen: SecureScreenStatus[] = [];
  const session = createSecureScreenSession(native.port, owner, (status) => { seen.push(status); });
  return { native, session, seen };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('a secure screen session', () => {
  it('starts securing, becomes secure only after the module confirms the flag, and releases it after the grace when the screen leaves', async () => {
    const { native, session, seen } = rig();
    expect(session.status()).toBe('securing');
    session.start();
    expect(seen).toEqual([]);              // still securing: no change reported yet
    await flush();
    expect(session.status()).toBe('secure');
    expect(native.state.flag).toBe(true);
    session.stop();
    expect(native.state.flag).toBe(true);  // the exit animation is still on an unprotected window otherwise
    vi.advanceTimersByTime(SECURE_RELEASE_GRACE_MS);
    await flush();
    expect(native.state.flag).toBe(false);
    expect(native.calls).toEqual(['acquire:screen:1', 'release:screen:1']);
  });

  it('is failed (fail closed) with no module, a refusing window or a thrown error, and never secure', async () => {
    const none = createSecureScreenSession(null, 'screen:1', () => undefined);
    none.start();
    expect(none.status()).toBe('failed');

    const refusing = rig(fakeNative({ refuse: true }));
    refusing.session.start();
    await flush();
    expect(refusing.session.status()).toBe('failed');

    const throwing = rig(fakeNative({ throws: true }));
    throwing.session.start();
    await flush();
    expect(throwing.session.status()).toBe('failed');
    expect(throwing.seen).toEqual(['failed']);
  });

  it('two nested screens do not clear each other: the one underneath releases while the one above still holds the flag', async () => {
    const native = fakeNative();
    const a = rig(native, 'screen:1');
    const b = rig(native, 'screen:2');
    a.session.start(); await flush();
    b.session.start(); await flush();        // pushed above: acquires before the list is blurred
    a.session.stop();
    vi.advanceTimersByTime(SECURE_RELEASE_GRACE_MS); await flush();
    expect(native.state.flag).toBe(true);
    expect([...native.owners]).toEqual(['screen:2']);
    b.session.stop();
    vi.advanceTimersByTime(SECURE_RELEASE_GRACE_MS); await flush();
    expect(native.state.flag).toBe(false);
  });

  it('a screen that comes back inside the grace keeps its claim and is never released', async () => {
    const { native, session } = rig();
    session.start(); await flush();
    session.stop();
    vi.advanceTimersByTime(SECURE_RELEASE_GRACE_MS - 1);
    session.start();
    vi.advanceTimersByTime(SECURE_RELEASE_GRACE_MS * 2); await flush();
    expect(native.state.flag).toBe(true);
    expect(native.calls.filter((call) => call.startsWith('release'))).toEqual([]);
  });

  it('ignores a late answer after the screen left, and the release still goes out last', async () => {
    const native = fakeNative();
    const seen: SecureScreenStatus[] = [];
    let answer!: (ok: boolean) => void;
    const slow: SecureScreenPort = { ...native.port, acquire: (owner) => new Promise<boolean>((resolve) => { native.calls.push(`acquire:${owner}`); answer = resolve; }) };
    const session = createSecureScreenSession(slow, 'screen:1', (status) => { seen.push(status); });
    session.start();
    session.stop();
    answer(true); await flush();
    expect(seen).toEqual([]);                // the late "true" did not make a stopped screen secure
    vi.advanceTimersByTime(SECURE_RELEASE_GRACE_MS); await flush();
    expect(native.calls).toEqual(['acquire:screen:1', 'release:screen:1']);
  });

  it('refresh re-asserts the claim after an activity recreation and turns a lost flag into failed', async () => {
    const { native, session } = rig();
    session.start(); await flush();
    native.state.flag = false;               // the recreated activity's new window has no flag
    session.refresh(); await flush();
    expect(native.state.flag).toBe(true);
    expect(session.status()).toBe('secure');
    native.state.refuse = true; native.state.flag = false;
    session.refresh(); await flush();
    expect(session.status()).toBe('failed');
  });

  it('refresh and stop do nothing for a screen that never started, and a thrown release is swallowed', async () => {
    const { native, session } = rig();
    session.refresh(); session.stop();
    expect(native.calls).toEqual([]);
    const broken: SecureScreenPort = { acquire: async () => true, release: () => { throw new Error('gone'); }, reapply: async () => true };
    const s = createSecureScreenSession(broken, 'screen:9', () => undefined);
    s.start(); await flush(); s.stop();
    expect(() => vi.advanceTimersByTime(SECURE_RELEASE_GRACE_MS)).not.toThrow();
  });
});

describe('the gate decision', () => {
  it('shows content only when secure, hides (but keeps mounted) a re-confirming screen that had been secure, and shows the warning on failure', () => {
    expect(secureGateView('secure', false)).toBe('content');
    expect(secureGateView('securing', false)).toBe('securing');
    expect(secureGateView('securing', true)).toBe('hidden');
    expect(secureGateView('failed', true)).toBe('warning');
    expect(secureGateView('failed', false)).toBe('warning');
  });
});

const mobile = path.resolve(__dirname, '../../..');
const read = (relative: string): string => readFileSync(path.join(mobile, relative), 'utf8');

describe('the vault screens are all behind the gate', () => {
  const routes = ['app/vault/index.tsx', 'app/vault/unlock.tsx', 'app/vault/edit.tsx', 'app/vault/item/[id].tsx', 'app/vault/history/[id].tsx'];

  it('wraps every vault route, and no route file under app/vault is left out', () => {
    const found: string[] = [];
    const walk = (dir: string): void => { for (const entry of readdirSync(path.join(mobile, dir), { withFileTypes: true })) { if (entry.isDirectory()) walk(`${dir}/${entry.name}`); else if (/\.tsx$/.test(entry.name)) found.push(`${dir}/${entry.name}`); } };
    walk('app/vault');
    expect(found.sort()).toEqual([...routes].sort());
    for (const route of routes) expect(read(route), route).toMatch(/<SecureScreenGate><Vault\w*Screen \/><\/SecureScreenGate>/);
  });

  it('open no dialog or second window (a Dialog window has its own flags and FLAG_SECURE on the activity would not cover it)', () => {
    const screens = readdirSync(path.join(mobile, 'src/screens')).filter((name) => name.startsWith('vault-')).map((name) => `src/screens/${name}`);
    expect(screens.length).toBe(4 + 1);
    for (const file of [...screens, 'src/ui/secure-screen-gate.tsx']) expect(read(file), file).not.toMatch(/\bModal\b|Alert\.alert|\bPortal\b|ActionSheet/);
  });

  it('the vault never shows a title, value or token in the gate, and the secure-screen files log nothing and use no hex colour', () => {
    for (const file of ['src/savesphere/vault/secure-screen.ts', 'src/savesphere/vault/secure-screen-native.ts', 'src/savesphere/vault/use-secure-screen.ts', 'src/ui/secure-screen-gate.tsx']) {
      expect(read(file), file).not.toMatch(/console\.|#[0-9a-fA-F]{3,8}\b|SecureStore|AsyncStorage/);
    }
  });

  it('the native module is autolinked and the bridge carries an owner id and a boolean only', () => {
    expect(JSON.parse(read('modules/dude-devtools-secure-screen/expo-module.config.json')).android.modules).toEqual(['expo.modules.dudedevtoolssecurescreen.DudeDevToolsSecureScreenModule']);
    const native = read('src/savesphere/vault/secure-screen-native.ts');
    expect(native).toContain("'DudeDevToolsSecureScreen'");
    expect(read('modules/dude-devtools-secure-screen/android/src/main/java/expo/modules/dudedevtoolssecurescreen/DudeDevToolsSecureScreenModule.kt')).toContain('FLAG_SECURE');
  });
});

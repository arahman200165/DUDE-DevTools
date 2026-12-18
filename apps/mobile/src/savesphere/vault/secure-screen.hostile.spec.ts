import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SECURE_RELEASE_GRACE_MS, SECURE_SCREEN_FAILED_TEXT, SECURE_SCREEN_FAILED_TITLE, createSecureScreenSession, secureGateView } from './secure-screen';
import type { SecureScreenPort, SecureScreenStatus } from './secure-screen';

/**
 * Milestone 1045 gate (32-SS5, PD-261, PD-264): the FLAG_SECURE JavaScript side is FAIL CLOSED under every native failure mode, the gate component mounts vault content for exactly one status, and no route or module
 * shows vault content outside the gate. (`secure-screen.spec.ts` covers the normal session, nesting and the three basic failures; this adds the matrix and the render and import scans.)
 */
const holder = vi.hoisted(() => ({ status: 'securing' as SecureScreenStatus, refs: [] as Array<{ current: unknown }>, cursor: 0 }));
vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('../../ui/primitives', () => ({ Screen: 'Screen', Section: 'Section', Label: 'Label' }));
vi.mock('./use-secure-screen', () => ({ useSecureScreen: () => holder.status }));
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return { ...actual, default: actual, useRef: (initial: unknown) => (holder.refs[holder.cursor++] ??= { current: initial }) };
});

const flush = async (): Promise<void> => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

type Behaviour = 'true' | 'false' | 'undefined' | 'null' | 'garbage' | 'throws' | 'rejects' | 'hangs';
const GARBAGE: unknown[] = ['true', 'yes', 1, 0, NaN, {}, [], [true], { ok: true }, Symbol.for('x'), () => true, 'false', -1];

function portOf(acquire: Behaviour | (() => Promise<unknown>), extra: Partial<SecureScreenPort> = {}) {
  const calls: string[] = [];
  let garbage = 0;
  const answer = (behaviour: Behaviour): Promise<boolean> => {
    switch (behaviour) {
      case 'true': return Promise.resolve(true);
      case 'false': return Promise.resolve(false);
      case 'undefined': return Promise.resolve(undefined as never);
      case 'null': return Promise.resolve(null as never);
      case 'garbage': return Promise.resolve(GARBAGE[garbage++ % GARBAGE.length] as never);
      case 'throws': throw new Error('native module exploded');
      case 'rejects': return Promise.reject(new Error('native refused'));
      case 'hangs': return new Promise<boolean>(() => undefined);
    }
  };
  const port: SecureScreenPort = {
    acquire: (owner) => { calls.push(`acquire:${owner}`); return typeof acquire === 'function' ? (acquire() as Promise<boolean>) : answer(acquire); },
    release: (owner) => { calls.push(`release:${owner}`); return Promise.resolve(true); },
    reapply: () => { calls.push('reapply'); return Promise.resolve(true); },
    ...extra,
  };
  return { port, calls };
}
const startWith = async (behaviour: Behaviour, owner = 'screen:1') => {
  const { port, calls } = portOf(behaviour);
  const seen: SecureScreenStatus[] = [];
  const session = createSecureScreenSession(port, owner, (s) => { seen.push(s); });
  session.start();
  await flush();
  return { session, seen, calls };
};

describe('every native failure of the first acquire leaves the vault unmounted (the gate view is never "content")', () => {
  it.each<[Behaviour, SecureScreenStatus]>([['false', 'failed'], ['undefined', 'failed'], ['null', 'failed'], ['throws', 'failed'], ['rejects', 'failed'], ['hangs', 'securing']])('acquire %s -> %s', async (behaviour, expected) => {
    const { session } = await startWith(behaviour);
    expect(session.status()).toBe(expected);
    expect(secureGateView(session.status(), false)).not.toBe('content');
    // A hang is not a timeout into content: however long it takes, nothing is shown.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(session.status()).toBe(expected);
    expect(secureGateView(session.status(), false)).toBe(expected === 'failed' ? 'warning' : 'securing');
  });

  it('only a strict boolean true confirms the flag: strings, numbers, objects, arrays, NaN and functions are all failed', async () => {
    for (const _ of GARBAGE) {
      const { session } = await startWith('garbage');
      expect(session.status(), String(_)).toBe('failed');
      expect(secureGateView(session.status(), false)).toBe('warning');
    }
    expect((await startWith('true')).session.status()).toBe('secure');
  });

  it('no module at all (a build without it, a test run, iOS) is failed at start, refresh and after a stop and start', () => {
    const seen: SecureScreenStatus[] = [];
    const session = createSecureScreenSession(null, 'screen:1', (s) => { seen.push(s); });
    session.start();
    expect(session.status()).toBe('failed');
    session.refresh();
    session.stop();
    session.start();
    expect(session.status()).toBe('failed');
    expect(seen).toEqual(['failed']);
  });
});

describe('a flag lost or an answer that goes bad mid-session hides the content', () => {
  const modes: Array<[string, Behaviour]> = [['false', 'false'], ['undefined', 'undefined'], ['garbage', 'garbage'], ['throws', 'throws'], ['rejects', 'rejects']];
  it.each(modes)('a foreground re-apply that %s turns a secure screen into failed (the warning, content unmounted)', async (_name, later) => {
    let behaviour: Behaviour = 'true';
    const { port } = portOf(() => (behaviour === 'throws' ? (() => { throw new Error('x'); })() : behaviour === 'rejects' ? Promise.reject(new Error('x')) : behaviour === 'garbage' ? Promise.resolve('true') : Promise.resolve(behaviour === 'false' ? false : behaviour === 'undefined' ? undefined : true)));
    const session = createSecureScreenSession(port, 'screen:1', () => undefined);
    session.start(); await flush();
    expect(session.status()).toBe('secure');
    behaviour = later;
    session.refresh(); await flush();
    expect(session.status()).toBe('failed');
    expect(secureGateView(session.status(), true)).toBe('warning');
  });

  it('a stale answer can never confirm a newer claim: start, stop, start again, and the first (slow, true) answer arrives after the second (false)', async () => {
    const answers: Array<(ok: unknown) => void> = [];
    const { port } = portOf(() => new Promise((resolve) => { answers.push(resolve); }));
    const session = createSecureScreenSession(port, 'screen:1', () => undefined);
    session.start(); session.stop(); session.start();
    expect(answers).toHaveLength(2);
    answers[1]!(false); await flush();
    answers[0]!(true); await flush();
    expect(session.status()).toBe('failed');
  });

  it('a hanging acquire still releases when the screen leaves, and a late true after the stop confirms nothing', async () => {
    const answers: Array<(ok: unknown) => void> = [];
    const { port, calls } = portOf(() => new Promise((resolve) => { answers.push(resolve); }));
    const seen: SecureScreenStatus[] = [];
    const session = createSecureScreenSession(port, 'screen:1', (s) => { seen.push(s); });
    session.start(); await flush();
    expect(session.status()).toBe('securing');
    session.stop();
    await vi.advanceTimersByTimeAsync(SECURE_RELEASE_GRACE_MS);
    answers[0]!(true); await flush();
    expect(calls).toEqual(['acquire:screen:1', 'release:screen:1']);
    expect(seen).toEqual([]);
    expect(session.status()).toBe('securing');
  });

  it('a release that throws synchronously, rejects or never answers is swallowed and never produces an unhandled rejection or a visible state', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    try {
      for (const release of [() => { throw new Error('gone'); }, () => Promise.reject(new Error('refused')), () => new Promise<boolean>(() => undefined)] as Array<SecureScreenPort['release']>) {
        const { port } = portOf('true', { release });
        const seen: SecureScreenStatus[] = [];
        const session = createSecureScreenSession(port, 'screen:1', (s) => { seen.push(s); });
        session.start(); await flush();
        session.stop();
        await vi.advanceTimersByTimeAsync(SECURE_RELEASE_GRACE_MS * 2); await flush();
        expect(seen).toEqual(['secure']);
      }
    } finally { process.off('unhandledRejection', onUnhandled); }
    expect(unhandled).toEqual([]);
  });

  it('a screen that comes back inside the grace keeps its claim (the release timer is cancelled) and re-confirms through a fresh acquire', async () => {
    const { port, calls } = portOf('true');
    const session = createSecureScreenSession(port, 'screen:1', () => undefined);
    session.start(); await flush(); session.stop();
    await vi.advanceTimersByTimeAsync(SECURE_RELEASE_GRACE_MS - 1);
    session.start(); await flush();
    await vi.advanceTimersByTimeAsync(SECURE_RELEASE_GRACE_MS * 3);
    expect(calls).toEqual(['acquire:screen:1', 'acquire:screen:1']);
    expect(session.status()).toBe('secure');
  });
});

describe('the gate decision and the gate component', () => {
  it('content for exactly one status, whatever the history', () => {
    const statuses: SecureScreenStatus[] = ['securing', 'secure', 'failed'];
    for (const status of statuses) for (const was of [false, true]) expect(secureGateView(status, was) === 'content', `${status}/${was}`).toBe(status === 'secure');
    for (const bogus of ['', 'SECURE', 'ok', undefined, null, 1, {}] as unknown[]) expect(secureGateView(bogus as never, true)).not.toBe('content');
  });

  /** Renders the real `SecureScreenGate` as a function over a fake status and walks the element tree. */
  async function render(status: SecureScreenStatus) {
    holder.status = status;
    holder.cursor = 0;
    const { SecureScreenGate } = await import('../../ui/secure-screen-gate');
    const children = { type: 'VaultContent', props: { 'data-marker': 'vault-content' }, key: null } as never;
    const tree = (SecureScreenGate as unknown as (p: { children: unknown }) => unknown)({ children });
    const walk = (node: unknown, hidden = false, found: Array<{ hidden: boolean }> = [], text: string[] = []): { found: Array<{ hidden: boolean }>; text: string[] } => {
      if (node === children) { found.push({ hidden }); return { found, text }; }
      if (typeof node === 'string') { text.push(node); return { found, text }; }
      if (Array.isArray(node)) { for (const n of node) walk(n, hidden, found, text); return { found, text }; }
      if (node !== null && typeof node === 'object' && 'props' in node) {
        const props = (node as { props: { children?: unknown; style?: { display?: string } } }).props;
        walk(props.children, hidden || props.style?.display === 'none', found, text);
      }
      return { found, text };
    };
    return walk(tree);
  }

  beforeEach(() => { holder.refs = []; holder.cursor = 0; });

  it('securing and failed screens contain NO child element at all (nothing mounts, nothing fetches); a secure one shows it visibly', async () => {
    expect((await render('securing')).found).toEqual([]);
    holder.refs = [];
    const failed = await render('failed');
    expect(failed.found).toEqual([]);
    expect(failed.text.join(' ')).toContain(SECURE_SCREEN_FAILED_TEXT);
    holder.refs = [];
    expect((await render('secure')).found).toEqual([{ hidden: false }]);
  });

  it('after being secure, a re-confirming screen keeps the content mounted but display:none; a lost flag drops it; a never-secure screen never mounts it', async () => {
    holder.refs = [];
    expect((await render('secure')).found).toEqual([{ hidden: false }]);
    expect((await render('securing')).found).toEqual([{ hidden: true }]);
    expect((await render('failed')).found).toEqual([]);
    holder.refs = [];
    expect((await render('securing')).found).toEqual([]);
  });

  it('the warning says the screen cannot be protected, and the title constant is the one shown', () => {
    expect(SECURE_SCREEN_FAILED_TITLE).toBe('This screen cannot be protected');
    expect(SECURE_SCREEN_FAILED_TEXT).not.toMatch(/vault.*(open|unlock)ed/i);
  });
});

describe('no route and no module shows vault content outside the gate', () => {
  const mobile = path.resolve(__dirname, '../../..');
  const read = (relative: string): string => readFileSync(path.join(mobile, relative), 'utf8');
  const files = (dir: string): string[] => readdirSync(path.join(mobile, dir), { recursive: true, encoding: 'utf8' }).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.spec\.tsx?$/.test(f)).map((f) => `${dir}/${f.replaceAll('\\', '/')}`);
  const stripComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  const routes = files('app/vault');
  it('lists exactly the five vault route files, with no layout, redirect or extra file beside them', () => {
    expect(routes.sort()).toEqual(['app/vault/edit.tsx', 'app/vault/history/[id].tsx', 'app/vault/index.tsx', 'app/vault/item/[id].tsx', 'app/vault/unlock.tsx']);
  });

  it.each(['app/vault/edit.tsx', 'app/vault/history/[id].tsx', 'app/vault/index.tsx', 'app/vault/item/[id].tsx', 'app/vault/unlock.tsx'])('%s renders ONLY through the gate: two imports (its screen and the gate) and one return', (route) => {
    const code = stripComments(read(route)).trim();
    const imports = code.match(/^import .*$/gm) ?? [];
    expect(imports).toHaveLength(2);
    expect(imports.some((line) => /import \{ SecureScreenGate \} from '(\.\.\/)+src\/ui\/secure-screen-gate';/.test(line))).toBe(true);
    expect(imports.some((line) => /import \{ Vault\w*Screen \} from '(\.\.\/)+src\/screens\/vault-[a-z-]+-?screen';/.test(line) || /src\/screens\/vault-screen'/.test(line))).toBe(true);
    const body = code.replace(/^import .*$/gm, '').trim();
    expect(body).toMatch(/^export default function Vault\w*Route\(\) \{ return <SecureScreenGate><Vault\w*Screen \/><\/SecureScreenGate>; \}$/);
    expect(body.match(/<Vault\w*Screen/g)).toHaveLength(1);
    expect(body).not.toMatch(/useVault|useSaveSphere|useWorkbench|router\.|fetch|React\.lazy|Suspense/);
  });

  it('the vault screens are imported by those five routes alone, and the vault row, field and status components by the vault screens alone', () => {
    const all = [...files('app'), ...files('src')];
    const importers = (pattern: RegExp): string[] => all.filter((f) => pattern.test(stripComments(read(f)))).sort();
    expect(importers(/from '[./]*(src\/)?(screens\/)?vault-[a-z-]*screen'/).filter((f) => !f.startsWith('src/screens/vault-'))).toEqual([...routes].sort());
    expect(importers(/\b(VaultRow|VaultFieldRow|VaultStatusLine)\b/).filter((f) => !/^src\/screens\/vault-[a-z-]*screen\.tsx$/.test(f))).toEqual(['src/ui/savesphere-parts.tsx']);
    // The vault hook and controller types are used by the SaveSphere home only for an entry button and an availability line.
    const home = stripComments(read('src/screens/savesphere-screen.tsx'));
    const viewUses = [...home.matchAll(/vaultView\??\.(\w+)/g)].map((m) => m[1]);
    expect(new Set(viewUses)).toEqual(new Set(['state', 'reason']));
    expect(home).not.toMatch(/vault\.(list|get|open|items|unlock)|VaultRow|VaultFieldRow|\.fields\b/);
  });

  it('no module outside the vault screens mounts a Modal, dialog or second window that could show vault content', () => {
    for (const file of files('src/screens').filter((f) => /vault-[a-z-]*screen\.tsx$/.test(f))) expect(stripComments(read(file)), file).not.toMatch(/\bModal\b|Alert\.alert|\bPortal\b|ActionSheet|Linking\.openURL|Share\.share|Clipboard\.setString/);
  });
});

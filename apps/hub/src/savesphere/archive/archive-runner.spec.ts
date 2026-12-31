import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { ResolveAll } from '../../net/safe-fetch/index.js';
import { hostAllowed, hostNeedsJsRuntime } from './archive-hosts.js';
import { fakeLauncher, writeFakeYtDlp } from './archive-fixture.js';
import type { FakeMode, FakeOptions } from './archive-fixture.js';
import { buildArgs, checkArchiveTarget, detectYtDlpVersion, killProcessTree, runArchive, scrubbedEnv, spawnGroupOptions, WEB_ONLY } from './archive-runner.js';
import type { ArchiveRunOptions } from './archive-runner.js';

/**
 * The archive runner against a FAKE `yt-dlp` (a Node script the spec writes to a temp file; no real `yt-dlp`, no network). Ported from the spike's 16 tests
 * (`docs/delivery/spikes/ss3/hub/archive-original.test.ts`, real binary on Windows): host refusal before spawning, argv/environment/working directory as the child sees them, the config and
 * plugin leak checks, the timeout and byte-cap tree kills, exit code 101, inert hostile URL strings. The Linux process-group kill is specced at the unit level on every host and for real
 * (a grandchild must die) wherever the suite runs on Linux.
 */
const roots: string[] = [];
const temp = (): string => { const dir = mkdtempSync(path.join(os.tmpdir(), 'ss3-archive-spec-')); roots.push(dir); return dir; };
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
afterEach(() => { vi.restoreAllMocks(); });

const PUBLIC: ResolveAll = async () => [{ address: '93.184.216.34', family: 4 }];
/**
 * Whether `pid` is still running. A killed process that nobody has reaped yet is a zombie, which `kill(pid, 0)` still reports; that happens
 * where PID 1 does not reap orphans (a container without an init), so on Linux a zombie (`Z` state in /proc) counts as gone.
 */
const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); } catch { return false; }
  if (process.platform !== 'linux') return true;
  try { return !/^\d+ \(.*\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; }
};
const pidOf = (dir: string): number => Number(readFileSync(path.join(dir, 'grandchild.pid'), 'utf8'));
const settle = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

interface Dump { argv: string[]; env: Record<string, string>; cwd: string; lookups: { config: string[]; plugins: string[] }; loaded: { config: string[]; plugins: string[] } }
const dumpOf = (dir: string): Dump => JSON.parse(readFileSync(path.join(dir, 'stub-dump.json'), 'utf8')) as Dump;
const under = (child: string, parent: string): boolean => path.resolve(child).toLowerCase().startsWith(path.resolve(parent).toLowerCase());

async function run(mode: FakeMode, url: string, extra: Partial<ArchiveRunOptions> = {}, fake: FakeOptions = {}, deps: Parameters<typeof runArchive>[1] = {}): Promise<{ dir: string; result: Awaited<ReturnType<typeof runArchive>> }> {
  const dir = temp();
  const script = writeFakeYtDlp(path.join(dir, 'bin'), mode, fake);
  const stagingDir = path.join(dir, 'stage');
  mkdirSync(stagingDir, { recursive: true });
  const result = await runArchive({ ytDlpPath: script, url, stagingDir, maxBytes: 2 * 1024 * 1024, timeoutMs: 10_000, jsRuntimePath: '/opt/runtime/node', ...extra }, { launch: fakeLauncher, resolveAll: PUBLIC, ...deps });
  return { dir: stagingDir, result };
}
const YT = 'https://www.youtube.com/watch?v=abc';

// ---- 1. host refusal BEFORE spawning -----------------------------------------------------------------------------------------------------------------------------
const ACCEPT = [
  'https://www.youtube.com/watch?v=abc', 'https://m.youtube.com/watch?v=abc', 'https://youtu.be/abc', 'https://vimeo.com/1', 'https://player.vimeo.com/video/1', 'https://www.tiktok.com/@a/video/1',
  'https://vm.tiktok.com/x', 'https://www.instagram.com/reel/x', 'https://x.com/a/status/1', 'https://twitter.com/a/status/1', 'https://mobile.twitter.com/a/status/1', 'https://www.facebook.com/watch/?v=1',
  'https://fb.watch/x', 'https://old.reddit.com/r/a/comments/1', 'https://www.reddit.com/r/a', 'https://clips.twitch.tv/x', 'https://www.twitch.tv/videos/1', 'https://www.dailymotion.com/video/x', 'https://www.bilibili.com/video/BV1',
];
const REFUSE: Array<[string, string]> = [
  ['https://evil.com/watch', 'host-not-allowed'], ['https://youtube.com.evil.com/x', 'host-not-allowed'], ['https://evilyoutube.com/x', 'host-not-allowed'], ['https://notyoutu.be/x', 'host-not-allowed'],
  ['https://youtu.be.evil.com/x', 'host-not-allowed'], ['https://localhost/x', 'host-not-allowed'], ['https://127.0.0.1/x', 'host-not-allowed'], ['https://169.254.169.254/latest/meta-data/', 'host-not-allowed'],
  ['https://[::1]/x', 'host-not-allowed'], ['https://2130706433/x', 'host-not-allowed'], ['https://youtube.com@evil.com/x', 'userinfo'], ['https://user:pw@www.youtube.com/x', 'userinfo'],
  ['http://www.youtube.com/watch?v=1', 'scheme'], ['ftp://www.youtube.com/x', 'scheme'], ['file:///C:/Windows/win.ini', 'scheme'], ['javascript:alert(1)', 'scheme'], ['--exec=calc', 'bad-url'],
  ['-o x', 'bad-url'], ['', 'bad-url'], ['https://www.youtube.com.attacker.example/', 'host-not-allowed'], ['https://xn--youtube-bb.com/x', 'host-not-allowed'], ['https://youtube.com..evil.com/x', 'host-not-allowed'],
];

describe('the closed host list', () => {
  it('accepts an exact host or a subdomain of each platform', () => {
    for (const url of ACCEPT) expect(hostAllowed(new URL(url).hostname), url).toBe(true);
    expect(hostNeedsJsRuntime('www.youtube.com')).toBe(true);
    expect(hostNeedsJsRuntime('youtu.be')).toBe(true);
    expect(hostNeedsJsRuntime('vimeo.com')).toBe(false);
  });

  it('refuses 22 hostile hosts and schemes BEFORE anything starts (nothing is spawned, no directory is touched)', async () => {
    expect(REFUSE).toHaveLength(22);
    for (const [url, reason] of REFUSE) {
      const { dir, result } = await run('ok', url);
      expect([result.outcome, result.code, result.reason], url).toEqual(['refused', 'host-not-allowed', reason]);
      expect(existsSync(path.join(dir, 'stub-dump.json')), `spawned for ${url}`).toBe(false);
      expect(existsSync(path.join(dir, '.home')), `touched disk for ${url}`).toBe(false);
    }
  });

  it('refuses a port, whatever the host', () => {
    expect(checkArchiveTarget('https://www.youtube.com:8443/watch?v=1', true)).toMatchObject({ ok: false, reason: 'port' });
    expect(checkArchiveTarget('https://www.youtube.com:443/watch?v=1', true)).toMatchObject({ ok: true });
  });

  it('refuses YouTube without a JavaScript runtime, and only YouTube', async () => {
    const youtube = await run('ok', YT, { jsRuntimePath: undefined });
    expect([youtube.result.outcome, youtube.result.code]).toEqual(['refused', 'needs-js-runtime']);
    expect(existsSync(path.join(youtube.dir, 'stub-dump.json'))).toBe(false);
    const vimeo = await run('ok', 'https://vimeo.com/123', { jsRuntimePath: undefined });
    expect(vimeo.result.outcome).toBe('completed');
  });

  it('refuses when the entry host resolves to anything but public addresses (one private address among public ones is enough), and fails on a name that does not resolve', async () => {
    const answers: Array<[string, Array<{ address: string; family: number }>]> = [
      ['loopback', [{ address: '127.0.0.1', family: 4 }]], ['metadata', [{ address: '169.254.169.254', family: 4 }]], ['private', [{ address: '10.0.0.5', family: 4 }]],
      ['mixed', [{ address: '93.184.216.34', family: 4 }, { address: '192.168.1.9', family: 4 }]], ['ipv6 loopback', [{ address: '::1', family: 6 }]], ['v4-mapped', [{ address: '::ffff:127.0.0.1', family: 6 }]],
      ['empty', []],
    ];
    for (const [label, addresses] of answers) {
      const { dir, result } = await run('ok', YT, {}, {}, { resolveAll: async () => addresses });
      expect([label, result.outcome, result.code], label).toEqual([label, 'refused', 'address']);
      expect(existsSync(path.join(dir, 'stub-dump.json'))).toBe(false);
    }
    const missing = await run('ok', YT, {}, {}, { resolveAll: async () => { throw new Error('ENOTFOUND'); } });
    expect([missing.result.outcome, missing.result.code, missing.result.reason]).toEqual(['failed', 'failed', 'dns']);
  });
});

// ---- 2. argv, environment and working directory as the child sees them ---------------------------------------------------------------------------------------------
describe('what the child sees', () => {
  const SECRETS = ['DUDE_HUB_SECRET', 'AWS_SECRET_ACCESS_KEY', 'HTTPS_PROXY', 'HTTP_PROXY', 'NODE_OPTIONS', 'GITHUB_TOKEN', 'COOKIE', 'DUDE_HUB_TEST_CLOUDFLARED_STUB'];
  const saved: Record<string, string | undefined> = {};
  afterEach(() => { for (const name of SECRETS) { if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name]; } });

  it('shell-free argv with the URL as ONE element after `--`, a scrubbed environment and a job-owned working directory and home', async () => {
    for (const name of SECRETS) { saved[name] = process.env[name]; process.env[name] = name === 'NODE_OPTIONS' ? '--max-old-space-size=64' : `value-of-${name}`; }
    const hostile = 'https://www.youtube.com/watch?v=abc&x= --exec "calc.exe" --cookies-from-browser chrome -o /tmp/pwn';
    const { dir, result } = await run('ok', hostile, { jsRuntimePath: path.join(os.tmpdir(), 'rt', 'node.exe') });
    expect(result.outcome, result.stderrTail).toBe('completed');
    const dump = dumpOf(dir);
    const dd = dump.argv.indexOf('--');
    expect(dd).toBe(dump.argv.length - 2); // `--` is second to last
    expect(dump.argv[dd + 1]).toBe(new URL(hostile).href); // the whole normalised URL is one element
    expect(dump.argv.slice(0, dd).some((arg) => /calc|pwn/.test(arg))).toBe(false); // nothing from the URL leaked into the options
    const names = Object.keys(dump.env).map((name) => name.toUpperCase());
    const proxyNames = ['HTTP_PROXY', 'HTTPS_PROXY'];
    for (const secret of SECRETS.filter((name) => !proxyNames.includes(name))) expect(names, `${secret} leaked into the child environment`).not.toContain(secret);
    // The only proxy the child knows is the job's own pinning proxy, never the owner's.
    const pinned = dump.argv[dump.argv.indexOf('--proxy') + 1]!;
    expect(pinned).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const proxies = Object.entries(dump.env).filter(([name]) => proxyNames.includes(name.toUpperCase())).map(([, value]) => value);
    expect(proxies.length).toBeGreaterThan(0);
    expect(new Set(proxies)).toEqual(new Set([pinned]));
    expect(JSON.stringify(dump.env)).not.toContain('value-of-');
    expect(path.resolve(dump.cwd).toLowerCase()).toBe(path.resolve(dir).toLowerCase());
    for (const name of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME']) expect(under(dump.env[name]!, dir), name).toBe(true);
  });

  it('closes the job\'s proxy when the run ends', async () => {
    let closed = 0;
    const { result } = await run('ok', YT, {}, {}, { startProxy: async () => ({ url: 'http://127.0.0.1:1', close: async () => { closed += 1; } }) });
    expect([result.outcome, closed]).toEqual(['completed', 1]);
  });

  it('passes the sandbox flags: both `--ignore-config` and `--no-plugin-dirs`, no cookies, no exec, no update, no remote components', async () => {
    const { dir } = await run('ok', YT);
    const { argv } = dumpOf(dir);
    for (const flag of ['--ignore-config', '--no-plugin-dirs', '--no-cookies-from-browser', '--no-cookies', '--no-playlist', '--max-downloads', '--max-filesize', '--no-exec', '--no-update', '--no-remote-components', '--no-mtime', '--restrict-filenames', '--socket-timeout', '-P']) {
      expect(argv, flag).toContain(flag);
    }
    expect(argv.indexOf('--ignore-config')).toBeLessThan(argv.indexOf('--'));
    for (const forbidden of ['--cookies', '--cookies-from-browser', '--remote-components', '--exec', '--config-locations', '--plugin-dirs', '--netrc', '--username', '--password']) expect(argv, forbidden).not.toContain(forbidden);
  });

  it('builds the runtime and ffmpeg arguments from the owner-set paths, and the single progressive format without ffmpeg', () => {
    const base = { maxBytes: 5, stagingDir: path.join(os.tmpdir(), 's') };
    const plain = buildArgs(base, 'https://vimeo.com/1', 'http://127.0.0.1:1');
    expect(plain[plain.indexOf('--proxy') + 1]).toBe('http://127.0.0.1:1');
    expect(plain).not.toContain('--js-runtimes');
    expect(plain).not.toContain('--ffmpeg-location');
    expect(plain.slice(plain.indexOf('-f'), plain.indexOf('-f') + 2)).toEqual(['-f', `b${WEB_ONLY}`]);
    const full = buildArgs({ ...base, jsRuntimePath: '/opt/deno/Deno', ffmpegPath: '/opt/ff/ffmpeg' }, 'https://vimeo.com/1', 'http://127.0.0.1:1');
    expect(full[full.indexOf('--js-runtimes') + 1]).toBe('deno:/opt/deno/Deno');
    expect(full[full.indexOf('--ffmpeg-location') + 1]).toBe('/opt/ff/ffmpeg');
    expect(full[full.indexOf('-f') + 1]).toBe(`bv*${WEB_ONLY}+ba${WEB_ONLY}/b${WEB_ONLY}`);
    expect(full[full.indexOf('--merge-output-format') + 1]).toBe('mp4/mkv');
  });

  it('keeps five hostile URL strings inert: they are just URL text', async () => {
    const suffixes = ['?x= --exec "cmd /c echo pwn"', '#--exec=calc', '?--exec=cmd', '?a=1&-o=/tmp/x&--cookies-from-browser=chrome', '?x=%0a--exec=calc'];
    for (const suffix of suffixes) {
      const { dir, result } = await run('ok', `https://vimeo.com/123${suffix}`);
      expect(result.outcome, suffix).toBe('completed');
      const dd = result.argv!.lastIndexOf('--');
      expect(dd, suffix).toBe(result.argv!.length - 2);
      expect(result.argv!.slice(0, dd).some((arg) => /calc|pwn|cmd/.test(arg)), suffix).toBe(false);
      expect(dumpOf(dir).argv.filter((arg) => arg === '--exec' || arg === '--cookies-from-browser'), suffix).toEqual([]);
    }
  });
});

// ---- 3. configuration and plugin leaks -------------------------------------------------------------------------------------------------------------------------------
describe('poisoned configuration and plugin directories (a model of yt-dlp\'s lookups; the real binary was proven in the spike)', () => {
  const NAMES = ['APPDATA', 'HOME', 'XDG_CONFIG_HOME'] as const;
  const saved: Record<string, string | undefined> = {};
  afterEach(() => { for (const name of NAMES) { if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name]; } });

  function poison(root: string): string {
    const poisoned = path.join(root, 'poisoned');
    for (const base of [path.join(poisoned, 'yt-dlp'), path.join(poisoned, '.config', 'yt-dlp')]) {
      mkdirSync(path.join(base, 'plugins', 'poison'), { recursive: true });
      writeFileSync(path.join(base, 'config'), '--exec "calc"\n--cookies-from-browser chrome\n');
    }
    for (const name of NAMES) { saved[name] = process.env[name]; }
    process.env['APPDATA'] = poisoned;
    process.env['XDG_CONFIG_HOME'] = poisoned;
    process.env['HOME'] = poisoned;
    return poisoned;
  }

  it('control: the fake finds the poison without the flags, and `--ignore-config` alone leaves the plugins (as the real binary did)', () => {
    const root = temp();
    const poisoned = poison(root);
    const script = writeFakeYtDlp(path.join(root, 'bin'), 'ok');
    const direct = (extra: string[]): Dump => {
      const cwd = temp();
      spawnSync(process.execPath, [script, ...extra, '-P', path.join(cwd, 'out'), '--', 'https://vimeo.com/1'], { cwd, env: { ...process.env, APPDATA: poisoned, HOME: poisoned, XDG_CONFIG_HOME: poisoned } });
      return dumpOf(cwd);
    };
    expect(direct([]).loaded.config.length).toBeGreaterThan(0);
    expect(direct([]).loaded.plugins.length).toBeGreaterThan(0);
    const configOnly = direct(['--ignore-config']);
    expect(configOnly.loaded.config).toEqual([]);
    expect(configOnly.loaded.plugins.length).toBeGreaterThan(0); // --ignore-config does not stop plugins
    expect(direct(['--ignore-config', '--no-plugin-dirs']).loaded).toEqual({ config: [], plugins: [] });
  });

  it('the sandbox: with APPDATA, HOME and XDG_CONFIG_HOME of the Hub pointed at the poison, the child looks only inside its job directory and loads nothing', async () => {
    const poisoned = poison(temp());
    const { dir, result } = await run('ok', 'https://vimeo.com/1');
    expect(result.outcome).toBe('completed');
    const dump = dumpOf(dir);
    expect(dump.loaded).toEqual({ config: [], plugins: [] });
    for (const looked of [...dump.lookups.config, ...dump.lookups.plugins]) expect(under(looked, poisoned), looked).toBe(false);
    expect(dump.argv).toContain('--ignore-config');
    expect(dump.argv).toContain('--no-plugin-dirs');
  });

  it('builds the child environment from nothing but job-owned paths and the minimal system variables', () => {
    const win = scrubbedEnv('/job', 'win32');
    expect(Object.keys(win).sort()).toEqual(['APPDATA', 'HOME', 'LOCALAPPDATA', 'PATH', 'PYTHONDONTWRITEBYTECODE', 'PYTHONIOENCODING', 'PYTHONNOUSERSITE', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'USERPROFILE', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'windir']);
    const linux = scrubbedEnv('/job', 'linux');
    expect(linux['PATH']).toBe('/usr/bin:/bin');
    expect(linux['SystemRoot']).toBeUndefined();
  });
});

// ---- 4. timeout, byte cap, tree kills -------------------------------------------------------------------------------------------------------------------------------
describe('limits and the process-tree kill', () => {
  it('a timeout kills the whole TREE (child and grandchild)', async () => {
    const { dir, result } = await run('hang', YT, { timeoutMs: 1500 });
    expect([result.outcome, result.code, result.reason]).toEqual(['failed', 'timeout', 'timeout']);
    expect(result.treeKilled).toBe(true);
    await settle(300);
    expect(alive(pidOf(dir)), 'the grandchild is gone').toBe(false);
    expect(result.durationMs).toBeGreaterThanOrEqual(1400);
    expect(result.durationMs).toBeLessThan(8000);
  });

  it('the byte watcher is the cap: a process flooding the temporary directory is killed with its tree', async () => {
    const { dir, result } = await run('flood', YT, { maxBytes: 2 * 1024 * 1024, timeoutMs: 20_000, pollMs: 100 });
    expect([result.outcome, result.code, result.reason]).toEqual(['failed', 'too-large', 'size-cap']);
    expect(result.treeKilled).toBe(true);
    await settle(300);
    expect(alive(pidOf(dir))).toBe(false);
    expect(result.bytesCounted).toBeGreaterThan(2 * 1024 * 1024);
    expect(result.bytesCounted).toBeLessThan(2 * 1024 * 1024 + 8 * 1024 * 1024);
    expect(result.file).toBeUndefined();
  });

  it('the watcher also caps a stream into the output directory (no declared length, `--max-filesize` has nothing to compare)', async () => {
    const { result } = await run('flood-out', YT, { maxBytes: 1024 * 1024, timeoutMs: 20_000, pollMs: 100 });
    expect([result.outcome, result.code]).toEqual(['failed', 'too-large']);
    expect(result.treeKilled).toBe(true);
    expect(result.file).toBeUndefined();
  });

  it('an abort signal kills the tree and reports an abort, not a failure', async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 700);
    const { dir, result } = await run('hang', YT, { timeoutMs: 20_000, signal: controller.signal });
    expect([result.outcome, result.code]).toEqual(['aborted', undefined]);
    expect(result.treeKilled).toBe(true);
    await settle(300);
    expect(alive(pidOf(dir))).toBe(false);
  });

  it('an already aborted signal starts nothing', async () => {
    const controller = new AbortController();
    controller.abort();
    const { dir, result } = await run('ok', YT, { signal: controller.signal });
    expect(result.outcome).toBe('aborted');
    expect(existsSync(path.join(dir, 'stub-dump.json'))).toBe(false);
  });
});

describe('the Linux process-group kill', () => {
  it('spawns the child as the leader of its own group everywhere except Windows', () => {
    expect(spawnGroupOptions('linux')).toEqual({ detached: true });
    expect(spawnGroupOptions('darwin')).toEqual({ detached: true });
    expect(spawnGroupOptions('win32')).toEqual({ detached: false });
  });

  it('signals the negative pid (the whole group) with SIGKILL, and falls back to the process alone when there is no group', () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    expect(killProcessTree(4242, 'linux')).toBe(true);
    expect(kill).toHaveBeenCalledTimes(1);
    expect(kill).toHaveBeenCalledWith(-4242, 'SIGKILL');
    kill.mockReset();
    kill.mockImplementationOnce(() => { throw Object.assign(new Error('no such process group'), { code: 'ESRCH' }); }).mockImplementationOnce(() => true);
    expect(killProcessTree(4242, 'linux')).toBe(true);
    expect(kill.mock.calls).toEqual([[-4242, 'SIGKILL'], [4242, 'SIGKILL']]);
    kill.mockReset();
    kill.mockImplementation(() => { throw new Error('gone'); });
    expect(killProcessTree(4242, 'darwin')).toBe(false);
  });

  it('uses the injected tree kill on a timeout, with the child pid', async () => {
    const killed: number[] = [];
    const { result } = await run('hang', YT, { timeoutMs: 500 }, {}, { killTree: (pid) => { killed.push(pid); return killProcessTree(pid); } });
    expect(result.outcome).toBe('failed');
    expect(killed).toHaveLength(1);
    expect(killed[0]).toBeGreaterThan(0);
  });

  it.skipIf(process.platform === 'win32')('really kills a grandchild through the group on Linux and macOS', async () => {
    const { dir, result } = await run('hang', YT, { timeoutMs: 800 });
    expect(result.treeKilled).toBe(true);
    await settle(300);
    expect(alive(pidOf(dir))).toBe(false);
  });
});

// ---- 5. exit codes and outcomes ---------------------------------------------------------------------------------------------------------------------------------------
describe('exit codes and classification', () => {
  it('treats exit code 101 (--max-downloads 1 reached) as success when a finished file exists', async () => {
    const { result } = await run('ok101', YT, {}, { bytes: 2048, ext: 'webm' });
    expect(result.outcome).toBe('completed');
    expect(result.exitCode).toBe(101);
    expect(result.file?.bytes).toBe(2048);
    expect(path.basename(result.file!.path)).toBe('abc123.webm');
  });

  it('treats exit code 0 with a finished file as success, and ignores partial leftovers', async () => {
    const zero = await run('ok', YT);
    expect([zero.result.outcome, zero.result.exitCode]).toEqual(['completed', 0]);
    const leftovers = await run('ok-with-leftovers', YT);
    expect(leftovers.result.outcome).toBe('completed');
    expect(leftovers.result.files.some((file) => file.partial)).toBe(true);
    expect(path.basename(leftovers.result.file!.path)).toBe('abc123.mp4');
  });

  it('is not a success without a finished file, whatever the exit code says', async () => {
    for (const mode of ['partial-only', 'nothing'] as const) {
      const { result } = await run(mode, YT);
      expect([mode, result.outcome, result.code], mode).toEqual([mode, 'failed', 'no-file']);
    }
  });

  it('classifies what the process said: sign-in and JavaScript runtime are refused, an unsupported URL and anything else are failures', async () => {
    const signin = (await run('signin', YT)).result;
    expect([signin.outcome, signin.code]).toEqual(['refused', 'needs-sign-in']);
    const runtime = (await run('no-js-runtime', YT)).result;
    expect([runtime.outcome, runtime.code]).toEqual(['refused', 'needs-js-runtime']);
    const unsupported = (await run('unsupported', YT)).result;
    expect([unsupported.outcome, unsupported.code]).toEqual(['failed', 'unsupported']);
    const other = (await run('fail', YT)).result;
    expect([other.outcome, other.code, other.exitCode]).toEqual(['failed', 'failed', 2]);
    expect(other.stderrTail).not.toContain('secret/path'); // URLs in the tail are reduced to their origin
    expect(other.stderrTail).not.toContain('token=abc');
  });
});

// ---- 6. version detection ------------------------------------------------------------------------------------------------------------------------------------------------
describe('version detection', () => {
  const detect = (version: string | undefined, mode: FakeMode = 'ok'): Promise<string | null> => {
    const dir = temp();
    const script = writeFakeYtDlp(path.join(dir, 'bin'), mode, version === undefined ? {} : { version });
    return detectYtDlpVersion(script, path.join(dir, 'home'), fakeLauncher);
  };

  it('accepts a YYYY.MM.DD answer and refuses anything else (a wrong executable)', async () => {
    expect(await detect(undefined)).toBe('2026.01.01');
    expect(await detect('2026.12.06')).toBe('2026.12.06');
    expect(await detect('not a version')).toBeNull();
    expect(await detect('v2026.12.06')).toBeNull();
    expect(await detect('')).toBeNull();
  });

  it('refuses a file that cannot be started', async () => {
    const dir = temp();
    expect(await detectYtDlpVersion(path.join(dir, 'nope.exe'), path.join(dir, 'home'))).toBeNull();
  });
});

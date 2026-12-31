import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import type { SaveSphereArchiveErrorCode } from '@dude-devtools/contracts/hub';
import { isPublicAddress } from '../../net/safe-fetch/address.js';
import { systemResolveAll } from '../../net/safe-fetch/fetcher-core.js';
import { startPinningProxy } from '../../net/safe-fetch/pinning-proxy.js';
import type { PinningProxy } from '../../net/safe-fetch/pinning-proxy.js';
import type { ResolveAll } from '../../net/safe-fetch/index.js';
import { hostAllowed, hostNeedsJsRuntime } from './archive-hosts.js';

/**
 * Runs the owner's `yt-dlp` on one video or social URL under the archive sandbox rules (32-SS3, Milestone 897, PD-191). The prototype is the spike's `archive-original.ts`
 * (`docs/delivery/spikes/ss3/hub`, 16 of 16 tests on Windows); this is the production form, made to run on Linux as well.
 *
 * Before anything starts (no process, no directory):
 * - the URL must parse, be `https:` with no user info and no port, and its host must be on the closed list (`archive-hosts.ts`);
 * - a platform that needs a JavaScript runtime (YouTube) is refused without one (`needs-js-runtime`);
 * - the entry host is resolved and EVERY address must be public (`isPublicAddress`, the guard of the safe fetcher). This is an early refusal; the pin is the proxy below.
 *
 * The network: `yt-dlp` and its `ffmpeg` are given a per-run loopback proxy (`net/safe-fetch/pinning-proxy.ts`, PD-291) that resolves each name once, refuses anything that is not a public
 * address on port 80 or 443, and connects to the address it checked, so neither DNS rebinding nor a redirect reaches a private network. Formats on protocols a proxy cannot carry are not selected.
 *
 * The process: no shell and a fixed argument list. `--ignore-config` AND `--no-plugin-dirs` (`--ignore-config` does not stop plugins; a poisoned plugin ran with it alone), no cookies of
 * any kind, `--no-exec`, `--no-update`, `--no-remote-components` (it would fetch and run code from GitHub), `--no-playlist`, `--max-downloads 1`. The normalised URL is ONE argument after `--`.
 * The environment is built from nothing (no `DUDE_*`, no tokens, no proxy variables, no `NODE_OPTIONS`); home, application-data, cache and temporary paths all point inside the job's
 * staging directory, which is also the working directory. The owner-set JavaScript runtime and `ffmpeg` are passed by absolute path because the PATH is hidden.
 *
 * The limits: a wall-clock timeout and a BYTE WATCHER. The watcher polls the output and the yt-dlp temporary directory (not the process's own temporary directory, where a PyInstaller
 * build unpacks itself) every 200 ms and kills the process when they hold more than the cap. `--max-filesize` is passed too, but it does nothing for a stream of unknown length, so the
 * watcher is the cap. On the timeout, the cap or an abort the WHOLE TREE is killed (`yt-dlp`, `ffmpeg`, the JS runtime): `taskkill /T /F` on Windows, and on Linux and macOS a process-group
 * kill (the child is spawned `detached`, so it leads its own group, and the signal goes to `-pid`).
 *
 * Exit code 101 (`--max-downloads 1` reached) is SUCCESS when a finished (non-partial) file exists. Only the result's counts, the code and the file are returned; the redacted stderr tail is
 * for classification and specs and is never stored or shown.
 */
export type ArchiveRunOutcome = 'completed' | 'refused' | 'failed' | 'aborted';

export interface ArchiveFileInfo { name: string; bytes: number; partial: boolean }

export interface ArchiveRunResult {
  outcome: ArchiveRunOutcome;
  /** The closed code recorded on the bookmark; undefined when completed (and for an abort, which is retried and records nothing). */
  code?: SaveSphereArchiveErrorCode;
  /** A finer reason for specs and logs (`scheme`, `userinfo`, `port`, `bad-url`, `host-not-allowed`, `address`, `dns`, `timeout`, `size-cap`, ...). Never recorded. */
  reason?: string;
  /** The finished file (absolute path), when completed. */
  file?: { path: string; bytes: number };
  files: ArchiveFileInfo[];
  /** Bytes in the output and temporary directories at the end. */
  bytesCounted: number;
  exitCode: number | null;
  durationMs: number;
  treeKilled: boolean;
  /** Redacted tail of the process output (URLs reduced to their origin). Specs only. */
  stderrTail: string;
  argv?: string[];
}

export interface ArchiveRunOptions {
  /** Absolute path of the owner's `yt-dlp`. */
  ytDlpPath: string;
  url: string;
  /** A directory the CALLER created for this job and removes afterwards. Everything the process touches is inside it. */
  stagingDir: string;
  maxBytes: number;
  timeoutMs: number;
  /** Owner-set absolute path of `deno`, `node`, `bun` or `quickjs`. */
  jsRuntimePath?: string;
  /** Owner-set absolute path of `ffmpeg`. */
  ffmpegPath?: string;
  /** Byte-watcher period. Default 200 ms. */
  pollMs?: number;
  signal?: AbortSignal;
}

/** How the process is started. Production uses the identity; specs substitute `node <fake yt-dlp>` (the same seam the cloudflared supervisor has). */
export type Launcher = (ytDlpPath: string, args: string[]) => { command: string; args: string[] };
export const directLauncher: Launcher = (ytDlpPath, args) => ({ command: ytDlpPath, args });

export interface ArchiveRunDeps {
  launch?: Launcher;
  /** Replaces the system resolver of the entry host's address check (specs). */
  resolveAll?: ResolveAll;
  /** Replaces the pinning proxy (specs). */
  startProxy?: () => Promise<PinningProxy>;
  /** Specs run the Linux branch of the tree kill on any host through this. */
  platform?: NodeJS.Platform;
  killTree?: (pid: number) => boolean;
}

const ENV_DIRS = ['tmp', 'appdata', 'localappdata', 'xdg-config', 'xdg-cache'] as const;
const DNS_TIMEOUT_MS = 10_000;
const VERSION_RE = /^\d{4}\.\d{2}\.\d{2}/;
const PARTIAL_RE = /\.(part|ytdl|temp|tmp)$/i;

/** The job-owned private home: no user configuration, cache or plugin directory is ever visible to the process. */
export function scrubbedEnv(jobHome: string, platform: NodeJS.Platform = process.platform, proxyUrl?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    TEMP: path.join(jobHome, 'tmp'), TMP: path.join(jobHome, 'tmp'), TMPDIR: path.join(jobHome, 'tmp'),
    USERPROFILE: jobHome, HOME: jobHome, APPDATA: path.join(jobHome, 'appdata'), LOCALAPPDATA: path.join(jobHome, 'localappdata'),
    XDG_CONFIG_HOME: path.join(jobHome, 'xdg-config'), XDG_CACHE_HOME: path.join(jobHome, 'xdg-cache'),
    PYTHONIOENCODING: 'utf-8', PYTHONNOUSERSITE: '1', PYTHONDONTWRITEBYTECODE: '1',
  };
  if (platform === 'win32') {
    const system = process.env['SystemRoot'] ?? 'C:\\Windows';
    env['SystemRoot'] = system;
    env['windir'] = system;
    env['PATH'] = `${system}\\System32`;
  } else {
    // A `#!/usr/bin/env python3` yt-dlp needs to find its interpreter; nothing else of the owner's PATH is visible.
    env['PATH'] = '/usr/bin:/bin';
  }
  // The only proxy is the job's own pinning proxy (`ffmpeg` reads it from here). Never forwarded: the owner's proxy variables, every DUDE_*, tokens, cookies, NODE_OPTIONS.
  if (proxyUrl !== undefined) {
    env['http_proxy'] = proxyUrl;
    env['https_proxy'] = proxyUrl;
  }
  return env;
}

export function prepareHome(jobHome: string): void {
  for (const dir of ['', ...ENV_DIRS]) mkdirSync(path.join(jobHome, dir), { recursive: true });
}

/** `taskkill /T /F` on Windows, a process-group kill elsewhere (the child leads a group because it was spawned `detached`). */
export function killProcessTree(pid: number, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === 'win32') {
    const result = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, encoding: 'utf8' });
    return result.status === 0;
  }
  try { process.kill(-pid, 'SIGKILL'); return true; } catch { /* no such group: fall back to the process itself */ }
  try { process.kill(pid, 'SIGKILL'); return true; } catch { return false; }
}

/** The spawn options that make the Linux tree kill possible: the child must lead its own process group. Windows must NOT detach (it would open a console). */
export const spawnGroupOptions = (platform: NodeJS.Platform = process.platform): { detached: boolean } => ({ detached: platform !== 'win32' });

/** Asks the executable for its version. Only a `YYYY.MM.DD` answer counts, so a wrong executable (or a script that merely exits 0) is not accepted. */
export function detectYtDlpVersion(ytDlpPath: string, jobHome: string, launch: Launcher = directLauncher): Promise<string | null> {
  prepareHome(jobHome);
  const { command, args } = launch(ytDlpPath, ['--ignore-config', '--no-plugin-dirs', '--version']);
  return new Promise((resolve) => {
    let out = '';
    let settled = false;
    const finish = (value: string | null): void => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } };
    const child = spawn(command, args, { shell: false, windowsHide: true, cwd: jobHome, env: scrubbedEnv(jobHome), stdio: ['ignore', 'pipe', 'ignore'], ...spawnGroupOptions() });
    const timer = setTimeout(() => { if (child.pid !== undefined) killProcessTree(child.pid); finish(null); }, 20_000);
    child.stdout.on('data', (chunk: Buffer) => { out = (out + chunk.toString('utf8')).slice(0, 256); });
    child.on('error', () => finish(null));
    child.on('exit', (code) => { const version = out.trim().split(/\r?\n/)[0] ?? ''; finish(code === 0 && VERSION_RE.test(version) ? version : null); });
  });
}

/** Excludes the streaming protocols whose downloaders ignore an HTTP proxy (they would leave the pin). */
export const WEB_ONLY = '[protocol!^=rtmp][protocol!^=rtsp][protocol!^=mms]';

/** The fixed argument list. Exported for the spec that asserts the flags. */
export function buildArgs(options: Pick<ArchiveRunOptions, 'maxBytes' | 'stagingDir' | 'jsRuntimePath' | 'ffmpegPath'>, target: string, proxyUrl: string): string[] {
  const { stagingDir } = options;
  const withFfmpeg = options.ffmpegPath !== undefined;
  return [
    '--ignore-config', '--no-plugin-dirs', '--proxy', proxyUrl,
    '--no-cookies-from-browser', '--no-cookies', '--no-playlist', '--playlist-items', '1', '--max-downloads', '1',
    '--max-filesize', String(options.maxBytes),
    '--no-mtime', '--restrict-filenames', '--no-exec', '--no-update', '--no-remote-components', '--no-warnings', '--no-progress', '--no-write-comments',
    '--socket-timeout', '20', '--retries', '2', '--fragment-retries', '2', '--no-cache-dir',
    // Without ffmpeg the best quality is the single progressive format (PD-191); with it the best video and audio are merged.
    '-f', withFfmpeg ? `bv*${WEB_ONLY}+ba${WEB_ONLY}/b${WEB_ONLY}` : `b${WEB_ONLY}`, ...(withFfmpeg ? ['--merge-output-format', 'mp4/mkv', '--ffmpeg-location', options.ffmpegPath as string] : []),
    '-P', path.join(stagingDir, 'out'), '-P', `temp:${path.join(stagingDir, 'dl-tmp')}`, '-o', '%(id)s.%(ext)s',
    ...(options.jsRuntimePath === undefined ? [] : ['--js-runtimes', `${path.basename(options.jsRuntimePath, path.extname(options.jsRuntimePath)).toLowerCase()}:${options.jsRuntimePath}`]),
    '--', target,
  ];
}

function directoryFiles(root: string): { total: number; files: ArchiveFileInfo[] } {
  let total = 0;
  const files: ArchiveFileInfo[] = [];
  const walk = (dir: string): void => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        try {
          const bytes = statSync(full).size;
          total += bytes;
          files.push({ name: path.relative(root, full), bytes, partial: PARTIAL_RE.test(entry.name) });
        } catch { /* the file vanished */ }
      }
    }
  };
  walk(root);
  return { total, files };
}

const redact = (text: string): string => text.replace(/https?:\/\/\S+/g, (url) => { try { return `${new URL(url).origin}/...`; } catch { return '<url>'; } });

function classify(code: number | null, stderr: string): { code: SaveSphereArchiveErrorCode; reason: string } {
  if (/No supported JavaScript runtime/i.test(stderr)) return { code: 'needs-js-runtime', reason: 'js-runtime' };
  if (/sign in|log ?in|confirm you.re not a bot|cookies|private video|members-only|age-restricted/i.test(stderr)) return { code: 'needs-sign-in', reason: 'sign-in' };
  if (/Unsupported URL|No video formats|is not a valid URL/i.test(stderr)) return { code: 'unsupported', reason: 'unsupported' };
  return code === 0 || code === 101 ? { code: 'no-file', reason: 'no-file' } : { code: 'failed', reason: `exit-${code === null ? 'none' : String(code)}` };
}

/** The checks that need no I/O: the URL's shape, its host on the closed list and a JavaScript runtime for the platforms that need one. */
export function checkArchiveTarget(text: string, hasJsRuntime: boolean): { ok: true; url: URL } | { ok: false; code: SaveSphereArchiveErrorCode; reason: string } {
  let url: URL;
  try { url = new URL(text); } catch { return { ok: false, code: 'host-not-allowed', reason: 'bad-url' }; }
  if (url.protocol !== 'https:') return { ok: false, code: 'host-not-allowed', reason: 'scheme' };
  if (url.username !== '' || url.password !== '') return { ok: false, code: 'host-not-allowed', reason: 'userinfo' };
  if (url.port !== '') return { ok: false, code: 'host-not-allowed', reason: 'port' };
  if (!hostAllowed(url.hostname)) return { ok: false, code: 'host-not-allowed', reason: 'host-not-allowed' };
  if (hostNeedsJsRuntime(url.hostname) && !hasJsRuntime) return { ok: false, code: 'needs-js-runtime', reason: 'needs-js-runtime' };
  return { ok: true, url };
}

export async function runArchive(options: ArchiveRunOptions, deps: ArchiveRunDeps = {}): Promise<ArchiveRunResult> {
  const started = Date.now();
  const platform = deps.platform ?? process.platform;
  const launch = deps.launch ?? directLauncher;
  const done = (outcome: ArchiveRunOutcome, code: SaveSphereArchiveErrorCode | undefined, reason: string | undefined, rest: Partial<ArchiveRunResult> = {}): ArchiveRunResult => ({
    outcome, ...(code === undefined ? {} : { code }), ...(reason === undefined ? {} : { reason }),
    files: [], bytesCounted: 0, exitCode: null, durationMs: Date.now() - started, treeKilled: false, stderrTail: '', ...rest,
  });
  const refuse = (code: SaveSphereArchiveErrorCode, reason: string): ArchiveRunResult => done('refused', code, reason);

  // 1. Refuse BEFORE anything starts.
  const aborted = (): boolean => options.signal?.aborted === true;
  if (aborted()) return done('aborted', undefined, 'aborted');
  const target = checkArchiveTarget(options.url, options.jsRuntimePath !== undefined);
  if (!target.ok) return refuse(target.code, target.reason);
  const { url } = target;
  try {
    const resolve = deps.resolveAll ?? systemResolveAll;
    let timer: NodeJS.Timeout | undefined;
    const addresses = await Promise.race([
      resolve(url.hostname),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('dns-timeout')), DNS_TIMEOUT_MS); }),
    ]).finally(() => clearTimeout(timer));
    if (addresses.length === 0 || addresses.some((entry) => !isPublicAddress(entry.address))) return refuse('address', 'address');
  } catch {
    return done('failed', 'failed', 'dns');
  }
  if (aborted()) return done('aborted', undefined, 'aborted');

  // 2. The job-owned directories.
  const jobHome = path.join(options.stagingDir, '.home');
  const outDir = path.join(options.stagingDir, 'out');
  const tmpDir = path.join(options.stagingDir, 'dl-tmp');
  prepareHome(jobHome);
  mkdirSync(outDir, { recursive: true });
  mkdirSync(tmpDir, { recursive: true });

  // 3. Start the process, behind its pinning proxy.
  const proxy = await (deps.startProxy ?? (() => startPinningProxy(deps.resolveAll === undefined ? {} : { resolveAll: deps.resolveAll })))();
  const argv = buildArgs(options, url.href, proxy.url); // the NORMALISED URL (percent-encoded, no raw spaces), after `--`
  const launched = launch(options.ytDlpPath, argv);
  const child = spawn(launched.command, launched.args, {
    shell: false, windowsHide: true, cwd: options.stagingDir, env: scrubbedEnv(jobHome, platform, proxy.url), stdio: ['ignore', 'pipe', 'pipe'], ...spawnGroupOptions(platform),
  });
  let stderrTail = '';
  const keep = (chunk: Buffer): void => { stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4096); };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);

  let stop: 'timeout' | 'size-cap' | 'aborted' | null = null;
  let treeKilled = false;
  const kill = (why: 'timeout' | 'size-cap' | 'aborted'): void => {
    if (stop !== null) return;
    stop = why;
    if (child.pid !== undefined) treeKilled = (deps.killTree ?? ((pid: number) => killProcessTree(pid, platform)))(child.pid);
  };
  const timer = setTimeout(() => kill('timeout'), options.timeoutMs);
  const watcher = setInterval(() => {
    try { if (directoryFiles(outDir).total + directoryFiles(tmpDir).total > options.maxBytes) kill('size-cap'); } catch { /* the next tick looks again */ }
  }, options.pollMs ?? 200);
  const onAbort = (): void => kill('aborted');
  options.signal?.addEventListener('abort', onAbort, { once: true });
  const exitCode = await new Promise<number | null>((resolve) => { child.on('exit', (code) => resolve(code)); child.on('error', () => resolve(null)); });
  clearTimeout(timer);
  clearInterval(watcher);
  options.signal?.removeEventListener('abort', onAbort);
  await proxy.close();

  // 4. Count what is left, whatever ended the run.
  const outFiles = directoryFiles(outDir);
  const tmpFiles = directoryFiles(tmpDir);
  const files = [...outFiles.files, ...tmpFiles.files.map((file) => ({ ...file, name: `dl-tmp/${file.name}`, partial: true }))]; // anything still in dl-tmp is unfinished
  const stderr = redact(stderrTail);
  const base: Partial<ArchiveRunResult> = { files, bytesCounted: outFiles.total + tmpFiles.total, exitCode, treeKilled, stderrTail: stderr, argv };
  if (stop === 'aborted') return done('aborted', undefined, 'aborted', base);
  if (stop === 'timeout') return done('failed', 'timeout', 'timeout', base);
  if (stop === 'size-cap') return done('failed', 'too-large', 'size-cap', base);
  // Exit 101 (`--max-downloads 1` reached) is the normal end of a successful single download.
  if (exitCode === 0 || exitCode === 101) {
    const finished = outFiles.files.filter((file) => !file.partial && file.bytes > 0).sort((a, b) => b.bytes - a.bytes)[0];
    if (finished !== undefined) return done('completed', undefined, undefined, { ...base, file: { path: path.join(outDir, finished.name), bytes: finished.bytes } });
  }
  const failure = classify(exitCode, stderr);
  return done(failure.code === 'needs-sign-in' || failure.code === 'needs-js-runtime' ? 'refused' : 'failed', failure.code, failure.reason, base);
}
